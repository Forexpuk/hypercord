from __future__ import annotations

import hashlib
import tomllib
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class LicensingMetadataTests(unittest.TestCase):
    def test_interim_copyright_notice_preserves_existing_rights(self) -> None:
        for path in ("LICENSE", "README.md", "NOTICE.md", "linux/LICENSE", "plugins/LICENSE", "plugins/README.md", "plugins/packages/LICENSE"):
            with self.subTest(path=path):
                content = (ROOT / path).read_text(encoding="utf-8")
                self.assertIn("All rights reserved in first-party HyperCord material", content)
                self.assertIn("existing valid licences", content)
                self.assertIn("GitHub Terms of Service", content)
                self.assertIn("Third-party material remains governed by its own terms", content)
                self.assertIn("revoke existing rights, or alter the proposed HCL or MIT terms", content)

    def test_interim_copyright_notice_is_removed_by_draft_adoption(self) -> None:
        notice = "All rights reserved in first-party HyperCord material"
        for path, marker in (("LICENSE", "DRAFT FOR REVIEW"),
                             ("linux/LICENSE", "DRAFT FOR REVIEW"),
                             ("plugins/packages/LICENSE", "DRAFT FOR REVIEW"),
                             ("plugins/LICENSE", "DRAFT —")):
            with self.subTest(path=path):
                lines = (ROOT / path).read_text(encoding="utf-8").splitlines()
                preamble = [line for line in lines if line.startswith(marker)]
                self.assertEqual(len(preamble), 1)
                self.assertIn(notice, preamble[0])
                adopted_text = "\n".join(line for line in lines if not line.startswith(marker))
                self.assertNotIn(notice, adopted_text)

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

    def test_founder_exception_is_separate_and_narrow(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        founder = license_text.split("16. SEPARATE FOUNDER INDEPENDENCE GRANTS", 1)[1]
        public = license_text.split("3. NO SOFTWARE RESALE OR COMMERCIAL HOSTED SERVICES", 1)[1].split("4. COMMERCIAL ACTIVITIES", 1)[0]
        self.assertIn("without a separate written Project-wide Commercial Licence", public)
        self.assertIn("All other Recipients remain subject to this Section", public)
        self.assertIn("does not itself grant rights in material without the necessary rights-holder consent", founder)
        self.assertIn("including proprietary or differently licensed editions", founder)
        self.assertIn("without further consent or royalties", founder)
        self.assertIn("no separation, withdrawal, inactivity or dispute is required", founder)
        self.assertIn("not the personal founder grant", founder)
        self.assertIn("unrestricted commercial sublicensing", founder)
        self.assertIn("The public HCL grant remains unchanged for everyone else", founder)
        self.assertIn("does not impose HCL on separately authorised product distributions", founder)
        self.assertIn("Retain the original HCL text", founder)
        self.assertIn("No founder permission extends to third-party material", founder)

    def test_founder_grants_survive_without_financial_dependence(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        for phrase in (
            "worldwide, non-exclusive, fully paid-up, royalty-free licence",
            "irrevocable to the maximum extent permitted by mandatory law",
            "each retains all revenue, profits, equity and proceeds",
            "waives claims against the other for royalties, profit sharing",
            "Neither is required to fund the official project",
            "No obligation to disclose, contribute, synchronise or provide updates",
            "survive withdrawal, inactivity, removal from a team or repository",
            "No Founder may unilaterally revoke the other Founder's grant",
            "A dispute or breach does not automatically terminate",
            "Pre-existing debts, liabilities, common assets",
            "Existing valid customer sublicences survive",
            "no unilateral policy change can diminish an existing grant",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, agreement)
        self.assertIn("Termination under this Section does not terminate a separate Section 16 grant", license_text)
        self.assertIn("not to independent patent permissions expressly granted under Section 16", license_text)
        self.assertIn("mandatory statutory termination", agreement)

    def test_common_material_requires_explicit_rights_and_separate_admission(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
        template = (ROOT / ".github" / "PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8")
        self.assertIn("Neither the common ancestor nor the union of the snapshots is automatically licensed", agreement)
        self.assertIn("A merge alone, an ordinary HCL declaration", agreement)
        self.assertIn("Work developed independently remains outside Covered Common Material", agreement)
        self.assertIn("no retroactive default", agreement)
        self.assertIn("direct to both Founders", agreement)
        self.assertIn("MIT-only contributions require no extra founder grant", contributing)
        self.assertIn("separate affirmative founder grant", contributing)
        self.assertIn("I expressly grant both nexxrt and Forexpuk", template)
        self.assertIn("For HCL-covered contributions only", template)
        self.assertIn("Mark N/A for MIT-only", template)

    def test_governance_preserves_repositories_and_distinguishes_reserved_decisions(self) -> None:
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        marks = (ROOT / "TRADEMARKS.md").read_text(encoding="utf-8")
        self.assertIn("Forexpuk retains administrative control", governance)
        self.assertIn("The existing official production upstream is https://github.com/nexxrt/safkjkgfasgfkdjalkaffa", governance)
        self.assertIn("https://github.com/Forexpuk/hypercord, the existing development fork", governance)
        self.assertIn("it does not designate the development fork as the official production repository", governance)
        self.assertIn("A development-fork merge does not create special founder permissions", governance)
        self.assertIn("No transfer, detachment, deletion, archive, forced sync or migration is required", governance)
        self.assertIn("No special second-Founder approval is required for each ordinary change or release beyond those existing rules", governance)
        self.assertIn("Both Founders must approve in writing", governance)
        self.assertIn("keep the last approved terms", governance)
        self.assertIn("must have distinct identities", marks)
        self.assertIn("A routine official release within existing authority does not require fresh approval", marks)

    def test_fork_only_work_requires_agreed_upstream_integration_before_founder_grant(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        scope = agreement.split("## 2. Covered Common Material", 1)[1].split("## 3.", 1)[0]
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
        template = (ROOT / ".github" / "PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8")
        founder = (ROOT / "LICENSE").read_text(encoding="utf-8").split("16. SEPARATE FOUNDER INDEPENDENCE GRANTS", 1)[1]
        for phrase in (
            "agreed integration into the designated official production upstream's main branch",
            "each relevant rights holder has already expressly authorised that integration",
            "The advance permissions must be valid at the time of integration",
            "The grant takes effect at that agreed integration, without further approval, acknowledgement, signature or record publication",
            "the record and review are evidentiary, not conditions of effectiveness",
            "an incorrect record cannot create, expand or backdate a grant",
            "merging a development-fork pull request does not activate that permission",
            "copying or cherry-picking code without the required consent cannot by itself create Covered Common Material",
            "Partial upstream integration admits only the expressly authorised material actually integrated",
            "not a new requirement for unanimous approval of every routine change",
            "An existing grant covering previously admitted material is unaffected",
            "licensed under ordinary HCL or another applicable licence without granting the additional founder permissions",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, scope)
        self.assertIn("Record the evidence after agreed integration", governance)
        self.assertIn("No extra founder grant is required merely to develop or merge a feature", contributing)
        self.assertIn("fork-only development not submitted for common-material admission", template)
        self.assertIn("This separate grant takes effect only upon valid admission", template)
        self.assertIn("a development-fork merge is not admission", template)
        self.assertIn("partial integration does not admit unintegrated changes", founder)
        self.assertIn("Public licence rights and previously vested grants remain unaffected", founder)

    def test_joint_and_independent_commercialization_are_parallel(self) -> None:
        hcl = (ROOT / "LICENSE").read_text(encoding="utf-8")
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        for document in (hcl, agreement, governance, readme):
            self.assertIn("50% to Forexpuk and 50% to nexxrt", document)
        finance = agreement.split("## 6. Financial and organisational independence", 1)[1].split("## 7.", 1)[0]
        for phrase in ("all commercial activity of the Joint Project", "documented, mutually approved", "related-party", "at least quarterly", "equal access", "does not by itself make an activity joint", "Neither withdrawal nor an unresolved financial dispute may suspend or revoke vested independent grants", "after withdrawal"):
            self.assertIn(phrase, finance)
        self.assertIn("Neither adoption of Governance nor public HCL/MIT approval is a condition", agreement)
        self.assertIn("initial Schedule A may include material from either repository", agreement)
        self.assertIn("No public grant or financial obligation is created by this preamble", hcl)

    def test_joint_finance_controls_preserve_operator_and_accounting_boundaries(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        finance = agreement.split("## 6. Financial and organisational independence", 1)[1].split("## 7.", 1)[0]
        for phrase in (
            "binding written undertaking enforceable by both Founders",
            "before the operator begins work or receives joint consideration",
            "pre-effective-date accruals and obligations remain outside the allocation",
            "non-cash consideration",
            "no double counting",
            "repayment of excess distributions",
            "even if no future joint receipts remain",
            "limited to the excess distribution actually received",
            "within the previously approved commercial mandate",
            "does not authorise new obligations for the departing Founder",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, finance)
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        self.assertIn("binding written undertaking", governance)
        self.assertIn("previously approved commercial mandate", governance)
        self.assertIn("true-up", governance)
        changelog = (ROOT / "changelogs/2026-12-12-joint-independent-commercialization.md").read_text(encoding="utf-8")
        self.assertIn("Before:", changelog)
        self.assertIn("After:", changelog)

    def test_initial_opt_in_and_post_separation_upstream_scope(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        initial = agreement.split("## Schedule A", 1)[1]
        separation = agreement.split("## 9. Unilateral withdrawal and separation", 1)[1].split("## Schedule A", 1)[0]
        self.assertIn("neither admits fork-only work automatically", initial)
        self.assertIn("expressly cleared material from either repository without agreed upstream integration", initial)
        self.assertIn("both Founders and every affected rights holder expressly approve its exact scope", initial)
        self.assertIn("Fork-only additions or modifications not expressly admitted in Schedule A remain excluded", initial)
        self.assertIn("Public licensing permission is recorded separately", initial)
        self.assertIn("previously admitted underlying material is not removed", initial)
        self.assertIn("Additional material may enter the pool only upon agreed integration into the designated official upstream", separation)
        self.assertIn("accepted into the pool by both Founders", separation)
        self.assertIn("with the same scope, consent and integration evidence required by Section 2", separation)
        self.assertIn("Neither receives automatic special rights", separation)

    def test_shared_brand_and_independent_brand_permissions_are_distinct(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        marks = (ROOT / "TRADEMARKS.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        public = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("equal non-exclusive permission to use those official marks", agreement)
        self.assertIn("to the extent of rights each actually owns or controls", agreement)
        self.assertIn("Each Founder may independently create, register, own, use, license, change or sell a distinct brand", agreement)
        self.assertIn("without the other's consent", agreement)
        self.assertIn("Neither may present a Founder Product as the official HyperCord project", agreement)
        self.assertIn("Independently created branding does not automatically become common property", marks)
        self.assertIn("Neither separation nor a business transfer automatically transfers shared HyperCord branding", marks)
        self.assertIn("is not a reserved decision and requires no other-Founder consent", governance)
        self.assertIn("This public License grants no additional trademark rights", public)

    def test_automated_upstream_evidence_does_not_activate_grants(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        guide = (ROOT / "docs" / "UPSTREAM_ADMISSION.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertIn("A generated candidate, automated comparison or pending evidence record is not proof by itself of valid consent or integration and creates no rights", agreement)
        self.assertIn("No ordinary fork PR requires this tooling", contributing)
        self.assertIn("pending_evidence_review", guide)
        self.assertIn("effective_at", guide)
        self.assertIn("test_upstream_admission.py", ci)

    def test_late_evidence_does_not_change_vesting_or_separation_cutoff(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        guide = (ROOT / "docs" / "UPSTREAM_ADMISSION.md").read_text(encoding="utf-8")
        template = (ROOT / ".github" / "PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8")
        hcl = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("A missing, delayed, disputed or refused record cannot prevent or revoke a grant", agreement)
        self.assertIn("Either Founder may preserve and document the evidence independently", agreement)
        self.assertIn("A later evidence record of a qualifying pre-separation integration documents the earlier vested grant", agreement)
        self.assertIn("integrated during separation at or after the Separation Date", agreement)
        self.assertIn("cannot be admitted under the ordinary joint-cooperation procedure by later consent or backdating", agreement)
        self.assertIn("effectiveness is the time the last required new written consent is given", agreement)
        self.assertIn("Late recording of a valid earlier admission does not alter the cutoff", governance)
        self.assertIn("no separate JSON files or second approval are required", guide)
        self.assertIn("evidence is not a second approval", template)
        self.assertIn("not at subsequent record publication or review", hcl)

    def test_independent_repository_use_and_hosted_product_notices(self) -> None:
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        hcl = (ROOT / "LICENSE").read_text(encoding="utf-8")
        notices = (ROOT / "NOTICE.md").read_text(encoding="utf-8")
        trademarks = (ROOT / "TRADEMARKS.md").read_text(encoding="utf-8")
        self.assertIn("including Forexpuk/hypercord", governance)
        self.assertIn("No new repository is required", governance)
        self.assertIn("A change to the shared official repository designation remains a reserved decision", governance)
        self.assertIn("distributed or made available as a hosted application service under a separate founder grant", hcl)
        self.assertIn("For hosted products, make those notices reasonably accessible", hcl)
        self.assertIn("No source disclosure is required by these notice obligations", hcl)
        self.assertIn("including hosted products", notices)
        self.assertIn("Authorised official-project activities may accurately identify their status", trademarks)
        self.assertIn("This does not prevent an authorised official-project distribution", hcl)

    def test_attribution_distinguishes_upstream_and_development_fork(self) -> None:
        hcl = (ROOT / "LICENSE").read_text(encoding="utf-8")
        notices = (ROOT / "NOTICE.md").read_text(encoding="utf-8")
        self.assertIn("https://github.com/nexxrt/safkjkgfasgfkdjalkaffa as the official upstream", hcl)
        self.assertIn("https://github.com/Forexpuk/hypercord as the development fork", hcl)
        self.assertIn("Official production upstream: https://github.com/nexxrt/safkjkgfasgfkdjalkaffa", notices)
        self.assertIn("Development fork: https://github.com/Forexpuk/hypercord", notices)
        self.assertNotIn("original project: https://github.com/Forexpuk/hypercord", hcl + notices)

    def test_public_terms_successor_grants_and_development_brand_are_distinct(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        notices = (ROOT / "NOTICE.md").read_text(encoding="utf-8")
        marks = (ROOT / "TRADEMARKS.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        public = license_text.split("3. NO SOFTWARE RESALE OR COMMERCIAL HOSTED SERVICES", 1)[1].split("4. COMMERCIAL ACTIVITIES", 1)[0]
        self.assertIn("expressly authorised product-specific successor and downstream permissions", public)
        self.assertIn("no special founder privilege passes to an ordinary Recipient", public)
        self.assertIn("do not replace the licence terms governing HCL-covered material with different terms without separate permission", license_text)
        self.assertIn("does not impose HCL on separately licensed independent material", license_text)
        self.assertIn("Official status or brand permission does not waive Section 3", license_text)
        self.assertIn("Official status or brand permission does not waive Section 3", notices)
        self.assertIn("Official brand permission does not waive HCL Section 3", marks)
        self.assertIn("shared-project development in the designated development fork", agreement)
        self.assertIn("shared-project development in the designated development fork", marks)
        self.assertIn("clearly identified as development rather than the production service", governance)
        self.assertIn("Reserved decisions cannot impose a new approval requirement on an already authorised independent activity", governance)

    def test_resumption_is_prospective_and_prior_grant_terms_are_fixed(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
        guide = (ROOT / "docs" / "UPSTREAM_ADMISSION.md").read_text(encoding="utf-8")
        self.assertIn("During effective joint cooperation", agreement)
        self.assertIn("after a prospective written resumption under Section 9", agreement)
        self.assertIn("with a stated prospective effective time", agreement)
        self.assertIn("Resumption does not automatically admit intervening work", agreement)
        self.assertIn("Material integrated during separation requires the separate admission specified above even after resumption", agreement)
        self.assertIn("Either Founder may subsequently withdraw again", agreement)
        self.assertIn("Later public licence amendments cannot enlarge the conditions on vested grants", agreement)
        self.assertIn("exact approved licence text applicable to the grant", agreement)
        self.assertIn("Written resumption under Section 9 restarts ordinary admission prospectively only", governance)
        self.assertIn("while separation remains in effect", contributing)
        self.assertIn("verify all new written consents before the new admission, not before the historical integration", contributing)
        self.assertIn("never from the earlier merge", contributing)
        self.assertIn("does not admit work integrated during separation", guide)

    def test_infrastructure_permission_is_separate_from_independent_ip_grant(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        for phrase in (
            "without the other Founder's consent, assistance or continued access to any existing host",
            "that operational permission may be given orally",
            "The owner may limit or withdraw it without affecting the vested independent IP grants",
            "Neither Founder is required by this agreement to provide, maintain, renew, fund, transfer or guarantee access",
            "Oral operational permission does not amend this agreement",
        ):
            self.assertIn(phrase, agreement)
        self.assertIn("Such permission is revocable", governance)
        self.assertIn("No changes to provider accounts, credentials, DNS, production configuration or existing data are authorised", governance)

    def test_founder_draft_activation_is_not_implied_by_repository_status(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        status = license_text.split("14. DRAFT STATUS AND EFFECTIVENESS", 1)[1].split("15. GENERAL", 1)[0]
        # Pin the complete reviewed draft effectiveness clause, not merely keywords.
        # Any substantive revision needs a fresh review and deliberate digest update.
        self.assertEqual(hashlib.sha256(status.strip().encode("utf-8")).hexdigest(),
                         "a496a2b1a900dc890c0423dfeb4b5aa7c70e4b8c8c85e9a7ead51540862d4fe7", "Section 14 draft text changed; review all prerequisites")
        self.assertIn("both Project Authors have recorded explicit written approval of the exact substantive text", status)
        self.assertIn("each additional copyright holder whose material is included", status)
        self.assertIn("immutable public-licence rights record", status)
        self.assertIn("Uncleared material must be excluded", status)
        self.assertIn("Public HCL adoption does not require execution of FOUNDERS_AGREEMENT.md or adoption of GOVERNANCE.md", status)
        self.assertIn("does not activate any separate founder grant", status)
        self.assertNotIn("both Project Authors have executed FOUNDERS_AGREEMENT.md", status)
        self.assertIn("with the entire draft-status line removed", status)
        self.assertIn("requires renewed written approval from both Project Authors", status)
        self.assertIn("both Founders have signed the exact agreement and completed Schedule A", agreement)
        self.assertNotIn("approved GOVERNANCE.md and the substantive HCL/MIT texts", agreement)
        self.assertIn("with all necessary rights-holder permissions", agreement)
        self.assertIn("Neither adoption of Governance nor public HCL/MIT approval is a condition", agreement)
        self.assertIn("contractual notice text hash", agreement)
        self.assertIn("Public HCL adoption does not execute this agreement", agreement)
        self.assertIn("without publishing private identity details", status)
        self.assertIn("Effectiveness is independent of subsequent public HCL/MIT publication", agreement)
        self.assertIn("this draft neither activates nor suspends such a separate agreement", license_text)
        self.assertIn("DRAFT — unsigned, not effective", agreement)
        self.assertIn("No signatures are recorded in this draft", agreement)
        self.assertIn("Pending review and signature", agreement)
        self.assertIn("TO BE AGREED BEFORE SIGNING", agreement)
        self.assertIn("DRAFT — not adopted", governance)
        for copy in ("linux/LICENSE", "plugins/packages/LICENSE"):
            self.assertEqual((ROOT / copy).read_bytes(), (ROOT / "LICENSE").read_bytes())

    def test_independent_public_adoption_consistent_across_operating_documents(self) -> None:
        plan = (ROOT / "docs/PLAN-founder-independence.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
        ordinary = "Before the Founders Agreement becomes effective, ordinary public HCL contributions may be accepted with the applicable public grant and lawful integration permission, without admission to Covered Common Material or automatic reciprocal founder rights."
        self.assertIn(ordinary, governance)
        self.assertIn(ordinary, contributing)
        self.assertIn("during joint cooperation under an effective Founders Agreement", governance)
        self.assertIn("Public adoption: obtain fresh written approval", plan)
        self.assertIn("Separate founder execution: complete the rights schedule", plan)
        self.assertNotIn("keeping public adoption contingent on execution", plan)
        self.assertNotIn("obtain both signatures and affected rights-holder consent, and review legal enforceability before public adoption", plan)

    def test_qualifying_product_transfer_requires_no_second_founder_veto(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        transfer = agreement.split("## 4. Operating entities, customers and business transfers", 1)[1].split("## 5.", 1)[0]
        founder = (ROOT / "LICENSE").read_text(encoding="utf-8").split("16. SEPARATE FOUNDER INDEPENDENCE GRANTS", 1)[1]
        for phrase in (
            "The other Founder has no veto over a Qualifying Product Transfer",
            "without further approval, consent, countersignature, payment or right of first refusal",
            "no minimum age, revenue or customer count applies",
            "Before closing, identify the transferred product and its exact source revision(s)",
            "Before closing, the buyer must execute a written assumption",
            "This assumption does not require the other Founder's signature",
            "product-specific successor licence",
            "Successive bona fide transfers of the same product business are permitted",
            "within 30 calendar days after closing",
            "Notice is informational, not a condition of prior consent or validity",
            "The selling Founder retains their own previously granted non-exclusive founder permissions",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, transfer)
        self.assertIn("without further consent, subject to a product-specific successor licence", founder)
        self.assertIn("including all consideration from a Qualifying Product Transfer", agreement)

    def test_product_transfer_cannot_be_used_to_sell_common_base_or_expand_grants(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        transfer = agreement.split("## 4. Operating entities, customers and business transfers", 1)[1].split("## 5.", 1)[0]
        for phrase in (
            "A sale of a bare common-code licence, repository mirror, shell entity",
            "is not a Qualifying Product Transfer",
            "acquires no general founder privilege",
            "or automatic entitlement to common material admitted after closing",
            "cannot subdivide or sublicense the common base as a standalone commercial asset",
            "not an unrestricted licence to create unrelated products",
            "No transfer makes the common rights exclusive",
            "rights holder expressly accepted this version of the transfer clause",
            "A prior HCL-only grant or narrower founder grant is not expanded retroactively",
            "Exclude, replace or separately clear any material lacking the permissions",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, transfer)
        self.assertIn("The public HCL grant remains unchanged for everyone else", (ROOT / "LICENSE").read_text(encoding="utf-8"))

    def test_unilateral_withdrawal_freezes_both_pools_without_revoking_grants(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        separation = agreement.split("## 9. Unilateral withdrawal and separation", 1)[1].split("## Schedule A", 1)[0]
        for phrase in (
            "Either Founder may withdraw from joint project governance and cooperation at any time",
            "without cause, the other's consent or a financial settlement",
            "does not terminate the agreement or any vested copyright, patent or product-specific successor permissions",
            "documented time of delivery",
            "it cannot be backdated",
            "A recipient's acknowledgement, signature or agreement is not required",
            "freeze the reciprocal common-material pool for both Founders at all valid admissions",
            "the snapshot is evidence only and does not add uncleared rights",
            "Neither receives automatic special rights to the other's post-separation work",
            "resumption of the ordinary joint admission procedure requires written agreement of both",
            "an unresolved settlement does not suspend withdrawal or vested independent permissions",
        ):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, separation)
        self.assertIn("reciprocal common-material pool then freezes at valid prior admissions", (ROOT / "LICENSE").read_text(encoding="utf-8"))

    def test_post_separation_governance_and_contribution_scope_are_consistent(self) -> None:
        agreement = (ROOT / "FOUNDERS_AGREEMENT.md").read_text(encoding="utf-8")
        governance = (ROOT / "GOVERNANCE.md").read_text(encoding="utf-8")
        contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
        template = (ROOT / ".github" / "PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8")
        self.assertIn("No automatic transfer of the official repository", agreement)
        self.assertIn("neither party may claim a new official designation unilaterally", agreement)
        self.assertIn("without further participation by the departing Founder", agreement)
        self.assertIn("existing branch protections and reviews still apply", governance)
        self.assertIn("Qualifying Product Transfers under Section 4, which are not reserved decisions", governance)
        self.assertIn("ordinary official HCL contributions require public licence clearance", governance)
        self.assertIn("ordinary official HCL contributions require public HCL consent", contributing)
        self.assertIn("ordinary post-separation HCL contributions not admitted to the common pool", template)
        self.assertIn("Qualifying Product Transfers under Section 4", template)
        self.assertIn("Qualifying Product Transfers under Section 4", contributing)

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
