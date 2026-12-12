package com.nexxrt.hypercord

import org.json.JSONArray
import java.util.Locale

internal object DigitalAssetLinksVerifier {
    private const val REQUIRED_RELATION = "delegate_permission/common.get_login_creds"
    private const val ANDROID_APP_NAMESPACE = "android_app"

    fun isAssociated(json: String, packageName: String, signingFingerprints: Set<String>): Boolean {
        if (packageName.isBlank() || signingFingerprints.isEmpty()) return false
        val expectedFingerprints = signingFingerprints.mapNotNull(::normalizeFingerprint).toSet()
        if (expectedFingerprints.isEmpty()) return false

        return try {
            val statements = JSONArray(json)
            for (index in 0 until statements.length()) {
                val statement = statements.optJSONObject(index) ?: continue
                val relations = statement.optJSONArray("relation") ?: continue
                if ((0 until relations.length()).none { relations.optString(it) == REQUIRED_RELATION }) continue

                val target = statement.optJSONObject("target") ?: continue
                if (target.optString("namespace") != ANDROID_APP_NAMESPACE) continue
                if (target.optString("package_name") != packageName) continue

                val fingerprints = target.optJSONArray("sha256_cert_fingerprints") ?: continue
                val associatedFingerprints = (0 until fingerprints.length())
                    .mapNotNull { index -> normalizeFingerprint(fingerprints.optString(index)) }
                    .toSet()
                // A package with multiple current signers must have every signer represented;
                // matching just one would silently weaken the installed package identity.
                if (expectedFingerprints.all { it in associatedFingerprints }) return true
            }
            false
        } catch (_: Exception) {
            false
        }
    }

    private fun normalizeFingerprint(value: String): String? {
        val normalized = value.filterNot { it == ':' || it.isWhitespace() }.uppercase(Locale.ROOT)
        return normalized.takeIf { it.length == 64 && it.all { char -> char in '0'..'9' || char in 'A'..'F' } }
    }
}
