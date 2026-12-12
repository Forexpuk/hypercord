# Android WebView Passkeys

HyperCord's Android shell enables app-scoped WebAuthn through AndroidX WebKit and the Android Credential Manager. It deliberately does not enable `WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER`: that mode is intended for privileged browser applications and would broaden the app's origin authority.

## Runtime requirements

- AndroidX WebKit with `WebViewFeature.WEB_AUTHENTICATION` support (the app is built against WebKit 1.18.0).
- A current Android System WebView implementation that exposes the feature.
- HTTPS and a valid Digital Asset Links association for the WebAuthn RP domain.
- The package name `com.nexxrt.hypercord` and the SHA-256 fingerprint of the certificate that actually signs the installed app.

The native bridge reports whether the WebView feature is enabled. That is a runtime capability check, not proof that the current RP domain has passed Digital Asset Links verification. Credential Manager/WebView still enforces the association when a WebAuthn operation is attempted.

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

If Google Play App Signing is enabled, use the **app signing certificate** fingerprint shown by Play Console, not merely the upload-key fingerprint. A separately distributed debug build may need its own debug-certificate fingerprint in a non-production association. Multiple approved fingerprints can be listed in the same `sha256_cert_fingerprints` array.

Each custom server domain must publish its own association. Do not add a placeholder fingerprint: a guessed or upload-key-only fingerprint can make the feature appear configured while the installed application remains untrusted.

## Current deployment state

- `https://hc.nexxrt.com/.well-known/assetlinks.json` currently returns the HyperCord HTML application with HTTP 200, not a Digital Asset Links JSON document. Android app-scoped Passkeys therefore are not production-ready on this origin yet.
- `gazenwagen.nexxrt.com` did not resolve during this verification pass; the staging origin's association could not be checked.
- The release signing fingerprint was not read from CI secrets or a keystore. It must be obtained from the actual signed release artifact / Play Console and deployed before Android native Passkeys can be accepted as end-to-end verified.

Until the association is deployed, users can use Passkeys in a supported browser on Android (Chrome) or fall back to TOTP/recovery codes in the native app.
