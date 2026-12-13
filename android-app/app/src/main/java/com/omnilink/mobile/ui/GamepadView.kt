package com.omnilink.mobile.ui

import android.content.Context
import android.graphics.*
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import kotlin.math.hypot

class GamepadView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    enum class Skin { XBOX, PSP, RACING }

    var skin: Skin = Skin.XBOX
        set(value) {
            field = value
            resetInputs()
            invalidate()
        }

    var hapticsEnabled: Boolean = true
    var gyroSteeringX: Float = 0f
        set(value) {
            field = value.coerceIn(-1f, 1f)
            if (skin == Skin.RACING) invalidate()
        }

    var onStateChanged: ((
        skin: String,
        lx: Float,
        ly: Float,
        rx: Float,
        ry: Float,
        lt: Float,
        rt: Float,
        buttons: Map<String, Boolean>
    ) -> Unit)? = null

    private data class RectButton(
        val id: String,
        val label: String,
        val rect: RectF,
        val color: Int = Color.parseColor("#1E293B"),
        val isRound: Boolean = true
    )

    private data class StickArea(
        val id: String,
        var cx: Float,
        var cy: Float,
        var radius: Float,
        var x: Float = 0f,
        var y: Float = 0f,
        var pointerId: Int = -1
    )

    private val buttons = mutableListOf<RectButton>()
    private val leftStick = StickArea("L", 0f, 0f, 100f)
    private val rightStick = StickArea("R", 0f, 0f, 100f)

    private val pointerButtons = mutableMapOf<Int, String>()
    private val pressedState = mutableMapOf<String, Boolean>()

    private val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

    private val basePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 4f
        color = Color.parseColor("#475569")
    }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        layoutControls(w.toFloat(), h.toFloat())
    }

    private fun layoutControls(w: Float, h: Float) {
        buttons.clear()
        val u = minOf(w / 16f, h / 9f)

        // Shoulders & Triggers top bar
        if (skin == Skin.PSP) {
            buttons.add(RectButton("L", "L", RectF(u * 0.5f, u * 0.3f, u * 3.8f, u * 1.4f), Color.parseColor("#334155"), false))
            buttons.add(RectButton("R", "R", RectF(w - u * 3.8f, u * 0.3f, w - u * 0.5f, u * 1.4f), Color.parseColor("#334155"), false))
        } else {
            buttons.add(RectButton("LT", "LT", RectF(u * 0.5f, u * 0.3f, u * 2.5f, u * 1.35f), Color.parseColor("#334155"), false))
            buttons.add(RectButton("LB", "LB", RectF(u * 2.7f, u * 0.3f, u * 4.7f, u * 1.35f), Color.parseColor("#1E293B"), false))
            buttons.add(RectButton("RB", "RB", RectF(w - u * 4.7f, u * 0.3f, w - u * 2.7f, u * 1.35f), Color.parseColor("#1E293B"), false))
            buttons.add(RectButton("RT", "RT", RectF(w - u * 2.5f, u * 0.3f, w - u * 0.5f, u * 1.35f), Color.parseColor("#334155"), false))
        }

        // Center menu buttons
        val midX = w / 2f
        val selectLabel = if (skin == Skin.PSP) "SELECT" else "BACK"
        val startLabel = "START"
        val homeLabel = if (skin == Skin.PSP) "HOME" else "GUIDE"
        buttons.add(RectButton(selectLabel, selectLabel, RectF(midX - u * 3.1f, u * 0.5f, midX - u * 1.1f, u * 1.4f), Color.parseColor("#1E293B"), false))
        buttons.add(RectButton(homeLabel, homeLabel, RectF(midX - u * 0.9f, u * 0.5f, midX + u * 0.9f, u * 1.4f), Color.parseColor("#0284C7"), true))
        buttons.add(RectButton(startLabel, startLabel, RectF(midX + u * 1.1f, u * 0.5f, midX + u * 3.1f, u * 1.4f), Color.parseColor("#1E293B"), false))

        if (skin == Skin.RACING) {
            // Pedals + Handbrake + Nitro
            buttons.add(RectButton("LT", "BRAKE", RectF(u * 0.7f, h - u * 4.2f, u * 3.6f, h - u * 0.8f), Color.parseColor("#991B1B"), false))
            buttons.add(RectButton("RT", "GAS", RectF(w - u * 3.6f, h - u * 4.2f, w - u * 0.7f, h - u * 0.8f), Color.parseColor("#166534"), false))
            buttons.add(RectButton("A", "HANDBRAKE", RectF(u * 4.1f, h - u * 2.7f, u * 6.4f, h - u * 0.9f), Color.parseColor("#B45309"), false))
            buttons.add(RectButton("B", "NITRO", RectF(w - u * 6.4f, h - u * 2.7f, w - u * 4.1f, h - u * 0.9f), Color.parseColor("#1D4ED8"), false))
            return
        }

        // D-Pad (Left side)
        val dpCx = if (skin == Skin.PSP) u * 2.4f else u * 2.6f
        val dpCy = if (skin == Skin.PSP) h * 0.44f else h * 0.65f
        val dpS = u * 0.9f
        buttons.add(RectButton("DPAD_UP", "▲", RectF(dpCx - dpS * 0.6f, dpCy - dpS * 1.7f, dpCx + dpS * 0.6f, dpCy - dpS * 0.5f), Color.parseColor("#1E293B"), false))
        buttons.add(RectButton("DPAD_DOWN", "▼", RectF(dpCx - dpS * 0.6f, dpCy + dpS * 0.5f, dpCx + dpS * 0.6f, dpCy + dpS * 1.7f), Color.parseColor("#1E293B"), false))
        buttons.add(RectButton("DPAD_LEFT", "◀", RectF(dpCx - dpS * 1.7f, dpCy - dpS * 0.6f, dpCx - dpS * 0.5f, dpCy + dpS * 0.6f), Color.parseColor("#1E293B"), false))
        buttons.add(RectButton("DPAD_RIGHT", "▶", RectF(dpCx + dpS * 0.5f, dpCy - dpS * 0.6f, dpCx + dpS * 1.7f, dpCy + dpS * 0.6f), Color.parseColor("#1E293B"), false))

        // Left Stick
        leftStick.cx = if (skin == Skin.PSP) u * 2.8f else u * 5.2f
        leftStick.cy = if (skin == Skin.PSP) h * 0.77f else h * 0.42f
        leftStick.radius = u * 1.45f

        // Right Stick (Xbox only)
        rightStick.cx = w - u * 5.3f
        rightStick.cy = h * 0.70f
        rightStick.radius = u * 1.35f

        // Face Buttons (Right side)
        val fbCx = w - u * 2.6f
        val fbCy = h * 0.46f
        val r = u * 0.78f
        val d = u * 1.35f

        if (skin == Skin.PSP) {
            buttons.add(RectButton("TRIANGLE", "△", RectF(fbCx - r, fbCy - d - r, fbCx + r, fbCy - d + r), Color.parseColor("#0F766E")))
            buttons.add(RectButton("CIRCLE", "○", RectF(fbCx + d - r, fbCy - r, fbCx + d + r, fbCy + r), Color.parseColor("#BE123C")))
            buttons.add(RectButton("CROSS", "×", RectF(fbCx - r, fbCy + d - r, fbCx + r, fbCy + d + r), Color.parseColor("#1D4ED8")))
            buttons.add(RectButton("SQUARE", "□", RectF(fbCx - d - r, fbCy - r, fbCx - d + r, fbCy + r), Color.parseColor("#A21CAF")))
        } else {
            buttons.add(RectButton("Y", "Y", RectF(fbCx - r, fbCy - d - r, fbCx + r, fbCy - d + r), Color.parseColor("#CA8A04")))
            buttons.add(RectButton("B", "B", RectF(fbCx + d - r, fbCy - r, fbCx + d + r, fbCy + r), Color.parseColor("#DC2626")))
            buttons.add(RectButton("A", "A", RectF(fbCx - r, fbCy + d - r, fbCx + r, fbCy + d + r), Color.parseColor("#16A34A")))
            buttons.add(RectButton("X", "X", RectF(fbCx - d - r, fbCy - r, fbCx - d + r, fbCy + r), Color.parseColor("#2563EB")))
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawColor(Color.parseColor("#0B1020"))

        if (skin == Skin.RACING) {
            // Draw gyro steering wheel indicator in center
            val cx = width / 2f
            val cy = height * 0.56f
            val wheelR = minOf(width, height) * 0.22f
            strokePaint.color = Color.parseColor("#38BDF8")
            strokePaint.strokeWidth = 10f
            canvas.drawCircle(cx, cy, wheelR, strokePaint)
            canvas.save()
            canvas.rotate(gyroSteeringX * 65f, cx, cy)
            canvas.drawLine(cx - wheelR, cy, cx + wheelR, cy, strokePaint)
            canvas.drawLine(cx, cy, cx, cy + wheelR, strokePaint)
            canvas.restore()
            strokePaint.strokeWidth = 4f
            strokePaint.color = Color.parseColor("#475569")
            textPaint.textSize = 34f
            canvas.drawText("TILT PHONE TO STEER", cx, cy - wheelR - 24f, textPaint)
        } else {
            drawStick(canvas, leftStick, if (skin == Skin.PSP) "ANALOG" else "L")
            if (skin == Skin.XBOX) {
                drawStick(canvas, rightStick, "R")
            }
        }

        for (btn in buttons) {
            val isPressed = pressedState[btn.id] == true
            basePaint.color = if (isPressed) Color.parseColor("#38BDF8") else btn.color
            if (btn.isRound) {
                canvas.drawOval(btn.rect, basePaint)
                canvas.drawOval(btn.rect, strokePaint)
            } else {
                canvas.drawRoundRect(btn.rect, 18f, 18f, basePaint)
                canvas.drawRoundRect(btn.rect, 18f, 18f, strokePaint)
            }
            textPaint.textSize = (btn.rect.height() * 0.42f).coerceIn(22f, 44f)
            val fm = textPaint.fontMetrics
            val ty = btn.rect.centerY() - (fm.ascent + fm.descent) / 2f
            canvas.drawText(btn.label, btn.rect.centerX(), ty, textPaint)
        }
    }

    private fun drawStick(canvas: Canvas, stick: StickArea, label: String) {
        basePaint.color = Color.parseColor("#111827")
        canvas.drawCircle(stick.cx, stick.cy, stick.radius, basePaint)
        canvas.drawCircle(stick.cx, stick.cy, stick.radius, strokePaint)

        val kx = stick.cx + stick.x * (stick.radius * 0.6f)
        val ky = stick.cy + stick.y * (stick.radius * 0.6f)
        basePaint.color = if (stick.pointerId >= 0) Color.parseColor("#38BDF8") else Color.parseColor("#334155")
        canvas.drawCircle(kx, ky, stick.radius * 0.42f, basePaint)
        textPaint.textSize = 28f
        canvas.drawText(label, kx, ky + 10f, textPaint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val action = event.actionMasked
        val idx = event.actionIndex

        when (action) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                val pid = event.getPointerId(idx)
                val x = event.getX(idx)
                val y = event.getY(idx)

                if (skin != Skin.RACING && leftStick.pointerId == -1 &&
                    hypot(x - leftStick.cx, y - leftStick.cy) <= leftStick.radius * 1.25f
                ) {
                    leftStick.pointerId = pid
                    updateStick(leftStick, x, y)
                } else if (skin == Skin.XBOX && rightStick.pointerId == -1 &&
                    hypot(x - rightStick.cx, y - rightStick.cy) <= rightStick.radius * 1.25f
                ) {
                    rightStick.pointerId = pid
                    updateStick(rightStick, x, y)
                } else {
                    val hit = buttons.firstOrNull { it.rect.contains(x, y) }
                    if (hit != null) {
                        pointerButtons[pid] = hit.id
                        pressedState[hit.id] = true
                        vibrateTap()
                    }
                }
            }

            MotionEvent.ACTION_MOVE -> {
                for (i in 0 until event.pointerCount) {
                    val pid = event.getPointerId(i)
                    val x = event.getX(i)
                    val y = event.getY(i)
                    if (pid == leftStick.pointerId) {
                        updateStick(leftStick, x, y)
                    } else if (pid == rightStick.pointerId) {
                        updateStick(rightStick, x, y)
                    }
                }
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_CANCEL -> {
                val pid = event.getPointerId(idx)
                if (pid == leftStick.pointerId) {
                    leftStick.pointerId = -1
                    leftStick.x = 0f
                    leftStick.y = 0f
                } else if (pid == rightStick.pointerId) {
                    rightStick.pointerId = -1
                    rightStick.x = 0f
                    rightStick.y = 0f
                }
                pointerButtons.remove(pid)?.let { btnId ->
                    pressedState[btnId] = pointerButtons.containsValue(btnId)
                }
            }
        }

        emitCurrentState()
        invalidate()
        return true
    }

    private fun updateStick(stick: StickArea, px: Float, py: Float) {
        val dx = px - stick.cx
        val dy = py - stick.cy
        val dist = hypot(dx, dy)
        val maxR = stick.radius * 0.75f
        val clamped = minOf(dist, maxR)
        val scale = if (dist > 0f) clamped / dist else 0f
        stick.x = ((dx * scale) / maxR).coerceIn(-1f, 1f)
        stick.y = ((dy * scale) / maxR).coerceIn(-1f, 1f)
    }

    fun emitCurrentState() {
        val lt = if (pressedState["LT"] == true) 1f else 0f
        val rt = if (pressedState["RT"] == true) 1f else 0f
        val lx = if (skin == Skin.RACING) gyroSteeringX else leftStick.x
        val ly = if (skin == Skin.RACING) 0f else leftStick.y
        onStateChanged?.invoke(
            skin.name.lowercase(),
            lx,
            ly,
            rightStick.x,
            rightStick.y,
            lt,
            rt,
            pressedState.toMap()
        )
    }

    private fun resetInputs() {
        leftStick.pointerId = -1
        leftStick.x = 0f
        leftStick.y = 0f
        rightStick.pointerId = -1
        rightStick.x = 0f
        rightStick.y = 0f
        pointerButtons.clear()
        pressedState.clear()
    }

    private fun vibrateTap() {
        if (!hapticsEnabled || vibrator == null) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(18, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(18)
            }
        } catch (_: Exception) {
        }
    }
}
