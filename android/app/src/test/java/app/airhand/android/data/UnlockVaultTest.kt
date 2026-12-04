package app.airhand.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test
import javax.crypto.KeyGenerator

class UnlockVaultTest {
    private fun testKey() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    @Test
    fun encryptDecryptRoundtripAndBindsHostKeyAad() {
        val key = testKey()
        val code = "318555"
        val hostKey = "ab".repeat(32)
        val secret = "P@ssw0rd!2026"

        val blob = UnlockVaultCrypto.encrypt(key, code, hostKey, secret)
        val hex = UnlockVaultCrypto.toHex(blob)
        val parsed = UnlockVaultCrypto.fromHex(hex)!!

        // 相同控制码和主机公钥可正常解密
        assertEquals(secret, UnlockVaultCrypto.decrypt(key, code, hostKey, parsed))
        // 大小写不敏感的 hex hostKey 同样匹配
        assertEquals(secret, UnlockVaultCrypto.decrypt(key, code, hostKey.uppercase(), parsed))

        // 主机公钥变更（重装或中间人）必须拒绝解密
        val otherHostKey = "cd".repeat(32)
        assertNull(UnlockVaultCrypto.decrypt(key, code, otherHostKey, parsed))

        // 控制码不匹配必须拒绝解密
        assertNull(UnlockVaultCrypto.decrypt(key, "999999", hostKey, parsed))

        // 篡改密文任意字节必须拒绝解密
        val tampered = parsed.copyOf()
        tampered[tampered.lastIndex] = (tampered[tampered.lastIndex].toInt() xor 0x01).toByte()
        assertNull(UnlockVaultCrypto.decrypt(key, code, hostKey, tampered))

        // 每次加密使用不同随机 IV，密文不同
        val blob2 = UnlockVaultCrypto.encrypt(key, code, hostKey, secret)
        assertNotEquals(hex, UnlockVaultCrypto.toHex(blob2))
    }

    @Test
    fun rejectsMalformedHexAndShortBlobs() {
        val key = testKey()
        assertNull(UnlockVaultCrypto.fromHex(""))
        assertNull(UnlockVaultCrypto.fromHex("abc"))
        assertNull(UnlockVaultCrypto.fromHex("zz"))
        assertNull(UnlockVaultCrypto.decrypt(key, "318555", "ab".repeat(32), ByteArray(10)))
    }
}
