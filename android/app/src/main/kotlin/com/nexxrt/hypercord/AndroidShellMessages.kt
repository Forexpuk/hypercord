package com.nexxrt.hypercord

/**
 * Embedded native shell message catalog for the Android WebView wrapper.
 * Embedded English ("en") is the mandatory baseline and fallback for all
 * unsupported or missing locales.
 */
internal object AndroidShellMessages {
    const val ENGLISH_LOCALE = "en"

    private val english: Map<String, String> = mapOf(
        "push.defaultBody" to "New notification",
        "call.incomingTitle" to "Incoming HyperCord call",
        "call.incomingBody" to "Tap to answer",
        "call.actionOpen" to "Open",
        "call.actionDismiss" to "Dismiss",
        "channel.messages.name" to "Messages and mentions",
        "channel.messages.description" to "Notifications for new messages and @mentions",
        "channel.calls.name" to "Missed calls",
        "channel.calls.description" to "Notifications for call attempts while the app is closed",
        "download.saved" to "Saved to Downloads: {filename}",
        "download.error" to "Failed to save file",
    )

    private val optionalCatalogs: Map<String, Map<String, String>> = mapOf(
        "ru" to mapOf(
            "push.defaultBody" to "Новое уведомление",
            "call.incomingTitle" to "Входящий звонок HyperCord",
            "call.incomingBody" to "Нажмите, чтобы ответить",
            "call.actionOpen" to "Открыть",
            "call.actionDismiss" to "Сбросить",
            "channel.messages.name" to "Сообщения и упоминания",
            "channel.messages.description" to "Уведомления о новых сообщениях и @mention",
            "channel.calls.name" to "Пропущенные звонки",
            "channel.calls.description" to "Уведомления о попытках звонка, когда приложение закрыто",
            "download.saved" to "Сохранено в Загрузки: {filename}",
            "download.error" to "Ошибка сохранения файла",
        ),
    )

    val keys: Set<String> get() = english.keys

    fun get(key: String, locale: String? = null): String {
        val fallback = english[key]
            ?: throw NoSuchElementException("Unknown Android shell message key: '$key'")
        val normalized = locale?.trim()?.lowercase()
        if (!normalized.isNullOrEmpty() && normalized != ENGLISH_LOCALE) {
            val localized = optionalCatalogs[normalized]?.get(key)
            if (!localized.isNullOrBlank()) {
                return localized
            }
        }
        return fallback
    }

    fun format(key: String, locale: String? = null, vararg args: Pair<String, String>): String {
        var result = get(key, locale)
        for ((name, value) in args) {
            result = result.replace("{$name}", value)
        }
        return result
    }
}
