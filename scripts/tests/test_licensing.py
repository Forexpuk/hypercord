from __future__ import annotations

import hashlib
import subprocess
import tomllib
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def normalized_paragraphs(text: str) -> list[str]:
    return [" ".join(block.split()) for block in text.strip().split("\n\n") if block.strip()]


DRAFT_NOTICE = (
    "DRAFT FOR REVIEW — NOT EFFECTIVE. All rights reserved in first-party HyperCord "
    "material by the respective copyright holders, except for existing valid licences, "
    "other permissions, applicable law and the GitHub Terms of Service. Third-party "
    "material remains governed by its own terms."
)
README_DERIVATIVE_NOTICE = (
    "Attribution to HyperCord, Forexpuk and nexxrt is mandatory. Distributed forks "
    "and other covered derivative works must remain under the same licence and "
    "make their complete corresponding source code publicly available for free."
)
EXCLUDED_ASSETS_NOTICE = (
    "The following repository assets are explicitly outside the HNCL grant in this draft "
    "and must not be redistributed under HNCL alone: `hypercord_banner.png`, "
    "`linux/icons/icon.ico`, `linux/icons/icon.png`, `web/public/favicon.svg`, "
    "`web/public/fonts/geist-local.woff2`, and `web/public/fonts/geist-mono-local.woff2`. "
    "Their copyright and licence provenance must be confirmed, and any required separate "
    "notices or permissions must accompany a release that includes them."
)


