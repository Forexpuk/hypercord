package com.nexxrt.hypercord

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Explicit, bounded native request protocol. No reflective method dispatch. */
internal object AndroidBridgeProtocol {
    private val requestId = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
    private val tokenFormat = Regex("[a-f0-9]{64}")
    private const val MAX_BASE64_CHARS = ((AndroidDownloadPolicy.MAX_BYTES + 2) / 3) * 4
    const val MAX_MESSAGE_CHARS = MAX_BASE64_CHARS + 4096
    data class Request(val id: String, val token: String, val method: String, val args: JSONArray)

    fun parse(raw: String): Request? {
        if (raw.isEmpty() || raw.length > MAX_MESSAGE_CHARS) return null
        return try {
            val reader = JSONTokener(raw)
            val value = reader.nextValue() as? JSONObject ?: return null
            if (reader.nextClean() != '\u0000') return null
            if (value.keys().asSequence().toSet() != setOf("id", "token", "method", "args")) return null
            val id = value.opt("id") as? String ?: return null
            val token = value.opt("token") as? String ?: return null
            val method = value.opt("method") as? String ?: return null
            val args = value.opt("args") as? JSONArray ?: return null
            if (!requestId.matches(id) || !tokenFormat.matches(token)) return null
            fun strings(vararg limits: Int): Boolean = args.length() == limits.size && limits.indices.all {
                val arg = args.opt(it)
                arg is String && arg.length <= limits[it]
            }
            val valid = when (method) {
                "isWebAuthnSupported", "getFcmToken", "getInstallationId", "getServerUrl", "loadKek", "clearKek", "enterPip" -> args.length() == 0
                "showNotification" -> strings(512, 65536, 32)
                "setCallNotifyMode" -> strings(32) && args.getString(0) in setOf("always", "foreground_only", "never")
                "setCallActive" -> args.length() == 1 && args.opt(0) is Boolean
                "setServerUrl" -> strings(2048)
                "saveKek" -> strings(256)
                "saveBase64File" -> strings(512, 127, MAX_BASE64_CHARS)
                else -> false
            }
            if (valid) Request(id, token, method, args) else null
        } catch (_: Exception) { null }
    }

    fun isAuthorized(request: Request, sourceOrigin: String?, isMainFrame: Boolean,
                     isTrustedAppPage: Boolean, expectedGeneration: Long, currentGeneration: Long,
                     expectedToken: String?, configuredServerUrl: String?): Boolean =
        isMainFrame && isTrustedAppPage && expectedGeneration == currentGeneration &&
            AndroidUrlPolicy.normalizeServerUrl(configuredServerUrl) != null &&
            AndroidUrlPolicy.isTrustedAppPage(sourceOrigin, configuredServerUrl) &&
            AndroidDownloadPolicy.matchesCapabilityToken(expectedToken, request.token)
}
