package com.omnilink.mobile.ui

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.MotionEvent
import android.view.View

/**
 * Dual-zone Floating Setting Capsule:
 * - [dragHandle]: touch & drag immediately anywhere on screen (top, bottom, left, right, corners, center) and saves position.
 * - [orbTrigger]: press immediately opens the adaptive radial wheel (0ms lag);
 *                 slide toward an option & release to activate;
 *                 release without hovering an option to close immediately.
 */
object FloatingOrbHelper {

    fun attachCapsule(
        rootView: View,
        capsuleView: View,
        dragHandle: View,
        orbTrigger: View,
        radialWheel: RadialWheelView,
        prefsKeyPrefix: String,
        onBeforeShowWheel: () -> Unit = {}
    ) {
        val ctx = capsuleView.context
        val prefs = ctx.getSharedPreferences("omnilink", Context.MODE_PRIVATE)
        val vibrator = ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

        // Restore saved position once laid out
        rootView.post {
            val savedX = prefs.getFloat("${prefsKeyPrefix}_x", -1f)
            val savedY = prefs.getFloat("${prefsKeyPrefix}_y", -1f)
            if (savedX >= 0f && savedY >= 0f && rootView.width > 0 && rootView.height > 0) {
                capsuleView.x = savedX.coerceIn(0f, (rootView.width - capsuleView.width).toFloat().coerceAtLeast(0f))
                capsuleView.y = savedY.coerceIn(0f, (rootView.height - capsuleView.height).toFloat().coerceAtLeast(0f))
            }
        }

        // Zone 1: Dedicated 0ms Drag Handle -> place the capsule anywhere around the screen
        var downRawX = 0f
        var downRawY = 0f
        var startX = 0f
        var startY = 0f

        dragHandle.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    radialWheel.hideWheel()
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    startX = capsuleView.x
                    startY = capsuleView.y
                    pulse(vibrator, 12)
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    val maxX = (rootView.width - capsuleView.width).toFloat().coerceAtLeast(0f)
                    val maxY = (rootView.height - capsuleView.height).toFloat().coerceAtLeast(0f)
                    capsuleView.x = (startX + (ev.rawX - downRawX)).coerceIn(0f, maxX)
                    capsuleView.y = (startY + (ev.rawY - downRawY)).coerceIn(0f, maxY)
                    true
                }

                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    prefs.edit()
                        .putFloat("${prefsKeyPrefix}_x", capsuleView.x)
                        .putFloat("${prefsKeyPrefix}_y", capsuleView.y)
                        .apply()
                    true
                }

                else -> false
            }
        }

        // Zone 2: Dedicated Setting Orb -> 0ms press-open, slide-select, release-close
        orbTrigger.setOnTouchListener { v, ev ->
            val wheelX = capsuleView.x + v.x + ev.x
            val wheelY = capsuleView.y + v.y + ev.y

            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    pulse(vibrator, 16)
                    onBeforeShowWheel()
                    val cx = capsuleView.x + v.x + v.width / 2f
                    val cy = capsuleView.y + v.y + v.height / 2f
                    radialWheel.showAt(cx, cy)
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    radialWheel.updateDragPointer(wheelX, wheelY)
                    true
                }

                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    val selected = radialWheel.releaseDragPointer(wheelX, wheelY)
                    if (!selected) {
                        radialWheel.hideWheel()
                    }
                    true
                }

                else -> false
            }
        }
    }

    private fun pulse(vib: Vibrator?, ms: Long) {
        if (vib == null) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vib.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vib.vibrate(ms)
            }
        } catch (_: Exception) {
        }
    }
}
