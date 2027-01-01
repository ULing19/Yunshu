package app.airhand.android.ui.phone

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.util.Base64
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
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
import app.airhand.android.core.OsKind
import app.airhand.android.core.TransferHistory
import app.airhand.android.data.SavedDevice
import app.airhand.android.ui.FS_CHUNK
import app.airhand.android.ui.RemoteFsEntry
import app.airhand.android.ui.RemoteFsRoot
import app.airhand.android.ui.ToolLinkHandle
import app.airhand.android.ui.YunshuSegment
import app.airhand.android.ui.YunshuSegmentedBar
import app.airhand.android.ui.YunshuSwitch
import app.airhand.android.ui.acquireToolLink
import app.airhand.android.ui.cardBorder
import app.airhand.android.ui.fmtSize
import app.airhand.android.ui.joinPath
import app.airhand.android.ui.theme.Brand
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

private data class PaneEndpoint(
    val id: String,
    val label: String,
    val osTag: String,
    val online: Boolean,
    val device: SavedDevice? = null,
)

private interface FsBridge {
    val id: String
    val label: String
    val sep: String
    suspend fun call(req: JSONObject): JSONObject
    fun close()
}

private class LocalFsBridge(
    override val label: String,
) : FsBridge {
    override val id = LOCAL_ID
    override val sep = "/"

    override suspend fun call(req: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        when (req.optString("op")) {
            "roots" -> {
                val primary = Environment.getExternalStorageDirectory()
                val arr = JSONArray()
                arr.put(JSONObject().put("label", "内部存储").put("path", primary.absolutePath).put("kind", "drive"))
                listOf(
                    "Download" to "Download",
                    "DCIM" to "DCIM",
                    "Pictures" to "Pictures",
                    "Documents" to "Documents",
                    "Movies" to "Movies",
                    "Music" to "Music",
                ).forEach { (lbl, rel) ->
                    val dir = File(primary, rel)
                    if (dir.isDirectory) {
                        arr.put(JSONObject().put("label", lbl).put("path", dir.absolutePath).put("kind", "shortcut"))
                    }
                }
                JSONObject().put("kind", "roots").put("roots", arr).put("home", primary.absolutePath).put("sep", "/")
            }
            "list" -> {
                val raw = req.optString("path").trim()
                if (raw.isEmpty()) {
                    val roots = call(JSONObject().put("op", "roots")).optJSONArray("roots") ?: JSONArray()
                    val entries = JSONArray()
                    for (i in 0 until roots.length()) {
                        val r = roots.getJSONObject(i)
                        entries.put(
                            JSONObject()
                                .put("name", r.optString("label"))
                                .put("path", r.optString("path"))
                                .put("isDir", true)
                                .put("size", 0L)
                                .put("mtime", JSONObject.NULL),
                        )
                    }
                    JSONObject().put("kind", "listing").put("path", "").put("parent", JSONObject.NULL).put("entries", entries)
                } else {
                    val target = File(raw)
                    val children = target.listFiles()
                    if (children == null) {
                        JSONObject().put("kind", "err").put(
                            "message",
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !Environment.isExternalStorageManager()) {
                                "PERMISSION_REQUIRED"
                            } else {
                                "Cannot read $raw"
                            },
                        )
                    } else {
                        val sorted = children.sortedWith(compareByDescending<File> { it.isDirectory }.thenBy { it.name.lowercase() })
                        val arr = JSONArray()
                        for (f in sorted.take(2000)) {
                            arr.put(
                                JSONObject()
                                    .put("name", f.name)
                                    .put("path", f.absolutePath)
                                    .put("isDir", f.isDirectory)
                                    .put("size", if (f.isDirectory) 0L else f.length())
                                    .put("mtime", f.lastModified()),
                            )
                        }
                        val primary = Environment.getExternalStorageDirectory().absolutePath
                        val parent = if (target.absolutePath == primary) "" else (target.parent ?: "")
                        JSONObject().put("kind", "listing").put("path", raw).put("parent", parent).put("entries", arr)
                    }
                }
            }
            "read" -> {
                val p = File(req.optString("path"))
                val off = req.optLong("offset", 0L).coerceAtLeast(0L)
                val want = req.optInt("len", FS_CHUNK).coerceIn(1, FS_CHUNK)
                if (!p.isFile) return@withContext JSONObject().put("kind", "err").put("message", "not found")
                val total = p.length()
                if (off >= total) {
                    return@withContext JSONObject().put("kind", "data").put("data", "").put("offset", off).put("total", total).put("eof", true)
                }
                val toRead = minOf(want.toLong(), total - off).toInt()
                val buf = ByteArray(toRead)
                val read = RandomAccessFile(p, "r").use { raf ->
                    raf.seek(off)
                    raf.read(buf)
                }.coerceAtLeast(0)
                val slice = if (read == buf.size) buf else buf.copyOf(read)
                JSONObject()
                    .put("kind", "data")
                    .put("data", Base64.encodeToString(slice, Base64.NO_WRAP))
                    .put("offset", off)
                    .put("total", total)
                    .put("eof", off + read >= total || read == 0)
            }
            "write" -> {
                val p = File(req.optString("path"))
                p.parentFile?.mkdirs()
                val off = req.optLong("offset", 0L).coerceAtLeast(0L)
                val truncate = req.optBoolean("truncate", false)
                val b64 = req.optString("data", "")
                val bytes = if (b64.isNotEmpty()) Base64.decode(b64, Base64.DEFAULT) else ByteArray(0)
                RandomAccessFile(p, "rw").use { raf ->
                    if (truncate && off == 0L) raf.setLength(0L)
                    if (off > 0L) raf.seek(off)
                    if (bytes.isNotEmpty()) raf.write(bytes)
                }
                JSONObject().put("kind", "ok").put("written", bytes.size.toLong())
            }
            "mkdir" -> {
                val ok = File(req.optString("path")).mkdirs()
                if (ok || File(req.optString("path")).isDirectory) JSONObject().put("kind", "ok").put("written", 0L)
                else JSONObject().put("kind", "err").put("message", "mkdir failed")
            }
            "delete" -> {
                val f = File(req.optString("path"))
                val ok = if (f.isDirectory) f.deleteRecursively() else f.delete()
                if (ok) JSONObject().put("kind", "ok").put("written", 0L)
                else JSONObject().put("kind", "err").put("message", "delete failed")
            }
            "rename" -> {
                val ok = File(req.optString("from")).renameTo(File(req.optString("to")))
                if (ok) JSONObject().put("kind", "ok").put("written", 0L)
                else JSONObject().put("kind", "err").put("message", "rename failed")
            }
            else -> JSONObject().put("kind", "err").put("message", "unsupported")
        }
    }

    override fun close() {}
}

