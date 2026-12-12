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

Independent review after integrating main `c63c18b907a3b1b2b79c63d5aea5971cfea2c600`: verified both explicit file chooser cancellation branches return `true` and preserved both document-generation invalidation and the independent Digital Asset Links association-generation invalidation. On JDK 17 with compile SDK 35, strict Gradle dependency verification, debug runtime notice collection, lintDebug, testDebugUnitTest (26 tests across six suites, zero failures/errors/skips), assembleDebug and packaged licence verification passed. ADB reported no attached devices, so native WebView callback delivery, actual runtime permission prompts, and physical file picker behavior were not exercised. Hosted gates on the integrated head remain required. Gradle reported existing deprecation warnings for Gradle 10 compatibility.
