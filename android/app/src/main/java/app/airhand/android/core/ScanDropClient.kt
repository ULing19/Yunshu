package app.airhand.android.core

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Log
import android.widget.Toast
import app.airhand.android.AirhandApp
import app.airhand.android.BuildConfig
import app.airhand.android.R
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.security.SecureRandom
import java.util.TreeMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * ScanDrop 纯 Kotlin 加密与帧打包工具（与桌面端 `client/src-tauri/src/scandrop.rs` 字节级兼容，且不依赖 Android 专有 API，便于 JVM 单测）。
 */
object ScanDropCrypto {
    private const val URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    private val DECODE_TABLE = IntArray(128) { -1 }.apply {
        URL_ALPHABET.forEachIndexed { idx, ch -> this[ch.code] = idx }
        this['+'.code] = 62
        this['/'.code] = 63
    }
    private val rng = SecureRandom()

    fun encodeBase64Url(data: ByteArray): String {
        val sb = StringBuilder((data.size * 4 + 2) / 3)
        var i = 0
        while (i < data.size) {
            val b0 = data[i++].toInt() and 0xFF
            val has1 = i < data.size
            val b1 = if (has1) data[i++].toInt() and 0xFF else 0
            val has2 = i < data.size
            val b2 = if (has2) data[i++].toInt() and 0xFF else 0
            sb.append(URL_ALPHABET[b0 ushr 2])
            sb.append(URL_ALPHABET[((b0 and 0x03) shl 4) or (b1 ushr 4)])
            if (has1) sb.append(URL_ALPHABET[((b1 and 0x0F) shl 2) or (b2 ushr 6)])
            if (has2) sb.append(URL_ALPHABET[b2 and 0x3F])
        }
        return sb.toString()
    }

    fun decodeBase64Url(input: String): ByteArray {
        val clean = input.trim().trimEnd('=')
        val out = ByteArrayOutputStream((clean.length * 3) / 4)
        var acc = 0
        var bits = 0
        for (ch in clean) {
            if (ch.isWhitespace()) continue
            val code = ch.code
            val v = if (code in 0..127) DECODE_TABLE[code] else -1
            require(v >= 0) { "Invalid base64url char: $ch" }
            acc = (acc shl 6) or v
            bits += 6
            if (bits >= 8) {
                bits -= 8
                out.write((acc ushr bits) and 0xFF)
            }
        }
        return out.toByteArray()
    }

    fun randomRoomId(): String {
        val chars = "abcdefghjkmnpqrstuvwxyz23456789"
        return buildString(8) {
            repeat(8) { append(chars[rng.nextInt(chars.length)]) }
        }
    }

    fun randomKey(): ByteArray = ByteArray(32).also { rng.nextBytes(it) }

    fun encryptBytes(key: ByteArray, plain: ByteArray): Pair<ByteArray, ByteArray> {
        val iv = ByteArray(12).also { rng.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(plain)
        return iv to ct
    }

    fun decryptBytes(key: ByteArray, iv: ByteArray, ct: ByteArray): ByteArray {
        require(iv.size == 12) { "Invalid IV length ${iv.size}" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        return cipher.doFinal(ct)
    }

    fun encryptPayloadJson(key: ByteArray, plain: ByteArray): JSONObject {
        val (iv, ct) = encryptBytes(key, plain)
        return JSONObject()
            .put("enc", true)
            .put("iv", encodeBase64Url(iv))
            .put("data", encodeBase64Url(ct))
    }

    fun decryptPayloadJson(key: ByteArray, payload: JSONObject): ByteArray {
        require(payload.optBoolean("enc", false)) { "Plaintext payload refused (E2EE required)" }
        val iv = decodeBase64Url(payload.getString("iv"))
        val ct = decodeBase64Url(payload.getString("data"))
        return decryptBytes(key, iv, ct)
    }

    /** `[2B idLen BE][idBytes UTF-8][4B chunkIndex BE][1B ivLen=12][12B ivBytes][ciphertext+tag]` */
    fun packChunkFrame(transferId: String, chunkIndex: Int, iv: ByteArray, cipher: ByteArray): ByteArray {
        val idBytes = transferId.toByteArray(Charsets.UTF_8)
        val out = ByteArray(2 + idBytes.size + 4 + 1 + iv.size + cipher.size)
        var off = 0
        out[off++] = ((idBytes.size ushr 8) and 0xFF).toByte()
        out[off++] = (idBytes.size and 0xFF).toByte()
        System.arraycopy(idBytes, 0, out, off, idBytes.size)
        off += idBytes.size
        out[off++] = ((chunkIndex ushr 24) and 0xFF).toByte()
        out[off++] = ((chunkIndex ushr 16) and 0xFF).toByte()
        out[off++] = ((chunkIndex ushr 8) and 0xFF).toByte()
        out[off++] = (chunkIndex and 0xFF).toByte()
        out[off++] = (iv.size and 0xFF).toByte()
        System.arraycopy(iv, 0, out, off, iv.size)
        off += iv.size
        System.arraycopy(cipher, 0, out, off, cipher.size)
        return out
    }

    data class ChunkFrame(
        val transferId: String,
        val chunkIndex: Int,
        val iv: ByteArray,
        val cipher: ByteArray,
    )

    fun unpackChunkFrame(buf: ByteArray): ChunkFrame {
        require(buf.size >= 7) { "Chunk frame too short" }
        val idLen = ((buf[0].toInt() and 0xFF) shl 8) or (buf[1].toInt() and 0xFF)
        var off = 2
        val idEnd = off + idLen
        require(buf.size >= idEnd + 5) { "Truncated chunk header" }
        val id = String(buf, off, idLen, Charsets.UTF_8)
        off = idEnd
        val idx = ((buf[off].toInt() and 0xFF) shl 24) or
            ((buf[off + 1].toInt() and 0xFF) shl 16) or
            ((buf[off + 2].toInt() and 0xFF) shl 8) or
            (buf[off + 3].toInt() and 0xFF)
        off += 4
        val ivLen = buf[off++].toInt() and 0xFF
        require(buf.size >= off + ivLen) { "Truncated chunk IV" }
        val iv = buf.copyOfRange(off, off + ivLen)
        val cipher = buf.copyOfRange(off + ivLen, buf.size)
        return ChunkFrame(id, idx, iv, cipher)
    }

    fun matchesAccountInvite(invite: AirhandInvite.ScanDropRoom, roomId: String, key: String): Boolean {
        if (!invite.accountRoom || invite.roomId.trim().lowercase() != roomId) return false
        return java.security.MessageDigest.isEqual(
            invite.keyB64.trim().trimEnd('=').toByteArray(),
            key.trimEnd('=').toByteArray(),
        )
    }

    fun normalizeBaseUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        require(trimmed.isNotEmpty()) { "ScanDrop URL is empty" }
        val withScheme = if (trimmed.contains("://")) trimmed else "https://$trimmed"
        val noFrag = withScheme.substringBefore('#')
        val noQuery = noFrag.substringBefore('?')
        return if (noQuery.endsWith('/')) noQuery else "$noQuery/"
    }

    fun buildWsUrl(baseUrl: String, roomId: String, deviceName: String): String {
        val norm = normalizeBaseUrl(baseUrl)
        val wsBase = when {
            norm.startsWith("https://", ignoreCase = true) -> "wss://${norm.substring("https://".length)}"
            norm.startsWith("http://", ignoreCase = true) -> "ws://${norm.substring("http://".length)}"
            else -> throw IllegalArgumentException("Unsupported scheme: $baseUrl")
        }
        val encDev = URLEncoder.encode(deviceName.ifBlank { "Android" }, "UTF-8").replace("+", "%20")
        return "${wsBase}ws?room=${roomId.lowercase()}&device=$encDev&kind=mobile"
    }
}

/**
 * 原生 Android ScanDrop 端到端加密客户端：
 * * 扫描电脑端 ScanDrop 二维码后直接接入应用内房间（不再跳转外部浏览器），同时将服务地址写入本机设置；
 * * 支持双向收发任意格式文件、图片、文字与剪贴板；
 * * 收到的文件自动解密并落盘至 `下载/Airhand`，写入持久化 [TransferHistory]，支持一键打开与通知直达。
 */
/// 原生双向 ScanDrop 客户端（绑定直连物理网卡优先，若物理网卡握手不通自动回退系统默认路由，兼容代理与企业专网）：
class ScanDropClient(private val app: AirhandApp) {
    data class FileInvitation(
        val id: String, val sender: String, val name: String, val size: Long, val mime: String, val chunks: Int,
        val createdAtMs: Long = android.os.SystemClock.elapsedRealtime(),
    )
    data class State(
        val offers: List<FileInvitation> = emptyList(),
        val active: Boolean = false,
        val wsConnected: Boolean = false,
        val baseUrl: String = "",
        val roomId: String = "",
        val qrUrl: String = "",
        val accountRoom: Boolean = false,
        val peers: Map<String, String> = emptyMap(),
        val error: String? = null,
        val busyText: String? = null,
    ) {
        val peerCount: Int get() = peers.size
        val peerName: String? get() = peers.values.sorted().joinToString(", ").ifEmpty { null }
        val connected: Boolean get() = active && wsConnected && peers.isNotEmpty()
    }

