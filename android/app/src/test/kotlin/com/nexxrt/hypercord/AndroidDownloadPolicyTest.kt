package com.nexxrt.hypercord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class AndroidDownloadPolicyTest {
    @Test
    fun capabilityTokensAreUnpredictableFormatBoundAndComparedExactly() {
        val first = AndroidDownloadPolicy.newCapabilityToken()
        val second = AndroidDownloadPolicy.newCapabilityToken()
        assertEquals(64, first.length)
        assertTrue(first.all { it in "0123456789abcdef" })
        assertTrue(second.all { it in "0123456789abcdef" })
        assertTrue(first != second)
        assertTrue(AndroidDownloadPolicy.matchesCapabilityToken(first, first))
        assertFalse(AndroidDownloadPolicy.matchesCapabilityToken(first, second))
        assertFalse(AndroidDownloadPolicy.matchesCapabilityToken(first, null))
        assertFalse(AndroidDownloadPolicy.matchesCapabilityToken(first, "x".repeat(64)))
        assertFalse(AndroidDownloadPolicy.matchesCapabilityToken(first, first.dropLast(1)))
    }

    @Test
    fun acceptsCanonicalBase64WithinTheDownloadLimit() {
        assertEquals(1, AndroidDownloadPolicy.decodedBase64Size("AQ=="))
        assertEquals(2, AndroidDownloadPolicy.decodedBase64Size("AQI="))
        assertEquals(3, AndroidDownloadPolicy.decodedBase64Size("AQID"))
        val maxEncoded = Base64.getEncoder().encodeToString(ByteArray(AndroidDownloadPolicy.MAX_BYTES))
        assertEquals(AndroidDownloadPolicy.MAX_BYTES, AndroidDownloadPolicy.decodedBase64Size(maxEncoded))
    }

    @Test
    fun rejectsMalformedOrOversizedBase64BeforeDecoding() {
        listOf(null, "", "AQ", "AQ===", "=Q==", "AQ=I", "AQ I", "AQ\n==", "AQ?=", "AB==", "AQJ=").forEach {
            assertNull("unexpectedly accepted $it", AndroidDownloadPolicy.decodedBase64Size(it))
        }
        val oversized = Base64.getEncoder().encodeToString(ByteArray(AndroidDownloadPolicy.MAX_BYTES + 1))
        assertNull(AndroidDownloadPolicy.decodedBase64Size(oversized))
    }

    @Test
    fun sanitizesFilenamesAndMimeTypes() {
        assertEquals(".._.._secret.txt", AndroidDownloadPolicy.sanitizeFilename("../../secret.txt"))
        assertEquals("file.bin", AndroidDownloadPolicy.sanitizeFilename(".."))
        assertEquals("file.bin", AndroidDownloadPolicy.sanitizeFilename("   "))
        assertTrue(AndroidDownloadPolicy.sanitizeFilename("a".repeat(200)).length <= 120)
        assertEquals("image/png", AndroidDownloadPolicy.sanitizeMimeType("image/png"))
        assertEquals("application/octet-stream", AndroidDownloadPolicy.sanitizeMimeType("text/html;script=1"))
    }
}
