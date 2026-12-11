# Founder independence — implementation ledger

Status: draft for PR #157. No founder agreement has been signed and no public licence has been adopted by this change.

Goal: give nexxrt and Forexpuk symmetric, independent, royalty-free commercial rights to an expressly agreed common codebase, without future permission or work obligations, while retaining public HCL restrictions for third parties.

Acceptance criteria:
- [x] Separate reciprocal copyright and limited patent permissions, independent products and finances, survival of grants, scope-limited product sublicensing.
- [x] Distinguish the existing production upstream administered by nexxrt from Forexpuk's feature-development fork; preserve the current deployment and repository ownership.
- [x] Record that domain and VPS administration stays with the respective owners, with actual oral permission for Forexpuk; no guaranteed access or infrastructure obligations. Independent hosting does not require the other Founder's consent.
- [x] Record Forexpuk's selected option B in the unsigned draft: development-fork changes remain with their respective rights holders; only agreed official upstream integration and recorded scoped consent admit them to the reciprocal pool. Initial fork-only changes are excluded. Both Founders must approve the exact final text before execution.
- [x] Explicit initial rights inventory and future admissions; separate consent from third-party contributors; no automatic transfer of private developments.
- [x] Reconcile HCL Sections 2–5, 6, 8, 10, 12–14 and new Section 16, retain all existing public restrictions and MIT plugin scope.
- [x] Separate founder grant effectiveness from later public HCL publication, while keeping public adoption contingent on execution.
- [x] Preserve prior third-party licence work, notices and tests; add textual consistency regressions.
- [x] Verify CI and Security at revision 83b1ff6: CI run 48779410776 and Security run 48779338548 passed.
- [x] Add advance permission for qualifying product business sales/change of control, including written assumption, product-specific successor rights, anti-circumvention and non-retroactivity.
- [x] Define unilateral withdrawal, objective notice/cutoff, frozen reciprocal pool, continuing routine governance and preservation of vested grants.
- [x] Record shared official brand rights and freedom to establish a distinct independent brand, subject to actual rights held.
- [x] Implement and verify exact-scope upstream transfer evidence tooling and regression tests (no automatic legal admission). Local verification: 92 tests passed (27 licensing, 8 real-Git admission CLI, 15 release automation, 6 Alpine, 9 Cargo, 11 Android, 8 Windows, 8 web notice tests); HCL copies byte-identical; MIT unchanged. Actual upstream adoption and first real authorised transfer remain deferred.
- [ ] Verify CI at the current revised admission-tooling revision.
- [ ] Complete rights schedule, identify parties, choose law/forum, obtain both signatures and affected rights-holder consent, and review legal enforceability before public adoption.
- [ ] Resolve existing third-party licence audit release blockers independently.

Out of scope: signing for either Founder, changing repository ownership/branch protections, releasing software, altering runtime code, changing pre-existing contracts or user-data rights.

Owner scope decision: defer existing-IP inventory, separate deployment, and legal execution. Current work is the upstream admission evidence procedure and shared/independent branding only. The unresolved rights schedule, consent and legal review remain adoption prerequisites, not current work. Do not equate green textual tests with legal effectiveness.
