package app.airhand.android.ui.phone

import android.app.Activity
import android.content.Intent
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.QrCode2
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.AirhandInvite
import app.airhand.android.core.ClipFiles
import app.airhand.android.core.Code
import app.airhand.android.core.QrInvite
import app.airhand.android.core.TransferHistory
import app.airhand.android.ui.ContentMaxWidth
import app.airhand.android.ui.Messages
import app.airhand.android.ui.PageHeader
import app.airhand.android.ui.QrImportDialog
import app.airhand.android.ui.QrScannerActivity
import app.airhand.android.ui.QrShareDialog
import app.airhand.android.ui.cardBorder
import app.airhand.android.ui.theme.Brand
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class HistoryFilter { ALL, INCOMING, OUTGOING }
private enum class TransferChannel { REMOTE, SCANDROP }

/**
 * 独立的「传文件」主页签：
 * * 原生 ScanDrop 扫码快传（扫码直接接入手机端，不再跳转浏览器，并自动写入服务地址）；
 * * 远控直连状态条（有活跃远控会话时一键免配对直传）；
 * * 持久化收发记录（支持按全部/已接收/已发送筛选、一键保存/打开文件、复制完整文本、打开下载目录、清理记录）。
 */
@Composable
fun TransferTab(
    modifier: Modifier,
    snackbar: SnackbarHostState,
    onOpenSettings: () -> Unit,
    onScannedInvite: (AirhandInvite) -> String?,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by app.settings.flow.collectAsState()
    val dropState by app.scandrop.state.collectAsState()
    val session by app.session.collectAsState()
    val phase = session?.phase?.collectAsState()?.value
    val liveSession = session?.takeIf { phase is RemoteSession.Phase.Live }
    val history by TransferHistory.items.collectAsState()

    var textDraft by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf(HistoryFilter.ALL) }
    var showRoomQr by remember { mutableStateOf(false) }
    var showPasteDialog by remember { mutableStateOf(false) }
    var channel by remember(liveSession != null, dropState.active) {
        mutableStateOf(
            if (liveSession != null && !dropState.active) TransferChannel.REMOTE else TransferChannel.SCANDROP,
        )
    }
    val activeChannel = if (liveSession == null) TransferChannel.SCANDROP else channel

    val scanLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val raw = res.data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)?.trim().orEmpty()
        if (raw.isEmpty()) return@rememberLauncherForActivityResult
        val inv = QrInvite.parse(raw)
        if (inv == null) {
            scope.launch { snackbar.showSnackbar(ctx.getString(R.string.qr_invalid)) }
            return@rememberLauncherForActivityResult
        }
        val err = onScannedInvite(inv)
        if (err != null) {
            scope.launch { snackbar.showSnackbar(err) }
        }
    }

    val pickDropFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        app.scandrop.sendUris(ctx, uris) { sent ->
            scope.launch(Dispatchers.Main) {
                Toast.makeText(ctx, if (sent > 0) R.string.drop_sent else R.string.clip_files_no_target, Toast.LENGTH_SHORT).show()
            }
        }
    }

    val pickDropImages = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        app.scandrop.sendUris(ctx, uris) { sent ->
            scope.launch(Dispatchers.Main) {
                Toast.makeText(ctx, if (sent > 0) R.string.drop_sent else R.string.clip_files_no_target, Toast.LENGTH_SHORT).show()
            }
        }
    }

    val pickRemoteFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val s = liveSession ?: return@rememberLauncherForActivityResult
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch(Dispatchers.IO) {
            val ok = ClipFiles.offerAnyDropUris(
                context = ctx,
                uris = uris,
                originalQuality = settings.dropOriginalQuality,
                autoPaste = settings.dropAutoPaste,
                batchDir = null,
            ) { files, hint -> s.offerFiles(files, hint) }
            withContext(Dispatchers.Main) {
                Toast.makeText(ctx, if (ok) R.string.drop_sent else R.string.clip_files_no_target, Toast.LENGTH_SHORT).show()
            }
        }
    }

    val pickRemoteImages = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        val s = liveSession ?: return@rememberLauncherForActivityResult
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch(Dispatchers.IO) {
            val ok = ClipFiles.offerAnyDropUris(
                context = ctx,
                uris = uris,
                originalQuality = settings.dropOriginalQuality,
                autoPaste = settings.dropAutoPaste,
                batchDir = null,
            ) { files, hint -> s.offerFiles(files, hint) }
            withContext(Dispatchers.Main) {
                Toast.makeText(ctx, if (ok) R.string.drop_sent else R.string.clip_files_no_target, Toast.LENGTH_SHORT).show()
            }
        }
    }

    val filtered = remember(history, filter) {
        when (filter) {
            HistoryFilter.ALL -> history
            HistoryFilter.INCOMING -> history.filter { !it.outgoing }
            HistoryFilter.OUTGOING -> history.filter { it.outgoing }
        }
    }

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        contentPadding = PaddingValues(bottom = 28.dp),
    ) {
        // 统一顶栏
        item {
            PageHeader(
                title = stringResource(R.string.tab_transfer),
                actions = {
                    IconButton(onClick = { scanLauncher.launch(Intent(ctx, QrScannerActivity::class.java)) }) {
                        Icon(Icons.Outlined.QrCodeScanner, stringResource(R.string.scandrop_scan_join))
                    }
                    IconButton(onClick = {
                        if (!ClipFiles.openDownloadsFolder(ctx)) {
                            Toast.makeText(ctx, R.string.transfer_cannot_open, Toast.LENGTH_SHORT).show()
                        }
                    }) {
                        Icon(Icons.Outlined.FolderOpen, stringResource(R.string.transfer_open_downloads))
                    }
                },
            )
        }

        // 模块 1：统一传输工作台卡片（远控直传与 ScanDrop 扫码快传二合一通道切换，消除双横幅与重复发文件按钮）
        item {
            Card(
                Modifier
                    .widthIn(max = ContentMaxWidth)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                shape = RoundedCornerShape(22.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                border = cardBorder(),
            ) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (liveSession != null) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(
                                selected = activeChannel == TransferChannel.REMOTE,
                                onClick = { channel = TransferChannel.REMOTE },
                                label = { Text(stringResource(R.string.drop_channel_remote)) },
                            )
                            FilterChip(
                                selected = activeChannel == TransferChannel.SCANDROP,
                                onClick = { channel = TransferChannel.SCANDROP },
                                label = { Text(stringResource(R.string.drop_channel_scandrop)) },
                            )
                        }
                    }

                    if (activeChannel == TransferChannel.REMOTE && liveSession != null) {
                        val hostName by liveSession.hostName.collectAsState()
                        val label = hostName.ifBlank { Code.format(liveSession.code) }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(9.dp).clip(CircleShape).background(Brand.good))
                            Spacer(Modifier.width(8.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    stringResource(R.string.transfer_remote_ready, label),
                                    style = MaterialTheme.typography.titleSmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    stringResource(R.string.transfer_direct_badge),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }

                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { pickRemoteFiles.launch(arrayOf("*/*")) },
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.UploadFile, null, Modifier.size(17.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.transfer_notif_action_file), maxLines = 1)
                            }
                            FilledTonalButton(
                                onClick = { pickRemoteImages.launch("image/*") },
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.PhotoLibrary, null, Modifier.size(17.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.transfer_notif_action_image), maxLines = 1)
                            }
                            OutlinedButton(
                                onClick = {
                                    val clip = app.clipboard.read()
                                    if (clip.isNullOrBlank()) {
                                        Toast.makeText(ctx, R.string.problem_no_clipboard_text, Toast.LENGTH_SHORT).show()
                                    } else {
                                        liveSession.sendClipboard(clip)
                                        TransferHistory.record(
                                            kind = TransferHistory.Kind.TEXT,
                                            outgoing = true,
                                            title = ctx.getString(R.string.transfer_hist_clipboard),
                                            preview = clip.replace('\n', ' ').take(120),
                                            source = TransferHistory.Source.REMOTE,
                                            fullText = clip,
                                        )
                                        Toast.makeText(ctx, R.string.clipboard_sent, Toast.LENGTH_SHORT).show()
                                    }
                                },
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.ContentPaste, null, Modifier.size(17.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.transfer_notif_action_clip), maxLines = 1)
                            }
                        }

                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedTextField(
                                value = textDraft,
                                onValueChange = { textDraft = it },
                                placeholder = { Text(stringResource(R.string.transfer_text_placeholder)) },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                            )
                            Button(
                                enabled = textDraft.isNotBlank(),
                                onClick = {
                                    val msg = textDraft.trim()
                                    if (msg.isNotEmpty()) {
                                        liveSession.sendClipboard(msg)
                                        val isUrl = TransferHistory.isPureUrl(msg)
                                        TransferHistory.record(
                                            kind = TransferHistory.Kind.TEXT,
                                            outgoing = true,
                                            title = ctx.getString(if (isUrl) R.string.transfer_hist_url else R.string.transfer_hist_text),
                                            preview = msg.replace('\n', ' ').take(120),
                                            source = TransferHistory.Source.REMOTE,
                                            fullText = msg,
                                        )
                                        textDraft = ""
                                        Toast.makeText(ctx, R.string.clipboard_sent, Toast.LENGTH_SHORT).show()
                                    }
                                },
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                Text(stringResource(R.string.transfer_send_text))
                            }
                        }
                    } else if (!dropState.active) {
                        Text(stringResource(R.string.scandrop_card_title), style = MaterialTheme.typography.titleMedium)
                        Text(
                            stringResource(R.string.scandrop_card_idle_desc),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { scanLauncher.launch(Intent(ctx, QrScannerActivity::class.java)) },
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.QrCodeScanner, null, Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(stringResource(R.string.scandrop_scan_join), maxLines = 1)
                            }
                            if (settings.scandropUrl.isNotBlank()) {
                                OutlinedButton(
                                    onClick = {
                                        val err = app.scandrop.createRoom(settings.scandropUrl)
                                        if (err != null) {
                                            scope.launch { snackbar.showSnackbar(err) }
                                        } else {
                                            showRoomQr = true
                                        }
                                    },
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Icon(Icons.Outlined.QrCode2, null, Modifier.size(18.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text(stringResource(R.string.scandrop_create_room), maxLines = 1)
                                }
                            } else {
                                OutlinedButton(
                                    onClick = onOpenSettings,
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text(stringResource(R.string.open_settings), maxLines = 1)
                                }
                            }
                        }
                        TextButton(
                            onClick = { showPasteDialog = true },
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                        ) {
                            Icon(Icons.Outlined.Link, null, Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.scandrop_paste_link))
                        }
                    } else {
                        // 已进入 ScanDrop 房间
                        val dotColor = when {
                            dropState.connected -> Brand.good
                            dropState.wsConnected -> MaterialTheme.colorScheme.primary
                            else -> Brand.warn
                        }
                        val statusText = when {
                            dropState.connected -> stringResource(
                                R.string.scandrop_status_connected,
                                dropState.peerName ?: "${dropState.peerCount}",
                            )
                            dropState.wsConnected -> stringResource(R.string.scandrop_status_waiting, dropState.roomId)
                            else -> stringResource(R.string.scandrop_status_connecting)
                        }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(9.dp).clip(CircleShape).background(dotColor))
                            Spacer(Modifier.width(8.dp))
                            Column(Modifier.weight(1f)) {
                                Text(statusText, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    dropState.baseUrl,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            IconButton(onClick = { showRoomQr = true }) {
                                Icon(Icons.Outlined.QrCode2, stringResource(R.string.scandrop_share_room_qr))
                            }
                            TextButton(onClick = { app.scandrop.disconnect() }) {
                                Text(stringResource(R.string.scandrop_disconnect), color = MaterialTheme.colorScheme.error)
                            }
                        }

                        dropState.error?.let { err ->
                            Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        }
                        dropState.busyText?.let { busy ->
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                                Text(busy, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                            }
                        }

                        // 发文件 / 发图片 / 发剪贴板
                        val canSend = dropState.wsConnected
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { pickDropFiles.launch(arrayOf("*/*")) },
                                enabled = canSend,
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.UploadFile, null, Modifier.size(17.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.transfer_notif_action_file), maxLines = 1)
                            }
                            FilledTonalButton(
                                onClick = { pickDropImages.launch("image/*") },
                                enabled = canSend,
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.PhotoLibrary, null, Modifier.size(17.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.transfer_notif_action_image), maxLines = 1)
                            }
                            OutlinedButton(
                                onClick = {
                                    val clip = app.clipboard.read()
                                    if (clip.isNullOrBlank()) {
                                        Toast.makeText(ctx, R.string.problem_no_clipboard_text, Toast.LENGTH_SHORT).show()
                                    } else if (app.scandrop.sendText(clip)) {
                                        Toast.makeText(ctx, R.string.clipboard_sent, Toast.LENGTH_SHORT).show()
                                    }
                                },
                                enabled = canSend,
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.ContentPaste, null, Modifier.size(17.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.transfer_notif_action_clip), maxLines = 1)
                            }
                        }

                        // 直接发文字 / 链接
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedTextField(
                                value = textDraft,
                                onValueChange = { textDraft = it },
                                placeholder = { Text(stringResource(R.string.transfer_text_placeholder)) },
                                singleLine = true,
                                enabled = canSend,
                                modifier = Modifier.weight(1f),
                            )
                            Button(
                                enabled = canSend && textDraft.isNotBlank(),
                                onClick = {
                                    if (app.scandrop.sendText(textDraft)) {
                                        textDraft = ""
                                        Toast.makeText(ctx, R.string.clipboard_sent, Toast.LENGTH_SHORT).show()
                                    }
                                },
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                Text(stringResource(R.string.transfer_send_text))
                            }
                        }
                    }
                }
            }
        }

        // 模块 3：传输记录标题、筛选与操作
        item {
            Column(
                Modifier
                    .widthIn(max = ContentMaxWidth)
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 6.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.transfer_history_title, history.size),
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.weight(1f),
                    )
                    if (history.isNotEmpty()) {
                        TextButton(
                            onClick = {
                                TransferHistory.clear()
                                Toast.makeText(ctx, R.string.transfer_history_cleared, Toast.LENGTH_SHORT).show()
                            },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                        ) {
                            Text(stringResource(R.string.transfer_history_clear), color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = filter == HistoryFilter.ALL,
                        onClick = { filter = HistoryFilter.ALL },
                        label = { Text(stringResource(R.string.transfer_filter_all)) },
                    )
                    FilterChip(
                        selected = filter == HistoryFilter.INCOMING,
                        onClick = { filter = HistoryFilter.INCOMING },
                        label = { Text(stringResource(R.string.transfer_filter_in)) },
                    )
                    FilterChip(
                        selected = filter == HistoryFilter.OUTGOING,
                        onClick = { filter = HistoryFilter.OUTGOING },
                        label = { Text(stringResource(R.string.transfer_filter_out)) },
                    )
                }
            }
        }

        if (filtered.isEmpty()) {
            item {
                Surface(
                    modifier = Modifier
                        .widthIn(max = ContentMaxWidth)
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                    shape = RoundedCornerShape(18.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = cardBorder(alpha = 0.55f),
                ) {
                    Text(
                        stringResource(R.string.transfer_history_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(20.dp),
                    )
                }
            }
        } else {
            items(filtered, key = { it.id }) { rec ->
                Box(
                    Modifier
                        .widthIn(max = ContentMaxWidth)
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                ) {
                    TransferRecordCard(rec)
                }
            }
        }
    }

    if (showRoomQr && dropState.qrUrl.isNotBlank()) {
        QrShareDialog(
            title = stringResource(R.string.scandrop_room_qr_title, dropState.roomId),
            subtitle = stringResource(R.string.scandrop_room_qr_subtitle),
            uri = dropState.qrUrl,
            onDismiss = { showRoomQr = false },
        )
    }

    if (showPasteDialog) {
        QrImportDialog(
            title = stringResource(R.string.scandrop_paste_link),
            hint = stringResource(R.string.scandrop_card_idle_desc),
            placeholder = "https://drop.example.com/?room=...#k=...",
            onImport = { raw ->
                val inv = QrInvite.parse(raw) ?: return@QrImportDialog ctx.getString(R.string.qr_invalid)
                onScannedInvite(inv)
            },
            onDismiss = { showPasteDialog = false },
        )
    }
}