    private data class IncomingFile(
        val id: String,
        val senderId: String,
        val name: String,
        val size: Long,
        val mime: String,
        val totalChunks: Int,
        val tempFile: File,
        val out: FileOutputStream,
        var receivedBytes: Long = 0,
        var nextContiguous: Int = 0,
        val oos: TreeMap<Int, ByteArray> = TreeMap(),
    )

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    /** 严格串行处理入站 WebSocket 帧，防止 file-start / 二进制分块 / file-end 在多线程 IO 上乱序竞态丢包 */
    private val rxDispatcher = Executors.newSingleThreadExecutor { r ->
        Thread(r, "scandrop-rx").apply { isDaemon = true }
    }.asCoroutineDispatcher()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val httpDirect = OkHttpClient.Builder()
        .proxy(java.net.Proxy.NO_PROXY)
        .socketFactory(DirectNetwork.socketFactory)
        .dns(DirectNetwork.dns)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()
    private val httpSystem = OkHttpClient.Builder()
        .proxy(java.net.Proxy.NO_PROXY)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val sessionGen = AtomicInteger(0)
    private val nextTransferId = AtomicLong(1L)

    @Volatile private var activeWs: WebSocket? = null
    @Volatile private var activeKey: ByteArray? = null
    @Volatile private var activeKeyB64: String = ""
    @Volatile private var accountRoom = false
    @Volatile private var accountRoomPaused = false
    @Volatile private var accountRelayAllowed = false

    /** Called on an IO dispatcher. The broker authenticates each account before returning its room. */
    fun refreshAccountRoom() {
        val generation = sessionGen.get()
        if (accountRoomPaused || (!accountRoom && activeRoomId.isNotEmpty())) return
        val accountScope = app.account.syncScope
        val token = app.account.currentToken() ?: return
        loadAccountRoom(token, accountScope, generation, null)
    }

    /** An invite can arrive before the initial account-room lookup finishes. */
    private fun loadAccountRoom(
        token: String,
        accountScope: Any,
        generation: Int,
        invite: AirhandInvite.ScanDropRoom?,
    ): String? {
        val unavailable = app.getString(R.string.qr_account_room_unavailable)
        val raw = Native.accountTransferRoom(token) ?: return unavailable
        val credentials = runCatching { JSONObject(raw) }.getOrNull() ?: return unavailable
        val id = credentials.optString("id")
        val key = credentials.optString("key").trimEnd('=')
        val ticket = credentials.optString("wsTicket")
        if (ticket.isBlank() || id.length != 32 || key.isBlank()) return unavailable
        if (invite != null && !ScanDropCrypto.matchesAccountInvite(invite, id, key)) {
            return app.getString(R.string.qr_account_room_other_account)
        }
        synchronized(this) {
            if (app.account.syncScope !== accountScope || app.account.currentToken() != token) return unavailable
            val base = runCatching { ScanDropCrypto.normalizeBaseUrl(app.settings.value.scandropUrl) }.getOrNull()
                ?: return unavailable
            val sameRoom = accountRoom && activeRoomId == id && activeKeyB64 == key && activeBaseUrl == base
            if (sessionGen.get() != generation) return if (sameRoom) null else unavailable
            val bytes = runCatching { ScanDropCrypto.decodeBase64Url(key) }.getOrNull() ?: return unavailable
            if (bytes.size != 32) return unavailable
            accountRelayAllowed = credentials.optBoolean("relayAllowed", false)
            if (sameRoom) {
                bytes.fill(0)
                return null
            }
            activeKeyB64 = key
            accountRoom = true
            accountRoomPaused = false
            val qrUrl = "${base}?room=$id&account=1#k=$key"
            startRoomLocked(base, id, bytes, key.take(8), qrUrl, ticket)
        }
        return null
    }

