package com.nexxrt.hypercord

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidPermissionPolicyTest {
    @Test
    fun filterAllowedResourcesPermitsOnlyAudioAndVideoCapture() {
        val filtered = AndroidPermissionPolicy.filterAllowedResources(
            arrayOf(
                AndroidPermissionPolicy.RESOURCE_AUDIO_CAPTURE,
                "android.webkit.resource.PROTECTED_MEDIA_ID",
                AndroidPermissionPolicy.RESOURCE_VIDEO_CAPTURE,
                "android.webkit.resource.MIDI_SYSEX",
                AndroidPermissionPolicy.RESOURCE_AUDIO_CAPTURE,
                "unknown.resource",
            ),
        )
        assertArrayEquals(
            arrayOf(
                AndroidPermissionPolicy.RESOURCE_AUDIO_CAPTURE,
                AndroidPermissionPolicy.RESOURCE_VIDEO_CAPTURE,
            ),
            filtered,
        )
        assertArrayEquals(emptyArray<String>(), AndroidPermissionPolicy.filterAllowedResources(null))
        assertArrayEquals(
            emptyArray<String>(),
            AndroidPermissionPolicy.filterAllowedResources(
                arrayOf("android.webkit.resource.PROTECTED_MEDIA_ID"),
            ),
        )
    }

    @Test
    fun filterGrantedResourcesHonorsLiveRuntimePermissionState() {
        val bothApproved = arrayOf(
            AndroidPermissionPolicy.RESOURCE_AUDIO_CAPTURE,
            AndroidPermissionPolicy.RESOURCE_VIDEO_CAPTURE,
        )
        assertArrayEquals(
            arrayOf(AndroidPermissionPolicy.RESOURCE_AUDIO_CAPTURE),
            AndroidPermissionPolicy.filterGrantedResources(
                approvedResources = bothApproved,
                hasAudioPermission = true,
                hasCameraPermission = false,
            ),
        )
        assertArrayEquals(
            arrayOf(AndroidPermissionPolicy.RESOURCE_VIDEO_CAPTURE),
            AndroidPermissionPolicy.filterGrantedResources(
                approvedResources = bothApproved,
                hasAudioPermission = false,
                hasCameraPermission = true,
            ),
        )
        assertArrayEquals(
            emptyArray<String>(),
            AndroidPermissionPolicy.filterGrantedResources(
                approvedResources = bothApproved,
                hasAudioPermission = false,
                hasCameraPermission = false,
            ),
        )
    }

    @Test
    fun isCallbackContextValidRejectsStaleGenerationUntrustedPageAndMismatchedOrigin() {
        assertTrue(
            AndroidPermissionPolicy.isCallbackContextValid(
                expectedGeneration = 3L,
                currentGeneration = 3L,
                isTrustedAppPage = true,
                origin = "https://hc.nexxrt.com",
                configuredServerUrl = "https://hc.nexxrt.com",
            ),
        )
        assertFalse(
            AndroidPermissionPolicy.isCallbackContextValid(
                expectedGeneration = 0L,
                currentGeneration = 0L,
                isTrustedAppPage = true,
                origin = "https://hc.nexxrt.com",
                configuredServerUrl = "https://hc.nexxrt.com",
            ),
        )
        assertFalse(
            AndroidPermissionPolicy.isCallbackContextValid(
                expectedGeneration = 2L,
                currentGeneration = 3L,
                isTrustedAppPage = true,
                origin = "https://hc.nexxrt.com",
                configuredServerUrl = "https://hc.nexxrt.com",
            ),
        )
        assertFalse(
            AndroidPermissionPolicy.isCallbackContextValid(
                expectedGeneration = 3L,
                currentGeneration = 3L,
                isTrustedAppPage = false,
                origin = "https://hc.nexxrt.com",
                configuredServerUrl = "https://hc.nexxrt.com",
            ),
        )
        assertFalse(
            AndroidPermissionPolicy.isCallbackContextValid(
                expectedGeneration = 3L,
                currentGeneration = 3L,
                isTrustedAppPage = true,
                origin = "https://evil.example",
                configuredServerUrl = "https://hc.nexxrt.com",
            ),
        )
    }
}
