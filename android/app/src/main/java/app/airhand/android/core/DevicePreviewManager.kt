package app.airhand.android.core

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.util.Base64
import app.airhand.android.AirhandApp
import app.airhand.android.controller.RemoteSession
import app.airhand.android.data.SavedDevice
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * 设备列表在线状态与加密缩略图预载管理器：
 * - 仅对已配对（拥有固定 `hostKey`）的设备发起 `transferOnly = true` 静默轻量连接（不唤醒休眠屏幕、不触发锁屏/防窥）；
 * - 最多 2 路并发、45 秒新鲜度缓存、按账号隔离（切换账号或退出登录自动清空）；
 * - 离开设备页或关闭开关时自动取消待排队任务，节省电量与流量。
 */
class DevicePreviewManager(private val app: AirhandApp) {
    enum class Status { IDLE, PROBING, ONLINE, LOCKED, OFFLINE }

    data class Entry(
        val status: Status = Status.IDLE,
        val bitmap: Bitmap? = null,
        val updatedAtMs: Long = 0L,
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val semaphore = Semaphore(MAX_CONCURRENCY)
    private val reqSeq = AtomicInteger(100)
    private val activeJobs = ConcurrentHashMap<String, Job>()
    private val _entries = MutableStateFlow<Map<String, Entry>>(emptyMap())
    val entries: StateFlow<Map<String, Entry>> = _entries.asStateFlow()

    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()

    @Volatile private var generation = 0
    @Volatile private var active = false
    private val activeConsumers = AtomicInteger(0)

    fun keyOf(d: SavedDevice): String {
        val hk = d.hostKey?.trim()?.lowercase().orEmpty()
        return if (hk.isNotEmpty()) "k:$hk" else "c:${d.code.trim()}"
    }

    fun acquire() {
        activeConsumers.incrementAndGet()
        active = true
    }

    fun release() {
        if (activeConsumers.decrementAndGet() <= 0) {
            activeConsumers.set(0)
            active = false
            cancelPending()
        }
    }

    fun setActive(enabled: Boolean) {
        active = enabled
        if (!enabled) {
            activeConsumers.set(0)
            cancelPending()
        }
    }

    fun clear() {
        generation++
        cancelPending()
        _entries.value = emptyMap()
        _busy.value = false
    }

    private fun cancelPending() {
        val jobs = activeJobs.values.toList()
        activeJobs.clear()
        jobs.forEach { it.cancel() }
        _busy.value = false
    }

    fun scheduleAll(devices: List<SavedDevice>, force: Boolean = false) {
        if (!active || !app.settings.value.devicePreview) return
        devices.forEach { scheduleOne(it, force) }
    }

    fun scheduleOne(device: SavedDevice, force: Boolean = false) {
        if (!active || !app.settings.value.devicePreview) return
        val live = findLiveSession(device)
        if (device.hostKey.isNullOrBlank() && live == null) return
        val key = keyOf(device)
        val now = SystemClock.elapsedRealtime()
        val existing = _entries.value[key]
        if (!force && existing != null && existing.updatedAtMs > 0L && now - existing.updatedAtMs < TTL_MS) {
            return
        }
        if (activeJobs[key]?.isActive == true) {
            if (!force) return
            activeJobs.remove(key)?.cancel()
        }
        val gen = generation
        val job = scope.launch {
            updateBusy()
            try {
                semaphore.withPermit {
                    if (gen != generation || !active || !app.settings.value.devicePreview) return@withPermit
                    probeDevice(device, key, gen)
                }
            } finally {
                activeJobs.remove(key)
                updateBusy()
            }
        }
        activeJobs[key] = job
        updateBusy()
    }

    private fun updateBusy() {
        _busy.value = activeJobs.values.any { it.isActive }
    }

    private fun findLiveSession(d: SavedDevice): RemoteSession? {
        val hk = d.hostKey?.trim()
        return app.sessions.value.firstOrNull { s ->
            s.phase.value == RemoteSession.Phase.Live &&
                (s.code == d.code || s.directAddr == d.code || (!hk.isNullOrEmpty() && s.hostKey.equals(hk, ignoreCase = true)))
        }
    }

    private fun putEntry(key: String, gen: Int, transform: (Entry) -> Entry) {
        if (gen != generation) return
        _entries.update { cur ->
            val prev = cur[key] ?: Entry()
            cur + (key to transform(prev))
        }
    }

    private suspend fun fetchSnapshot(session: RemoteSession): JSONObject? {
        val id = reqSeq.getAndIncrement()
        val deferred = CompletableDeferred<JSONObject?>()
        val collector = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            session.fsEvents.collect { (respId, resp) ->
                if (respId == id) deferred.complete(resp)
            }
        }
        return try {
            val req = JSONObject()
                .put("op", "snapshot")
                .put("maxWidth", 480)
                .put("quality", 68)
            if (!session.sendFs(id, req)) {
                null
            } else {
                withTimeoutOrNull(SNAPSHOT_TIMEOUT_MS) { deferred.await() }
            }
        } finally {
            collector.cancel()
        }
    }

