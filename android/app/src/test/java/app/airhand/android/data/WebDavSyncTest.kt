package app.airhand.android.data

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebDavSyncTest {
    @Test
    fun remoteFileUrlJoinsBaseAndFilename() {
        assertEquals(
            "https://dav.example.com/dav/Airhand/airhand-sync.json",
            WebDavSync.remoteFileUrl("https://dav.example.com/dav/Airhand", "airhand-sync.json"),
        )
        assertEquals(
            "https://dav.example.com/dav/custom.json",
            WebDavSync.remoteFileUrl("https://dav.example.com/dav/custom.json", "airhand-sync.json"),
        )
    }

    @Test
    fun selectiveProfileReuseExcludesSelfAndIncludesPeerHost() {
        // A(Windows, 111111) 有 [B=222222, C=333333]；B(Android, 222222) 有 [A=111111, C=333333]。
        // C(Android, 333333) 选择仅同步 B 的连接列表时：自动排除自己 333333，并获得 A(111111) 和 B(222222)。
        val doc = JSONObject().put(
            "profiles",
            JSONObject()
                .put(
                    "android-b",
                    WebDavSync.buildLocalProfile(
                        profileId = "android-b",
                        deviceName = "Tab-B",
                        hostCode = "222222",
                        s = Settings(audio = false, muteHostAudio = true, autoShowKeyboard = false),
                        localDevices = listOf(
                            SavedDevice(code = "111111", hostName = "PC-A", lastUsed = 2000L),
                            SavedDevice(code = "333333", hostName = "Phone-C", lastUsed = 1900L),
                        ),
                        deletedDevices = emptyMap(),
                        nowMs = 3000L,
                    ),
                ),
        )

        val picked = WebDavSync.selectDevices(
            doc = doc,
            sourceProfile = "android-b",
            selfProfileId = "android-c",
            selfHostCode = "333333",
            localDevices = emptyList(),
            localDeleted = emptyMap(),
            mergeWithLocal = false,
            nowMs = 4000L,
        )
        val codes = picked.map { it.code }.toSet()
        assertEquals(setOf("111111", "222222"), codes)
        assertFalse("333333" in codes)

        // 仅同步设置、不改服务器时，服务器保持不变，设置从 B 复用
        val cur = Settings(server = "local.example.com:4433", audio = true, muteHostAudio = false, autoShowKeyboard = true)
        val updated = WebDavSync.applySettingsFromDoc(
            cur,
            doc,
            WebDavSync.Selection(sourceProfile = "android-b", syncDevices = false, syncServer = false, syncSettings = true),
        )
        assertEquals("local.example.com:4433", updated.server)
        assertFalse(updated.audio)
        assertTrue(updated.muteHostAudio)
        assertFalse(updated.autoShowKeyboard)
    }
}
