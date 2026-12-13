package com.omnilink.mobile.ui

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.*
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import android.view.animation.LinearInterpolator
import android.view.animation.OvershootInterpolator
import kotlin.math.*

/**
 * Adaptive 360-degree / Edge-Aware Radial Wheel.
 * - In center: opens full 360° clockwise starting from 12 o'clock.
 * - Near Left/Right/Top/Bottom edges or corners: opens only across the
 *   unclipped inward arc (e.g., Right edge -> top through left to bottom),
 *   with staggered clockwise spring animation.
 */
class RadialWheelView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    data class Slice(
        val id: String,
        val icon: String,
        val label: String
    )

    private data class PlacedSlice(
        val slice: Slice,
        val angleDeg: Double
    )

    var slices: List<Slice> = listOf(
        Slice("mouse", "🖱️", "Mouse"),
        Slice("keyboard", "⌨️", "Keyboard"),
        Slice("air", "✨", "Air"),
        Slice("deck", "🎛️", "Deck"),
        Slice("shortcuts", "⚡", "Shortcuts")
    )

    var onSliceSelected: ((Slice) -> Unit)? = null
    var onDismissed: (() -> Unit)? = null

    private var centerX = 0f
    private var centerY = 0f
    private var masterProgress = 0f
    private var hoveredIndex = -1
    private var lastVibratedIndex = -1
    private var animator: ValueAnimator? = null
    private val placedSlices = mutableListOf<PlacedSlice>()

    private val density = resources.displayMetrics.density
    private val orbitRadius = 112f * density
    private val innerDeadzone = 34f * density
    private val itemOrbRadius = 29f * density
    private val spring = OvershootInterpolator(1.25f)

    private val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

    private val scrimPaint = Paint().apply {
        color = Color.parseColor("#7A040814")
    }
    private val ringBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#C80F172A")
        style = Paint.Style.FILL
    }
    private val ringStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#5538BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 2f * density
    }
    private val orbPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val orbStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f * density
    }
    private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
    }
    private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#F1F5F9")
        textAlign = Paint.Align.CENTER
        textSize = 10.5f * density
        typeface = Typeface.DEFAULT_BOLD
    }
    private val centerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#1E293B")
    }

    fun showAt(orbCenterX: Float, orbCenterY: Float) {
        centerX = orbCenterX.coerceIn(20f * density, (width - 20f * density).coerceAtLeast(20f * density))
        centerY = orbCenterY.coerceIn(20f * density, (height - 20f * density).coerceAtLeast(20f * density))
        computeEdgeAwareLayout()
        hoveredIndex = -1
        lastVibratedIndex = -1
        masterProgress = 0f
        visibility = VISIBLE

        animator?.cancel()
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 320L
            interpolator = LinearInterpolator()
            addUpdateListener {
                masterProgress = it.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    private fun computeEdgeAwareLayout() {
        placedSlices.clear()
        val n = slices.size
        if (n == 0 || width <= 0 || height <= 0) return

        val pad = itemOrbRadius + 10f * density
        // Sample 360 degrees starting from -90 (12 o'clock) clockwise
        val valid = BooleanArray(360)
        var validCount = 0
        for (i in 0 until 360) {
            val deg = -90.0 + i
            val rad = Math.toRadians(deg)
            val px = centerX + (cos(rad) * orbitRadius).toFloat()
            val py = centerY + (sin(rad) * orbitRadius).toFloat()
            val ok = px >= pad && px <= width - pad && py >= pad && py <= height - pad
            valid[i] = ok
            if (ok) validCount++
        }

        if (validCount >= 350) {
            // Full 360° circle starting at 12 o'clock clockwise
            val step = 360.0 / n
            for (i in 0 until n) {
                placedSlices.add(PlacedSlice(slices[i], -90.0 + i * step))
            }
            return
        }

        // Find longest contiguous arc in the doubled ring so wrap-around across 12 o'clock is handled
        var bestStart = 0
        var bestLen = 0
        var curStart = 0
        var curLen = 0
        for (i in 0 until 720) {
            if (valid[i % 360]) {
                if (curLen == 0) curStart = i
                curLen++
                if (curLen > bestLen && curLen <= 360) {
                    bestLen = curLen
                    bestStart = curStart
                }
            } else {
                curLen = 0
            }
        }

        if (bestLen < 20) {
            // Fallback safe inward arc toward screen center
            val inwardDeg = Math.toDegrees(atan2((height / 2f - centerY).toDouble(), (width / 2f - centerX).toDouble()))
            val span = 140.0
            val step = if (n > 1) span / (n - 1) else 0.0
            for (i in 0 until n) {
                placedSlices.add(PlacedSlice(slices[i], inwardDeg - span / 2.0 + i * step))
            }
            return
        }

        val startDeg = -90.0 + (bestStart % 360)
        val arcDeg = bestLen.toDouble().coerceAtMost(320.0)
        val step = if (n > 1) arcDeg / (n - 1) else 0.0

        // When placed on the right edge, order top -> left -> bottom (-90 -> -180 -> -270)
        val onRightEdge = centerX > width * 0.62f && !valid[90] // 0 deg (right) blocked
        if (onRightEdge) {
            val endDeg = startDeg + arcDeg
            for (i in 0 until n) {
                placedSlices.add(PlacedSlice(slices[i], endDeg - i * step))
            }
        } else {
            for (i in 0 until n) {
                placedSlices.add(PlacedSlice(slices[i], startDeg + i * step))
            }
        }
    }

    fun hideWheel() {
        animator?.cancel()
        visibility = GONE
        hoveredIndex = -1
        lastVibratedIndex = -1
    }

    fun updateDragPointer(x: Float, y: Float) {
        val dx = x - centerX
        val dy = y - centerY
        val dist = hypot(dx, dy)
        if (dist < innerDeadzone || placedSlices.isEmpty()) {
            hoveredIndex = -1
            lastVibratedIndex = -1
            invalidate()
            return
        }

        // Nearest placed slice orb by angular distance
        val pointerRad = atan2(dy.toDouble(), dx.toDouble())
        var bestIdx = -1
        var bestAngDiff = Double.MAX_VALUE
        for (i in placedSlices.indices) {
            val sliceRad = Math.toRadians(placedSlices[i].angleDeg)
            val diff = abs(atan2(sin(pointerRad - sliceRad), cos(pointerRad - sliceRad)))
            if (diff < bestAngDiff) {
                bestAngDiff = diff
                bestIdx = i
            }
        }

        if (bestAngDiff > Math.toRadians(55.0)) {
            bestIdx = -1
        }

        if (bestIdx != hoveredIndex) {
            hoveredIndex = bestIdx
            if (bestIdx != -1 && bestIdx != lastVibratedIndex) {
                lastVibratedIndex = bestIdx
                vibrateTick()
            }
            invalidate()
        }
    }

    fun releaseDragPointer(x: Float, y: Float): Boolean {
        updateDragPointer(x, y)
        val idx = hoveredIndex
        if (idx in placedSlices.indices) {
            val chosen = placedSlices[idx].slice
            hideWheel()
            onSliceSelected?.invoke(chosen)
            return true
        }
        return false
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (visibility != VISIBLE) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                updateDragPointer(event.x, event.y)
                return true
            }

            MotionEvent.ACTION_UP -> {
                val selected = releaseDragPointer(event.x, event.y)
                if (!selected) {
                    val dist = hypot(event.x - centerX, event.y - centerY)
                    if (dist > orbitRadius + itemOrbRadius + 24f * density || dist < innerDeadzone) {
                        hideWheel()
                        onDismissed?.invoke()
                    }
                }
                return true
            }
        }
        return true
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (visibility != VISIBLE || placedSlices.isEmpty()) return

        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), scrimPaint)

        // Subtle orbit ring guide
        val ringAlpha = (masterProgress * 255).toInt().coerceIn(0, 255)
        ringBgPaint.alpha = (ringAlpha * 0.78f).toInt()
        ringStrokePaint.alpha = (ringAlpha * 0.5f).toInt()
        canvas.drawCircle(centerX, centerY, orbitRadius + itemOrbRadius + 6f * density, ringBgPaint)
        canvas.drawCircle(centerX, centerY, orbitRadius, ringStrokePaint)

        // Center close orb
        canvas.drawCircle(centerX, centerY, innerDeadzone * 0.85f, centerPaint)
        canvas.drawCircle(centerX, centerY, innerDeadzone * 0.85f, ringStrokePaint)
        iconPaint.textSize = 17f * density
        iconPaint.color = Color.WHITE
        canvas.drawText("✕", centerX, centerY + 6f * density, iconPaint)

        // Draw staggered clockwise popping items
        val n = placedSlices.size
        for (i in placedSlices.indices) {
            val delay = (i.toFloat() / maxOf(1, n)) * 0.45f
            val localT = ((masterProgress - delay) / (1f - delay)).coerceIn(0f, 1f)
            val eased = spring.getInterpolation(localT)
            if (eased <= 0.02f) continue

            val angleRad = Math.toRadians(placedSlices[i].angleDeg)
            val dist = orbitRadius * eased
            val ix = centerX + (cos(angleRad) * dist).toFloat()
            val iy = centerY + (sin(angleRad) * dist).toFloat()

            val isHover = i == hoveredIndex
            val orbR = (if (isHover) itemOrbRadius * 1.18f else itemOrbRadius) * eased.coerceAtMost(1.1f)
            orbPaint.color = if (isHover) Color.parseColor("#0EA5E9") else Color.parseColor("#16203C")
            orbStrokePaint.color = if (isHover) Color.parseColor("#E0F2FE") else Color.parseColor("#6638BDF8")

            canvas.drawCircle(ix, iy, orbR, orbPaint)
            canvas.drawCircle(ix, iy, orbR, orbStrokePaint)

            if (localT > 0.35f) {
                iconPaint.textSize = (if (isHover) 20f else 17f) * density
                canvas.drawText(placedSlices[i].slice.icon, ix, iy + 1f * density, iconPaint)
                canvas.drawText(placedSlices[i].slice.label, ix, iy + 16f * density, labelPaint)
            }
        }
    }

    private fun vibrateTick() {
        val vib = vibrator ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vib.vibrate(VibrationEffect.createOneShot(14, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vib.vibrate(14)
            }
        } catch (_: Exception) {
        }
    }
}
