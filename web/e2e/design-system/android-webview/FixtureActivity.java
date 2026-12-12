package com.nexxrt.hypercord.rc9fixture;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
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
    private FixtureWebView web;
    private static final class FixtureWebView extends WebView {
        volatile InputConnection connection;
        FixtureWebView(Activity activity) { super(activity); }
        @Override public InputConnection onCreateInputConnection(EditorInfo attributes) {
            InputConnection current = super.onCreateInputConnection(attributes);
            connection = current;
            return current;
        }
    }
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
        web = new FixtureWebView(this);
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
        String dimensions = "[" + web.getWidth() + "," + web.getHeight() + "]";
        WindowInsets insets = web.getRootWindowInsets();
        boolean imeVisible = insets != null && insets.isVisible(WindowInsets.Type.ime());
        web.evaluateJavascript("window.__androidRC9NativeSize = " + dimensions +
            "; window.__androidRC9ImeState = {visible:" + imeVisible + ",connection:" + (web.connection != null) +
            ",focus:" + web.hasFocus() + ",windowFocus:" + web.hasWindowFocus() + "}" +
            "; window.__androidRC9ImeReady = " + (imeVisible && web.connection != null && web.hasFocus()) +
            "; ({result:window.__androidRC9Result || null,gesture:window.__androidRC9Gesture || null," +
            "ime:window.__androidRC9ImeRequest || null})", value -> {
            if (finished) return;
            try {
                JSONObject state = new JSONObject(value);
                JSONObject result = state.optJSONObject("result");
                if (result != null) {
                    complete("RESULT " + result);
                    return;
                }
                JSONObject gesture = state.optJSONObject("gesture");
                if (gesture != null) {
                    dispatchGesture(gesture);
                    return;
                }
                JSONObject ime = state.optJSONObject("ime");
                if (ime != null) {
                    dispatchIme(ime);
                    return;
                }
                handler.postDelayed(this::poll, 100);
            } catch (Exception error) { complete("ERROR invalid fixture state " + error); }
        });
    }

    // Only the local, permission-free fixture can request native input. Events
    // are delivered directly to its own WebView, never to the device globally.
    private void dispatchGesture(JSONObject gesture) throws Exception {
        int id = gesture.getInt("id");
        double cssWidth = gesture.getDouble("width");
        double cssHeight = gesture.getDouble("height");
        double scale = web.getWidth() / cssWidth;
        if (id <= 0 || !Double.isFinite(scale) || scale <= 0 || !Double.isFinite(cssHeight) || cssHeight <= 0) {
            throw new IllegalArgumentException("Invalid fixture viewport");
        }
        // IME transitions can resize the view between the DOM measurement
        // and native delivery. Do not send stale coordinates into the view.
        if (Math.abs(web.getHeight() / scale - cssHeight) > 2) {
            web.evaluateJavascript("window.__androidRC9Gesture = null; window.__androidRC9GestureRejected = " + id,
                unused -> handler.postDelayed(this::poll, 100));
            return;
        }
        float x = (float)(gesture.getDouble("x") * scale);
        float y = (float)(gesture.getDouble("y") * scale);
        float endX = (float)(gesture.getDouble("endX") * scale);
        float endY = (float)(gesture.getDouble("endY") * scale);
        int duration = gesture.getInt("duration");
        if (id <= 0 || !Double.isFinite(scale) || scale <= 0 ||
            !inside(x, y) || !inside(endX, endY) || duration < 40 || duration > 1000) {
            throw new IllegalArgumentException("Invalid fixture gesture");
        }
        // Clear the request before dispatching it. Only one gesture may be
        // outstanding; the JS caller waits for the matching acknowledgement.
        web.evaluateJavascript("window.__androidRC9Gesture = null", ignored -> {
            if (finished || web == null) return;
            if (Math.abs(web.getHeight() / scale - cssHeight) > 2 || web.getWidth() != Math.round(cssWidth * scale)) {
                web.evaluateJavascript("window.__androidRC9GestureRejected = " + id,
                    unused -> handler.postDelayed(this::poll, 100));
                return;
            }
            long down = SystemClock.uptimeMillis();
            sendTouch(down, MotionEvent.ACTION_DOWN, x, y);
            int steps = (x == endX && y == endY) ? 1 : 12;
            for (int step = 1; step <= steps; step++) {
                final int index = step;
                handler.postDelayed(() -> {
                    if (finished || web == null) return;
                    float fraction = (float)index / steps;
                    sendTouch(down, index == steps ? MotionEvent.ACTION_UP : MotionEvent.ACTION_MOVE,
                        x + (endX - x) * fraction, y + (endY - y) * fraction);
                    if (index == steps) {
                        web.evaluateJavascript("window.__androidRC9GestureAck = " + id, unused ->
                            handler.postDelayed(this::poll, 100));
                    }
                }, (long)duration * step / steps);
            }
        });
    }

    // Use the InputConnection actually created by WebView for its system IME.
    // Only fixed synthetic operations are available; no arbitrary
    // input text, external activity or system-wide input injection.
    private void dispatchIme(JSONObject request) throws Exception {
        int id = request.getInt("id");
        String operation = request.getString("operation");
        if (id <= 0 || !("compose".equals(operation) || "commit".equals(operation) ||
            "append".equals(operation) || "finish".equals(operation))) {
            throw new IllegalArgumentException("Invalid fixture IME operation");
        }
        web.evaluateJavascript("window.__androidRC9ImeRequest = null", ignored -> {
            if (finished || web == null) return;
            final InputConnection connection = web.connection;
            WindowInsets insets = web.getRootWindowInsets();
            if (connection == null || !web.hasFocus() || insets == null ||
                !insets.isVisible(WindowInsets.Type.ime())) {
                complete("ERROR fixture IME not ready");
                return;
            }
            Handler inputHandler = connection.getHandler();
            if (inputHandler == null) inputHandler = handler;
            if (!inputHandler.post(() -> {
                boolean accepted = false;
                try {
                    switch (operation) {
                        case "compose": accepted = connection.setComposingText("Провер", 1); break;
                        case "commit": accepted = connection.commitText("Проверка", 1); break;
                        case "finish": accepted = connection.finishComposingText(); break;
                        case "append": accepted = connection.commitText("\nввода", 1); break;
                    }
                } catch (RuntimeException error) {
                    Log.i(TAG, "Fixture IME operation failed: " + error.getClass().getSimpleName());
                }
                final boolean ok = accepted;
                handler.post(() -> {
                    if (finished || web == null) return;
                    if (!ok) {
                        complete("ERROR fixture IME rejected " + operation);
                        return;
                    }
                    web.evaluateJavascript("window.__androidRC9ImeAck = " + id,
                        unused -> handler.postDelayed(this::poll, 100));
                });
            })) complete("ERROR fixture IME handler unavailable");
        });
    }

    private boolean inside(float x, float y) {
        return Float.isFinite(x) && Float.isFinite(y) && x >= 0 && y >= 0 &&
            x < web.getWidth() && y < web.getHeight();
    }

    private void sendTouch(long down, int action, float x, float y) {
        MotionEvent.PointerProperties properties = new MotionEvent.PointerProperties();
        properties.id = 0;
        properties.toolType = MotionEvent.TOOL_TYPE_FINGER;
        MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
        coords.x = x;
        coords.y = y;
        coords.pressure = action == MotionEvent.ACTION_UP ? 0f : 1f;
        coords.size = 0.1f;
        MotionEvent event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, 1,
            new MotionEvent.PointerProperties[]{properties}, new MotionEvent.PointerCoords[]{coords},
            0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        try {
            web.dispatchTouchEvent(event);
        } finally {
            event.recycle();
        }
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
