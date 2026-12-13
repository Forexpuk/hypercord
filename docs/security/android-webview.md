# Android WebView trust boundary

HyperCord's Android client hosts the Next.js application in an Android `WebView`. JavaScript is required for the application; disabling it would make the client unusable. The WebView is not intended to be a general-purpose browser.

## Enforced controls

- `AndroidUrlPolicy.normalizeServerUrl` accepts HTTPS only, rejects user-info, trailing-dot hostnames and invalid ports, and reduces the configured URL to an exact origin.
- Top-level navigation is pinned to that configured origin. External HTTP(S) navigation is handed to the external browser; `file:`, `data:`, `javascript:` and lookalike origins are rejected by `AndroidUrlPolicy`.
- Mixed content is disabled. TLS certificate errors are explicitly cancelled; there is no user override or `proceed()` path.
- The native transport is `WebMessageListener`, not `addJavascriptInterface`. Its allowed-origin rule is the exact configured origin; the callback independently checks WebView identity, main-frame status, trusted document state, source origin, document generation and a random per-document capability token. Cross-origin frames do not receive the native bridge.
- Local `file://` access is disabled. `content://` access remains globally enabled because the Android file-picker flow returns user-selected content URIs. There is no per-URI `shouldInterceptRequest` allowlist yet; this is a residual Medium CodeQL finding, not a fully mitigated permission.
- The server CSP is same-origin by default, denies objects and framing by ancestors, and permits only the required Cloudflare challenge and YouTube frames. The Android navigation policy may still hand off external navigation; the bridge remains main-frame and exact-origin scoped.

## Outstanding CodeQL finding

CodeQL `java/android/websettings-javascript-enabled` (High, 7.8) reports the intentional JavaScript setting. The query's own guidance permits JavaScript when the WebView loads trusted content over HTTPS with certificate verification; the controls above implement that trust boundary. This does not eliminate the residual risk of a compromised or XSS-vulnerable configured server: its own scripts execute in the application origin and can invoke the origin-scoped native bridge, including operations that access local key material. The origin/main-frame checks prevent cross-origin and iframe access; they do not prevent same-origin XSS. The configured server is therefore part of the Android client's trusted computing base.

No CodeQL suppression or severity-threshold exception is applied. The High finding remains a merge blocker until the project owner explicitly accepts this documented server-trust boundary, or the client is re-architected so it no longer executes the remote application in a JavaScript-enabled WebView. The Medium `allowContentAccess` finding is retained because user-selected file uploads require `content://`; local file access has been disabled.

## Verification

`AndroidUrlPolicyTest` covers HTTPS-only origin normalization, exact-origin navigation, lookalike-host rejection, and rejection of `file:`, `data:` and `javascript:` URLs. `AndroidBridgeProtocolTest` covers request validation, document binding and capability-token checks. CI runs the Android Gradle unit tests and CodeQL Java/Kotlin analysis.
