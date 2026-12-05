package app.airhand.android.ui

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.ClipFiles
import app.airhand.android.core.TransferHistory
import app.airhand.android.host.HostService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 通知栏快捷传文件入口（透明无界面中转 Activity）：
 * - 发文件（任意格式）、发图片、发剪贴板文字；
 * - 直接复用当前已连接的远控会话或被控端会话，无需任何额外配对。
 */
class QuickTransferActivity : ComponentActivity() {
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var pendingClipboard = false

    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        handlePickedUris(uris, isImagePicker = false)
    }

    private val pickImages = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        handlePickedUris(uris, isImagePicker = true)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = AirhandApp.instance
        val liveSession = app.session.value?.takeIf { it.phase.value is RemoteSession.Phase.Live }
        val hostReady = HostService.canOfferFiles()
        val dropReady = app.scandrop.canSend()

        if (liveSession == null && !hostReady && !dropReady) {
            Toast.makeText(this, R.string.transfer_no_active_session, Toast.LENGTH_SHORT).show()
            startActivity(
                Intent(this, MainActivity::class.java)
                    .putExtra(MainActivity.EXTRA_TAB, MainActivity.TAB_TRANSFER)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
            finish()
            return
        }

        when (intent?.action) {
            ACTION_PICK_FILES -> pickFiles.launch(arrayOf("*/*"))
            ACTION_PICK_IMAGES -> pickImages.launch("image/*")
            ACTION_SEND_CLIPBOARD -> {
                if (liveSession == null && !dropReady) {
                    Toast.makeText(this, R.string.transfer_no_active_session, Toast.LENGTH_SHORT).show()
                    finish()
                } else {
                    pendingClipboard = true
                }
            }
            else -> finish()
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && pendingClipboard) {
            pendingClipboard = false
            val app = AirhandApp.instance
            val session = app.session.value?.takeIf { it.phase.value is RemoteSession.Phase.Live }
            val dropReady = app.scandrop.canSend()
            val text = app.clipboard.read()
            if (session == null && !dropReady) {
                Toast.makeText(this, R.string.transfer_no_active_session, Toast.LENGTH_SHORT).show()
            } else if (text.isNullOrEmpty()) {
                Toast.makeText(this, R.string.problem_no_clipboard_text, Toast.LENGTH_SHORT).show()
            } else if (session != null) {
                session.sendClipboard(text)
                TransferHistory.record(
                    kind = TransferHistory.Kind.TEXT,
                    outgoing = true,
                    title = getString(R.string.transfer_hist_clipboard),
                    preview = text.replace('\n', ' ').take(120),
                    source = TransferHistory.Source.REMOTE,
                    fullText = text,
                )
                Toast.makeText(this, R.string.clipboard_sent, Toast.LENGTH_SHORT).show()
            } else {
                val ok = app.scandrop.sendText(text)
                Toast.makeText(this, if (ok) R.string.clipboard_sent else R.string.clip_files_no_target, Toast.LENGTH_SHORT).show()
            }
            finish()
        }
    }

    private fun handlePickedUris(uris: List<Uri>, isImagePicker: Boolean) {
        if (uris.isEmpty()) {
            finish()
            return
        }
        val app = AirhandApp.instance
        val settings = app.settings.value
        val session = app.session.value?.takeIf { it.canOfferFiles() }
        val batchDir = if (uris.size > 1) {
            SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        } else null

        if (session == null && !HostService.canOfferFiles() && app.scandrop.canSend()) {
            app.scandrop.sendUris(applicationContext, uris) { sent ->
                ioScope.launch(Dispatchers.Main) {
                    Toast.makeText(
                        applicationContext,
                        if (sent > 0) R.string.drop_sent else R.string.clip_files_no_target,
                        Toast.LENGTH_SHORT,
                    ).show()
                    finish()
                }
            }
            return
        }

        ioScope.launch {
            val ok = if (session != null) {
                ClipFiles.offerAnyDropUris(
                    context = applicationContext,
                    uris = uris,
                    originalQuality = if (isImagePicker) settings.dropOriginalQuality else true,
                    autoPaste = settings.dropAutoPaste,
                    batchDir = batchDir,
                ) { files, hint -> session.offerFiles(files, hint) }
            } else if (HostService.canOfferFiles()) {
                ClipFiles.offer(applicationContext, uris) { files -> HostService.offerFiles(files) }
            } else {
                false
            }
            withContext(Dispatchers.Main) {
                Toast.makeText(
                    applicationContext,
                    if (ok) R.string.drop_sent else R.string.clip_files_no_target,
                    Toast.LENGTH_SHORT,
                ).show()
                finish()
            }
        }
    }

    companion object {
        const val ACTION_PICK_FILES = "app.airhand.android.QUICK_TRANSFER_FILES"
        const val ACTION_PICK_IMAGES = "app.airhand.android.QUICK_TRANSFER_IMAGES"
        const val ACTION_SEND_CLIPBOARD = "app.airhand.android.QUICK_TRANSFER_CLIPBOARD"
    }
}
