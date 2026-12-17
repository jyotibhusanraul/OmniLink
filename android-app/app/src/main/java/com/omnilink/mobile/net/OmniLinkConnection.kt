package com.omnilink.mobile.net

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import okhttp3.*
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

data class MonitorInfo(
    val index: Int,
    val name: String,
    val width: Int,
    val height: Int
)

data class DockApp(
    val id: String,
    val name: String,
    val icon: String,
    val command: String,
    val favorite: Boolean = false
)

data class ApkUpdateInfo(
    val available: Boolean = false,
    val versionCode: Int = 0,
    val versionName: String = "",
    val sizeBytes: Long = 0L
)

data class ConnectionState(
    val status: String = "Disconnected", // Disconnected, Connecting, Authenticating, Connected, Error
    val hostIp: String = "",
    val hostName: String = "",
    val transport: String = "",
    val latencyMs: Long = 0,
    val error: String? = null,
    val monitors: List<MonitorInfo> = emptyList(),
    val appDock: List<DockApp> = emptyList(),
    val latestApk: ApkUpdateInfo = ApkUpdateInfo(),
    val isCastingPhone: Boolean = false,
    val isMicStreaming: Boolean = false
)

object OmniLinkConnection {
    private val client = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private var webSocket: WebSocket? = null
    private var appContext: Context? = null
    private var pingJob: Job? = null
    private var reconnectJob: Job? = null
    private var pendingPin: String = ""
    private var currentTransport: String = "Wi-Fi"

    private var lastCandidateIps: List<String> = emptyList()
    private var lastPort: Int = OmniLinkProtocol.DEFAULT_WS_PORT
    private var userInitiatedDisconnect: Boolean = true
    private var authRejected: Boolean = false
    private var reconnectAttempt: Int = 0

    private val _state = MutableStateFlow(ConnectionState())
    val state: StateFlow<ConnectionState> = _state

    var onDesktopFrame: ((OmniLinkProtocol.VideoFrame) -> Unit)? = null
    var onClipboardReceived: ((String) -> Unit)? = null
    var onTransferStatus: ((String) -> Unit)? = null
    var onCastAudioRouteChanged: ((String) -> Unit)? = null
    var onPhoneVolumeCommand: ((enabled: Boolean, pct: Int) -> Unit)? = null
    var onCastConfigFromPc: ((fps: Int, quality: Int, maxDim: Int) -> Unit)? = null
    var onStopCastFromPc: (() -> Unit)? = null
    var onUpdatePushedFromPc: ((ApkUpdateInfo) -> Unit)? = null

    @Volatile
    var desiredPhoneSoundEnabled: Boolean = true
    @Volatile
    var desiredPhoneVolumePct: Int = -1
    @Volatile
    var desiredStreamToPc: Boolean = true

    var autoSyncClipboard: Boolean = false
    private var lastWrittenClip: String = ""
    private var pcAudioTrack: AudioTrack? = null
    var pcAudioPlaying: Boolean = false
        private set

    private val transferIdCounter = AtomicInteger(1000)

    private data class IncomingFile(
        val name: String,
        val size: Long,
        val stream: OutputStream,
        var received: Long = 0L
    )

    private val incomingFiles = ConcurrentHashMap<Int, IncomingFile>()

    fun init(context: Context) {
        if (appContext == null) {
            appContext = context.applicationContext
        }
    }

    fun connectSmart(ips: List<String>, port: Int, pin: String, transport: String) {
        val cleaned = ips.map { sanitizeHost(it).first }.filter { it.isNotEmpty() }.distinct()
        if (cleaned.isEmpty()) {
            _state.value = ConnectionState(status = "Error", error = "No valid IP address provided")
            return
        }
        lastCandidateIps = cleaned
        lastPort = port
        pendingPin = pin.trim()
        currentTransport = transport
        userInitiatedDisconnect = false
        authRejected = false

        if (cleaned.size == 1) {
            openSocket(cleaned[0], port, pendingPin, transport)
            return
        }

        closeCurrentSocketOnly()
        _state.value = _state.value.copy(
            status = "Connecting",
            hostIp = cleaned.joinToString(", "),
            transport = transport,
            error = null
        )

        CoroutineScope(Dispatchers.IO).launch {
            val reachableIp = findFirstReachableIp(cleaned, port)
            withContext(Dispatchers.Main) {
                if (userInitiatedDisconnect) return@withContext
                if (reachableIp != null) {
                    openSocket(reachableIp, port, pendingPin, transport)
                } else {
                    scheduleAutoReconnect("Cannot reach ${cleaned.joinToString(" / ")}:$port")
                }
            }
        }
    }

