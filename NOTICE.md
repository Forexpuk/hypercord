# HyperCord notices

**Status: draft.** HNCL-1.0 grants no new rights until adopted under Section 7
of LICENSE. All rights reserved in first-party HyperCord material, except for
existing valid licences, other permissions, applicable law and the GitHub
Terms of Service. Third-party material remains governed by its own terms.

Project authors: Forexpuk and nexxrt.

Official upstream: https://github.com/nexxrt/safkjkgfasgfkdjalkaffa

Development repository: https://github.com/Forexpuk/hypercord

The proposed licence applies to authorised first-party code and documentation.
Distributed derivative works must retain attribution, remain under the same
licence and provide their complete corresponding source code free of charge.
Commercialisation is prohibited; see LICENSE for the permitted internal use,
unconditional donations and independent plugin boundaries.

## Proposed repository scope (Section 1)

The following path list defines the proposed first-party scope for review, not a
record of cleared rights or an effective grant. Only material owned or authorised
by the relevant licensor and included in the exact rights record verified under
Section 7 may be released under HNCL. A matching path is not evidence of ownership.

Candidate first-party source, build, deployment, tests, configuration and documentation:

- `android/`, `deploy/`, `linux/`, `scripts/`, `security/`, `server/`, `web/`, `windows/`.
- `plugins/packages/`, `plugins/sdk/`, `plugins/templates/` and `plugins/README.md`.
- `.githooks/`, `.github/actions/`, `.github/workflows/` and `.github/PULL_REQUEST_TEMPLATE.md`.
- `docs/`, `changelogs/`, and root files `AGENTS.md`, `AI_CONTRIBUTORS.md`, `AUTHORS.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `NOTICE.md`, `README.md`, `SECURITY.md`, `SPEC.md`, `TRADEMARKS.md`.
- Root build and configuration files `.dockerignore`, `.env.example`, `.gitattributes`, `.gitignore`, `.gitleaks-baseline.json`, `.gitleaks.toml`, `.release-please-manifest.json`, `Directory.Build.props`, `Dockerfile`, `VERSION`, `release-please-config.json`, and repository configuration `.github/dependabot.yml`, `.github/zizmor-1.33.1.txt`.

Exclusions take precedence over those candidate paths:

- All independently licensed and third-party material, including `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/gradle-wrapper.jar`, `android/third-party-notices/`, `linux/third-party-notices/` and `web/public/fonts/`. Preserve their original terms and notices; third-party evidence records are not newly licensed by their inclusion in this repository.
- Branding, images, fonts, media, logos and trademarks, including `hypercord_banner.png`, `linux/icons/`, `web/public/favicon.svg`, and Android launcher artwork `android/app/src/main/res/drawable/ic_launcher_fg.xml` and `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`, unless expressly authorised by a separate applicable notice.
- Generated metadata and build outputs, including `web/next-env.d.ts`, `web/.next/`, `web/out/`, dependency caches, generated notice inventories, APKs, archives, native executables and container images, are not blanket-licensed by their paths. A generated or bundled distribution can include both cleared first-party material under HNCL and independently licensed components under their own terms; review the actual inputs, output and accompanying notices before distribution. The tracked `linux/dist/index.html` is a source placeholder, not a blanket grant for generated Linux distribution contents.
- Material outside the listed candidate paths, material of unconfirmed provenance anywhere in those paths, and independently licensed plugins or contributions are not included by default. Existing valid rights remain intact. The four HNCL licence files state proposed terms; they are not evidence of rights clearance.

Before adoption, record the exact revision and authorised file or material scope,
including any exclusions within the listed paths, the applicable rights holders
and their necessary permissions. Keep unverified material outside the grant.
Until then, the reservation and draft status above remain in force.

## Third-party components

This notice is not a complete third-party licence inventory. Before publishing a release or redistributing a binary, maintainers must review all shipped dependencies and assets across Go, npm, Cargo, NuGet, Gradle, containers, and other packaging systems, and include every required licence text, copyright notice, attribution, and source offer. An SBOM or automated licence scan alone does not establish that all licence obligations have been satisfied. Machine-generated reports are triage inputs: reviewers must verify the actual licence texts, declared SPDX expressions, distribution terms, and bundled assets, including fonts and media that package scanners may not identify.

The following repository assets are explicitly outside the HNCL grant in this draft and must not be redistributed under HNCL alone: `hypercord_banner.png`, `linux/icons/icon.ico`, `linux/icons/icon.png`, `web/public/favicon.svg`, `web/public/fonts/geist-local.woff2`, and `web/public/fonts/geist-mono-local.woff2`. Their copyright and licence provenance must be confirmed, and any required separate notices or permissions must accompany a release that includes them.

The two Geist fonts identify version 1.900, copyright 2024 The Geist Project Authors, and SIL Open Font License 1.1 in their embedded font metadata. The upstream v1.9.0 licence text is preserved verbatim in [web/public/fonts/OFL.txt](web/public/fonts/OFL.txt), outside the HNCL grant, and is included in the static web distribution. See [the upstream licence](https://github.com/vercel/geist-font/blob/v1.9.0/OFL.txt). This addresses the missing accompanying licence text; exact upstream font-file provenance and any modifications still require confirmation.

The Unicode Emoji 15.1 catalog in `web/src/lib/emoji/emoji-15.1.json` contains only the fully-qualified character sequences and English names from [emoji-test.txt](https://www.unicode.org/Public/emoji/15.1/emoji-test.txt), copyright © 2023 Unicode, Inc. It is independently licensed, outside the HNCL grant. The accompanying [Unicode License V3](web/public/emoji/LICENSE.txt) is included in the static web distribution. No glyph artwork or private reference HTML is bundled.

The Go standard-library licence and patent grant are copied from the actual build toolchain into the server image at `/usr/share/licenses/hypercord/go/` and are distributed alongside the separately published Go CLI binaries as `hypercord-go-LICENSE.txt` and `hypercord-go-PATENTS.txt`. These third-party texts are outside HNCL. The linked Go module notices are collected from the exact module cache versions recorded in the built binaries, as `THIRD_PARTY_NOTICES.txt` in the same container directory and `hypercord-go-THIRD_PARTY_NOTICES.txt` alongside CLI release assets. This collection preserves original notice files but is not a legal review or complete notice set for operating-system packages.

Alpine operating-system components are independently licensed. The image build and release checks record actual package versions, source origins and available aports commit metadata for review. These time-limited inventory reports are not corresponding source or a source offer; required source and notice obligations remain a release blocker.

The Linux desktop archive packaging now collects original Rust crate notice files from the target-filtered Cargo resolution and includes an inventory with unresolved entries explicitly flagged, plus ELF dynamic dependency metadata. Original upstream licence texts for specific crates that omit them from their published archives are preserved in `linux/third-party-notices/`, outside the HNCL grant. Their manifest binds them to the locked crate checksums, exact upstream revisions and original Git blob and SHA-256 values. The collector verifies these bindings before inclusion; they do not establish legal clearance for other versions or components. This is a conservative candidate set including build/test dependencies, not proof of actual static linking or legal clearance. System libraries required on the host are not claimed to be included in the archive.

CI and signed Android release builds collect original notice files from resolved, locked runtime AAR/JAR artifacts (including nested JARs), and package the candidate inventory and notice text at `assets/hypercord-licenses/` in the APK. Missing notices and artifact-free components are explicitly flagged for review. Separately identified Maven POM evidence under `android/third-party-notices/` associates verified artifact fingerprints with publisher-declared licences and supplies the canonical Apache-2.0 text for matching artifacts. The original source header for the reviewed Guava listenablefuture version is also preserved. This does not resolve every copyright or NOTICE obligation. These are not a complete notice set or a determination of exact DEX contents.

Windows self-contained publish builds record the actual SDK-selected .NET runtime and host packs and the locked WebView2 SDK. Original notice files and the candidate inventory are distributed alongside the unchanged executable in `HyperCord-windows-notices.zip`; the bundle is not legal clearance or a complete link map. The separately installed WebView2 Runtime is not assumed to be bundled.

The static web client build records the third-party packages referenced by the production webpack browser compilation. CI and the container image include the generated web/out/licenses/CLIENT_LICENSE_INVENTORY.json and web/out/licenses/THIRD_PARTY_NOTICES.txt; the existing Geist OFL notice remains at web/out/fonts/OFL.txt. The generated package list is a conservative browser-bundle candidate inventory, not legal clearance.

See [the dependency and packaging audit](docs/THIRD_PARTY_LICENSE_AUDIT.md) for the recorded evidence and unresolved release obligations. This record is not a complete third-party notice set.
