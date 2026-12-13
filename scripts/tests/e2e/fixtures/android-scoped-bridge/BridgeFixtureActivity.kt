package com.nexxrt.hypercord

import android.app.Activity
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicInteger

/** Disposable, offline test application; no real user/native credentials or writes. */
class BridgeFixtureActivity : Activity() {
    private lateinit var view: WebView
    private lateinit var bridge: AndroidScopedBridge
    private val handler = Handler(Looper.getMainLooper())
    private val reads = AtomicInteger()
    private val writes = AtomicInteger()
    private val unexpected = AtomicInteger()
    @Volatile private var origin = "https://bridge-a.invalid"
    @Volatile private var generation = 0L
    @Volatile private var trusted = false
    @Volatile private var token: String? = null
    private var phase = 0
    private var done = false
    private var runId = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        runId = intent.getStringExtra("fixture_id").orEmpty()
        if (!Regex("[a-f0-9-]{36}").matches(runId)) { finish(); return }
        view = WebView(this)
        setContentView(view)
        view.settings.javaScriptEnabled = true
        view.settings.userAgentString += " HyperCordAndroid/3.0"
        bridge = AndroidScopedBridge(view, {
            AndroidScopedBridge.Document(origin, generation, trusted, token)
        }) { request ->
            when (request.method) {
                "getServerUrl" -> { reads.incrementAndGet(); origin }
                "isWebAuthnSupported" -> { reads.incrementAndGet(); true }
                "getFcmToken" -> { reads.incrementAndGet(); "synthetic-fixture" }
                "saveBase64File" -> {
                    writes.incrementAndGet()
                    request.args.getString(0) == "fixture.txt" && request.args.getString(2) == "YQ=="
                }
                else -> { unexpected.incrementAndGet(); false }
            }
        }
        view.webViewClient = object : WebViewClient() {
            override fun onPageStarted(v: WebView?, url: String?, icon: Bitmap?) {
                generation++
                trusted = false
                token = null
            }
            override fun onPageFinished(v: WebView?, url: String?) {
                if (done || v !== view || !AndroidUrlPolicy.isTrustedAppPage(url, origin) || token != null) return
                trusted = true
                val capability = AndroidDownloadPolicy.newCapabilityToken()
                token = capability
                view.evaluateJavascript("Object.defineProperty(window,'__hcNativeDownloadToken',{value:'$capability'}); window.dispatchEvent(new Event('hc-native-bridge-ready'));", null)
                poll()
            }
            override fun shouldInterceptRequest(v: WebView?, request: WebResourceRequest?): WebResourceResponse {
                // Every resource is synthetic and served in-memory. Never use network.
                val same = AndroidUrlPolicy.isTrustedAppPage(request?.url?.toString(), origin)
                val code = if (request?.url?.path == "/fixture-frame") {
                    if (same) """<script>const channel=window.HyperCordAndroidMessage; if(channel) channel.postMessage(JSON.stringify({id:crypto.randomUUID(),token:parent.__hcNativeDownloadToken,method:'getInstallationId',args:[]})); parent.postMessage({fixture:'same',present:!!channel},'$origin');</script>"""
                    else """<script>parent.postMessage({fixture:'other',present:!!window.HyperCordAndroidMessage},'$origin');</script>"""
                } else "<html></html>"
                return WebResourceResponse("text/html", "UTF-8", ByteArrayInputStream(code.toByteArray()))
            }
        }
        startPhase()
        handler.postDelayed({ if (!done) finishFixture(false, "deadline") }, 25000)
    }

    private fun startPhase() {
        generation++
        trusted = false
        token = null
        if (!bridge.install(origin)) { finishFixture(false, "install"); return }
        val script = assets.open("fixture.js").bufferedReader().use { it.readText() }
        view.loadDataWithBaseURL("$origin/", "<html><body><script>$script</script></body></html>", "text/html", "UTF-8", null)
    }

    private fun poll() {
        if (done) return
        view.evaluateJavascript("window.__fixtureStatus || ''") { value ->
            if (done) return@evaluateJavascript
            when (value) {
                "\"PASS\"" -> {
                    val expected = phase + 1
                    if (unexpected.get() != 0 || reads.get() != expected * 4 || writes.get() != expected) {
                        finishFixture(false, "dispatch-counts")
                    } else if (phase == 0) {
                        phase = 1
                        origin = "https://bridge-b.invalid"
                        startPhase()
                    } else finishFixture(true, "two exact origins, real adapter replies, frame denial, rebind, synthetic writes")
                }
                "\"FAIL\"" -> finishFixture(false, "javascript-assertion")
                else -> handler.postDelayed(::poll, 200)
            }
        }
    }

    private fun finishFixture(ok: Boolean, reason: String) {
        if (done) return
        done = true
        Log.i("HCBridgeFixture", "run=$runId " + (if (ok) "PASS: " else "FAIL: ") + reason)
        finish()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        if (::bridge.isInitialized) bridge.close()
        if (::view.isInitialized) view.destroy()
        super.onDestroy()
    }
}
