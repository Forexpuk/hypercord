"""OCI handoff must retain the exact build index and reject ambiguous archives."""
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from scripts import release_oci_input as oci

SOURCE = 'a' * 40
TAG = 'v1.2.3'
INDEX = 'application/vnd.oci.image.index.v1+json'
MANIFEST = 'application/vnd.oci.image.manifest.v1+json'
CONFIG = 'application/vnd.oci.image.config.v1+json'
LAYER = 'application/vnd.oci.image.layer.v1.tar+gzip'


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def fixture(*, architectures=('amd64', 'arm64'), source=SOURCE, version=TAG[1:], attest=True, modern=False, wrong_subject=False, sbom=True):
    files = {'oci-layout': encoded({'imageLayoutVersion': '1.0.0'})}
    def add(payload, media, **fields):
        digest = hashlib.sha256(payload).hexdigest()
        files['blobs/sha256/' + digest] = payload
        return dict(mediaType=media, digest='sha256:' + digest, size=len(payload), **fields)
    images = []
    for arch in architectures:
        config = add(encoded({'architecture': arch, 'os': 'linux', 'config': {'Labels': {
            'org.opencontainers.image.revision': source, 'org.opencontainers.image.version': version}}}), CONFIG)
        layers = [add(b'compressed fixture layer', LAYER)]
        images.append(add(encoded({'schemaVersion': 2, 'mediaType': MANIFEST, 'config': config, 'layers': layers}),
                          MANIFEST, platform={'os': 'linux', 'architecture': arch}))
    manifests = list(images)
    if attest:
        for image in images:
            config = add(encoded({'architecture': 'unknown', 'os': 'unknown'}), CONFIG)
            layers = [add(encoded({'predicateType': predicate}), 'application/vnd.in-toto+json',
                          annotations={'in-toto.io/predicate-type': predicate}) for predicate in
                      (('https://slsa.dev/provenance/v0.2', 'https://spdx.dev/Document') if sbom else ('https://slsa.dev/provenance/v0.2',))]
            manifest = {'schemaVersion': 2, 'mediaType': MANIFEST, 'config': config, 'layers': layers}
            if modern:
                files.pop('blobs/sha256/'+config['digest'][7:])
                manifest['config'] = add(b'{}', 'application/vnd.oci.empty.v1+json', data='e30=')
                manifest['artifactType'] = 'application/vnd.docker.attestation.manifest.v1+json'
                subject = images[1] if wrong_subject and image == images[0] else image
                manifest['subject'] = {key: subject[key] for key in ('mediaType','digest','size')}
            manifests.append(add(encoded(manifest),
                                 MANIFEST, platform={'os': 'unknown', 'architecture': 'unknown'}, annotations={
                                     'vnd.docker.reference.type': 'attestation-manifest',
                                     'vnd.docker.reference.digest': image['digest']}))
    root = add(encoded({'schemaVersion': 2, 'mediaType': INDEX, 'manifests': manifests}), INDEX)
    files['index.json'] = encoded({'schemaVersion': 2, 'mediaType': INDEX, 'manifests': [root]})
    return files, root['digest']


class ReleaseOciInputTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'image.tar'

    def write(self, files, extra=None):
        with tarfile.open(self.path, 'w') as archive:
            for name, data in files.items():
                item = tarfile.TarInfo(name)
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
            if extra is not None:
                archive.addfile(extra)

    def verify(self, digest):
        return oci.verify(self.path, digest, SOURCE, TAG)

    def test_exact_index_and_complete_descriptor_graph(self):
        files, digest = fixture()
        self.write(files)
        self.verify(digest)
        with self.assertRaises(ValueError):
            self.verify('sha256:' + '0' * 64)
        files, digest = fixture(modern=True)
        self.write(files)
        self.verify(digest)
        files, digest = fixture(modern=True, wrong_subject=True)
        self.write(files)
        with self.assertRaises(ValueError):
            self.verify(digest)

    def test_stage_recreates_only_verified_layout_and_never_overwrites(self):
        files, digest = fixture(modern=True)
        self.write(files)
        target = self.path.parent / 'staged'
        oci.verify(self.path, digest, SOURCE, TAG, stage=target)
        self.assertEqual({str(p.relative_to(target)): p.read_bytes() for p in target.rglob('*') if p.is_file()}, files)
        with self.assertRaises(ValueError):
            oci.verify(self.path, digest, SOURCE, TAG, stage=target)
        corrupt = dict(files, **{'../extra': b'invalid'})
        self.write(corrupt)
        rejected = self.path.parent / 'rejected'
        with self.assertRaises(ValueError):
            oci.verify(self.path, digest, SOURCE, TAG, stage=rejected)
        self.assertFalse(rejected.exists())

    def test_refuses_missing_platform_wrong_source_and_missing_attestations(self):
        for options in ({'architectures': ('amd64',)}, {'architectures': ('amd64', 'amd64', 'arm64')},
                        {'source': 'b'*40}, {'version': '2.0.0'}, {'attest': False}, {'sbom': False}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                files, digest = fixture(**options)
                self.write(files)
                self.verify(digest)

    def test_refuses_changed_missing_extra_and_duplicate_blobs(self):
        files, digest = fixture()
        blob = next(name for name in files if name.startswith('blobs/sha256/') and name != 'blobs/sha256/'+digest[7:])
        for modified in (dict(files, **{blob: files[blob]+b'changed'}),
                         {name: data for name, data in files.items() if name != blob},
                         dict(files, **{'blobs/sha256/'+hashlib.sha256(b'extra').hexdigest(): b'extra'}),
                         dict(files, **{'../unexpected': b'extra'})):
            with self.subTest(count=len(modified)), self.assertRaises(ValueError):
                self.write(modified)
                self.verify(digest)
        duplicate = tarfile.TarInfo('index.json')
        self.write(files, duplicate)
        with self.assertRaises(ValueError):
            self.verify(digest)

    def test_refuses_links_and_ambiguous_root(self):
        files, digest = fixture()
        link = tarfile.TarInfo('blobs/sha256/'+'1'*64)
        link.type = tarfile.SYMTYPE
        link.linkname = 'index.json'
        self.write(files, link)
        with self.assertRaises(ValueError):
            self.verify(digest)
        root = json.loads(files['index.json'])
        root['manifests'] *= 2
        files['index.json'] = encoded(root)
        self.write(files)
        with self.assertRaises(ValueError):
            self.verify(digest)

    def test_refuses_duplicate_json_fields_and_invalid_inputs(self):
        files, digest = fixture()
        files['oci-layout'] = b'{"imageLayoutVersion":"1.0.0","imageLayoutVersion":"1.0.0"}'
        self.write(files)
        with self.assertRaises(ValueError):
            self.verify(digest)
        files, digest = fixture()
        self.write(files)
        for source, tag in ((SOURCE+'\n', TAG), (SOURCE, 'v01.2.3'), (SOURCE, TAG+'\n')):
            with self.subTest(source=source, tag=tag), self.assertRaises(ValueError):
                oci.verify(self.path, digest, source, tag)
