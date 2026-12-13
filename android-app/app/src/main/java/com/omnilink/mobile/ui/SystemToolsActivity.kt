package com.omnilink.mobile.ui

import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.widget.SeekBar
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import com.omnilink.mobile.databinding.ActivitySystemToolsBinding
import com.omnilink.mobile.net.OmniLinkConnection
import org.json.JSONObject

class SystemToolsActivity : AppCompatActivity() {

    private lateinit var binding: ActivitySystemToolsBinding

    private val filePicker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        for (uri in uris) {
            OmniLinkConnection.sendFileUri(this, uri)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivitySystemToolsBinding.inflate(layoutInflater)
        setContentView(binding.root)
        InsetsHelper.applyNotchSafePadding(binding.sysScrollRoot, extraTopDp = 10, applyBottom = true)

        binding.btnSysBack.setOnClickListener { finish() }
        binding.chkAutoClipSync.isChecked = OmniLinkConnection.autoSyncClipboard
        binding.chkAutoClipSync.setOnCheckedChangeListener { _, isChecked ->
            OmniLinkConnection.autoSyncClipboard = isChecked
        }
        binding.btnPullFromPc.setOnClickListener {
            OmniLinkConnection.pullClipboardFromPc()
        }

        OmniLinkConnection.onTransferStatus = { status ->
            runOnUiThread { binding.tvTransferStatus.text = status }
        }

        OmniLinkConnection.onClipboardReceived = { clipText ->
            runOnUiThread { binding.etClipboard.setText(clipText) }
        }

        binding.btnPickAndSendFile.setOnClickListener {
            filePicker.launch(arrayOf("*/*"))
        }

        binding.btnPasteFromPhone.setOnClickListener {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val text = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
            binding.etClipboard.setText(text)
        }

        binding.btnSyncClipboardToPc.setOnClickListener {
            val txt = binding.etClipboard.text?.toString().orEmpty()
            if (txt.isNotEmpty()) {
                OmniLinkConnection.sendClipboard(txt)
                Toast.makeText(this, "Clipboard synced to Windows", Toast.LENGTH_SHORT).show()
            }
        }

        binding.btnVolDown.setOnClickListener { OmniLinkConnection.sendSystemAction("volume_down") }
        binding.btnVolMute.setOnClickListener { OmniLinkConnection.sendSystemAction("volume_mute") }
        binding.btnVolUp.setOnClickListener { OmniLinkConnection.sendSystemAction("volume_up") }

        binding.btnMediaPrev.setOnClickListener { OmniLinkConnection.sendSystemAction("media_prev") }
        binding.btnMediaPlay.setOnClickListener { OmniLinkConnection.sendSystemAction("media_play_pause") }
        binding.btnMediaNext.setOnClickListener { OmniLinkConnection.sendSystemAction("media_next") }

        binding.sbBrightness.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                if (fromUser) {
                    OmniLinkConnection.sendJson(JSONObject().put("type", "set_brightness").put("level", progress))
                }
            }

            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })

        binding.btnShowDesktop.setOnClickListener { OmniLinkConnection.sendSystemAction("show_desktop") }
        binding.btnTaskMgr.setOnClickListener { OmniLinkConnection.sendSystemAction("task_manager") }
        binding.btnScreenshot.setOnClickListener { OmniLinkConnection.sendSystemAction("screenshot") }

        binding.btnLockPc.setOnClickListener { OmniLinkConnection.sendSystemAction("lock") }
        binding.btnSleepPc.setOnClickListener {
            confirmAction("Put Windows PC to Sleep?", "sleep")
        }
        binding.btnShutdownPc.setOnClickListener {
            confirmAction("Shutdown Windows PC in 5 seconds?", "shutdown")
        }
    }

    private fun confirmAction(message: String, action: String) {
        AlertDialog.Builder(this)
            .setTitle("Confirm PC Power Action")
            .setMessage(message)
            .setPositiveButton("Confirm") { _, _ -> OmniLinkConnection.sendSystemAction(action) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    override fun onResume() {
        super.onResume()
        OmniLinkConnection.sendMode("system_tools")
    }

    override fun onDestroy() {
        OmniLinkConnection.onTransferStatus = null
        OmniLinkConnection.onClipboardReceived = null
        super.onDestroy()
    }
}
