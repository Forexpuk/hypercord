package com.nexxrt.hypercord.rc9fixture;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import org.json.JSONObject;

/** Isolated, asset-only RC9 WebView engine fixture, not the shipping Activity. */
public final class FixtureActivity extends Activity {
    private static final String ORIGIN = "https://rc9-fixture.invalid";
    private static final String TAG = "HCRC9Fixture";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView web;
    private String run;
    private boolean started;
    private boolean finished;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        run = getIntent().getStringExtra("run");
        if (run == null || !run.matches("[a-f0-9]{32}")) {
            finish();
            return;
        }
        // Display only this synthetic fixture over a sleeping/locked screen;
        // never dismiss the keyguard, change its policy or access another app.
        if (android.os.Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        web = new WebView(this);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " HyperCordAndroid/2.0");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isLocal(request);
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!isLocal(request) || !"GET".equals(request.getMethod())) return missing();
                String path = request.getUrl().getPath();
                if (path == null || path.equals("/")) path = "/index.html";
                // Only bundled test files. No directory traversal or network fallback.
                if (!path.matches("/[A-Za-z0-9_./-]+") || path.contains("..")) return missing();
                try {
                    InputStream stream = getAssets().open("fixture" + path);
                    String type = path.endsWith(".js") ? "text/javascript" :
                        path.endsWith(".css") ? "text/css" :
                        path.endsWith(".html") ? "text/html" :
                        path.endsWith(".json") ? "application/json" : "application/octet-stream";
                    return new WebResourceResponse(type, "UTF-8", stream);
                } catch (IOException error) { return missing(); }
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (started || !url.equals(ORIGIN + "/")) return;
                started = true;
                try (InputStream input = getAssets().open("run.js")) {
                    ByteArrayOutputStream source = new ByteArrayOutputStream();
                    byte[] buffer = new byte[4096];
                    for (int n; (n = input.read(buffer)) != -1;) source.write(buffer, 0, n);
                    web.evaluateJavascript(new String(source.toByteArray(), java.nio.charset.StandardCharsets.UTF_8), null);
                    handler.post(FixtureActivity.this::poll);
                } catch (IOException error) { complete("ERROR " + error); }
            }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                complete("ERROR renderer terminated");
                return true;
            }
        });
        handler.postDelayed(() -> complete("ERROR fixture deadline"), 60_000);
        web.loadUrl(ORIGIN + "/");
    }

    private static boolean isLocal(WebResourceRequest request) {
        android.net.Uri uri = request.getUrl();
        return "https".equals(uri.getScheme()) && "rc9-fixture.invalid".equals(uri.getHost()) &&
            uri.getPort() == -1 && uri.getUserInfo() == null;
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void poll() {
        if (finished || web == null) return;
        web.evaluateJavascript("window.__androidRC9Result || null", value -> {
            if (finished) return;
            if (value == null || value.equals("null")) {
                handler.postDelayed(this::poll, 100);
                return;
            }
            try {
                JSONObject result = new JSONObject(value);
                complete("RESULT " + result);
            } catch (Exception error) { complete("ERROR invalid result " + error); }
        });
    }

    private void complete(String result) {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        Log.i(TAG, "run=" + run + " " + result);
        finish();
    }

    @Override protected void onDestroy() {
        finished = true;
        handler.removeCallbacksAndMessages(null);
        if (web != null) {
            web.stopLoading();
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
