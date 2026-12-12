# Founder independence — implementation ledger

Status: unsigned draft; initial implementation PR #157 and subsequent revisions. No founder agreement has been signed and no public licence has been adopted by this change.

Goal: give nexxrt and Forexpuk symmetric, independent, royalty-free commercial rights to an expressly agreed common codebase, without future permission or work obligations, while retaining public HCL restrictions for third parties.

Acceptance criteria:
- [x] Separate reciprocal copyright and limited patent permissions, independent products and finances, survival of grants, scope-limited product sublicensing.
- [x] Distinguish the existing production upstream administered by nexxrt from Forexpuk's feature-development fork; preserve the current deployment and repository ownership.
- [x] Record that domain and VPS administration stays with the respective owners, with actual oral permission for Forexpuk; no guaranteed access or infrastructure obligations. Independent hosting does not require the other Founder's consent.
- [x] Record Forexpuk's selected option B in the unsigned draft: development-fork changes remain with their respective rights holders; only agreed official upstream integration and recorded scoped consent admit them to the reciprocal pool. Initial fork-only changes were excluded under that earlier decision, superseded for the initial schedule by the commercial model below. Both Founders must approve the exact final text before execution.
- [x] Explicit initial rights inventory and future admissions; separate consent from third-party contributors; no automatic transfer of private developments.
- [x] Reconcile HCL Sections 2–5, 6, 8, 10, 12–14 and new Section 16, retain all existing public restrictions and MIT plugin scope.
- [x] Separate founder grant effectiveness from public HCL publication. The earlier execution prerequisite for public adoption is superseded by the owner-approved independent-adoption decision below.
- [x] Preserve prior third-party licence work, notices and tests; add textual consistency regressions.
- [x] Verify CI and Security at revision 83b1ff6: CI run 48779410776 and Security run 48779338548 passed.
- [x] Add advance permission for qualifying product business sales/change of control, including written assumption, product-specific successor rights, anti-circumvention and non-retroactivity.
- [x] Define unilateral withdrawal, objective notice/cutoff, frozen reciprocal pool, continuing routine governance and preservation of vested grants.
- [x] Record shared official brand rights and freedom to establish a distinct independent brand, subject to actual rights held.
- [x] Implement and verify exact-scope upstream transfer evidence tooling and regression tests (no automatic legal admission). Local verification: 92 tests passed (27 licensing, 8 real-Git admission CLI, 15 release automation, 6 Alpine, 9 Cargo, 11 Android, 8 Windows, 8 web notice tests); HCL copies byte-identical; MIT unchanged. Actual upstream adoption and first real authorised transfer remain deferred.
- [x] Verify CI and Security at d352314: CI 48786286692 and Security 48786203017 succeeded.
- [x] Final cross-document consistency pass: qualifying integration with advance consent vests rights without a second approval; late records do not move the separation cutoff; ordinary PR evidence is sufficient, CLI optional; independent use of an existing repository, accurate dual-repository attribution and hosted Founder Product notices clarified.
- [x] Reproduce and correct the Git ancestry false positive: a side-parent commit reachable through an ours merge was accepted by the old CLI. The new first-parent range check rejects it and preserves support for genuine two-parent merges and squash/cherry-pick-equivalent deltas.
- [x] Local final audit verification: 97 tests passed (30 licensing, 10 real-Git admission CLI, 15 release automation, 6 Alpine, 9 Cargo, 11 Android, 8 Windows, 8 web notice tests); HCL copies byte-identical; MIT unchanged.
- [x] Independent follow-up consistency review on top of d12757c: clarify scoped successor/customer permissions versus public HCL terms, official branding use in the development fork, and the inability of reserved decisions to expand approval requirements for independent activities. Re-ran 98 targeted local tests (31 licensing, 10 real-Git admission CLI, 15 release automation, 6 Alpine, 9 Cargo, 11 Android, 8 Windows, 8 web notice tests); all passed; HCL copies byte-identical; MIT unchanged.
- [x] Follow-up cross-document check: allow prospective written resumption and repeat withdrawal without retroactive pool expansion; freeze the notice conditions of vested grants to the approved licence revision; clarify the distinct Section 9 admission of already-integrated material. Combined local verification: 99 targeted tests passed (32 licensing, 10 real-Git admission CLI, 15 release automation, 6 Alpine, 9 Cargo, 11 Android, 8 Windows, 8 web notice tests).
- [ ] Verify CI and Security at the final follow-up revision.
- [ ] Public adoption: obtain fresh written approval of the exact revised public HCL text from both Project Authors, applicable additional rights-holder permissions, an immutable cleared public scope record, applicable third-party compliance and coordinated publication under Section 14.
- [ ] Separate founder execution: complete the rights schedule, identify legal parties, choose law/forum, obtain both signatures, affected rights-holder consent and agreement on fixed contractual notices, and review enforceability before the separate reciprocal grants become effective.
- [ ] Resolve existing third-party licence audit release blockers independently.

