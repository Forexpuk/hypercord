#!/usr/bin/env bash
# At STAGE-gated cutover replace the old forced command with this diagnostic.
# Never read configuration, contact Docker, or mutate the application.
set -euo pipefail
[[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^deploy\ ([A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?)\ (sha256:[a-f0-9]{64})$ ]] || {
  echo 'Only the legacy no-token diagnostic is permitted.' >&2
  exit 1
}
if IFS= read -r -n 1 -t 10 ignored && [[ -n "$ignored" ]]; then
  echo 'Legacy production deployment disabled; use STAGE-gated promotion.' >&2
else
  echo 'Missing ephemeral GHCR read token on stdin.' >&2
fi
exit 1
