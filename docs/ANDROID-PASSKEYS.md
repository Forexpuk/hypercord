# Android WebView Passkeys

HyperCord's Android shell enables app-scoped WebAuthn through AndroidX WebKit and the Android Credential Manager. It deliberately does not enable `WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER`: that mode is intended for privileged browser applications and would broaden the app's origin authority.

## Runtime requirements

- AndroidX WebKit with `WebViewFeature.WEB_AUTHENTICATION` support (the app is built against WebKit 1.18.0).
- A current Android System WebView implementation that exposes the feature.
- HTTPS and a valid Digital Asset Links association for the WebAuthn RP domain.
- The package name `com.nexxrt.hypercord` and the SHA-256 fingerprint of the certificate that actually signs the installed app.

The native bridge enables the web UI only after both the WebView feature and a runtime Digital Asset Links preflight succeed. The app fetches the current trusted origin's `assetlinks.json` over HTTPS with HTTP caching disabled and redirects refused, bounds the response size, requires JSON content, and aggregates the `delegate_permission/common.get_login_creds` fingerprints across every matching statement for the installed package. Every current signing-certificate SHA-256 fingerprint must be present. Async results are accepted only for the exact page-load generation and current WebView origin; a stale request from an earlier navigation/reload cannot overwrite the current result. Credential Manager/WebView still enforces the association when a WebAuthn operation is attempted; the preflight is an early fail-closed capability check, not a replacement for platform enforcement.

## Digital Asset Links deployment

For every origin used as a WebAuthn RP ID, publish this JSON at:

`https://<rp-domain>/.well-known/assetlinks.json`

```json
[
  {
    "relation": ["delegate_permission/common.get_login_creds"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.nexxrt.hypercord",
      "sha256_cert_fingerprints": [
        "<SHA-256 fingerprint of the installed app signing certificate>"
      ]
    }
  }
]
```

The endpoint must return HTTP 200 with JSON (not an HTML fallback), without a redirect. The fingerprint is public metadata, not a signing secret. Obtain it from the actual release APK/AAB signing certificate, for example:

```bash
apksigner verify --print-certs app-release.apk
```

If Google Play App Signing is enabled, use the **app signing certificate** fingerprint shown by Play Console, not merely the upload-key fingerprint. A separately distributed debug build may need its own debug-certificate fingerprint in a non-production association. Multiple approved fingerprints can be listed in the same `sha256_cert_fingerprints` array. If the installed package has multiple current signers, the association must include every one of them; matching only a subset is rejected.

Each custom server domain must publish its own association. Do not add a placeholder fingerprint: a guessed or upload-key-only fingerprint can make the feature appear configured while the installed application remains untrusted.

## Current deployment state

- `https://hc.nexxrt.com/.well-known/assetlinks.json` currently returns the HyperCord HTML application with HTTP 200, not a Digital Asset Links JSON document. The Android app's preflight therefore disables Passkeys on this origin until the association is deployed.
- `stage.hc.nexxrt.com` resolves through the system DNS resolver, but the configured proxy currently fails its HTTPS TLS handshake; the staging `assetlinks.json` response remains unverified and Android Passkeys stay disabled on this origin until a valid association is confirmed.
- The local `assembleRelease` output is `app-release-unsigned.apk`; no signed release artifact or published GitHub release is available in this repository. The release signing fingerprint was not guessed or taken from a debug/upload key. It must be obtained from the actual installed release artifact / Play Console and deployed before Android native Passkeys can be accepted as end-to-end verified.

Until the association is deployed, users can use Passkeys in a supported browser on Android (Chrome) or fall back to TOTP/recovery codes in the native app.
