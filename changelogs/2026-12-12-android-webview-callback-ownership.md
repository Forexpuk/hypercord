# Android WebView callback ownership — 2026-12-12

## Changes

- WebView permission requests now accept only audio/video capture resources, re-check current Android runtime grants, and validate the trusted origin and document generation before granting.
- Native permission and file-picker ActivityResult launches are serialized independently from startup permission prompts. In-flight state survives Activity recreation, and stale callbacks are invalidated on navigation/destruction.
- File chooser rejection and launch-failure paths now complete the callback exactly once and return `true` to WebView, retaining a single owner of callback completion. Intent creation is inside the guarded failure path so it cannot leave the chooser gate stuck.

## Security and compatibility impact

- Untrusted origins, unsupported WebView resources, overlapping requests, stale documents, and failed native launches fail closed. Existing successful trusted-origin audio/video capture and file selection remain supported.
- No backend API, persisted data format, or cryptographic protocol changes.

## Verification

- Strict Gradle dependency verification, Android lint, JVM unit tests, and Debug APK assembly passed before the callback-ownership correction; rerun on the corrected commit is required.
- Hosted CI on the preceding PR head failed once because Maven Central returned HTTP 429 for a Gradle BOM request. The subsequent head completed CI and Security successfully; the corrected head must also complete hosted checks.
