package com.nexxrt.hypercord

import org.junit.Assert.*
import org.junit.Test

class AndroidBridgeProtocolTest {
    private val id = "12345678-1234-1234-1234-123456789abc"
    private val token = "a".repeat(64)
    private val origin = "https://example.invalid:8443"
    private fun message(method: String, args: String = "[]") =
        """{"id":"$id","token":"$token","method":"$method","args":$args}"""

    @Test fun validatesTheExplicitRequestContract() {
        assertEquals("getInstallationId", AndroidBridgeProtocol.parse(message("getInstallationId"))?.method)
        assertEquals("fixture.txt", AndroidBridgeProtocol.parse(message("saveBase64File", """["fixture.txt","text/plain","YQ=="]"""))?.args?.getString(0))
        assertNull(AndroidBridgeProtocol.parse(message("unknown")))
        assertNull(AndroidBridgeProtocol.parse(message("getInstallationId", "[true]")))
        assertNull(AndroidBridgeProtocol.parse(message("setCallActive", "[\"true\"]")))
        assertNull(AndroidBridgeProtocol.parse(message("setCallNotifyMode", "[\"invalid\"]")))
        assertNull(AndroidBridgeProtocol.parse(message("showNotification", "[\"title\",null,\"message\"]")))
        assertNull(AndroidBridgeProtocol.parse(message("getServerUrl").replace(token, "invalid")))
        assertNull(AndroidBridgeProtocol.parse(message("getServerUrl").replace(id, "invalid")))
        assertNull(AndroidBridgeProtocol.parse(message("getServerUrl").dropLast(1) + ",\"unexpected\":true}"))
        assertNull(AndroidBridgeProtocol.parse("not json"))
        assertNull(AndroidBridgeProtocol.parse(message("getServerUrl") + " trailing"))
    }

    @Test fun requiresExactOriginMainFrameAndCurrentDocumentCapability() {
        val request = AndroidBridgeProtocol.parse(message("getFcmToken"))!!
        fun authorized(source: String? = origin, main: Boolean = true, trusted: Boolean = true,
                       expectedGeneration: Long = 2, generation: Long = 2,
                       expectedToken: String? = token, configured: String? = origin) =
            AndroidBridgeProtocol.isAuthorized(request, source, main, trusted, expectedGeneration, generation, expectedToken, configured)
        assertTrue(authorized())
        assertFalse(authorized(main = false))
        assertFalse(authorized(trusted = false))
        assertFalse(authorized(source = "https://example.invalid"))
        assertFalse(authorized(source = "https://other.invalid:8443"))
        assertFalse(authorized(expectedGeneration = 1))
        assertFalse(authorized(expectedToken = null))
        assertFalse(authorized(expectedToken = "b".repeat(64)))
        assertFalse(authorized(configured = null))
    }
}
