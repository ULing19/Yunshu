package app.airhand.android.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.util.Size
import android.view.Surface
import android.view.TextureView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.FlashOff
import androidx.compose.material.icons.outlined.FlashOn
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import app.airhand.android.R
import app.airhand.android.core.QrDecoder
import app.airhand.android.ui.theme.AirhandTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/**
 * 内置二维码扫描页（Camera2 + ZXing QRCodeReader，无需外部扫码应用）：
 * * 实时摄像头识别（支持自动对焦与手电筒）；
 * * 同时支持从系统相册选取二维码截图识别。
 */
class QrScannerActivity : ComponentActivity() {
    private var hasCameraPermission by mutableStateOf(false)
    private var torchSupported by mutableStateOf(false)
    private var torchOn by mutableStateOf(false)

    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var previewRequestBuilder: CaptureRequest.Builder? = null
    private var imageReader: ImageReader? = null
    private var textureViewRef: TextureView? = null
    private var previewSize = Size(1280, 720)
    private var sensorOrientation = 90
    private val delivered = AtomicBoolean(false)
    private var lastDecodeMs = 0L
    private var frameCounter = 0

    private val requestCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCameraPermission = granted
        if (granted) {
            textureViewRef?.takeIf { it.isAvailable }?.let { openCamera(it) }
        }
    }

    private val pickImage = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@registerForActivityResult
        lifecycleScope.launch {
            val decoded = withContext(Dispatchers.IO) {
                runCatching { QrDecoder.decodeUri(applicationContext, uri) }.getOrNull()
            }
            if (!decoded.isNullOrBlank()) {
                deliverResult(decoded)
            } else {
                Toast.makeText(applicationContext, R.string.qr_scanner_no_qr_in_image, Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        hasCameraPermission = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (!hasCameraPermission) {
            requestCamera.launch(Manifest.permission.CAMERA)
        }
        setContent {
            AirhandTheme(dark = true) {
                ScannerScreen(
                    hasPermission = hasCameraPermission,
                    torchSupported = torchSupported,
                    torchOn = torchOn,
                    onBack = { finish() },
                    onRequestPermission = { requestCamera.launch(Manifest.permission.CAMERA) },
                    onPickGallery = { pickImage.launch("image/*") },
                    onToggleTorch = { toggleTorch() },
                    onBindTextureView = { tv ->
                        textureViewRef = tv
                        tv.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
                                configureTransform(tv, width, height)
                                if (hasCameraPermission) openCamera(tv)
                            }

                            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
                                configureTransform(tv, width, height)
                            }

                            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
                                closeCamera()
                                return true
                            }

                            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
                        }
                        if (tv.isAvailable && hasCameraPermission) {
                            configureTransform(tv, tv.width, tv.height)
                            openCamera(tv)
                        }
                    },
                    onRelease = { closeCamera() },
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        hasCameraPermission = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        startCameraThread()
        textureViewRef?.takeIf { it.isAvailable && hasCameraPermission && cameraDevice == null }?.let { openCamera(it) }
    }

    override fun onPause() {
        closeCamera()
        stopCameraThread()
        super.onPause()
    }

    private fun startCameraThread() {
        if (cameraThread != null) return
        val thread = HandlerThread("airhand-qr-camera").apply { start() }
        cameraThread = thread
        cameraHandler = Handler(thread.looper)
    }

    private fun stopCameraThread() {
        cameraThread?.quitSafely()
        runCatching { cameraThread?.join(500) }
        cameraThread = null
        cameraHandler = null
    }

    @SuppressLint("MissingPermission")
    private fun openCamera(tv: TextureView) {
        if (!hasCameraPermission || cameraDevice != null || delivered.get()) return
        startCameraThread()
        val mgr = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val camId = pickCameraId(mgr) ?: return
        runCatching {
            val chars = mgr.getCameraCharacteristics(camId)
            torchSupported = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
            val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            val sizes = map?.getOutputSizes(ImageFormat.YUV_420_888)?.toList().orEmpty()
            previewSize = chooseBestSize(sizes, 1280, 720)
            configureTransform(tv, tv.width, tv.height)
            mgr.openCamera(
                camId,
                object : CameraDevice.StateCallback() {
                    override fun onOpened(camera: CameraDevice) {
                        cameraDevice = camera
                        createSession(camera, tv)
                    }

                    override fun onDisconnected(camera: CameraDevice) {
                        camera.close()
                        if (cameraDevice === camera) cameraDevice = null
                    }

                    override fun onError(camera: CameraDevice, error: Int) {
                        Log.w(TAG, "Camera2 open error: $error")
                        camera.close()
                        if (cameraDevice === camera) cameraDevice = null
                    }
                },
                cameraHandler,
            )
        }.onFailure {
            Log.w(TAG, "Failed to open camera for QR scan", it)
        }
    }

    private fun createSession(camera: CameraDevice, tv: TextureView) {
        val st = tv.surfaceTexture ?: return
        st.setDefaultBufferSize(previewSize.width, previewSize.height)
        val previewSurface = Surface(st)

        val reader = ImageReader.newInstance(previewSize.width, previewSize.height, ImageFormat.YUV_420_888, 2)
        imageReader = reader
        reader.setOnImageAvailableListener({ r ->
            val img = r.acquireLatestImage() ?: return@setOnImageAvailableListener
            try {
                if (delivered.get()) return@setOnImageAvailableListener
                val now = System.currentTimeMillis()
                if (now - lastDecodeMs < 90L) return@setOnImageAvailableListener
                lastDecodeMs = now

                val plane = img.planes[0]
                val rowStride = plane.rowStride
                val w = img.width
                val h = img.height
                val buf = plane.buffer
                val yData = ByteArray(w * h)
                if (rowStride == w) {
                    buf.get(yData, 0, w * h)
                } else {
                    for (row in 0 until h) {
                        buf.position(row * rowStride)
                        buf.get(yData, row * w, w)
                    }
                }
                val tryGlobal = (frameCounter++ % 2 == 1)
                val decoded = QrDecoder.decodeLuma(yData, w, h, tryGlobalFallback = tryGlobal)
                if (!decoded.isNullOrBlank()) {
                    runOnUiThread { deliverResult(decoded) }
                }
            } catch (e: Exception) {
                Log.w(TAG, "QR frame decode error", e)
            } finally {
                img.close()
            }
        }, cameraHandler)

        runCatching {
            val req = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                addTarget(previewSurface)
                addTarget(reader.surface)
                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                if (torchOn && torchSupported) {
                    set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_TORCH)
                }
            }
            previewRequestBuilder = req
            @Suppress("DEPRECATION")
            camera.createCaptureSession(
                listOf(previewSurface, reader.surface),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        if (cameraDevice == null) return
                        captureSession = session
                        runCatching { session.setRepeatingRequest(req.build(), null, cameraHandler) }
                    }

                    override fun onConfigureFailed(session: CameraCaptureSession) {
                        Log.w(TAG, "Camera2 session configure failed")
                    }
                },
                cameraHandler,
            )
        }.onFailure { Log.w(TAG, "createCaptureSession failed", it) }
    }

    private fun toggleTorch() {
        if (!torchSupported) return
        torchOn = !torchOn
        val session = captureSession ?: return
        val req = previewRequestBuilder ?: return
        runCatching {
            req.set(
                CaptureRequest.FLASH_MODE,
                if (torchOn) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF,
            )
            session.setRepeatingRequest(req.build(), null, cameraHandler)
        }
    }

    private fun closeCamera() {
        runCatching { captureSession?.close() }
        captureSession = null
        previewRequestBuilder = null
        runCatching { cameraDevice?.close() }
        cameraDevice = null
        runCatching { imageReader?.close() }
        imageReader = null
        torchOn = false
    }

    private fun deliverResult(text: String) {
        if (!delivered.compareAndSet(false, true)) return
        closeCamera()
        setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_QR_RESULT, text))
        finish()
    }

    private fun pickCameraId(mgr: CameraManager): String? {
        val ids = runCatching { mgr.cameraIdList }.getOrNull().orEmpty()
        return ids.firstOrNull { id ->
            runCatching {
                mgr.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) ==
                    CameraCharacteristics.LENS_FACING_BACK
            }.getOrDefault(false)
        } ?: ids.firstOrNull()
    }

    private fun chooseBestSize(sizes: List<Size>, targetW: Int, targetH: Int): Size {
        if (sizes.isEmpty()) return Size(targetW, targetH)
        return sizes
            .filter { it.width in 640..1920 && it.height in 480..1440 }
            .minByOrNull { abs(it.width - targetW) + abs(it.height - targetH) }
            ?: sizes.minByOrNull { abs(it.width - targetW) + abs(it.height - targetH) }
            ?: Size(targetW, targetH)
    }

    private fun configureTransform(tv: TextureView, viewW: Int, viewH: Int) {
        if (viewW <= 0 || viewH <= 0) return
        val displayRot = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            display?.rotation ?: Surface.ROTATION_0
        } else {
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay?.rotation ?: Surface.ROTATION_0
        }
        val viewRotDeg = when (displayRot) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }
        val rotated = (sensorOrientation - viewRotDeg + 360) % 180 == 90
        val bufW = (if (rotated) previewSize.height else previewSize.width).toFloat()
        val bufH = (if (rotated) previewSize.width else previewSize.height).toFloat()

        val matrix = Matrix()
        val viewRect = RectF(0f, 0f, viewW.toFloat(), viewH.toFloat())
        val cx = viewRect.centerX()
        val cy = viewRect.centerY()
        if (displayRot == Surface.ROTATION_90 || displayRot == Surface.ROTATION_270) {
            val bufferRect = RectF(0f, 0f, previewSize.height.toFloat(), previewSize.width.toFloat())
            bufferRect.offset(cx - bufferRect.centerX(), cy - bufferRect.centerY())
            matrix.setRectToRect(viewRect, bufferRect, Matrix.ScaleToFit.FILL)
            val scale = maxOf(
                viewH.toFloat() / previewSize.height.toFloat(),
                viewW.toFloat() / previewSize.width.toFloat(),
            )
            matrix.postScale(scale, scale, cx, cy)
            matrix.postRotate((90 * (displayRot - 2)).toFloat(), cx, cy)
        } else {
            val scale = maxOf(viewW / bufW, viewH / bufH)
            val sx = (bufW * scale) / viewW
            val sy = (bufH * scale) / viewH
            matrix.postScale(sx, sy, cx, cy)
            if (displayRot == Surface.ROTATION_180) {
                matrix.postRotate(180f, cx, cy)
            }
        }
        tv.setTransform(matrix)
    }

    companion object {
        private const val TAG = "QrScanner"
        const val EXTRA_QR_RESULT = "qr_result"
    }
}

