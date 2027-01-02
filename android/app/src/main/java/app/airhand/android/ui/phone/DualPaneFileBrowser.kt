package app.airhand.android.ui.phone

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.util.Base64
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Article
import androidx.compose.material.icons.outlined.AudioFile
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.DoneAll
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.FolderZip
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.LibraryMusic
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Movie
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.ClipFiles
import app.airhand.android.core.Code
import app.airhand.android.core.DevicePreviewManager
import app.airhand.android.core.LocalFileSystem
import app.airhand.android.core.OsKind
import app.airhand.android.core.ScanDropClient
import app.airhand.android.core.TransferHistory
import app.airhand.android.data.SavedDevice
import app.airhand.android.ui.AndroidPreviewKind
import app.airhand.android.ui.AndroidPreviewState
import app.airhand.android.ui.FS_CHUNK
import app.airhand.android.ui.FilePreviewOverlay
import app.airhand.android.ui.FilePropertiesDialog
import app.airhand.android.ui.FileSortMode
import app.airhand.android.ui.PREVIEW_MEDIA_LIMIT
import app.airhand.android.ui.PREVIEW_TEXT_LIMIT
import app.airhand.android.ui.RemoteFsEntry
import app.airhand.android.ui.RemoteFsRoot
import app.airhand.android.ui.ToolLinkHandle
import app.airhand.android.ui.YunshuSegment
import app.airhand.android.ui.YunshuSegmentedBar
import app.airhand.android.ui.YunshuSwitch
import app.airhand.android.ui.acquireToolLink
import app.airhand.android.ui.cardBorder
import app.airhand.android.ui.fmtSize
import app.airhand.android.ui.formatFileDateTime
import app.airhand.android.ui.fsSortLabel
import app.airhand.android.ui.isTabletLayout
import app.airhand.android.ui.joinPath
import app.airhand.android.ui.localizedFsRootLabel
import app.airhand.android.ui.previewKindFor
import app.airhand.android.ui.sortFsEntries
import app.airhand.android.ui.theme.Brand
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

private const val LOCAL_ID = "__local__"
private const val ROOM_FS_CHUNK = 32 * 1024

private enum class EndpointTransport { LOCAL, LIVE, ROOM_P2P, ROOM_WS, HOST, OFFLINE }

private data class PaneEndpoint(
    val id: String,
    val label: String,
    val sub: String,
    val osKind: OsKind,
    val transport: EndpointTransport,
    val online: Boolean,
    val browsable: Boolean,
    val device: SavedDevice? = null,
    val roomPeer: ScanDropClient.RoomPeer? = null,
)

private interface FsBridge {
    val id: String
    val label: String
    val sep: String
    val chunkSize: Int
    suspend fun call(req: JSONObject): JSONObject
    fun close()
}

private class LocalFsBridge(
    private val context: android.content.Context,
    override val label: String,
) : FsBridge {
    override val id = LOCAL_ID
    override val sep = "/"
    override val chunkSize = FS_CHUNK

    override suspend fun call(req: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        LocalFileSystem.handle(context, req)
    }

    override fun close() {}
}

private class ScanDropFsBridge(
    override val id: String,
    override val label: String,
    private val peerId: String,
    private val client: ScanDropClient,
    override val sep: String,
) : FsBridge {
    override val chunkSize = ROOM_FS_CHUNK
    override suspend fun call(req: JSONObject): JSONObject = client.fsCall(peerId, req)
    override fun close() {}
}

private class RemoteFsBridge(
    override val id: String,
    override val label: String,
    private val handle: ToolLinkHandle,
    override val sep: String,
) : FsBridge {
    override val chunkSize = FS_CHUNK
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val pumpJob: Job = scope.launch {
        handle.session.fsEvents.collect { (reqId, resp) -> handle.onFsResp(reqId, resp) }
    }
    override suspend fun call(req: JSONObject): JSONObject = handle.fsCall(req)
    override fun close() {
        pumpJob.cancel()
        handle.close()
    }
}

private enum class QueueStatus { QUEUED, RUNNING, PAUSED, DONE, CANCELLED, FAILED }

private data class DualTransferTask(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val isDir: Boolean,
    val srcId: String,
    val srcLabel: String,
    val srcPath: String,
    val srcSep: String,
    val dstId: String,
    val dstLabel: String,
    val dstPath: String,
    val dstSep: String,
    val totalBytes: Long,
    val transferredBytes: Long = 0L,
    val offset: Long = 0L,
    val status: QueueStatus = QueueStatus.QUEUED,
    val error: String? = null,
    val targetSide: Int,
)

private class PaneState {
    var bridge by mutableStateOf<FsBridge?>(null)
    var cwd by mutableStateOf("")
    var roots by mutableStateOf<List<RemoteFsRoot>>(emptyList())
    var entries by mutableStateOf<List<RemoteFsEntry>>(emptyList())
    var loading by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var sortMode by mutableStateOf(FileSortMode.MTIME_DESC)
    var batchMode by mutableStateOf(false)
    var showHidden by mutableStateOf(false)
    var searchOpen by mutableStateOf(false)
    var searchQuery by mutableStateOf("")
    var loadGen: Int = 0
    val selected = mutableStateMapOf<String, RemoteFsEntry>()
    val backStack = mutableStateListOf<String>()
}

private fun fileEntryVisual(name: String, isDir: Boolean, isDrive: Boolean = false): Pair<ImageVector, Color> {
    if (isDrive) return Icons.Outlined.Storage to Color(0xFF64748B)
    if (isDir) {
        val low = name.trim().lowercase()
        return when (low) {
            "pictures", "photos", "dcim", "图片", "相册" -> Icons.Outlined.PhotoLibrary to Color(0xFF2AA87E)
            "videos", "movies", "视频", "影片" -> Icons.Outlined.VideoLibrary to Color(0xFFDF5E63)
            "music", "音乐" -> Icons.Outlined.LibraryMusic to Color(0xFF8B68D6)
            "download", "downloads", "下载" -> Icons.Outlined.Download to Color(0xFF3E83E3)
            "documents", "my documents", "文档", "我的文档" -> Icons.Outlined.Description to Color(0xFF4F8DE8)
            else -> Icons.Outlined.Folder to Color(0xFFEDA632)
        }
    }
    val ext = name.substringAfterLast('.', "").lowercase()
    return when (ext) {
        "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "heic", "ico" -> Icons.Outlined.Image to Color(0xFF1DA69A)
        "mp4", "mkv", "mov", "avi", "wmv", "webm", "m4v" -> Icons.Outlined.Movie to Color(0xFF7B61D9)
        "mp3", "wav", "flac", "aac", "ogg", "m4a", "opus" -> Icons.Outlined.AudioFile to Color(0xFFD65C9B)
        "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz", "iso" -> Icons.Outlined.FolderZip to Color(0xFFD99430)
        "pdf" -> Icons.Outlined.PictureAsPdf to Color(0xFFE04B4E)
        "kt", "kts", "java", "ts", "tsx", "js", "jsx", "py", "rs", "go", "c", "h", "cpp", "cs", "html", "css", "json", "xml", "yaml", "yml", "sql", "sh", "ps1" ->
            Icons.Outlined.Code to Color(0xFF4B607C)
        "txt", "md", "log", "csv", "ini", "conf", "doc", "docx" -> Icons.Outlined.Article to Color(0xFF3B7DD6)
        "apk", "exe", "msi", "dmg", "deb" -> Icons.Outlined.Inventory2 to Color(0xFF2C82C9)
        else -> Icons.Outlined.Description to Color(0xFF8C9AAE)
    }
}

private fun formatShortDate(ms: Long?): String {
    if (ms == null || ms <= 0L) return "—"
    return runCatching {
        SimpleDateFormat("MM/dd HH:mm", Locale.getDefault()).format(Date(ms))
    }.getOrDefault("—")
}

private fun osShortTag(os: String): String = when (OsKind.of(os)) {
    OsKind.WINDOWS -> "Win"
    OsKind.MAC -> "Mac"
    OsKind.LINUX -> "Linux"
    OsKind.ANDROID -> "Android"
    OsKind.IOS -> "iOS"
    else -> "PC"
}

private fun transportLabelRes(t: EndpointTransport): Int = when (t) {
    EndpointTransport.LOCAL -> R.string.dp_badge_local
    EndpointTransport.LIVE -> R.string.dp_badge_live
    EndpointTransport.ROOM_P2P -> R.string.dp_badge_p2p
    EndpointTransport.ROOM_WS -> R.string.dp_badge_room
    EndpointTransport.HOST -> R.string.dp_badge_host
    EndpointTransport.OFFLINE -> R.string.dp_badge_offline
}

private fun osIcon(kind: OsKind) = when (kind) {
    OsKind.ANDROID, OsKind.IOS -> Icons.Outlined.PhoneAndroid
    else -> Icons.Outlined.Computer
}

