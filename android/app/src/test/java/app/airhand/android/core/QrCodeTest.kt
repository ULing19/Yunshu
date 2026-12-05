package app.airhand.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QrCodeTest {
    private val sampleFp = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

    @Test
    fun qrMatrixHasValidFinderAndSize() {
        val uri = QrInvite.formatDevice("123456", "654321", "My PC", "relay.example.com:4433", sampleFp)
        val m = QrCode.encodeMatrix(uri)
        assertTrue("QR matrix should be non-empty", m.isNotEmpty())
        val n = m.size
        assertTrue("QR size should satisfy 4*v+17", (n - 17) % 4 == 0)
        assertEquals(n, m[0].size)
        // Top-left 7x7 finder outer border must be dark
        for (i in 0..6) {
            assertTrue(m[0][i])
            assertTrue(m[6][i])
            assertTrue(m[i][0])
            assertTrue(m[i][6])
        }
    }

    @Test
    fun roundTripsAllFourInviteTypes() {
        val srvUri = QrInvite.formatServer("relay.example.com:4433", sampleFp, "Home")
        assertEquals(
            AirhandInvite.Server("relay.example.com:4433", sampleFp, "Home"),
            QrInvite.parse(srvUri),
        )

        val devUri = QrInvite.formatDevice("234567", "891011", "Work PC", "relay.example.com:4433", sampleFp)
        assertEquals(
            AirhandInvite.Device("234567", "891011", "Work PC", "relay.example.com:4433", sampleFp),
            QrInvite.parse(devUri),
        )

        val davUri = QrInvite.formatWebDav("https://dav.example.com/airhand/", "alice", "p@ss&1", "sync.json")
        assertEquals(
            AirhandInvite.WebDav("https://dav.example.com/airhand/", "alice", "p@ss&1", "sync.json"),
            QrInvite.parse(davUri),
        )

        val dropUri = QrInvite.formatScanDropServer("https://drop.example.com/")
        assertEquals(
            AirhandInvite.ScanDropServer("https://drop.example.com/"),
            QrInvite.parse(dropUri),
        )

        val room = QrInvite.parse("https://drop.example.com/?room=abcd1234#k=secret")
        assertNotNull(room)
        assertEquals(AirhandInvite.ScanDropRoom("https://drop.example.com/?room=abcd1234#k=secret", "abcd1234"), room)
    }
}
