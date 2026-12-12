package com.nexxrt.hypercord

import org.json.JSONArray
import java.util.Locale

internal object DigitalAssetLinksVerifier {
    private const val REQUIRED_RELATION = "delegate_permission/common.get_login_creds"
    private const val ANDROID_APP_NAMESPACE = "android_app"

    fun isAssociated(json: String, packageName: String, signingFingerprints: Set<String>): Boolean {
        if (packageName.isBlank() || signingFingerprints.isEmpty()) return false
        val expectedFingerprints = mutableSetOf<String>()
        for (fingerprint in signingFingerprints) {
            val normalized = normalizeFingerprint(fingerprint) ?: return false
            expectedFingerprints += normalized
        }
        if (expectedFingerprints.isEmpty()) return false

        return try {
            val statements = JSONArray(json)
            val associatedFingerprints = mutableSetOf<String>()
            for (index in 0 until statements.length()) {
                val statement = statements.optJSONObject(index) ?: continue
                val relations = statement.optJSONArray("relation") ?: continue
                if ((0 until relations.length()).none { relations.optString(it) == REQUIRED_RELATION }) continue

                val target = statement.optJSONObject("target") ?: continue
                if (target.optString("namespace") != ANDROID_APP_NAMESPACE) continue
                if (target.optString("package_name") != packageName) continue

                val fingerprints = target.optJSONArray("sha256_cert_fingerprints") ?: continue
                for (fingerprintIndex in 0 until fingerprints.length()) {
                    normalizeFingerprint(fingerprints.optString(fingerprintIndex))?.let(associatedFingerprints::add)
                }
            }
            // Digital Asset Links may represent current/rotated signers in separate statements.
            // A package with multiple current signers still requires every expected fingerprint.
            expectedFingerprints.all { it in associatedFingerprints }
        } catch (_: Exception) {
            false
        }
    }

    private fun normalizeFingerprint(value: String): String? {
        val normalized = value.filterNot { it == ':' || it.isWhitespace() }.uppercase(Locale.ROOT)
        return normalized.takeIf { it.length == 64 && it.all { char -> char in '0'..'9' || char in 'A'..'F' } }
    }
}
