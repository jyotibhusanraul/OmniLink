package com.omnilink.mobile.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.omnilink.mobile.R
import com.omnilink.mobile.cast.PhoneMicService
import com.omnilink.mobile.cast.ScreenCastService
import com.omnilink.mobile.databinding.ActivityMainBinding
import com.omnilink.mobile.net.ApkUpdateInfo
import com.omnilink.mobile.net.DiscoveredHost
import com.omnilink.mobile.net.DiscoveryClient
import com.omnilink.mobile.net.OmniLinkConnection
import com.omnilink.mobile.net.OmniLinkProtocol
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var discoveryClient: DiscoveryClient

    private val qrLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@registerForActivityResult
        val content = result.data?.getStringExtra("qr_text") ?: return@registerForActivityResult
        try {
            val obj = JSONObject(content)
            val ipsArr = obj.optJSONArray("ips")
            val candidateIps = mutableListOf<String>()
            if (ipsArr != null) {
                for (i in 0 until ipsArr.length()) {
                    val ip = ipsArr.optString(i).trim()
                    if (ip.isNotEmpty()) candidateIps.add(ip)
                }
            }
            val port = obj.optInt("port", OmniLinkProtocol.DEFAULT_WS_PORT)
            val pin = obj.optString("pin", "")
            if (candidateIps.isNotEmpty()) {
                binding.etHostIp.setText(candidateIps[0])
                binding.etPin.setText(pin)
                saveLastTarget(candidateIps[0], pin)
                OmniLinkConnection.connectSmart(candidateIps, port, pin, "Wi-Fi (QR)")
            } else {
                Toast.makeText(this, "No IP address found in QR code", Toast.LENGTH_SHORT).show()
            }
        } catch (_: Exception) {
            Toast.makeText(this, "Not a valid OmniLink QR code", Toast.LENGTH_SHORT).show()
        }
    }

    private val cameraPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            qrLauncher.launch(Intent(this, QrScannerActivity::class.java))
        } else {
            Toast.makeText(this, "Camera permission is required to scan QR codes", Toast.LENGTH_SHORT).show()
        }
    }

    private var pendingCastAudioSource: String = "none"

    private val castLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svc = Intent(this, ScreenCastService::class.java).apply {
                action = ScreenCastService.ACTION_START
                putExtra(ScreenCastService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(ScreenCastService.EXTRA_DATA, result.data)
                putExtra(ScreenCastService.EXTRA_FPS, 22)
                putExtra(ScreenCastService.EXTRA_QUALITY, 65)
                putExtra(ScreenCastService.EXTRA_AUDIO_SOURCE, pendingCastAudioSource)
            }
            ContextCompat.startForegroundService(this, svc)
        } else {
            Toast.makeText(this, "Screen cast permission denied", Toast.LENGTH_SHORT).show()
        }
    }

    private val micOnlyPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            showMicModeDialog()
        } else {
            Toast.makeText(this, "Microphone permission required", Toast.LENGTH_SHORT).show()
        }
    }

    private val audioPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (!granted) {
            pendingCastAudioSource = "none"
            Toast.makeText(this, "Audio permission denied — casting video only", Toast.LENGTH_SHORT).show()
        }
        requestNotifThenProjection()
    }

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        launchMediaProjectionPrompt()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        InsetsHelper.applyNotchSafePadding(binding.mainScrollRoot, extraTopDp = 10, applyBottom = true)

        OmniLinkConnection.init(this)
        val prefs = getSharedPreferences("omnilink", Context.MODE_PRIVATE)
        prefs.getString("last_ip", null)?.let { binding.etHostIp.setText(it) }
        prefs.getString("last_pin", null)?.let { binding.etPin.setText(it) }

        discoveryClient = DiscoveryClient(this)

        binding.btnConnectWifi.setOnClickListener {
            val rawIp = binding.etHostIp.text?.toString()?.trim().orEmpty()
            val pin = binding.etPin.text?.toString()?.trim().orEmpty()
            val (cleanIp, port) = OmniLinkConnection.sanitizeHost(rawIp)
            if (cleanIp.isEmpty()) {
                Toast.makeText(this, "Enter the Windows PC IP address", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            binding.etHostIp.setText(cleanIp)
            saveLastTarget(cleanIp, pin)
            OmniLinkConnection.connect(cleanIp, port, pin, "Wi-Fi / IP")
        }

        binding.btnConnectUsb.setOnClickListener {
            val pin = binding.etPin.text?.toString()?.trim().orEmpty()
            saveLastTarget("127.0.0.1", pin)
            OmniLinkConnection.connect("127.0.0.1", OmniLinkProtocol.DEFAULT_WS_PORT, pin, "USB (ADB)")
        }

        binding.btnScanQr.setOnClickListener {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED
            ) {
                qrLauncher.launch(Intent(this, QrScannerActivity::class.java))
            } else {
                cameraPermLauncher.launch(Manifest.permission.CAMERA)
            }
        }

        binding.btnDisconnect.setOnClickListener {
            stopScreenCast()
            stopPhoneMic()
            OmniLinkConnection.disconnect()
        }

        binding.btnUpgradeFromPc.setOnClickListener {
            openApkDownloadFromPc()
        }

        OmniLinkConnection.onUpdatePushedFromPc = { info ->
            runOnUiThread { promptApkUpdate(info) }
        }

        binding.cardRemoteDesktop.setOnClickListener {
            if (requireConnected()) startActivity(Intent(this, RemoteDesktopActivity::class.java))
        }

        binding.cardTrackpad.setOnClickListener {
            if (requireConnected()) startActivity(Intent(this, TrackpadKeyboardActivity::class.java))
        }

        binding.cardGamepad.setOnClickListener {
            if (requireConnected()) startActivity(Intent(this, GamepadActivity::class.java))
        }

        binding.cardPhoneMic.setOnClickListener {
            if (!requireConnected()) return@setOnClickListener
            if (OmniLinkConnection.state.value.isMicStreaming) {
                stopPhoneMic()
            } else if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED
            ) {
                micOnlyPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
            } else {
                showMicModeDialog()
            }
        }

        binding.cardAppDock.setOnClickListener {
            if (requireConnected()) startActivity(Intent(this, StreamDeckActivity::class.java))
        }

        binding.cardSystemTools.setOnClickListener {
            if (requireConnected()) startActivity(Intent(this, SystemToolsActivity::class.java))
        }

        binding.cardCastPhone.setOnClickListener {
            if (!requireConnected()) return@setOnClickListener
            if (OmniLinkConnection.state.value.isCastingPhone) {
                stopScreenCast()
            } else {
                requestCastStart()
            }
        }

        lifecycleScope.launch {
            OmniLinkConnection.state.collectLatest { st ->
                val statusLabel = when (st.status) {
                    "Connected" -> "Connected · ${st.hostName} (${st.transport})"
                    "Connecting" -> "Connecting to ${st.hostIp}..."
                    "Reconnecting" -> "Reconnecting (${st.hostIp})..."
                    "Authenticating" -> "Verifying PIN..."
                    "Error" -> "Connection Failed"
                    else -> "Not Connected"
                }
                binding.tvStatus.text = statusLabel
                binding.tvStatus.setTextColor(
                    ContextCompat.getColor(
                        this@MainActivity,
                        when (st.status) {
                            "Connected" -> R.color.success
                            "Error" -> R.color.danger
                            "Connecting", "Reconnecting", "Authenticating" -> R.color.accent
                            else -> R.color.text_primary
                        }
                    )
                )

                binding.btnDisconnect.visibility =
                    if (st.status == "Connected" || st.status == "Connecting" || st.status == "Reconnecting") View.VISIBLE else View.GONE

                if (!st.error.isNullOrEmpty() && (st.status == "Error" || st.status == "Reconnecting")) {
                    binding.tvErrorBanner.text = st.error
                    binding.tvErrorBanner.visibility = View.VISIBLE
                } else {
                    binding.tvErrorBanner.visibility = View.GONE
                }

                val myVersionCode = try {
                    packageManager.getPackageInfo(packageName, 0).longVersionCode.toInt()
                } catch (_: Exception) { 1 }
                if (st.status == "Connected" && st.latestApk.available) {
                    binding.btnUpgradeFromPc.visibility = View.VISIBLE
                    binding.btnUpgradeFromPc.text = if (st.latestApk.versionCode > myVersionCode) {
                        "⬆️ New Update Ready (v${st.latestApk.versionName}) — Tap to Upgrade"
                    } else {
                        "⬇️ Re-download APK from PC (v${st.latestApk.versionName})"
                    }
                } else {
                    binding.btnUpgradeFromPc.visibility = View.GONE
                }

                binding.tvLatency.text = if (st.latencyMs > 0) "${st.latencyMs} ms" else "-- ms"

                if (st.isCastingPhone) {
                    binding.tvCastCardTitle.text = "Stop Casting"
                    binding.tvCastCardSub.text = "Mirroring active"
                    binding.cardCastPhone.strokeColor = ContextCompat.getColor(this@MainActivity, R.color.success)
                } else {
                    binding.tvCastCardTitle.text = "Cast Phone"
                    binding.tvCastCardSub.text = "Mirror to Windows"
                    binding.cardCastPhone.strokeColor = 0xFF223562.toInt()
                }

                if (st.isMicStreaming) {
                    binding.tvMicCardTitle.text = "Stop Phone Mic (Live)"
                    binding.tvMicCardSub.text = "Streaming mic audio to Windows / BT Speaker"
                    binding.cardPhoneMic.strokeColor = ContextCompat.getColor(this@MainActivity, R.color.success)
                } else {
                    binding.tvMicCardTitle.text = "Phone Mic → PC / BT Speaker"
                    binding.tvMicCardSub.text = "Speak in stereo to PC/Bluetooth speakers or Virtual Mic"
                    binding.cardPhoneMic.strokeColor = 0xFF223562.toInt()
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        discoveryClient.start { hosts ->
            runOnUiThread { renderDiscoveredHosts(hosts) }
        }
    }

    override fun onStop() {
        super.onStop()
        discoveryClient.stop()
    }

    private fun renderDiscoveredHosts(hosts: List<DiscoveredHost>) {
        binding.discoveredContainer.removeAllViews()
        binding.tvDiscoveredHint.text = if (hosts.isEmpty()) {
            "Nearby PCs (auto-scanning Wi-Fi / Hotspot)..."
        } else {
            "Tap a discovered PC to connect:"
        }
        for (host in hosts) {
            val primaryIp = host.ips.firstOrNull() ?: continue
            val btn = MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
                text = "💻 ${host.hostname} · $primaryIp"
                isAllCaps = false
                setOnClickListener {
                    binding.etHostIp.setText(primaryIp)
                    val pin = binding.etPin.text?.toString()?.trim().orEmpty()
                    saveLastTarget(primaryIp, pin)
                    OmniLinkConnection.connectSmart(host.ips, host.port, pin, "Wi-Fi Auto")
                }
            }
            binding.discoveredContainer.addView(btn)
        }
    }

    private fun saveLastTarget(ip: String, pin: String) {
        getSharedPreferences("omnilink", Context.MODE_PRIVATE).edit()
            .putString("last_ip", ip)
            .putString("last_pin", pin)
            .apply()
    }

    private fun requireConnected(): Boolean {
        if (!OmniLinkConnection.isConnected()) {
            Toast.makeText(this, "Connect to OmniLink PC first", Toast.LENGTH_SHORT).show()
            return false
        }
        return true
    }

    private fun openApkDownloadFromPc() {
        val ip = OmniLinkConnection.state.value.hostIp.ifEmpty {
            binding.etHostIp.text?.toString()?.trim().orEmpty()
        }
        if (ip.isEmpty()) {
            Toast.makeText(this, "Connect to PC first", Toast.LENGTH_SHORT).show()
            return
        }
        val url = "http://$ip:${OmniLinkProtocol.DEFAULT_WS_PORT}/omnilink-latest.apk"
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    }

    private fun promptApkUpdate(info: ApkUpdateInfo) {
        AlertDialog.Builder(this)
            .setTitle("App Update Available (v${info.versionName})")
            .setMessage("Download and install the latest OmniLink Mobile APK directly from your PC?")
            .setPositiveButton("Download & Update") { _, _ -> openApkDownloadFromPc() }
            .setNegativeButton("Later", null)
            .show()
    }

    private fun showMicModeDialog() {
        val options = arrayOf(
            "Stereo Mic Boost (1.5x · Rich BT/PC Speaker & Mic)",
            "Standard Stereo Mic (1.0x · Natural Voice)",
            "High Gain Megaphone (2.2x · Loud Speaker Output)"
        )
        val gains = floatArrayOf(1.5f, 1.0f, 2.2f)
        AlertDialog.Builder(this)
            .setTitle("Start Phone Mic → Windows")
            .setItems(options) { _, which ->
                val svc = Intent(this, PhoneMicService::class.java).apply {
                    action = PhoneMicService.ACTION_START
                    putExtra(PhoneMicService.EXTRA_STEREO, true)
                    putExtra(PhoneMicService.EXTRA_GAIN, gains[which])
                }
                ContextCompat.startForegroundService(this, svc)
                Toast.makeText(this, "Phone Mic streaming to Windows!", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun stopPhoneMic() {
        val svc = Intent(this, PhoneMicService::class.java).apply {
            action = PhoneMicService.ACTION_STOP
        }
        startService(svc)
    }

    private fun requestCastStart() {
        // Go straight to Cast without any sound popup; audio routing is controlled from OmniLink PC!
        pendingCastAudioSource = if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED
        ) "internal" else "none"

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            pendingCastAudioSource = "internal"
            audioPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
        } else {
            requestNotifThenProjection()
        }
    }

    private fun requestNotifThenProjection() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            launchMediaProjectionPrompt()
        }
    }

    private fun launchMediaProjectionPrompt() {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        castLauncher.launch(mpm.createScreenCaptureIntent())
    }

    private fun stopScreenCast() {
        val svc = Intent(this, ScreenCastService::class.java).apply {
            action = ScreenCastService.ACTION_STOP
        }
        startService(svc)
    }
}