/**
 * 单条可交互传输记录卡片（在主界面「传文件」页与远控悬浮菜单中共用）：
 * * 已保存文件/图片：点击直接打开，支持转发分享；
 * * 远控发来的待保存文件：点击直接拉取保存至 `下载/Airhand` 并打开；
 * * 文本 / 链接：点击复制完整文本，链接支持直接打开。
 */
@Composable
fun TransferRecordCard(rec: TransferHistory.Record) {
    val ctx = LocalContext.current
    val app = AirhandApp.instance
    val canSaveOffer = !rec.outgoing && rec.offerKey != null && ClipFiles.hasOffer(rec.offerKey)
    val canOpenFile = rec.savedUri != null
    val isUrl = rec.kind == TransferHistory.Kind.TEXT && TransferHistory.isPureUrl(rec.fullText)

    fun primaryAction() {
        when {
            rec.kind == TransferHistory.Kind.TEXT -> {
                val content = rec.fullText?.takeIf { it.isNotEmpty() } ?: rec.preview
                app.clipboard.write(content)
                Toast.makeText(ctx, R.string.copied, Toast.LENGTH_SHORT).show()
            }
            canOpenFile -> {
                if (!ClipFiles.openUri(ctx, rec.savedUri!!, rec.mimeType)) {
                    Toast.makeText(ctx, R.string.transfer_cannot_open, Toast.LENGTH_SHORT).show()
                }
            }
            canSaveOffer -> {
                ClipFiles.save(ctx, rec.offerKey!!, rec.id, openAfter = true)
            }
            !rec.outgoing && rec.offerKey != null -> {
                Toast.makeText(ctx, R.string.transfer_offer_expired, Toast.LENGTH_SHORT).show()
            }
        }
    }

    val kindIcon = when (rec.kind) {
        TransferHistory.Kind.IMAGE -> Icons.Outlined.Image
        TransferHistory.Kind.FILE -> Icons.Outlined.Description
        TransferHistory.Kind.TEXT -> if (isUrl) Icons.Outlined.Link else Icons.Outlined.ContentCopy
    }
    val dirLabel = stringResource(if (rec.outgoing) R.string.transfer_dir_out else R.string.transfer_dir_in)
    val srcLabel = stringResource(
        if (rec.source == TransferHistory.Source.SCANDROP) R.string.transfer_source_scandrop else R.string.transfer_source_remote,
    )
    val ago = Messages.ago(ctx, rec.timestampMs)
    val metaLine = listOfNotNull(
        "$dirLabel · $srcLabel",
        rec.preview.takeIf { it.isNotBlank() && it != rec.title },
        ago.takeIf { it.isNotBlank() },
    ).joinToString(" · ")

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(enabled = !rec.saving) { primaryAction() },
    ) {
        Row(
            Modifier.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(
                        if (rec.outgoing) MaterialTheme.colorScheme.primaryContainer
                        else MaterialTheme.colorScheme.tertiaryContainer,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    kindIcon,
                    null,
                    tint = if (rec.outgoing) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onTertiaryContainer,
                    modifier = Modifier.size(18.dp),
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    rec.title,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    metaLine,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            when {
                rec.saving -> {
                    CircularProgressIndicator(Modifier.padding(horizontal = 8.dp).size(18.dp), strokeWidth = 2.dp)
                }
                canSaveOffer -> {
                    TextButton(
                        onClick = { ClipFiles.save(ctx, rec.offerKey!!, rec.id, openAfter = true) },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                    ) {
                        Icon(Icons.Outlined.Download, null, Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(stringResource(R.string.transfer_save_and_open))
                    }
                }
                canOpenFile -> {
                    IconButton(
                        onClick = {
                            if (!ClipFiles.openUri(ctx, rec.savedUri!!, rec.mimeType)) {
                                Toast.makeText(ctx, R.string.transfer_cannot_open, Toast.LENGTH_SHORT).show()
                            }
                        },
                        modifier = Modifier.size(34.dp),
                    ) {
                        Icon(Icons.AutoMirrored.Outlined.OpenInNew, stringResource(R.string.transfer_open), Modifier.size(18.dp))
                    }
                    IconButton(
                        onClick = { ClipFiles.shareUri(ctx, rec.savedUri!!, rec.mimeType) },
                        modifier = Modifier.size(34.dp),
                    ) {
                        Icon(Icons.Outlined.Share, stringResource(R.string.share), Modifier.size(17.dp))
                    }
                }
                rec.kind == TransferHistory.Kind.TEXT -> {
                    if (isUrl) {
                        IconButton(
                            onClick = { ClipFiles.openUrl(ctx, rec.fullText!!) },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Outlined.OpenInNew, stringResource(R.string.transfer_open_link), Modifier.size(18.dp))
                        }
                    }
                    IconButton(
                        onClick = { primaryAction() },
                        modifier = Modifier.size(34.dp),
                    ) {
                        Icon(Icons.Outlined.ContentCopy, stringResource(R.string.copy), Modifier.size(17.dp))
                    }
                }
            }
            IconButton(
                onClick = { TransferHistory.remove(rec.id) },
                modifier = Modifier.size(32.dp),
            ) {
                Icon(Icons.Outlined.DeleteOutline, stringResource(R.string.delete), Modifier.size(16.dp))
            }
        }
    }
}