    @Volatile private var activeKeyFp: String = ""
    @Volatile private var activeBaseUrl: String = ""
    @Volatile private var activeRoomId: String = ""
    @Volatile private var activeQrUrl: String = ""
    @Volatile private var selfClientId: String? = null
    @Volatile private var reconnectJob: Job? = null
    private var reconnectAttempt = 0

    private val peersMap = ConcurrentHashMap<String, String>()
    private val sameMachinePeers = ConcurrentHashMap.newKeySet<String>()
    private val installationIdentity: String by lazy {
        android.provider.Settings.Secure.getString(app.contentResolver, android.provider.Settings.Secure.ANDROID_ID)
            ?.takeIf { it.isNotBlank() } ?: app.settings.identity()
    }

    private fun machineTag(): String {
        val key = activeKey ?: return ""
        val prefix = "yunshu/scandrop/machine/v1\u0000$activeRoomId\u0000$installationIdentity"
        val hash = java.security.MessageDigest.getInstance("SHA-256")
        hash.update(prefix.toByteArray(Charsets.UTF_8))
        return ScanDropCrypto.encodeBase64Url(hash.digest(key))
    }
    private val rtc = ScanDropRtc(
        app,
        sendSignal = { signal -> activeWs?.send(signal.toString()) },
        onMessage = { peerId, binary, bytes ->
            val gen = sessionGen.get()
            val ws = activeWs
            if (ws != null) scope.launch(rxDispatcher) {
                if (binary) handleBinaryMessage(ws, gen, bytes, peerId)
                else handleTextMessage(ws, gen, String(bytes, Charsets.UTF_8), peerId)
            }
        },
        onState = { peerId, connected ->
            if (!connected) Log.d(TAG, "ScanDrop P2P closed for peer $peerId")
        },
    )
    private val pendingOffers = ConcurrentHashMap<String, FileInvitation>()
    private val waiting = ConcurrentHashMap<String, Pair<String, kotlinx.coroutines.CompletableDeferred<Boolean>>>()
    private val offerExpiryJob = scope.launch {
        while (true) {
            delay(OFFER_EXPIRY_SWEEP_MS)
            val now = android.os.SystemClock.elapsedRealtime()
            val expired = pendingOffers.values.filter { now - it.createdAtMs >= OFFER_TTL_MS }
            if (expired.isNotEmpty()) {
                expired.forEach { pendingOffers.remove(it.id, it) }
                _state.value = _state.value.copy(offers = pendingOffers.values.toList())
            }
        }
    }

    fun decideDownload(id: String, accept: Boolean) {
        scope.launch(rxDispatcher) {
            val offer = pendingOffers.remove(id) ?: return@launch
            _state.value = _state.value.copy(offers = pendingOffers.values.toList())
            val ws = activeWs ?: return@launch
            val permitted = if (!accept) false else runCatching {
                val file = File.createTempFile("rx-", ".part", rxTempDir())
                incoming[id] = IncomingFile(id, offer.sender, offer.name, offer.size, offer.mime, offer.chunks, file, FileOutputStream(file))
                true
            }.getOrDefault(false)
            sendToPeer(ws, offer.sender, JSONObject().put("type", if (permitted) "file-accept" else "file-decline")
                .put("to", offer.sender).put("transferId", id).toString())
        }
    }

    private val incoming = ConcurrentHashMap<String, IncomingFile>()

    fun joinScannedRoom(invite: AirhandInvite.ScanDropRoom, onResult: (String?) -> Unit) {
        if (!invite.accountRoom) {
            onResult(joinRoom(invite))
            return
        }
        val accountScope = app.account.syncScope
        val token = app.account.currentToken()
        if (token == null) {
            onResult(app.getString(R.string.auth_login_required_toast))
            return
        }
        val generation = sessionGen.get()
        scope.launch {
            val error = loadAccountRoom(token, accountScope, generation, invite)
            mainHandler.post {
                if (app.account.syncScope !== accountScope || app.account.currentToken() != token) return@post
                if (error == null && (!accountRoom || !ScanDropCrypto.matchesAccountInvite(invite, activeRoomId, activeKeyB64))) return@post
                if (error != null && sessionGen.get() != generation) return@post
                onResult(error)
            }
        }
    }

    @Synchronized
    private fun joinRoom(invite: AirhandInvite.ScanDropRoom): String? {
        val keyBytes = runCatching { ScanDropCrypto.decodeBase64Url(invite.keyB64) }.getOrNull()
        if (keyBytes == null || keyBytes.size != 32) {
            return app.getString(R.string.scandrop_invalid_key)
        }
        val baseUrl = if (BuildConfig.LOCK_SERVERS && BuildConfig.DEFAULT_SCANDROP_URL.isNotBlank()) {
            runCatching { ScanDropCrypto.normalizeBaseUrl(BuildConfig.DEFAULT_SCANDROP_URL) }.getOrNull()
        } else {
            runCatching { ScanDropCrypto.normalizeBaseUrl(invite.baseUrl.ifBlank { invite.url }) }.getOrNull()
        } ?: return app.getString(R.string.qr_invalid)
        val roomId = invite.roomId.trim().lowercase()
        if (!roomId.matches(Regex("[a-z0-9_-]{1,32}"))) return app.getString(R.string.qr_invalid)

        // 自动将扫描到的 ScanDrop 服务地址写入本机设置（私有锁定版本除外）
        if (!BuildConfig.LOCK_SERVERS && app.settings.value.scandropUrl != baseUrl) {
            app.updateSettings(skipAutoSync = true) { it.copy(scandropUrl = baseUrl) }
        }
        val keyFp = invite.keyB64.take(8)
        accountRoom = false
        accountRelayAllowed = false
        activeKeyB64 = invite.keyB64.trim().trimEnd('=')
        startRoomLocked(baseUrl, roomId, keyBytes, keyFp, "${baseUrl}?room=$roomId#k=${invite.keyB64}")
        return null
    }

