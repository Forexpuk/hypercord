# Legal document consolidation

## Reason and scope

Legal documents and original third-party licence texts were scattered across the repository root, `docs/`, `changelogs/`, `android/`, `linux/`, `plugins/` and `web/`. This made the canonical terms ambiguous and allowed duplicate copies to drift.

## Changes and behaviour

Centralised the canonical HNCL-1.0 draft, authorship/contributor/trademark records, notices, the third-party audit and legal history under `legal/`. Moved Android/Linux supplementary notices and the Geist OFL source plus manifests to `legal/third-party/`. Removed duplicate first-party HNCL copies from the Linux and plugin component trees. The root `LICENSE` and `.github/CONTRIBUTING.md` are navigation pointers; the complete documents live in `legal/`. Engineering and security documentation remain in their normal locations. Stale Markdown links in the root changelog whose historical target files are no longer tracked were converted to plain titles without deleting their entries.

Updated README/PR links, the proposed repository-scope notice, Cargo `license-file` metadata, Android/Linux notice collector inputs, Web predev/prebuild asset preparation, the Docker web-builder context, `.gitattributes`, `.gitignore`, CI/release workflows and regression tests. The Web and container builds now receive the original Geist OFL text from the canonical legal source and copy it unchanged into the static export. Cargo source packages include the canonical HNCL draft as their packaged `LICENSE`.

## Rights and security impact

The HNCL-1.0 licence text, grant status, rights ownership, third-party terms and adoption conditions were not changed. HNCL-1.0 remains `DRAFT FOR REVIEW — NOT EFFECTIVE` and grants no new rights. Third-party licence texts and manifests were moved byte-for-byte; they remain governed by their own terms. This reorganisation does not establish rights clearance, author approval or complete distribution compliance. No runtime application code or production deployment was changed.

## Verification

- `python3 -m unittest discover -s scripts/tests -q` — 135 tests passed.
- `python3 -m unittest discover -s scripts/tests -p test_licensing.py -q` — 14 tests passed; the regression executes the Web notice preparer and compares the generated file byte-for-byte with the canonical OFL source.
- Android notice collector tests — 11 passed; Cargo notice collector tests — 9 passed. The Cargo collector accepted `legal/third-party/linux/` and generated both inventory outputs.
- Web: `npm ci`, `npm run typecheck`, `npm run test:license`, `npm test` (57 tests passed) and `npm run build` passed. `web/out/fonts/OFL.txt` was verified byte-identical to `legal/third-party/fonts/OFL.txt`.
- `cargo metadata` and `cargo package --allow-dirty --no-verify` passed; the generated crate's `LICENSE` was compared byte-for-byte with `legal/LICENSE`.
- Gitleaks current-tree scan found no leaks. Both third-party manifests parse as JSON; moved source texts/manifests match the original Git blobs byte-for-byte.
- Local Markdown links in all moved/modified documents resolve; `git diff --check` passed.

Hosted CI and Security quality gates are exercised by PR #191; their current results are tracked in the pull request checks. The local Docker web-builder smoke attempt was stopped during its container-side `npm ci`; the hosted multi-architecture container job verifies the build-context change end to end. No release or production deployment was attempted.
