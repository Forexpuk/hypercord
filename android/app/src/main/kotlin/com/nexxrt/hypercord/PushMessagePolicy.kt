package com.nexxrt.hypercord

/** Pure notification-routing rules shared by the FCM service and local unit tests. */
internal object PushMessagePolicy {
    const val DEFAULT_KIND = "message"
    const val DEFAULT_TITLE = "HyperCord"
    val DEFAULT_BODY: String = AndroidShellMessages.get("push.defaultBody")
    const val CALL_MODE_ALWAYS = "always"

    fun kind(data: Map<String, String>): String = data["kind"] ?: DEFAULT_KIND

    fun shouldDisplay(isScreenVisible: Boolean, kind: String, callMode: String): Boolean {
        if (isScreenVisible) return false
        return kind != "call" || callMode == CALL_MODE_ALWAYS
    }

    fun title(data: Map<String, String>, notificationTitle: String?): String =
        data["title"] ?: notificationTitle ?: DEFAULT_TITLE

    fun body(data: Map<String, String>, notificationBody: String?): String =
        data["body"] ?: notificationBody ?: DEFAULT_BODY
}
