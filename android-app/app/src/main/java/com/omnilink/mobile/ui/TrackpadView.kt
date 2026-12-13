package com.omnilink.mobile.ui

import android.content.Context
import android.graphics.*
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import com.omnilink.mobile.net.OmniLinkConnection
import kotlin.math.abs
import kotlin.math.hypot

class TrackpadView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    var sensitivity: Float = 1.8f

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#121931") }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#334155")
        style = Paint.Style.STROKE
        strokeWidth = 3f
    }
    private val hintPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#64748B")
        textSize = 36f
        textAlign = Paint.Align.CENTER
    }
    private val touchPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#4438BDF8")
    }

    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var moved = false
    private var maxPointers = 0
    private var draggingLeft = false
    private var lastTapMs = 0L
    private var activeTouchX = -1f
    private var activeTouchY = -1f

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val rect = RectF(6f, 6f, width - 6f, height - 6f)
        canvas.drawRoundRect(rect, 32f, 32f, bgPaint)
        canvas.drawRoundRect(rect, 32f, 32f, borderPaint)
        canvas.drawText(
            "Trackpad · 1-Finger Tap = Click · 2-Finger Tap = Right Click · 2-Finger Swipe = Scroll",
            width / 2f,
            height / 2f,
            hintPaint
        )
        if (activeTouchX >= 0f) {
            canvas.drawCircle(activeTouchX, activeTouchY, 54f, touchPaint)
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                lastX = event.x
                lastY = event.y
                moved = false
                maxPointers = 1
                activeTouchX = event.x
                activeTouchY = event.y
                if (System.currentTimeMillis() - lastTapMs < 240L) {
                    draggingLeft = true
                    OmniLinkConnection.sendMouseButton("left", "down")
                }
                invalidate()
            }

            MotionEvent.ACTION_POINTER_DOWN -> {
                maxPointers = maxOf(maxPointers, event.pointerCount)
            }

            MotionEvent.ACTION_MOVE -> {
                maxPointers = maxOf(maxPointers, event.pointerCount)
                val dx = event.x - lastX
                val dy = event.y - lastY
                if (hypot(event.x - downX, event.y - downY) > 10f) moved = true

                if (event.pointerCount >= 2) {
                    if (abs(dx) > 1.5f || abs(dy) > 1.5f) {
                        OmniLinkConnection.sendMouseScroll(dx / 65f, -dy / 45f)
                    }
                } else {
                    OmniLinkConnection.sendMouseMoveRel(dx * sensitivity, dy * sensitivity)
                }
                lastX = event.x
                lastY = event.y
                activeTouchX = event.x
                activeTouchY = event.y
                invalidate()
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                activeTouchX = -1f
                activeTouchY = -1f
                if (draggingLeft) {
                    OmniLinkConnection.sendMouseButton("left", "up")
                    draggingLeft = false
                } else if (!moved) {
                    if (maxPointers >= 2) {
                        OmniLinkConnection.sendMouseButton("right", "click")
                    } else {
                        OmniLinkConnection.sendMouseButton("left", "click")
                        lastTapMs = System.currentTimeMillis()
                    }
                }
                invalidate()
            }
        }
        return true
    }
}
