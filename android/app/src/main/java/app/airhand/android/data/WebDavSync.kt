package app.airhand.android.data

import android.os.Build
import android.util.Base64
import android.util.Log
import app.airhand.android.AirhandApp
import app.airhand.android.core.UpdateChannel
import app.airhand.android.core.optStringOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom

/**
 * WebDAV 跨端多档案备份、选择性复用与自动同步（与桌面端 `client/src-tauri/src/webdav.rs` 共用 schemaVersion=2）。
 *
 * * 远端存储单一 JSON 文件（默认 `airhand-sync.json`），兼容坚果云、Nextcloud、Alist、群晖、Caddy/Nginx 等；
 * * 每台设备以稳定 `profileId` 独立保存自己的配置与连接列表，互不覆盖；
 * * 恢复或同步时可自由选择来源档案（`__all__` 全部设备汇总 / 指定某台 Windows 或 Android 设备），
 *   并按需勾选：`syncDevices`（被控端连接列表）、`syncServer`（中转服务器与指纹）、`syncSettings`（通用与平台偏好）；
 * * 从其他设备复用连接列表时自动排除本机自身控制码，并将来源设备自身控制码一并纳入候选，实现 A/B/C 互连复用。
 */
object WebDavSync {
    private const val TAG = "airhand"
    const val SCHEMA_VERSION = 2
    const val DEFAULT_REMOTE_FILE = "airhand-sync.json"
    const val SOURCE_ALL = "__all__"
    private const val TIMEOUT_MS = 15_000

    data class Selection(
        val sourceProfile: String = SOURCE_ALL,
        val syncDevices: Boolean = true,
        val syncServer: Boolean = true,
        val syncSettings: Boolean = true,
    )

    data class ProfileSummary(
        val profileId: String,
        val deviceName: String,
        val platform: String,
        val hostCode: String?,
        val deviceCount: Int,
        val updatedAt: Long,
        val isSelf: Boolean,
    )

    data class SyncResult(
        val ok: Boolean,
        val message: String,
        val syncedAt: Long = System.currentTimeMillis(),
        val profiles: List<ProfileSummary> = emptyList(),
        val appliedDevices: Int? = null,
    )

    fun generateProfileId(deviceName: String): String {
        val clean = deviceName.filter { it.isLetterOrDigit() }.take(16).lowercase().ifEmpty { "device" }
        val bytes = ByteArray(3).also { SecureRandom().nextBytes(it) }
        val suffix = bytes.joinToString("") { "%02x".format(it) }
        return "android-$clean-$suffix"
    }

    fun ensureProfileId(app: AirhandApp): String {
        val existing = app.settings.value.webdavProfileId.trim()
        if (existing.isNotEmpty()) return existing
        val id = generateProfileId(app.settings.deviceName())
        app.settings.update { it.copy(webdavProfileId = id) }
        return id
    }

    fun remoteFileUrl(baseUrl: String, remoteFile: String): String {
        val base = baseUrl.trim()
        require(base.startsWith("http://") || base.startsWith("https://")) {
            "WebDAV URL must start with http:// or https://"
        }
        if (base.lowercase().endsWith(".json")) return base
        val file = remoteFile.trim().trimStart('/').ifEmpty { DEFAULT_REMOTE_FILE }
        return "${base.trimEnd('/')}/$file"
    }

    private fun parentCollectionUrl(fileUrl: String): String? {
        val idx = fileUrl.lastIndexOf('/')
        val schemeEnd = fileUrl.indexOf("://").takeIf { it >= 0 }?.plus(3) ?: return null
        if (idx <= schemeEnd) return null
        return fileUrl.substring(0, idx + 1)
    }

