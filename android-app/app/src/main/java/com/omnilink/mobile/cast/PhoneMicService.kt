package com.omnilink.mobile.cast

import android.Manifest
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.omnilink.mobile.net.OmniLinkConnection
import com.omnilink.mobile.net.OmniLinkProtocol
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlin.math.abs

/**
 * Streams the phone microphone in low-latency stereo PCM (44.1kHz) to Windows
 * so the phone can act as a Windows microphone (via VB-Cable) and/or live
 * stereo output to PC/Bluetooth speakers.
 */
class PhoneMicService : Service() {

    companion object {
        const val ACTION_START = "com.omnilink.mobile.MIC_START"
        const val ACTION_STOP = "com.omnilink.mobile.MIC_STOP"
        const val EXTRA_STEREO = "stereo"
        const val EXTRA_GAIN = "gain"
        private const val CHANNEL_ID = "omnilink_mic"
        private const val NOTIF_ID = 4301
    }

    private var audioRecord: AudioRecord? = null
    @Volatile
    private var running = false
    private var stereoMode = true
    private var gainMultiplier = 1.25f

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopMic()
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_START) {
            stereoMode = intent.getBooleanExtra(EXTRA_STEREO, true)
            gainMultiplier = intent.getFloatExtra(EXTRA_GAIN, 1.25f).coerceIn(0.5f, 3.0f)
            startForegroundNotif()
            startMicCapture()
        }
        return START_NOT_STICKY
    }

    private fun startForegroundNotif() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(CHANNEL_ID, "OmniLink Phone Microphone", NotificationManager.IMPORTANCE_LOW)
            nm.createNotificationChannel(ch)
        }

        val stopIntent = Intent(this, PhoneMicService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this,
            0,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("OmniLink Mic Active")
            .setContentText("Streaming phone mic (${if (stereoMode) "Stereo" else "Mono"}) to Windows")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Mic", stopPending)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun startMicCapture() {
        if (running) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            stopSelf()
            return
        }

        val sampleRate = 44100
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(2048)

        try {
            val rec = AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 2
            )
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                rec.release()
                stopSelf()
                return
            }

            audioRecord = rec
            running = true
            OmniLinkConnection.setMicStreaming(true)
            rec.startRecording()

            thread(name = "OmniLinkPhoneMic") {
                val monoBytes = ByteArray(1764) // ~20ms @ 44.1kHz mono 16-bit
                val stereoBytes = ByteArray(monoBytes.size * 2)
                val inBuf = ByteBuffer.wrap(monoBytes).order(ByteOrder.LITTLE_ENDIAN)
                val outBuf = ByteBuffer.wrap(stereoBytes).order(ByteOrder.LITTLE_ENDIAN)

                while (running && OmniLinkConnection.isConnected()) {
                    val read = rec.read(monoBytes, 0, monoBytes.size)
                    if (read > 1) {
                        val samples = read / 2
                        inBuf.rewind()
                        outBuf.rewind()
                        for (i in 0 until samples) {
                            val raw = inBuf.getShort(i * 2).toInt()
                            // Soft noise gate + gain boost
                            val gated = if (abs(raw) < 110) 0 else raw
                            val boosted = (gated * gainMultiplier).toInt().coerceIn(-32767, 32767).toShort()
                            if (stereoMode) {
                                outBuf.putShort(i * 4, boosted)
                                outBuf.putShort(i * 4 + 2, boosted)
                            } else {
                                outBuf.putShort(i * 2, boosted)
                            }
                        }
                        val outChannels = if (stereoMode) 2 else 1
                        val outLen = if (stereoMode) samples * 4 else samples * 2
                        val pkt = OmniLinkProtocol.encodeAudioFrame(sampleRate, outChannels, stereoBytes, outLen)
                        OmniLinkConnection.sendBinary(pkt)
                    }
                }
                stopMic()
                stopSelf()
            }
        } catch (_: Exception) {
            stopMic()
            stopSelf()
        }
    }

    private fun stopMic() {
        running = false
        OmniLinkConnection.setMicStreaming(false)
        try {
            audioRecord?.stop()
            audioRecord?.release()
        } catch (_: Exception) {
        }
        audioRecord = null
    }

    override fun onDestroy() {
        stopMic()
        super.onDestroy()
    }
}
