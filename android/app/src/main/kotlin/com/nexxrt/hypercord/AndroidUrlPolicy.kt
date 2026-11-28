package com.nexxrt.hypercord

import java.net.URI

/** URL allowlist for the Android WebView and external browser handoff. */
internal object AndroidUrlPolicy {
    private const val TRUSTED_HOST = "hc.nexxrt.com"

    /** True only for the top-level HTTPS app origin; unlike WebView navigation, blank/blob are not trusted pages. */
    fun isTrustedAppPage(value: String?): Boolean = isTrustedAppOrigin(value)

    fun isAllowedInWebView(value: String?): Boolean {
        if (value.equals("about:blank", ignoreCase = true)) return true
        if (value?.startsWith("blob:", ignoreCase = true) == true) {
            return isTrustedAppOrigin(value.substringAfter(':'))
        }
        return isTrustedAppOrigin(value)
    }

    private fun isTrustedAppOrigin(value: String?): Boolean {
        val uri = parse(value) ?: return false
        val scheme = uri.scheme ?: return false
        val host = uri.host ?: return false
        return scheme.equals("https", ignoreCase = true)
            && host.equals(TRUSTED_HOST, ignoreCase = true)
            && (uri.port == -1 || uri.port == 443)
            && uri.userInfo == null
    }

    fun isSafeExternalUrl(value: String?): Boolean {
        val uri = parse(value) ?: return false
        val scheme = uri.scheme ?: return false
        val host = uri.host ?: return false
        return (scheme.equals("https", ignoreCase = true)
            || scheme.equals("http", ignoreCase = true))
            && host.isNotBlank()
            && uri.userInfo == null
    }

    private fun parse(value: String?): URI? {
        if (value.isNullOrBlank()) return null
        return runCatching { URI(value) }.getOrNull()
    }
}