Out of scope: signing for either Founder, changing repository ownership/branch protections, releasing software, altering runtime code, changing pre-existing contracts or user-data rights.

Owner scope decision: defer existing-IP inventory, separate deployment, and legal execution. Current work is the upstream admission evidence procedure and shared/independent branding only. Public rights clearance and separate founder execution remain independent outstanding requirements under their respective conditions; neither is completed by technical review. The earlier scope deferral remains in force. Do not equate green textual tests with legal effectiveness.

## Final cross-document scenario review

| Scenario | Intended draft outcome |
| --- | --- |
| Valid advance grants, agreed upstream integration, later reviewer refuses acknowledgement | Rights vest at actual integration; either Founder can retain evidence. |
| Fork-only merge, publication, unauthorised copying, or omitted rights holder | No special founder grant. |
| Partial integration | Only the authorised integrated scope enters the pool. |
| Qualifying merge before separation, evidence recorded afterwards | Earlier grant survives; evidence does not move the cutoff. |
| Integration at or after separation | Ordinary admission closed; a new express grant and both Founders' agreement are necessary. |
| Joint cooperation resumes, then a Founder withdraws again | Written prospective resumption only; no automatic admission of intervening work; the next cutoff preserves all valid grants. |
| Later HCL amendments | Do not enlarge notice obligations or diminish vested separate grants without express consent. |
| Repository or host access revoked | Vested IP rights remain; no right to continued access. |
| Independent product, pricing, hosting, brand or qualifying business transfer | No second-Founder veto within the effective grant and separately owned or cleared rights. |
| Change of common licence, official designation, shared marks, common assets or new project-wide commercial permission | Reserved consent remains necessary; no change to independent grants. |
| Ordinary public recipient | HCL commercial limitations remain; MIT plugin boundary unchanged. |
| Unsigned agreement or uncleared material | No special permission under this draft. |

The intended result is a stable draft pending current-revision CI/Security, not a finding of legal enforceability or completed rights clearance. No live upstream admission or deployment was performed. The owner has deferred existing-IP inventory, separate deployment and execution. Preserve the agreed scope and do not request new reviews from nexxrt or change infrastructure solely for this draft.

## Independent public licence adoption (2026-12-12)

Owner approved separating public HCL adoption from execution of the Founders Agreement and adoption of Governance. The public licence must still have fresh express approvals of the exact revised terms from both founders, additional rights-holder permissions, an immutable cleared public scope record, applicable third-party compliance and coordinated publication. At that revision Schedule A, legal identities, governing law, signatures and governance approval remained mandatory for the separate reciprocal grants, not for ordinary HCL adoption; the governance prerequisite is superseded below. No grant is activated by this edit. Existing rights, commercial restrictions, attribution, MIT scope and Section 16 remain unchanged. The prior review of PR #157 is not renewed approval of these amendments. Next: review the changed terms with both authors, confirm public rights and exclusions, and publish the cleared scope under Section 14; separate founder execution may proceed independently.

Review follow-up: the old combined adoption checklist is now split into two independent outstanding paths; Governance matches CONTRIBUTING.md. The new consistency regression failed before correction, and a temporary contradictory Section 14 prerequisite failed the complete-section guard. 33 licensing tests and 163 repository script tests passed on integration head `dec098e3a35309fa1019d7f2da1538a206bfd803`. No new substantive licence terms, approval, signatures, clearance or deployment are asserted by this follow-up. Next technical step: fresh hosted CI/Security and remaining review. Actual public adoption and separate execution remain out of scope until their respective documented conditions are met.

## Interim copyright reservation (2026-12-12)

