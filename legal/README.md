# Legal materials

This directory is the single source of truth for HyperCord legal documents and source notice texts. Do not keep duplicate first-party licence files or third-party notice source files in component directories. Build and release workflows must copy from here into generated distribution artifacts when a package requires an accompanying notice.

## Project documents

- [`LICENSE`](LICENSE) — proposed HNCL-1.0. **Draft only; not effective and grants no new rights.**
- [`NOTICE.md`](NOTICE.md) — proposed scope, exclusions, rights reservation and third-party distribution notes.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — contributor declaration and permission requirements.
- [`AUTHORS.md`](AUTHORS.md) and [`AI_CONTRIBUTORS.md`](AI_CONTRIBUTORS.md) — author and attribution records.
- [`TRADEMARKS.md`](TRADEMARKS.md) — project identity and trademark disclaimer.
- [`THIRD_PARTY_LICENSE_AUDIT.md`](THIRD_PARTY_LICENSE_AUDIT.md) — dependency, notice and packaging evidence with unresolved obligations.

## Third-party source texts and evidence

- `third-party/android/` — Android supplementary notice texts and pinned Maven evidence manifest.
- `third-party/linux/` — exact upstream Rust crate licence texts and provenance manifest.
- `third-party/fonts/OFL.txt` — original Geist font SIL Open Font License text. The Web build copies it unchanged into `web/out/fonts/OFL.txt`; the container build context explicitly supplies the same source to the Web builder. The generated public copy is not checked in.

These files retain their original third-party terms. Moving them here does not place them under HNCL or establish that every distribution obligation is satisfied. Generated Go, Windows, Android, Web, container and operating-system notices continue to be collected from their exact build inputs.

## History

`history/` contains the historical legal change records formerly stored in `changelogs/`. Engineering and security changelogs remain in the repository's `changelogs/` directory.

## Repository entry points

The root `LICENSE` and `.github/CONTRIBUTING.md` are short navigation pointers only. The complete project terms and contributor declaration live in this directory. The source of truth must not be duplicated under `linux/`, `plugins/`, `android/` or `web/`.

## Cleanup record

The legal directory consolidation moved the canonical HNCL text, author/contributor/trademark records, notices, the third-party audit, legal history, Android/Linux supplementary notices and the Geist OFL text into this directory. CI, release workflows, Cargo metadata, web asset preparation and regression tests were updated to consume the central paths. Original third-party notice bytes and manifests are preserved. No licence terms were adopted or changed by this reorganisation.