    /** 按 roomId + keyB64 加入对端 ScanDrop 房间（用于一码双联扫描设备配对二维码时同步连接快传） */
    @Synchronized
    fun joinRoomByCredentials(roomId: String, keyB64: String): String? {
        val rawBase = if (BuildConfig.LOCK_SERVERS && BuildConfig.DEFAULT_SCANDROP_URL.isNotBlank()) {
            BuildConfig.DEFAULT_SCANDROP_URL
        } else {
            app.settings.value.scandropUrl.ifBlank { BuildConfig.DEFAULT_SCANDROP_URL }
        }
        val baseUrl = runCatching { ScanDropCrypto.normalizeBaseUrl(rawBase) }.getOrNull()
            ?: return app.getString(R.string.qr_scandrop_need_url)
        val cleanRoom = roomId.trim().lowercase()
        val cleanKey = keyB64.trim().trimEnd('=')
        val qrUrl = "${baseUrl}?room=$cleanRoom#k=$cleanKey"
        return joinRoom(AirhandInvite.ScanDropRoom(qrUrl, cleanRoom, baseUrl, cleanKey))
    }

    /** 确保存在活跃 ScanDrop 房间并返回 `(roomId, keyB64)`（供本机一码双联配对码嵌入） */
    @Synchronized
    fun ensureRoomCredentials(): Pair<String, String>? {
        if (accountRoom) return null
        if (activeRoomId.isNotEmpty() && activeKeyB64.isNotEmpty()) {
            return activeRoomId to activeKeyB64
        }
        if (app.account.enabled) return null
        val err = createRoom()
        if (err != null) return null
        return if (activeRoomId.isNotEmpty() && activeKeyB64.isNotEmpty()) {
            activeRoomId to activeKeyB64
        } else null
    }

    /** Both QR entry points wait for the verified room, including during login. */
    suspend fun ensureRoomForShare(): String? {
        if (activeQrUrl.isNotBlank()) return null
        if (!app.account.enabled) return createRoom()
        val generation = sessionGen.get()
        val scope = app.account.syncScope
        val token = app.account.currentToken() ?: return app.getString(R.string.auth_login_required_toast)
        return withContext(Dispatchers.IO) { loadAccountRoom(token, scope, generation, null) }
    }

    @Synchronized
    private fun createRoom(): String? {
        if (activeQrUrl.isNotBlank()) return null
        val effectiveUrl = if (BuildConfig.LOCK_SERVERS && BuildConfig.DEFAULT_SCANDROP_URL.isNotBlank()) {
            BuildConfig.DEFAULT_SCANDROP_URL
        } else {
            app.settings.value.scandropUrl.ifBlank { BuildConfig.DEFAULT_SCANDROP_URL }
        }
        val baseUrl = runCatching { ScanDropCrypto.normalizeBaseUrl(effectiveUrl) }.getOrNull()
            ?: return app.getString(R.string.qr_scandrop_need_url)
        val roomId = ScanDropCrypto.randomRoomId()
        val keyBytes = ScanDropCrypto.randomKey()
        val keyB64 = ScanDropCrypto.encodeBase64Url(keyBytes)
        val keyFp = keyB64.take(8)
        val qrUrl = "${baseUrl}?room=$roomId#k=$keyB64"
        activeKeyB64 = keyB64
        startRoomLocked(baseUrl, roomId, keyBytes, keyFp, qrUrl)
        return null
    }

    @Synchronized
    fun disconnect(userInitiated: Boolean = false) {
        accountRoomPaused = userInitiated
        sessionGen.incrementAndGet()
        reconnectJob?.cancel()
        reconnectJob = null
        activeWs?.close(1000, "user disconnect")
        rtc.closeAll()
        activeWs = null
        activeKey?.fill(0)
        activeKey = null
        accountRoom = false
        accountRelayAllowed = false
        activeKeyB64 = ""
        activeKeyFp = ""
        activeBaseUrl = ""
        activeRoomId = ""
        activeQrUrl = ""
        selfClientId = null
        peersMap.clear()
        sameMachinePeers.clear()
        clearIncoming()
        _state.value = State()
        TransferNotification.refresh(app)
    }

    fun canSend(): Boolean = activeWs != null && activeKey != null && _state.value.connected

    fun sendText(text: String): Boolean {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return false
        val ws = activeWs ?: return false
        val key = activeKey ?: return false
        return runCatching {
            val payload = ScanDropCrypto.encryptPayloadJson(key, trimmed.toByteArray(Charsets.UTF_8))
            val msg = JSONObject()
                .put("type", "text")
                .put("payload", payload)
            val peers = peersMap.keys.filter { it != selfClientId && it !in sameMachinePeers }
            val sent = if (peers.isEmpty()) sendRoomMessage(ws, msg.toString())
                else peers.map { sendToPeer(ws, it, msg.toString()) }.any { it }
            if (sent) {
                val isUrl = TransferHistory.isPureUrl(trimmed)
                TransferHistory.record(
                    kind = TransferHistory.Kind.TEXT,
                    outgoing = true,
                    title = app.getString(if (isUrl) R.string.transfer_hist_url else R.string.transfer_hist_text),
                    preview = trimmed.replace('\n', ' ').take(120),
                    source = TransferHistory.Source.SCANDROP,
                    fullText = trimmed,
                )
            }
            sent
        }.getOrDefault(false)
    }

    fun sendUris(context: Context, uris: List<Uri>, onDone: (Int) -> Unit = {}) {
        if (uris.isEmpty()) {
            onDone(0)
            return
        }
        scope.launch {
            var okCount = 0
            for (uri in uris) {
                if (sendSingleUri(context, uri)) okCount++
            }
            _state.value = _state.value.copy(busyText = null)
            onDone(okCount)
        }
    }