@Composable
private fun ScannerScreen(
    hasPermission: Boolean,
    torchSupported: Boolean,
    torchOn: Boolean,
    onBack: () -> Unit,
    onRequestPermission: () -> Unit,
    onPickGallery: () -> Unit,
    onToggleTorch: () -> Unit,
    onBindTextureView: (TextureView) -> Unit,
    onRelease: () -> Unit,
) {
    DisposableEffect(Unit) {
        onDispose { onRelease() }
    }
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        if (hasPermission) {
            AndroidView(
                factory = { ctx -> TextureView(ctx).also(onBindTextureView) },
                modifier = Modifier.fillMaxSize(),
            )
            ScanReticleOverlay()
        } else {
            Column(
                Modifier
                    .fillMaxSize()
                    .padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text(
                    stringResource(R.string.qr_scanner_camera_denied),
                    color = Color.White,
                    style = MaterialTheme.typography.bodyLarge,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(16.dp))
                Button(onClick = onRequestPermission) {
                    Text(stringResource(R.string.qr_scanner_grant_camera))
                }
                Spacer(Modifier.height(12.dp))
                OutlinedButton(onClick = onPickGallery) {
                    Icon(Icons.Outlined.PhotoLibrary, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.qr_scanner_gallery))
                }
            }
        }

        // 顶部返回与标题
        Row(
            Modifier
                .fillMaxWidth()
                .safeDrawingPadding()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                shape = CircleShape,
                color = Color.Black.copy(alpha = 0.45f),
            ) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), tint = Color.White)
                }
            }
            Spacer(Modifier.width(8.dp))
            Text(
                stringResource(R.string.qr_scanner_title),
                color = Color.White,
                style = MaterialTheme.typography.titleMedium,
            )
        }

        // 底部提示 + 手电筒 / 相册识别按钮
        if (hasPermission) {
            Column(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .safeDrawingPadding()
                    .padding(horizontal = 24.dp, vertical = 28.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = Color.Black.copy(alpha = 0.56f),
                ) {
                    Text(
                        stringResource(R.string.qr_scanner_hint),
                        color = Color.White.copy(alpha = 0.94f),
                        style = MaterialTheme.typography.bodySmall,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (torchSupported) {
                        Surface(
                            onClick = onToggleTorch,
                            shape = RoundedCornerShape(24.dp),
                            color = if (torchOn) MaterialTheme.colorScheme.primary else Color.Black.copy(alpha = 0.55f),
                        ) {
                            Row(
                                Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    if (torchOn) Icons.Outlined.FlashOn else Icons.Outlined.FlashOff,
                                    null,
                                    tint = Color.White,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(Modifier.width(6.dp))
                                Text(stringResource(R.string.qr_scanner_torch), color = Color.White, style = MaterialTheme.typography.labelLarge)
                            }
                        }
                    }
                    Surface(
                        onClick = onPickGallery,
                        shape = RoundedCornerShape(24.dp),
                        color = Color.Black.copy(alpha = 0.55f),
                    ) {
                        Row(
                            Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Outlined.PhotoLibrary, null, tint = Color.White, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.qr_scanner_gallery), color = Color.White, style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ScanReticleOverlay() {
    val accent = MaterialTheme.colorScheme.primary
    Canvas(
        Modifier
            .fillMaxSize()
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen },
    ) {
        val boxSize = minOf(size.width, size.height) * 0.66f
        val left = (size.width - boxSize) / 2f
        val top = (size.height - boxSize) / 2f
        val right = left + boxSize
        val bottom = top + boxSize
        val corner = 24.dp.toPx()
        val stroke = 4.dp.toPx()

        drawRect(Color.Black.copy(alpha = 0.52f))
        drawRoundRect(
            color = Color.Transparent,
            topLeft = Offset(left, top),
            size = androidx.compose.ui.geometry.Size(boxSize, boxSize),
            cornerRadius = CornerRadius(18.dp.toPx()),
            blendMode = BlendMode.Clear,
        )
        // 四角高亮描边
        drawLine(accent, Offset(left, top + corner), Offset(left, top), stroke, StrokeCap.Round)
        drawLine(accent, Offset(left, top), Offset(left + corner, top), stroke, StrokeCap.Round)

        drawLine(accent, Offset(right - corner, top), Offset(right, top), stroke, StrokeCap.Round)
        drawLine(accent, Offset(right, top), Offset(right, top + corner), stroke, StrokeCap.Round)

        drawLine(accent, Offset(left, bottom - corner), Offset(left, bottom), stroke, StrokeCap.Round)
        drawLine(accent, Offset(left, bottom), Offset(left + corner, bottom), stroke, StrokeCap.Round)

        drawLine(accent, Offset(right - corner, bottom), Offset(right, bottom), stroke, StrokeCap.Round)
        drawLine(accent, Offset(right, bottom), Offset(right, bottom - corner), stroke, StrokeCap.Round)
    }
}
