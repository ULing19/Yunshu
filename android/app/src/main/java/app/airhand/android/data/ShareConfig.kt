package app.airhand.android.data

import app.airhand.android.core.Preset
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.util.Base64

/**
 * 可安全分享给朋友的配置文本编解码（`airhand-cfg://v1/<base64url>`），与 Rust `airhand_link::share_cfg`
 * 保持 100% 字节级协议兼容。
 *
 * **Default-Deny 安全白名单**：
 * - 仅显式拾取公共可复用配置（服务器地址/公钥指纹、通用画质/音频/触控/悬浮球/小窗偏好）；
 * - 绝不读取或导出：`identity`（X25519 私钥）、`trustedFp`/`trustedServer`、本机 `deviceName`、
 *   已保存设备列表/控制码/配对凭据、WebDAV 账密/URL/路径、解锁密码等任何私密或控机字段；
 * - 导入时全量校验与钳制，任何乱码、截断、超长或非法版本均原子拒绝，绝不污染本地配置。
 */
object ShareConfig {
    const val PREFIX = "airhand-cfg://v1/"
    const val VERSION = 1
    const val MAX_LEN = 16 * 1024

    private val HEX_64 = Regex("^[0-9a-f]{64}$")
    private val VALID_PRESETS = Preset.entries.map { it.id }.toSet()
    private val VALID_TOUCH = TouchMode.entries.map { it.id }.toSet()

    data class SharedServer(val name: String, val addr: String, val fp: String)

    data class SharedPrefs(
        val preset: String? = null,
        val touchMode: String? = null,
        val audio: Boolean? = null,
        val muteHostAudio: Boolean? = null,
        val avSync: Boolean? = null,
        val autoRotate: Boolean? = null,
        val autoShowKeyboard: Boolean? = null,
        val floatingHandleAutoHide: Boolean? = null,
        val tabletAutoPip: Boolean? = null,
        val threeFingerDrag: Boolean? = null,
        val twoFingerSwipeNav: Boolean? = null,
        val trackpadSensitivity: Int? = null,
        val touchScrollSpeed: Int? = null,
        val dropOriginalQuality: Boolean? = null,
        val dropAutoPaste: Boolean? = null,
    ) {
        fun isEmpty(): Boolean =
            preset == null && touchMode == null && audio == null && muteHostAudio == null &&
                avSync == null && autoRotate == null && autoShowKeyboard == null &&
                floatingHandleAutoHide == null && tabletAutoPip == null &&
                threeFingerDrag == null && twoFingerSwipeNav == null &&
                trackpadSensitivity == null && touchScrollSpeed == null &&
                dropOriginalQuality == null && dropAutoPaste == null
    }

    data class Payload(
        val servers: List<SharedServer>,
        val activeServer: String?,
        val prefs: SharedPrefs?,
    )

    sealed interface Result {
        data class Ok(val payload: Payload) : Result
        data class Err(val message: String) : Result
    }

    /** 仅从白名单字段构造导出文本，绝不触碰任何私密字段 */
    fun exportFrom(s: Settings): String {
        val root = JSONObject().put("v", VERSION)
        val normAddr = normalizeAddr(s.server)
        val normFp = normalizeFp(s.fingerprint) ?: ""
        if (normAddr != null) {
            val arr = JSONArray().put(
                JSONObject()
                    .put("name", normAddr)
                    .put("addr", normAddr)
                    .put("fp", normFp),
            )
            root.put("servers", arr)
            root.put("activeServer", normAddr)
        }
        val prefs = JSONObject()
            .put("preset", s.preset)
            .put("touchMode", s.touchMode.id)
            .put("audio", s.audio)
            .put("muteHostAudio", s.muteHostAudio)
            .put("avSync", s.avSync)
            .put("autoRotate", s.autoRotate)
            .put("autoShowKeyboard", s.autoShowKeyboard)
            .put("floatingHandleAutoHide", s.floatingHandleAutoHide)
            .put("tabletAutoPip", s.tabletAutoPip)
            .put("threeFingerDrag", s.threeFingerDrag)
            .put("twoFingerSwipeNav", s.twoFingerSwipeNav)
            .put("trackpadSensitivity", s.trackpadSensitivity.coerceIn(50, 200))
            .put("touchScrollSpeed", s.touchScrollSpeed.coerceIn(25, 300))
            .put("dropOriginalQuality", s.dropOriginalQuality)
            .put("dropAutoPaste", s.dropAutoPaste)
        root.put("prefs", prefs)
        val encoded = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(root.toString().toByteArray(StandardCharsets.UTF_8))
        return PREFIX + encoded
    }

