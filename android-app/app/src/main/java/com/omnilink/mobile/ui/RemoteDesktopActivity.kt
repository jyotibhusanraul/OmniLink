package com.omnilink.mobile.ui

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import com.omnilink.mobile.databinding.ActivityRemoteDesktopBinding
import com.omnilink.mobile.net.OmniLinkConnection
import org.json.JSONObject

class RemoteDesktopActivity : AppCompatActivity() {

    private lateinit var binding: ActivityRemoteDesktopBinding
    private var activeMonitor = 0
    private var shrinkIdx = 0
    private val shrinkLevels = listOf(0.95f to "Safe Fit", 0.89f to "Compact", 1.0f to "Full 100%")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityRemoteDesktopBinding.inflate(layoutInflater)
        setContentView(binding.root)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        InsetsHelper.applyNotchSafePadding(binding.rdRoot, extraTopDp = 2, applyBottom = true)

        OmniLinkConnection.onDesktopFrame = { frame ->
            binding.remoteDesktopView.updateFrame(frame.jpegBytes)
        }

        binding.btnRdSendText.setOnClickListener { sendTypedText() }
        binding.etRdType.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                sendTypedText()
                true
            } else false
        }

        val quickKeys = listOf(
            "ESC" to listOf("ESC"),
            "TAB" to listOf("TAB"),
            "ENTER" to listOf("ENTER"),
            "BKSP" to listOf("BACKSPACE"),
            "DEL" to listOf("DELETE"),
            "CTRL+C" to listOf("CTRL", "C"),
            "CTRL+V" to listOf("CTRL", "V"),
            "CTRL+Z" to listOf("CTRL", "Z"),
            "ALT+F4" to listOf("ALT", "F4"),
            "WIN+D" to listOf("WIN", "D"),
            "↑" to listOf("UP"),
            "↓" to listOf("DOWN"),
            "←" to listOf("LEFT"),
            "→" to listOf("RIGHT"),
            "F5" to listOf("F5"),
            "F11" to listOf("F11")
        )
        for ((label, combo) in quickKeys) {
            val btn = Button(this).apply {
                text = label
                textSize = 11f
                setOnClickListener {
                    if (combo.size == 1) OmniLinkConnection.sendKey(combo[0], "tap")
                    else OmniLinkConnection.sendKeyCombo(combo)
                }
            }
            binding.rdQuickKeysRow.addView(btn)
        }

        setupRadialSettingOrb()
    }

    private fun setupRadialSettingOrb() {
        val refreshSlices = {
            val touchLabel = if (binding.remoteDesktopView.inputMode == RemoteDesktopView.InputMode.DIRECT_TOUCH) {
                "Cursor"
            } else {
                "Touch"
            }
            val soundLabel = if (OmniLinkConnection.pcAudioPlaying) "Mute PC" else "PC Sound"
            binding.rdRadialWheel.slices = listOf(
                RadialWheelView.Slice("mode", "🖱️", touchLabel),
                RadialWheelView.Slice("keyboard", "⌨️", "Keyboard"),
                RadialWheelView.Slice("monitor", "🖥️", "Monitor"),
                RadialWheelView.Slice("rclick", "🔘", "R-Click"),
                RadialWheelView.Slice("sound", "🔊", soundLabel),
                RadialWheelView.Slice("display", "📐", shrinkLevels[shrinkIdx].second),
                RadialWheelView.Slice("shortcuts", "⚡", "Shortcuts"),
                RadialWheelView.Slice("exit", "🚪", "Exit")
            )
        }
        refreshSlices()

        binding.rdRadialWheel.onSliceSelected = { slice ->
            when (slice.id) {
                "mode" -> {
                    val v = binding.remoteDesktopView
                    if (v.inputMode == RemoteDesktopView.InputMode.DIRECT_TOUCH) {
                        v.inputMode = RemoteDesktopView.InputMode.TRACKPAD
                        Toast.makeText(this, "Pointer / Cursor Mode", Toast.LENGTH_SHORT).show()
                    } else {
                        v.inputMode = RemoteDesktopView.InputMode.DIRECT_TOUCH
                        Toast.makeText(this, "Direct Screen Touch Mode", Toast.LENGTH_SHORT).show()
                    }
                }

                "keyboard" -> {
                    binding.rdKeyboardPanel.visibility =
                        if (binding.rdKeyboardPanel.visibility == View.VISIBLE) View.GONE else View.VISIBLE
                }

                "monitor" -> showMonitorPicker()

                "rclick" -> OmniLinkConnection.sendMouseButton("right", "click")

                "sound" -> {
                    val next = !OmniLinkConnection.pcAudioPlaying
                    OmniLinkConnection.setPcAudioEnabled(next)
                    Toast.makeText(this, if (next) "PC Audio: ON" else "PC Audio: OFF", Toast.LENGTH_SHORT).show()
                }

                "display" -> {
                    shrinkIdx = (shrinkIdx + 1) % shrinkLevels.size
                    val (factor, label) = shrinkLevels[shrinkIdx]
                    binding.remoteDesktopView.safeShrinkFactor = factor
                    binding.remoteDesktopView.resetZoom()
                    Toast.makeText(this, "Screen: $label", Toast.LENGTH_SHORT).show()
                }

                "shortcuts" -> AppDockDialog.showShortcuts(this)

                "exit" -> finish()
            }
        }

        FloatingOrbHelper.attachCapsule(
            rootView = binding.rdRoot,
            capsuleView = binding.rdSettingCapsule,
            dragHandle = binding.btnRdDragHandle,
            orbTrigger = binding.btnRdOrbTrigger,
            radialWheel = binding.rdRadialWheel,
            prefsKeyPrefix = "rd_capsule",
            onBeforeShowWheel = refreshSlices
        )
    }

    private fun showMonitorPicker() {
        val monitors = OmniLinkConnection.state.value.monitors
        if (monitors.isEmpty()) {
            Toast.makeText(this, "Only 1 monitor reported", Toast.LENGTH_SHORT).show()
            return
        }
        val names = monitors.map { it.name }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("Select Windows Monitor")
            .setSingleChoiceItems(names, activeMonitor.coerceIn(0, names.lastIndex)) { dlg, idx ->
                activeMonitor = idx
                OmniLinkConnection.sendJson(JSONObject().put("type", "select_monitor").put("monitorIndex", idx))
                dlg.dismiss()
            }
            .show()
    }

    private fun sendTypedText() {
        val txt = binding.etRdType.text?.toString().orEmpty()
        if (txt.isNotEmpty()) {
            OmniLinkConnection.sendText(txt)
            binding.etRdType.setText("")
        }
    }

    override fun onResume() {
        super.onResume()
        OmniLinkConnection.sendMode("remote_desktop")
        OmniLinkConnection.sendJson(
            JSONObject()
                .put("type", "stream_start")
                .put("monitorIndex", activeMonitor)
                .put("fps", 24)
                .put("quality", 0.65)
                .put("maxWidth", 1280)
        )
    }

    override fun onPause() {
        OmniLinkConnection.setPcAudioEnabled(false)
        OmniLinkConnection.sendJson(JSONObject().put("type", "stream_stop"))
        super.onPause()
    }

    override fun onDestroy() {
        OmniLinkConnection.onDesktopFrame = null
        super.onDestroy()
    }
}
