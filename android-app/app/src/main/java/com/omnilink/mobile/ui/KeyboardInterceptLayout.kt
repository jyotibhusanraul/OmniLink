package com.omnilink.mobile.ui

import android.content.Context
import android.util.AttributeSet
import android.view.MotionEvent
import android.widget.LinearLayout
import com.omnilink.mobile.net.OmniLinkConnection
import kotlin.math.abs
import kotlin.math.hypot

/**
 * Wraps the full-screen futuristic glass PC keyboard so dragging across keys
 * smoothly steers the mouse when Mouse-over-Keyboard is enabled, while
 * allowing multi-touch physical key holding (e.g. hold WIN + tap E).
 */
class KeyboardInterceptLayout @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : LinearLayout(context, attrs) {

    var mouseOverKeyboardEnabled: Boolean = true
    var sensitivity: Float = 1.8f
    var activeKeyHoldsProvider: (() -> Int)? = null

    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var maxPointers = 0
    private val dragThresholdPx = 18f * resources.displayMetrics.density

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        if (!mouseOverKeyboardEnabled) return false

        // Never hijack multi-touch combos while a modifier or key is physically held down
        if ((activeKeyHoldsProvider?.invoke() ?: 0) > 0 && ev.pointerCount >= 2) {
            return false
        }

        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = ev.x
                downY = ev.y
                lastX = ev.x
                lastY = ev.y
                maxPointers = 1
                return false
            }

            MotionEvent.ACTION_POINTER_DOWN -> {
                maxPointers = maxOf(maxPointers, ev.pointerCount)
                // Only intercept 2-finger scroll if no key is currently held
                return (activeKeyHoldsProvider?.invoke() ?: 0) == 0
            }

            MotionEvent.ACTION_MOVE -> {
                if ((activeKeyHoldsProvider?.invoke() ?: 0) > 0 && ev.pointerCount >= 2) {
                    return false
                }
                if (hypot(ev.x - downX, ev.y - downY) > dragThresholdPx) {
                    lastX = ev.x
                    lastY = ev.y
                    return true
                }
            }
        }
        return false
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!mouseOverKeyboardEnabled) return super.onTouchEvent(event)

        when (event.actionMasked) {
            MotionEvent.ACTION_POINTER_DOWN -> {
                maxPointers = maxOf(maxPointers, event.pointerCount)
            }

            MotionEvent.ACTION_MOVE -> {
                maxPointers = maxOf(maxPointers, event.pointerCount)
                val dx = event.x - lastX
                val dy = event.y - lastY
                if (event.pointerCount >= 2) {
                    if (abs(dx) > 1.5f || abs(dy) > 1.5f) {
                        OmniLinkConnection.sendMouseScroll(dx / 65f, -dy / 45f)
                    }
                } else {
                    OmniLinkConnection.sendMouseMoveRel(dx * sensitivity, dy * sensitivity)
                }
                lastX = event.x
                lastY = event.y
                return true
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (maxPointers >= 2 && hypot(event.x - downX, event.y - downY) <= dragThresholdPx) {
                    OmniLinkConnection.sendMouseButton("right", "click")
                }
                return true
            }
        }
        return true
    }
}
