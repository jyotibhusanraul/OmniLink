package com.omnilink.mobile.ui

import android.content.Context
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.Gravity
import android.widget.EditText
import android.widget.GridLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.omnilink.mobile.R
import com.omnilink.mobile.databinding.ActivityStreamDeckBinding
import com.omnilink.mobile.net.DockApp
import com.omnilink.mobile.net.OmniLinkConnection
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import org.json.JSONObject

class StreamDeckActivity : AppCompatActivity() {

    private lateinit var binding: ActivityStreamDeckBinding
    private var vibrator: Vibrator? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityStreamDeckBinding.inflate(layoutInflater)
        setContentView(binding.root)
        InsetsHelper.applyNotchSafePadding(binding.deckRoot, extraTopDp = 10, applyBottom = true)

        vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        binding.btnDeckBack.setOnClickListener { finish() }

        binding.btnDeckAddApp.setOnClickListener { showAddAppDialog() }

        buildActionDeck()

        lifecycleScope.launch {
            OmniLinkConnection.state.collectLatest { st ->
                renderApps(st.appDock)
            }
        }
    }

    private fun renderApps(apps: List<DockApp>) {
        binding.gridFavoriteApps.removeAllViews()
        binding.gridAllApps.removeAllViews()

        val favs = apps.filter { it.favorite }
        val others = apps.filter { !it.favorite }

        if (favs.isEmpty()) {
            val emptyHint = TextView(this).apply {
                text = "Long-press any app below to pin ★ Favorite"
                setTextColor(Color.parseColor("#94A3B8"))
                textSize = 12f
            }
            binding.gridFavoriteApps.addView(emptyHint)
        } else {
            for (app in favs) {
                binding.gridFavoriteApps.addView(createDeckTile(app.icon, app.name, true, {
                    hapticClick()
                    OmniLinkConnection.launchApp(app.id)
                    Toast.makeText(this, "Launched ${app.name}", Toast.LENGTH_SHORT).show()
                }, {
                    showTileOptions(app)
                }))
            }
        }

        for (app in others) {
            binding.gridAllApps.addView(createDeckTile(app.icon, app.name, false, {
                hapticClick()
                OmniLinkConnection.launchApp(app.id)
                Toast.makeText(this, "Launched ${app.name}", Toast.LENGTH_SHORT).show()
            }, {
                showTileOptions(app)
            }))
        }
    }

    private fun buildActionDeck() {
        val actions = listOf(
            Triple("⏯️", "Play/Pause") { OmniLinkConnection.sendSystemAction("media_play_pause") },
            Triple("🔊", "Vol +") { OmniLinkConnection.sendSystemAction("volume_up") },
            Triple("🔉", "Vol −") { OmniLinkConnection.sendSystemAction("volume_down") },
            Triple("🔇", "Mute") { OmniLinkConnection.sendSystemAction("volume_mute") },
            Triple("🖥️", "Desktop") { OmniLinkConnection.sendSystemAction("show_desktop") },
            Triple("🗂️", "Alt+Tab") { OmniLinkConnection.sendKeyCombo(listOf("ALT", "TAB")) },
            Triple("✂️", "Snip") { OmniLinkConnection.sendSystemAction("screenshot") },
            Triple("📊", "TaskMgr") { OmniLinkConnection.sendSystemAction("task_manager") },
            Triple("🔒", "Lock PC") { OmniLinkConnection.sendSystemAction("lock") },
            Triple("📋", "Copy") { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "C")) },
            Triple("📥", "Paste") { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "V")) },
            Triple("↩️", "Undo") { OmniLinkConnection.sendKeyCombo(listOf("CTRL", "Z")) }
        )

        binding.gridActionDeck.removeAllViews()
        for ((icon, label, runner) in actions) {
            binding.gridActionDeck.addView(createDeckTile(icon, label, false, {
                hapticClick()
                runner.invoke()
            }, null))
        }
    }

    private fun createDeckTile(
        icon: String,
        label: String,
        isFav: Boolean,
        onClick: () -> Unit,
        onLongClick: (() -> Unit)?
    ): LinearLayout {
        val density = resources.displayMetrics.density
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundResource(R.drawable.bg_stream_deck_tile)
            setPadding((8 * density).toInt(), (14 * density).toInt(), (8 * density).toInt(), (12 * density).toInt())
            isClickable = true
            isFocusable = true

            layoutParams = GridLayout.LayoutParams().apply {
                width = 0
                height = (102 * density).toInt()
                columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f)
                setMargins((4 * density).toInt(), (4 * density).toInt(), (4 * density).toInt(), (4 * density).toInt())
            }

            val tvIcon = TextView(context).apply {
                text = if (isFav) "$icon ★" else icon
                textSize = 24f
                gravity = Gravity.CENTER
            }
            val tvLabel = TextView(context).apply {
                text = label
                textSize = 12f
                setTextColor(Color.parseColor("#F1F5F9"))
                gravity = Gravity.CENTER
                maxLines = 2
                setPadding(0, (6 * density).toInt(), 0, 0)
            }
            addView(tvIcon)
            addView(tvLabel)

            setOnClickListener { onClick() }
            if (onLongClick != null) {
                setOnLongClickListener {
                    onLongClick()
                    true
                }
            }
        }
    }

    private fun showTileOptions(app: DockApp) {
        val favAction = if (app.favorite) "Unpin from Favorites" else "Pin to Favorites ★"
        AlertDialog.Builder(this)
            .setTitle("${app.icon} ${app.name}")
            .setItems(arrayOf(favAction, "Launch Now", "Remove from Deck")) { _, idx ->
                when (idx) {
                    0 -> OmniLinkConnection.sendJson(
                        JSONObject().put("type", "toggle_dock_favorite").put("appId", app.id)
                    )
                    1 -> OmniLinkConnection.launchApp(app.id)
                    2 -> OmniLinkConnection.sendJson(
                        JSONObject().put("type", "remove_dock_app").put("appId", app.id)
                    )
                }
            }
            .show()
    }

    private fun showAddAppDialog() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 8)
        }
        val etIcon = EditText(this).apply {
            hint = "Emoji Icon (e.g. 🎮)"
            setText("🚀")
        }
        val etName = EditText(this).apply { hint = "App Name (e.g. Discord, YouTube)" }
        val etCmd = EditText(this).apply { hint = "Command, .exe path, or https:// URL" }
        box.addView(etIcon)
        box.addView(etName)
        box.addView(etCmd)

        AlertDialog.Builder(this)
            .setTitle("Add App or URL to Stream Deck")
            .setView(box)
            .setPositiveButton("Add to PC Dock") { _, _ ->
                val name = etName.text.toString().trim()
                val cmd = etCmd.text.toString().trim()
                val icon = etIcon.text.toString().trim().ifEmpty { "🚀" }
                if (name.isNotEmpty() && cmd.isNotEmpty()) {
                    OmniLinkConnection.sendJson(
                        JSONObject()
                            .put("type", "add_dock_app")
                            .put("name", name)
                            .put("icon", icon)
                            .put("command", cmd)
                            .put("favorite", true)
                    )
                    Toast.makeText(this, "Added $name to Stream Deck!", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun hapticClick() {
        val vib = vibrator ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vib.vibrate(VibrationEffect.createOneShot(16, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vib.vibrate(16)
            }
        } catch (_: Exception) {
        }
    }
}