class LicensingMetadataTests(unittest.TestCase):
    def test_noncommercial_share_alike_and_joint_relicensing(self) -> None:
        text = (ROOT / "legal/LICENSE").read_text(encoding="utf-8")
        for phrase in (
            "HYPERCORD NON-COMMERCIAL LICENSE",
            "must be licensed in its entirety under this same version of this License",
            "complete corresponding source code",
            "No additional restrictions",
            "internal business use",
            "unconditional voluntary donations",
            "Independent plugins",
            "both Forexpuk and nexxrt",
            "without individual notice",
            "does not revoke or change previously granted rights",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, text)

    def test_single_canonical_first_party_license_is_in_legal(self) -> None:
        license_text = (ROOT / "legal/LICENSE").read_text(encoding="utf-8")
        pointer = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("legal/LICENSE", pointer)
        self.assertIn("DRAFT FOR REVIEW — NOT EFFECTIVE", pointer)
        self.assertIn("not a licence grant", pointer)
        for path in ("linux/LICENSE", "plugins/LICENSE", "plugins/packages/LICENSE"):
            with self.subTest(path=path):
                self.assertFalse((ROOT / path).exists(), path)
        manifest = tomllib.loads((ROOT / "linux/Cargo.toml").read_text(encoding="utf-8"))
        self.assertEqual(manifest["package"].get("license-file"), "../legal/LICENSE")
        self.assertNotIn("license", manifest["package"])
        self.assertIn("HYPERCORD NON-COMMERCIAL LICENSE", license_text)

    def test_draft_does_not_activate_or_revoke_rights(self) -> None:
        license_text = (ROOT / "legal/LICENSE").read_text(encoding="utf-8")
        draft = [paragraph for paragraph in normalized_paragraphs(license_text)
                 if paragraph.startswith("DRAFT FOR REVIEW")]
        self.assertEqual(draft, [DRAFT_NOTICE])
        adoption = license_text.split("7. Adoption", 1)[1]
        for phrase in ("grants no new rights", "both project authors expressly", "approve its exact text in writing", "necessary permissions for the exact", "without the draft-status line", "Uncleared material must be excluded", "Existing valid rights and third-party licences remain unaffected"):
            self.assertIn(phrase, adoption)
        for path in ("README.md", "legal/NOTICE.md", "plugins/README.md"):
            content = (ROOT / path).read_text(encoding="utf-8")
            self.assertIn("All rights reserved in first-party HyperCord material", content)
            self.assertIn("existing valid licences", content)
            self.assertIn("draft", content.lower())
            self.assertIn("no new rights", content)
        self.assertIn("prohibition on commercialising the project and its covered derivatives", adoption)
        self.assertIn("joint decision rule in Section 5 as mutual commitments", adoption)

    def test_commercial_prohibitions_and_narrow_exceptions(self) -> None:
        license_text = (ROOT / "legal/LICENSE").read_text(encoding="utf-8")
        commercial = license_text.split("2. No commercialisation", 1)[1].split("3. Attribution", 1)[0]
        for phrase in ("including either project author", "directly or indirectly", "paid hosting or access", "paid features", "advertising or sponsorship", "paid installation, support or", "custom development", "bundling it into paid offerings", "internal business use without monetising", "general-purpose infrastructure", "unconditional voluntary donations", "no access, features, priority, services or other benefits", "genuinely independent works", "do not contain or adapt protected"):
            self.assertIn(phrase, commercial)
        self.assertNotIn("separate founder", commercial.lower())

    def test_attribution_and_derivative_distribution(self) -> None:
        text = (ROOT / "legal/LICENSE").read_text(encoding="utf-8")
        attribution = text.split("3. Attribution", 1)[1].split("4. Same licence and source", 1)[0]
        for phrase in ("copy, adapt, use or distribute", "copyright and licence notices", "Forexpuk and nexxrt", "https://github.com/nexxrt/safkjkgfasgfkdjalkaffa", "https://github.com/Forexpuk/hypercord", "source or accompanying", "hosted services", "accessible to users", "do not imply official status"):
            self.assertIn(phrase, attribution)
        share_alike = text.split("4. Same licence and source", 1)[1].split("5. Project licence changes", 1)[0]
        for phrase in ("a fork or a work", "same version of this License", "Do not remove or", "No additional restrictions", "complete corresponding source code", "publicly available, free of charge", "while you distribute", "unrelated independent works", "Separate third-party components keep their"):
            self.assertIn(phrase, share_alike)
        self.assertIn(README_DERIVATIVE_NOTICE,
                      normalized_paragraphs((ROOT / "README.md").read_text(encoding="utf-8")))

    def test_joint_relicensing_requires_affirmative_contributor_permission(self) -> None:
        text = (ROOT / "legal/LICENSE").read_text(encoding="utf-8")
        changes = text.split("5. Project licence changes", 1)[1].split("6. Termination", 1)[0]
        for phrase in ("express written agreement of both Forexpuk and nexxrt", "all affected copyright holders", "Neither author may", "without individual notice", "does not revoke or change previously granted rights"):
            self.assertIn(phrase, changes)
        contributing = (ROOT / "legal/CONTRIBUTING.md").read_text(encoding="utf-8")
        for phrase in ("acting jointly", "express written agreement", "sublicense", "commercial or proprietary terms", "duration of copyright", "does not authorise either author acting alone", "No rights are inferred from silence", "not retroactive"):
            self.assertIn(phrase, contributing)
        template = (ROOT / ".github/PULL_REQUEST_TEMPLATE.md").read_text()
        self.assertIn("expressly accept the contribution declaration", template)
        self.assertIn("joint relicensing permission for Forexpuk and nexxrt", template)

    def test_third_party_material_and_plugin_boundary(self) -> None:
        text = (ROOT / "legal/LICENSE").read_text()
        for phrase in ("Third-party material, independently licensed material, fonts, media, logos and", "No rights are granted in material the licensor does not own or control", "Separate third-party components keep their"):
            self.assertIn(phrase, text)
        notice = (ROOT / "legal/NOTICE.md").read_text()
        self.assertIn("automated licence scan alone", notice)
        self.assertIn(EXCLUDED_ASSETS_NOTICE, normalized_paragraphs(notice))
        plugins = (ROOT / "plugins/README.md").read_text()
        self.assertIn("There is no new MIT grant", plugins)
        self.assertIn("Independent plugins may be commercial or proprietary", plugins)
        self.assertIn("do not contain or adapt protected HyperCord code", plugins)

    def test_proposed_scope_has_explicit_boundaries(self) -> None:
        notice = (ROOT / "legal/NOTICE.md").read_text(encoding="utf-8")
        scope = notice.split("## Proposed repository scope (Section 1)\n", 1)[1].split("## Third-party components\n", 1)[0]
        candidates, exclusions = scope.split("Exclusions take precedence over those candidate paths:", 1)
        for path in ("android/", "deploy/", "linux/", "scripts/", "security/", "server/", "web/", "windows/", "plugins/packages/", "plugins/sdk/", "plugins/templates/", "plugins/README.md", "docs/", "changelogs/", "legal/", ".github/workflows/"):
            self.assertIn(f"`{path}`", candidates)
        for path in ("android/gradlew", "android/gradlew.bat", "android/gradle/wrapper/gradle-wrapper.jar", "legal/third-party/", "web/public/fonts/", "hypercord_banner.png", "linux/icons/", "web/public/favicon.svg", "web/next-env.d.ts", "web/.next/", "web/out/"):
            self.assertIn(f"`{path}`", exclusions)
        self.assertIn("A matching path is not evidence of ownership.", " ".join(candidates.split()))
        self.assertIn("Keep unverified material outside the grant.", " ".join(exclusions.split()))
        self.assertIn("Existing valid rights remain intact.", " ".join(exclusions.split()))
        self.assertIn("NOTICE.md#proposed-repository-scope-section-1", (ROOT / "legal/CONTRIBUTING.md").read_text(encoding="utf-8"))

    def test_github_contribution_pointer_targets_canonical_legal_declaration(self) -> None:
        pointer = (ROOT / ".github/CONTRIBUTING.md").read_text(encoding="utf-8")
        self.assertIn("../legal/CONTRIBUTING.md", pointer)
        self.assertIn("legal/CONTRIBUTING.md", (ROOT / ".github/PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8"))
        self.assertTrue((ROOT / "legal/README.md").is_file())

    def test_obsolete_founder_model_removed(self) -> None:
        for path in ("FOUNDERS_AGREEMENT.md", "GOVERNANCE.md", "docs/PLAN-founder-independence.md", "docs/UPSTREAM_ADMISSION.md", "scripts/upstream_admission.py", "scripts/tests/test_upstream_admission.py"):
            self.assertFalse((ROOT / path).exists(), path)
        for path in ("LICENSE", "legal/LICENSE", "legal/AUTHORS.md", "legal/CONTRIBUTING.md", "legal/NOTICE.md", "README.md", "legal/TRADEMARKS.md", "plugins/README.md", ".github/PULL_REQUEST_TEMPLATE.md", ".github/workflows/ci.yml"):
            content = (ROOT / path).read_text()
            for stale in ("FOUNDERS_AGREEMENT.md", "GOVERNANCE.md", "Covered Common Material", "Founder Product", "test_upstream_admission.py", "HyperCord Community License"):
                self.assertNotIn(stale, content, path)

    def test_web_bundle_notice_pipeline_is_in_ci_and_container_build(self) -> None:
        package = (ROOT / "web" / "package.json").read_text(encoding="utf-8")
        next_config = (ROOT / "web" / "next.config.ts").read_text(encoding="utf-8")
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        docker = (ROOT / "Dockerfile").read_text(encoding="utf-8")

        self.assertIn('"license:collect": "node scripts/license/collect.mjs', package)
        self.assertIn('"test:license": "node --test scripts/license/license-inventory.node.mjs"', package)
        self.assertIn("ClientModuleInventoryPlugin", next_config)
        self.assertIn('"predev": "node scripts/license/prepare-public-notices.mjs"', package)
        self.assertIn('"prebuild": "node scripts/license/prepare-public-notices.mjs"', package)
        prepare = (ROOT / "web/scripts/license/prepare-public-notices.mjs").read_text(encoding="utf-8")
        self.assertIn("legal/third-party/fonts/OFL.txt", prepare)
        self.assertIn("public/fonts/OFL.txt", prepare)
        self.assertIn("npm run test:license", ci)
        self.assertIn("npm run license:collect", ci)
        self.assertIn("web/out/licenses/CLIENT_LICENSE_INVENTORY.json", ci)
        self.assertIn("npm run license:collect", docker)
        self.assertIn("out/licenses/THIRD_PARTY_NOTICES.txt", docker)
        self.assertIn("COPY legal/third-party/fonts/OFL.txt /src/legal/third-party/fonts/OFL.txt", docker)

        source = ROOT / "legal/third-party/fonts/OFL.txt"
        generated = ROOT / "web/public/fonts/OFL.txt"
        previous = generated.read_bytes() if generated.exists() else None
        try:
            subprocess.run(
                ["node", "scripts/license/prepare-public-notices.mjs"],
                cwd=ROOT / "web",
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(generated.read_bytes(), source.read_bytes())
        finally:
            if previous is None:
                generated.unlink(missing_ok=True)
            else:
                generated.write_bytes(previous)


    def test_geist_fonts_retain_upstream_licence(self) -> None:
        # Git blob ID of the exact upstream v1.9.0 OFL.txt, stored only in legal/.
        data = (ROOT / "legal/third-party/fonts/OFL.txt").read_bytes()
        blob = b"blob " + str(len(data)).encode("ascii") + b"\0" + data
        self.assertEqual(hashlib.sha1(blob).hexdigest(), "04e95fc550855eb44416b9db1f6722f5cb7342db")
        notice = (ROOT / "legal/NOTICE.md").read_text(encoding="utf-8")
        self.assertIn("third-party/fonts/OFL.txt", notice)
        self.assertIn(EXCLUDED_ASSETS_NOTICE, normalized_paragraphs(notice))
        self.assertIn(
            "The upstream v1.9.0 licence text is preserved verbatim in "
            "[third-party/fonts/OFL.txt](third-party/fonts/OFL.txt), outside the HNCL grant, "
            "and is copied unchanged into the static web distribution at `web/out/fonts/OFL.txt` during the build.",
            " ".join(notice.split()),
        )
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertIn("cmp legal/third-party/fonts/OFL.txt web/out/fonts/OFL.txt", ci)


    def test_go_notices_are_copied_from_build_toolchain_and_distributed(self) -> None:
        docker = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        release = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
        self.assertIn('goroot="$(go env GOROOT)"', docker)
        self.assertIn('cp "$goroot/LICENSE" "$goroot/PATENTS" /out/licenses/go/', docker)
        self.assertIn("COPY --from=server-builder /out/licenses/go/ /usr/share/licenses/hypercord/go/", docker)
        self.assertIn("sha256sum LICENSE PATENTS THIRD_PARTY_NOTICES.txt > SHA256SUMS", docker)
        self.assertIn("go run ./tools/collect-notices -out /out/licenses/go/THIRD_PARTY_NOTICES.txt", docker)
        self.assertIn("test -s THIRD_PARTY_NOTICES.txt", ci)
        self.assertIn("go run ./tools/collect-notices -out ../release/hypercord-go-THIRD_PARTY_NOTICES.txt", release)
        self.assertIn("cd /usr/share/licenses/hypercord/go", ci)
        self.assertIn("sha256sum -c SHA256SUMS", ci)
        self.assertIn('cp "$goroot/LICENSE" ../release/hypercord-go-LICENSE.txt', release)
        self.assertIn('cp "$goroot/PATENTS" ../release/hypercord-go-PATENTS.txt', release)
        for section in (
            "Upload MCP and monitor migration CLI binaries",
            "Attest release artifacts",
            "Publish immutable versioned release",
        ):
            block = release.split(f"      - name: {section}\n", 1)[1].split("\n      - name:", 1)[0].split("\n  container-publish:", 1)[0]
            for filename in ("hypercord-go-LICENSE.txt", "hypercord-go-PATENTS.txt", "hypercord-go-THIRD_PARTY_NOTICES.txt"):
                self.assertIn(f"release/{filename}", block)
        checksums = release.split("      - name: Generate artifact checksums\n", 1)[1].split("\n      - name:", 1)[0]
        self.assertIn("hypercord-go-LICENSE.txt", checksums)
        self.assertIn("hypercord-go-PATENTS.txt", checksums)
        self.assertIn("hypercord-go-THIRD_PARTY_NOTICES.txt", checksums)


    def test_ci_generates_multiecosystem_and_container_license_reports(self) -> None:
        security = (ROOT / ".github" / "workflows" / "security.yml").read_text(encoding="utf-8")
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

        self.assertIn("licenses:", security)
        self.assertIn("cargo-license-report.json", security)
        self.assertIn("--scanners license", security)
        self.assertIn("LICENSES_RESULT: ${{ needs.licenses.result }}", security)
        self.assertIn("hypercord-container-license-report.json", ci)
        self.assertIn("image --scanners license", ci)



if __name__ == "__main__":
    unittest.main()
