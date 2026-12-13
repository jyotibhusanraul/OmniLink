package com.omnilink.mobile.ui

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import com.google.zxing.BarcodeFormat
import com.google.zxing.DecodeHintType
import com.google.zxing.ResultPoint
import com.journeyapps.barcodescanner.BarcodeCallback
import com.journeyapps.barcodescanner.BarcodeResult
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import com.journeyapps.barcodescanner.Size
import com.journeyapps.barcodescanner.camera.CameraSettings
import com.omnilink.mobile.databinding.ActivityQrScannerBinding

class QrScannerActivity : AppCompatActivity() {

    private lateinit var binding: ActivityQrScannerBinding
    private var torchOn = false
    private var handled = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityQrScannerBinding.inflate(layoutInflater)
        setContentView(binding.root)

        // Optimize camera & decoder for fast QR recognition inside the PhonePe-style center square
        val camSettings = CameraSettings().apply {
            isAutoFocusEnabled = true
            focusMode = CameraSettings.FocusMode.CONTINUOUS
            isMeteringEnabled = true
        }
        binding.barcodeView.cameraSettings = camSettings
        val density = resources.displayMetrics.density
        val boxPx = (240f * density).toInt()
        binding.barcodeView.framingRectSize = Size(boxPx, boxPx)

        val hints = mapOf(DecodeHintType.TRY_HARDER to false)
        binding.barcodeView.decoderFactory = DefaultDecoderFactory(
            listOf(BarcodeFormat.QR_CODE),
            hints,
            null,
            0
        )

        binding.barcodeView.decodeContinuous(object : BarcodeCallback {
            override fun barcodeResult(result: BarcodeResult?) {
                val text = result?.text?.trim() ?: return
                if (handled || text.isEmpty()) return
                handled = true
                binding.barcodeView.pause()
                setResult(Activity.RESULT_OK, Intent().putExtra("qr_text", text))
                finish()
            }

            override fun possibleResultPoints(resultPoints: MutableList<ResultPoint>?) {}
        })

        binding.btnCloseScan.setOnClickListener {
            setResult(Activity.RESULT_CANCELED)
            finish()
        }

        binding.btnTorch.setOnClickListener {
            torchOn = !torchOn
            binding.barcodeView.setTorch(torchOn)
            binding.btnTorch.text = if (torchOn) "Flash On" else "Flash Off"
        }
    }

    override fun onResume() {
        super.onResume()
        if (!handled) binding.barcodeView.resume()
    }

    override fun onPause() {
        binding.barcodeView.pause()
        super.onPause()
    }
}
