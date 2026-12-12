package com.nexxrt.hypercord

/** Prevents one ActivityResultLauncher result from being assigned to a newer request. */
internal class AndroidActivityResultGate(
    webPermissionRequestInFlight: Boolean = false,
    fileChooserInFlight: Boolean = false,
) {
    var webPermissionRequestInFlight: Boolean = webPermissionRequestInFlight
        private set

    var fileChooserInFlight: Boolean = fileChooserInFlight
        private set

    fun tryBeginWebPermissionRequest(): Boolean {
        if (webPermissionRequestInFlight) return false
        webPermissionRequestInFlight = true
        return true
    }

    fun finishWebPermissionRequest() {
        webPermissionRequestInFlight = false
    }

    fun tryBeginFileChooser(): Boolean {
        if (fileChooserInFlight) return false
        fileChooserInFlight = true
        return true
    }

    fun finishFileChooser() {
        fileChooserInFlight = false
    }
}