@Composable
internal fun DualPaneFileBrowser(
    devices: List<SavedDevice>,
    isWide: Boolean,
    onQuickSendFiles: () -> Unit = {},
    onQuickSendImages: () -> Unit = {},
    onQuickSendClipboard: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by app.settings.flow.collectAsState()
    val dropState by app.scandrop.state.collectAsState()
    val history by TransferHistory.items.collectAsState()
    val previewEntries by app.devicePreviews.entries.collectAsState()
    val liveSession by app.session.collectAsState()
    val livePhase = liveSession?.phase?.collectAsState()?.value

    // Merge local + ScanDrop room peers (code-free!) + all saved devices (dedup by hostCode or name)
    val endpoints = remember(devices, dropState.roomPeers, previewEntries, liveSession, livePhase) {
        val localLabel = ctx.getString(R.string.dp_local_storage)
        val matchedRoomIds = mutableSetOf<String>()
        val savedEps = devices.map { d ->
            val title = d.title().ifBlank { Code.format(d.code) }
            val isLive = liveSession != null && livePhase == RemoteSession.Phase.Live &&
                (liveSession!!.code == d.code || (d.hostKey != null && liveSession!!.hostKey.equals(d.hostKey, ignoreCase = true)))
            val st = previewEntries[app.devicePreviews.keyOf(d)]?.status
            val hostOnline = isLive || st == DevicePreviewManager.Status.ONLINE || st == DevicePreviewManager.Status.LOCKED
            val rp = dropState.roomPeers.firstOrNull {
                (!it.hostCode.isNullOrBlank() && it.hostCode == d.code) ||
                    it.name.trim().equals(title.trim(), ignoreCase = true)
            }
            if (rp != null) matchedRoomIds.add(rp.id)
            val transport = when {
                isLive -> EndpointTransport.LIVE
                rp?.p2p == true -> EndpointTransport.ROOM_P2P
                rp != null -> EndpointTransport.ROOM_WS
                hostOnline -> EndpointTransport.HOST
                else -> EndpointTransport.OFFLINE
            }
            val osKind = OsKind.of(d.hostOs.ifBlank { rp?.os.orEmpty() })
            PaneEndpoint(
                id = d.code,
                label = title,
                sub = d.hostOs.ifBlank { osShortTag(rp?.os.orEmpty()) },
                osKind = osKind,
                transport = transport,
                online = hostOnline || rp != null,
                browsable = hostOnline || rp?.fsCap == true || rp == null,
                device = d,
                roomPeer = rp,
            )
        }
        val extraRoomEps = dropState.roomPeers
            .filter { it.id !in matchedRoomIds }
            .map { rp ->
                val osKind = OsKind.of(rp.os.orEmpty())
                PaneEndpoint(
                    id = "room:${rp.id}",
                    label = rp.name,
                    sub = osShortTag(rp.os.orEmpty()),
                    osKind = osKind,
                    transport = if (rp.p2p) EndpointTransport.ROOM_P2P else EndpointTransport.ROOM_WS,
                    online = true,
                    browsable = rp.fsCap,
                    roomPeer = rp,
                )
            }
        val sortedPeers = (savedEps + extraRoomEps).sortedWith(
            compareBy<PaneEndpoint> { it.transport.ordinal }.thenBy { it.label.lowercase() },
        )
        listOf(
            PaneEndpoint(
                id = LOCAL_ID,
                label = localLabel,
                sub = "Android",
                osKind = OsKind.ANDROID,
                transport = EndpointTransport.LOCAL,
                online = true,
                browsable = true,
            ),
        ) + sortedPeers
    }

    var leftId by rememberSaveable { mutableStateOf(LOCAL_ID) }
    var rightId by rememberSaveable { mutableStateOf("") }
    var activeMobileSide by rememberSaveable { mutableStateOf(0) }
    val isTablet = isTabletLayout()
    val paneHeight = when {
        isTablet -> 420.dp
        isWide -> 320.dp
        else -> 380.dp
    }

    LaunchedEffect(endpoints) {
        val current = endpoints.firstOrNull { it.id == rightId }
        if (current == null) {
            rightId = endpoints.firstOrNull { it.id != LOCAL_ID && it.online }?.id
                ?: endpoints.firstOrNull { it.id != LOCAL_ID }?.id.orEmpty()
        }
    }

    val bridges = remember { ConcurrentHashMap<String, FsBridge>() }
    val localBridge = remember { LocalFsBridge(ctx.applicationContext, ctx.getString(R.string.dp_local_storage)) }
    val leftState = remember { PaneState() }
    val rightState = remember { PaneState() }

    DisposableEffect(Unit) {
        onDispose {
            bridges.values.forEach { runCatching { it.close() } }
            bridges.clear()
        }
    }

    suspend fun ensureBridge(id: String): FsBridge {
        if (id == LOCAL_ID) return localBridge
        bridges[id]?.let { return it }
        val ep = endpoints.firstOrNull { it.id == id } ?: error("device not found")
        // Smart priority: active remote control -> code-free ScanDrop room FS -> host control code (with room fallback)
        if (ep.transport == EndpointTransport.LIVE && ep.device != null) {
            val handle = acquireToolLink(app, ep.device).getOrThrow()
            val rootsResp = handle.fsCall(JSONObject().put("op", "roots"))
            val b = RemoteFsBridge(id, ep.label, handle, rootsResp.optString("sep", "/"))
            bridges[id] = b
            return b
        }
        val rp = ep.roomPeer
        if (rp != null && rp.fsCap) {
            val rootsResp = app.scandrop.fsCall(rp.id, JSONObject().put("op", "roots"))
            if (rootsResp.optString("kind") != "err") {
                val b = ScanDropFsBridge(id, ep.label, rp.id, app.scandrop, rootsResp.optString("sep", "/"))
                bridges[id] = b
                return b
            }
        }
        val dev = ep.device ?: error(ctx.getString(R.string.dp_room_no_fs))
        val res = acquireToolLink(app, dev)
        if (res.isSuccess) {
            val handle = res.getOrThrow()
            val rootsResp = handle.fsCall(JSONObject().put("op", "roots"))
            val b = RemoteFsBridge(id, ep.label, handle, rootsResp.optString("sep", "/"))
            bridges[id] = b
            return b
        }
        if (rp != null && rp.fsCap) {
            val rootsResp = app.scandrop.fsCall(rp.id, JSONObject().put("op", "roots"))
            val b = ScanDropFsBridge(id, ep.label, rp.id, app.scandrop, rootsResp.optString("sep", "/"))
            bridges[id] = b
            return b
        }
        throw res.exceptionOrNull() ?: error(ctx.getString(R.string.dp_room_no_fs))
    }

    suspend fun loadDir(state: PaneState, bridge: FsBridge, path: String, expectedGen: Int = state.loadGen) {
        state.loading = true
        state.error = null
        state.selected.clear()
        runCatching {
            val resp = bridge.call(JSONObject().put("op", "list").put("path", path))
            if (state.loadGen != expectedGen) return
            if (resp.optString("kind") == "err") {
                state.error = resp.optString("message", "error")
                state.loading = false
            } else {
                state.cwd = resp.optString("path", path)
                val arr = resp.optJSONArray("entries")
                val list = ArrayList<RemoteFsEntry>(arr?.length() ?: 0)
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val o = arr.getJSONObject(i)
                        list.add(
                            RemoteFsEntry(
                                name = o.optString("name"),
                                path = o.optString("path"),
                                isDir = o.optBoolean("isDir"),
                                size = o.optLong("size", 0L),
                                mtime = if (o.isNull("mtime")) null else o.optLong("mtime").takeIf { it > 0L },
                                ctime = if (o.isNull("ctime")) null else o.optLong("ctime").takeIf { it > 0L },
                            ),
                        )
                    }
                }
                state.entries = list
                state.loading = false
            }
        }.onFailure {
            if (state.loadGen != expectedGen) return
            state.error = it.message ?: "failed"
            state.loading = false
        }
    }

    suspend fun initPane(state: PaneState, id: String, reconnect: Boolean = false) {
        val gen = ++state.loadGen
        // Immediately clear stale local/previous device entries before connecting
        state.bridge = null
        state.entries = emptyList()
        state.roots = emptyList()
        state.cwd = ""
        state.selected.clear()
        state.backStack.clear()
        state.searchQuery = ""
        state.searchOpen = false
        state.batchMode = false
        state.error = null
        if (id.isBlank()) {
            state.loading = false
            return
        }
        val ep = endpoints.firstOrNull { it.id == id }
        if (ep?.roomPeer != null && !ep.browsable) {
            state.loading = false
            return
        }
        if (reconnect && id != LOCAL_ID) {
            bridges.remove(id)?.close()
        }
        state.loading = true
        runCatching {
            val b = ensureBridge(id)
            if (state.loadGen != gen) return
            state.bridge = b
            val r = b.call(JSONObject().put("op", "roots"))
            if (state.loadGen != gen) return
            val arr = r.optJSONArray("roots")
            val list = ArrayList<RemoteFsRoot>(arr?.length() ?: 0)
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    list.add(RemoteFsRoot(o.optString("label"), o.optString("path"), o.optString("kind")))
                }
            }
            state.roots = list
            loadDir(state, b, "", expectedGen = gen)
        }.onFailure {
            if (state.loadGen != gen) return
            state.error = it.message ?: "connect failed"
            state.loading = false
        }
    }

    LaunchedEffect(leftId) { initPane(leftState, leftId) }
    LaunchedEffect(rightId) { initPane(rightState, rightId) }

    // Auto-bind or auto-reconnect right pane when a room peer comes online
    val roomSig = dropState.roomPeers.joinToString("|") { "${it.id}:${if (it.fsCap) 1 else 0}:${if (it.p2p) 1 else 0}" }
    LaunchedEffect(roomSig, dropState.wsConnected) {
        if (!dropState.wsConnected || dropState.roomPeers.isEmpty()) return@LaunchedEffect
        val cur = endpoints.firstOrNull { it.id == rightId }
        if (cur == null || (!cur.online && rightState.bridge == null) || (rightState.error != null && cur.roomPeer?.fsCap == true)) {
            val target = (if (cur?.roomPeer?.fsCap == true) cur else null)
                ?: endpoints.firstOrNull { it.id != LOCAL_ID && it.id != leftId && it.roomPeer?.fsCap == true }
                ?: endpoints.firstOrNull { it.id != LOCAL_ID && it.id != leftId && it.online }
            if (target != null) {
                if (target.id == rightId) initPane(rightState, target.id, reconnect = true)
                else rightId = target.id
            }
        }
    }

    // ── Transfer Queue Engine ──
    val tasks = remember { mutableStateListOf<DualTransferTask>() }
    val pausedFlags = remember { ConcurrentHashMap<String, AtomicBoolean>() }
    val cancelFlags = remember { ConcurrentHashMap<String, AtomicBoolean>() }
    val workerRunning = remember { AtomicBoolean(false) }

    fun updateTask(id: String, transform: (DualTransferTask) -> DualTransferTask) {
        val idx = tasks.indexOfFirst { it.id == id }
        if (idx >= 0) tasks[idx] = transform(tasks[idx])
    }

    fun pumpQueue() {
        if (!workerRunning.compareAndSet(false, true)) return
        scope.launch {
            val touched = mutableSetOf<Int>()
            try {
                while (true) {
                    val next = tasks.firstOrNull { it.status == QueueStatus.QUEUED } ?: break
                    val pFlag = pausedFlags.getOrPut(next.id) { AtomicBoolean(false) }
                    val cFlag = cancelFlags.getOrPut(next.id) { AtomicBoolean(false) }
                    if (cFlag.get()) {
                        updateTask(next.id) { it.copy(status = QueueStatus.CANCELLED) }
                        continue
                    }
                    if (pFlag.get()) {
                        updateTask(next.id) { it.copy(status = QueueStatus.PAUSED) }
                        continue
                    }
                    updateTask(next.id) { it.copy(status = QueueStatus.RUNNING, error = null) }
                    touched.add(next.targetSide)
                    runCatching {
                        val src = ensureBridge(next.srcId)
                        val dst = ensureBridge(next.dstId)
                        if (next.isDir) {
                            val mk = dst.call(JSONObject().put("op", "mkdir").put("path", next.dstPath))
                            if (mk.optString("kind") == "err") error(mk.optString("message"))
                            val ls = src.call(JSONObject().put("op", "list").put("path", next.srcPath))
                            if (ls.optString("kind") == "err") error(ls.optString("message"))
                            val arr = ls.optJSONArray("entries") ?: JSONArray()
                            val kids = ArrayList<DualTransferTask>(arr.length())
                            for (i in 0 until arr.length()) {
                                val o = arr.getJSONObject(i)
                                val nm = o.optString("name")
                                kids.add(
                                    DualTransferTask(
                                        name = nm,
                                        isDir = o.optBoolean("isDir"),
                                        srcId = next.srcId,
                                        srcLabel = next.srcLabel,
                                        srcPath = o.optString("path"),
                                        srcSep = next.srcSep,
                                        dstId = next.dstId,
                                        dstLabel = next.dstLabel,
                                        dstPath = joinPath(next.dstPath, nm, next.dstSep),
                                        dstSep = next.dstSep,
                                        totalBytes = o.optLong("size", 0L),
                                        targetSide = next.targetSide,
                                    ),
                                )
                            }
                            updateTask(next.id) { it.copy(status = QueueStatus.DONE) }
                            tasks.addAll(kids)
                        } else {
                            var off = next.offset
                            var total = next.totalBytes
                            var stopped = false
                            while (true) {
                                if (cFlag.get()) {
                                    runCatching { dst.call(JSONObject().put("op", "delete").put("path", next.dstPath)) }
                                    updateTask(next.id) { it.copy(status = QueueStatus.CANCELLED, offset = off) }
                                    stopped = true
                                    break
                                }
                                if (pFlag.get()) {
                                    updateTask(next.id) { it.copy(status = QueueStatus.PAUSED, offset = off) }
                                    stopped = true
                                    break
                                }
                                val chunkLen = minOf(src.chunkSize, dst.chunkSize)
                                val rd = src.call(
                                    JSONObject()
                                        .put("op", "read")
                                        .put("path", next.srcPath)
                                        .put("offset", off)
                                        .put("len", chunkLen),
                                )
                                if (rd.optString("kind") == "err") error(rd.optString("message"))
                                total = rd.optLong("total", total)
                                val b64 = rd.optString("data", "")
                                val rawLen = if (b64.isNotEmpty()) Base64.decode(b64, Base64.DEFAULT).size else 0
                                if (rawLen == 0 && off == 0L) {
                                    val w = dst.call(
                                        JSONObject().put("op", "write").put("path", next.dstPath).put("offset", 0L).put("data", "").put("truncate", true),
                                    )
                                    if (w.optString("kind") == "err") error(w.optString("message"))
                                    break
                                }
                                if (rawLen > 0) {
                                    val w = dst.call(
                                        JSONObject().put("op", "write").put("path", next.dstPath).put("offset", off).put("data", b64).put("truncate", off == 0L),
                                    )
                                    if (w.optString("kind") == "err") error(w.optString("message"))
                                    off += rawLen
                                    updateTask(next.id) { it.copy(totalBytes = total, transferredBytes = off, offset = off) }
                                }
                                if (rd.optBoolean("eof") || rawLen == 0) break
                            }
                            if (!stopped) {
                                updateTask(next.id) { it.copy(status = QueueStatus.DONE, totalBytes = total, transferredBytes = off, offset = off) }
                                val isOut = next.srcId == LOCAL_ID
                                val savedPath = if (isOut) next.srcPath else next.dstPath
                                val savedUri = if (savedPath.startsWith("/")) Uri.fromFile(File(savedPath)).toString() else null
                                val mime = ClipFiles.inferMimeType(next.name)
                                TransferHistory.record(
                                    kind = if (ClipFiles.isImageFilename(next.name)) TransferHistory.Kind.IMAGE else TransferHistory.Kind.FILE,
                                    outgoing = isOut,
                                    title = next.name,
                                    preview = TransferHistory.formatSize(total),
                                    source = TransferHistory.Source.REMOTE,
                                    savedUri = savedUri,
                                    mimeType = mime,
                                    sizeBytes = total,
                                    srcPath = next.srcPath,
                                    dstPath = next.dstPath,
                                    peerName = if (isOut) next.dstLabel else next.srcLabel,
                                )
                            }
                        }
                    }.onFailure { err ->
                        updateTask(next.id) { it.copy(status = QueueStatus.FAILED, error = err.message ?: "error") }
                    }
                }
                if (0 in touched && leftState.bridge != null && leftState.cwd.isNotBlank()) {
                    loadDir(leftState, leftState.bridge!!, leftState.cwd)
                }
                if (1 in touched && rightState.bridge != null && rightState.cwd.isNotBlank()) {
                    loadDir(rightState, rightState.bridge!!, rightState.cwd)
                }
            } finally {
                workerRunning.set(false)
            }
        }
    }

    var previewTuple by remember { mutableStateOf<Triple<Int, FsBridge, AndroidPreviewState>?>(null) }

    suspend fun readBridgeBytes(
        bridge: FsBridge,
        entry: RemoteFsEntry,
        maxBytes: Long?,
        onProgress: (Long, Long) -> Unit,
    ): Triple<ByteArray, Long, Boolean> = withContext(Dispatchers.IO) {
        if (bridge.id == LOCAL_ID && entry.path.startsWith("/")) {
            val file = File(entry.path)
            if (file.isFile) {
                val total = file.length()
                val limit = maxBytes ?: total
                val toRead = minOf(total, limit).toInt()
                val buf = ByteArray(toRead)
                RandomAccessFile(file, "r").use { raf ->
                    var read = 0
                    while (read < toRead) {
                        val n = raf.read(buf, read, toRead - read)
                        if (n <= 0) break
                        read += n
                    }
                    val actual = if (read == toRead) buf else buf.copyOf(read)
                    onProgress(actual.size.toLong(), total)
                    return@withContext Triple(actual, total, actual.size.toLong() < total)
                }
            }
        }
        val bos = ByteArrayOutputStream()
        var off = 0L
        var total = entry.size
        var truncated = false
        while (true) {
            val want = if (maxBytes != null) minOf(bridge.chunkSize.toLong(), maxBytes - off).toInt() else bridge.chunkSize
            if (want <= 0) {
                truncated = off < total
                break
            }
            val rd = bridge.call(
                JSONObject().put("op", "read").put("path", entry.path).put("offset", off).put("len", want),
            )
            if (rd.optString("kind") == "err") error(rd.optString("message", "read error"))
            total = rd.optLong("total", total)
            val b64 = rd.optString("data", "")
            val chunk = if (b64.isNotEmpty()) Base64.decode(b64, Base64.DEFAULT) else ByteArray(0)
            if (chunk.isNotEmpty()) {
                bos.write(chunk)
                off += chunk.size
            }
            onProgress(off, total)
            if (rd.optBoolean("eof") || chunk.isEmpty()) break
            if (maxBytes != null && off >= maxBytes) {
                truncated = off < total
                break
            }
        }
        Triple(bos.toByteArray(), total, truncated)
    }

    fun downloadBridgeEntry(bridge: FsBridge, entry: RemoteFsEntry, openAfter: Boolean) {
        scope.launch {
            runCatching {
                if (bridge.id == LOCAL_ID && entry.path.startsWith("/")) {
                    val uri = Uri.fromFile(File(entry.path)).toString()
                    if (openAfter && !ClipFiles.openUri(ctx, uri)) {
                        Toast.makeText(ctx, R.string.transfer_cannot_open, Toast.LENGTH_SHORT).show()
                    }
                    return@launch
                }
                Toast.makeText(ctx, entry.name, Toast.LENGTH_SHORT).show()
                val (bytes, _, _) = readBridgeBytes(bridge, entry, maxBytes = null) { _, _ -> }
                val uri = withContext(Dispatchers.IO) {
                    ClipFiles.saveStreamToDownloads(ctx, emptyList(), entry.name) { it.write(bytes) }
                } ?: error("save failed")
                Toast.makeText(ctx, ctx.getString(R.string.explorer_downloaded, entry.name), Toast.LENGTH_SHORT).show()
                if (openAfter && !ClipFiles.openUri(ctx, uri.toString())) {
                    Toast.makeText(ctx, R.string.transfer_cannot_open, Toast.LENGTH_SHORT).show()
                }
            }.onFailure {
                Toast.makeText(ctx, it.message ?: "download failed", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun openBridgePreview(side: Int, bridge: FsBridge, entry: RemoteFsEntry) {
        val kind = previewKindFor(entry.name)
        if (kind == null || kind == AndroidPreviewKind.MEDIA) {
            downloadBridgeEntry(bridge, entry, openAfter = true)
            return
        }
        val limit = if (kind == AndroidPreviewKind.TEXT) PREVIEW_TEXT_LIMIT else PREVIEW_MEDIA_LIMIT
        if (kind != AndroidPreviewKind.TEXT && entry.size > limit) {
            previewTuple = Triple(side, bridge, AndroidPreviewState.Error(entry, ctx.getString(R.string.explorer_preview_too_large, fmtSize(limit))))
            return
        }
        previewTuple = Triple(side, bridge, AndroidPreviewState.Loading(entry, "0%"))
        scope.launch {
            runCatching {
                val (bytes, _, truncated) = readBridgeBytes(bridge, entry, maxBytes = limit) { done, total ->
                    val pct = if (total > 0) ((done * 100L) / total).toInt().coerceIn(0, 100) else 100
                    scope.launch(Dispatchers.Main) {
                        val cur = previewTuple
                        if (cur != null && cur.third is AndroidPreviewState.Loading) {
                            previewTuple = Triple(side, bridge, AndroidPreviewState.Loading(entry, "$pct%"))
                        }
                    }
                }
                val doc: AndroidPreviewState = when (kind) {
                    AndroidPreviewKind.TEXT -> AndroidPreviewState.TextDoc(entry, String(bytes, Charsets.UTF_8), truncated)
                    AndroidPreviewKind.IMAGE -> {
                        val bmp = withContext(Dispatchers.Default) {
                            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                        } ?: error("decode image failed")
                        AndroidPreviewState.ImageDoc(entry, bmp)
                    }
                    AndroidPreviewKind.PDF -> {
                        val pages = withContext(Dispatchers.IO) {
                            val tmp = File(ctx.cacheDir, "airhand_dp_preview_${System.currentTimeMillis()}.pdf")
                            try {
                                tmp.writeBytes(bytes)
                                val pfd = ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY)
                                pfd.use { fd ->
                                    PdfRenderer(fd).use { renderer ->
                                        val count = minOf(renderer.pageCount, 20)
                                        (0 until count).map { idx ->
                                            renderer.openPage(idx).use { page ->
                                                val scale = (1080f / page.width.coerceAtLeast(1)).coerceIn(1f, 2f)
                                                val w = (page.width * scale).toInt().coerceAtLeast(1)
                                                val hPx = (page.height * scale).toInt().coerceAtLeast(1)
                                                val bmp = Bitmap.createBitmap(w, hPx, Bitmap.Config.ARGB_8888)
                                                bmp.eraseColor(AndroidColor.WHITE)
                                                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                                                bmp
                                            }
                                        }
                                    }
                                }
                            } finally {
                                tmp.delete()
                            }
                        }
                        AndroidPreviewState.PdfDoc(entry, pages)
                    }
                    AndroidPreviewKind.MEDIA -> error("unreachable")
                }
                previewTuple = Triple(side, bridge, doc)
            }.onFailure {
                previewTuple = Triple(side, bridge, AndroidPreviewState.Error(entry, it.message ?: "preview failed"))
            }
        }
    }

    fun resolveDestDir(dst: PaneState): String {
        if (dst.cwd.isNotBlank()) return dst.cwd
        val preferred = listOf("downloads", "desktop", "documents", "home", "storage")
        for (kind in preferred) {
            val hit = dst.roots.firstOrNull { it.kind.equals(kind, ignoreCase = true) && it.path.isNotBlank() }?.path
            if (hit != null) return hit
        }
        return dst.roots.firstOrNull { it.path.isNotBlank() }?.path.orEmpty()
    }

    fun enqueueSingle(fromSide: Int, entry: RemoteFsEntry) {
        val src = if (fromSide == 0) leftState else rightState
        val dst = if (fromSide == 0) rightState else leftState
        val dstSide = if (fromSide == 0) 1 else 0
        val srcBridge = src.bridge ?: return
        val dstBridge = dst.bridge ?: return
        val destDir = resolveDestDir(dst)
        if (destDir.isBlank()) {
            Toast.makeText(ctx, R.string.dp_need_dest_path, Toast.LENGTH_SHORT).show()
            return
        }
        tasks.add(
            0,
            DualTransferTask(
                name = entry.name,
                isDir = entry.isDir,
                srcId = srcBridge.id,
                srcLabel = srcBridge.label,
                srcPath = entry.path,
                srcSep = srcBridge.sep,
                dstId = dstBridge.id,
                dstLabel = dstBridge.label,
                dstPath = joinPath(destDir, entry.name, dstBridge.sep),
                dstSep = dstBridge.sep,
                totalBytes = entry.size,
                targetSide = dstSide,
            ),
        )
        pumpQueue()
    }

    fun enqueueFrom(fromSide: Int) {
        val src = if (fromSide == 0) leftState else rightState
        val dst = if (fromSide == 0) rightState else leftState
        val dstSide = if (fromSide == 0) 1 else 0
        val srcBridge = src.bridge ?: return
        val dstBridge = dst.bridge ?: return
        val destDir = resolveDestDir(dst)
        if (destDir.isBlank()) {
            Toast.makeText(ctx, R.string.dp_need_dest_path, Toast.LENGTH_SHORT).show()
            return
        }
        val chosen = src.selected.values.toList()
        if (chosen.isEmpty()) return
        val added = chosen.map { e ->
            DualTransferTask(
                name = e.name,
                isDir = e.isDir,
                srcId = srcBridge.id,
                srcLabel = srcBridge.label,
                srcPath = e.path,
                srcSep = srcBridge.sep,
                dstId = dstBridge.id,
                dstLabel = dstBridge.label,
                dstPath = joinPath(destDir, e.name, dstBridge.sep),
                dstSep = dstBridge.sep,
                totalBytes = e.size,
                targetSide = dstSide,
            )
        }
        tasks.addAll(0, added)
        src.selected.clear()
        pumpQueue()
    }

    val needsAllFilesPerm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !Environment.isExternalStorageManager()
    val pendingClipOffers = remember(history) {
        history.filter { !it.outgoing && it.offerKey != null && ClipFiles.hasOffer(it.offerKey) }
    }

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // Compact Room Quick-Transfer Bar (no control code required!)
        val roomReady = dropState.connected
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surfaceContainer,
            border = cardBorder(alpha = 0.44f),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(if (roomReady) Brand.good else MaterialTheme.colorScheme.outline),
                    )
                    Text(
                        stringResource(R.string.dp_quick_title),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    dropState.peerName?.let { pName ->
                        Surface(
                            shape = CircleShape,
                            color = Brand.good.copy(alpha = 0.14f),
                        ) {
                            Text(
                                pName,
                                style = MaterialTheme.typography.labelSmall,
                                color = Brand.good,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            )
                        }
                    }
                    Spacer(Modifier.weight(1f))
                }
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        onClick = onQuickSendFiles,
                        enabled = roomReady,
                        shape = CircleShape,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.weight(1f).height(34.dp),
                    ) {
                        Icon(Icons.Outlined.UploadFile, null, Modifier.size(15.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(stringResource(R.string.dp_quick_send_file), style = MaterialTheme.typography.labelSmall, maxLines = 1)
                    }
                    FilledTonalButton(
                        onClick = onQuickSendImages,
                        enabled = roomReady,
                        shape = CircleShape,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.weight(1f).height(34.dp),
                    ) {
                        Icon(Icons.Outlined.Image, null, Modifier.size(15.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(stringResource(R.string.dp_quick_send_image), style = MaterialTheme.typography.labelSmall, maxLines = 1)
                    }
                    OutlinedButton(
                        onClick = onQuickSendClipboard,
                        enabled = roomReady,
                        shape = CircleShape,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.weight(1f).height(34.dp),
                    ) {
                        Icon(Icons.Outlined.ContentPaste, null, Modifier.size(15.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(stringResource(R.string.dp_quick_send_clip), style = MaterialTheme.typography.labelSmall, maxLines = 1)
                    }
                }
            }
        }

        // Android 11+ All Files Access banner
        if (needsAllFilesPerm) {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.7f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Outlined.Storage, null, Modifier.size(18.dp))
                    Text(
                        stringResource(R.string.dp_all_files_banner),
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.weight(1f),
                    )
                    FilledTonalButton(
                        onClick = {
                            val intent = runCatching {
                                Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${ctx.packageName}"))
                            }.getOrElse {
                                Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                            }
                            runCatching { ctx.startActivity(intent) }
                        },
                        shape = CircleShape,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    ) {
                        Text(stringResource(R.string.dp_grant_access), style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }

        if (isWide) {
            // Tablet / Landscape: True Side-by-Side Dual Panes with Swap button
            Row(
                Modifier.fillMaxWidth().height(paneHeight),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FilePaneCard(
                    side = 0,
                    endpoints = endpoints,
                    selectedId = leftId,
                    onSelectId = { leftId = it },
                    state = leftState,
                    onNavigate = { p ->
                        val b = leftState.bridge ?: return@FilePaneCard
                        if (p != leftState.cwd && leftState.backStack.lastOrNull() != leftState.cwd) {
                            leftState.backStack.add(leftState.cwd)
                            if (leftState.backStack.size > 25) leftState.backStack.removeAt(0)
                        }
                        scope.launch { loadDir(leftState, b, p) }
                    },
                    onBack = {
                        val b = leftState.bridge ?: return@FilePaneCard
                        if (leftState.backStack.isNotEmpty()) {
                            val prev = leftState.backStack.removeAt(leftState.backStack.lastIndex)
                            scope.launch { loadDir(leftState, b, prev) }
                        }
                    },
                    onRefresh = {
                        scope.launch {
                            val b = leftState.bridge
                            if (b != null) loadDir(leftState, b, leftState.cwd)
                            else initPane(leftState, leftId, reconnect = true)
                        }
                    },
                    onPreview = { e -> leftState.bridge?.let { b -> openBridgePreview(0, b, e) } },
                    onSendOne = { e -> enqueueSingle(0, e) },
                    onSendSelected = { enqueueFrom(0) },
                    canSend = leftState.bridge != null && rightState.bridge != null && resolveDestDir(rightState).isNotBlank(),
                    modifier = Modifier.weight(1f).height(paneHeight),
                )
                IconButton(
                    onClick = {
                        val tmp = leftId
                        leftId = rightId
                        rightId = tmp
                    },
                    modifier = Modifier.size(30.dp),
                ) {
                    Icon(Icons.Outlined.SwapHoriz, stringResource(R.string.dp_swap_panes), Modifier.size(18.dp))
                }
                FilePaneCard(
                    side = 1,
                    endpoints = endpoints,
                    selectedId = rightId,
                    onSelectId = { rightId = it },
                    state = rightState,
                    onNavigate = { p ->
                        val b = rightState.bridge ?: return@FilePaneCard
                        if (p != rightState.cwd && rightState.backStack.lastOrNull() != rightState.cwd) {
                            rightState.backStack.add(rightState.cwd)
                            if (rightState.backStack.size > 25) rightState.backStack.removeAt(0)
                        }
                        scope.launch { loadDir(rightState, b, p) }
                    },
                    onBack = {
                        val b = rightState.bridge ?: return@FilePaneCard
                        if (rightState.backStack.isNotEmpty()) {
                            val prev = rightState.backStack.removeAt(rightState.backStack.lastIndex)
                            scope.launch { loadDir(rightState, b, prev) }
                        }
                    },
                    onRefresh = {
                        scope.launch {
                            val b = rightState.bridge
                            if (b != null) loadDir(rightState, b, rightState.cwd)
                            else initPane(rightState, rightId, reconnect = true)
                        }
                    },
                    onPreview = { e -> rightState.bridge?.let { b -> openBridgePreview(1, b, e) } },
                    onSendOne = { e -> enqueueSingle(1, e) },
                    onSendSelected = { enqueueFrom(1) },
                    canSend = leftState.bridge != null && rightState.bridge != null && resolveDestDir(leftState).isNotBlank(),
                    modifier = Modifier.weight(1f).height(paneHeight),
                )
            }
        } else {
            // Phone Portrait: 2-segment toggle between Left and Right pane
            val leftLabel = endpoints.firstOrNull { it.id == leftId }?.label ?: stringResource(R.string.dp_local_storage)
            val rightLabel = endpoints.firstOrNull { it.id == rightId }?.label ?: stringResource(R.string.dp_select_device)
            YunshuSegmentedBar(
                items = listOf(YunshuSegment(leftLabel), YunshuSegment(rightLabel)),
                selectedIndex = activeMobileSide,
                onSelect = { activeMobileSide = it },
                showIcons = false,
                height = 36.dp,
            )
            if (activeMobileSide == 0) {
                FilePaneCard(
                    side = 0,
                    endpoints = endpoints,
                    selectedId = leftId,
                    onSelectId = { leftId = it },
                    state = leftState,
                    onNavigate = { p ->
                        val b = leftState.bridge ?: return@FilePaneCard
                        if (p != leftState.cwd && leftState.backStack.lastOrNull() != leftState.cwd) {
                            leftState.backStack.add(leftState.cwd)
                            if (leftState.backStack.size > 25) leftState.backStack.removeAt(0)
                        }
                        scope.launch { loadDir(leftState, b, p) }
                    },
                    onBack = {
                        val b = leftState.bridge ?: return@FilePaneCard
                        if (leftState.backStack.isNotEmpty()) {
                            val prev = leftState.backStack.removeAt(leftState.backStack.lastIndex)
                            scope.launch { loadDir(leftState, b, prev) }
                        }
                    },
                    onRefresh = {
                        scope.launch {
                            val b = leftState.bridge
                            if (b != null) loadDir(leftState, b, leftState.cwd)
                            else initPane(leftState, leftId, reconnect = true)
                        }
                    },
                    onPreview = { e -> leftState.bridge?.let { b -> openBridgePreview(0, b, e) } },
                    onSendOne = { e -> enqueueSingle(0, e) },
                    onSendSelected = { enqueueFrom(0) },
                    canSend = leftState.bridge != null && rightState.bridge != null && resolveDestDir(rightState).isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(paneHeight),
                )
            } else {
                FilePaneCard(
                    side = 1,
                    endpoints = endpoints,
                    selectedId = rightId,
                    onSelectId = { rightId = it },
                    state = rightState,
                    onNavigate = { p ->
                        val b = rightState.bridge ?: return@FilePaneCard
                        if (p != rightState.cwd && rightState.backStack.lastOrNull() != rightState.cwd) {
                            rightState.backStack.add(rightState.cwd)
                            if (rightState.backStack.size > 25) rightState.backStack.removeAt(0)
                        }
                        scope.launch { loadDir(rightState, b, p) }
                    },
                    onBack = {
                        val b = rightState.bridge ?: return@FilePaneCard
                        if (rightState.backStack.isNotEmpty()) {
                            val prev = rightState.backStack.removeAt(rightState.backStack.lastIndex)
                            scope.launch { loadDir(rightState, b, prev) }
                        }
                    },
                    onRefresh = {
                        scope.launch {
                            val b = rightState.bridge
                            if (b != null) loadDir(rightState, b, rightState.cwd)
                            else initPane(rightState, rightId, reconnect = true)
                        }
                    },
                    onPreview = { e -> rightState.bridge?.let { b -> openBridgePreview(1, b, e) } },
                    onSendOne = { e -> enqueueSingle(1, e) },
                    onSendSelected = { enqueueFrom(1) },
                    canSend = leftState.bridge != null && rightState.bridge != null && resolveDestDir(leftState).isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(paneHeight),
                )
            }
        }

        // Bottom Unified Transfer List (Inline Accept/Decline — ZERO popup dialogs!)
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surfaceContainer,
            border = cardBorder(alpha = 0.44f),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.fillMaxWidth()) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        stringResource(R.string.dp_queue_title),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        stringResource(R.string.drop_auto_accept_short),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    YunshuSwitch(
                        checked = settings.dropAutoAccept,
                        onCheckedChange = { v -> app.updateSettings { it.copy(dropAutoAccept = v) } },
                    )
                }
                // Bulk actions bar
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 8.dp)
                        .padding(bottom = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    TextButton(
                        onClick = {
                            tasks.forEach { tk ->
                                if (tk.status == QueueStatus.QUEUED || tk.status == QueueStatus.RUNNING) {
                                    pausedFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(true)
                                    updateTask(tk.id) { it.copy(status = QueueStatus.PAUSED) }
                                }
                            }
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Icon(Icons.Outlined.Pause, null, Modifier.size(14.dp))
                        Spacer(Modifier.width(3.dp))
                        Text(stringResource(R.string.dp_pause_all), style = MaterialTheme.typography.labelSmall)
                    }
                    TextButton(
                        onClick = {
                            var any = false
                            tasks.forEachIndexed { idx, tk ->
                                if (tk.status == QueueStatus.PAUSED || tk.status == QueueStatus.FAILED) {
                                    pausedFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(false)
                                    cancelFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(false)
                                    tasks[idx] = tk.copy(status = QueueStatus.QUEUED)
                                    any = true
                                }
                            }
                            if (any) pumpQueue()
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Icon(Icons.Outlined.PlayArrow, null, Modifier.size(14.dp))
                        Spacer(Modifier.width(3.dp))
                        Text(stringResource(R.string.dp_resume_all), style = MaterialTheme.typography.labelSmall)
                    }
                    TextButton(
                        onClick = {
                            tasks.forEach { tk ->
                                if (tk.status == QueueStatus.QUEUED || tk.status == QueueStatus.RUNNING || tk.status == QueueStatus.PAUSED) {
                                    cancelFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(true)
                                    updateTask(tk.id) { it.copy(status = QueueStatus.CANCELLED) }
                                }
                            }
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Icon(Icons.Outlined.Close, null, Modifier.size(14.dp))
                        Spacer(Modifier.width(3.dp))
                        Text(stringResource(R.string.dp_cancel_all), style = MaterialTheme.typography.labelSmall)
                    }
                    Spacer(Modifier.weight(1f))
                    TextButton(
                        onClick = {
                            tasks.removeAll { it.status == QueueStatus.DONE || it.status == QueueStatus.CANCELLED || it.status == QueueStatus.FAILED }
                            TransferHistory.clear()
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Icon(Icons.Outlined.DeleteOutline, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.error)
                        Spacer(Modifier.width(3.dp))
                        Text(stringResource(R.string.dp_clear_done), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
                    }
                }

                HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

                val hasRows = dropState.offers.isNotEmpty() || pendingClipOffers.isNotEmpty() ||
                    dropState.activeTransfers.isNotEmpty() || tasks.isNotEmpty() || history.isNotEmpty()

                if (!hasRows) {
                    Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(
                            stringResource(R.string.dp_empty_queue),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                } else {
                    Column(Modifier.fillMaxWidth()) {
                        // 1. Inline ScanDrop Incoming Offers (NO AlertDialog popup!)
                        dropState.offers.forEach { offer ->
                            InlineOfferRow(
                                title = offer.name,
                                sizeText = TransferHistory.formatSize(offer.size),
                                subtitle = dropState.peers[offer.sender] ?: stringResource(R.string.dp_st_pending),
                                onAccept = { app.scandrop.decideDownload(offer, true) },
                                onDecline = { app.scandrop.decideDownload(offer, false) },
                            )
                            HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                        }

                        // 2. Inline Remote ClipFiles Pending Offers
                        pendingClipOffers.forEach { rec ->
                            val key = rec.offerKey!!
                            InlineOfferRow(
                                title = rec.title,
                                sizeText = TransferHistory.formatSize(rec.sizeBytes),
                                subtitle = stringResource(R.string.dp_st_pending),
                                onAccept = { ClipFiles.save(ctx, key, rec.id, openAfter = false) },
                                onDecline = { ClipFiles.declineOffer(key, rec.id) },
                            )
                            HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                        }

                        // 3. Active ScanDrop Transfers
                        dropState.activeTransfers.forEach { tr ->
                            val pct = if (tr.size > 0L) (tr.transferred.toFloat() / tr.size.toFloat()).coerceIn(0f, 1f) else 0f
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(tr.name, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    LinearProgressIndicator(progress = { pct }, modifier = Modifier.fillMaxWidth().height(4.dp))
                                }
                                Text("${(pct * 100).toInt()}%", style = MaterialTheme.typography.labelSmall)
                            }
                            HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                        }

                        // 4. Dual-Pane Queue Tasks
                        tasks.forEach { tk ->
                            val pct = when {
                                tk.status == QueueStatus.DONE -> 1f
                                tk.totalBytes > 0L -> (tk.transferredBytes.toFloat() / tk.totalBytes.toFloat()).coerceIn(0f, 1f)
                                else -> 0f
                            }
                            val (tkIcon, tkTint) = fileEntryVisual(tk.name, tk.isDir)
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(tkIcon, null, tint = tkTint, modifier = Modifier.size(18.dp))
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(tk.name, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(
                                        "${tk.srcLabel} → ${tk.dstLabel} · ${fmtSize(tk.totalBytes)}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (tk.status == QueueStatus.RUNNING || tk.status == QueueStatus.PAUSED) {
                                        LinearProgressIndicator(progress = { pct }, modifier = Modifier.fillMaxWidth().height(4.dp))
                                    }
                                }
                                when (tk.status) {
                                    QueueStatus.RUNNING, QueueStatus.QUEUED -> {
                                        IconButton(
                                            onClick = {
                                                pausedFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(true)
                                                updateTask(tk.id) { it.copy(status = QueueStatus.PAUSED) }
                                            },
                                            modifier = Modifier.size(30.dp),
                                        ) { Icon(Icons.Outlined.Pause, stringResource(R.string.dp_pause), Modifier.size(16.dp)) }
                                        IconButton(
                                            onClick = {
                                                cancelFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(true)
                                                updateTask(tk.id) { it.copy(status = QueueStatus.CANCELLED) }
                                            },
                                            modifier = Modifier.size(30.dp),
                                        ) { Icon(Icons.Outlined.Close, stringResource(R.string.cancel), Modifier.size(16.dp)) }
                                    }
                                    QueueStatus.PAUSED, QueueStatus.FAILED -> {
                                        IconButton(
                                            onClick = {
                                                pausedFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(false)
                                                cancelFlags.getOrPut(tk.id) { AtomicBoolean(false) }.set(false)
                                                updateTask(tk.id) { it.copy(status = QueueStatus.QUEUED) }
                                                pumpQueue()
                                            },
                                            modifier = Modifier.size(30.dp),
                                        ) { Icon(Icons.Outlined.PlayArrow, stringResource(R.string.dp_resume), Modifier.size(16.dp)) }
                                    }
                                    QueueStatus.DONE -> Text(stringResource(R.string.dp_st_done), style = MaterialTheme.typography.labelSmall, color = Brand.good)
                                    QueueStatus.CANCELLED -> Text(stringResource(R.string.dp_st_cancelled), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                            HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                        }

                        // 5. Persisted Transfer History (excluding pending ClipFiles already shown inline above)
                        history.filterNot { !it.outgoing && it.offerKey != null && ClipFiles.hasOffer(it.offerKey) }
                            .take(40)
                            .forEachIndexed { idx, rec ->
                                if (idx > 0) {
                                    HorizontalDivider(
                                        Modifier.padding(start = 52.dp, end = 12.dp),
                                        thickness = 0.5.dp,
                                        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f),
                                    )
                                }
                                TransferRecordCard(rec, grouped = true)
                            }
                    }
                }
            }
        }
    }

    previewTuple?.let { (side, bridge, pState) ->
        val entry = when (pState) {
            is AndroidPreviewState.Loading -> pState.entry
            is AndroidPreviewState.TextDoc -> pState.entry
            is AndroidPreviewState.ImageDoc -> pState.entry
            is AndroidPreviewState.PdfDoc -> pState.entry
            is AndroidPreviewState.Error -> pState.entry
        }
        val other = if (side == 0) rightState else leftState
        val canSendOther = other.bridge != null && other.cwd.isNotBlank() && !entry.isDir
        FilePreviewOverlay(
            state = pState,
            onCopyText = { text ->
                app.clipboard.write(text)
                Toast.makeText(ctx, R.string.copied, Toast.LENGTH_SHORT).show()
            },
            onSendToOther = if (canSendOther) ({
                enqueueSingle(side, entry)
                previewTuple = null
            }) else null,
            onDownloadOpen = { downloadBridgeEntry(bridge, entry, openAfter = true) },
            onDismiss = { previewTuple = null },
        )
    }
}

@Composable
private fun InlineOfferRow(
    title: String,
    sizeText: String,
    subtitle: String,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(Color(0xFFF59E0B).copy(alpha = 0.10f))
            .padding(horizontal = 12.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                listOf(subtitle, sizeText).filter { it.isNotBlank() }.joinToString(" · "),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Button(
            onClick = onAccept,
            shape = CircleShape,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
            modifier = Modifier.height(30.dp),
        ) {
            Text(stringResource(R.string.dp_accept), style = MaterialTheme.typography.labelSmall)
        }
        OutlinedButton(
            onClick = onDecline,
            shape = CircleShape,
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            modifier = Modifier.height(30.dp),
        ) {
            Text(stringResource(R.string.dp_decline), style = MaterialTheme.typography.labelSmall)
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FilePaneCard(
    side: Int,
    endpoints: List<PaneEndpoint>,
    selectedId: String,
    onSelectId: (String) -> Unit,
    state: PaneState,
    onNavigate: (String) -> Unit,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onPreview: (RemoteFsEntry) -> Unit,
    onSendOne: (RemoteFsEntry) -> Unit,
    onSendSelected: () -> Unit,
    canSend: Boolean,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    var menuOpen by remember { mutableStateOf(false) }
    var sortMenuOpen by remember { mutableStateOf(false) }
    var mkdirOpen by remember { mutableStateOf(false) }
    var mkdirName by remember { mutableStateOf("") }
    var renaming by remember { mutableStateOf<RemoteFsEntry?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf<RemoteFsEntry?>(null) }
    var rowMenuPath by remember { mutableStateOf<String?>(null) }
    var inspecting by remember { mutableStateOf<Pair<RemoteFsEntry, Boolean>?>(null) }
    val currentEp = endpoints.firstOrNull { it.id == selectedId }
    val isRootView = state.cwd.isBlank()
    val rootEntries = if (isRootView && state.roots.isNotEmpty()) {
        val q = state.searchQuery.trim().lowercase()
        state.roots.map { r ->
            RemoteFsEntry(
                name = localizedFsRootLabel(r.kind, r.label),
                path = r.path,
                isDir = true,
                size = 0L,
                mtime = null,
                ctime = null,
            ) to (r.kind == "drive")
        }.filter { q.isEmpty() || it.first.name.lowercase().contains(q) }
    } else {
        null
    }
    val sortedEntries = remember(state.entries, state.sortMode, state.showHidden, state.searchQuery) {
        val q = state.searchQuery.trim().lowercase()
        val filtered = state.entries.filter { e ->
            (state.showHidden || !e.name.startsWith(".")) &&
                (q.isEmpty() || e.name.lowercase().contains(q))
        }
        sortFsEntries(filtered, state.sortMode)
    }
    val displayCount = rootEntries?.size ?: sortedEntries.size

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = cardBorder(alpha = 0.44f),
        modifier = modifier,
    ) {
        Column(Modifier.fillMaxSize()) {
            // Header: Device Dropdown + Toolbar
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.5f))
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(Modifier.weight(1f)) {
                    Surface(
                        onClick = { menuOpen = true },
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Box(
                                Modifier
                                    .size(22.dp)
                                    .clip(RoundedCornerShape(7.dp))
                                    .background(
                                        if (currentEp?.online == true) MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)
                                        else MaterialTheme.colorScheme.surfaceContainerHighest,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    osIcon(currentEp?.osKind ?: OsKind.UNKNOWN),
                                    null,
                                    tint = if (currentEp?.online == true) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(13.dp),
                                )
                            }
                            Text(
                                currentEp?.label ?: stringResource(R.string.dp_select_device),
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            currentEp?.let { ep ->
                                val badgeColor = when (ep.transport) {
                                    EndpointTransport.ROOM_P2P -> Color(0xFF0891B2)
                                    EndpointTransport.LIVE, EndpointTransport.ROOM_WS, EndpointTransport.HOST -> Brand.good
                                    EndpointTransport.LOCAL -> MaterialTheme.colorScheme.primary
                                    EndpointTransport.OFFLINE -> MaterialTheme.colorScheme.onSurfaceVariant
                                }
                                Surface(
                                    shape = CircleShape,
                                    color = badgeColor.copy(alpha = 0.14f),
                                ) {
                                    Text(
                                        stringResource(transportLabelRes(ep.transport)),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = badgeColor,
                                        maxLines = 1,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                    )
                                }
                            }
                            Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(15.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        val onlineEps = endpoints.filter { it.online }
                        val offlineEps = endpoints.filter { !it.online }
                        if (onlineEps.isNotEmpty()) {
                            Text(
                                stringResource(R.string.dp_group_online),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                            )
                            onlineEps.forEach { ep ->
                                val badgeColor = when (ep.transport) {
                                    EndpointTransport.ROOM_P2P -> Color(0xFF0891B2)
                                    EndpointTransport.LOCAL -> MaterialTheme.colorScheme.primary
                                    else -> Brand.good
                                }
                                DropdownMenuItem(
                                    leadingIcon = {
                                        Box(
                                            Modifier.size(26.dp).clip(RoundedCornerShape(8.dp))
                                                .background(badgeColor.copy(alpha = 0.13f)),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Icon(osIcon(ep.osKind), null, tint = badgeColor, modifier = Modifier.size(14.dp))
                                        }
                                    },
                                    text = {
                                        Column {
                                            Text(ep.label, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            Text(
                                                "${ep.sub} · ${stringResource(transportLabelRes(ep.transport))}",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = badgeColor,
                                                maxLines = 1,
                                            )
                                        }
                                    },
                                    trailingIcon = if (ep.id == selectedId) {
                                        { Icon(Icons.Outlined.Check, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp)) }
                                    } else null,
                                    onClick = {
                                        menuOpen = false
                                        onSelectId(ep.id)
                                    },
                                )
                            }
                        }
                        if (offlineEps.isNotEmpty()) {
                            HorizontalDivider(Modifier.padding(vertical = 4.dp))
                            Text(
                                stringResource(R.string.dp_group_offline),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                            )
                            offlineEps.forEach { ep ->
                                DropdownMenuItem(
                                    leadingIcon = {
                                        Box(
                                            Modifier.size(26.dp).clip(RoundedCornerShape(8.dp))
                                                .background(MaterialTheme.colorScheme.surfaceContainerHighest),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Icon(osIcon(ep.osKind), null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(14.dp))
                                        }
                                    },
                                    text = {
                                        Column {
                                            Text(ep.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            Text(ep.sub, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                    },
                                    trailingIcon = if (ep.id == selectedId) {
                                        { Icon(Icons.Outlined.Check, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp)) }
                                    } else null,
                                    onClick = {
                                        menuOpen = false
                                        onSelectId(ep.id)
                                    },
                                )
                            }
                        }
                    }
                }
                IconButton(
                    onClick = onBack,
                    enabled = state.bridge != null && state.backStack.isNotEmpty(),
                    modifier = Modifier.size(28.dp),
                ) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.dp_back), Modifier.size(16.dp)) }
                IconButton(
                    onClick = {
                        val c = state.cwd
                        if (c.isNotBlank()) {
                            val sep = state.bridge?.sep ?: "/"
                            val clean = c.trimEnd('/', '\\')
                            val idx = maxOf(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
                            onNavigate(if (idx <= 0 || (sep == "\\" && idx <= 2 && clean.endsWith(":"))) "" else clean.substring(0, idx))
                        }
                    },
                    enabled = state.cwd.isNotBlank(),
                    modifier = Modifier.size(28.dp),
                ) { Icon(Icons.Outlined.ArrowUpward, null, Modifier.size(16.dp)) }
                IconButton(onClick = { onNavigate("") }, enabled = state.bridge != null, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.Outlined.Computer, stringResource(R.string.dp_root_dir), Modifier.size(16.dp))
                }
                IconButton(
                    onClick = { state.searchOpen = !state.searchOpen; if (!state.searchOpen) state.searchQuery = "" },
                    enabled = state.bridge != null,
                    modifier = Modifier.size(28.dp),
                ) {
                    Icon(
                        Icons.Outlined.Search,
                        stringResource(R.string.dp_search_placeholder),
                        tint = if (state.searchOpen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.size(16.dp),
                    )
                }
                IconButton(
                    onClick = {
                        state.batchMode = !state.batchMode
                        if (!state.batchMode) state.selected.clear()
                    },
                    enabled = state.bridge != null && !isRootView,
                    modifier = Modifier.size(28.dp),
                ) {
                    Icon(
                        Icons.Outlined.DoneAll,
                        stringResource(if (state.batchMode) R.string.dp_batch_done else R.string.dp_batch_select),
                        tint = if (state.batchMode) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.size(16.dp),
                    )
                }
                Box {
                    IconButton(
                        onClick = { sortMenuOpen = true },
                        enabled = state.bridge != null && !isRootView,
                        modifier = Modifier.size(28.dp),
                    ) {
                        Icon(Icons.Outlined.SwapVert, stringResource(R.string.fs_sort_title), Modifier.size(16.dp))
                    }
                    DropdownMenu(expanded = sortMenuOpen, onDismissRequest = { sortMenuOpen = false }) {
                        FileSortMode.entries.forEach { m ->
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        fsSortLabel(m),
                                        fontWeight = if (m == state.sortMode) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (m == state.sortMode) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                    )
                                },
                                onClick = {
                                    state.sortMode = m
                                    sortMenuOpen = false
                                },
                            )
                        }
                        HorizontalDivider(Modifier.padding(vertical = 4.dp))
                        DropdownMenuItem(
                            leadingIcon = {
                                Icon(
                                    if (state.showHidden) Icons.Outlined.Visibility else Icons.Outlined.VisibilityOff,
                                    null,
                                    Modifier.size(18.dp),
                                )
                            },
                            text = { Text(stringResource(R.string.dp_show_hidden)) },
                            trailingIcon = if (state.showHidden) {
                                { Icon(Icons.Outlined.Check, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp)) }
                            } else null,
                            onClick = {
                                state.showHidden = !state.showHidden
                                sortMenuOpen = false
                            },
                        )
                    }
                }
                IconButton(onClick = onRefresh, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.Outlined.Refresh, null, Modifier.size(16.dp))
                }
                IconButton(
                    onClick = { mkdirName = ""; mkdirOpen = true },
                    enabled = state.bridge != null && state.cwd.isNotBlank(),
                    modifier = Modifier.size(28.dp),
                ) { Icon(Icons.Outlined.CreateNewFolder, null, Modifier.size(16.dp)) }
            }

            if (state.searchOpen) {
                OutlinedTextField(
                    value = state.searchQuery,
                    onValueChange = { state.searchQuery = it },
                    placeholder = { Text(stringResource(R.string.dp_search_placeholder), style = MaterialTheme.typography.labelSmall) },
                    singleLine = true,
                    trailingIcon = if (state.searchQuery.isNotEmpty()) {
                        {
                            IconButton(onClick = { state.searchQuery = "" }, modifier = Modifier.size(24.dp)) {
                                Icon(Icons.Outlined.Close, null, Modifier.size(14.dp))
                            }
                        }
                    } else null,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }

            if (state.batchMode && !isRootView) {
                val allSelected = sortedEntries.isNotEmpty() && sortedEntries.all { state.selected.containsKey(it.path) }
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.35f))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        stringResource(R.string.dp_selected_count, state.selected.size),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(
                        onClick = {
                            if (allSelected) state.selected.clear()
                            else sortedEntries.forEach { state.selected[it.path] = it }
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                        modifier = Modifier.height(26.dp),
                    ) {
                        Text(stringResource(if (allSelected) R.string.dp_clear_selection else R.string.dp_select_all), style = MaterialTheme.typography.labelSmall)
                    }
                    TextButton(
                        onClick = {
                            state.batchMode = false
                            state.selected.clear()
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                        modifier = Modifier.height(26.dp),
                    ) {
                        Text(stringResource(R.string.dp_batch_done), style = MaterialTheme.typography.labelSmall)
                    }
                }
            }

            // Path bar
            Text(
                state.cwd.ifBlank { stringResource(R.string.dp_root_dir) },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceContainerHighest.copy(alpha = 0.4f))
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            )

            // Quick Drives & Folders Chip Bar (shows Windows C:\ D:\ E:\, macOS Volumes, Android storage!)
            if (state.roots.isNotEmpty()) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    state.roots.forEach { r ->
                        val isDrive = r.kind == "drive"
                        val active = state.cwd.isNotBlank() && state.cwd.equals(r.path, ignoreCase = true)
                        FilterChip(
                            selected = active,
                            onClick = { onNavigate(r.path) },
                            leadingIcon = {
                                Icon(
                                    if (isDrive) Icons.Outlined.Storage else Icons.Outlined.Folder,
                                    null,
                                    Modifier.size(13.dp),
                                )
                            },
                            label = {
                                Text(
                                    localizedFsRootLabel(r.kind, r.label),
                                    style = MaterialTheme.typography.labelSmall,
                                    maxLines = 1,
                                )
                            },
                            modifier = Modifier.height(28.dp),
                        )
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
            }

            // File list
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    currentEp?.roomPeer != null && !currentEp.browsable -> {
                        Box(Modifier.fillMaxSize().padding(18.dp), contentAlignment = Alignment.Center) {
                            Text(
                                stringResource(R.string.dp_room_quick_only),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    state.loading && displayCount == 0 -> {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                        }
                    }
                    state.error != null -> {
                        Column(
                            Modifier.fillMaxSize().padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Text(
                                if (state.error!!.contains("PERMISSION_REQUIRED")) stringResource(R.string.dp_all_files_banner) else state.error!!,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                            )
                            Spacer(Modifier.height(6.dp))
                            TextButton(onClick = onRefresh) { Text(stringResource(R.string.retry)) }
                        }
                    }
                    displayCount == 0 -> {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text(
                                stringResource(R.string.dp_empty_dir),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    rootEntries != null -> {
                        LazyColumn(Modifier.fillMaxSize()) {
                            items(rootEntries, key = { "${it.second}:${it.first.path}" }) { (entry, isDrive) ->
                                val (rIcon, rTint) = fileEntryVisual(entry.name, isDir = true, isDrive = isDrive)
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clickable { onNavigate(entry.path) }
                                        .padding(start = 10.dp, end = 4.dp, top = 7.dp, bottom = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(rIcon, null, tint = rTint, modifier = Modifier.size(19.dp))
                                    Spacer(Modifier.width(8.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            entry.name,
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            stringResource(if (isDrive) R.string.fs_type_drive else R.string.fs_type_folder),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 1,
                                        )
                                    }
                                    IconButton(
                                        onClick = { inspecting = entry to isDrive },
                                        modifier = Modifier.size(28.dp),
                                    ) {
                                        Icon(
                                            Icons.Outlined.Info,
                                            stringResource(R.string.fs_props_action),
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.size(15.dp),
                                        )
                                    }
                                }
                                HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
                            }
                        }
                    }
                    else -> {
                        LazyColumn(Modifier.fillMaxSize()) {
                            items(sortedEntries, key = { it.path }) { entry ->
                                val checked = state.selected.containsKey(entry.path)
                                val detailText = buildString {
                                    val dt = formatFileDateTime(entry.mtime)
                                    if (dt != "—") append(dt)
                                    val tail = if (entry.isDir) stringResource(R.string.fs_type_folder) else fmtSize(entry.size)
                                    if (isNotEmpty()) append(" · ")
                                    append(tail)
                                }
                                val (entryIcon, entryTint) = fileEntryVisual(entry.name, entry.isDir)
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .combinedClickable(
                                            onClick = {
                                                if (state.batchMode) {
                                                    if (checked) state.selected.remove(entry.path)
                                                    else state.selected[entry.path] = entry
                                                } else if (entry.isDir) {
                                                    onNavigate(entry.path)
                                                } else {
                                                    onPreview(entry)
                                                }
                                            },
                                            onLongClick = {
                                                state.batchMode = true
                                                state.selected[entry.path] = entry
                                            },
                                        )
                                        .padding(start = if (state.batchMode) 4.dp else 10.dp, end = 2.dp, top = 5.dp, bottom = 5.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    if (state.batchMode) {
                                        Checkbox(
                                            checked = checked,
                                            onCheckedChange = { on ->
                                                if (on) state.selected[entry.path] = entry
                                                else state.selected.remove(entry.path)
                                            },
                                            modifier = Modifier.size(32.dp),
                                        )
                                    }
                                    Icon(entryIcon, null, tint = entryTint, modifier = Modifier.size(19.dp))
                                    Spacer(Modifier.width(7.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            entry.name,
                                            style = MaterialTheme.typography.bodySmall,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            detailText,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    Box {
                                        IconButton(
                                            onClick = { rowMenuPath = entry.path },
                                            modifier = Modifier.size(28.dp),
                                        ) {
                                            Icon(
                                                Icons.Outlined.MoreVert,
                                                stringResource(R.string.more),
                                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                                modifier = Modifier.size(16.dp),
                                            )
                                        }
                                        DropdownMenu(
                                            expanded = rowMenuPath == entry.path,
                                            onDismissRequest = { rowMenuPath = null },
                                        ) {
                                            if (!entry.isDir) {
                                                DropdownMenuItem(
                                                    leadingIcon = { Icon(Icons.Outlined.Visibility, null, Modifier.size(18.dp)) },
                                                    text = { Text(stringResource(R.string.explorer_preview)) },
                                                    onClick = { rowMenuPath = null; onPreview(entry) },
                                                )
                                            }
                                            if (canSend) {
                                                DropdownMenuItem(
                                                    leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Send, null, Modifier.size(18.dp)) },
                                                    text = { Text(stringResource(R.string.dp_send_to_other)) },
                                                    onClick = { rowMenuPath = null; onSendOne(entry) },
                                                )
                                            }
                                            DropdownMenuItem(
                                                leadingIcon = { Icon(Icons.Outlined.Edit, null, Modifier.size(18.dp)) },
                                                text = { Text(stringResource(R.string.explorer_rename)) },
                                                onClick = {
                                                    rowMenuPath = null
                                                    renameDraft = entry.name
                                                    renaming = entry
                                                },
                                            )
                                            DropdownMenuItem(
                                                leadingIcon = { Icon(Icons.Outlined.DeleteOutline, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.error) },
                                                text = { Text(stringResource(R.string.explorer_delete), color = MaterialTheme.colorScheme.error) },
                                                onClick = { rowMenuPath = null; deleting = entry },
                                            )
                                            DropdownMenuItem(
                                                leadingIcon = { Icon(Icons.Outlined.Info, null, Modifier.size(18.dp)) },
                                                text = { Text(stringResource(R.string.fs_props_action)) },
                                                onClick = { rowMenuPath = null; inspecting = entry to false },
                                            )
                                        }
                                    }
                                }
                                HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
                            }
                        }
                    }
                }
            }

            // Footer send button
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.45f))
                    .padding(horizontal = 8.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    "$displayCount",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Button(
                    onClick = onSendSelected,
                    enabled = canSend && state.selected.isNotEmpty(),
                    shape = CircleShape,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 3.dp),
                    modifier = Modifier.height(28.dp),
                ) {
                    if (side == 1) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, null, Modifier.size(13.dp))
                        Spacer(Modifier.width(4.dp))
                    }
                    Text(
                        stringResource(
                            if (state.selected.isNotEmpty()) R.string.dp_send_selected
                            else if (side == 0) R.string.dp_send_to_right
                            else R.string.dp_send_to_left,
                            state.selected.size,
                        ),
                        style = MaterialTheme.typography.labelSmall,
                    )
                    if (side == 0) {
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.AutoMirrored.Outlined.ArrowForward, null, Modifier.size(13.dp))
                    }
                }
            }
        }
    }

    inspecting?.let { (entry, isDrive) ->
        FilePropertiesDialog(
            entry = entry,
            isDrive = isDrive,
            onCopyPath = {
                AirhandApp.instance.clipboard.write(entry.path)
                Toast.makeText(ctx, R.string.copied, Toast.LENGTH_SHORT).show()
            },
            onDismiss = { inspecting = null },
        )
    }

    if (mkdirOpen) {
        AlertDialog(
            onDismissRequest = { mkdirOpen = false },
            title = { Text(stringResource(R.string.explorer_mkdir)) },
            text = {
                OutlinedTextField(
                    value = mkdirName,
                    onValueChange = { mkdirName = it },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val nm = mkdirName.trim()
                    mkdirOpen = false
                    val b = state.bridge ?: return@TextButton
                    if (nm.isNotEmpty() && state.cwd.isNotBlank()) {
                        scope.launch {
                            b.call(JSONObject().put("op", "mkdir").put("path", joinPath(state.cwd, nm, b.sep)))
                            onRefresh()
                        }
                    }
                }) { Text(stringResource(R.string.save)) }
            },
            dismissButton = { TextButton(onClick = { mkdirOpen = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    renaming?.let { entry ->
        AlertDialog(
            onDismissRequest = { renaming = null },
            title = { Text(stringResource(R.string.explorer_rename)) },
            text = {
                OutlinedTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val next = renameDraft.trim()
                    renaming = null
                    val b = state.bridge ?: return@TextButton
                    if (next.isNotEmpty() && next != entry.name) {
                        scope.launch {
                            val base = state.cwd.ifBlank { entry.path.substringBeforeLast(b.sep, "") }
                            val r = b.call(
                                JSONObject().put("op", "rename").put("from", entry.path).put("to", joinPath(base, next, b.sep)),
                            )
                            if (r.optString("kind") == "err") {
                                Toast.makeText(ctx, r.optString("message"), Toast.LENGTH_SHORT).show()
                            } else {
                                onRefresh()
                            }
                        }
                    }
                }) { Text(stringResource(R.string.save)) }
            },
            dismissButton = { TextButton(onClick = { renaming = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    deleting?.let { entry ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(stringResource(R.string.explorer_delete)) },
            text = { Text(stringResource(R.string.explorer_delete_confirm, entry.name)) },
            confirmButton = {
                TextButton(onClick = {
                    deleting = null
                    val b = state.bridge ?: return@TextButton
                    scope.launch {
                        val r = b.call(JSONObject().put("op", "delete").put("path", entry.path))
                        if (r.optString("kind") == "err") {
                            Toast.makeText(ctx, r.optString("message"), Toast.LENGTH_SHORT).show()
                        } else {
                            state.selected.remove(entry.path)
                            onRefresh()
                        }
                    }
                }) { Text(stringResource(R.string.explorer_delete), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}
