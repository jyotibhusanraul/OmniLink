package com.omnilink.mobile.ui

import android.content.Context
import android.content.Intent
import androidx.appcompat.app.AlertDialog
import com.omnilink.mobile.net.OmniLinkConnection

object AppDockDialog {
    fun showApps(context: Context) {
        context.startActivity(Intent(context, StreamDeckActivity::class.java))
    }

    fun showShortcuts(context: Context) {
        val shortcuts = listOf(
            "Copy (Ctrl + C)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "C")) },
            "Paste (Ctrl + V)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "V")) },
            "Cut (Ctrl + X)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "X")) },
            "Undo (Ctrl + Z)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "Z")) },
            "Redo (Ctrl + Y)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "Y")) },
            "Select All (Ctrl + A)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "A")) },
            "Save (Ctrl + S)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "S")) },
            "Find (Ctrl + F)" to { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "F")) },
            "Switch Window (Alt + Tab)" to { OmniLinkConnection.sendKeyCombo(listOf("ALT", "TAB")) },
            "Close Window (Alt + F4)" to { OmniLinkConnection.sendKeyCombo(listOf("ALT", "F4")) },
            "Show Desktop (Win + D)" to { OmniLinkConnection.sendKeyCombo(listOf("WIN", "D")) },
            "File Explorer (Win + E)" to { OmniLinkConnection.sendKeyCombo(listOf("WIN", "E")) },
            "Run Dialog (Win + R)" to { OmniLinkConnection.sendKeyCombo(listOf("WIN", "R")) },
            "Emoji Picker (Win + .)" to { OmniLinkConnection.sendKeyCombo(listOf("WIN", "PERIOD")) },
            "Snap Left (Win + Left)" to { OmniLinkConnection.sendKeyCombo(listOf("WIN", "LEFT")) },
            "Snap Right (Win + Right)" to { OmniLinkConnection.sendKeyCombo(listOf("WIN", "RIGHT")) },
            "Screenshot Snip (Win + Shift + S)" to { OmniLinkConnection.sendSystemAction("screenshot") },
            "Task Manager (Ctrl + Shift + Esc)" to { OmniLinkConnection.sendSystemAction("task_manager") },
            "Lock PC (Win + L)" to { OmniLinkConnection.sendSystemAction("lock") },
            "Volume Up" to { OmniLinkConnection.sendSystemAction("volume_up") },
            "Volume Down" to { OmniLinkConnection.sendSystemAction("volume_down") },
            "Mute / Unmute" to { OmniLinkConnection.sendSystemAction("volume_mute") },
            "Media Play / Pause" to { OmniLinkConnection.sendSystemAction("media_play_pause") }
        )

        val names = shortcuts.map { it.first }.toTypedArray()
        AlertDialog.Builder(context)
            .setTitle("PC Shortcuts & Media")
            .setItems(names) { _, idx -> shortcuts[idx].second.invoke() }
            .setNegativeButton("Close", null)
            .show()
    }
}
