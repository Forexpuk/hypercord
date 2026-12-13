# Legal document consolidation

Centralised HyperCord legal documents and original third-party licence/notice sources under `legal/`. Removed redundant first-party HNCL copies from the Linux and plugin component trees; retained a root `LICENSE` navigation pointer and a GitHub-discoverable contribution pointer. Moved legal history out of the engineering changelog directory. Removed stale Markdown links in the root changelog whose historical source files are no longer tracked, preserving the entry titles.

Updated README and PR links, the proposed repository-scope notice, Cargo licence metadata, Android/Linux notice collector inputs, Web OFL asset preparation, the container build context, `.gitattributes`, CI/release workflows and regression tests. The container builder now copies the canonical OFL source into its build stage before running the Web lifecycle hook. The Web build now copies the original Geist OFL text from `legal/third-party/fonts/OFL.txt` into the static export without maintaining a second checked-in copy.

No licence wording, grant status, rights ownership, third-party terms or adoption conditions were changed. HNCL-1.0 remains a draft and grants no new rights. Moving files does not establish legal clearance or complete distribution compliance.

Verification is recorded in the associated pull request after targeted tests and hosted CI complete.
