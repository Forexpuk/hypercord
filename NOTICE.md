# HyperCord notices

All rights reserved in first-party HyperCord material by the respective copyright holders, except to the extent rights are available under applicable law, existing valid licences or other authorisations from the relevant rights holders, or the GitHub Terms of Service. While the proposed public licences remain ineffective, public access does not itself grant permission to copy, modify, redistribute, relicense, or commercially exploit protected first-party material outside those permissions. Third-party material remains governed by its own terms. This notice does not claim ownership of material belonging to others, revoke existing rights, or alter the proposed HCL or MIT terms.

**Status: draft.** The proposed HyperCord Community License and plugin MIT notice are not effective until the approval conditions stated in their respective files are met. Do not treat these drafts as effective grants of rights. HCL adoption requires a cleared public-licence rights record, not execution of the separate Founders Agreement or adoption of Governance. Public adoption does not activate separate founder permissions.

Official production upstream: https://github.com/nexxrt/safkjkgfasgfkdjalkaffa

Development fork: https://github.com/Forexpuk/hypercord

## Project authors

nexxrt and Forexpuk are equal project co-authors. Neither may unilaterally grant rights in the other's material or authorise project-wide commercial resale or commercial hosted services. See AUTHORS.md and Section 13 of LICENSE. The proposed separate founder permissions under Section 16 and FOUNDERS_AGREEMENT.md are not yet effective; they would permit each Founder to independently commercialise expressly admitted common material without further approval.

## Licence boundaries

- First-party software, build/deployment tooling, and accompanying project documentation in the paths listed in LICENSE, including the root project documents and `docs/`, are proposed to be covered by the HyperCord Community License. Documentation inside a listed Software directory is included unless expressly excluded or separately licensed.
- First-party material in plugins/README.md, plugins/sdk/, and plugins/templates/ is proposed to be covered by MIT under plugins/LICENSE. This includes the plugin developer guide, SDK, fixtures, and starter templates. Other paths under plugins/ are not covered by this MIT grant.
- First-party code under plugins/packages/ is proposed to be covered by HCL. Other paths under plugins/ must carry their own licence or be expressly added to a future licence notice.
- Third-party libraries, assets, fonts, media, and other components retain their own licences and notices.
- Documentation outside the paths expressly listed in LICENSE, branding, images, fonts, media, and other assets are not covered by HCL unless separately identified. The MIT-licensed plugin paths remain outside HCL.

## Commercial hosting and resale

If HCL becomes effective, standalone software resale, resale of paid access, and third-party commercial hosted application services require a separate written Project-wide Commercial Licence. Free non-commercial hosting, internal corporate use, ordinary infrastructure rental, and paid support for customer-controlled deployments remain permitted under Sections 3 and 4. Attribution is not a substitute for commercial authorisation. For separately authorised Founder Products, including hosted products, retain historical HCL and copyright notices, identify the operative product terms, material modifications, and independent status, and provide visible HyperCord attribution accessible to users. The founder exception does not extend to unrelated third parties or uncleared contributions. A qualifying successor may receive only the expressly authorised product-specific rights under the executed agreement, not personal founder privileges.

## Attribution for redistributions

When relying on HCL, its terms remain operative for HCL-covered material unless the relevant holders expressly authorise different terms. This does not extend HCL to separately licensed independent material or displace valid founder grants. Official status or brand permission does not waive Section 3.

Once HCL is effective, every redistribution of the Software or a Fork must retain applicable copyright and licence notices, include HCL and applicable third-party notices, and provide clear attribution identifying HyperCord as the original project with links identifying the official upstream and development fork as required by Section 5. A modified Fork must additionally identify material modifications and must not falsely imply official status or endorsement. See Section 5 of LICENSE. Operators of a Managed Hosted Service must provide the same attribution in a reasonably accessible About, Credits, Legal, or Notices page or service documentation; modified hosted Forks must also be identified as independently operated and not official or endorsed unless actually authorised as official under Section 6 of LICENSE.

Suggested attribution for an unmodified copy:

> HyperCord — official upstream: https://github.com/nexxrt/safkjkgfasgfkdjalkaffa; development fork: https://github.com/Forexpuk/hypercord

Suggested attribution for a modified Fork:

> Based on HyperCord — official upstream: https://github.com/nexxrt/safkjkgfasgfkdjalkaffa; development fork: https://github.com/Forexpuk/hypercord
>
> This is an independently maintained fork and is not the official HyperCord project.  
> Modified by: [name or organisation].

## Third-party components

This notice is not a complete third-party licence inventory. Before publishing a release or redistributing a binary, maintainers must review all shipped dependencies and assets across Go, npm, Cargo, NuGet, Gradle, containers, and other packaging systems, and include every required licence text, copyright notice, attribution, and source offer. An SBOM or automated licence scan alone does not establish that all licence obligations have been satisfied. Machine-generated reports are triage inputs: reviewers must verify the actual licence texts, declared SPDX expressions, distribution terms, and bundled assets, including fonts and media that package scanners may not identify.

