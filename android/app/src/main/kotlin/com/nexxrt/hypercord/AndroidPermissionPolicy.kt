package com.nexxrt.hypercord

/** Allowlist and lifecycle validation for Android WebView permission and upload callbacks. */
internal object AndroidPermissionPolicy {
    const val RESOURCE_AUDIO_CAPTURE = "android.webkit.resource.AUDIO_CAPTURE"
    const val RESOURCE_VIDEO_CAPTURE = "android.webkit.resource.VIDEO_CAPTURE"

    private val allowedResources = setOf(
        RESOURCE_AUDIO_CAPTURE,
        RESOURCE_VIDEO_CAPTURE,
    )

    fun filterAllowedResources(requested: Array<String>?): Array<String> {
        if (requested.isNullOrEmpty()) return emptyArray()
        val selected = linkedSetOf<String>()
        for (resource in requested) {
            if (resource in allowedResources) {
                selected.add(resource)
            }
        }
        return selected.toTypedArray()
    }

    fun filterGrantedResources(
        approvedResources: Array<String>,
        hasAudioPermission: Boolean,
        hasCameraPermission: Boolean,
    ): Array<String> {
        val granted = linkedSetOf<String>()
        for (resource in approvedResources) {
            when (resource) {
                RESOURCE_AUDIO_CAPTURE -> if (hasAudioPermission) granted.add(resource)
                RESOURCE_VIDEO_CAPTURE -> if (hasCameraPermission) granted.add(resource)
            }
        }
        return granted.toTypedArray()
    }

    fun isCallbackContextValid(
        expectedGeneration: Long,
        currentGeneration: Long,
        isTrustedAppPage: Boolean,
        origin: String?,
        configuredServerUrl: String?,
    ): Boolean {
        if (expectedGeneration <= 0L || expectedGeneration != currentGeneration) return false
        if (!isTrustedAppPage) return false
        return AndroidUrlPolicy.isTrustedAppPage(origin, configuredServerUrl)
    }
}
