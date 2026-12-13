package com.omnilink.mobile.net

import java.nio.ByteBuffer
import java.nio.ByteOrder

object OmniLinkProtocol {
    const val TAG_PC_SCREEN: Byte = 0x01
    const val TAG_PHONE_CAST: Byte = 0x02
    const val TAG_FILE_CHUNK: Byte = 0x03
    const val TAG_AUDIO_PCM: Byte = 0x04
    const val TAG_GAMEPAD_STATE: Byte = 0x05

    private val GAMEPAD_BUTTON_BITS = listOf(
        "A", "B", "X", "Y", "LB", "RB", "BACK", "START",
        "GUIDE", "L3", "R3", "DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT"
    )
    private val GAMEPAD_ALIASES = mapOf(
        "CROSS" to "A",
        "CIRCLE" to "B",
        "SQUARE" to "X",
        "TRIANGLE" to "Y",
        "L" to "LB",
        "R" to "RB",
        "SELECT" to "BACK",
        "HOME" to "GUIDE"
    )

    const val DEFAULT_WS_PORT = 9876
    const val DEFAULT_DISCOVERY_PORT = 9877

    data class VideoFrame(
        val tag: Byte,
        val width: Int,
        val height: Int,
        val metaByte: Int,
        val jpegBytes: ByteArray
    )

    data class FileChunk(
        val transferId: Int,
        val payload: ByteArray
    )

    data class AudioFrame(
        val sampleRate: Int,
        val channels: Int,
        val pcmBytes: ByteArray
    )

    fun encodeAudioFrame(sampleRate: Int, channels: Int, pcmBytes: ByteArray, length: Int = pcmBytes.size): ByteArray {
        val buf = ByteBuffer.allocate(7 + length).order(ByteOrder.BIG_ENDIAN)
        buf.put(TAG_AUDIO_PCM)
        buf.putInt(sampleRate)
        buf.putShort(channels.toShort())
        buf.put(pcmBytes, 0, length)
        return buf.array()
    }

    fun decodeAudioFrame(bytes: ByteArray): AudioFrame? {
        if (bytes.size < 7 || bytes[0] != TAG_AUDIO_PCM) return null
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.BIG_ENDIAN)
        buf.get()
        val sampleRate = buf.int
        val channels = buf.short.toInt() and 0xFFFF
        val payload = ByteArray(bytes.size - 7)
        buf.get(payload)
        return AudioFrame(sampleRate, channels, payload)
    }

    fun encodeGamepadState(
        skin: String,
        lx: Float,
        ly: Float,
        rx: Float,
        ry: Float,
        lt: Float,
        rt: Float,
        buttons: Map<String, Boolean>
    ): ByteArray {
        val skinByte: Byte = when (skin) {
            "psp" -> 1
            "racing" -> 2
            else -> 0
        }
        var mask = 0
        for ((k, pressed) in buttons) {
            if (!pressed) continue
            val norm = GAMEPAD_ALIASES[k] ?: k
            val bit = GAMEPAD_BUTTON_BITS.indexOf(norm)
            if (bit >= 0) mask = mask or (1 shl bit)
        }
        val buf = ByteBuffer.allocate(12).order(ByteOrder.BIG_ENDIAN)
        buf.put(TAG_GAMEPAD_STATE)
        buf.put(skinByte)
        buf.putInt(mask)
        buf.put((lx.coerceIn(-1f, 1f) * 127f).toInt().toByte())
        buf.put((ly.coerceIn(-1f, 1f) * 127f).toInt().toByte())
        buf.put((rx.coerceIn(-1f, 1f) * 127f).toInt().toByte())
        buf.put((ry.coerceIn(-1f, 1f) * 127f).toInt().toByte())
        buf.put((lt.coerceIn(0f, 1f) * 255f).toInt().toByte())
        buf.put((rt.coerceIn(0f, 1f) * 255f).toInt().toByte())
        return buf.array()
    }

    fun encodeVideoFrame(
        tag: Byte,
        width: Int,
        height: Int,
        metaByte: Int,
        jpegBytes: ByteArray
    ): ByteArray {
        val buf = ByteBuffer.allocate(10 + jpegBytes.size).order(ByteOrder.BIG_ENDIAN)
        buf.put(tag)
        buf.putInt(width)
        buf.putInt(height)
        buf.put((metaByte and 0xFF).toByte())
        buf.put(jpegBytes)
        return buf.array()
    }

    fun decodeVideoFrame(bytes: ByteArray): VideoFrame? {
        if (bytes.size < 10) return null
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.BIG_ENDIAN)
        val tag = buf.get()
        val width = buf.int
        val height = buf.int
        val meta = buf.get().toInt() and 0xFF
        val payload = ByteArray(bytes.size - 10)
        buf.get(payload)
        return VideoFrame(tag, width, height, meta, payload)
    }

    fun encodeFileChunk(transferId: Int, chunk: ByteArray, length: Int = chunk.size): ByteArray {
        val buf = ByteBuffer.allocate(5 + length).order(ByteOrder.BIG_ENDIAN)
        buf.put(TAG_FILE_CHUNK)
        buf.putInt(transferId)
        buf.put(chunk, 0, length)
        return buf.array()
    }

    fun decodeFileChunk(bytes: ByteArray): FileChunk? {
        if (bytes.size < 5 || bytes[0] != TAG_FILE_CHUNK) return null
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.BIG_ENDIAN)
        buf.get()
        val transferId = buf.int
        val payload = ByteArray(bytes.size - 5)
        buf.get(payload)
        return FileChunk(transferId, payload)
    }
}
