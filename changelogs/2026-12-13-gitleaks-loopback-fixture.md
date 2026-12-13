# Gitleaks historical fixture classification

The full-history security job was blocked by one curl-auth-user finding in the independent test/provenance-fixture-20261212 branch. Review of the exact historical commit and surrounding workflow established that the value is explicitly documented as public synthetic test data, used to authenticate to a disposable registry bound only to loopback, and not a production credential. The same fixed fixture value appears only in the two test workflows on that branch.

Added only the exact fingerprint for the single reported curl line, with redacted match/secret metadata and a regression assertion. No rule, path, branch, or commit range was excluded. Full-history scanning of all fetched refs and current-tree scanning remain enabled.

Verification: 4/4 targeted Gitleaks baseline tests passed; the current source-tree scan found no leaks; full-history scanning covered 977 commits across all fetched refs with zero unbaselined findings; all 134 repository script tests passed; git diff --check passed. The previous 11 baseline fingerprints are unchanged; one exact redacted fingerprint was added. No production code, credential, or external test branch was modified.
