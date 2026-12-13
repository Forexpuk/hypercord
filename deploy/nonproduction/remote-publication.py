#!/usr/bin/env python3
"""Fixed, observation-only publication SSH entry point."""
import json
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys

INSTALL = Path('/opt/hypercord/nonproduction')
LIMIT = 4096


class Denied(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Denied(message)


def verify_install():
    for path in (Path('/opt'), INSTALL.parent, INSTALL):
        st = path.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                'Untrusted publication installation')
    for name in ('remote-publication.py', 'publication_authorization.py', 'publication_evidence.py',
                 'candidate_evidence.py', 'production_rollout.py', 'stage_acceptance.py', 'rollout.py',
                 'operations_readiness.py', 'periodic_backup.py', 'compose.vps.yml', 'legacy-probe-only.sh'):
        st = (INSTALL / name).lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                'Untrusted publication implementation')


def read_request(stream):
    from candidate_evidence import DIGEST, object_json
    from publication_authorization import validate_request

    def timeout(*_args):
        raise Denied('Publication request read timed out')
    previous = signal.signal(signal.SIGALRM, timeout)
    signal.alarm(10)
    try:
        raw = stream.read(LIMIT + 1)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)
    require(0 < len(raw) <= LIMIT, 'Invalid publication request length')
    request = object_json(raw)
    require(set(request) == {'request', 'approval_sha256'}
            and isinstance(request['approval_sha256'], str)
            and DIGEST.fullmatch(request['approval_sha256']), 'Invalid publication request')
    validate_request(request['request'])
    return request


def main():
    require(os.geteuid() == 0 and len(sys.argv) == 1, 'Fixed root publication entry point required')
    require(os.environ.get('SUDO_USER') == 'hypercord-publication-verify', 'Wrong publication identity')
    require(os.environ.get('SSH_ORIGINAL_COMMAND') == 'verify-publication', 'Only verify-publication is permitted')
    verify_install()
    sys.path.insert(0, str(INSTALL))
    from candidate_evidence import Invalid
    from rollout import Refusal, load_target
    from production_rollout import load_production
    from publication_authorization import verify
    try:
        request = read_request(sys.stdin.buffer)
        receipt = verify(load_target('stage'), load_production(), request['request'], request['approval_sha256'], require_hold=True)
    except (Invalid, Refusal) as exc:
        raise Denied('Current publication authorization not verified') from exc
    print(json.dumps(receipt, sort_keys=True, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except (Denied, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f'Publication verification refused: {exc if isinstance(exc, Denied) else type(exc).__name__}', file=sys.stderr)
        sys.exit(1)
