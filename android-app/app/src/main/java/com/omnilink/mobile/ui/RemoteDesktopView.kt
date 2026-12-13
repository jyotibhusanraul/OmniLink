package com.omnilink.mobile.ui

import android.content.Context
import android.graphics.*
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import com.omnilink.mobile.net.OmniLinkConnection
import kotlin.math.abs
import kotlin.math.hypot

class RemoteDesktopView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    enum class InputMode { DIRECT_TOUCH, TRACKPAD }

    var inputMode: InputMode = InputMode.DIRECT_TOUCH
    var trackpadSensitivity: Float = 1.6f

    /**
     * Safe shrink margin (0.04 = shrinks ~4% vertically/horizontally so Windows Taskbar
     * and corners are completely visible inside rounded/curved phone displays).
     */
    var safeShrinkFactor: Float = 0.94f
        set(value) {
            field = value.coerceIn(0.80f, 1.0f)
            invalidate()
        }

    private var frameBitmap: Bitmap? = null
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val frameBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#3338BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 2f
    }
    private val reticlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#EE38BDF8")
        style = Paint.Style.STROKE
        strokeWidth = 4f
    }
    private val reticleFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#5538BDF8")
    }
    private val pointerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.FILL
    }
    private val pointerOutlinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 3f
    }

    private val destRect = RectF()
    private var zoom = 1f
    private var panX = 0f
    private var panY = 0f

    // Tracked cursor/tap calibration coordinates (normalized 0..1)
    private var pointerNormX = 0.5f
    private var pointerNormY = 0.5f
    private var tapFlashUntilMs = 0L

    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var isDragging = false
    private var longPressTriggered = false
    private var multiTouchActive = false
    private var lastTapTime = 0L

    private val longPressRunnable = Runnable {
        if (!isDragging && !multiTouchActive && inputMode == InputMode.DIRECT_TOUCH) {
            longPressTriggered = true
            val norm = viewToNormalized(downX, downY)
            if (norm != null) {
                pointerNormX = norm.first
                pointerNormY = norm.second
                tapFlashUntilMs = System.currentTimeMillis() + 350L
                OmniLinkConnection.sendMouseMoveAbs(norm.first, norm.second)
                OmniLinkConnection.sendMouseButton("right", "click", norm.first, norm.second)
                invalidate()
            }
        }
    }

    private val scaleDetector = ScaleGestureDetector(
        context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScale(detector: ScaleGestureDetector): Boolean {
                zoom = (zoom * detector.scaleFactor).coerceIn(1f, 4f)
                clampPan()
                invalidate()
                return true
            }
        }
    )

    fun updateFrame(jpegBytes: ByteArray) {
        val opts = BitmapFactory.Options().apply { inMutable = false }
        val bmp = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.size, opts) ?: return
        post {
            val old = frameBitmap
            frameBitmap = bmp
            old?.recycle()
            invalidate()
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawColor(Color.parseColor("#050811"))
        val bmp = frameBitmap ?: return

        val vw = width.toFloat()
        val vh = height.toFloat()
        val bw = bmp.width.toFloat()
        val bh = bmp.height.toFloat()
        if (vw <= 0 || vh <= 0 || bw <= 0 || bh <= 0) return

        // Shrink slightly by safeShrinkFactor so Windows taskbar is never clipped by edges
        val baseScale = minOf(vw / bw, vh / bh) * safeShrinkFactor
        val drawW = bw * baseScale * zoom
        val drawH = bh * baseScale * zoom
        val left = (vw - drawW) / 2f + panX
        val top = (vh - drawH) / 2f + panY
        destRect.set(left, top, left + drawW, top + drawH)
        canvas.drawBitmap(bmp, null, destRect, paint)
        canvas.drawRect(destRect, frameBorderPaint)

        // Draw precise calibrated cursor / tap reticle
        val px = destRect.left + pointerNormX * destRect.width()
        val py = destRect.top + pointerNormY * destRect.height()

        if (inputMode == InputMode.TRACKPAD) {
            // Crisp calibrated arrow/dot pointer for cursor mode
            val arrow = Path().apply {
                moveTo(px, py)
                lineTo(px, py + 28f)
                lineTo(px + 8f, py + 21f)
                lineTo(px + 18f, py + 21f)
                close()
            }
            canvas.drawPath(arrow, pointerPaint)
            canvas.drawPath(arrow, pointerOutlinePaint)
        } else if (System.currentTimeMillis() < tapFlashUntilMs) {
            canvas.drawCircle(px, py, 22f, reticleFillPaint)
            canvas.drawCircle(px, py, 22f, reticlePaint)
            postInvalidateDelayed(60L)
        }
    }

    private fun clampPan() {
        val bmp = frameBitmap ?: return
        val vw = width.toFloat()
        val vh = height.toFloat()
        val baseScale = minOf(vw / bmp.width, vh / bmp.height) * safeShrinkFactor
        val drawW = bmp.width * baseScale * zoom
        val drawH = bmp.height * baseScale * zoom
        val maxPanX = maxOf(0f, (drawW - vw) / 2f)
        val maxPanY = maxOf(0f, (drawH - vh) / 2f)
        panX = panX.coerceIn(-maxPanX, maxPanX)
        panY = panY.coerceIn(-maxPanY, maxPanY)
    }

    private fun viewToNormalized(vx: Float, vy: Float): Pair<Float, Float>? {
        if (destRect.width() <= 0 || destRect.height() <= 0) return null
        val nx = ((vx - destRect.left) / destRect.width()).coerceIn(0f, 1f)
        val ny = ((vy - destRect.top) / destRect.height()).coerceIn(0f, 1f)
        return nx to ny
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        scaleDetector.onTouchEvent(event)

        if (event.pointerCount >= 2) {
            multiTouchActive = true
            removeCallbacks(longPressRunnable)
            if (event.actionMasked == MotionEvent.ACTION_MOVE && !scaleDetector.isInProgress) {
                val dy = event.y - lastY
                val dx = event.x - lastX
                if (zoom > 1.02f) {
                    panX += dx
                    panY += dy
                    clampPan()
                    invalidate()
                } else if (abs(dy) > 3f) {
                    OmniLinkConnection.sendMouseScroll(0f, -dy / 45f)
                }
            }
            lastX = event.x
            lastY = event.y
            return true
        }

        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                multiTouchActive = false
                isDragging = false
                longPressTriggered = false
                downX = event.x
                downY = event.y
                lastX = event.x
                lastY = event.y
                if (inputMode == InputMode.DIRECT_TOUCH) {
                    val norm = viewToNormalized(event.x, event.y)
                    if (norm != null) {
                        pointerNormX = norm.first
                        pointerNormY = norm.second
                        tapFlashUntilMs = System.currentTimeMillis() + 200L
                        OmniLinkConnection.sendMouseMoveAbs(norm.first, norm.second)
                        invalidate()
                    }
                    postDelayed(longPressRunnable, 520L)
                }
            }

            MotionEvent.ACTION_MOVE -> {
                if (multiTouchActive) return true
                val dist = hypot(event.x - downX, event.y - downY)
                if (dist > 10f && !isDragging) {
                    isDragging = true
                    removeCallbacks(longPressRunnable)
                    if (inputMode == InputMode.DIRECT_TOUCH) {
                        val norm = viewToNormalized(downX, downY)
                        if (norm != null) {
                            pointerNormX = norm.first
                            pointerNormY = norm.second
                            OmniLinkConnection.sendMouseMoveAbs(norm.first, norm.second)
                            OmniLinkConnection.sendMouseButton("left", "down", norm.first, norm.second)
                        }
                    }
                }
                if (isDragging) {
                    if (inputMode == InputMode.DIRECT_TOUCH) {
                        val norm = viewToNormalized(event.x, event.y)
                        if (norm != null) {
                            pointerNormX = norm.first
                            pointerNormY = norm.second
                            tapFlashUntilMs = System.currentTimeMillis() + 180L
                            OmniLinkConnection.sendMouseMoveAbs(norm.first, norm.second)
                            invalidate()
                        }
                    } else if (destRect.width() > 0 && destRect.height() > 0) {
                        // Calibrated precise cursor positioning synced to the displayed Windows monitor
                        val dx = (event.x - lastX) * trackpadSensitivity
                        val dy = (event.y - lastY) * trackpadSensitivity
                        pointerNormX = (pointerNormX + dx / destRect.width()).coerceIn(0f, 1f)
                        pointerNormY = (pointerNormY + dy / destRect.height()).coerceIn(0f, 1f)
                        OmniLinkConnection.sendMouseMoveAbs(pointerNormX, pointerNormY)
                        invalidate()
                    }
                }
                lastX = event.x
                lastY = event.y
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                removeCallbacks(longPressRunnable)
                if (multiTouchActive) {
                    multiTouchActive = false
                    return true
                }
                if (isDragging) {
                    if (inputMode == InputMode.DIRECT_TOUCH) {
                        OmniLinkConnection.sendMouseButton("left", "up")
                    }
                } else if (!longPressTriggered) {
                    val now = System.currentTimeMillis()
                    if (inputMode == InputMode.DIRECT_TOUCH) {
                        val norm = viewToNormalized(event.x, event.y)
                        if (norm != null) {
                            pointerNormX = norm.first
                            pointerNormY = norm.second
                            tapFlashUntilMs = now + 300L
                            OmniLinkConnection.sendMouseMoveAbs(norm.first, norm.second)
                            if (now - lastTapTime < 280L) {
                                OmniLinkConnection.sendMouseButton("left", "double", norm.first, norm.second)
                                lastTapTime = 0L
                            } else {
                                OmniLinkConnection.sendMouseButton("left", "click", norm.first, norm.second)
                                lastTapTime = now
                            }
                            invalidate()
                        }
                    } else {
                        OmniLinkConnection.sendMouseButton("left", "click", pointerNormX, pointerNormY)
                    }
                }
            }
        }
        return true
    }

    fun resetZoom() {
        zoom = 1f
        panX = 0f
        panY = 0f
        invalidate()
    }
}
