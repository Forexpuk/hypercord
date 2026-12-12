package com.nexxrt.hypercord

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DigitalAssetLinksVerifierTest {
    private val packageName = "com.nexxrt.hypercord"
    private val fingerprint = "01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF"
    private val json = """
        [
          {
            "relation": ["delegate_permission/common.get_login_creds"],
            "target": {
              "namespace": "android_app",
              "package_name": "$packageName",
              "sha256_cert_fingerprints": ["$fingerprint"]
            }
          }
        ]
    """.trimIndent()

    @Test
    fun acceptsExactPackageRelationAndSigningCertificate() {
        assertTrue(DigitalAssetLinksVerifier.isAssociated(json, packageName, setOf(fingerprint.lowercase())))
    }

    @Test
    fun rejectsWrongPackageFingerprintOrRelation() {
        assertFalse(DigitalAssetLinksVerifier.isAssociated(json, "com.example.other", setOf(fingerprint)))
        assertFalse(DigitalAssetLinksVerifier.isAssociated(json, packageName, setOf("FF".repeat(32))))
        assertFalse(
            DigitalAssetLinksVerifier.isAssociated(
                json.replace("delegate_permission/common.get_login_creds", "delegate_permission/common.handle_all_urls"),
                packageName,
                setOf(fingerprint),
            ),
        )
    }

    @Test
    fun requiresEveryCurrentSignerWhenThePackageHasMultipleSigners() {
        val secondFingerprint = "FE:DC:BA:98:76:54:32:10:FE:DC:BA:98:76:54:32:10:FE:DC:BA:98:76:54:32:10:FE:DC:BA:98:76:54:32:10"
        assertFalse(
            DigitalAssetLinksVerifier.isAssociated(
                json,
                packageName,
                setOf(fingerprint, secondFingerprint),
            ),
        )
        val bothSigners = json.replace(
            "\"$fingerprint\"",
            "\"$fingerprint\", \"$secondFingerprint\"",
        )
        assertTrue(
            DigitalAssetLinksVerifier.isAssociated(
                bothSigners,
                packageName,
                setOf(fingerprint, secondFingerprint),
            ),
        )
    }

    @Test
    fun rejectsMalformedOrIncompleteStatements() {
        assertFalse(DigitalAssetLinksVerifier.isAssociated("not-json", packageName, setOf(fingerprint)))
        assertFalse(DigitalAssetLinksVerifier.isAssociated("[]", packageName, setOf(fingerprint)))
        assertFalse(DigitalAssetLinksVerifier.isAssociated(json, packageName, emptySet()))
    }
}
