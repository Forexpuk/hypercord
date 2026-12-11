from __future__ import annotations

import hashlib
import tomllib
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class LicensingMetadataTests(unittest.TestCase):
    def test_linux_crate_uses_the_custom_hcl_license_file(self) -> None:
        manifest = tomllib.loads((ROOT / "linux" / "Cargo.toml").read_text(encoding="utf-8"))
        package = manifest["package"]

        self.assertEqual(package.get("license-file"), "LICENSE")
        self.assertNotIn("license", package)
        self.assertEqual(
            (ROOT / "linux" / "LICENSE").read_text(encoding="utf-8"),
            (ROOT / "LICENSE").read_text(encoding="utf-8"),
        )

    def test_builtin_plugin_package_uses_the_hcl_text(self) -> None:
        self.assertEqual(
            (ROOT / "plugins" / "packages" / "LICENSE").read_text(encoding="utf-8"),
            (ROOT / "LICENSE").read_text(encoding="utf-8"),
        )

    def test_project_documentation_is_included_in_the_hcl_scope(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        notice = (ROOT / "NOTICE.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")

        scope = license_text.split('"Licensor" means', 1)[0]
        expected_paths = (
            "docs/",
            "plugins/packages/",
            ".github/PULL_REQUEST_TEMPLATE.md",
            "README.md",
            "SPEC.md",
            "CHANGELOG.md",
            "SECURITY.md",
            "AUTHORS.md",
            "CONTRIBUTING.md",
            "NOTICE.md",
            "TRADEMARKS.md",
            "AGENTS.md",
            "VERSION",
        )
        for path in expected_paths:
            with self.subTest(path=path):
                self.assertIn(f"`{path}`", scope)

        self.assertIn("Documentation files located within a listed Software directory are included", scope)
        self.assertIn("plugins/README.md", license_text)
        self.assertIn("outside the paths and files expressly listed above", license_text)
        self.assertIn("project documentation in the paths listed in LICENSE", notice)
        self.assertIn("automated licence scan alone", notice)
        self.assertIn("web/public/fonts/geist-local.woff2", notice)
        self.assertIn("hypercord_banner.png", notice)
        self.assertIn("Documentation within a listed Software directory is included", contributing)

    def test_plugin_sdk_and_templates_have_a_scoped_mit_license(self) -> None:
        license_text = (ROOT / "plugins" / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("DRAFT", license_text)
        self.assertIn("approved notice is published with this entire draft-status preamble removed", license_text)
        self.assertIn("MIT License", license_text)
        self.assertIn("Permission is hereby granted, free of charge", license_text)
        self.assertIn("plugins/README.md", license_text)
        self.assertIn("plugins/sdk/", license_text)
        self.assertIn("plugins/templates/", license_text)
        self.assertIn("nexxrt and Forexpuk", license_text)
        self.assertIn("does not apply to plugins/packages/", license_text)
        self.assertIn("any other path under plugins/", license_text)

    def test_hcl_documents_the_plugin_license_boundary(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("plugins/packages/", license_text)
        self.assertIn("plugins/LICENSE", license_text)
        self.assertIn("MIT", license_text)
        self.assertIn("Project-wide Commercial Licence", license_text)
        self.assertIn("\"Fork\" means a modified version of the Software", license_text)
        self.assertIn("original project and linking to", license_text)
        self.assertIn("If you operate a Managed Hosted Service", license_text)
        self.assertNotIn("modified or unmodified redistribution of the Software", license_text)
        self.assertIn("A contribution to plugins/README.md, plugins/sdk/, or plugins/templates/", license_text)
        self.assertIn("any other plugins/ path is not covered by either notice", license_text)
        self.assertNotIn("material under plugins/ outside plugins/packages/", license_text)

    def test_commercial_hosting_requires_separate_permission(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        restrictions = license_text.split("3. NO SOFTWARE RESALE OR COMMERCIAL HOSTED SERVICES", 1)[1].split("4. COMMERCIAL ACTIVITIES", 1)[0]
        permitted = license_text.split("4. COMMERCIAL ACTIVITIES THAT ARE PERMITTED", 1)[1].split("5. ATTRIBUTION AND FORKS", 1)[0]
        self.assertIn("without a separate written Project-wide Commercial Licence", restrictions)
        self.assertIn("offer, operate, or provide a Commercial Hosted Service using the Software or a Fork", restrictions)
        self.assertIn("approved in writing by both Project Authors", restrictions)
        self.assertNotIn("rather than a Managed Hosted Service", restrictions)
        self.assertNotIn("operating and charging for a bona fide Managed Hosted Service", permitted)
        self.assertNotIn("monetizing a service through advertising", permitted)
        self.assertIn("customer-controlled Self-Hosted Deployments", permitted)
        self.assertIn("general-purpose hosting or infrastructure rental", permitted)
        self.assertIn("internal tool for providing unrelated goods or services remains permitted", permitted)
        self.assertIn("free non-commercial Managed Hosted Service", permitted)
        self.assertIn("selling, licensing, maintaining, or supporting Independent Plugins", permitted)
        self.assertIn("do not alone make a free service commercial", license_text)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        notice = (ROOT / "NOTICE.md").read_text(encoding="utf-8")
        self.assertIn("third-party commercial hosted application services", readme)
        self.assertIn("third-party commercial hosted application services require a separate written", notice)

    def test_third_party_material_remains_outside_the_hcl_grant(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        scope = license_text.split('"Licensor" means', 1)[0]
        third_party = license_text.split("7. THIRD-PARTY MATERIALS, SDK, AND PLUGINS", 1)[1]

        self.assertIn("includes only material that the relevant Licensor owns or is authorised to license", scope)
        self.assertIn("Third-party material remains governed by its own terms even when stored inside a path listed above.", scope)
        self.assertIn("Third-party libraries, assets, fonts, media, and other components remain subject to their own licences and notices.", third_party)
        self.assertIn("This License does not relicense them.", third_party)

    def test_web_bundle_notice_pipeline_is_in_ci_and_container_build(self) -> None:
        package = (ROOT / "web" / "package.json").read_text(encoding="utf-8")
        next_config = (ROOT / "web" / "next.config.ts").read_text(encoding="utf-8")
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        docker = (ROOT / "Dockerfile").read_text(encoding="utf-8")

        self.assertIn('"license:collect": "node scripts/license/collect.mjs', package)
        self.assertIn('"test:license": "node --test scripts/license/license-inventory.node.mjs"', package)
        self.assertIn("ClientModuleInventoryPlugin", next_config)
        self.assertIn("npm run test:license", ci)
        self.assertIn("npm run license:collect", ci)
        self.assertIn("web/out/licenses/CLIENT_LICENSE_INVENTORY.json", ci)
        self.assertIn("npm run license:collect", docker)
        self.assertIn("out/licenses/THIRD_PARTY_NOTICES.txt", docker)

    def test_geist_fonts_retain_upstream_licence(self) -> None:
        fonts = ROOT / "web" / "public" / "fonts"
        # Git blob ID of the exact upstream v1.9.0 OFL.txt.
        data = (fonts / "OFL.txt").read_bytes()
        blob = b"blob " + str(len(data)).encode("ascii") + b"\0" + data
        self.assertEqual(hashlib.sha1(blob).hexdigest(), "04e95fc550855eb44416b9db1f6722f5cb7342db")
        notice = (ROOT / "NOTICE.md").read_text(encoding="utf-8")
        self.assertIn("web/public/fonts/OFL.txt", notice)
        self.assertIn("outside the HCL grant", notice)
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertIn("cmp web/public/fonts/OFL.txt web/out/fonts/OFL.txt", ci)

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

    def test_equal_authors_and_draft_approval_are_recorded(self) -> None:
        authors = (ROOT / "AUTHORS.md").read_text(encoding="utf-8")
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")

        self.assertIn("distinct individuals", authors)
        self.assertIn("two distinct individuals", license_text)
        self.assertIn("nexxrt", authors)
        self.assertIn("Forexpuk", authors)
        self.assertIn("both Project Authors", license_text)
        self.assertIn("DRAFT FOR REVIEW", license_text)
        self.assertIn("entire draft-status line removed", license_text)
        self.assertIn("updates README.md, NOTICE.md, CONTRIBUTING.md, TRADEMARKS.md, and plugins/README.md", license_text)
        self.assertIn("grants no rights", license_text)
        self.assertIn("express authorisation to distribute", license_text)
        self.assertIn("30 calendar days after receipt", license_text)
        self.assertIn("three calendar days after dispatch", license_text)
        self.assertIn("not reasonably capable of cure", license_text)
        self.assertIn("affects only the permissions granted by the notifying Licensor", license_text)

    def test_ci_generates_multiecosystem_and_container_license_reports(self) -> None:
        security = (ROOT / ".github" / "workflows" / "security.yml").read_text(encoding="utf-8")
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

        self.assertIn("licenses:", security)
        self.assertIn("cargo-license-report.json", security)
        self.assertIn("--scanners license", security)
        self.assertIn("LICENSES_RESULT: ${{ needs.licenses.result }}", security)
        self.assertIn("hypercord-container-license-report.json", ci)
        self.assertIn("image --scanners license", ci)

    def test_pull_request_template_requires_a_license_declaration(self) -> None:
        template = (ROOT / ".github" / "PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8")
        self.assertIn("Contribution licensing", template)
        self.assertIn("Paths changed and applicable licence(s)", template)
        self.assertIn("I agree to license my contribution", template)
        self.assertIn("MIT only for plugins/README.md, plugins/sdk/, and plugins/templates/", template)
        self.assertNotIn("plugins/ outside plugins/packages/", template)


if __name__ == "__main__":
    unittest.main()
