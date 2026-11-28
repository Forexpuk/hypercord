#!/bin/sh
set -eu

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
hook="$repo_root/.githooks/pre-push"
[ -x "$hook" ]

if printf '%s\n' 'refs/heads/feature/test 111111 refs/heads/main 000000' | "$hook" >/tmp/hypercord-pre-push.out 2>&1; then
  echo 'FAIL: direct main push was not blocked' >&2
  exit 1
fi
if ! grep -q 'direct pushes to main are blocked' /tmp/hypercord-pre-push.out; then
  echo 'FAIL: main push rejection did not explain the policy' >&2
  exit 1
fi

printf '%s\n' 'refs/heads/feature/test 111111 refs/heads/feature/test 000000' | "$hook"
printf '%s\n' '(delete) 000000 refs/heads/feature/old 111111' | "$hook"
printf '%s\n' 'PASS: local pre-push guard blocks main and permits feature branches'
