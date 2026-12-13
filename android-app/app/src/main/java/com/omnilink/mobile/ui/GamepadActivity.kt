package com.omnilink.mobile.ui

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.omnilink.mobile.databinding.ActivityGamepadBinding
import com.omnilink.mobile.net.OmniLinkConnection
import org.json.JSONObject

class GamepadActivity : AppCompatActivity(), SensorEventListener {

    private lateinit var binding: ActivityGamepadBinding
    private lateinit var sensorManager: SensorManager
    private var accelSensor: Sensor? = null

    private val skins = listOf(
        GamepadView.Skin.XBOX to "Skin: Xbox 360",
        GamepadView.Skin.PSP to "Skin: PSP Classic",
        GamepadView.Skin.RACING to "Skin: Gyro Wheel"
    )
    private var skinIdx = 0

    private val profiles = listOf(
        "ppsspp" to "Key: PPSSPP",
        "wasd_shooter" to "Key: WASD+Mouse",
        "racing" to "Key: Racing"
    )
    private var profileIdx = 0

    private val backends = listOf(
        "auto" to "Pad: Auto",
        "vigem" to "Pad: Xbox 360",
        "ds4" to "Pad: PS4 DS4",
        "keyboard" to "Pad: Keys"
    )
    private var backendIdx = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityGamepadBinding.inflate(layoutInflater)
        setContentView(binding.root)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        InsetsHelper.applyNotchSafePadding(binding.gpRoot, extraTopDp = 0, applyBottom = false)

        sensorManager = getSystemService(Context.SENSOR_SERVICE) as SensorManager
        accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)

        binding.gamepadView.onStateChanged = { skin, lx, ly, rx, ry, lt, rt, buttons ->
            OmniLinkConnection.sendGamepadState(skin, lx, ly, rx, ry, lt, rt, buttons)
        }

        binding.btnGpExit.setOnClickListener { finish() }

        binding.btnGpSkin.setOnClickListener {
            skinIdx = (skinIdx + 1) % skins.size
            val (skin, label) = skins[skinIdx]
            binding.gamepadView.skin = skin
            binding.btnGpSkin.text = label
            updateSensorRegistration()
        }

        binding.btnGpBackend.setOnClickListener {
            backendIdx = (backendIdx + 1) % backends.size
            val (mode, label) = backends[backendIdx]
            binding.btnGpBackend.text = label
            OmniLinkConnection.sendJson(JSONObject().put("type", "gamepad_mode").put("mode", mode))
        }

        binding.btnGpProfile.setOnClickListener {
            profileIdx = (profileIdx + 1) % profiles.size
            val (pid, label) = profiles[profileIdx]
            binding.btnGpProfile.text = label
            OmniLinkConnection.sendJson(JSONObject().put("type", "gamepad_profile").put("profileId", pid))
        }
    }

    private fun updateSensorRegistration() {
        sensorManager.unregisterListener(this)
        if (binding.gamepadView.skin == GamepadView.Skin.RACING && accelSensor != null) {
            sensorManager.registerListener(this, accelSensor, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event == null || binding.gamepadView.skin != GamepadView.Skin.RACING) return
        // In landscape, accelerometer Y axis tilts left/right like a steering wheel
        val steer = (event.values[1] / 6.5f).coerceIn(-1f, 1f)
        binding.gamepadView.gyroSteeringX = steer
        binding.gamepadView.emitCurrentState()
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onResume() {
        super.onResume()
        OmniLinkConnection.sendMode("gamepad")
        updateSensorRegistration()
    }

    override fun onPause() {
        sensorManager.unregisterListener(this)
        OmniLinkConnection.sendGamepadState("xbox", 0f, 0f, 0f, 0f, 0f, 0f, emptyMap())
        super.onPause()
    }
}
