#!/usr/bin/env python3
"""Validate the bounded BuildKit OCI archive handed to a trusted release runner.

This checks content custody, platform identity and embedded evidence presence;
GitHub-issued attestations and release admission are separate gates.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
import tarfile
import shutil
import tempfile

INDEX = 'application/vnd.oci.image.index.v1+json'
MANIFEST = 'application/vnd.oci.image.manifest.v1+json'
CONFIG = 'application/vnd.oci.image.config.v1+json'
EMPTY_CONFIG = 'application/vnd.oci.empty.v1+json'
LAYERS = {'application/vnd.oci.image.layer.v1.tar',
          'application/vnd.oci.image.layer.v1.tar+gzip',
          'application/vnd.oci.image.layer.v1.tar+zstd'}
STATEMENT = 'application/vnd.in-toto+json'
PROVENANCE = {'https://slsa.dev/provenance/v0.2', 'https://slsa.dev/provenance/v1'}
SBOM = 'https://spdx.dev/Document'
MAX_ARCHIVE = 2 * 1024**3
MAX_JSON = 16 * 1024**2
MAX_MEMBERS = 10000
DIGEST = re.compile(r'sha256:[0-9a-f]{64}')


class InvalidOci(ValueError):
    """Fixed, non-data-dependent refusal reason suitable for workflow logs."""


def require(condition, message):
    if not condition:
        raise InvalidOci(message)


def unique_object(items):
    result = {}
    for key, value in items:
        require(key not in result, 'Duplicate OCI JSON key')
        result[key] = value
    return result


def json_object(raw):
    value = json.loads(raw, object_pairs_hook=unique_object)
    require(isinstance(value, dict), 'Expected OCI JSON object')
    return value


def verify(path, expected, source, tag, *, stage=None):
    require(DIGEST.fullmatch(expected) and re.fullmatch(r'[0-9a-f]{40}', source)
            and re.fullmatch(r'v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', tag),
            'Invalid expected index/source/version')
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_ARCHIVE, 'Invalid OCI archive size or type')
    with tarfile.open(path, 'r:') as archive:
        members, names = {}, set()
        for member in archive:
            name = member.name
            require(name not in names and len(names) < MAX_MEMBERS, 'Duplicate or excessive OCI archive members')
            names.add(name)
            require(not member.issparse(), 'Sparse OCI archive member')
            if member.isdir():
                require(name in ('blobs', 'blobs/sha256'), 'Unexpected OCI directory')
                continue
            require(member.isfile() and (name in ('index.json', 'oci-layout')
                    or re.fullmatch(r'blobs/sha256/[0-9a-f]{64}', name)), 'Unexpected OCI archive member')
            require(0 < member.size <= MAX_ARCHIVE, 'Invalid OCI member size')
            members[name] = member
        require({'index.json', 'oci-layout'} <= members.keys(), 'Missing OCI layout metadata')
        used = {'index.json', 'oci-layout'}
        verified = set()

        def read_json(name):
            member = members[name]
            require(member.size <= MAX_JSON, 'Oversized OCI JSON')
            with archive.extractfile(member) as stream:
                raw = stream.read(MAX_JSON + 1)
            require(len(raw) == member.size, 'Truncated OCI JSON')
            return json_object(raw)

        def blob(desc, allowed, *, as_json=False):
            require(isinstance(desc, dict) and desc.get('mediaType') in allowed
                    and isinstance(desc.get('digest'), str) and DIGEST.fullmatch(desc['digest'])
                    and type(desc.get('size')) is int and desc['size'] > 0
                    and 'urls' not in desc and ('data' not in desc or
                        (desc['mediaType'] == EMPTY_CONFIG and desc['data'] == 'e30=' and desc['size'] == 2)),
                    'Invalid OCI descriptor')
            name = 'blobs/sha256/' + desc['digest'][7:]
            require(name in members and members[name].size == desc['size'], 'Missing or wrong-sized OCI blob')
            used.add(name)
            if name not in verified:
                with archive.extractfile(members[name]) as stream:
                    require(hashlib.file_digest(stream, 'sha256').hexdigest() == desc['digest'][7:], 'OCI blob digest mismatch')
                verified.add(name)
            return read_json(name) if as_json else None

        require(read_json('oci-layout') == {'imageLayoutVersion': '1.0.0'}, 'Invalid OCI layout version')
        layout = read_json('index.json')
        require(layout.get('schemaVersion') == 2 and layout.get('mediaType') == INDEX
                and isinstance(layout.get('manifests'), list) and len(layout['manifests']) == 1,
                'Ambiguous OCI layout root')
        root = layout['manifests'][0]
        require(isinstance(root, dict) and root.get('digest') == expected, 'OCI layout root digest mismatch')
        index = blob(root, {INDEX}, as_json=True)
        require(index.get('schemaVersion') == 2 and index.get('mediaType') == INDEX
                and isinstance(index.get('manifests'), list) and len(index['manifests']) == 4,
                'Expected two platform and two evidence manifests')
        platforms, attestations = {}, set()
        for desc in index['manifests']:
            manifest = blob(desc, {MANIFEST}, as_json=True)
            require(manifest.get('schemaVersion') == 2 and manifest.get('mediaType') == MANIFEST
                    and isinstance(manifest.get('layers'), list), 'Invalid OCI image manifest')
            platform = desc.get('platform')
            require(isinstance(platform, dict), 'Missing OCI platform')
            arch = platform.get('architecture')
            if platform.get('os') == 'linux' and arch in ('amd64', 'arm64'):
                config = blob(manifest.get('config'), {CONFIG}, as_json=True)
                require(config.get('architecture') == arch and config.get('os') == 'linux'
                        and 'subject' not in manifest and 'artifactType' not in manifest,
                        'OCI platform/config mismatch')
                require(arch not in platforms, 'Duplicate OCI platform')
                labels = config.get('config', {}).get('Labels', {})
                require(labels.get('org.opencontainers.image.revision') == source
                        and labels.get('org.opencontainers.image.version') == tag[1:], 'OCI source/version mismatch')
                platforms[arch] = desc['digest']
                for layer in manifest['layers']:
                    blob(layer, LAYERS)
            else:
                require(platform.get('os') == arch == 'unknown', 'Unexpected OCI platform')
                annotations = desc.get('annotations', {})
                reference = annotations.get('vnd.docker.reference.digest')
                require(annotations.get('vnd.docker.reference.type') == 'attestation-manifest'
                        and isinstance(reference, str) and DIGEST.fullmatch(reference)
                        and reference not in attestations, 'Invalid evidence reference')
                if manifest.get('artifactType') == 'application/vnd.docker.attestation.manifest.v1+json':
                    require(blob(manifest.get('config'), {EMPTY_CONFIG}, as_json=True) == {},
                            'Invalid OCI evidence empty config')
                    subject = manifest.get('subject')
                    require(isinstance(subject, dict) and subject.get('digest') == reference,
                            'OCI evidence subject mismatch')
                    blob(subject, {MANIFEST})
                else:
                    require('artifactType' not in manifest and 'subject' not in manifest,
                            'Invalid legacy evidence manifest')
                    config = blob(manifest.get('config'), {CONFIG}, as_json=True)
                    require(config.get('architecture') == config.get('os') == 'unknown',
                            'Invalid legacy evidence config')
                predicates = []
                for layer in manifest['layers']:
                    statement = blob(layer, {STATEMENT}, as_json=True)
                    predicate = layer.get('annotations', {}).get('in-toto.io/predicate-type')
                    require(isinstance(predicate, str) and predicate == statement.get('predicateType'),
                            'Embedded evidence type mismatch')
                    predicates.append(predicate)
                require(len(predicates) == 2 and SBOM in predicates and bool(PROVENANCE.intersection(predicates)),
                        'Missing or ambiguous embedded provenance/SBOM')
                attestations.add(reference)
        require(set(platforms) == {'amd64', 'arm64'} and attestations == set(platforms.values()),
                'Missing OCI platform or evidence coverage')
        require(set(members) == used, 'Unexpected unreferenced OCI blob')
        if stage is not None:
            require(not stage.exists() and not stage.is_symlink() and stage.parent.is_dir(),
                    'OCI staging destination must be new')
            # Never extract tar metadata. Recreate only the verified regular
            # files, using the fixed layout paths and runner-owned permissions.
            with tempfile.TemporaryDirectory(dir=stage.parent) as temp:
                layout_dir = Path(temp) / 'layout'
                (layout_dir / 'blobs' / 'sha256').mkdir(parents=True)
                for name, member in members.items():
                    with archive.extractfile(member) as stream, (layout_dir / name).open('xb') as out:
                        shutil.copyfileobj(stream, out, 1024 * 1024)
                    require((layout_dir / name).stat().st_size == member.size, 'Truncated staged OCI member')
                layout_dir.rename(stage)
    return platforms


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('index_digest')
    parser.add_argument('source_sha')
    parser.add_argument('release_tag')
    parser.add_argument('--stage', type=Path)
    args = parser.parse_args()
    verify(args.archive, args.index_digest, args.source_sha, args.release_tag, stage=args.stage)
    print('Verified exact OCI archive and platform/evidence graph')


if __name__ == '__main__':
    try:
        main()
    except InvalidOci as exc:
        raise SystemExit('OCI archive refused: ' + str(exc)) from None
    except (ValueError, KeyError, TypeError, AttributeError, OSError, tarfile.TarError) as exc:
        raise SystemExit('OCI archive refused: ' + type(exc).__name__) from None
