package app.airhand.android.core

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/**
 * 轻量内置二维码解码器（基于纯 Java ZXing QRCodeReader，零 Google Play 服务依赖）：
 * * 支持 Camera2 实时 Y 亮度平面解码（零分配、旋转无关）；
 * * 支持从系统相册 / 截图图片识别二维码（自动降采样防 OOM，并回退 GlobalHistogramBinarizer）。
 */
object QrDecoder {
    private val hints: Map<DecodeHintType, Any> = mapOf(
        DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
        DecodeHintType.CHARACTER_SET to "UTF-8",
        DecodeHintType.TRY_HARDER to true,
    )

    fun decodeLuma(
        yData: ByteArray,
        width: Int,
        height: Int,
        tryGlobalFallback: Boolean = false,
    ): String? {
        if (width <= 0 || height <= 0 || yData.size < width * height) return null
        val source = PlanarYUVLuminanceSource(yData, width, height, 0, 0, width, height, false)
        return decodeSource(source, tryGlobalFallback)
    }

    fun decodeBitmap(bitmap: Bitmap): String? {
        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) return null
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        val source = RGBLuminanceSource(w, h, pixels)
        return decodeSource(source, tryGlobalFallback = true)
    }

    fun decodeUri(context: Context, uri: Uri): String? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        val maxEdge = 1600
        var sample = 1
        var w = bounds.outWidth
        var h = bounds.outHeight
        while (maxOf(w, h) / 2 >= maxEdge) {
            sample *= 2
            w /= 2
            h /= 2
        }
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bmp = context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        } ?: return null
        return try {
            decodeBitmap(bmp)
        } finally {
            bmp.recycle()
        }
    }

    private fun decodeSource(source: LuminanceSource, tryGlobalFallback: Boolean): String? {
        val reader = QRCodeReader()
        runCatching {
            reader.decode(BinaryBitmap(HybridBinarizer(source)), hints)?.text
        }.getOrNull()?.takeIf { it.isNotBlank() }?.let { return it }

        if (tryGlobalFallback) {
            reader.reset()
            runCatching {
                reader.decode(BinaryBitmap(GlobalHistogramBinarizer(source)), hints)?.text
            }.getOrNull()?.takeIf { it.isNotBlank() }?.let { return it }
        }
        return null
    }
}
