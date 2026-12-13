package com.nexxrt.hypercord

import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Origin-scoped, document-bound transport. All registrations and replies use the UI thread. */
internal class AndroidScopedBridge(
    private val view: WebView,
    private val document: () -> Document,
    private val dispatch: (AndroidBridgeProtocol.Request) -> Any?,
) {
    data class Document(val origin: String, val generation: Long, val trusted: Boolean, val token: String?)

    companion object {
        const val NAME = "HyperCordAndroidMessage"
        private val UI_METHODS = setOf("setServerUrl", "enterPip", "setCallActive")
    }

    private val executor = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(16))
    private val pendingChars = AtomicInteger(0)
    @Volatile private var closed = false
    private var registered = false

    fun install(origin: String): Boolean {
        if (closed || AndroidUrlPolicy.normalizeServerUrl(origin) != origin ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false
        return try {
            if (registered) {
                WebViewCompat.removeWebMessageListener(view, NAME)
                registered = false
            }
            WebViewCompat.addWebMessageListener(view, NAME, setOf(origin)) { source, message, sourceOrigin, mainFrame, reply ->
                val state = document()
                val actualOrigin = sourceOrigin.toString()
                if (closed || source !== view || !mainFrame || !state.trusted ||
                    state.token == null || !AndroidUrlPolicy.isTrustedAppPage(actualOrigin, state.origin) ||
                    message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val raw = message.data ?: return@addWebMessageListener
                if (raw.length > AndroidBridgeProtocol.MAX_MESSAGE_CHARS || !reserve(raw.length)) return@addWebMessageListener
                try {
                    executor.execute {
                        try {
                            val request = AndroidBridgeProtocol.parse(raw) ?: return@execute
                            if (!authorized(request, actualOrigin, state.generation)) return@execute
                            if (request.method in UI_METHODS) {
                                val task = FutureTask<Unit> {
                                    if (authorized(request, actualOrigin, state.generation)) {
                                        val result = perform(request)
                                        // A server switch revokes the old document; its
                                        // acknowledgement is non-secret and frame-bound.
                                        if (request.method == "setServerUrl" || authorized(request, actualOrigin, state.generation)) {
                                            reply(reply, request.id, result)
                                        }
                                    }
                                }
                                // Keep execution order across worker/UI boundaries. Do not
                                // run a later request before the UI mutation has completed.
                                if (view.post(task)) {
                                    try { task.get() } catch (_: InterruptedException) {
                                        task.cancel(false)
                                        Thread.currentThread().interrupt()
                                    } catch (_: Exception) { task.cancel(false) }
                                }
                            } else {
                                val result = perform(request)
                                view.post {
                                    if (authorized(request, actualOrigin, state.generation)) reply(reply, request.id, result)
                                }
                            }
                        } finally { pendingChars.addAndGet(-raw.length) }
                    }
                } catch (_: RejectedExecutionException) {
                    pendingChars.addAndGet(-raw.length)
                    // Bounded queue: no action and no fabricated acknowledgement.
                }
            }
            registered = true
            true
        } catch (_: RuntimeException) { false }
    }

    // Admit several small startup requests, but never queue multiple full-size
    // downloads: keep aggregate queued/in-flight input within one file budget.
    private fun reserve(chars: Int): Boolean {
        while (true) {
            val used = pendingChars.get()
            if (chars > AndroidBridgeProtocol.MAX_MESSAGE_CHARS + 256 * 1024 - used) return false
            if (pendingChars.compareAndSet(used, used + chars)) return true
        }
    }

    private fun authorized(request: AndroidBridgeProtocol.Request, origin: String, generation: Long): Boolean {
        val current = document()
        return !closed && AndroidBridgeProtocol.isAuthorized(request, origin, true, current.trusted,
            generation, current.generation, current.token, current.origin)
    }

    private fun perform(request: AndroidBridgeProtocol.Request): Result<Any?> = runCatching { dispatch(request) }

    private fun reply(proxy: JavaScriptReplyProxy, id: String, result: Result<Any?>) {
        if (closed) return
        runCatching {
            proxy.postMessage(JSONObject().put("id", id).put("ok", result.isSuccess)
                .put("value", if (result.isSuccess) result.getOrNull() ?: JSONObject.NULL else JSONObject.NULL).toString())
        }
    }

    fun close() {
        closed = true
        executor.shutdownNow()
        if (registered) runCatching { WebViewCompat.removeWebMessageListener(view, NAME) }
        registered = false
    }
}
