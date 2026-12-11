# Upstream admission evidence

**Draft procedure. No legal grant is activated by this tooling.** Apply only to expressly agreed admissions under FOUNDERS_AGREEMENT.md Sections 2 and 9. Ordinary development PRs in Forexpuk/hypercord do not require a separate founder grant or an admission record.

## Roles and scope

The designated official production upstream is nexxrt/safkjkgfasgfkdjalkaffa, branch main. The development fork is Forexpuk/hypercord. Changes remain with their respective rights holders until valid upstream admission. Existing public licence rights and vested permissions are unaffected. This procedure does not audit or determine ownership of existing code.

The utility is read-only with respect to Git and the remote. It generates JSON on stdout and has no GitHub write permissions, no secrets, and no authority to grant rights. It compares exact old/new Git blob IDs and file modes for explicitly selected whole-file changes. A different commit hash after a squash or cherry-pick is acceptable if the selected delta is identical. If upstream has a different baseline or only part of a file is being transferred, isolate the exact transfer on a source revision based on the appropriate upstream baseline and prepare a new candidate. Do not silently widen scope to make a comparison pass. Deletions and additions are recorded as such; a rename is represented by deletion/addition. Unselected paths are not admitted. Submodule references or other third-party material do not establish rights to underlying content.

## 1. Prepare the agreed scope

Use a trusted local checkout with the full source history and the exact agreement revision. Replace the illustrative variables with real full commit SHAs and actual rights-holder identifiers. The initial candidate includes a SHA-256 fingerprint of the complete canonical JSON scope (excluding the fingerprint field itself), the exact agreement bytes' SHA-256, Git source range, declared rights holders and changed blobs/modes. No list of holders is inferred from Git authorship.

```bash
python3 scripts/upstream_admission.py prepare \
  --source-base "$SOURCE_BASE" --source-head "$SOURCE_HEAD" \
  --agreement-revision "$AGREEMENT_SHA" \
  --path "$AGREED_PATH" --holder "$RIGHTS_HOLDER" > candidate.json
```

Repeat --path and --holder for every included file and relevant rights holder. Store the candidate in the intended upstream PR or durable agreed records. Do not use this command for unrelated fork-only development.

## 2. Obtain scoped consent

Each actual rights holder must expressly authorise integration and the separate founder grant under the exact agreed version, referencing the candidate SHA-256. The reviewer must confirm identity, authority, scope, applicable licences, and that all necessary holders are included. A checked box by an unrelated person, a merge, an AI credit, or a reference to a nonexistent declaration does not constitute consent. Record evidence references in a JSON array, for example:

```json
[
  {
    "holder": "RIGHTS_HOLDER_IDENTIFIER",
    "evidence": "REFERENCE_TO_ACTUAL_WRITTEN_CONSENT",
    "candidate_sha256": "REPLACE_WITH_EXACT_CANDIDATE_SHA256",
    "authorised": true
  }
]
```

This example is not a consent record. Keep confidential identity details and signed agreements outside public Git; use suitable durable references. Every declared holder must have one matching reference. The tool validates structural coverage and fingerprint binding, not authenticity, authority or consent itself.

## 3. Record the upstream Git evidence

After agreed integration, fetch official upstream main through the normal authorised Git workflow. The local remote named upstream must point at https://github.com/nexxrt/safkjkgfasgfkdjalkaffa (or the equivalent Git SSH URL). Select the exact upstream base and integration head for the approved PR or reviewed transfer range. Confirm the PR destination and merge event independently. The utility checks that the integration head is reachable from the local upstream tracking main and that each selected file's exact old/new delta matches. It rejects missing scope, mismatches, tampered candidates, incomplete or mismatched consent references and wrong remote configuration. It does not fetch or authenticate the current remote state.

```bash
python3 scripts/upstream_admission.py record \
  --candidate candidate.json --consents consents.json \
  --upstream-base "$UPSTREAM_BASE" --upstream-head "$UPSTREAM_HEAD" \
  --upstream-main-ref refs/remotes/upstream/main > pending-admission.json
```

Other changed upstream paths are explicitly listed as not admitted by this record. A failed comparison produces no successful JSON record; inspect the error and prepare an exact revised candidate if needed. Do not treat net Git delta equality as proof of who wrote, authorised or accepted the code.

## 4. Final reviewer confirmation (not automated)

The output is always **pending_manual_admission**, with effective_at set to null. The authorised reviewer must verify the live upstream integration, the exact approved and executed agreement, genuine rights-holder consents, all necessary permissions, the agreed scope, and the separation cutoff if applicable. Record the reviewer, evidence fingerprint/reference, exact admitted material, applicable agreement revision and effective date/time in the durable admission record. Do not mark anything as admitted while the agreement remains unsigned. After separation, the additional written agreement of both Founders and all required grants under Section 9 are still necessary.

No workflow automatically merges code, posts consent, grants rights, or changes the existing VPS, domain, accounts, repository permissions or brand. CI executes disposable real-Git regression tests only. Adoption in the official upstream requires the project's normal approval and integration process; this PR only supplies the tooling in the development fork.
