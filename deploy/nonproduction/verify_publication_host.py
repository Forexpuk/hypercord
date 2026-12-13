#!/usr/bin/env python3
"""Trusted publication runner: require exact current authorization over pinned SSH."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

from candidate_evidence import DIGEST, Invalid, REPO, number, object_json, require
from deploy_candidate import ssh_exchange
from publication_authorization import PURPOSES, request_for
from rollout import Refusal


def make_request(publication, purpose, env):
    require(env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_REF'] == 'refs/heads/main'
            and env['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
            and env['GITHUB_WORKFLOW_REF'] == REPO + '/.github/workflows/release-publication.yml@refs/heads/main'
            and env['GITHUB_SHA'] == env['GITHUB_WORKFLOW_SHA'], 'Invalid publication workflow context')
    approval = env['PUBLICATION_APPROVAL_SHA256']
    require(DIGEST.fullmatch(approval), 'Missing or invalid current publication approval')
    request = request_for(publication, number(env['GITHUB_RUN_ID']), number(env['GITHUB_RUN_ATTEMPT']),
                          env['GITHUB_WORKFLOW_SHA'], purpose)
    return {'request': request, 'approval_sha256': approval}


def verify_receipt(receipt, request):
    # Python equality conflates booleans, integers and equal floats. Compare
    # the complete decoded JSON contract without that numeric coercion.
    require(isinstance(receipt, dict), 'Current publication receipt mismatch')
    try:
        canonical = json.dumps(receipt, sort_keys=True, separators=(',', ':'), allow_nan=False)
        expected = json.dumps(request['request'], sort_keys=True, separators=(',', ':'), allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise Invalid('Invalid publication receipt JSON') from exc
    require(canonical == expected, 'Current publication receipt mismatch')


def verify_host(publication, purpose, env):
    request = make_request(publication, purpose, env)
    receipt = ssh_exchange('publication', request, env['PUBLICATION_SSH_HOST'],
                           env['PUBLICATION_SSH_KEY'], env['PUBLICATION_SSH_KNOWN_HOSTS'], timeout=150)
    verify_receipt(receipt, request)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('purpose', choices=PURPOSES)
    parser.add_argument('evidence', type=Path)
    args = parser.parse_args()
    env = os.environ
    actual = subprocess.check_output(['git', 'rev-parse', '--verify', 'HEAD'], text=True, timeout=10).strip()
    require(actual == env['GITHUB_WORKFLOW_SHA'], 'Publication checkout differs from trusted workflow')
    require(subprocess.run(['git', 'diff', '--quiet', 'HEAD', '--'], timeout=10).returncode == 0,
            'Publication policy checkout has tracked changes')
    evidence = object_json(args.evidence.read_bytes())
    verify_host(evidence['publication'], args.purpose, env)
    print('Verified current production publication authorization')


if __name__ == '__main__':
    try:
        main()
    except (Invalid, Refusal, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        print(f'Publication refused: {exc if isinstance(exc, (Invalid, Refusal)) else type(exc).__name__}', file=sys.stderr)
        sys.exit(1)
