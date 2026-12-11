package com.nexxrt.hypercord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidShellMessagesTest {
    @Test
    fun defaultsToEnglishAndFallsBackForUnsupportedLocales() {
        assertEquals("Incoming HyperCord call", AndroidShellMessages.get("call.incomingTitle"))
        assertEquals("Incoming HyperCord call", AndroidShellMessages.get("call.incomingTitle", "en"))
        assertEquals("Incoming HyperCord call", AndroidShellMessages.get("call.incomingTitle", "ja"))
        assertEquals("Incoming HyperCord call", AndroidShellMessages.get("call.incomingTitle", ""))
        assertEquals("Входящий звонок HyperCord", AndroidShellMessages.get("call.incomingTitle", "ru"))
    }

    @Test
    fun everyKeyHasNonEmptyEnglishAndRussianTranslations() {
        assertTrue(AndroidShellMessages.keys.size >= 11)
        for (key in AndroidShellMessages.keys) {
            assertFalse(AndroidShellMessages.get(key, "en").isBlank())
            assertFalse(AndroidShellMessages.get(key, "ru").isBlank())
        }
    }

    @Test
    fun formatsPlaceholdersCleanly() {
        val en = AndroidShellMessages.format("download.saved", "en", "filename" to "report.pdf")
        assertEquals("Saved to Downloads: report.pdf", en)
        val ru = AndroidShellMessages.format("download.saved", "ru", "filename" to "report.pdf")
        assertEquals("Сохранено в Загрузки: report.pdf", ru)
    }

    @Test(expected = NoSuchElementException::class)
    fun rejectsUnknownKeys() {
        AndroidShellMessages.get("nonexistent.key")
    }
}
