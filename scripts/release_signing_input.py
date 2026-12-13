#!/usr/bin/env python3
"""Validate and stage only exact release build artifacts on a fresh runner."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import zipfile

FILES = {
    'android': {'HyperCord-android-unsigned.apk'},
    'windows': {'HyperCord-win-x64.exe', 'HyperCord-windows-notices.zip'},
    'oci': {'image.tar'},
}
MAX_BYTES = 2 * 1024**3


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate_identity(artifact_id, digest):
    require(re.fullmatch(r'[1-9][0-9]{0,18}', artifact_id) is not None, 'Invalid artifact ID')
    require(re.fullmatch(r'[0-9a-f]{64}', digest) is not None, 'Invalid archive SHA-256')


def regular(path):
    info = path.lstat()
    return stat.S_ISREG(info.st_mode) and not (getattr(info, 'st_file_attributes', 0) & 0x400)


def stage(platform, download, destination, digest):
    require(re.fullmatch(r'[0-9a-f]{64}', digest) is not None, 'Invalid archive SHA-256')
    require(download.is_dir() and not download.is_symlink(), 'Missing download directory')
    archives = list(download.iterdir())
    require(len(archives) == 1 and regular(archives[0]), 'Expected exactly one raw artifact archive')
    require(not destination.exists() and not destination.is_symlink(), 'Signing input already exists')
    with archives[0].open('rb') as raw:
        require(0 < os.fstat(raw.fileno()).st_size <= MAX_BYTES, 'Invalid archive size')
        require(hashlib.file_digest(raw, 'sha256').hexdigest() == digest, 'Archive digest mismatch')
        raw.seek(0)
        with zipfile.ZipFile(raw) as archive:
            entries = archive.infolist()
            require(len(entries) == len(FILES[platform]) and {e.filename for e in entries} == FILES[platform], 'Unexpected signing artifact members')
            require(sum(e.file_size for e in entries) <= MAX_BYTES, 'Signing artifact is too large')
            for e in entries:
                mode = stat.S_IFMT(e.external_attr >> 16)
                require(e.orig_filename == e.filename and not e.is_dir() and mode in (0, stat.S_IFREG)
                        and not (e.external_attr & 0x10) and not (e.flag_bits & 1)
                        and e.file_size > 0, 'Invalid signing artifact member')
            with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
                payload = Path(temp) / 'payload'
                payload.mkdir()
                for entry in entries:
                    with archive.open(entry) as source, (payload / entry.filename).open('xb') as target:
                        shutil.copyfileobj(source, target, 1024 * 1024)
                    require((payload / entry.filename).stat().st_size == entry.file_size, 'Unexpected extracted size')
                payload.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('identity', 'extract'))
    parser.add_argument('platform', choices=FILES)
    parser.add_argument('paths', nargs='*', type=Path)
    args = parser.parse_args()
    artifact_id = os.environ.get('UNSIGNED_ARTIFACT_ID', '')
    digest = os.environ.get('UNSIGNED_ARTIFACT_DIGEST', '')
    validate_identity(artifact_id, digest)
    if args.mode == 'extract':
        require(len(args.paths) == 2, 'Expected raw download and output directories')
        stage(args.platform, *args.paths, digest)
    else:
        require(not args.paths, 'Unexpected identity arguments')
    print('Verified unsigned signing artifact ' + args.mode)


if __name__ == '__main__':
    main()