    /** 严格解码与校验；任何异常均返回 Result.Err，不产生副作用 */
    fun decode(raw: String): Result {
        val compact = raw.filterNot { it.isWhitespace() }
        if (compact.isEmpty()) return Result.Err("配置文本为空")
        if (compact.length > MAX_LEN) return Result.Err("配置文本过长")
        if (!compact.startsWith(PREFIX)) return Result.Err("格式无效（应以 $PREFIX 开头）")
        val b64 = compact.removePrefix(PREFIX)
        if (b64.isEmpty()) return Result.Err("配置内容为空")
        val bytes = try {
            Base64.getUrlDecoder().decode(b64)
        } catch (_: IllegalArgumentException) {
            return Result.Err("Base64URL 解码失败，文本可能被截断或损坏")
        }
        val root = try {
            JSONObject(String(bytes, StandardCharsets.UTF_8))
        } catch (_: Exception) {
            return Result.Err("JSON 解析失败，文本可能被截断或损坏")
        }
        val version = root.optInt("v", -1)
        if (version != VERSION) return Result.Err("不支持的配置版本：v$version")

        val servers = mutableListOf<SharedServer>()
        val seen = HashSet<String>()
        root.optJSONArray("servers")?.let { arr ->
            val cap = minOf(arr.length(), 32)
            for (i in 0 until cap) {
                val obj = arr.optJSONObject(i) ?: return Result.Err("服务器条目格式无效")
                val addr = normalizeAddr(obj.optString("addr", ""))
                    ?: return Result.Err("服务器地址无效")
                val fp = normalizeFp(obj.optString("fp", ""))
                    ?: return Result.Err("服务器证书指纹格式无效")
                val name = obj.optString("name", "")
                    .filterNot { it.isISOControl() }
                    .trim()
                    .take(64)
                    .ifEmpty { addr }
                if (seen.add(addr)) {
                    servers.add(SharedServer(name = name, addr = addr, fp = fp))
                }
            }
        }
        val activeServer = normalizeAddr(root.optString("activeServer", ""))
            ?.takeIf { a -> servers.any { it.addr == a } }
            ?: servers.firstOrNull()?.addr

        val prefsObj = root.optJSONObject("prefs")
        val prefs = if (prefsObj != null) {
            fun optBool(key: String): Boolean? =
                if (prefsObj.has(key) && prefsObj.get(key) is Boolean) prefsObj.getBoolean(key) else null

            fun optInt(key: String, min: Int, max: Int): Int? =
                if (prefsObj.has(key) && prefsObj.get(key) is Number) prefsObj.getInt(key).coerceIn(min, max) else null

            SharedPrefs(
                preset = prefsObj.optString("preset", "").trim().lowercase().takeIf { it in VALID_PRESETS },
                touchMode = prefsObj.optString("touchMode", "").trim().lowercase().takeIf { it in VALID_TOUCH },
                audio = optBool("audio"),
                muteHostAudio = optBool("muteHostAudio"),
                avSync = optBool("avSync"),
                autoRotate = optBool("autoRotate"),
                autoShowKeyboard = optBool("autoShowKeyboard"),
                floatingHandleAutoHide = optBool("floatingHandleAutoHide"),
                tabletAutoPip = optBool("tabletAutoPip"),
                threeFingerDrag = optBool("threeFingerDrag"),
                twoFingerSwipeNav = optBool("twoFingerSwipeNav"),
                trackpadSensitivity = optInt("trackpadSensitivity", 50, 200),
                touchScrollSpeed = optInt("touchScrollSpeed", 25, 300),
                dropOriginalQuality = optBool("dropOriginalQuality"),
                dropAutoPaste = optBool("dropAutoPaste"),
            ).takeUnless { it.isEmpty() }
        } else {
            null
        }

        if (servers.isEmpty() && prefs == null) {
            return Result.Err("配置文本中不包含可用设置")
        }
        return Result.Ok(Payload(servers = servers, activeServer = activeServer, prefs = prefs))
    }

