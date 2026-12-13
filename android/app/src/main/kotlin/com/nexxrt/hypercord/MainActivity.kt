package com.nexxrt.hypercord

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.app.PictureInPictureParams
import android.content.Context
import android.graphics.Bitmap
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import java.io.ByteArrayOutputStream
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection
import android.util.Rational
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    companion object {
        @Volatile
        var isScreenVisible = false

        private const val STATE_WEB_PERMISSION_IN_FLIGHT = "hc.web_permission_in_flight"
        private const val STATE_FILE_CHOOSER_IN_FLIGHT = "hc.file_chooser_in_flight"
    }

    private lateinit var webView: WebView
    private lateinit var nativeBridge: AndroidScopedBridge
    private var nativeBridgeReady = false
    @Volatile
    private var configuredServerUrl: String = AndroidUrlPolicy.DEFAULT_SERVER_URL
    @Volatile
    private var isTrustedAppPage = false
    @Volatile
    private var webAuthnEnabled = false
    @Volatile
    private var webAuthnAssociationOrigin: String? = null
    @Volatile
    private var webAuthnAssociationVerified = false
    // Mutated on the WebView/UI thread; async DAL results must match the latest page generation.
    private var webAuthnAssociationGeneration = 0L
    @Volatile
    private var nativeDownloadToken: String? = null
    @Volatile
    private var inCallActive = false
    private class PendingWebPermission(
        val request: PermissionRequest,
        val approvedResources: Array<String>,
        val origin: String?,
        val documentGeneration: Long,
    )

    private class PendingFileUpload(
        val callback: ValueCallback<Array<Uri>>,
        val documentGeneration: Long,
    )

    @Volatile
    private var pendingSharedText: String? = null
    @Volatile
    private var documentGeneration: Long = 0L
    private var pendingFileUpload: PendingFileUpload? = null
    private var pendingWebPermission: PendingWebPermission? = null
    private var activityResultGate = AndroidActivityResultGate()

    private fun invalidatePendingWebCallbacks() {
        pendingWebPermission?.request?.deny()
        pendingWebPermission = null
        pendingFileUpload?.callback?.onReceiveValue(null)
        pendingFileUpload = null
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        activityResultGate.finishFileChooser()
        val pending = pendingFileUpload
        pendingFileUpload = null
        if (pending == null) return@registerForActivityResult
        if (pending.documentGeneration != documentGeneration || !isTrustedAppPage) {
            pending.callback.onReceiveValue(null)
            return@registerForActivityResult
        }
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val data = result.data!!
            val uris = mutableListOf<Uri>()
            data.clipData?.let { clip ->
                for (i in 0 until clip.itemCount) {
                    uris.add(clip.getItemAt(i).uri)
                }
            } ?: data.data?.let { uris.add(it) }
            pending.callback.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
        } else {
            pending.callback.onReceiveValue(null)
        }
    }

    // Initial app permissions and WebView-originated permission requests must not
    // share an ActivityResultLauncher: their results have different authorization
    // contexts and must never consume each other's pending WebView request.
    private val initialPermsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { }

    private val runtimePermsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        activityResultGate.finishWebPermissionRequest()
        val pending = pendingWebPermission ?: return@registerForActivityResult
        pendingWebPermission = null
        if (!AndroidPermissionPolicy.isCallbackContextValid(
                expectedGeneration = pending.documentGeneration,
                currentGeneration = documentGeneration,
                isTrustedAppPage = isTrustedAppPage,
                origin = pending.origin,
                configuredServerUrl = configuredServerUrl,
            )
        ) {
            pending.request.deny()
            return@registerForActivityResult
        }
        val hasAudio = ContextCompat.checkSelfPermission(
            this@MainActivity,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
        val hasCamera = ContextCompat.checkSelfPermission(
            this@MainActivity,
            Manifest.permission.CAMERA,
        ) == PackageManager.PERMISSION_GRANTED
        val grantable = AndroidPermissionPolicy.filterGrantedResources(
            approvedResources = pending.approvedResources,
            hasAudioPermission = hasAudio,
            hasCameraPermission = hasCamera,
        )
        if (grantable.isNotEmpty()) {
            pending.request.grant(grantable)
        } else {
            pending.request.deny()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        activityResultGate = AndroidActivityResultGate(
            webPermissionRequestInFlight = savedInstanceState?.getBoolean(STATE_WEB_PERMISSION_IN_FLIGHT) ?: false,
            fileChooserInFlight = savedInstanceState?.getBoolean(STATE_FILE_CHOOSER_IN_FLIGHT) ?: false,
        )
        isScreenVisible = true
        CallNotificationService.dismiss(this)
        NotificationHelper.ensureChannels(this)
        configuredServerUrl = loadConfiguredServerUrl()
        captureShareIntent(intent)
        requestInitialPermissions()
        refreshFcmToken()
        refreshInstallationId()

        webView = WebView(this)
        setContentView(webView)

        val settings = webView.settings
        // The Next.js client requires JavaScript. This is not a general browser:
        // navigation is pinned to the normalized HTTPS origin, mixed content is
        // disabled, and the native bridge is origin/main-frame/document-bound.
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        // The Android file picker returns user-selected content:// URIs.
        // Keep content access for that explicit upload flow; local file:// access stays disabled.
        settings.allowContentAccess = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.userAgentString = settings.userAgentString + " HyperCordAndroid/3.0"

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        nativeBridge = AndroidScopedBridge(webView, {
            AndroidScopedBridge.Document(configuredServerUrl, documentGeneration, isTrustedAppPage, nativeDownloadToken)
        }, ::dispatchNativeRequest)
        nativeBridgeReady = nativeBridge.install(configuredServerUrl)
        // Never install the origin-blind legacy interface on unsupported WebViews.
        if (nativeBridgeReady) configureWebAuthn(settings)

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                documentGeneration++
                invalidatePendingWebCallbacks()
                // Native work is document-bound. Revoke its capability before any
                // new document can obtain one, including same-origin navigation.
                webAuthnAssociationGeneration++
                isTrustedAppPage = AndroidUrlPolicy.isTrustedAppPage(url, configuredServerUrl)
                webAuthnAssociationOrigin = if (isTrustedAppPage) trustedHttpsOrigin(url) else null
                webAuthnAssociationVerified = false
                nativeDownloadToken = null
                super.onPageStarted(view, url, favicon)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                val trusted = AndroidUrlPolicy.isTrustedAppPage(url, configuredServerUrl) &&
                    AndroidUrlPolicy.isTrustedAppPage(view?.url, configuredServerUrl)
                isTrustedAppPage = trusted
                if (trusted && view != null) {
                    if (nativeBridgeReady) {
                        val token = AndroidDownloadPolicy.newCapabilityToken()
                        nativeDownloadToken = token
                        // The WebMessageListener independently checks the source origin
                        // and main frame. The capability also binds requests to this document.
                        view.evaluateJavascript(
                            "Object.defineProperty(window, '__hcNativeDownloadToken', { value: '$token', configurable: true, writable: false }); window.dispatchEvent(new Event('hc-native-bridge-ready')); window.dispatchEvent(new Event('hc-webauthn-support-changed'));",
                            null,
                        )
                    }
                    deliverPendingSharedText(view)
                    verifyWebAuthnDomainAssociation(url.orEmpty(), view)
                } else {
                    webAuthnAssociationOrigin = null
                    webAuthnAssociationVerified = false
                    nativeDownloadToken = null
                }
                super.onPageFinished(view, url)
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (AndroidUrlPolicy.isAllowedInWebView(url, configuredServerUrl)) {
                    return false
                }
                if (AndroidUrlPolicy.isSafeExternalUrl(url)) {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
                return true
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler,
                error: android.net.http.SslError?,
            ) {
                // Certificate errors are never bypassed, including for a configured custom server.
                handler.cancel()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val originStr = request.origin?.toString()
                    if (!isTrustedAppPage ||
                        !AndroidUrlPolicy.isTrustedAppPage(originStr, configuredServerUrl)
                    ) {
                        request.deny()
                        return@runOnUiThread
                    }
                    val approved = AndroidPermissionPolicy.filterAllowedResources(request.resources)
                    if (approved.isEmpty()) {
                        request.deny()
                        return@runOnUiThread
                    }
                    val needed = mutableListOf<String>()
                    if (approved.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
                        ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.RECORD_AUDIO,
                        ) != PackageManager.PERMISSION_GRANTED
                    ) {
                        needed.add(Manifest.permission.RECORD_AUDIO)
                    }
                    if (approved.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
                        ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.CAMERA,
                        ) != PackageManager.PERMISSION_GRANTED
                    ) {
                        needed.add(Manifest.permission.CAMERA)
                    }
                    if (needed.isEmpty()) {
                        request.grant(approved)
                    } else {
                        if (!activityResultGate.tryBeginWebPermissionRequest()) {
                            request.deny()
                            return@runOnUiThread
                        }
                        pendingWebPermission?.request?.deny()
                        pendingWebPermission = PendingWebPermission(
                            request = request,
                            approvedResources = approved,
                            origin = originStr,
                            documentGeneration = documentGeneration,
                        )
                        try {
                            runtimePermsLauncher.launch(needed.toTypedArray())
                        } catch (_: Exception) {
                            pendingWebPermission = null
                            activityResultGate.finishWebPermissionRequest()
                            request.deny()
                        }
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                runOnUiThread {
                    if (request == null || pendingWebPermission?.request === request) {
                        pendingWebPermission = null
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                if (!isTrustedAppPage || !activityResultGate.tryBeginFileChooser()) {
                    // We completed this callback ourselves; returning false would
                    // ask WebView to perform its default completion as well.
                    filePathCallback.onReceiveValue(null)
                    return true
                }
                pendingFileUpload?.callback?.onReceiveValue(null)
                pendingFileUpload = PendingFileUpload(
                    callback = filePathCallback,
                    documentGeneration = documentGeneration,
                )
                return try {
                    val intent = fileChooserParams.createIntent()
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    pendingFileUpload = null
                    activityResultGate.finishFileChooser()
                    filePathCallback.onReceiveValue(null)
                    true
                }
            }
        }

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (AndroidUrlPolicy.isSafeExternalUrl(url)) {
                val req = DownloadManager.Request(Uri.parse(url)).apply {
                    setMimeType(mimeType)
                    addRequestHeader("User-Agent", userAgent)
                    setTitle(URLUtil.guessFileName(url, contentDisposition, mimeType))
                    setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_DOWNLOADS,
                        URLUtil.guessFileName(url, contentDisposition, mimeType)
                    )
                }
                val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                dm.enqueue(req)
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    moveTaskToBack(true)
                }
            }
        })

        webView.loadUrl(configuredServerUrl)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        CallNotificationService.dismiss(this)
        captureShareIntent(intent)
        if (isTrustedAppPage && ::webView.isInitialized) {
            deliverPendingSharedText(webView)
        }
    }

    // WebView WebAuthn is opt-in. Use the app-scoped mode only; the privileged browser mode
    // would let this embedded client authenticate arbitrary unrelated origins.
    private fun configureWebAuthn(settings: WebSettings) {
        webAuthnEnabled = false
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) return
        try {
            WebSettingsCompat.setWebAuthenticationSupport(
                settings,
                WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP,
            )
            webAuthnEnabled = WebSettingsCompat.getWebAuthenticationSupport(settings) ==
                WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP
        } catch (_: RuntimeException) {
            webAuthnEnabled = false
        }
    }

    private fun trustedHttpsOrigin(rawUrl: String?): String? {
        if (rawUrl.isNullOrBlank()) return null
        val uri = Uri.parse(rawUrl)
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrBlank()) return null
        val port = if (uri.port != -1 && uri.port != 443) ":${uri.port}" else ""
        return "https://${uri.host}$port"
    }

    private fun verifyWebAuthnDomainAssociation(rawUrl: String, view: WebView) {
        val origin = trustedHttpsOrigin(rawUrl) ?: return
        if (webAuthnAssociationOrigin != origin || trustedHttpsOrigin(view.url) != origin) return
        val generation = ++webAuthnAssociationGeneration

        Thread {
            val verified = webAuthnEnabled && fetchAndVerifyDigitalAssetLinks(origin)
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (generation != webAuthnAssociationGeneration) return@runOnUiThread
                if (!isTrustedAppPage || webAuthnAssociationOrigin != origin) return@runOnUiThread
                if (trustedHttpsOrigin(view.url) != origin) return@runOnUiThread

                webAuthnAssociationVerified = verified
                view.evaluateJavascript(
                    "window.dispatchEvent(new Event('hc-webauthn-support-changed'));",
                    null,
                )
            }
        }.start()
    }

    private fun fetchAndVerifyDigitalAssetLinks(origin: String): Boolean {
        val fingerprints = currentAppSigningFingerprints()
        if (fingerprints.isEmpty()) return false
        val connection = try {
            URL("$origin/.well-known/assetlinks.json").openConnection() as? HttpsURLConnection ?: return false
        } catch (_: Exception) {
            return false
        }
        return try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 5_000
            connection.readTimeout = 5_000
            connection.requestMethod = "GET"
            connection.setRequestProperty("Accept", "application/json")
            if (connection.responseCode != 200) return false
            if (connection.contentType?.substringBefore(';')?.trim()?.lowercase() != "application/json") return false

            val body = ByteArrayOutputStream()
            connection.inputStream.use { input ->
                val buffer = ByteArray(1024)
                var total = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > 16 * 1024) return false
                    body.write(buffer, 0, count)
                }
            }
            DigitalAssetLinksVerifier.isAssociated(
                body.toString(Charsets.UTF_8.name()),
                packageName,
                fingerprints,
            )
        } catch (_: Exception) {
            false
        } finally {
            connection.disconnect()
        }
    }

    @Suppress("DEPRECATION")
    private fun currentAppSigningFingerprints(): Set<String> {
        val signatures: Array<Signature> = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                    .signingInfo?.apkContentsSigners ?: emptyArray()
            } else {
                packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNATURES)
                    .signatures ?: emptyArray()
            }
        } catch (_: Exception) {
            return emptySet()
        }
        return signatures.mapNotNull { signature ->
            try {
                MessageDigest.getInstance("SHA-256").digest(signature.toByteArray())
                    .joinToString(":") { byte -> "%02X".format(byte.toInt() and 0xFF) }
            } catch (_: Exception) {
                null
            }
        }.toSet()
    }

    private fun loadConfiguredServerUrl(): String {
        val saved = getSharedPreferences(HyperCordFirebaseService.PREFS, Context.MODE_PRIVATE)
            .getString(HyperCordFirebaseService.KEY_SERVER_URL, null)
        return AndroidUrlPolicy.normalizeServerUrl(saved) ?: AndroidUrlPolicy.DEFAULT_SERVER_URL
    }

    private fun captureShareIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        if (intent.type?.startsWith("text/") == true) {
            val shared = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
            if (!shared.isNullOrEmpty()) {
                pendingSharedText = shared.take(8000)
            }
        }
    }

    private fun deliverPendingSharedText(view: WebView) {
        val text = pendingSharedText ?: return
        val quoted = JSONObject.quote(text)
        view.evaluateJavascript(
            "(function(){ if (typeof window.__hcNativeShareText === 'function') { window.__hcNativeShareText($quoted); return true; } return false; })();",
        ) { result ->
            if (result == "true" && pendingSharedText == text) {
                pendingSharedText = null
            }
        }
    }

    private fun refreshInstallationId() {
        runCatching {
            FirebaseInstallations.getInstance().id.addOnSuccessListener { fid ->
                if (!fid.isNullOrBlank()) {
                    getSharedPreferences(HyperCordFirebaseService.PREFS, Context.MODE_PRIVATE)
                        .edit()
                        .putString(HyperCordFirebaseService.KEY_INSTALLATION_ID, fid)
                        .apply()
                }
            }
        }
    }

    private fun refreshFcmToken() {
        FirebaseMessaging.getInstance().token.addOnSuccessListener { tok ->
            if (!tok.isNullOrBlank()) {
                getSharedPreferences(HyperCordFirebaseService.PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putString(HyperCordFirebaseService.KEY_FCM_TOKEN, tok)
                    .apply()
            }
        }
    }

    private fun requestInitialPermissions() {
        val perms = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CAMERA
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = perms.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            initialPermsLauncher.launch(missing.toTypedArray())
        }
    }

    override fun onResume() {
        super.onResume()
        isScreenVisible = true
        webView.onResume()
        webView.evaluateJavascript("window.__hcOnAppForeground && window.__hcOnAppForeground();", null)
    }

    private fun enterPipInternal(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        ) {
            return try {
                val params = PictureInPictureParams.Builder()
                    .setAspectRatio(Rational(16, 9))
                    .build()
                enterPictureInPictureMode(params)
            } catch (_: Exception) { false }
        }
        return false
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (inCallActive && !isInPictureInPictureMode) {
            enterPipInternal()
        }
    }

    override fun onPause() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode) {
            super.onPause()
            return
        }
        isScreenVisible = false
        webView.evaluateJavascript("window.__hcOnAppBackground && window.__hcOnAppBackground();", null)
        super.onPause()
    }

    override fun onStop() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode) {
            super.onStop()
            return
        }
        isScreenVisible = false
        webView.evaluateJavascript("window.__hcOnAppBackground && window.__hcOnAppBackground();", null)
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(STATE_WEB_PERMISSION_IN_FLIGHT, activityResultGate.webPermissionRequestInFlight)
        outState.putBoolean(STATE_FILE_CHOOSER_IN_FLIGHT, activityResultGate.fileChooserInFlight)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        documentGeneration++
        invalidatePendingWebCallbacks()
        webAuthnAssociationGeneration++
        isScreenVisible = false
        isTrustedAppPage = false
        webAuthnEnabled = false
        webAuthnAssociationOrigin = null
        webAuthnAssociationVerified = false
        nativeDownloadToken = null
        if (::nativeBridge.isInitialized) nativeBridge.close()
        super.onDestroy()
    }

    private fun dispatchNativeRequest(request: AndroidBridgeProtocol.Request): Any? {
        val args = request.args
        val prefs = getSharedPreferences(HyperCordFirebaseService.PREFS, Context.MODE_PRIVATE)
        return when (request.method) {
            "isWebAuthnSupported" -> isTrustedAppPage && webAuthnEnabled && webAuthnAssociationVerified
            "showNotification" -> {
                NotificationHelper.showPush(this, args.getString(0), args.getString(1), args.getString(2)); true
            }
            "getFcmToken" -> prefs.getString(HyperCordFirebaseService.KEY_FCM_TOKEN, null)
            "getInstallationId" -> prefs.getString(HyperCordFirebaseService.KEY_INSTALLATION_ID, null)
            "getServerUrl" -> configuredServerUrl
            "setServerUrl" -> switchNativeServer(args.getString(0))
            "saveKek" -> AndroidKeystoreVault.saveKek(this, args.getString(0))
            "loadKek" -> AndroidKeystoreVault.loadKek(this)
            "clearKek" -> { AndroidKeystoreVault.clearKek(this); true }
            "setCallNotifyMode" -> { prefs.edit().putString(HyperCordFirebaseService.KEY_CALL_NOTIFY_MODE, args.getString(0)).apply(); true }
            "setCallActive" -> { inCallActive = args.getBoolean(0); true }
            "enterPip" -> enterPipInternal()
            "saveBase64File" -> saveBase64File(request.token, args.getString(0), args.getString(1), args.getString(2))
            else -> error("Unknown native request")
        }
    }

    // Called only on the UI thread by the origin-scoped transport.
    private fun switchNativeServer(raw: String): Boolean {
        val normalized = AndroidUrlPolicy.normalizeServerUrl(raw) ?: return false
        if (normalized == configuredServerUrl) return true
        val previous = configuredServerUrl
        if (!nativeBridge.install(normalized)) {
            // Re-registration affects subsequent documents, never the existing
            // document. Revoke its capability and reload only the former origin.
            nativeBridgeReady = nativeBridge.install(previous)
            documentGeneration++
            invalidatePendingWebCallbacks()
            webAuthnAssociationGeneration++
            nativeDownloadToken = null
            isTrustedAppPage = false
            webAuthnAssociationVerified = false
            webAuthnAssociationOrigin = null
            webView.post { webView.loadUrl(previous) }
            return false
        }
        nativeBridgeReady = true
        documentGeneration++
        invalidatePendingWebCallbacks()
        webAuthnAssociationGeneration++
        nativeDownloadToken = null
        isTrustedAppPage = false
        webAuthnAssociationVerified = false
        webAuthnAssociationOrigin = null
        inCallActive = false
        configuredServerUrl = normalized
        getSharedPreferences(HyperCordFirebaseService.PREFS, Context.MODE_PRIVATE)
            .edit().putString(HyperCordFirebaseService.KEY_SERVER_URL, normalized).apply()
        webView.post { webView.loadUrl(normalized) }
        return true
    }

    private fun saveBase64File(
        capabilityToken: String?,
        filename: String?,
        mimeType: String?,
        base64Data: String?,
    ): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            !isTrustedAppPage ||
            !AndroidDownloadPolicy.matchesCapabilityToken(nativeDownloadToken, capabilityToken)
        ) {
            return false
        }
        val encodedData = base64Data ?: return false
        val expectedSize = AndroidDownloadPolicy.decodedBase64Size(encodedData) ?: return false

        var createdUri: Uri? = null
        var bytes: ByteArray? = null
        try {
            val safeName = AndroidDownloadPolicy.sanitizeFilename(filename)
            val decoded = android.util.Base64.decode(encodedData, android.util.Base64.NO_WRAP)
            bytes = decoded
            if (decoded.size != expectedSize || decoded.size > AndroidDownloadPolicy.MAX_BYTES) {
                return false
            }

            val values = android.content.ContentValues().apply {
                put(android.provider.MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(android.provider.MediaStore.Downloads.MIME_TYPE, AndroidDownloadPolicy.sanitizeMimeType(mimeType))
                put(android.provider.MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(
                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                values,
            ) ?: throw IllegalStateException("Unable to create Downloads entry")
            createdUri = uri

            val output = contentResolver.openOutputStream(uri, "w")
                ?: throw IllegalStateException("Unable to open Downloads entry")
            output.use {
                it.write(decoded)
                it.flush()
            }

            val publish = android.content.ContentValues().apply {
                put(android.provider.MediaStore.Downloads.IS_PENDING, 0)
            }
            if (contentResolver.update(uri, publish, null, null) <= 0) {
                throw IllegalStateException("Unable to publish Downloads entry")
            }

            runOnUiThread {
                android.widget.Toast.makeText(
                    this@MainActivity,
                    "Сохранено в Загрузки: $safeName",
                    android.widget.Toast.LENGTH_SHORT,
                ).show()
            }
            return true
        } catch (_: Exception) {
            createdUri?.let { uri ->
                try { contentResolver.delete(uri, null, null) } catch (_: Exception) {}
            }
            runOnUiThread {
                android.widget.Toast.makeText(
                    this@MainActivity,
                    "Ошибка сохранения файла",
                    android.widget.Toast.LENGTH_SHORT,
                ).show()
            }
            return false
        } finally {
            bytes?.fill(0)
        }
    }
}