    private suspend fun sendSingleUri(context: Context, uri: Uri): Boolean {
        val ws = activeWs ?: return false
        val key = activeKey ?: return false

        var name = uri.lastPathSegment?.substringAfterLast('/') ?: "file"
        var size = -1L
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getString(0)?.let { name = it }
                if (!c.isNull(1)) size = c.getLong(1)
            }
        }
        if (size < 0L) {
            runCatching {
                context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                    if (afd.length >= 0) size = afd.length
                }
            }
        }
        val safeName = ClipFiles.sanitizeFilename(name)
        val mime = context.contentResolver.getType(uri)?.takeIf { it.isNotBlank() }
            ?: ClipFiles.inferMimeType(safeName)

        // 如果系统没给出文件大小，则先读进临时文件获得准确字节数
        var tempCopy: File? = null
        if (size < 0L) {
            tempCopy = File(rxTempDir(), "tx_${System.currentTimeMillis()}.bin")
            val copied = runCatching {
                context.contentResolver.openInputStream(uri)?.use { ins ->
                    tempCopy.outputStream().use { out -> ins.copyTo(out) }
                }
            }.isSuccess
            if (!copied) {
                tempCopy.delete()
                return false
            }
            size = tempCopy.length()
        }

        val chunkSize = 32 * 1024
        val chunkCount = (size + chunkSize - 1) / chunkSize
        if (chunkCount > Int.MAX_VALUE) { tempCopy?.delete(); return false }
        val meta = JSONObject().put("senderMachine", machineTag()).put("name", safeName).put("size", size).put("mime", mime).put("totalChunks", chunkCount.toInt())
        val encrypted = ScanDropCrypto.encryptPayloadJson(key, meta.toString().toByteArray(Charsets.UTF_8))
        val generation = sessionGen.get()
        val peers = peersMap.keys.filter { it != selfClientId && it !in sameMachinePeers }
        val staged = tempCopy
        return try {
            kotlinx.coroutines.coroutineScope {
                peers.map { peer -> async(Dispatchers.IO) {
                    val id = java.util.UUID.randomUUID().toString()
                    val reply = kotlinx.coroutines.CompletableDeferred<Boolean>()
                    waiting[id] = peer to reply
                    try {
                        fun message(type: String) = JSONObject().put("type", type).put("to", peer).put("transferId", id)
                        if (!sendPeerMessage(ws, peer, message("file-offer").put("meta", encrypted).toString())) return@async false
                        if (kotlinx.coroutines.withTimeoutOrNull(300_000L) { reply.await() } != true) return@async false
                        val stream = staged?.inputStream() ?: context.contentResolver.openInputStream(uri) ?: return@async false
                        stream.use { input ->
                            val buf = ByteArray(chunkSize)
                            var remaining = size
                            var index = 0
                            while (remaining > 0 && sessionGen.get() == generation) {
                                val n = minOf(remaining, chunkSize.toLong()).toInt()
                                java.io.DataInputStream(input).readFully(buf, 0, n)
                                while (ws.queueSize() > 2 * 1024 * 1024 && sessionGen.get() == generation) delay(30)
                                val (iv, cipher) = ScanDropCrypto.encryptBytes(key, buf.copyOf(n))
                                val frame = ScanDropCrypto.encodeBase64Url(ScanDropCrypto.packChunkFrame(id, index++, iv, cipher))
                                if (!sendPeerMessage(ws, peer, message("file-chunk").put("frame", frame).toString())) return@async false
                                remaining -= n
                            }
                            remaining == 0L && sendPeerMessage(ws, peer, message("file-end").toString())
                        }
                    } catch (_: java.io.IOException) { false }
                    finally { waiting.remove(id) }
                } }.awaitAll().any { it }
            }.also { sent ->
                if (sent) TransferHistory.record(kind = if (mime.startsWith("image/")) TransferHistory.Kind.IMAGE else TransferHistory.Kind.FILE,
                    outgoing = true, title = safeName, preview = TransferHistory.formatSize(size), source = TransferHistory.Source.SCANDROP,
                    savedUri = uri.toString(), mimeType = mime, sizeBytes = size)
            }
        } finally {
            tempCopy?.delete()
        }
    }

    private fun startRoomLocked(
        baseUrl: String,
        roomId: String,
        keyBytes: ByteArray,
        keyFp: String,
        qrUrl: String,
        initialTicket: String? = null,
    ) {
        val gen = sessionGen.incrementAndGet()
        reconnectJob?.cancel()
        reconnectJob = null
        activeWs?.close(1000, "switch room")
        rtc.closeAll()
        activeWs = null
        activeKey?.fill(0)
        clearIncoming()
        peersMap.clear()
        sameMachinePeers.clear()

        activeKey = keyBytes
        activeKeyFp = keyFp
        activeBaseUrl = baseUrl
        activeRoomId = roomId
        activeQrUrl = qrUrl
        selfClientId = null
        reconnectAttempt = 0

        _state.value = State(
            active = true,
            wsConnected = false,
            baseUrl = baseUrl,
            roomId = roomId,
            qrUrl = qrUrl,
            accountRoom = accountRoom,
            peers = emptyMap(),
            error = null,
        )
        connectWs(gen, initialTicket)
    }

    @Synchronized
    private fun connectWs(gen: Int, ticket: String?) {
        if (sessionGen.get() != gen) return
        val wsUrl = runCatching {
            ScanDropCrypto.buildWsUrl(activeBaseUrl, activeRoomId, app.settings.deviceName())
        }.getOrElse { e ->
            _state.value = _state.value.copy(wsConnected = false, error = e.message)
            return
        }
        val req = Request.Builder().url(wsUrl).build()
        val client = if (reconnectAttempt % 2 == 1) httpSystem else httpDirect
        val ws = client.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    synchronized(this@ScanDropClient) {
                        if (sessionGen.get() != gen || activeWs !== webSocket) {
                            webSocket.close(1000, "stale")
                            return
                        }
                        // Send the broker ticket first. Admission has a short deadline after open.
                        if (accountRoom) {
                            if (ticket.isNullOrBlank() || app.account.currentToken() == null) {
                                webSocket.close(1008, "account room auth unavailable")
                                return
                            }
                            webSocket.send(JSONObject().put("type", "room-auth").put("ticket", ticket).toString())
                        } else {
                            sendCryptoHello(webSocket, to = null, reply = false)
                        }
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (sessionGen.get() != gen) return
                    scope.launch(rxDispatcher) { handleTextMessage(webSocket, gen, text) }
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    if (sessionGen.get() != gen) return
                    scope.launch(rxDispatcher) { handleBinaryMessage(webSocket, gen, bytes.toByteArray()) }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    handleDisconnect(gen, webSocket, null)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    handleDisconnect(gen, webSocket, t.message ?: t.javaClass.simpleName)
                }
            },
        )
        activeWs = ws
    }

    @Synchronized
    private fun handleDisconnect(gen: Int, ws: WebSocket?, errMsg: String?) {
        if (sessionGen.get() != gen || activeWs !== ws) return
        activeWs = null
        rtc.closeAll()
        peersMap.clear()
        sameMachinePeers.clear()
        clearIncoming()
        _state.value = _state.value.copy(wsConnected = false, peers = emptyMap(), error = errMsg, busyText = null)
        TransferNotification.refresh(app)

        val backoff = BACKOFF_MS[reconnectAttempt.coerceAtMost(BACKOFF_MS.lastIndex)]
        reconnectAttempt++
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(backoff)
            if (sessionGen.get() != gen) return@launch
            if (!accountRoom) {
                connectWs(gen, null)
                return@launch
            }
            // Fetch fresh admission before reconnecting, outside the room lock.
            val accountScope = app.account.syncScope
            val token = app.account.currentToken()
            val auth = token?.let { Native.accountTransferRoom(it) }?.let { runCatching { JSONObject(it) }.getOrNull() }
            synchronized(this@ScanDropClient) {
                if (sessionGen.get() != gen || app.account.syncScope !== accountScope || activeWs != null) return@launch
                if (auth == null || app.account.currentToken() != token || auth.optString("id") != activeRoomId ||
                    auth.optString("key").trimEnd('=') != activeKeyB64 || auth.optString("wsTicket").isBlank()) {
                    handleDisconnect(gen, null, app.getString(R.string.qr_account_room_unavailable))
                    return@launch
                }
                accountRelayAllowed = auth.optBoolean("relayAllowed", false)
                connectWs(gen, auth.optString("wsTicket"))
            }
        }
    }

    private fun sendCryptoHello(ws: WebSocket, to: String?, reply: Boolean) {
        val msg = JSONObject()
            .put("type", "crypto-hello")
            .put("e2ee", true)
            .put("keyFp", activeKeyFp)
            .put("machineTag", machineTag())
            .put("noRtc", false)
            .put("reply", reply)
        if (!to.isNullOrBlank()) msg.put("to", to)
        ws.send(msg.toString())
    }

    private fun sendRoomMessage(ws: WebSocket, raw: String): Boolean {
        val peers = peersMap.keys.filter { it != selfClientId && it !in sameMachinePeers }
        if (peers.isNotEmpty()) return peers.map { sendToPeer(ws, it, raw) }.any { it }
        return false
    }

    private fun sendPeerMessage(ws: WebSocket, peer: String, raw: String): Boolean {
        if (peer == selfClientId || peer in sameMachinePeers) return false
        if (rtc.isOpen(peer)) return rtc.sendText(peer, raw)
        if (JSONObject(raw).optString("type") in FILE_SIGNALS) return ws.send(raw)
        // Give ICE a short window; manual rooms and non-relay accounts never send payloads over WS.
        if (!accountRoom || !accountRelayAllowed) {
            val generation = sessionGen.get()
            val deadline = android.os.SystemClock.elapsedRealtime() + 12_000L
            while (android.os.SystemClock.elapsedRealtime() < deadline && sessionGen.get() == generation) {
                if (peer == selfClientId || peer in sameMachinePeers) return false
                if (rtc.isOpen(peer)) return rtc.sendText(peer, raw)
                Thread.sleep(100)
            }
            return false
        }
        return ws.send(raw)
    }

    private fun sendToPeer(ws: WebSocket, peer: String, raw: String): Boolean {
        if (peer == selfClientId || peer in sameMachinePeers) return false
        val addressed = runCatching { JSONObject(raw).put("to", peer).toString() }.getOrNull() ?: return false
        return if (rtc.isOpen(peer)) rtc.sendText(peer, addressed)
        else if ((accountRoom && accountRelayAllowed) || JSONObject(raw).optString("type") in FILE_SIGNALS) ws.send(addressed)
        else false
    }

    private fun handleTextMessage(ws: WebSocket, gen: Int, raw: String, directFrom: String? = null) {
        if (sessionGen.get() != gen || activeWs !== ws) return
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return
        if (directFrom != null) {
            if (!peersMap.containsKey(directFrom) || obj.optString("type") !in DIRECT_DATA_TYPES) return
            obj.put("from", directFrom)
        }
        if (obj.optString("to").let { it.isNotBlank() && it != selfClientId }) return
        val fromId = obj.optString("from")
        if (fromId == selfClientId || fromId in sameMachinePeers && obj.optString("type") != "crypto-hello") return
        when (obj.optString("type")) {
            "welcome", "peers", "peer-joined" -> {
                val kind = obj.optString("type")
                if (kind == "welcome") {
                    synchronized(this) {
                        if (sessionGen.get() != gen || activeWs !== ws) return
                        reconnectAttempt = 0
                        selfClientId = obj.optStringOrNull("clientId")
                        _state.value = _state.value.copy(wsConnected = true, error = null)
                    }
                }
                val newPeers = ArrayList<String>()
                if (kind == "welcome" || kind == "peers") {
                    val prev = peersMap.keys.toSet()
                    peersMap.clear()
                    val arr = obj.optJSONArray("peers")
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val p = arr.optJSONObject(i) ?: continue
                            val id = p.optString("clientId").takeIf { it.isNotBlank() } ?: continue
                            if (id == selfClientId || id in sameMachinePeers) continue
                            val dev = p.optString("device").ifBlank { app.getString(R.string.unknown_device) }
                            if (id !in prev) newPeers.add(id)
                            peersMap[id] = dev
                        }
                    }
                } else {
                    val id = obj.optString("clientId").takeIf { it.isNotBlank() }
                    if (id != null && id != selfClientId && id !in sameMachinePeers) {
                        val dev = obj.optString("device").ifBlank { app.getString(R.string.unknown_device) }
                        if (!peersMap.containsKey(id)) newPeers.add(id)
                        peersMap[id] = dev
                    }
                }
                for (pid in newPeers) {
                    sendCryptoHello(ws, to = pid, reply = false)
                    rtc.peerJoined(pid, selfClientId.orEmpty())
                }
                _state.value = _state.value.copy(peers = HashMap(peersMap))
                TransferNotification.refresh(app)
            }
            "peer-left" -> {
                val id = obj.optString("clientId")
                if (id.isNotBlank()) {
                    peersMap.remove(id)
                    sameMachinePeers.remove(id)
                    rtc.closePeer(id)
                    _state.value = _state.value.copy(peers = HashMap(peersMap))
                    TransferNotification.refresh(app)
                }
            }
            "crypto-hello" -> {
                val remoteE2ee = obj.optBoolean("e2ee", false)
                val remoteFp = obj.optString("keyFp", "")
                val isReply = obj.optBoolean("reply", false)
                val from = obj.optString("from", "")
                if (!remoteE2ee || (remoteFp.isNotEmpty() && remoteFp != activeKeyFp)) {
                    _state.value = _state.value.copy(error = app.getString(R.string.scandrop_key_mismatch))
                    sessionGen.incrementAndGet()
                    ws.close(1000, "key mismatch")
                    return
                }
                val ownTag = machineTag()
                if (from.isNotBlank() && ownTag.isNotEmpty() && obj.optString("machineTag") == ownTag) {
                    sameMachinePeers.add(from)
                    peersMap.remove(from)
                    rtc.closePeer(from)
                    _state.value = _state.value.copy(peers = HashMap(peersMap))
                    TransferNotification.refresh(app)
                }
                if (!isReply && from.isNotEmpty()) {
                    sendCryptoHello(ws, to = from, reply = true)
                }
            }
            "rtc-offer", "rtc-answer", "rtc-ice", "rtc-bye", "rtc-reprobe" -> rtc.handleSignal(obj, selfClientId.orEmpty())
            "text" -> {
                val payload = obj.optJSONObject("payload") ?: return
                val key = activeKey ?: return
                val plain = runCatching { ScanDropCrypto.decryptPayloadJson(key, payload) }.getOrNull() ?: return
                val text = String(plain, Charsets.UTF_8)
                if (text.isBlank()) return
                app.clipboard.write(text)
                val isUrl = TransferHistory.isPureUrl(text)
                TransferHistory.record(
                    kind = TransferHistory.Kind.TEXT,
                    outgoing = false,
                    title = app.getString(if (isUrl) R.string.transfer_hist_url else R.string.transfer_hist_text),
                    preview = text.replace('\n', ' ').take(120),
                    source = TransferHistory.Source.SCANDROP,
                    fullText = text,
                )
            }
            "file-accept", "file-decline" -> {
                val pending = waiting[obj.optString("transferId")] ?: return
                if (pending.first == obj.optString("from").ifBlank { directFrom.orEmpty() }) pending.second.complete(obj.optString("type") == "file-accept")
            }
            "file-chunk" -> {
                val id = obj.optString("transferId")
                val tr = incoming[id] ?: return
                if (tr.senderId != obj.optString("from").ifBlank { directFrom.orEmpty() }) return
                val frame = obj.optString("frame")
                if (frame.length > 512 * 1024) return
                val bytes = runCatching { ScanDropCrypto.decodeBase64Url(frame) }.getOrNull() ?: return
                if (runCatching { ScanDropCrypto.unpackChunkFrame(bytes).transferId }.getOrNull() == id) handleBinaryMessage(ws, gen, bytes, directFrom)
            }
            "file-start", "file-offer" -> {
                val tid = obj.optString("transferId").takeIf { it.isNotBlank() } ?: return
                val senderId = obj.optString("from").ifBlank { directFrom.orEmpty() }
                val existing = incoming[tid]
                if (existing != null) {
                    sendAck(ws, senderId.ifBlank { existing.senderId }, tid, -1, existing.nextContiguous - 1)
                    return
                }
                val encMeta = obj.optJSONObject("meta") ?: return
                val key = activeKey ?: return
                val metaBytes = runCatching { ScanDropCrypto.decryptPayloadJson(key, encMeta) }.getOrNull() ?: return
                val meta = runCatching { JSONObject(String(metaBytes, Charsets.UTF_8)) }.getOrNull() ?: return
                val ownTag = machineTag()
                if (ownTag.isNotEmpty() && meta.optString("senderMachine") == ownTag) return
                val name = ClipFiles.sanitizeFilename(meta.optString("name", "file"))
                val size = meta.optLong("size", 0L)
                val mime = meta.optString("mime").takeIf { it.isNotBlank() && it != "application/octet-stream" }
                    ?: ClipFiles.inferMimeType(name)
                val totalChunks = meta.optInt("totalChunks", 0)
                if (senderId.isBlank() || !peersMap.containsKey(senderId) || tid.length > 96 || size < 0 ||
                    totalChunks < 0 || totalChunks > MAX_TOTAL_CHUNKS ||
                    ((size == 0L) != (totalChunks == 0)) || pendingOffers.size >= 64) return
                val now = android.os.SystemClock.elapsedRealtime()
                pendingOffers.values.filter { now - it.createdAtMs >= OFFER_TTL_MS }.forEach { pendingOffers.remove(it.id, it) }
                pendingOffers.putIfAbsent(tid, FileInvitation(tid, senderId, name, size, mime, totalChunks))
                _state.value = _state.value.copy(offers = pendingOffers.values.toList())
            }
            "file-end" -> {
                val tid = obj.optString("transferId").takeIf { it.isNotBlank() } ?: return
                if (incoming[tid]?.senderId != obj.optString("from").ifBlank { directFrom.orEmpty() }) return
                val tr = incoming.remove(tid) ?: return
                try {
                    tr.out.flush()
                    tr.out.close()
                } catch (e: Exception) {
                    failIncoming(tr, e)
                    return
                }
                _state.value = _state.value.copy(busyText = null)
                if (tr.nextContiguous == tr.totalChunks && tr.oos.isEmpty() && tr.tempFile.length() == tr.size) {
                    val savedUri = runCatching { ClipFiles.saveStreamToDownloads(app, emptyList(), tr.name, tr.mime) { dst ->
                        tr.tempFile.inputStream().use { src -> src.copyTo(dst) }
                    } }.getOrNull()
                    tr.tempFile.delete()
                    if (savedUri != null) {
                        val isImg = tr.mime.startsWith("image/", ignoreCase = true) || ClipFiles.isImageFilename(tr.name)
                        val recordId = TransferHistory.record(
                            kind = if (isImg) TransferHistory.Kind.IMAGE else TransferHistory.Kind.FILE,
                            outgoing = false,
                            title = tr.name,
                            preview = buildList {
                                if (tr.size > 0L) add(TransferHistory.formatSize(tr.size))
                                add(app.getString(R.string.transfer_saved_in_downloads))
                            }.joinToString(" · "),
                            source = TransferHistory.Source.SCANDROP,
                            savedUri = savedUri.toString(),
                            mimeType = tr.mime,
                            sizeBytes = tr.size,
                        )
                        ClipFiles.postIncomingBanner(
                            recordId = recordId,
                            title = tr.name,
                            savedUri = savedUri.toString(),
                            mimeType = tr.mime,
                        )
                        ClipFiles.notifySavedFile(app, tr.name, savedUri, tr.mime)
                        mainHandler.post {
                            Toast.makeText(
                                app,
                                app.getString(R.string.transfer_received_saved, tr.name),
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    } else {
                        Log.w(TAG, "ScanDrop received file could not be saved: ${tr.name}")
                        _state.value = _state.value.copy(error = app.getString(R.string.scandrop_save_failed))
                    }
                    runCatching { tr.tempFile.delete() }
                } else {
                    Log.w(TAG, "ScanDrop incomplete file discarded: ${tr.name} (${tr.nextContiguous}/${tr.totalChunks})")
                    tr.tempFile.delete()
                }
            }
        }
    }

    private fun handleBinaryMessage(ws: WebSocket, gen: Int, bin: ByteArray, directFrom: String? = null) {
        if (sessionGen.get() != gen || activeWs !== ws) return
        val key = activeKey ?: return
        val frame = runCatching { ScanDropCrypto.unpackChunkFrame(bin) }.getOrNull() ?: return
        val tr = incoming[frame.transferId] ?: return
        if (!directFrom.isNullOrBlank() && tr.senderId != directFrom) return
        if (frame.chunkIndex !in 0 until tr.totalChunks) return
        val plain = runCatching { ScanDropCrypto.decryptBytes(key, frame.iv, frame.cipher) }.getOrNull() ?: return
        synchronized(tr) {
            if (frame.chunkIndex < tr.nextContiguous || tr.oos.containsKey(frame.chunkIndex)) return
            if (plain.size > 256 * 1024 || plain.size > tr.size - tr.receivedBytes) return
            if (frame.chunkIndex != tr.nextContiguous && tr.oos.size >= MAX_OOS_CHUNKS) return
            tr.receivedBytes += plain.size
            if (frame.chunkIndex == tr.nextContiguous) {
                try { tr.out.write(plain) } catch (e: Exception) {
                    failIncoming(tr, e)
                    return
                }
                tr.nextContiguous++
                while (true) {
                    val next = tr.oos.remove(tr.nextContiguous) ?: break
                    try { tr.out.write(next) } catch (e: Exception) {
                        failIncoming(tr, e)
                        return
                    }
                    tr.nextContiguous++
                }
            } else if (tr.oos.size < MAX_OOS_CHUNKS) {
                tr.oos[frame.chunkIndex] = plain
            }
            sendAck(ws, tr.senderId, tr.id, frame.chunkIndex, tr.nextContiguous - 1)
        }
    }

    private fun sendAck(ws: WebSocket, to: String, tid: String, receivedIdx: Int, contiguousIdx: Int) {
        val msg = JSONObject()
            .put("type", "file-ack")
            .put("transferId", tid)
            .put("receivedIndex", receivedIdx)
            .put("contiguousIndex", contiguousIdx)
        if (to.isNotBlank()) msg.put("to", to)
        sendToPeer(ws, to, msg.toString())
    }

    private fun rxTempDir(): File = File(app.cacheDir, "scandrop_rx").apply { mkdirs() }

    private fun failIncoming(tr: IncomingFile, error: Throwable) {
        incoming.remove(tr.id, tr)
        runCatching { tr.out.close() }
        runCatching { tr.tempFile.delete() }
        Log.w(TAG, "ScanDrop receive failed for ${tr.name}", error)
        _state.value = _state.value.copy(busyText = null, error = app.getString(R.string.scandrop_receive_failed))
    }

    private fun clearIncoming() {
        pendingOffers.clear()
        for ((_, pending) in waiting.values) pending.complete(false)
        waiting.clear()
        _state.value = _state.value.copy(offers = emptyList())
        for ((_, tr) in incoming) {
            runCatching { tr.out.close() }
            runCatching { tr.tempFile.delete() }
        }
        incoming.clear()
    }

    companion object {
        private val DIRECT_DATA_TYPES = setOf("file-offer", "file-start", "file-accept", "file-decline", "file-ack", "file-end", "file-chunk", "text")
        private val FILE_SIGNALS = setOf("file-offer", "file-accept", "file-decline", "file-end", "file-ack")
        private const val TAG = "ScanDropClient"
        private const val MAX_OOS_CHUNKS = 64
        private const val MAX_TOTAL_CHUNKS = 1_000_000
        private const val OFFER_TTL_MS = 5 * 60 * 1000L
        private const val OFFER_EXPIRY_SWEEP_MS = 15_000L
        private val BACKOFF_MS = longArrayOf(1000L, 2000L, 4000L, 8000L, 15000L)
    }
}