The following repository assets are explicitly outside the HCL grant in this draft and must not be redistributed under HCL alone: `hypercord_banner.png`, `linux/icons/icon.ico`, `linux/icons/icon.png`, `web/public/favicon.svg`, `web/public/fonts/geist-local.woff2`, and `web/public/fonts/geist-mono-local.woff2`. Their copyright and licence provenance must be confirmed, and any required separate notices or permissions must accompany a release that includes them.

The two Geist fonts identify version 1.900, copyright 2024 The Geist Project Authors, and SIL Open Font License 1.1 in their embedded font metadata. The upstream v1.9.0 licence text is preserved verbatim in [web/public/fonts/OFL.txt](web/public/fonts/OFL.txt), outside the HCL grant, and is included in the static web distribution. See [the upstream licence](https://github.com/vercel/geist-font/blob/v1.9.0/OFL.txt). This addresses the missing accompanying licence text; exact upstream font-file provenance and any modifications still require confirmation.

The Unicode Emoji 15.1 catalog in `web/src/lib/emoji/emoji-15.1.json` contains only the fully-qualified character sequences and English names from [emoji-test.txt](https://www.unicode.org/Public/emoji/15.1/emoji-test.txt), copyright © 2023 Unicode, Inc. It is independently licensed, outside the HCL grant. The accompanying [Unicode License V3](web/public/emoji/LICENSE.txt) is included in the static web distribution. No glyph artwork or private reference HTML is bundled.

The Go standard-library licence and patent grant are copied from the actual build toolchain into the server image at `/usr/share/licenses/hypercord/go/` and are distributed alongside the separately published Go CLI binaries as `hypercord-go-LICENSE.txt` and `hypercord-go-PATENTS.txt`. These third-party texts are outside HCL. The linked Go module notices are collected from the exact module cache versions recorded in the built binaries, as `THIRD_PARTY_NOTICES.txt` in the same container directory and `hypercord-go-THIRD_PARTY_NOTICES.txt` alongside CLI release assets. This collection preserves original notice files but is not a legal review or complete notice set for operating-system packages.

Alpine operating-system components are independently licensed. The image build and release checks record actual package versions, source origins and available aports commit metadata for review. These time-limited inventory reports are not corresponding source or a source offer; required source and notice obligations remain a release blocker.

The Linux desktop archive packaging now collects original Rust crate notice files from the target-filtered Cargo resolution and includes an inventory with unresolved entries explicitly flagged, plus ELF dynamic dependency metadata. Original upstream licence texts for specific crates that omit them from their published archives are preserved in `linux/third-party-notices/`, outside the HCL grant. Their manifest binds them to the locked crate checksums, exact upstream revisions and original Git blob and SHA-256 values. The collector verifies these bindings before inclusion; they do not establish legal clearance for other versions or components. This is a conservative candidate set including build/test dependencies, not proof of actual static linking or legal clearance. System libraries required on the host are not claimed to be included in the archive.

CI and signed Android release builds collect original notice files from resolved, locked runtime AAR/JAR artifacts (including nested JARs), and package the candidate inventory and notice text at `assets/hypercord-licenses/` in the APK. Missing notices and artifact-free components are explicitly flagged for review. Separately identified Maven POM evidence under `android/third-party-notices/` associates verified artifact fingerprints with publisher-declared licences and supplies the canonical Apache-2.0 text for matching artifacts. The original source header for the reviewed Guava listenablefuture version is also preserved. This does not resolve every copyright or NOTICE obligation. These are not a complete notice set or a determination of exact DEX contents.

Windows self-contained publish builds record the actual SDK-selected .NET runtime and host packs and the locked WebView2 SDK. Original notice files and the candidate inventory are distributed alongside the unchanged executable in `HyperCord-windows-notices.zip`; the bundle is not legal clearance or a complete link map. The separately installed WebView2 Runtime is not assumed to be bundled.

The static web client build records the third-party packages referenced by the production webpack browser compilation. CI and the container image include the generated web/out/licenses/CLIENT_LICENSE_INVENTORY.json and web/out/licenses/THIRD_PARTY_NOTICES.txt; the existing Geist OFL notice remains at web/out/fonts/OFL.txt. The generated package list is a conservative browser-bundle candidate inventory, not legal clearance.

See [the dependency and packaging audit](docs/THIRD_PARTY_LICENSE_AUDIT.md) for the recorded evidence and unresolved release obligations. This record is not a complete third-party notice set.

## Plugins

Independent plugins are not automatically covered by HCL merely because they integrate with HyperCord. Plugin authors should publish their own licence and third-party notices. A plugin that copies or adapts HCL-covered HyperCord code must comply with HCL for that code. SDK and starter-template material is proposed to be licensed separately under MIT as described above.
