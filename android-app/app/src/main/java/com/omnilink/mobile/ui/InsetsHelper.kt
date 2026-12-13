package com.omnilink.mobile.ui

import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

object InsetsHelper {
    /**
     * Shifts top/side/bottom padding safely outside system bars and display cutouts (notches).
     */
    fun applyNotchSafePadding(target: View, extraTopDp: Int = 10, applyBottom: Boolean = true) {
        val baseLeft = target.paddingLeft
        val baseTop = target.paddingTop
        val baseRight = target.paddingRight
        val baseBottom = target.paddingBottom
        val extraTopPx = (extraTopDp * target.resources.displayMetrics.density).toInt()

        ViewCompat.setOnApplyWindowInsetsListener(target) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            v.setPadding(
                baseLeft + bars.left,
                baseTop + bars.top + extraTopPx,
                baseRight + bars.right,
                if (applyBottom) baseBottom + bars.bottom else baseBottom
            )
            insets
        }
        ViewCompat.requestApplyInsets(target)
    }
}