    private suspend fun findFirstReachableIp(ips: List<String>, port: Int): String? = coroutineScope {
        val jobs = ips.map { ip ->
            async(Dispatchers.IO) {
                try {
                    Socket().use { sock ->
                        sock.connect(InetSocketAddress(ip, port), 1600)
                        ip
                    }
                } catch (_: Exception) {
                    null
                }
            }
        }
        for (j in jobs) {
            val res = j.await()
            if (res != null) return@coroutineScope res
        }
        null
    }

    fun sanitizeHost(raw: String, defaultPort: Int = OmniLinkProtocol.DEFAULT_WS_PORT): Pair<String, Int> {
        var s = raw.trim()
            .removePrefix("ws://")
            .removePrefix("wss://")
            .removePrefix("http://")
            .removePrefix("https://")
            .substringBefore("/")
            .trim()
        var port = defaultPort
        if (s.contains(":")) {
            val parts = s.split(":")
            s = parts[0].trim()
            parts.getOrNull(1)?.toIntOrNull()?.let { port = it }
        }
        return s to port
    }

    fun connect(rawHost: String, port: Int, pin: String, transport: String) {
        val (host, resolvedPort) = sanitizeHost(rawHost, port)
        if (host.isEmpty()) {
            _state.value = ConnectionState(status = "Error", error = "Enter a valid PC IP address")
            return
        }
        lastCandidateIps = listOf(host)
        lastPort = resolvedPort
        pendingPin = pin.trim()
        currentTransport = transport
        userInitiatedDisconnect = false
        authRejected = false
        reconnectAttempt = 0
        openSocket(host, resolvedPort, pendingPin, transport)
    }

    private fun closeCurrentSocketOnly() {
        pingJob?.cancel()
        pingJob = null
        try {
            webSocket?.close(1000, "Replacing socket")
        } catch (_: Exception) {
        }
        webSocket = null
    }

    private fun openSocket(host: String, resolvedPort: Int, pin: String, transport: String) {
        reconnectJob?.cancel()
        closeCurrentSocketOnly()
        pendingPin = pin.trim()
        currentTransport = transport
        _state.value = _state.value.copy(
            status = if (reconnectAttempt > 0) "Reconnecting" else "Connecting",
            hostIp = host,
            transport = transport
        )

        val request = Request.Builder()
            .url("ws://$host:$resolvedPort")
            .build()

        webSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                if (ws !== webSocket) return
                _state.value = _state.value.copy(status = "Authenticating", error = null)
            }

            override fun onMessage(ws: WebSocket, text: String) {
                if (ws !== webSocket) return
                handleTextMessage(ws, text)
            }

            override fun onMessage(ws: WebSocket, bytes: ByteString) {
                if (ws !== webSocket) return
                val arr = bytes.toByteArray()
                if (arr.isEmpty()) return
                when (arr[0]) {
                    OmniLinkProtocol.TAG_PC_SCREEN -> {
                        OmniLinkProtocol.decodeVideoFrame(arr)?.let { frame ->
                            onDesktopFrame?.invoke(frame)
                        }
                    }
                    OmniLinkProtocol.TAG_FILE_CHUNK -> {
                        OmniLinkProtocol.decodeFileChunk(arr)?.let { chunk ->
                            incomingFiles[chunk.transferId]?.let { entry ->
                                entry.stream.write(chunk.payload)
                                entry.received += chunk.payload.size
                            }
                        }
                    }
                    OmniLinkProtocol.TAG_AUDIO_PCM -> {
                        if (pcAudioPlaying) {
                            OmniLinkProtocol.decodeAudioFrame(arr)?.let { af ->
                                playPcAudioFrame(af)
                            }
                        }
                    }
                }
            }