    private fun authHeader(user: String, pass: String): String? {
        if (user.isEmpty() && pass.isEmpty()) return null
        val token = Base64.encodeToString("$user:$pass".toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        return "Basic $token"
    }

    private fun openConn(urlStr: String, method: String, user: String, pass: String): HttpURLConnection {
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = TIMEOUT_MS
        conn.readTimeout = TIMEOUT_MS
        conn.instanceFollowRedirects = true
        authHeader(user, pass)?.let { conn.setRequestProperty("Authorization", it) }
        return conn
    }

    private fun readBody(conn: HttpURLConnection): String {
        val stream = runCatching { conn.inputStream }.getOrElse { conn.errorStream } ?: return ""
        return BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
    }

    fun testConnection(s: Settings): Result<List<ProfileSummary>> = runCatching {
        val fileUrl = remoteFileUrl(s.webdavUrl, s.webdavRemoteFile)
        val conn = openConn(fileUrl, "GET", s.webdavUser, s.webdavPassword)
        try {
            when (val code = conn.responseCode) {
                200 -> {
                    val doc = JSONObject(readBody(conn))
                    listProfiles(doc, s.webdavProfileId)
                }
                404 -> {
                    parentCollectionUrl(fileUrl)?.let { parent ->
                        val opt = openConn(parent, "OPTIONS", s.webdavUser, s.webdavPassword)
                        try {
                            val st = opt.responseCode
                            if (st == 401 || st == 403) error("HTTP $st")
                        } finally {
                            opt.disconnect()
                        }
                    }
                    emptyList()
                }
                401, 403 -> error("HTTP $code")
                else -> error("HTTP $code")
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun downloadDoc(s: Settings): JSONObject? {
        val fileUrl = remoteFileUrl(s.webdavUrl, s.webdavRemoteFile)
        val conn = openConn(fileUrl, "GET", s.webdavUser, s.webdavPassword)
        try {
            return when (val code = conn.responseCode) {
                200 -> JSONObject(readBody(conn))
                404 -> null
                401, 403 -> error("WebDAV auth failed (HTTP $code)")
                else -> error("WebDAV GET failed (HTTP $code)")
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun uploadDoc(s: Settings, doc: JSONObject) {
        val fileUrl = remoteFileUrl(s.webdavUrl, s.webdavRemoteFile)
        val payload = doc.toString(2).toByteArray(Charsets.UTF_8)

        fun doPut(): Int {
            val conn = openConn(fileUrl, "PUT", s.webdavUser, s.webdavPassword)
            try {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.setFixedLengthStreamingMode(payload.size)
                conn.outputStream.use { it.write(payload) }
                return conn.responseCode
            } finally {
                conn.disconnect()
            }
        }

        var status = doPut()
        if (status == 404 || status == 409) {
            parentCollectionUrl(fileUrl)?.let { parent ->
                runCatching {
                    val mk = openConn(parent, "MKCOL", s.webdavUser, s.webdavPassword)
                    try {
                        mk.responseCode
                    } finally {
                        mk.disconnect()
                    }
                }
                status = doPut()
            }
        }
        if (status !in 200..299) {
            error("WebDAV PUT failed (HTTP $status)")
        }
    }

    fun listProfiles(doc: JSONObject, selfProfileId: String): List<ProfileSummary> {
        val profiles = doc.optJSONObject("profiles") ?: return emptyList()
        val out = ArrayList<ProfileSummary>()
        val keys = profiles.keys()
        while (keys.hasNext()) {
            val id = keys.next()
            val p = profiles.optJSONObject(id) ?: continue
            val pid = p.optString("profileId", id).ifBlank { id }
            out += ProfileSummary(
                profileId = pid,
                deviceName = p.optString("deviceName", pid).ifBlank { pid },
                platform = p.optString("platform", "unknown"),
                hostCode = p.optStringOrNull("hostCode"),
                deviceCount = p.optJSONArray("devices")?.length() ?: 0,
                updatedAt = p.optLong("updatedAt", 0L),
                isSelf = pid == selfProfileId,
            )
        }
        return out.sortedByDescending { it.updatedAt }
    }

    fun buildLocalProfile(
        profileId: String,
        deviceName: String,
        hostCode: String?,
        s: Settings,
        localDevices: List<SavedDevice>,
        deletedDevices: Map<String, Long>,
        nowMs: Long = System.currentTimeMillis(),
    ): JSONObject {
        val serverObj = JSONObject()
            .put("server", s.server)
            .put("fingerprint", s.fingerprint)
            .put("trustedServer", s.trustedServer)
            .put("trustedFp", s.trustedFp)

        val sharedObj = JSONObject()
            .put("preset", s.preset)
            .put("codec", s.codec)
            .put("audio", s.audio)
            .put("muteHostAudio", s.muteHostAudio)
            .put("avSync", s.avSync)
            .put("hdr", s.hdr)
            .put("adaptiveResolution", s.adaptiveResolution)
            .put("autoPrivacy", s.autoPrivacy)
            .put("showStats", s.showStats)
            .put("localCursor", s.localCursor)

        val androidObj = JSONObject()
            .put("touchMode", s.touchMode.id)
            .put("tvScale", s.tvScale.id)
            .put("phoneScale", s.phoneScale.id)
            .put("navKeys", s.navKeys)
            .put("autoRotate", s.autoRotate)
            .put("reverseWheel", s.reverseWheel)
            .put("wheelSpeed", s.wheelSpeed)
            .put("wheelMode", s.wheelMode.id)
            .put("smoothWheel", s.smoothWheel)
            .put("touchScrollSpeed", s.touchScrollSpeed)
            .put("touchScrollFling", s.touchScrollFling)
            .put("capturePhysicalEsc", s.capturePhysicalEsc)
            .put("keyRemaps", JSONArray(s.keyRemaps.map { it.toJson() }))
            .put("threeFingerDrag", s.threeFingerDrag)
            .put("pinchRemoteZoom", s.pinchRemoteZoom)
            .put("trackpadSensitivity", s.trackpadSensitivity)
            .put("externalPointerToRemote", s.externalPointerToRemote)
            .put("externalKeyboardToRemote", s.externalKeyboardToRemote)
            .put("autoShowKeyboard", s.autoShowKeyboard)
            .put("dropOriginalQuality", s.dropOriginalQuality)
            .put("dropAutoPaste", s.dropAutoPaste)
            .put("updateChannel", s.updateChannel.id)
            .put("checkUpdates", s.checkUpdates)

        val devArr = JSONArray()
        for (d in localDevices) {
            devArr.put(
                JSONObject()
                    .put("code", d.code)
                    .put("alias", d.alias ?: JSONObject.NULL)
                    .put("name", d.hostName)
                    .put("os", d.hostOs)
                    .put("hostKey", d.hostKey ?: JSONObject.NULL)
                    .put("lastUsed", d.lastUsed)
                    .put("swapCtrlCommand", d.swapCtrlCommand)
                    .put("autoUnlock", d.autoUnlock)
                    .put("unlockAutoSubmit", d.unlockAutoSubmit)
                    .put("unlockMethod", d.unlockMethod.wire),
            )
        }

        val delObj = JSONObject()
        deletedDevices.forEach { (k, v) -> delObj.put(k, v) }

        return JSONObject()
            .put("profileId", profileId)
            .put("deviceName", deviceName)
            .put("platform", "android")
            .put("hostCode", hostCode ?: JSONObject.NULL)
            .put("hostOs", "Android ${Build.VERSION.RELEASE ?: ""}".trim())
            .put("updatedAt", nowMs)
            .put("server", serverObj)
            .put("shared", sharedObj)
            .put("android", androidObj)
            .put("devices", devArr)
            .put("deletedDevices", delObj)
    }

    private fun isValidCode(code: String): Boolean =
        code.length == 6 && code.all { it in '0'..'9' } && !code.startsWith('0')

    /**
     * 从远端文档按所选来源档案提取设备列表，自动排除本机自身控制码、纳入来源设备控制码并保留本地 `resume` 凭证。
     */
    fun selectDevices(
        doc: JSONObject,
        sourceProfile: String,
        selfProfileId: String,
        selfHostCode: String?,
        localDevices: List<SavedDevice>,
        localDeleted: Map<String, Long>,
        mergeWithLocal: Boolean,
        nowMs: Long = System.currentTimeMillis(),
    ): List<SavedDevice> {
        val profilesObj = doc.optJSONObject("profiles") ?: return localDevices
        val localMap = localDevices.associateBy { it.code }
        val selected = ArrayList<JSONObject>()
        if (sourceProfile == SOURCE_ALL) {
            val keys = profilesObj.keys()
            while (keys.hasNext()) {
                profilesObj.optJSONObject(keys.next())?.let { selected += it }
            }
        } else {
            val direct = profilesObj.optJSONObject(sourceProfile)
                ?: doc.optStringOrNull("latestProfileId")?.let { profilesObj.optJSONObject(it) }
            if (direct != null) {
                selected += direct
            } else {
                val keys = profilesObj.keys()
                while (keys.hasNext()) {
                    profilesObj.optJSONObject(keys.next())?.let { selected += it }
                }
            }
        }

        val allDeleted = HashMap<String, Long>()
        if (mergeWithLocal) allDeleted.putAll(localDeleted)

        val candidates = HashMap<String, SavedDevice>()
        fun putCandidate(cand: SavedDevice) {
            if (!isValidCode(cand.code) || cand.code == selfHostCode) return
            val existing = candidates[cand.code]
            if (existing == null) {
                candidates[cand.code] = cand
            } else if (cand.lastUsed > existing.lastUsed) {
                candidates[cand.code] = cand.copy(
                    alias = cand.alias ?: existing.alias,
                    hostKey = cand.hostKey ?: existing.hostKey,
                    hostName = cand.hostName.ifBlank { existing.hostName },
                    hostOs = cand.hostOs.ifBlank { existing.hostOs },
                )
            } else {
                candidates[cand.code] = existing.copy(
                    alias = existing.alias ?: cand.alias,
                    hostKey = existing.hostKey ?: cand.hostKey,
                    hostName = existing.hostName.ifBlank { cand.hostName },
                    hostOs = existing.hostOs.ifBlank { cand.hostOs },
                )
            }
        }

        for (prof in selected) {
            prof.optJSONObject("deletedDevices")?.let { del ->
                val dk = del.keys()
                while (dk.hasNext()) {
                    val code = dk.next()
                    val ts = del.optLong(code, 0L)
                    allDeleted[code] = maxOf(allDeleted[code] ?: 0L, ts)
                }
            }
            val arr = prof.optJSONArray("devices")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val code = o.optString("code", "").trim()
                    if (!isValidCode(code)) continue
                    putCandidate(
                        SavedDevice(
                            code = code,
                            alias = o.optStringOrNull("alias"),
                            hostName = o.optString("name", o.optString("hostName", "")),
                            hostOs = o.optString("os", o.optString("hostOs", "")),
                            resume = localMap[code]?.resume,
                            lastUsed = o.optLong("lastUsed", 0L),
                            hostKey = o.optStringOrNull("hostKey") ?: localMap[code]?.hostKey,
                            swapCtrlCommand = o.optBoolean("swapCtrlCommand", localMap[code]?.swapCtrlCommand ?: false),
                            autoUnlock = o.optBoolean("autoUnlock", localMap[code]?.autoUnlock ?: false),
                            unlockAutoSubmit = o.optBoolean("unlockAutoSubmit", localMap[code]?.unlockAutoSubmit ?: true),
                            unlockMethod = o.optStringOrNull("unlockMethod")?.let { UnlockMethod.of(it) }
                                ?: localMap[code]?.unlockMethod
                                ?: UnlockMethod.AUTO,
                        ),
                    )
                }
            }
            val pid = prof.optString("profileId", "")
            val hc = prof.optStringOrNull("hostCode")
            if (pid != selfProfileId && hc != null && isValidCode(hc) && hc != selfHostCode) {
                putCandidate(
                    SavedDevice(
                        code = hc,
                        alias = localMap[hc]?.alias,
                        hostName = prof.optString("deviceName", ""),
                        hostOs = prof.optString("hostOs", ""),
                        resume = localMap[hc]?.resume,
                        lastUsed = minOf(prof.optLong("updatedAt", 0L), nowMs),
                        hostKey = localMap[hc]?.hostKey,
                    ),
                )
            }
        }

        val out = HashMap<String, SavedDevice>()
        if (mergeWithLocal) {
            for (d in localDevices) {
                if (d.code == selfHostCode) continue
                val delTs = allDeleted[d.code]
                if (delTs != null && delTs > d.lastUsed) continue
                out[d.code] = d
            }
        }

        for ((code, remote) in candidates) {
            if (mergeWithLocal) {
                val delTs = allDeleted[code]
                if (delTs != null && delTs > remote.lastUsed) continue
            }
            val cur = out[code]
            out[code] = if (cur == null) {
                remote
            } else if (remote.lastUsed >= cur.lastUsed) {
                remote.copy(
                    resume = cur.resume,
                    alias = remote.alias ?: cur.alias,
                    hostKey = remote.hostKey ?: cur.hostKey,
                )
            } else {
                cur.copy(
                    alias = cur.alias ?: remote.alias,
                    hostKey = cur.hostKey ?: remote.hostKey,
                )
            }
        }

        return out.values.sortedByDescending { it.lastUsed }.take(DeviceStore.MAX)
    }

    /** 按勾选范围把远端档案中的服务器与配置合并到本地 Settings（保留本地 WebDAV 凭据、identity 等私密字段） */
    fun applySettingsFromDoc(
        current: Settings,
        doc: JSONObject,
        selection: Selection,
    ): Settings {
        val profilesObj = doc.optJSONObject("profiles") ?: return current
        fun pickProfile(): JSONObject? {
            if (selection.sourceProfile != SOURCE_ALL) {
                return profilesObj.optJSONObject(selection.sourceProfile)
            }
            doc.optStringOrNull("latestProfileId")?.let { profilesObj.optJSONObject(it) }?.let { return it }
            var best: JSONObject? = null
            var bestTs = Long.MIN_VALUE
            val keys = profilesObj.keys()
            while (keys.hasNext()) {
                val p = profilesObj.optJSONObject(keys.next()) ?: continue
                val ts = p.optLong("updatedAt", 0L)
                if (ts > bestTs) {
                    bestTs = ts
                    best = p
                }
            }
            return best
        }

        fun pickLatestWith(field: String): JSONObject? {
            var best: JSONObject? = null
            var bestTs = Long.MIN_VALUE
            val keys = profilesObj.keys()
            while (keys.hasNext()) {
                val p = profilesObj.optJSONObject(keys.next()) ?: continue
                val sub = p.optJSONObject(field) ?: continue
                val ts = p.optLong("updatedAt", 0L)
                if (ts > bestTs) {
                    bestTs = ts
                    best = sub
                }
            }
            return best
        }

        val primary = pickProfile()
        var next = current

        if (selection.syncServer) {
            val srv = primary?.optJSONObject("server") ?: pickLatestWith("server")
            if (srv != null) {
                val addr = srv.optString("server", "").trim()
                val fp = srv.optString("fingerprint", "").trim()
                val tsrv = srv.optString("trustedServer", "").trim()
                val tfp = srv.optString("trustedFp", "").trim()
                if (addr.isNotEmpty()) {
                    next = next.copy(
                        server = addr,
                        fingerprint = fp,
                        trustedServer = tsrv,
                        trustedFp = tfp,
                    )
                }
            }
        }

        if (selection.syncSettings) {
            val shared = primary?.optJSONObject("shared") ?: pickLatestWith("shared")
            if (shared != null) {
                next = next.copy(
                    preset = shared.optString("preset", next.preset).ifBlank { next.preset },
                    codec = shared.optString("codec", next.codec),
                    audio = shared.optBoolean("audio", next.audio),
                    muteHostAudio = shared.optBoolean("muteHostAudio", next.muteHostAudio),
                    avSync = shared.optBoolean("avSync", next.avSync),
                    hdr = shared.optBoolean("hdr", next.hdr),
                    adaptiveResolution = shared.optBoolean("adaptiveResolution", next.adaptiveResolution),
                    autoPrivacy = shared.optBoolean("autoPrivacy", next.autoPrivacy),
                    showStats = shared.optBoolean("showStats", next.showStats),
                    localCursor = shared.optBoolean("localCursor", next.localCursor),
                )
            }
            val android = primary?.optJSONObject("android")
                ?: if (selection.sourceProfile == SOURCE_ALL) pickLatestWith("android") else null
            if (android != null) {
                val remapsArr = android.optJSONArray("keyRemaps")
                val remaps = if (remapsArr != null) {
                    (0 until remapsArr.length()).mapNotNull { i ->
                        remapsArr.optJSONObject(i)?.let { KeyRemapRule.parse(it) }
                    }
                } else next.keyRemaps
                next = next.copy(
                    touchMode = TouchMode.of(android.optStringOrNull("touchMode") ?: next.touchMode.id),
                    tvScale = ScaleMode.of(android.optStringOrNull("tvScale") ?: next.tvScale.id),
                    phoneScale = ScaleMode.of(android.optStringOrNull("phoneScale") ?: next.phoneScale.id),
                    navKeys = android.optBoolean("navKeys", next.navKeys),
                    autoRotate = android.optBoolean("autoRotate", next.autoRotate),
                    reverseWheel = android.optBoolean("reverseWheel", next.reverseWheel),
                    wheelSpeed = android.optInt("wheelSpeed", next.wheelSpeed)
                        .takeIf { it in Settings.WHEEL_SPEED_MIN..Settings.WHEEL_SPEED_MAX } ?: next.wheelSpeed,
                    wheelMode = WheelMode.of(android.optStringOrNull("wheelMode") ?: next.wheelMode.id),
                    smoothWheel = android.optBoolean("smoothWheel", next.smoothWheel),
                    touchScrollSpeed = android.optInt("touchScrollSpeed", next.touchScrollSpeed)
                        .takeIf { it in Settings.TOUCH_SCROLL_MIN..Settings.TOUCH_SCROLL_MAX } ?: next.touchScrollSpeed,
                    touchScrollFling = android.optBoolean("touchScrollFling", next.touchScrollFling),
                    capturePhysicalEsc = android.optBoolean("capturePhysicalEsc", next.capturePhysicalEsc),
                    keyRemaps = remaps,
                    threeFingerDrag = android.optBoolean("threeFingerDrag", next.threeFingerDrag),
                    pinchRemoteZoom = android.optBoolean("pinchRemoteZoom", next.pinchRemoteZoom),
                    trackpadSensitivity = android.optInt("trackpadSensitivity", next.trackpadSensitivity)
                        .takeIf { it in Settings.TRACKPAD_SENS_MIN..Settings.TRACKPAD_SENS_MAX } ?: next.trackpadSensitivity,
                    externalPointerToRemote = android.optBoolean("externalPointerToRemote", next.externalPointerToRemote),
                    externalKeyboardToRemote = android.optBoolean("externalKeyboardToRemote", next.externalKeyboardToRemote),
                    autoShowKeyboard = android.optBoolean("autoShowKeyboard", next.autoShowKeyboard),
                    dropOriginalQuality = android.optBoolean("dropOriginalQuality", next.dropOriginalQuality),
                    dropAutoPaste = android.optBoolean("dropAutoPaste", next.dropAutoPaste),
                    updateChannel = UpdateChannel.of(android.optStringOrNull("updateChannel") ?: next.updateChannel.id),
                    checkUpdates = android.optBoolean("checkUpdates", next.checkUpdates),
                )
            }
        }
        return next
    }

    /** 备份本机档案到 WebDAV（不覆盖其它设备档案） */
    fun backup(app: AirhandApp): Result<SyncResult> = runCatching {
        val pid = ensureProfileId(app)
        val s = app.settings.value
        val doc = downloadDoc(s) ?: JSONObject()
        val profiles = doc.optJSONObject("profiles") ?: JSONObject().also { doc.put("profiles", it) }
        val now = System.currentTimeMillis()
        val hostCode = app.hostCodes.load()?.code?.let { "%06d".format(it) }
        val localProf = buildLocalProfile(
            profileId = pid,
            deviceName = app.settings.deviceName(),
            hostCode = hostCode,
            s = s,
            localDevices = app.devices.flow.value,
            deletedDevices = app.devices.deletedMap(),
            nowMs = now,
        )
        profiles.put(pid, localProf)
        doc.put("schemaVersion", SCHEMA_VERSION)
        doc.put("updatedAt", now)
        doc.put("latestProfileId", pid)
        uploadDoc(s, doc)
        app.settings.update { it.copy(webdavLastSyncAt = now) }
        SyncResult(ok = true, message = "backup_ok", syncedAt = now, profiles = listProfiles(doc, pid))
    }

    /** 恢复（覆盖）或智能合并同步 */
    fun pullOrSync(
        app: AirhandApp,
        selection: Selection,
        uploadAfterMerge: Boolean,
    ): Result<SyncResult> = runCatching {
        val pid = ensureProfileId(app)
        val s = app.settings.value
        val existingDoc = downloadDoc(s)
        if (existingDoc == null) {
            if (uploadAfterMerge) return backup(app)
            error("no backup found on WebDAV server")
        }
        val now = System.currentTimeMillis()
        val hostCode = app.hostCodes.load()?.code?.let { "%06d".format(it) }
        var appliedCount: Int? = null
        if (selection.syncDevices) {
            val merged = selectDevices(
                doc = existingDoc,
                sourceProfile = selection.sourceProfile,
                selfProfileId = pid,
                selfHostCode = hostCode,
                localDevices = app.devices.flow.value,
                localDeleted = app.devices.deletedMap(),
                mergeWithLocal = uploadAfterMerge,
                nowMs = now,
            )
            app.devices.replaceAll(merged)
            appliedCount = merged.size
        }
        if (selection.syncServer || selection.syncSettings) {
            app.updateSettings(skipAutoSync = true) { cur ->
                applySettingsFromDoc(cur, existingDoc, selection)
            }
        }
        if (uploadAfterMerge) {
            val profiles = existingDoc.optJSONObject("profiles") ?: JSONObject().also { existingDoc.put("profiles", it) }
            val latest = app.settings.value
            val localProf = buildLocalProfile(
                profileId = pid,
                deviceName = app.settings.deviceName(),
                hostCode = hostCode,
                s = latest,
                localDevices = app.devices.flow.value,
                deletedDevices = app.devices.deletedMap(),
                nowMs = now,
            )
            profiles.put(pid, localProf)
            existingDoc.put("schemaVersion", SCHEMA_VERSION)
            existingDoc.put("updatedAt", now)
            existingDoc.put("latestProfileId", pid)
            uploadDoc(latest, existingDoc)
        }
        app.settings.update { it.copy(webdavLastSyncAt = now) }
        SyncResult(
            ok = true,
            message = if (uploadAfterMerge) "sync_ok" else "restore_ok",
            syncedAt = now,
            profiles = listProfiles(existingDoc, pid),
            appliedDevices = appliedCount,
        )
    }.onFailure {
        Log.w(TAG, "WebDAV sync failed: $it")
    }
}