    private fun applySnapshot(key: String, gen: Int, resp: JSONObject?) {
        val now = SystemClock.elapsedRealtime()
        if (resp == null || resp.optString("kind") != "snapshot") {
            putEntry(key, gen) { it.copy(status = Status.ONLINE, updatedAtMs = now) }
            return
        }
        val locked = resp.optBoolean("locked", false)
        if (locked) {
            putEntry(key, gen) { Entry(status = Status.LOCKED, bitmap = null, updatedAtMs = now) }
            return
        }
        val b64 = resp.optString("data", "")
        val bmp = if (b64.isNotEmpty()) {
            runCatching {
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }.getOrNull()
        } else {
            null
        }
        if (bmp != null) {
            putEntry(key, gen) { Entry(status = Status.ONLINE, bitmap = bmp, updatedAtMs = now) }
        } else {
            putEntry(key, gen) { it.copy(status = Status.ONLINE, updatedAtMs = now) }
        }
    }

    private suspend fun probeDevice(device: SavedDevice, key: String, gen: Int) {
        val live = findLiveSession(device)
        if (live != null) {
            if (live.hostLocked.value == true) {
                putEntry(key, gen) { Entry(status = Status.LOCKED, bitmap = null, updatedAtMs = SystemClock.elapsedRealtime()) }
                return
            }
            if (live.hello.value?.supportsPreview == true) {
                applySnapshot(key, gen, fetchSnapshot(live))
            } else {
                putEntry(key, gen) { it.copy(status = Status.ONLINE, updatedAtMs = SystemClock.elapsedRealtime()) }
            }
            return
        }

        if (_entries.value[key]?.status.let { it == null || it == Status.IDLE }) {
            putEntry(key, gen) { it.copy(status = Status.PROBING) }
        }

        val direct = device.code.takeIf { ':' in it }
        val temp = RemoteSession(
            app,
            code = device.code,
            resume = device.resume,
            initialViewOnly = false,
            hostKey = device.hostKey,
            directAddr = direct,
            transferOnly = true,
        )
        try {
            temp.start()
            val deadline = SystemClock.elapsedRealtime() + CONNECT_TIMEOUT_MS
            var connected = false
            while (SystemClock.elapsedRealtime() < deadline) {
                if (gen != generation || !active || !app.settings.value.devicePreview) return
                when (temp.phase.value) {
                    RemoteSession.Phase.Live -> {
                        connected = true
                        break
                    }
                    is RemoteSession.Phase.Failed,
                    is RemoteSession.Phase.Ended,
                    is RemoteSession.Phase.WaitingHost,
                    RemoteSession.Phase.Closed,
                    -> break
                    else -> delay(60L)
                }
            }
            if (!connected) {
                putEntry(key, gen) { it.copy(status = Status.OFFLINE, updatedAtMs = SystemClock.elapsedRealtime()) }
                return
            }
            // 等待 Hello 到达以读取 supportsPreview（通常随 Live 立即就绪）
            val helloDeadline = SystemClock.elapsedRealtime() + 1_200L
            while (temp.hello.value == null && SystemClock.elapsedRealtime() < helloDeadline) {
                if (gen != generation) return
                delay(40L)
            }
            if (temp.hello.value?.supportsPreview == true) {
                applySnapshot(key, gen, fetchSnapshot(temp))
            } else {
                putEntry(key, gen) { it.copy(status = Status.ONLINE, updatedAtMs = SystemClock.elapsedRealtime()) }
            }
        } catch (_: Exception) {
            putEntry(key, gen) { it.copy(status = Status.OFFLINE, updatedAtMs = SystemClock.elapsedRealtime()) }
        } finally {
            temp.close()
        }
    }

    companion object {
        private const val MAX_CONCURRENCY = 2
        private const val TTL_MS = 45_000L
        private const val CONNECT_TIMEOUT_MS = 5_000L
        private const val SNAPSHOT_TIMEOUT_MS = 3_800L
    }
}
