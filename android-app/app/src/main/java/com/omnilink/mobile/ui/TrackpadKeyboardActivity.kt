package com.omnilink.mobile.ui

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.omnilink.mobile.R
import com.omnilink.mobile.databinding.ActivityTrackpadKeyboardBinding
import com.omnilink.mobile.net.OmniLinkConnection
import kotlin.math.abs

class TrackpadKeyboardActivity : AppCompatActivity(), SensorEventListener {

    private enum class Page { MOUSE, KEYBOARD, AIR }

    private lateinit var binding: ActivityTrackpadKeyboardBinding
    private lateinit var sensorManager: SensorManager
    private var gyroSensor: Sensor? = null
    private var accelSensor: Sensor? = null

    private var activePage: Page = Page.MOUSE
    private var airMouseEnabled = false
    private var airInvertY = false
    private var suppressAirUntilMs = 0L
    private var currentMouseSens = 1.8f
    private var currentAirSens = 2.0f

    private val activeHeldKeys = mutableSetOf<String>()
    private var vibrator: Vibrator? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityTrackpadKeyboardBinding.inflate(layoutInflater)
        setContentView(binding.root)

        InsetsHelper.applyNotchSafePadding(binding.tpRoot, extraTopDp = 10, applyBottom = true)

        sensorManager = getSystemService(Context.SENSOR_SERVICE) as SensorManager
        gyroSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
        accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

        binding.pcKeyboardContainer.activeKeyHoldsProvider = { activeHeldKeys.size }

        val prefs = getSharedPreferences("omnilink", Context.MODE_PRIVATE)
        currentMouseSens = prefs.getFloat("mouse_sens", 1.8f).coerceIn(0.3f, 5.0f)
        currentAirSens = prefs.getFloat("air_sens", 2.0f).coerceIn(0.4f, 5.0f)

        applyMouseSensitivity(currentMouseSens)
        binding.sbSensitivity.progress = ((currentMouseSens - 0.3f) * 10f).toInt().coerceIn(0, 47)

        applyAirSensitivity(currentAirSens)
        binding.sbAirSensitivity.progress = ((currentAirSens - 0.4f) * 10f).toInt().coerceIn(0, 46)

        binding.btnTpBack.setOnClickListener { finish() }
        binding.btnTpApps.setOnClickListener { startActivity(Intent(this, StreamDeckActivity::class.java)) }

