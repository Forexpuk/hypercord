#!/usr/bin/env python3
"""Prepare only a disposable GitHub-hosted Docker runner for config-digest E2E.

Do not use on a VPS, developer machine, self-hosted runner or populated daemon.
Existing images may be hidden by the store switch; no image conversion occurs.
"""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/nonproduction'))
from rollout import Refusal, docker, require, require_config_digest_store

CONFIG = Path('/etc/docker/daemon.json')
INFO_FORMAT = '{"driver":{{json .Driver}},"status":{{json .DriverStatus}}}'
MAX_CONFIG = 65536


def require_context(env, uid):
    require(uid == 0 and env.get('GITHUB_ACTIONS') == 'true'
            and env.get('RUNNER_ENVIRONMENT') == 'github-hosted'
            and env.get('RUNNER_OS') == 'Linux'
            and env.get('GITHUB_REPOSITORY') == 'Forexpuk/hypercord',
            'Docker store preparation is only for disposable canonical GitHub-hosted Linux jobs')


def parse_json(raw):
    def unique(items):
        value = {}
        for key, item in items:
            require(key not in value, 'Duplicate Docker configuration field')
            value[key] = item
        return value

    def reject_constant(_):
        raise Refusal('Invalid non-finite Docker configuration value')

    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=reject_constant)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise Refusal('Invalid Docker configuration JSON') from exc


def classic_config(raw):
    require(len(raw) <= MAX_CONFIG, 'Oversized Docker daemon configuration')
    value = parse_json(raw)
    require(isinstance(value, dict) and value.get('storage-driver') in (None, 'overlayfs', 'overlay2')
            and value.get('storage-opts', []) == [], 'Unknown Docker storage configuration')
    features = value.setdefault('features', {})
    require(isinstance(features, dict) and ('containerd-snapshotter' not in features
            or type(features['containerd-snapshotter']) is bool), 'Invalid Docker feature configuration')
    features['containerd-snapshotter'] = False
    value['storage-driver'] = 'overlay2'
    return value


def require_empty():
    require(not docker('ps', '-aq', '--no-trunc', timeout=10)
            and not docker('volume', 'ls', '-q', timeout=10),
            'Refusing to change Docker image store with existing workloads or volumes')


def require_containerd(info):
    require(isinstance(info, dict) and set(info) == {'driver', 'status'}
            and info['driver'] == 'overlayfs' and isinstance(info['status'], list)
            and all(isinstance(pair, list) and len(pair) == 2
                    and all(isinstance(item, str) for item in pair) for pair in info['status']),
            'Unknown Docker image store; refusing runner preparation')
    status = dict(info['status'])
    require(len(status) == len(info['status']) and status.get('driver-type') == 'io.containerd.snapshotter.v1',
            'Unknown or ambiguous containerd store metadata')


def original_config(path):
    for directory in (Path('/etc'), path.parent):
        st = directory.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                'Untrusted Docker configuration directory')
    if not path.exists() and not path.is_symlink():
        return None, 0o644
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022
            and st.st_size <= MAX_CONFIG, 'Untrusted Docker daemon configuration')
    return path.read_bytes(), stat.S_IMODE(st.st_mode)


def atomic_config(path, raw, mode, *, validate=False):
    fd, name = tempfile.mkstemp(prefix='.hc-ci-docker-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        if validate:
            system('/usr/bin/dockerd', '--validate', '--config-file', name)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def system(*args):
    result = subprocess.run(args, capture_output=True, timeout=90, check=False,
                            env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'HOME': '/root', 'LC_ALL': 'C'})
    require(result.returncode == 0, 'Docker runner preparation command failed: ' + Path(args[0]).name)


def prepare():
    require_context(os.environ, os.geteuid())
    try:
        require_config_digest_store()
    except Refusal:
        # Never change an unknown or unreachable daemon. The second probe
        # must independently identify the supported transition from containerd.
        require_containerd(parse_json(docker('info', '--format', INFO_FORMAT, timeout=10)))
    else:
        print('Classic Docker store already admitted; no configuration changed')
        return
    require_empty()
    previous, mode = original_config(CONFIG)
    replacement = (json.dumps(classic_config(previous if previous is not None else b'{}'), sort_keys=True) + '\n').encode()
    atomic_config(CONFIG, replacement, mode, validate=True)
    try:
        system('/usr/bin/systemctl', 'restart', 'docker.service')
        require_config_digest_store()
        require_empty()
    except (Refusal, OSError, subprocess.SubprocessError):
        # Restore the original runner configuration, not a guessed default.
        if previous is None:
            CONFIG.unlink()
        else:
            atomic_config(CONFIG, previous, mode)
        system('/usr/bin/systemctl', 'restart', 'docker.service')
        raise
    print('Disposable runner prepared with classic overlay2; verified config-digest contract')


if __name__ == '__main__':
    try:
        prepare()
    except (Refusal, OSError, ValueError, TypeError, subprocess.SubprocessError) as exc:
        print('Docker runner preparation refused: ' + (str(exc) if isinstance(exc, Refusal) else type(exc).__name__), file=sys.stderr)
        sys.exit(1)
