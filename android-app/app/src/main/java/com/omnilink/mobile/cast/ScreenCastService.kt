package com.omnilink.mobile.cast

import android.Manifest
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.ImageReader
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.omnilink.mobile.net.OmniLinkConnection
import com.omnilink.mobile.net.OmniLinkProtocol
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread
import kotlin.math.roundToInt

class ScreenCastService : Service() {

    companion object {
        const val ACTION_START = "com.omnilink.mobile.CAST_START"
        const val ACTION_STOP = "com.omnilink.mobile.CAST_STOP"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_DATA = "data"
        const val EXTRA_FPS = "fps"
        const val EXTRA_QUALITY = "quality"
        const val EXTRA_AUDIO_SOURCE = "audioSource" // "none" | "internal" | "mic"
        private const val CHANNEL_ID = "omnilink_cast"
        private const val NOTIF_ID = 4201
    }

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null

    private var audioRecord: AudioRecord? = null
    @Volatile
    private var audioRunning = false
    @Volatile
    private var streamAudioToPc = true
    private var savedPhoneVolume: Int = -1

    private var lastFrameSentMs = 0L
    private var minIntervalMs = 45L
    private var jpegQuality = 65
    private var castWidth = 720
    private var castHeight = 1280

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopCast()
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_START) {
            val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            @Suppress("DEPRECATION")
            val data: Intent? = intent.getParcelableExtra(EXTRA_DATA)
            val fps = intent.getIntExtra(EXTRA_FPS, 22).coerceIn(8, 35)
            val audioSource = intent.getStringExtra(EXTRA_AUDIO_SOURCE) ?: "none"
            jpegQuality = intent.getIntExtra(EXTRA_QUALITY, 65).coerceIn(30, 90)
            minIntervalMs = (1000L / fps)

            startForegroundNotification(audioSource)
            if (data != null && resultCode == Activity.RESULT_OK) {
                startProjection(resultCode, data, audioSource)
            } else {
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun startForegroundNotification(audioSource: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(CHANNEL_ID, "OmniLink Screen Cast", NotificationManager.IMPORTANCE_LOW)
            nm.createNotificationChannel(ch)
        }

        val stopIntent = Intent(this, ScreenCastService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this,
            0,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val audioDesc = when (audioSource) {
            "internal" -> " + Internal Audio"
            "mic" -> " + Mic Audio"
            else -> ""
        }

        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("OmniLink Screen Cast Active")
            .setContentText("Mirroring screen$audioDesc to Windows PC")
            .setSmallIcon(android.R.drawable.presence_video_online)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Cast", stopPending)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun startProjection(resultCode: Int, data: Intent, audioSource: String) {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val proj = mpm.getMediaProjection(resultCode, data) ?: return
        mediaProjection = proj

        val metrics = resources.displayMetrics
        val srcW = metrics.widthPixels
        val srcH = metrics.heightPixels
        val maxDim = 960f
        val scale = minOf(1f, maxDim / maxOf(srcW, srcH))
        castWidth = (srcW * scale).roundToInt().coerceAtLeast(360)
        castHeight = (srcH * scale).roundToInt().coerceAtLeast(360)

        workerThread = HandlerThread("OmniLinkCast").apply { start() }
        workerHandler = Handler(workerThread!!.looper)

        proj.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                stopCast()
                stopSelf()
            }
        }, workerHandler)

        imageReader = ImageReader.newInstance(castWidth, castHeight, PixelFormat.RGBA_8888, 2).apply {
            setOnImageAvailableListener({ reader ->
                val img = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val now = System.currentTimeMillis()
                    if (now - lastFrameSentMs < minIntervalMs || !OmniLinkConnection.isConnected()) {
                        return@setOnImageAvailableListener
                    }
                    val plane = img.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * castWidth

                    val bmp = Bitmap.createBitmap(
                        castWidth + rowPadding / pixelStride,
                        castHeight,
                        Bitmap.Config.ARGB_8888
                    )
                    bmp.copyPixelsFromBuffer(buffer)
                    val cropped = if (rowPadding > 0) {
                        Bitmap.createBitmap(bmp, 0, 0, castWidth, castHeight).also { bmp.recycle() }
                    } else {
                        bmp
                    }

                    val baos = ByteArrayOutputStream()
                    cropped.compress(Bitmap.CompressFormat.JPEG, jpegQuality, baos)
                    cropped.recycle()

                    val packet = OmniLinkProtocol.encodeVideoFrame(
                        OmniLinkProtocol.TAG_PHONE_CAST,
                        castWidth,
                        castHeight,
                        0,
                        baos.toByteArray()
                    )
                    if (OmniLinkConnection.sendBinary(packet)) {
                        lastFrameSentMs = now
                    }
                } catch (_: Exception) {
                } finally {
                    img.close()
                }
            }, workerHandler)
        }

        virtualDisplay = proj.createVirtualDisplay(
            "OmniLinkPhoneCast",
            castWidth,
            castHeight,
            metrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader!!.surface,
            null,
            workerHandler
        )

        if (audioSource != "none") {
            startAudioStream(proj, audioSource)
        }
        OmniLinkConnection.onCastAudioRouteChanged = { target ->
            applyCastAudioRoute(target)
        }
        OmniLinkConnection.onPhoneVolumeCommand = { enabled, pct ->
            applyPhoneSoundControl(enabled, pct)
        }
        // Apply any audio state already configured on Windows before cast began
        streamAudioToPc = OmniLinkConnection.desiredStreamToPc
        if (!OmniLinkConnection.desiredPhoneSoundEnabled || OmniLinkConnection.desiredPhoneVolumePct >= 0) {
            applyPhoneSoundControl(OmniLinkConnection.desiredPhoneSoundEnabled, OmniLinkConnection.desiredPhoneVolumePct)
        }
        OmniLinkConnection.setCastingPhone(true)
    }

    private fun applyPhoneSoundControl(enabled: Boolean, pct: Int) {
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        try {
            if (!enabled) {
                if (savedPhoneVolume < 0) savedPhoneVolume = am.getStreamVolume(AudioManager.STREAM_MUSIC)
                am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, 0)
                am.setStreamVolume(AudioManager.STREAM_MUSIC, 0, 0)
            } else {
                am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0)
                val targetVol = if (pct in 0..100) {
                    (pct * maxVol) / 100
                } else if (savedPhoneVolume >= 0) {
                    savedPhoneVolume
                } else {
                    am.getStreamVolume(AudioManager.STREAM_MUSIC)
                }
                am.setStreamVolume(AudioManager.STREAM_MUSIC, targetVol.coerceIn(0, maxVol), 0)
                savedPhoneVolume = -1
            }
        } catch (_: Exception) {
        }
    }

    private fun applyCastAudioRoute(target: String) {
        streamAudioToPc = (target != "phone")
        applyPhoneSoundControl(OmniLinkConnection.desiredPhoneSoundEnabled, OmniLinkConnection.desiredPhoneVolumePct)
    }

    private fun startAudioStream(proj: MediaProjection, audioSource: String) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        val sampleRate = 44100
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(4096)

        try {
            val builder = AudioRecord.Builder()
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                        .build()
                )
                .setBufferSizeInBytes(minBuf * 2)

            if (audioSource == "internal" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val cfg = AudioPlaybackCaptureConfiguration.Builder(proj)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                    .addMatchingUsage(AudioAttributes.USAGE_GAME)
                    .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                    .build()
                builder.setAudioPlaybackCaptureConfig(cfg)
            } else {
                builder.setAudioSource(MediaRecorder.AudioSource.MIC)
            }

            val rec = builder.build()
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                rec.release()
                return
            }
            audioRecord = rec
            audioRunning = true
            rec.startRecording()

            thread(name = "OmniLinkAudioCast") {
                val buf = ByteArray(4096)
                while (audioRunning && OmniLinkConnection.isConnected()) {
                    val read = rec.read(buf, 0, buf.size)
                    if (read > 0 && streamAudioToPc) {
                        val pkt = OmniLinkProtocol.encodeAudioFrame(sampleRate, 1, buf, read)
                        OmniLinkConnection.sendBinary(pkt)
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun stopCast() {
        audioRunning = false
        OmniLinkConnection.onCastAudioRouteChanged = null
        OmniLinkConnection.onPhoneVolumeCommand = null
        if (savedPhoneVolume >= 0) {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            try {
                am?.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0)
                am?.setStreamVolume(AudioManager.STREAM_MUSIC, savedPhoneVolume, 0)
            } catch (_: Exception) {
            }
            savedPhoneVolume = -1
        }
        try {
            audioRecord?.stop()
            audioRecord?.release()
        } catch (_: Exception) {
        }
        audioRecord = null

        OmniLinkConnection.setCastingPhone(false)
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        virtualDisplay = null
        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        imageReader = null
        try {
            mediaProjection?.stop()
        } catch (_: Exception) {
        }
        mediaProjection = null
        workerThread?.quitSafely()
        workerThread = null
    }

    override fun onDestroy() {
        stopCast()
        super.onDestroy()
    }
}
