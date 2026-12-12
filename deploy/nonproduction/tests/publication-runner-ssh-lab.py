#!/usr/bin/env python3
"""Exercise the unmodified publication runner against real isolated sshd/sudo.

This lab intentionally has no Docker daemon or production configuration.
It proves fail-closed transport and host-boundary behavior, not an accepted
live observation or real release publication.
"""
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

work, source = map(Path, sys.argv[1:])
assert Path('/.dockerenv').exists() and not Path('/var/run/docker.sock').exists()
sys.path.insert(0, str(source))
from candidate_evidence import Invalid
from verify_publication_host import verify_host

payload = json.loads((work / 'publication.json').read_text())
request = payload['request']
workflow = request['publication_workflow_sha']
env = {
    'GITHUB_REPOSITORY': 'Forexpuk/hypercord', 'GITHUB_REF': 'refs/heads/main',
    'GITHUB_EVENT_NAME': 'workflow_dispatch',
    'GITHUB_WORKFLOW_REF': 'Forexpuk/hypercord/.github/workflows/release-publication.yml@refs/heads/main',
    'GITHUB_SHA': workflow, 'GITHUB_WORKFLOW_SHA': workflow,
    'GITHUB_RUN_ID': str(request['publication_run_id']),
    'GITHUB_RUN_ATTEMPT': str(request['publication_run_attempt']),
    'PUBLICATION_APPROVAL_SHA256': payload['approval_sha256'],
    'PUBLICATION_SSH_HOST': '127.0.0.1',
    'PUBLICATION_SSH_KEY': (work / 'publication').read_text(),
    'PUBLICATION_SSH_KNOWN_HOSTS': (work / 'known_hosts').read_text(),
}
# Observe real subprocess results without changing the SSH command, input,
# output, execution, or return code. No fake transport or mocked receipt.
real_run = subprocess.run
calls = []

def observed_run(*args, **kwargs):
    result = real_run(*args, **kwargs)
    calls.append((args, kwargs, result))
    return result


def refused(label, values, expected_stderr=None, *, purpose='clients'):
    calls.clear()
    with patch('deploy_candidate.subprocess.run', side_effect=observed_run):
        try:
            verify_host(request['publication'], purpose, values)
        except Invalid:
            pass
        else:
            raise AssertionError(f'Unexpected publication acceptance: {label}')
    if expected_stderr is None:
        assert not calls, label
    else:
        assert len(calls) == 1, label
        args, kwargs, result = calls[0]
        cmd = args[0]
        assert cmd[-2:] == ['hypercord-publication-verify@127.0.0.1', 'verify-publication']
        assert 'StrictHostKeyChecking=yes' in cmd
        assert 'IdentityAgent=none' in cmd
        assert json.loads(kwargs['input'])['request']['purpose'] == purpose
        assert result.returncode != 0 and not result.stdout
        assert expected_stderr in result.stderr.decode(errors='replace'), label
        # ssh_exchange must clean up temporary identity material on refusal.
        assert not Path(cmd[cmd.index('-i') + 1]).exists(), label
    print(f'PASS: real publication runner refused {label}', flush=True)


for purpose in ('image-aliases', 'clients'):
    refused('missing trusted PROD configuration (' + purpose + ')', env,
            'Publication verification refused: FileNotFoundError', purpose=purpose)
# Use a different synthetic host key, not an invalid/missing pin; strict
# checking must reject before any authenticated remote operation.
wrong_host = '127.0.0.1 ' + (work / 'dev.pub').read_text()
refused('wrong pinned host key', dict(env, PUBLICATION_SSH_KNOWN_HOSTS=wrong_host),
        'Host key verification failed')
refused('wrong client identity', dict(env, PUBLICATION_SSH_KEY=(work / 'stage').read_text()),
        'Permission denied')
refused('missing approval identity', dict(env, PUBLICATION_APPROVAL_SHA256=''))
refused('wrong workflow identity', dict(env, GITHUB_WORKFLOW_SHA='b'*40))
print('PASS: actual runner-to-SSH-to-gateway refusal boundary; positive runtime acceptance not tested')
