package com.nexxrt.hypercord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushMessagePolicyTest {
    @Test
    fun suppressesEveryPushWhileTheAppIsVisible() {
        assertFalse(PushMessagePolicy.shouldDisplay(true, "message", "always"))
        assertFalse(PushMessagePolicy.shouldDisplay(true, "call", "always"))
    }

    @Test
    fun onlyDisplaysCallPushesWhenCallNotificationsAreAlwaysEnabled() {
        assertTrue(PushMessagePolicy.shouldDisplay(false, "call", "always"))
        assertFalse(PushMessagePolicy.shouldDisplay(false, "call", "never"))
        assertFalse(PushMessagePolicy.shouldDisplay(false, "call", "muted"))
    }

    @Test
    fun nonCallPushesDoNotDependOnTheCallNotificationMode() {
        assertTrue(PushMessagePolicy.shouldDisplay(false, "message", "never"))
        assertTrue(PushMessagePolicy.shouldDisplay(false, "mention", "muted"))
    }

    @Test
    fun defaultsMissingKindToMessage() {
        assertEquals(PushMessagePolicy.DEFAULT_KIND, PushMessagePolicy.kind(emptyMap()))
        assertEquals("call", PushMessagePolicy.kind(mapOf("kind" to "call")))
    }

    @Test
    fun prefersDataPayloadOverNotificationPayload() {
        val data = mapOf("title" to "Encrypted message", "body" to "New message")
        assertEquals("Encrypted message", PushMessagePolicy.title(data, "FCM title"))
        assertEquals("New message", PushMessagePolicy.body(data, "FCM body"))
    }

    @Test
    fun fallsBackToNotificationAndThenToDefaults() {
        assertEquals("FCM title", PushMessagePolicy.title(emptyMap(), "FCM title"))
        assertEquals("FCM body", PushMessagePolicy.body(emptyMap(), "FCM body"))
        assertEquals(PushMessagePolicy.DEFAULT_TITLE, PushMessagePolicy.title(emptyMap(), null))
        assertEquals(PushMessagePolicy.DEFAULT_BODY, PushMessagePolicy.body(emptyMap(), null))
    }

    @Test
    fun preservesExplicitEmptyPayloadValues() {
        assertEquals("", PushMessagePolicy.title(mapOf("title" to ""), "FCM title"))
        assertEquals("", PushMessagePolicy.body(mapOf("body" to ""), "FCM body"))
    }
}
