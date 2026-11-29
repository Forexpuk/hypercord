# AndroidX dependency-lock regression after AppCompat 1.8.0 — 2026-11-29

## Root cause

Dependabot PR #18 upgraded `androidx.appcompat` from 1.7.0 to 1.8.0. Its generated `android/app/gradle.lockfile` dropped the runtime configurations for `org.jetbrains.kotlin:kotlin-stdlib-common:2.2.10` while leaving the lint configurations. AGP 9.5's `:app:processDebugNavigationResources` task resolves that module from `debugRuntimeClasspath`; Gradle's dependency report emits it only as a constraint, so a normal lock refresh can silently remove the runtime entries.

On main commit `b6eab6705962f0b40637a67802162c966a010df9`, CI run `46245883825` failed `Client / Android`, and Security run `46245883797` failed `CodeQL / java-kotlin`. Both reported `LockOutOfDateException` for `kotlin-stdlib-common:2.2.10`. The Android failure was reproduced locally before changing the lockfile.

## Strict dependency verification findings

The AppCompat 1.8.0 dependency graph also introduced nine artifacts missing from `android/gradle/verification-metadata.xml`:

- `androidx.appcompat:appcompat:1.8.0` AAR and Gradle module metadata.
- `androidx.appcompat:appcompat-resources:1.8.0` AAR and Gradle module metadata.
- `androidx.collection:collection:1.4.2` Gradle module metadata.
- `androidx.collection:collection-jvm:1.4.2` Gradle module metadata.
- `androidx.profileinstaller:profileinstaller:1.4.0` AAR and Gradle module metadata.
- `org.jspecify:jspecify:1.0.0` Gradle module metadata.

Gradle generated 12 SHA-256 verification records across seven components. All 12 were independently checked against published repository sidecars: 10 Google Maven SHA-256 sidecars and 2 Maven Central SHA-256 sidecars. Strict verification was not disabled or bypassed.

## Changes

- Restored `debugRuntimeClasspath`, `debugUnitTestRuntimeClasspath`, and `releaseRuntimeClasspath` in the `kotlin-stdlib-common:2.2.10` lock entry.
- Added `scripts/tests/test_android_dependency_lock.py` to assert the runtime configurations remain locked. The test was run before the fix and failed with the three missing configurations; after the lock repair it passed.
- Wired the regression test into the required CI metadata job. The Security workflow already runs all `scripts/tests/test_*.py` tests.
- Added the 12 missing SHA-256 records to `android/gradle/verification-metadata.xml`.
- Normalized `android/gradlew.bat` in the Git index to LF while preserving CRLF in Windows worktrees according to `.gitattributes`. This removes a Linux-only dirty-worktree artifact without changing the Windows checkout content.

## Local verification

- Clean Gradle 9.9.2 / AGP 9.5.3 build with `--dependency-verification=strict`: `:app:lintDebug`, `:app:testDebugUnitTest`, `:app:assembleDebug`, and `:app:assembleRelease` passed.
- Android JVM tests: 15 passed, 0 failures, 0 errors, 0 skipped.
- Python repository suite: 33/33.
- Pinned Trivy source scan with dev dependencies and vulnerability/misconfiguration scanners: 0 High/Critical findings.
- `actionlint` and `git diff --check` passed.
- Debug APK and unsigned Release APK were produced. No production signing secrets were used.

Local Gradle used an ephemeral init script to route Maven Central through Google's Maven Central mirror because this host's direct Maven Central endpoint did not return valid artifacts. No project repository configuration was changed.

## Hosted verification

PR [#21](https://github.com/nexxrt/safkjkgfasgfkdjalkaffa/pull/21) is open on `fix/android-stdlib-runtime-lock`. Do not merge until fresh GitHub `CI / quality-gate` and `Security / security-gate` both pass on the exact PR head, including Android and Java/Kotlin CodeQL.