        binding.sbSensitivity.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                val v = 0.3f + (progress / 10f)
                applyMouseSensitivity(v)
                prefs.edit().putFloat("mouse_sens", v).apply()
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })

        binding.sbAirSensitivity.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                val v = 0.4f + (progress / 10f)
                applyAirSensitivity(v)
                prefs.edit().putFloat("air_sens", v).apply()
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })

        binding.chkAirInvertY.setOnCheckedChangeListener { _, checked ->
            airInvertY = checked
        }

        binding.btnAirToggleHero.setOnClickListener {
            toggleAirMouse(!airMouseEnabled)
        }

        binding.tbMouseOverKb.setOnCheckedChangeListener { _, isChecked ->
            binding.pcKeyboardContainer.mouseOverKeyboardEnabled = isChecked
        }

        bindHoldButton(binding.btnMouseLeft, "left")
        bindHoldButton(binding.btnMouseMiddle, "middle")
        bindClickButton(binding.btnMouseRight, "right")
        bindHoldButton(binding.btnAirLeftClick, "left")
        bindClickButton(binding.btnAirRightClick, "right")

        binding.btnTpSendText.setOnClickListener { pushText() }
        binding.etTpText.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                pushText()
                true
            } else false
        }

        setupRadialSettingOrb()
        buildFullScreenPcKeyboard()
        switchPage(Page.MOUSE)
    }

    private fun applyMouseSensitivity(sens: Float) {
        currentMouseSens = sens
        binding.trackpadView.sensitivity = sens
        binding.pcKeyboardContainer.sensitivity = sens
        binding.tvSensitivityVal.text = String.format("%.1fx", sens)
    }

    private fun applyAirSensitivity(sens: Float) {
        currentAirSens = sens
        binding.tvAirSensVal.text = String.format("%.1fx", sens)
    }

    private fun switchPage(page: Page) {
        activePage = page
        binding.mouseModeContainer.visibility = if (page == Page.MOUSE) View.VISIBLE else View.GONE
        binding.keyboardModeContainer.visibility = if (page == Page.KEYBOARD) View.VISIBLE else View.GONE
        binding.airModeContainer.visibility = if (page == Page.AIR) View.VISIBLE else View.GONE

        binding.tvActivePageTitle.text = when (page) {
            Page.MOUSE -> "Mouse Trackpad"
            Page.KEYBOARD -> "Full Glass Keyboard"
            Page.AIR -> "Air Mouse Studio"
        }
    }

    private fun toggleAirMouse(enable: Boolean) {
        airMouseEnabled = enable
        sensorManager.unregisterListener(this)
        if (enable) {
            val chosen = gyroSensor ?: accelSensor
            if (chosen != null) {
                sensorManager.registerListener(this, chosen, SensorManager.SENSOR_DELAY_GAME)
                binding.btnAirToggleHero.text = "✨ AIR MOUSE: ON\nWave Phone to Steer Cursor"
                binding.btnAirToggleHero.setBackgroundColor(ContextCompat.getColor(this, R.color.success))
            } else {
                Toast.makeText(this, "No motion sensor available", Toast.LENGTH_SHORT).show()
                airMouseEnabled = false
            }
        } else {
            binding.btnAirToggleHero.text = "✨ AIR MOUSE: OFF\nTap to Enable Motion Pointer"
            binding.btnAirToggleHero.setBackgroundColor(ContextCompat.getColor(this, R.color.accent_strong))
        }
    }

    private fun setupRadialSettingOrb() {
        binding.radialWheelView.onSliceSelected = { slice ->
            when (slice.id) {
                "mouse" -> switchPage(Page.MOUSE)
                "keyboard" -> switchPage(Page.KEYBOARD)
                "air" -> {
                    switchPage(Page.AIR)
                    if (!airMouseEnabled) toggleAirMouse(true)
                }
                "deck" -> startActivity(Intent(this, StreamDeckActivity::class.java))
                "shortcuts" -> AppDockDialog.showShortcuts(this)
            }
        }

        FloatingOrbHelper.attachCapsule(
            rootView = binding.tpRoot,
            capsuleView = binding.tpSettingCapsule,
            dragHandle = binding.btnTpDragHandle,
            orbTrigger = binding.btnTpOrbTrigger,
            radialWheel = binding.radialWheelView,
            prefsKeyPrefix = "tp_capsule"
        )
    }

    private fun bindHoldButton(btn: Button, mouseBtn: String) {
        btn.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    suppressAirUntilMs = System.currentTimeMillis() + 90L
                    OmniLinkConnection.sendMouseButton(mouseBtn, "down")
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    OmniLinkConnection.sendMouseButton(mouseBtn, "up")
                }
            }
            false
        }
    }

    private fun bindClickButton(btn: Button, mouseBtn: String) {
        btn.setOnClickListener {
            suppressAirUntilMs = System.currentTimeMillis() + 180L
            OmniLinkConnection.sendMouseButton(mouseBtn, "click")
        }
    }

    private fun pushText() {
        val text = binding.etTpText.text?.toString().orEmpty()
        if (text.isNotEmpty()) {
            OmniLinkConnection.sendText(text)
            binding.etTpText.setText("")
        }
    }

    private fun buildFullScreenPcKeyboard() {
        val rows = listOf(
            listOf("ESC", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "DEL"),
            listOf("BACKQUOTE", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "BACKSPACE"),
            listOf("TAB", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\"),
            listOf("CAPSLOCK", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "ENTER"),
            listOf("SHIFT", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "PRINTSCREEN", "UP"),
            listOf("CTRL", "WIN", "ALT", "SPACE", "HOME", "END", "PGUP", "PGDN", "LEFT", "DOWN", "RIGHT")
        )

        val keyAliases = mapOf(
            "-" to "MINUS",
            "=" to "EQUAL",
            "[" to "LBRACKET",
            "]" to "RBRACKET",
            "\\" to "BACKSLASH",
            ";" to "SEMICOLON",
            "'" to "QUOTE",
            "," to "COMMA",
            "." to "PERIOD",
            "/" to "SLASH"
        )

        val labelOverrides = mapOf(
            "BACKQUOTE" to "`",
            "BACKSPACE" to "⌫",
            "CAPSLOCK" to "CAPS",
            "PRINTSCREEN" to "PRT",
            "UP" to "▲",
            "DOWN" to "▼",
            "LEFT" to "◀",
            "RIGHT" to "▶"
        )

        for (rowKeys in rows) {
            val rowLayout = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    0,
                    1.0f
                )
            }
            for (rawKey in rowKeys) {
                val vkKey = keyAliases[rawKey] ?: rawKey
                val weight = when (rawKey) {
                    "SPACE" -> 3.2f
                    "BACKSPACE", "ENTER", "SHIFT" -> 1.55f
                    else -> 1.0f
                }
                val btn = Button(this).apply {
                    text = labelOverrides[rawKey] ?: rawKey
                    textSize = 11.5f
                    setPadding(0, 0, 0, 0)
                    isAllCaps = false
                    setTextColor(Color.parseColor("#E2E8F0"))
                    setBackgroundResource(R.drawable.bg_glass_key)
                    layoutParams = LinearLayout.LayoutParams(
                        0,
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        weight
                    ).apply {
                        setMargins(1, 2, 1, 2)
                    }
                    setOnTouchListener { v, event ->
                        when (event.actionMasked) {
                            MotionEvent.ACTION_DOWN -> {
                                v.setBackgroundResource(R.drawable.bg_glass_key_pressed)
                                if (activeHeldKeys.add(vkKey)) {
                                    OmniLinkConnection.sendKey(vkKey, "down")
                                    vibrateKeyTap()
                                }
                                true
                            }

                            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                                v.setBackgroundResource(R.drawable.bg_glass_key)
                                if (activeHeldKeys.remove(vkKey)) {
                                    OmniLinkConnection.sendKey(vkKey, "up")
                                }
                                true
                            }

                            else -> true
                        }
                    }
                }
                rowLayout.addView(btn)
            }
            binding.pcKeyboardContainer.addView(rowLayout)
        }
    }

    private fun vibrateKeyTap() {
        val vib = vibrator ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vib.vibrate(VibrationEffect.createOneShot(12, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vib.vibrate(12)
            }
        } catch (_: Exception) {
        }
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (!airMouseEnabled || event == null) return
        if (System.currentTimeMillis() < suppressAirUntilMs) return
        val ySign = if (airInvertY) -1f else 1f
        if (event.sensor.type == Sensor.TYPE_GYROSCOPE) {
            val yaw = -event.values[2]
            val pitch = -event.values[0] * ySign
            val sens = currentAirSens * 14f
            if (abs(yaw) > 0.04f || abs(pitch) > 0.04f) {
                OmniLinkConnection.sendMouseMoveRel(yaw * sens, pitch * sens)
            }
        } else if (event.sensor.type == Sensor.TYPE_ACCELEROMETER) {
            val tiltX = -event.values[0]
            val tiltY = (event.values[1] - 4.5f) * ySign
            if (abs(tiltX) > 1.2f || abs(tiltY) > 1.2f) {
                OmniLinkConnection.sendMouseMoveRel(tiltX * currentAirSens * 1.4f, tiltY * currentAirSens * 1.4f)
            }
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onResume() {
        super.onResume()
        OmniLinkConnection.sendMode("trackpad_keyboard")
        if (airMouseEnabled) {
            val chosen = gyroSensor ?: accelSensor
            if (chosen != null) sensorManager.registerListener(this, chosen, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    override fun onPause() {
        sensorManager.unregisterListener(this)
        for (k in activeHeldKeys.toList()) {
            OmniLinkConnection.sendKey(k, "up")
        }
        activeHeldKeys.clear()
        super.onPause()
    }
}
