# Third-party licence audit (draft evidence record)

**Not a legal clearance or a complete redistribution notice set.** This is an evolving evidence record for licensing PR #157, reviewed on 2026-12-11. Reconcile this record against the final release candidate, every target platform and architecture, and upstream notices before adoption. The proposed HNCL-1.0 remains ineffective; this document does not grant rights in third-party material.

## Evidence

- [Source licence inventory](https://github.com/Forexpuk/hypercord/actions/runs/48761804169/artifacts/16511655407): Trivy and cargo-license JSON. 917 third-party lockfile records, 47 without reported licence metadata; 870/917 have metadata. Excludes the two first-party root records. Counts are records, not unique shipped binaries.
- [Web artifact](https://github.com/Forexpuk/hypercord/actions/runs/48761846286/artifacts/16511815202), [Android debug APK](https://github.com/Forexpuk/hypercord/actions/runs/48761846286/artifacts/16510908214), [Windows executable](https://github.com/Forexpuk/hypercord/actions/runs/48761846286/artifacts/16510727952), [Linux archive](https://github.com/Forexpuk/hypercord/actions/runs/48761846286/artifacts/16509354125).
- [Earlier container inventory](https://github.com/Forexpuk/hypercord/actions/runs/48560055118/artifacts/16411473280) is evidence for the preceding head only, not the current build.

## Missing metadata triage

The 47 records are accounted for below. Classifications refer to observed lockfile configurations and build layout; a runtime-classpath entry is not proof of inclusion, and build-only classification is not a waiver of obligations if that tool is itself redistributed.

| Classification | Count | Evidence |
| --- | ---: | --- |
| Android release runtime candidates | 2 | releaseRuntimeClasspath |
| Android lint / test only | 21 | androidLintTool, unified-test-platform or debugUnitTest configurations |
| npm native platform build tooling / development candidates | 22 | Next SWC, Rolldown, optional/test tooling; static export copies web/out, not node_modules |
| Windows test-only | 1 | HyperCord.Tests/packages.lock.json |
| Windows runtime candidate | 1 | HyperCord.csproj and windows/packages.lock.json |

### Runtime candidates

| Component | Version | Evidence / status |
| --- | --- | --- |
| com.google.errorprone:error_prone_annotations | 2.26.0 | [Versioned Maven POM](https://central.sonatype.com/artifact/com.google.errorprone/error_prone_annotations/2.26.0) declares Apache-2.0. Collect actual JAR notices; verify inclusion in APK. |
| com.google.guava:listenablefuture | 1.0 | [Versioned Maven metadata](https://central.sonatype.com/artifact/com.google.guava/listenablefuture/1.0) declares Apache-2.0. Collect actual JAR notices; verify inclusion in APK. |
| Microsoft.Web.WebView2 | 1.0.4370.26 | Direct Windows SDK reference. [Microsoft distribution guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) distinguishes SDK components and Runtime. The exact NuGet package licence and redistributable notices still require retrieval and review; no SPDX classification is asserted. |

### Build and test candidates (not cleared for redistribution)

Android lint/test only: error_prone_annotations 2.50.0; failureaccess 1.0.3; guava 33.7.2-jre; listenablefuture 9999.0-empty-to-avoid-conflict-with-guava; jimfs 1.1; protobuf-java 3.25.5; istack-commons-runtime 3.0.8; FastInfoset 1.2.16; commons-codec 1.17.1; commons-io 2.16.1; commons-logging 1.2; jakarta.activation-api 1.2.1; jakarta.xml.bind-api 2.3.2; commons-compress 1.27.1; commons-lang3 3.16.0; httpclient 4.5.6; httpcore 4.4.16; httpmime 4.5.6; jaxb-runtime 2.3.2; txw2 2.3.2; hamcrest-core 1.3.

npm: six @next/swc packages (16.4.6: darwin-arm64, darwin-x64, linux-arm64-gnu, linux-arm64-musl, win32-arm64-msvc, win32-x64-msvc); fourteen @rolldown/binding packages (1.3.4: android-arm-eabi, android-arm64, darwin-arm64, darwin-x64, freebsd-x64, linux-arm-gnueabihf, linux-arm64-gnu, linux-arm64-musl, linux-ppc64-gnu, linux-s390x-gnu, openharmony-arm64, wasm32-wasi, win32-arm64-msvc, win32-x64-msvc); fsevents 2.3.3; napi-windows-process-start-time 0.1.0. The latter sixteen are marked Dev in the scanner package records. Confirm actual bundled modules and native build-tool exclusion; a lockfile dependency alone is not distribution evidence.

NuGet test-only: xunit.abstractions 2.0.3 (test project, IsPackable=false). Verify release output excludes test assemblies.

## Actual CI packaging findings

The inspected web ZIP (55 entries), APK (499 entries), Linux tarball (one executable) and Windows ZIP (one executable) contain no separately named licence/notice/copyright files. This is a packaging gap, not proof that no embedded notices exist, and CI artifacts are not proof of final release contents. Inspect .NET single-file bundled assemblies, Android DEX and resources, Rust linked crates and web bundles; collect corresponding notices and obligations.

The web ZIP contains the two Geist WOFF2 fonts with embedded version 1.900 and OFL-1.1 declarations. Their SHA-256 values match the following inspected artifact files; the Git blob IDs match the repository source at the reviewed head.

| File | SHA-256 |
| --- | --- |
| fonts/geist-local.woff2 | 3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e |
| fonts/geist-mono-local.woff2 | 5d93ee62680bbec1abc5405c2658311f9396f6f9a821ef8551ec463887e600d4 |

The upstream [v1.9.0 OFL.txt](https://github.com/vercel/geist-font/blob/v1.9.0/OFL.txt), blob `04e95fc550855eb44416b9db1f6722f5cb7342db`, matches the embedded copyright year and licence declaration. The accompanying text is now retained in legal/third-party/fonts/OFL.txt, with a CI check that the web export copies it unchanged. Exact upstream binary provenance or modification history has not been established. Do not remove the font metadata or apply HNCL-1.0 restrictions to these third-party fonts.

The previous container inventory identifies 18 Alpine packages, including GPL-2.0-only BusyBox, apk-tools, libapk, scanelf and related packages. It also enumerates modules for four Go binaries, but those binary package records lack licence fields. Review the matching Alpine package source and licence obligations (including applicable corresponding-source requirements), reconcile Go binary modules against the source inventory, and verify all target architectures. Merely redistributing separate GPL-covered OS packages in the container does not establish that HyperCord application code must be GPL-licensed.

## Go binary inventory reconciliation and notice preservation

Reconciliation of the previous container inventory against the source inventory matched all 29 distinct third-party module/version pairs reported in the four Go binaries. Of those 29, the scanner reports MIT for 17, BSD-3-Clause for 11, and ISC for one. The server and MCP binaries each report 29 modules, monitor migration reports eight, and Kanban bot reports four, excluding the first-party module and standard library. The source inventory contains three further modules not reported in those binaries. This is evidence for the earlier image only; verify the final image and collect the actual module notices, including any supplementary component notices.

The previous container reports standard library go1.27.4. The separately released CLI workflow specifies Go 1.26.11. The upstream [go1.27.4 LICENSE](https://github.com/golang/go/blob/go1.27.4/LICENSE) and [go1.26.11 LICENSE](https://github.com/golang/go/blob/go1.26.11/LICENSE) have the identical Git blob ID `2a7cf70da6e498df9c11ab6a5eaa2ddd7af34da4`; their PATENTS files also match (`733099041f84fa1e58611ab2e11af51c1f26d1d2`). The binary redistribution condition requires preservation of the copyright notice, conditions and disclaimer in accompanying materials.

The build now copies both notices from the effective GOROOT in the same module directory used to build the binaries. The runtime image carries them at /usr/share/licenses/hypercord/go/, with a checksum manifest validated in the container CI smoke path. The CLI release workflow uploads the two notice files alongside the existing binaries, includes them in SHA256SUMS and attestation subjects, and publishes them as separate release assets. Existing binary filenames and installer contracts are unchanged. These changes do not clear third-party Go module notices, other embedded third-party material, Alpine obligations, or the remaining platform packaging gaps.

## Build-time Go module notice collection

The collector reads Go build information from the actual target binaries, unions their module/version records, rejects replaced modules or missing checksums, and retrieves cached source for the exact recorded versions. It compares the module checksum recorded in the binary with the cache download metadata. It preserves root and nested conventional licence, copyright, notice, patent and attribution files, including LICENSES directories, and fails if a module lacks a root licence or has an empty or non-regular notice file. Output is sorted by module and relative file path. The collector does not infer SPDX terms, rewrite legal text, or claim to discover every possible obligation.

The container build runs it on all four target binaries. CLI packaging runs it on all six platform binaries and includes the resulting notice file in the release assets, checksum manifest and attestation subjects. The actual dependency set may vary by target architecture; therefore the collection is generated separately during each container build, rather than reusing a fixed lockfile report. The output must still be reviewed for nonstandard filenames, embedded third-party material, and any additional obligations. CI results for this implementation are pending.

## Alpine source provenance (container)

The historical amd64 image inventory records 18 installed packages from 11 source origins. Eight package records have GPL-2.0-only as their sole reported licence; one more (musl-utils) includes GPL-2.0-or-later together with MIT and BSD-2-Clause. Those nine binary-package records correspond to five source origins:

| Source origin | Version | Binary packages |
| --- | --- | --- |
| alpine-baselayout | 3.7.2-r1 | alpine-baselayout, alpine-baselayout-data |
| apk-tools | 3.0.11-r0 | apk-tools, libapk |
| busybox | 1.37.0-r32 | busybox, busybox-binsh, ssl_client |
| pax-utils | 1.3.9-r1 | scanelf |
| musl | 1.2.6-r3 | musl-utils (mixed licence metadata; inspect file-level scope) |

CA certificates and ca-certificates-bundle also have MPL-2.0 and MIT metadata. The other source origins are alpine-keys, alpine-base, openssl, tzdata and zlib. These are historical package versions, not a pin for future images.

The new inventory step copies the installed APK database from a created but never started container. It matches the database package names, versions and architectures against Trivy, verifies the image config ID, preserves the raw licence expression (rather than treating a flattened list as AND or OR), and records the APK origin and aports repository commit where present. Missing or malformed commit metadata is left unresolved, never invented. CI records the locally built amd64 image; the release workflow records both platforms of the same candidate digest before promotion. Its raw database, Trivy report and source map are uploaded as time-limited audit artifacts. The parser was locally tested against six unit tests and the historical Trivy report with a synthetic matching installed database; extraction from actual amd64/arm64 images has not yet been verified.

The [Alpine aports repository](https://gitlab.alpinelinux.org/alpine/aports) contains packaging recipes and associated patches; [APK package metadata documentation](https://github.com/alpinelinux/apk-tools/blob/master/doc/apk-package.5.scd) describes the repository commit field. These references and the source map are leads, not complete corresponding source. GPLv2 section 3 requires an applicable source distribution mechanism, not merely an SPDX label or link to a moving upstream branch. Before adopting HNCL-1.0 and distributing covered releases, retrieve and review the exact upstream sources, Alpine patches, configs, build/install scripts, licence notices and applicable additional material for the actual packages and architectures. Publish or otherwise provide the required corresponding source in a manner compliant with the applicable terms; retain durable access independent of expiring CI artifacts. Do not make a source offer on behalf of the authors before they have actually arranged fulfilment. Separate OS package redistribution does not, by itself, put independent HyperCord code under GPL.

## Rust Linux desktop licence candidates

The historical Cargo report contains 476 third-party package/version records. 277 declare Apache-2.0 OR MIT, 114 MIT, 18 Unicode-3.0 and five MPL-2.0; the remaining 62 have other expressions. MPL-2.0 candidates are cssparser 0.38.0, cssparser-macros 0.7.1, dtoa-short 0.3.5, option-ext 0.2.0 and selectors 0.41.0. r-efi 5.3.0 and 6.0.0 report Apache-2.0 OR LGPL-2.1-or-later OR MIT, not a mandatory LGPL condition. Multi-licence AND expressions include brotli, dpi and unicode-ident. These are historical resolved candidates, not evidence that every package is linked. For MPL-covered files actually distributed in executable form, verify the corresponding Source Code Form availability and notices required by [MPL 2.0 sections 3.1–3.2](https://www.mozilla.org/en-US/MPL/2.0/); do not apply HNCL-1.0 restrictions to MPL-covered source.

The actual historical Linux archive contains only hypercord-linux. readelf -d reports 15 NEEDED entries: libgdk-3.so.0, libgdk_pixbuf-2.0.so.0, libcairo.so.2, libgobject-2.0.so.0, libglib-2.0.so.0, libdbus-1.so.3, libwebkit2gtk-4.1.so.0, libgtk-3.so.0, libsoup-3.0.so.0, libgio-2.0.so.0, libjavascriptcoregtk-4.1.so.0, libgcc_s.so.1, libm.so.6, libc.so.6 and ld-linux-x86-64.so.2. These libraries are not separate files in the examined tarball. Review linking obligations, runtime library versions, and any bundled code separately. The Tauri configuration mentions deb and AppImage, but the inspected CI/release path builds a raw ELF and tarball, not those packages; any future AppImage or deb distribution requires a separate review.

CI and release packaging now generate a locked Cargo metadata resolution filtered to the Linux x86_64 target with tauri-gui enabled. The collector walks the resolved graph, preserving conventional original notice texts and declared license-file paths from registry crates. It records SHA-256 per text and preserves raw SPDX expressions. Missing notice candidates are explicitly flagged for review rather than silently treated as cleared. The archive retains the existing executable name and adds licenses/RUST_THIRD_PARTY_NOTICES.txt, licenses/CARGO_LICENSE_INVENTORY.json and licenses/ELF_DYNAMIC.txt. The graph deliberately includes build and test candidates; no claim of an exact link map is made. Local fixture tests cover preservation, determinism, missing/empty notices, declared nonstandard paths, path escapes, symlinks and unsupported sources. The actual Linux archive and notice collection were subsequently verified in CI; see the dated evidence below.

## Android runtime notice collection

At the reviewed lockfile revision the debugRuntimeClasspath and releaseRuntimeClasspath each have 96 identical package/version records, including BOM and constraint entries; the historical full Gradle inventory also includes lint/test/build tooling. The downloaded debug APK has 499 ZIP entries and no separately named LICENSE, NOTICE, LICENCE, COPYRIGHT or oss_ notice entry. This does not rule out embedded notices.

The Android app now provides explicit variant-specific Gradle audit tasks that resolve the locked runtime graph and export the selected artifact paths. CI and signed release workflows run these with strict dependency verification, then collect conventional notices from AAR/JAR files and nested classes.jar/libs JARs without extracting archive paths. Records include package coordinates, archive and notice SHA-256 values, and unresolved flags for absent notice text or artifact-free components, including BOMs. The collector rejects unlocked artifacts, unsafe/duplicate ZIP entry names and oversize inputs. Empty placeholder notice files are preserved and explicitly counted as missing notice text rather than aborting the inventory. Generated assets are placed in the corresponding build-directory source set before assemble; CI verifies that both files appear exactly once and byte-identically in the produced APK. The release collection is done before materialising signing secrets. Ordinary local builds do not run the collector automatically; run the explicit audit task and collection command before packaging a local distributable build.

Six Python fixture tests passed locally, including nested JARs, original bytes, absent and empty notices, unlocked inputs, malformed archives, and positive/negative APK ZIP verification. Actual Gradle/Android SDK debug assembly and notice packaging passed in CI; release signing remains unverified. Review actual generated unresolved records, including error_prone_annotations and listenablefuture, and retrieve any missing upstream notices from the exact selected versions. Distinguish platform/BOM metadata from distributed material and reconcile against actual APK DEX/resources; Google Play Services and Firebase terms need separate review. Do not equate the candidate inventory with legal clearance.

## Windows self-contained publish notices

The application lockfile has one unique direct NuGet package, Microsoft.Web.WebView2 1.0.4370.26, in both target entries. The test project has a separate lockfile and is excluded from this collection. The publish workflow uses .NET 10 SDK, self-contained win-x64, PublishSingleFile and IncludeNativeLibrariesForSelfExtract; the runtime pack versions are selected by the SDK, not recorded in the application's package lockfile. Microsoft describes the [SDK and separately installed WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/platform-components) and the [distribution process](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution). This does not establish that the exact SDK version's terms have been reviewed.

The explicit MSBuild publish hook records package-directory metadata for the resolved runtime and host packs. The collector requires Microsoft.NETCore.App.Runtime.win-x64, Microsoft.WindowsDesktop.App.Runtime.win-x64 and Microsoft.NETCore.App.Host.win-x64, and also accepts additional SDK-selected Microsoft runtime/host packs such as Microsoft.AspNetCore.App.Runtime.win-x64. Every pack is recorded with its exact directory and version; unknown package naming patterns are rejected. It reads the win-x64 restore target and locked WebView2 version, reconciles the NuGet content hash from locked restore, project.assets.json and .nupkg.metadata, and independently compares the raw NUPKG SHA-512 with the cache's .nupkg.sha512. These are distinct hashes for signed packages, as documented by [NuGet](https://github.com/NuGet/Home/wiki/Nupkg-Metadata-File); the collector relies on NuGet for locked restore and signature handling and does not implement its own signature verifier, and preserves original conventional notice files plus any explicitly declared nuspec licence file. Licence declarations and SHA-256 of original texts are recorded; missing texts remain flagged for review. The SDK's [runtime pack licensing documentation](https://github.com/dotnet/runtime/blob/main/docs/project/licensing-assets.md) describes the licence and third-party notice assets.

CI and release publication produce the deterministic HyperCord-windows-notices.zip sidecar, with original notice files and inventory. Release publication preserves the existing EXE filename, includes the sidecar in SHA256SUMS, build attestation, versioned release and rolling Windows alias, and publishes a sidecar checksum. This collects package candidates, not an exact single-file bundle manifest or a legal clearance. Review the exact SDK's redistribution conditions, actual .NET pack notices and any missing texts. The first Windows CI publish exposed an additional SDK-selected Microsoft.AspNetCore.App.Runtime.win-x64 pack. The collector now records all SDK-selected Microsoft runtime/host packs matching the target naming pattern, while requiring the core, WindowsDesktop and app-host packs and rejecting unknown names. Eight local Python fixture tests pass, including the additional runtime pack, a signed-package-shaped ZIP fixture with differing content and raw archive hashes, cache and raw hash mismatches, missing packs, path escape rejection, missing declared licences, deterministic ZIP generation and original notice bytes. The fixture is not a cryptographically signed NuGet package. Actual Windows MSBuild publish and locked WebView2 restore have passed in CI; release signing remains unverified.

## Web client browser-bundle notices

The reviewed web/package-lock.json v3 contains 203 third-party package records, of which 88 are not marked dev/devOptional. Seventeen production-candidate lock records omit a licence field; this is a lockfile metadata gap, not proof that the installed package manifests lack licence declarations. The production-candidate lock records include 14 optional sharp/libvips platform packages with LGPL-3.0-or-later in their declared expressions: 10 libvips packages, one sharp-wasm32 package with a combined expression, and three Windows sharp packages with combined expressions. These are platform-optional build/install candidates, not evidence that they ship in the browser bundle. The Dockerfile uses a builder stage and copies only web/out into the final runtime image, not node_modules.

The static site is built with Next.js 16.4.6 using the webpack client compilation and static export. A custom build-only webpack plugin records nested client module identifiers from compilation stats; it does not change module resolution or emitted assets. After build, the collector maps every node_modules identifier to the exact package-lock v3 entry, checks the installed package manifest name/version, and rejects unmapped package paths, lock/manifest licence conflicts, symlinked package roots and symlinked notice files. It collects conventional notices and licence directories from referenced package directories, preserving original bytes and SHA-256 values. The generated JSON records package version, lock integrity, declared licence fields, module occurrence count and missing metadata/notices. Missing information is surfaced for human review, never interpreted as permission.

Eight local Node fixture tests pass, covering nested package resolution, original notice-byte preservation, fail-closed handling of unmapped modules, lock/manifest version mismatch and licence conflicts, missing metadata/notices, symlink rejection, deterministic webpack module inventory output, and end-to-end CLI output generation. CI runs the same tests, performs collection after the production build, verifies the files exist in the static export, and uploads web/out for server E2E. The Docker web-builder stage runs the same collector and asserts the two notice files exist before copying the static site into the final image. The existing Geist OFL file remains separately shipped at /fonts/OFL.txt and continues to be checked byte-for-byte. This covers browser webpack modules only; inspect manually copied third-party assets and actual final container contents as part of release review. The actual Next build, module inventory and multi-architecture container build subsequently passed in CI; see the dated evidence below.

## Actual CI package inventories (2026-12-11)

The full CI workflow was dispatched against commit f20d16aa9657b04bda855a098e614138778d7a44; see [run 48770247632](https://github.com/Forexpuk/hypercord/actions/runs/48770247632). The multi-architecture container build/scan, Linux client, web client, server/web integration, version metadata and conventional-title jobs passed. Android and Windows failed during the first platform integration attempt; both failures were traced to packaging integration (Android SourceSet rejecting a Gradle Provider, and the Windows collector's too-narrow runtime-pack allowlist). The Android SourceSet now receives concrete build directories, and the Windows collector now records additional SDK-selected Microsoft runtime/host packs. These fixes are in later commits and require a fresh CI run.

The downloaded [web static artifact](https://github.com/Forexpuk/hypercord/actions/runs/48770247632) contains 58 files, including fonts/OFL.txt and both generated notice files. Its actual client compilation inventory contains 12 packages and reports zero missing licence metadata and zero missing notice files:

| Package | Version | Declared licence |
| --- | --- | --- |
| @noble/ciphers | 2.4.0 | MIT |
| @noble/curves | 2.4.0 | MIT |
| @noble/hashes | 2.4.0 | MIT |
| @noble/post-quantum | 0.7.1 | MIT |
| @swc/helpers | 0.5.23 | Apache-2.0 |
| dijkstrajs | 1.0.3 | MIT |
| lucide-react | 1.77.0 | ISC |
| next | 16.4.6 | MIT |
| qrcode | 1.5.4 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| scheduler | 0.28.0 | MIT |

The Next package contributes 134 collected notice files because its distribution contains separately attributed bundled components. The report is based on actual production webpack client module identifiers, not all 88 production-candidate lock entries.

The downloaded [container inventory artifact](https://github.com/Forexpuk/hypercord/actions/runs/48770247632) contains an actual amd64 APK database and source map: 18 installed package records from 11 source origins. The source map status is inventory_only_not_corresponding_source. Key source origins and packaging commits are:

| Alpine source origin | Version | Binary packages | Declared licence | Exact aports packaging commit |
| --- | --- | --- | --- | --- |
| alpine-baselayout | 3.7.2-r1 | alpine-baselayout, alpine-baselayout-data | GPL-2.0-only | [60a7585](https://gitlab.alpinelinux.org/alpine/aports/-/commit/60a7585bbab2fa0f762504eb617dbca90216e31f) |
| apk-tools | 3.0.12-r0 | apk-tools, libapk | GPL-2.0-only | [73569f2](https://gitlab.alpinelinux.org/alpine/aports/-/commit/73569f2a42a87e75f6b6c78ac0531680e1272188) |
| busybox | 1.37.0-r32 | busybox, busybox-binsh, ssl_client | GPL-2.0-only | [b52cea3](https://gitlab.alpinelinux.org/alpine/aports/-/commit/b52cea3aa8201f39769a614bd1a3d422eafc8a1c) |
| pax-utils | 1.3.9-r1 | scanelf | GPL-2.0-only | [c61801e](https://gitlab.alpinelinux.org/alpine/aports/-/commit/c61801eeacb3ffcd9c2025b09e402153bb93fb39) |
| musl | 1.2.6-r3 | musl, musl-utils | MIT; musl-utils metadata is MIT AND BSD-2-Clause AND GPL-2.0-or-later | [8f79d39](https://gitlab.alpinelinux.org/alpine/aports/-/commit/8f79d39391b46d6dbf1800fb68b8212a21d5ee2e) |
| ca-certificates | 20261020-r0 | ca-certificates, ca-certificates-bundle | MPL-2.0 AND MIT | [e78f598](https://gitlab.alpinelinux.org/alpine/aports/-/commit/e78f5987166c6ffbe23f6472e2e8f040298fe2da) |

The other origins in the same inventory are alpine-keys, alpine-base, openssl, tzdata and zlib. The packaging commit identifies the exact Alpine recipe/patch revision; it is not itself the complete corresponding source. For the GPL packages, retrieve the upstream source archives named by each APKBUILD, all applied patches, configuration and build/install scripts, and preserve the applicable notices. The ca-certificates MPL-2.0 AND MIT files and the mixed musl-utils expression require file-level review. The CI artifact is amd64 only; the release source inventory must be reconciled separately for arm64. Do not treat these inventory links as a source offer or as proof that source-distribution obligations have been fulfilled.

## Follow-up CI and upstream notice reconciliation (2026-12-11)

[CI run 48771857527](https://github.com/Forexpuk/hypercord/actions/runs/48771857527) passed the Windows, Linux, Web, Go, multi-architecture container and server/web integration jobs. Android failed because a resolved dependency included an empty notice. The collector was corrected to preserve and flag empty texts. [CI run 48773546560](https://github.com/Forexpuk/hypercord/actions/runs/48773546560), at commit 7ba729e613176d3a96b16bdca47a48510c3a456b, passed the Android debug assembly and byte-for-byte notice verification. These are CI artifact checks, not release signing or adoption approval.

| Actual downloaded CI artifact | Inventory candidates | Candidates without notice text |
| --- | ---: | ---: |
| Web static export | 12 | 0 |
| Linux x86_64 tarball | 337 | 6 |
| Windows self-contained publish | 5 | 1 |
| Android debug APK | 96 | 76 |

Android includes 12 artifact-free resolved components and 64 artifact-bearing records without a nonempty notice; nine empty notice entries occur in the report. The APK contains both generated files under assets/hypercord-licenses/. The notice text is 1,591,658 bytes, SHA-256 43529ac07ccec4530ce09b076aee7feaaa23e98edd3d2cd78d37913b135e229b. Do not equate an artifact-free component (e.g. BOM) with code embedded in the APK. Resolve the remaining artifact-bearing entries from exact upstream releases and examine actual DEX/resources.

The Windows artefact includes HyperCord.exe and HyperCord-windows-notices.zip. The latter records Microsoft.Web.WebView2 1.0.4370.26 and four Microsoft runtime/host packs, all version 10.0.15. Four candidates have notice files. Microsoft.NETCore.App.Host.win-x64 lacks both declarations and notice files in the exported directory. The WebView2 SDK package contributes LICENSE.txt and NOTICE.txt, including a BSD-style redistribution notice. Do not infer the host pack's terms from the runtime pack's MIT metadata: review the exact SDK distribution and [version-specific .NET licensing model](https://github.com/dotnet/runtime/blob/v10.0.15/docs/project/licensing-assets.md).

The Linux tarball contains the executable, ELF dependency report, and both generated Rust notice files. The six crates lacking notices were independently downloaded from crates.io and their complete archive SHA-256 values were checked against linux/Cargo.lock. All six archives omitted conventional licence/notice files. Five are now supplemented with original upstream texts fetched at the exact revisions recorded in their .cargo_vcs_info.json:

| Locked crate | Exact upstream source revision |
| --- | --- |
| alloc-stdlib 0.3.0 | [dropbox/rust-alloc-no-stdlib](https://github.com/dropbox/rust-alloc-no-stdlib/tree/0a81fd6928ea3b33c8cd484aa4575d50ffb98012) |
| dlopen2 0.8.2 and dlopen2_derive 0.4.3 | [OpenByteDev/dlopen2](https://github.com/OpenByteDev/dlopen2/tree/cc80e4a0a90d499b677fdf7743699b4b3a43a989) |
| libappindicator-sys 0.10.0 | [tauri-apps/libappindicator-rs](https://github.com/tauri-apps/libappindicator-rs/tree/d9cfa26a20f9f1f91869d0253acd7d5adeda9999) |
| tauri-plugin 2.8.0 | [tauri-apps/tauri](https://github.com/tauri-apps/tauri/tree/9379ff12ec0d87b969bb3e845acc5e34f19f5b31) |

Six unique upstream licence files are preserved byte-for-byte under legal/third-party/linux/ and bound to the exact crate versions, locked checksums, source repository/revision/path, and original Git blob IDs and SHA-256 digests in manifest.json. The collection rejects mismatched lock records, changed notices, unsafe paths and mismatched crate VCS metadata. Both CI and release pass the same supplement manifest and lockfile. Nine local collector tests passed, including original upstream byte preservation and negative provenance tests. The new full Linux build/packaging still requires CI verification. These supplements do not certify every licence obligation.

The sixth crate, selectors 0.41.0, identifies MPL-2.0 in its crate manifest and source headers at [servo/stylo revision 34d25f7](https://github.com/servo/stylo/blob/34d25f741765a0bdb894f8271852e633299352d8/selectors/lib.rs). No corresponding standalone upstream licence file was located at the examined paths. Keep the missing-notice flag until the MPL notice/source availability requirements for the actual distributed code have been addressed. Do not substitute an unrelated licence file merely to make the inventory green.

## Android Maven evidence and supplementary licence text (2026-12-11)

The 76 previously unresolved notice-text records were reconciled against the exact published Maven POMs from Google Maven or Maven Central. All 76 downloaded POMs matched the local Gradle-cache bytes. The 64 artifact-bearing records had 67 artifact occurrences (64 unique coordinate/name/hash combinations; three duplicate occurrences); every occurrence matched SHA-256 verification metadata. Twelve other records had no resolved artifact in this runtime configuration, including BOM and multiplatform metadata components. Do not equate POM packaging declarations with actual APK inclusion.

Of the 64 artifact-bearing records, 62 directly declare Apache-2.0 through the POM name and canonical Apache URL, one declares BSD-3-Clause, and one (`com.google.guava:listenablefuture:1.0`) has no direct licence element. The latter's exact parent POM (`guava-parent:26.0-android`) declares Apache-2.0, and the downloaded exact-version source JAR includes the original Apache-2.0 copyright header for ListenableFuture.java. Preserve that header, not a fabricated copyright statement. The exact upstream `-sources.jar` downloads succeeded for 61 of the 64 candidates; three Firebase artifact coordinates returned HTTP 404. The downloaded archives did not expose a conventional standalone licence/notice filename under the examined naming rule. This does not establish that they have no embedded or separate upstream attribution obligations.

`legal/third-party/android/manifest.json` preserves the original POM XML, Maven URLs, SHA-256 values, source archive evidence and reviewed artifact fingerprints. The Apache Software Foundation's [canonical text](https://www.apache.org/licenses/LICENSE-2.0.txt) is preserved byte-for-byte, SHA-256 cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30. The collector validates the original POM hashes and coordinates, checks POM hashes against Gradle verification metadata when a POM pin exists, and requires pinned binary fingerprints. Unpinned POM hashes are recorded as independently fetched publisher evidence, not falsely described as Gradle-verified. The Guava exception is scoped to the exact reviewed coordinate and checks the parent POM and source header evidence. A changed artifact set cannot inherit the supplementary licence text. The canonical Apache text is appended once with the matching coordinates; the original embedded-notice missing flags and the need for review are retained. The manifest is tied to locked versions and must be refreshed when they change. This supplements the full licence text requirement of Apache-2.0; it is not proof that all section 4 attribution/NOTICE obligations are satisfied.

Local strict Gradle resolution of both debugRuntimeClasspath and releaseRuntimeClasspath produced 96 records, 63 matched Apache-2.0 supplements, 12 artifact-free records, zero fingerprint mismatches, and one artifact-bearing record without original or supplementary licence text: androidx.datastore:datastore-preferences-external-protobuf:1.1.7 (BSD-3-Clause). Its source JAR contains no Java/Kotlin source files; identify the exact upstream protobuf material and copyright/notice text rather than copying a generic BSD template. Local Gradle lintDebug, testDebugUnitTest and assembleDebug succeeded using the installed SDK 34. APK verification confirmed both generated files byte-for-byte; the 1,606,694-byte notice file has SHA-256 bc2c0ea97cd3e912edee6bbd786ec0a26b69582aca6dba0344038a9cc3527a80. Eleven local collector tests passed. Release runtime resolution was tested, but release assembly/signing and actual device runtime were not tested. Existing Gradle 10 compatibility and Kotlin deprecation warnings remain unrelated to this change.

## Release blockers

- Retrieve remaining upstream licence/notice files from locked packages; complete Android attribution review, retrieve the missing BSD-3-Clause original text, and review the 12 artifact-free components, Windows app-host pack terms, the selectors crate, WebView2 redistribution terms and actual included components.
- Resolve MPL/EPL/LGPL and other nontrivial licence expressions; distinguish OR alternatives from AND obligations. Inspect static linking, source availability, any modifications and the actual distribution method.
- Prepare an accurate per-platform notice set and satisfy applicable source distribution/source offer obligations. Include relevant .NET runtime, Go toolchain/runtime, JavaScript bundle, and OS package notices even where not enumerated by application lockfiles.
- Confirm provenance for project branding and other bundled assets; distinguish third-party assets from first-party material.
- Package notices alongside Linux/Windows deliverables, inside Android distributions or in accompanying accessible distribution materials, and in the web and container outputs as applicable; validate the real final release artifacts. The Geist fix is not a substitute for these steps.
- Before distributing under HNCL-1.0, verify that each actual distributable carries the final project licence, required attribution, and a working public link to its exact corresponding source. This draft change does not certify existing release artifacts.
- Obtain both project authors' explicit approval of the exact substantive licence and immutable public-licence rights record, clear existing contributions and applicable third-party obligations, and obtain qualified legal review. Adoption of HNCL-1.0 requires verification of the necessary rights under Section 7 of LICENSE. Do not treat this record or green tests as approval.