            override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                ws.close(1000, null)
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                if (ws !== webSocket) return
                if (!userInitiatedDisconnect && !authRejected) {
                    scheduleAutoReconnect("Connection closed")
                } else {
                    cleanupSocket("Disconnected", null)
                }
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                if (ws !== webSocket) return
                val ip = _state.value.hostIp
                val friendly = when {
                    t is java.net.SocketTimeoutException || t is java.net.ConnectException ->
                        "Cannot reach $ip — Check same Wi-Fi/Hotspot and click 'Allow Firewall' in OmniLink PC."
                    else -> t.message ?: "Connection failed"
                }
                if (!userInitiatedDisconnect && !authRejected) {
                    scheduleAutoReconnect(friendly)
                } else {
                    cleanupSocket("Error", friendly)
                }
            }
        })
    }

    private fun scheduleAutoReconnect(reason: String) {
        pingJob?.cancel()
        pingJob = null
        webSocket = null
        if (userInitiatedDisconnect || authRejected || lastCandidateIps.isEmpty()) {
            cleanupSocket("Error", reason)
            return
        }
        reconnectAttempt++
        val delayMs = when {
            reconnectAttempt <= 2 -> 1500L
            reconnectAttempt <= 5 -> 3000L
            else -> 5000L
        }
        _state.value = _state.value.copy(
            status = "Reconnecting",
            error = "Attempt #$reconnectAttempt · $reason",
            isCastingPhone = false
        )
        reconnectJob?.cancel()
        reconnectJob = CoroutineScope(Dispatchers.Main).launch {
            delay(delayMs)
            if (userInitiatedDisconnect || authRejected) return@launch
            if (lastCandidateIps.size == 1) {
                openSocket(lastCandidateIps[0], lastPort, pendingPin, currentTransport)
            } else {
                val ips = lastCandidateIps
                val port = lastPort
                val reachable = withContext(Dispatchers.IO) { findFirstReachableIp(ips, port) }
                if (!userInitiatedDisconnect && !authRejected) {
                    if (reachable != null) openSocket(reachable, port, pendingPin, currentTransport)
                    else scheduleAutoReconnect("Host unreachable")
                }
            }
        }
    }

    fun disconnect() {
        userInitiatedDisconnect = true
        authRejected = false
        reconnectJob?.cancel()
        reconnectJob = null
        setPcAudioEnabled(false)
        pingJob?.cancel()
        pingJob = null
        try {
            webSocket?.close(1000, "User disconnected")
        } catch (_: Exception) {
        }
        webSocket = null
        appContext?.let { ctx ->
            try {
                ctx.stopService(Intent(ctx, OmniLinkBackgroundService::class.java))
            } catch (_: Exception) {
            }
        }
        _state.value = ConnectionState(status = "Disconnected")
    }

    fun launchApp(appId: String) {
        sendJson(JSONObject().put("type", "launch_app").put("appId", appId))
    }

    fun pullClipboardFromPc() {
        sendJson(JSONObject().put("type", "clipboard_pull"))
    }

    fun setPcAudioEnabled(enabled: Boolean) {
        pcAudioPlaying = enabled
        if (enabled) {
            sendJson(JSONObject().put("type", "pc_audio_start"))
        } else {
            sendJson(JSONObject().put("type", "pc_audio_stop"))
            try {
                pcAudioTrack?.stop()
                pcAudioTrack?.release()
            } catch (_: Exception) {
            }
            pcAudioTrack = null
        }
    }

    private fun playPcAudioFrame(af: OmniLinkProtocol.AudioFrame) {
        try {
            var track = pcAudioTrack
            if (track == null) {
                val sr = af.sampleRate.coerceIn(16000, 48000)
                val chConfig = if (af.channels >= 2) AudioFormat.CHANNEL_OUT_STEREO else AudioFormat.CHANNEL_OUT_MONO
                val minBuf = AudioTrack.getMinBufferSize(sr, chConfig, AudioFormat.ENCODING_PCM_16BIT).coerceAtLeast(4096)
                track = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(sr)
                            .setChannelMask(chConfig)
                            .build()
                    )
                    .setBufferSizeInBytes(minBuf * 2)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
                track.play()
                pcAudioTrack = track
            }
            track.write(af.pcmBytes, 0, af.pcmBytes.size)
        } catch (_: Exception) {
        }
    }

    fun setCastingPhone(active: Boolean) {
        _state.value = _state.value.copy(isCastingPhone = active)
        if (!active) {
            sendJson(JSONObject().put("type", "cast_stopped"))
        }
    }

    fun setMicStreaming(active: Boolean) {
        _state.value = _state.value.copy(isMicStreaming = active)
        sendJson(JSONObject().put("type", if (active) "mic_started" else "mic_stopped"))
    }

    fun isConnected(): Boolean = _state.value.status == "Connected"

    fun sendJson(obj: JSONObject): Boolean {
        val ws = webSocket ?: return false
        return ws.send(obj.toString())
    }

    fun getQueueSize(): Long = webSocket?.queueSize() ?: 0L

    fun sendBinary(bytes: ByteArray): Boolean {
        val ws = webSocket ?: return false
        if (ws.queueSize() > 2_000_000L) return false
        return ws.send(bytes.toByteString())
    }

    fun sendCastFrameBinary(bytes: ByteArray): Boolean {
        val ws = webSocket ?: return false
        if (ws.queueSize() > 160_000L) return false
        return ws.send(bytes.toByteString())
    }

    fun sendMode(mode: String) {
        sendJson(JSONObject().put("type", "mode_change").put("mode", mode))
    }

    private var pendingMouseDx = 0f
    private var pendingMouseDy = 0f
    private var lastMouseSendNs = 0L

    fun sendMouseMoveRel(dx: Float, dy: Float) {
        synchronized(this) {
            pendingMouseDx += dx
            pendingMouseDy += dy
            val nowNs = System.nanoTime()
            // Coalesce high-rate sensor/trackpad events to ~60Hz (16ms) with backpressure guard
            if ((nowNs - lastMouseSendNs) < 16_000_000L) return
            val ws = webSocket ?: return
            if (ws.queueSize() > 64_000L) return
            val sendDx = pendingMouseDx
            val sendDy = pendingMouseDy
            if (kotlin.math.abs(sendDx) < 0.05f && kotlin.math.abs(sendDy) < 0.05f) return
            pendingMouseDx = 0f
            pendingMouseDy = 0f
            lastMouseSendNs = nowNs
            ws.send(JSONObject().put("type", "mouse_move_rel").put("dx", sendDx).put("dy", sendDy).toString())
        }
    }

    fun sendMouseMoveAbs(nx: Float, ny: Float) {
        sendJson(JSONObject().put("type", "mouse_move_abs").put("x", nx).put("y", ny))
    }

    fun sendMouseButton(button: String, action: String, nx: Float? = null, ny: Float? = null) {
        val obj = JSONObject()
            .put("type", "mouse_button")
            .put("button", button)
            .put("action", action)
        if (nx != null && ny != null) {
            obj.put("x", nx).put("y", ny)
        }
        sendJson(obj)
    }

    fun sendMouseScroll(dx: Float, dy: Float) {
        sendJson(JSONObject().put("type", "mouse_scroll").put("dx", dx).put("dy", dy))
    }

    fun sendKey(key: String, action: String = "tap") {
        sendJson(JSONObject().put("type", "key_event").put("key", key).put("action", action))
    }

    fun sendKeyCombo(keys: List<String>) {
        sendJson(JSONObject().put("type", "key_combo").put("keys", JSONArray(keys)))
    }

    fun sendText(text: String) {
        sendJson(JSONObject().put("type", "text_input").put("text", text))
    }

    fun sendSystemAction(action: String) {
        sendJson(JSONObject().put("type", "system_action").put("action", action))
    }

    fun sendClipboard(text: String) {
        sendJson(JSONObject().put("type", "clipboard_set").put("text", text))
    }

    private var lastGamepadBtnMask: Map<String, Boolean> = emptyMap()
    private var lastGamepadStickSendNs: Long = 0L

    fun sendGamepadState(
        skin: String,
        lx: Float,
        ly: Float,
        rx: Float,
        ry: Float,
        lt: Float,
        rt: Float,
        buttons: Map<String, Boolean>
    ) {
        val nowNs = System.nanoTime()
        val buttonsChanged = buttons != lastGamepadBtnMask
        // Buttons send instantaneously (0ms); continuous analog stick moves coalesce at ~120Hz (8ms)
        if (!buttonsChanged && (nowNs - lastGamepadStickSendNs) < 8_000_000L) {
            return
        }
        lastGamepadBtnMask = buttons
        lastGamepadStickSendNs = nowNs
        val pkt = OmniLinkProtocol.encodeGamepadState(skin, lx, ly, rx, ry, lt, rt, buttons)
        webSocket?.send(pkt.toByteString())
    }

    fun sendFileUri(context: Context, uri: Uri) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                var fileName = "mobile_file_${System.currentTimeMillis()}"
                var fileSize = 0L
                context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (cursor.moveToFirst()) {
                        if (nameIdx >= 0) fileName = cursor.getString(nameIdx)
                        if (sizeIdx >= 0) fileSize = cursor.getLong(sizeIdx)
                    }
                }

                val transferId = transferIdCounter.incrementAndGet()
                sendJson(
                    JSONObject()
                        .put("type", "file_start")
                        .put("transferId", transferId)
                        .put("name", fileName)
                        .put("size", fileSize)
                )
                onTransferStatus?.invoke("Sending $fileName...")

                val buf = ByteArray(64 * 1024)
                var sent = 0L
                context.contentResolver.openInputStream(uri)?.use { input ->
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        val packet = OmniLinkProtocol.encodeFileChunk(transferId, buf, read)
                        while ((webSocket?.queueSize() ?: 0L) > 2_000_000L && isConnected()) {
                            delay(15)
                        }
                        webSocket?.send(packet.toByteString())
                        sent += read
                    }
                }
                sendJson(JSONObject().put("type", "file_end").put("transferId", transferId))
                onTransferStatus?.invoke("Sent $fileName (${sent / 1024} KB)")
            } catch (e: Exception) {
                onTransferStatus?.invoke("Send failed: ${e.message}")
            }
        }
    }

    private fun handleTextMessage(ws: WebSocket, text: String) {
        try {
            val msg = JSONObject(text)
            when (msg.optString("type")) {
                "hello" -> {
                    val hostName = msg.optString("hostname", "Windows PC")
                    val monitors = parseMonitors(msg.optJSONArray("monitors"))
                    _state.value = _state.value.copy(hostName = hostName, monitors = monitors)
                    ws.send(
                        JSONObject()
                            .put("type", "auth")
                            .put("pin", pendingPin)
                            .put("deviceName", Build.MODEL)
                            .put("deviceModel", "${Build.MANUFACTURER} ${Build.MODEL}")
                            .put("transport", currentTransport)
                            .toString()
                    )
                }

                "auth_result" -> {
                    if (msg.optBoolean("ok", false)) {
                        reconnectAttempt = 0
                        authRejected = false
                        val monitors = parseMonitors(msg.optJSONArray("monitors"))
                        val dock = parseDock(msg.optJSONArray("appDock"))
                        val apkInfo = parseApkUpdate(msg.optJSONObject("latestApk"))
                        val hostName = msg.optString("hostname", _state.value.hostName)
                        _state.value = _state.value.copy(
                            status = "Connected",
                            hostName = hostName,
                            monitors = monitors,
                            appDock = dock,
                            latestApk = apkInfo,
                            error = null
                        )
                        startBackgroundKeepAlive(hostName)
                        startPingLoop()
                    } else {
                        authRejected = true
                        _state.value = _state.value.copy(
                            status = "Error",
                            error = msg.optString("error", "Invalid PIN")
                        )
                        ws.close(1000, "Auth failed")
                    }
                }

                "cast_audio_route" -> {
                    val target = msg.optString("target", "both")
                    desiredStreamToPc = (target != "phone")
                    if (msg.has("phoneSound")) {
                        desiredPhoneSoundEnabled = msg.optBoolean("phoneSound", true)
                    } else if (target == "pc") {
                        desiredPhoneSoundEnabled = false
                    } else if (target == "phone" || target == "both") {
                        desiredPhoneSoundEnabled = true
                    }
                    onCastAudioRouteChanged?.invoke(target)
                }

                "phone_sound_control" -> {
                    val enabled = msg.optBoolean("enabled", true)
                    val pct = msg.optInt("volumePct", -1)
                    desiredPhoneSoundEnabled = enabled
                    if (pct in 0..100) desiredPhoneVolumePct = pct
                    onPhoneVolumeCommand?.invoke(enabled, pct)
                }

                "cast_config" -> {
                    val fps = msg.optInt("fps", 30)
                    val quality = msg.optInt("quality", 62)
                    val maxDim = msg.optInt("maxDim", 840)
                    onCastConfigFromPc?.invoke(fps, quality, maxDim)
                }

                "stop_cast_from_pc" -> {
                    onStopCastFromPc?.invoke()
                }

                "update_available" -> {
                    val apkInfo = parseApkUpdate(msg.put("available", true))
                    _state.value = _state.value.copy(latestApk = apkInfo)
                    onUpdatePushedFromPc?.invoke(apkInfo)
                }

                "pong" -> {
                    val sentTs = msg.optLong("ts", 0L)
                    if (sentTs > 0) {
                        _state.value = _state.value.copy(latencyMs = (System.currentTimeMillis() - sentTs).coerceAtLeast(1))
                    }
                }

                "app_dock_update" -> {
                    val dock = parseDock(msg.optJSONArray("appDock"))
                    _state.value = _state.value.copy(appDock = dock)
                }

                "clipboard_sync" -> {
                    val clipText = msg.optString("text", "")
                    if (clipText.isNotEmpty()) {
                        if (autoSyncClipboard) {
                            applyLocalClipboard(clipText)
                        }
                        onClipboardReceived?.invoke(clipText)
                    }
                }

                "file_start" -> {
                    val id = msg.optInt("transferId")
                    val name = msg.optString("name", "received_${System.currentTimeMillis()}")
                    val size = msg.optLong("size", 0L)
                    openIncomingFileStream(name)?.let { os ->
                        incomingFiles[id] = IncomingFile(name, size, os)
                        onTransferStatus?.invoke("Receiving $name...")
                    }
                }

                "file_end" -> {
                    val id = msg.optInt("transferId")
                    incomingFiles.remove(id)?.let { entry ->
                        entry.stream.flush()
                        entry.stream.close()
                        onTransferStatus?.invoke("Saved ${entry.name} to Downloads/OmniLink")
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun parseMonitors(arr: JSONArray?): List<MonitorInfo> {
        if (arr == null) return emptyList()
        val list = mutableListOf<MonitorInfo>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            list.add(
                MonitorInfo(
                    index = o.optInt("index", i),
                    name = o.optString("name", "Display ${i + 1}"),
                    width = o.optInt("width", 1920),
                    height = o.optInt("height", 1080)
                )
            )
        }
        return list
    }

    private fun parseApkUpdate(obj: JSONObject?): ApkUpdateInfo {
        if (obj == null) return ApkUpdateInfo()
        return ApkUpdateInfo(
            available = obj.optBoolean("available", false),
            versionCode = obj.optInt("versionCode", 0),
            versionName = obj.optString("versionName", ""),
            sizeBytes = obj.optLong("sizeBytes", 0L)
        )
    }

    private fun parseDock(arr: JSONArray?): List<DockApp> {
        if (arr == null) return emptyList()
        val list = mutableListOf<DockApp>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            list.add(
                DockApp(
                    id = o.optString("id", ""),
                    name = o.optString("name", "App"),
                    icon = o.optString("icon", "🚀"),
                    command = o.optString("command", ""),
                    favorite = o.optBoolean("favorite", false)
                )
            )
        }
        return list
    }

    private fun startBackgroundKeepAlive(hostName: String) {
        val ctx = appContext ?: return
        try {
            val svc = Intent(ctx, OmniLinkBackgroundService::class.java).apply {
                action = OmniLinkBackgroundService.ACTION_START
                putExtra(OmniLinkBackgroundService.EXTRA_HOST, hostName)
            }
            ContextCompat.startForegroundService(ctx, svc)
        } catch (_: Exception) {
        }
    }

    private fun openIncomingFileStream(fileName: String): OutputStream? {
        val ctx = appContext ?: return null
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/OmniLink")
                }
                val uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                uri?.let { ctx.contentResolver.openOutputStream(it) }
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "OmniLink")
                dir.mkdirs()
                FileOutputStream(File(dir, fileName))
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun applyLocalClipboard(text: String) {
        if (text == lastWrittenClip) return
        val ctx = appContext ?: return
        CoroutineScope(Dispatchers.Main).launch {
            try {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return@launch
                val current = cm.primaryClip?.getItemAt(0)?.coerceToText(ctx)?.toString()
                if (current == text) {
                    lastWrittenClip = text
                    return@launch
                }
                lastWrittenClip = text
                cm.setPrimaryClip(ClipData.newPlainText("OmniLink", text))
            } catch (_: Exception) {
            }
        }
    }

    private fun startPingLoop() {
        pingJob?.cancel()
        pingJob = CoroutineScope(Dispatchers.IO).launch {
            while (isActive && isConnected()) {
                sendJson(JSONObject().put("type", "ping").put("ts", System.currentTimeMillis()))
                delay(2500)
            }
        }
    }

    private fun cleanupSocket(status: String, error: String?) {
        setPcAudioEnabled(false)
        pingJob?.cancel()
        pingJob = null
        webSocket = null
        appContext?.let { ctx ->
            try {
                ctx.stopService(Intent(ctx, OmniLinkBackgroundService::class.java))
            } catch (_: Exception) {
            }
        }
        _state.value = _state.value.copy(
            status = status,
            error = error,
            isCastingPhone = false,
            isMicStreaming = false
        )
    }
}