    /** 将已校验的白名单载荷安全合并到本地 Settings（绝不覆盖 identity、WebDAV、deviceName 等私密字段） */
    fun applyTo(current: Settings, payload: Payload): Settings {
        var next = current
        val chosen = payload.activeServer?.let { a -> payload.servers.firstOrNull { it.addr == a } }
            ?: payload.servers.firstOrNull()
        if (chosen != null) {
            val serverChanged = chosen.addr != current.server.trim()
            next = next.copy(
                server = chosen.addr,
                fingerprint = chosen.fp,
                // 换了服务器或配置了固定指纹时清除旧的 TOFU 记录
                trustedServer = if (serverChanged || chosen.fp.isNotEmpty()) "" else current.trustedServer,
                trustedFp = if (serverChanged || chosen.fp.isNotEmpty()) "" else current.trustedFp,
            )
        }
        val p = payload.prefs
        if (p != null) {
            next = next.copy(
                preset = p.preset ?: next.preset,
                touchMode = p.touchMode?.let { id -> TouchMode.entries.firstOrNull { it.id == id } } ?: next.touchMode,
                audio = p.audio ?: next.audio,
                muteHostAudio = p.muteHostAudio ?: next.muteHostAudio,
                avSync = p.avSync ?: next.avSync,
                autoRotate = p.autoRotate ?: next.autoRotate,
                autoShowKeyboard = p.autoShowKeyboard ?: next.autoShowKeyboard,
                floatingHandleAutoHide = p.floatingHandleAutoHide ?: next.floatingHandleAutoHide,
                tabletAutoPip = p.tabletAutoPip ?: next.tabletAutoPip,
                threeFingerDrag = p.threeFingerDrag ?: next.threeFingerDrag,
                twoFingerSwipeNav = p.twoFingerSwipeNav ?: next.twoFingerSwipeNav,
                trackpadSensitivity = p.trackpadSensitivity ?: next.trackpadSensitivity,
                touchScrollSpeed = p.touchScrollSpeed ?: next.touchScrollSpeed,
                dropOriginalQuality = p.dropOriginalQuality ?: next.dropOriginalQuality,
                dropAutoPaste = p.dropAutoPaste ?: next.dropAutoPaste,
            )
        }
        return next
    }

    private fun normalizeAddr(raw: String): String? {
        val s = raw.trim()
        if (s.isEmpty() || s.length > 260) return null
        if (s.any { it.isWhitespace() || it.isISOControl() || it == '@' || it == '/' || it == '?' || it == '#' }) {
            return null
        }
        val idx = s.lastIndexOf(':')
        if (idx <= 0 || idx == s.lastIndex) return null
        val host = s.substring(0, idx)
        if (host.startsWith('[') != host.endsWith(']')) return null
        if (!host.startsWith('[') && host.contains(':')) return null
        val port = s.substring(idx + 1).toIntOrNull() ?: return null
        if (port !in 1..65535) return null
        return "${host.lowercase()}:$port"
    }

    private fun normalizeFp(raw: String): String? {
        val clean = raw.filterNot { it == ':' || it.isWhitespace() }.lowercase()
        if (clean.isEmpty()) return ""
        return clean.takeIf { HEX_64.matches(it) }
    }
}