private class RemoteFsBridge(
    override val id: String,
    override val label: String,
    private val handle: ToolLinkHandle,
    override val sep: String,
) : FsBridge {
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
    val selected = mutableStateMapOf<String, RemoteFsEntry>()
}

private fun formatShortDate(ms: Long?): String {
    if (ms == null || ms <= 0L) return "—"
    return runCatching {
        SimpleDateFormat("MM/dd HH:mm", Locale.getDefault()).format(Date(ms))
    }.getOrDefault("—")
}

private fun osShortTag(os: String): String = when (OsKind.of(os)) {
    OsKind.WINDOWS -> "Win"
    OsKind.MACOS -> "Mac"
    OsKind.LINUX -> "Linux"
    OsKind.ANDROID -> "Android"
    OsKind.IOS -> "iOS"
    else -> "PC"
}

@Composable
internal fun DualPaneFileBrowser(
    devices: List<SavedDevice>,
    isWide: Boolean,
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

    // Include ALL room devices (Windows, macOS, Linux, Android, iOS) for multi-way transfer!
    val endpoints = remember(devices, previewEntries, liveSession, livePhase) {
        val localLabel = ctx.getString(R.string.dp_local_storage)
        val peers = devices.map { d ->
            val isLive = liveSession != null && livePhase == RemoteSession.Phase.Live &&
                (liveSession!!.code == d.code || (d.hostKey != null && liveSession!!.hostKey.equals(d.hostKey, ignoreCase = true)))
            val st = previewEntries[app.devicePreviews.keyOf(d)]?.status
            val online = isLive || st == DevicePreviewManager.Status.ONLINE || st == DevicePreviewManager.Status.LOCKED
            PaneEndpoint(
                id = d.code,
                label = d.title().ifBlank { Code.format(d.code) },
                osTag = osShortTag(d.hostOs),
                online = online,
                device = d,
            )
        }.sortedByDescending { it.online }
        listOf(PaneEndpoint(LOCAL_ID, localLabel, "OTG", true)) + peers
    }

    var leftId by remember { mutableStateOf(LOCAL_ID) }
    var rightId by remember { mutableStateOf("") }
    var activeMobileSide by remember { mutableStateOf(0) }

    LaunchedEffect(endpoints) {
        if (rightId.isBlank() || endpoints.none { it.id == rightId }) {
            rightId = endpoints.firstOrNull { it.id != LOCAL_ID && it.online }?.id
                ?: endpoints.firstOrNull { it.id != LOCAL_ID }?.id.orEmpty()
        }
    }

    val bridges = remember { ConcurrentHashMap<String, FsBridge>() }
    val localBridge = remember { LocalFsBridge(ctx.getString(R.string.dp_local_storage)) }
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
        val dev = ep.device ?: error("device not found")
        val handle = acquireToolLink(app, dev).getOrThrow()
        val rootsResp = handle.fsCall(JSONObject().put("op", "roots"))
        val sep = rootsResp.optString("sep", "/")
        val b = RemoteFsBridge(id, ep.label, handle, sep)
        bridges[id] = b
        return b
    }

    suspend fun loadDir(state: PaneState, bridge: FsBridge, path: String) {
        state.loading = true
        state.error = null
        state.selected.clear()
        runCatching {
            val resp = bridge.call(JSONObject().put("op", "list").put("path", path))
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
                                mtime = if (o.isNull("mtime")) null else o.optLong("mtime"),
                            ),
                        )
                    }
                }
                state.entries = list
                state.loading = false
            }
        }.onFailure {
            state.error = it.message ?: "failed"
            state.loading = false
        }
    }

    suspend fun initPane(state: PaneState, id: String, reconnect: Boolean = false) {
        if (id.isBlank()) {
            state.bridge = null
            state.entries = emptyList()
            state.roots = emptyList()
            state.cwd = ""
            state.error = null
            return
        }
        if (reconnect && id != LOCAL_ID) {
            bridges.remove(id)?.close()
        }
        state.loading = true
        state.error = null
        runCatching {
            val b = ensureBridge(id)
            state.bridge = b
            val r = b.call(JSONObject().put("op", "roots"))
            val arr = r.optJSONArray("roots")
            val list = ArrayList<RemoteFsRoot>(arr?.length() ?: 0)
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    list.add(RemoteFsRoot(o.optString("label"), o.optString("path"), o.optString("kind")))
                }
            }
            state.roots = list
            loadDir(state, b, "")
        }.onFailure {
            state.error = it.message ?: "connect failed"
            state.loading = false
        }
    }

    LaunchedEffect(leftId) { initPane(leftState, leftId) }
    LaunchedEffect(rightId) { initPane(rightState, rightId) }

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
                                val rd = src.call(
                                    JSONObject()
                                        .put("op", "read")
                                        .put("path", next.srcPath)
                                        .put("offset", off)
                                        .put("len", FS_CHUNK),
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

    fun enqueueFrom(fromSide: Int) {
        val src = if (fromSide == 0) leftState else rightState
        val dst = if (fromSide == 0) rightState else leftState
        val dstSide = if (fromSide == 0) 1 else 0
        val srcBridge = src.bridge ?: return
        val dstBridge = dst.bridge ?: return
        if (dst.cwd.isBlank()) {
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
                dstPath = joinPath(dst.cwd, e.name, dstBridge.sep),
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
            // Tablet / Landscape: True Side-by-Side Dual Panes
            Row(
                Modifier.fillMaxWidth().height(360.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                FilePaneCard(
                    side = 0,
                    endpoints = endpoints,
                    selectedId = leftId,
                    onSelectId = { leftId = it },
                    state = leftState,
                    onNavigate = { p -> leftState.bridge?.let { b -> scope.launch { loadDir(leftState, b, p) } } },
                    onRefresh = {
                        scope.launch {
                            val b = leftState.bridge
                            if (b != null) loadDir(leftState, b, leftState.cwd)
                            else initPane(leftState, leftId, reconnect = true)
                        }
                    },
                    onSendSelected = { enqueueFrom(0) },
                    canSend = leftState.bridge != null && rightState.bridge != null && rightState.cwd.isNotBlank(),
                    modifier = Modifier.weight(1f).height(360.dp),
                )
                FilePaneCard(
                    side = 1,
                    endpoints = endpoints,
                    selectedId = rightId,
                    onSelectId = { rightId = it },
                    state = rightState,
                    onNavigate = { p -> rightState.bridge?.let { b -> scope.launch { loadDir(rightState, b, p) } } },
                    onRefresh = {
                        scope.launch {
                            val b = rightState.bridge
                            if (b != null) loadDir(rightState, b, rightState.cwd)
                            else initPane(rightState, rightId, reconnect = true)
                        }
                    },
                    onSendSelected = { enqueueFrom(1) },
                    canSend = leftState.bridge != null && rightState.bridge != null && leftState.cwd.isNotBlank(),
                    modifier = Modifier.weight(1f).height(360.dp),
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
                    onNavigate = { p -> leftState.bridge?.let { b -> scope.launch { loadDir(leftState, b, p) } } },
                    onRefresh = {
                        scope.launch {
                            val b = leftState.bridge
                            if (b != null) loadDir(leftState, b, leftState.cwd)
                            else initPane(leftState, leftId, reconnect = true)
                        }
                    },
                    onSendSelected = { enqueueFrom(0) },
                    canSend = leftState.bridge != null && rightState.bridge != null && rightState.cwd.isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(320.dp),
                )
            } else {
                FilePaneCard(
                    side = 1,
                    endpoints = endpoints,
                    selectedId = rightId,
                    onSelectId = { rightId = it },
                    state = rightState,
                    onNavigate = { p -> rightState.bridge?.let { b -> scope.launch { loadDir(rightState, b, p) } } },
                    onRefresh = {
                        scope.launch {
                            val b = rightState.bridge
                            if (b != null) loadDir(rightState, b, rightState.cwd)
                            else initPane(rightState, rightId, reconnect = true)
                        }
                    },
                    onSendSelected = { enqueueFrom(1) },
                    canSend = leftState.bridge != null && rightState.bridge != null && leftState.cwd.isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(320.dp),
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
                    ) { Text(stringResource(R.string.dp_pause_all), style = MaterialTheme.typography.labelSmall) }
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
                    ) { Text(stringResource(R.string.dp_resume_all), style = MaterialTheme.typography.labelSmall) }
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
                    ) { Text(stringResource(R.string.dp_cancel_all), style = MaterialTheme.typography.labelSmall) }
                    Spacer(Modifier.weight(1f))
                    TextButton(
                        onClick = {
                            tasks.removeAll { it.status == QueueStatus.DONE || it.status == QueueStatus.CANCELLED || it.status == QueueStatus.FAILED }
                            TransferHistory.clear()
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) { Text(stringResource(R.string.dp_clear_done), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error) }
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
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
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

@Composable
private fun FilePaneCard(
    side: Int,
    endpoints: List<PaneEndpoint>,
    selectedId: String,
    onSelectId: (String) -> Unit,
    state: PaneState,
    onNavigate: (String) -> Unit,
    onRefresh: () -> Unit,
    onSendSelected: () -> Unit,
    canSend: Boolean,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    var menuOpen by remember { mutableStateOf(false) }
    var mkdirOpen by remember { mutableStateOf(false) }
    var mkdirName by remember { mutableStateOf("") }
    val currentEp = endpoints.firstOrNull { it.id == selectedId }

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
                        shape = RoundedCornerShape(8.dp),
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
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(if (currentEp?.online == true) Brand.good else MaterialTheme.colorScheme.outline),
                            )
                            Text(
                                currentEp?.let { "[${it.osTag}] ${it.label}" } ?: stringResource(R.string.dp_select_device),
                                style = MaterialTheme.typography.labelMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        endpoints.forEach { ep ->
                            DropdownMenuItem(
                                text = {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Box(
                                            Modifier.size(7.dp).clip(CircleShape)
                                                .background(if (ep.online) Brand.good else MaterialTheme.colorScheme.outline),
                                        )
                                        Text("[${ep.osTag}] ${ep.label}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                },
                                onClick = {
                                    menuOpen = false
                                    onSelectId(ep.id)
                                },
                            )
                        }
                    }
                }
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
                    modifier = Modifier.size(30.dp),
                ) { Icon(Icons.Outlined.ArrowUpward, null, Modifier.size(16.dp)) }
                IconButton(onClick = { onNavigate("") }, enabled = state.bridge != null, modifier = Modifier.size(30.dp)) {
                    Icon(Icons.Outlined.FolderOpen, null, Modifier.size(16.dp))
                }
                IconButton(onClick = onRefresh, modifier = Modifier.size(30.dp)) {
                    Icon(Icons.Outlined.Refresh, null, Modifier.size(16.dp))
                }
                IconButton(
                    onClick = { mkdirName = ""; mkdirOpen = true },
                    enabled = state.bridge != null && state.cwd.isNotBlank(),
                    modifier = Modifier.size(30.dp),
                ) { Icon(Icons.Outlined.CreateNewFolder, null, Modifier.size(16.dp)) }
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

            // File list
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.loading && state.entries.isEmpty() -> {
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
                    state.entries.isEmpty() -> {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text(
                                stringResource(R.string.dp_empty_dir),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    else -> {
                        LazyColumn(Modifier.fillMaxSize()) {
                            items(state.entries, key = { it.path }) { entry ->
                                val checked = state.selected.containsKey(entry.path)
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            if (entry.isDir) onNavigate(entry.path)
                                            else {
                                                if (checked) state.selected.remove(entry.path)
                                                else state.selected[entry.path] = entry
                                            }
                                        }
                                        .padding(horizontal = 4.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    if (state.cwd.isNotBlank()) {
                                        Checkbox(
                                            checked = checked,
                                            onCheckedChange = { on ->
                                                if (on) state.selected[entry.path] = entry
                                                else state.selected.remove(entry.path)
                                            },
                                            modifier = Modifier.size(32.dp),
                                        )
                                    } else {
                                        Spacer(Modifier.width(8.dp))
                                    }
                                    Icon(
                                        if (entry.isDir) Icons.Outlined.Folder else Icons.Outlined.Description,
                                        null,
                                        tint = if (entry.isDir) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        entry.name,
                                        style = MaterialTheme.typography.bodySmall,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        if (entry.isDir) formatShortDate(entry.mtime) else fmtSize(entry.size),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(end = 6.dp),
                                    )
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
                    "${state.entries.size}",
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
}