Owner requested practical protection of the currently public code pending licence adoption. Preserve the approved draft structure and both founders' rights; no new public grant, no signed agreement, no retroactive revocation. GitHub API inspection at development main `40eab78898960d8e0ba9bdc11739d0c30e8538a9` showed one root LICENSE history entry (`a82cda3b70b7dac5baa4a84c6d18cb41eb7f60ee`); the preceding root and current official upstream root lacked a LICENSE, and upstream root LICENSE history was empty. These limited checks do not exclude path-specific notices, historical releases, or separate grants. Publish an explanatory reservation in both root and package notices; preserve HCL copies and MIT scope. No official upstream modification in this PR. Existing Schedule A and signature/consent requirements remain open. Next: review current PR and CI, reconcile the official upstream notice with its maintainer, build a candidate provenance inventory from Git history, obtain actual rights-holder clearance, and execute the agreement before adoption. No legal identity or consent is inferred from Git authorship.

Review follow-up on PR #187: the interim reservation is now contained within the removable draft line of all three identical HCL copies, matching the MIT preamble lifecycle. The new regression failed before the fix and passed afterward; 34 licensing and 164 total script tests passed on pre-documentation tree `c0a7960111020e0a4e19852596e3fa9209e70cb2`. No substantive licence text changed. Next: verify current review threads and hosted gates, then merge through normal protection; adoption and actual rights clearance remain out of scope.


Combined review note: the interim reservation entry above is historical. Its reference to agreement execution before public adoption is superseded by the independent public adoption decision; separate founder execution remains required for reciprocal founder grants. No licence adoption, signature, rights clearance or author approval is established by this reconciliation.


## Joint and independent commercialization (2026-12-12)

Owner specified equal independent commercialization rights for both Founders, with 50/50 distributable profit from all official joint commercial activity and each Founder retaining their own independent business proceeds. This supersedes the earlier restriction on initial admission of fork-only material: the initial Schedule A can expressly admit exact cleared material from either repository, but only with both Founders' and affected rights holders' consent. The ordinary subsequent upstream admission and post-separation rules are unchanged. Reciprocal grant execution is independent of public HCL/MIT approval and Governance adoption; fixed contractual notice terms are identified at signing. The public HCL restrictions and MIT scope remain unchanged. Official commercial terms, operator and budget require joint authorization; routine transactions within that authority do not. Joint records, accounting, distributions and related-party expense controls are specified; withdrawal alone does not change the joint profit allocation or terminate vested independent rights.

Acceptance: matching HCL copies, preserved Section 14 and public restrictions, symmetric financial provisions and explicit scope/consent boundaries, regression tests and review. Execution, governing law/forum, verified Schedule A, third-party clearance, actual commercial operator and terms, and public licence adoption remain outstanding. No signature, consent by nexxrt or operative grant is inferred from this PR. Next: review the exact revised terms, independently verify rights and exclusions, and obtain actual approvals and signatures before relying on them.

Review follow-up on PR #189: address external operator obligations, pre-effective-date accruals, non-cash consideration, late refunds and chargebacks, continuing commercial authority within approved limits, and before/after changelog. No retroactive allocation or obligation to cover losses beyond repayment of excess distributions is introduced.

Preliminary provenance inventory: development main `f75832b3bb0374cd2715ad4ec09e31a53fb2ab7c`; upstream main `39b98dfa84aff12210e63f7baf8805879f750fb4`; merge base `0d062c981fb888f64c6208f9931e3aefa31ab183`. Full reachable histories: 203 unique commits, 810 distinct paths, 409 identical entries, 159 differing entries, 240 development-only, two upstream-only. The candidate manifest was independently rebuilt from the same Git objects and matched byte-for-byte; TSV SHA-256 `de4a41ffe283cae7ef6f6cafe0d77ae02abc0b9335b549cc6f27fddbfbe73744`. Actual author identities, ownership, contributions under employment or third-party terms, rights-holder permissions, and asset/dependency clearance remain unverified. Zero paths admitted or cleared. No personal metadata or private working-directory paths are published. Next: review the candidate inventory with both Founders and record rights-holder evidence and explicit grants; do not activate any rights based solely on Git history.

Follow-up local verification: 37 licensing tests, 167 repository script tests, git diff --check and byte-identical HCL copies. Fresh hosted checks and review pending.
