package app.airhand.android.core

import android.content.Context
import android.os.Build
import android.os.Environment
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.attribute.BasicFileAttributes

internal const val LOCAL_FS_CHUNK = 128 * 1024

/**
 * Shared local Android filesystem RPC handler used by both the dual-pane browser
 * and the encrypted ScanDrop room FS bridge (`\0YUNSHU_FS_V1\0`).
 */
internal object LocalFileSystem {
    private fun creationTimeMs(f: File): Long? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
        return runCatching {
            val attrs = Files.readAttributes(f.toPath(), BasicFileAttributes::class.java)
            val ms = attrs.creationTime().toMillis()
            if (ms > 0L) ms else null
        }.getOrNull()
    }

    fun handle(context: Context, req: JSONObject): JSONObject = when (req.optString("op")) {
        "roots" -> {
            val primary = Environment.getExternalStorageDirectory()
            val arr = JSONArray()
            arr.put(JSONObject().put("label", "内部存储").put("path", primary.absolutePath).put("kind", "drive"))
            runCatching {
                File("/storage").listFiles()?.forEach { vol ->
                    val nm = vol.name
                    if (nm !in setOf("self", "emulated", "enc_emulated") && vol.isDirectory && vol.listFiles() != null) {
                        arr.put(JSONObject().put("label", nm).put("path", vol.absolutePath).put("kind", "drive"))
                    }
                }
            }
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
            JSONObject()
                .put("kind", "roots")
                .put("roots", arr)
                .put("home", primary.absolutePath)
                .put("sep", "/")
        }
        "list" -> {
            val raw = req.optString("path").trim()
            if (raw.isEmpty()) {
                val roots = handle(context, JSONObject().put("op", "roots")).optJSONArray("roots") ?: JSONArray()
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
                JSONObject()
                    .put("kind", "listing")
                    .put("path", "")
                    .put("parent", JSONObject.NULL)
                    .put("entries", entries)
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
                    val sorted = children.sortedWith(
                        compareByDescending<File> { it.isDirectory }.thenBy { it.name.lowercase() },
                    )
                    val arr = JSONArray()
                    for (f in sorted.take(2000)) {
                        val ct = creationTimeMs(f)
                        arr.put(
                            JSONObject()
                                .put("name", f.name)
                                .put("path", f.absolutePath)
                                .put("isDir", f.isDirectory)
                                .put("size", if (f.isDirectory) 0L else f.length())
                                .put("mtime", f.lastModified())
                                .put("ctime", ct ?: JSONObject.NULL),
                        )
                    }
                    val primary = Environment.getExternalStorageDirectory().absolutePath
                    val parent = if (target.absolutePath == primary) "" else (target.parent ?: "")
                    JSONObject()
                        .put("kind", "listing")
                        .put("path", raw)
                        .put("parent", parent)
                        .put("entries", arr)
                }
            }
        }
        "read" -> {
            val p = File(req.optString("path"))
            val off = req.optLong("offset", 0L).coerceAtLeast(0L)
            val want = req.optInt("len", LOCAL_FS_CHUNK).coerceIn(1, LOCAL_FS_CHUNK)
            if (!p.isFile) {
                JSONObject().put("kind", "err").put("message", "not found")
            } else {
                val total = p.length()
                if (off >= total) {
                    JSONObject()
                        .put("kind", "data")
                        .put("data", "")
                        .put("offset", off)
                        .put("total", total)
                        .put("eof", true)
                } else {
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
            }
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
            val dir = File(req.optString("path"))
            if (dir.mkdirs() || dir.isDirectory) {
                JSONObject().put("kind", "ok").put("written", 0L)
            } else {
                JSONObject().put("kind", "err").put("message", "mkdir failed")
            }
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
