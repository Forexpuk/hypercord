# Android native download bridge hardening — 2026-11-28

## Changes

- Gate the Android `saveBase64File` JavaScript bridge with a fresh 256-bit `SecureRandom` capability token issued only to the trusted top-level `https://hc.nexxrt.com` document. Validate the token with `MessageDigest.isEqual`; maintain origin state on the WebView thread rather than reading `WebView.url` from the JavaScript-interface worker thread.
- Validate canonical Base64 syntax and padding before decoding; reject malformed/noncanonical encodings and payloads above 16 MiB. Compare the decoded byte count to the prevalidated size.
- Sanitize filenames and MIME types, write through MediaStore's pending-row lifecycle, publish only after the complete write, delete partial rows on errors and zero decoded byte arrays after use.
- Pass the capability from Web only when the new native bridge has injected it. Probe `navigator.canShare({files})` before selecting the larger browser share path; otherwise use bounded native save or browser fallback.
- Add Kotlin unit coverage for capability tokens, origin policy, canonical Base64, malformed/oversized input and metadata sanitization.

## Verification

- Pure Kotlin policy + URL tests: **8/8 passed** using Kotlin 2.2.21 compiler and JUnit 4.13.2.
- Web TypeScript, 77 Vitest tests, 14 media-worker Node tests, npm audit (0 vulnerabilities) and production build passed.
- Full Android Gradle lint/unit/APK build could not start: no Android SDK platform/build-tools or `ANDROID_HOME`/`ANDROID_SDK_ROOT` exists on the current host. The branch remains unmerged pending that gate.
