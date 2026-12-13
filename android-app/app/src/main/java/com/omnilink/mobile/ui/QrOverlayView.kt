package com.omnilink.mobile.ui

import android.content.Context
import android.graphics.*
import android.util.AttributeSet
import android.view.View

/**
 * Draws a PhonePe-style dimmed backdrop with a compact centered square cutout,
 * glowing corner brackets, and a smooth animated scan line.
 */
class QrOverlayView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    private val dimPaint = Paint().apply {
        color = Color.parseColor("#BD070B16")
    }
    private val clearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
    }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#3338BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 2f
    }
    private val cornerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#38BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 10f
        strokeCap = Paint.Cap.ROUND
    }
    private val laserPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#CC38BDF8")
        strokeWidth = 5f
        strokeCap = Paint.Cap.ROUND
    }

    private val boxRect = RectF()
    private var scanProgress = 0f
    private var scanDir = 1f

    init {
        setLayerType(LAYER_TYPE_HARDWARE, null)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val density = resources.displayMetrics.density
        // Compact PhonePe-like ~230dp square centered slightly above middle
        val boxSize = minOf(235f * density, w * 0.66f)
        val left = (w - boxSize) / 2f
        val top = (h - boxSize) / 2f - 28f * density
        boxRect.set(left, top, left + boxSize, top + boxSize)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val r = 24f * resources.displayMetrics.density

        // Dim outer area and punch clean rounded square hole
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), dimPaint)
        canvas.drawRoundRect(boxRect, r, r, clearPaint)
        canvas.drawRoundRect(boxRect, r, r, borderPaint)

        // Corner brackets
        val len = 28f * resources.displayMetrics.density
        val l = boxRect.left
        val t = boxRect.top
        val ri = boxRect.right
        val b = boxRect.bottom

        // Top-left
        canvas.drawLine(l, t + len, l, t, cornerPaint)
        canvas.drawLine(l, t, l + len, t, cornerPaint)
        // Top-right
        canvas.drawLine(ri - len, t, ri, t, cornerPaint)
        canvas.drawLine(ri, t, ri, t + len, cornerPaint)
        // Bottom-left
        canvas.drawLine(l, b - len, l, b, cornerPaint)
        canvas.drawLine(l, b, l + len, b, cornerPaint)
        // Bottom-right
        canvas.drawLine(ri - len, b, ri, b, cornerPaint)
        canvas.drawLine(ri, b - len, ri, b, cornerPaint)

        // Animated scan beam inside the square
        val pad = 16f * resources.displayMetrics.density
        val y = t + pad + scanProgress * (boxRect.height() - pad * 2f)
        canvas.drawLine(l + pad, y, ri - pad, y, laserPaint)

        scanProgress += scanDir * 0.018f
        if (scanProgress >= 1f) {
            scanProgress = 1f
            scanDir = -1f
        } else if (scanProgress <= 0f) {
            scanProgress = 0f
            scanDir = 1f
        }
        postInvalidateOnAnimation()
    }
}
