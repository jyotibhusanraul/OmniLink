package com.omnilink.mobile.cast

import android.Manifest
import android.app.*
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.content.res.Configuration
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
import android.os.PowerManager
import android.view.Surface
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.omnilink.mobile.net.OmniLinkConnection
import com.omnilink.mobile.net.OmniLinkProtocol
import org.json.JSONObject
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
    private var wakeLock: PowerManager.WakeLock? = null

    private var audioRecord: AudioRecord? = null
    @Volatile
    private var audioRunning = false
    @Volatile
    private var streamAudioToPc = true
    private var savedPhoneVolume: Int = -1

    @Volatile
    private var lastFrameSentMs = 0L
    @Volatile
    private var minIntervalMs = 33L // ~30 FPS default
    @Volatile
    private var jpegQuality = 60
    @Volatile
    private var targetMaxDim = 840

    private var castWidth = 480
    private var castHeight = 840
    private var currentRotation = 0

    // Reusable allocations to eliminate GC stalls during 30-45 FPS casting
    private var reusableBitmap: Bitmap? = null
    private var reusableCropBitmap: Bitmap? = null
    private val reusableBaos = ByteArrayOutputStream(65536)

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    OmniLinkConnection.sendJson(
                        JSONObject().put("type", "cast_screen_state").put("screenOn", false)
                    )
                }
                Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> {
                    OmniLinkConnection.sendJson(
                        JSONObject().put("type", "cast_screen_state").put("screenOn", true)
                    )
                }
            }
        }
    }

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {}
        override fun onDisplayRemoved(displayId: Int) {}
        override fun onDisplayChanged(displayId: Int) {
            checkOrientationResize()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        checkOrientationResize()
    }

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
            val fps = intent.getIntExtra(EXTRA_FPS, 30).coerceIn(10, 45)
            val audioSource = intent.getStringExtra(EXTRA_AUDIO_SOURCE) ?: "internal"
            jpegQuality = intent.getIntExtra(EXTRA_QUALITY, 60).coerceIn(30, 90)
            minIntervalMs = (1000L / fps)

            startForegroundNotification(audioSource)
            acquireCastWakeLock()

            if (data != null && resultCode == Activity.RESULT_OK) {
                startProjection(resultCode, data, audioSource)
            } else {
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun acquireCastWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OmniLink::ScreenCast").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        } catch (_: Exception) {
        }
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
            "internal" -> " + Audio"
            "mic" -> " + Mic"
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

    private fun computeTargetDimensions(): Pair<Int, Int> {
        val metrics = resources.displayMetrics
        val srcW = metrics.widthPixels.coerceAtLeast(320)
        val srcH = metrics.heightPixels.coerceAtLeast(320)
        val scale = minOf(1f, targetMaxDim.toFloat() / maxOf(srcW, srcH))
        // Keep even dimensions for cleaner scaling/codecs
        val w = ((srcW * scale).roundToInt() and 1.inv()).coerceAtLeast(240)
        val h = ((srcH * scale).roundToInt() and 1.inv()).coerceAtLeast(240)
        return w to h
    }

    private fun getRotationIndex(): Int {
        return try {
            val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
            @Suppress("DEPRECATION")
            when (wm.defaultDisplay.rotation) {
                Surface.ROTATION_90 -> 90
                Surface.ROTATION_180 -> 180
                Surface.ROTATION_270 -> 270
                else -> 0
            }
        } catch (_: Exception) {
            0
        }
    }

    private fun checkOrientationResize() {
        val handler = workerHandler ?: return
        handler.post {
            val (newW, newH) = computeTargetDimensions()
            currentRotation = getRotationIndex()
            if (newW == castWidth && newH == castHeight) return@post
            castWidth = newW
            castHeight = newH
            rebuildSurfacePipeline()
        }
    }

    private fun rebuildSurfacePipeline() {
        val proj = mediaProjection ?: return
        val handler = workerHandler ?: return

        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        reusableBitmap?.recycle()
        reusableBitmap = null
        reusableCropBitmap?.recycle()
        reusableCropBitmap = null

        val metrics = resources.displayMetrics
        imageReader = ImageReader.newInstance(castWidth, castHeight, PixelFormat.RGBA_8888, 2).apply {
            setOnImageAvailableListener({ reader ->
                val img = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val now = System.currentTimeMillis()
                    if (now - lastFrameSentMs < minIntervalMs || !OmniLinkConnection.isConnected()) {
                        return@setOnImageAvailableListener
                    }
                    // Skip frame if socket send queue is already busy -> keeps latency near zero
                    if (OmniLinkConnection.getQueueSize() > 150_000L) {
                        return@setOnImageAvailableListener
                    }

                    val plane = img.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * castWidth
                    val paddedWidth = castWidth + rowPadding / pixelStride

                    var bmp = reusableBitmap
                    if (bmp == null || bmp.isRecycled || bmp.width != paddedWidth || bmp.height != castHeight) {
                        bmp?.recycle()
                        bmp = Bitmap.createBitmap(paddedWidth, castHeight, Bitmap.Config.ARGB_8888)
                        reusableBitmap = bmp
                    }
                    bmp.copyPixelsFromBuffer(buffer)

                    val encodeBmp = if (rowPadding > 0) {
                        var crop = reusableCropBitmap
                        if (crop == null || crop.isRecycled || crop.width != castWidth || crop.height != castHeight) {
                            crop?.recycle()
                            crop = Bitmap.createBitmap(castWidth, castHeight, Bitmap.Config.ARGB_8888)
                            reusableCropBitmap = crop
                        }
                        val canvas = android.graphics.Canvas(crop)
                        canvas.drawBitmap(bmp, 0f, 0f, null)
                        crop
                    } else {
                        bmp
                    }

                    reusableBaos.reset()
                    encodeBmp.compress(Bitmap.CompressFormat.JPEG, jpegQuality, reusableBaos)
                    val jpegBytes = reusableBaos.toByteArray()

                    val packet = OmniLinkProtocol.encodeVideoFrame(
                        OmniLinkProtocol.TAG_PHONE_CAST,
                        castWidth,
                        castHeight,
                        0,
                        jpegBytes
                    )
                    if (OmniLinkConnection.sendCastFrameBinary(packet)) {
                        lastFrameSentMs = now
                    }
                } catch (_: Exception) {
                } finally {
                    img.close()
                }
            }, handler)
        }

        virtualDisplay = proj.createVirtualDisplay(
            "OmniLinkPhoneCast",
            castWidth,
            castHeight,
            metrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader!!.surface,
            null,
            handler
        )
    }

    private fun startProjection(resultCode: Int, data: Intent, audioSource: String) {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val proj = mpm.getMediaProjection(resultCode, data) ?: return
        mediaProjection = proj

        val (w, h) = computeTargetDimensions()
        castWidth = w
        castHeight = h
        currentRotation = getRotationIndex()

        workerThread = HandlerThread("OmniLinkCast").apply { start() }
        workerHandler = Handler(workerThread!!.looper)

        proj.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                stopCast()
                stopSelf()
            }
        }, workerHandler)

        val dm = getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        dm.registerDisplayListener(displayListener, workerHandler)

        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        registerReceiver(screenReceiver, filter)

        rebuildSurfacePipeline()

        if (audioSource != "none") {
            startAudioStream(proj, audioSource)
        }
        OmniLinkConnection.onCastAudioRouteChanged = { target ->
            applyCastAudioRoute(target)
        }
        OmniLinkConnection.onPhoneVolumeCommand = { enabled, pct ->
            applyPhoneSoundControl(enabled, pct)
        }
        OmniLinkConnection.onCastConfigFromPc = { fps, quality, maxDim ->
            minIntervalMs = (1000L / fps.coerceIn(10, 45))
            jpegQuality = quality.coerceIn(30, 90)
            val newMax = maxDim.coerceIn(480, 1280)
            if (newMax != targetMaxDim) {
                targetMaxDim = newMax
                checkOrientationResize()
            }
        }
        OmniLinkConnection.onStopCastFromPc = {
            stopCast()
            stopSelf()
        }

        streamAudioToPc = OmniLinkConnection.desiredStreamToPc
        if (!OmniLinkConnection.desiredPhoneSoundEnabled || OmniLinkConnection.desiredPhoneVolumePct >= 0) {
            applyPhoneSoundControl(OmniLinkConnection.desiredPhoneSoundEnabled, OmniLinkConnection.desiredPhoneVolumePct)
        }
        OmniLinkConnection.setCastingPhone(true)
        OmniLinkConnection.sendJson(
            JSONObject()
                .put("type", "cast_started")
                .put("width", castWidth)
                .put("height", castHeight)
        )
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
        OmniLinkConnection.onCastConfigFromPc = null
        OmniLinkConnection.onStopCastFromPc = null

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
            unregisterReceiver(screenReceiver)
        } catch (_: Exception) {
        }
        try {
            val dm = getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
            dm.unregisterDisplayListener(displayListener)
        } catch (_: Exception) {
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
        reusableBitmap?.recycle()
        reusableBitmap = null
        reusableCropBitmap?.recycle()
        reusableCropBitmap = null
        try {
            mediaProjection?.stop()
        } catch (_: Exception) {
        }
        mediaProjection = null
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
        workerThread?.quitSafely()
        workerThread = null
    }

    override fun onDestroy() {
        stopCast()
        super.onDestroy()
    }
}
