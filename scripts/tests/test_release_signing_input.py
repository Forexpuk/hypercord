import hashlib
from pathlib import Path
import stat
import tempfile
import unittest
import warnings
import zipfile

from scripts import release_signing_input as signing


class ReleaseSigningInputTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.download = self.root / 'archive'
        self.download.mkdir()
        self.zip = self.download / 'artifact.zip'
        self.output = self.root / 'input'

    def archive(self, files):
        with zipfile.ZipFile(self.zip, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            with warnings.catch_warnings():
                warnings.simplefilter('ignore', UserWarning)
                for name, content in files:
                    archive.writestr(name, content)
        return hashlib.sha256(self.zip.read_bytes()).hexdigest()

    def test_exact_identity(self):
        signing.validate_identity('123', 'a' * 64)
        for artifact, digest in (('', 'a'*64), ('0', 'a'*64), ('01', 'a'*64), ('1,2', 'a'*64),
                                 ('1\n', 'a'*64), ('1', ''), ('1', 'A'*64), ('1', 'a'*64+'\n')):
            with self.subTest(artifact=artifact, digest=digest), self.assertRaises(ValueError):
                signing.validate_identity(artifact, digest)

    def test_exact_expected_payload_for_each_platform(self):
        for platform, names in signing.FILES.items():
            with self.subTest(platform=platform):
                expected = {name: ('fixture ' + name).encode() for name in names}
                digest = self.archive(list(expected.items()))
                target = self.root / platform
                signing.stage(platform, self.download, target, digest)
                self.assertEqual({p.name: p.read_bytes() for p in target.iterdir()}, expected)
                with self.assertRaises(ValueError):
                    signing.stage(platform, self.download, target, digest)

    def test_wrong_digest_or_ambiguous_raw_archive_fails_before_output(self):
        digest = self.archive([('HyperCord-android-unsigned.apk', b'fixture')])
        with self.assertRaises(ValueError):
            signing.stage('android', self.download, self.output, '0'*64)
        extra = self.download / 'other.zip'
        extra.write_bytes(b'other')
        with self.assertRaises(ValueError):
            signing.stage('android', self.download, self.output, digest)
        self.assertFalse(self.output.exists())

    def test_rejects_bad_archive_members_without_partial_output(self):
        name = 'HyperCord-android-unsigned.apk'
        symlink = zipfile.ZipInfo(name)
        symlink.create_system = 3
        symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
        for members in ([], [(name, b'')], [(name, b'x'), (name, b'y')],
                        [(name, b'x'), ('../unexpected', b'y')], [(name, b'x'), ('extra.exe', b'y')],
                        [('/'+name, b'x')], [('dir/'+name, b'x')], [(name.lower(), b'x')],
                        [(name+'/', b'x')], [(symlink, b'target')]):
            with self.subTest(members=members):
                digest = self.archive(members)
                with self.assertRaises(ValueError):
                    signing.stage('android', self.download, self.output, digest)
                self.assertFalse(self.output.exists())
        self.assertFalse((self.root / 'unexpected').exists())

    def test_rejects_non_zip_and_oversize_payload(self):
        from unittest.mock import patch
        self.zip.write_bytes(b'not a zip')
        with self.assertRaises(zipfile.BadZipFile):
            signing.stage('android', self.download, self.output, hashlib.sha256(self.zip.read_bytes()).hexdigest())
        digest = self.archive([('HyperCord-android-unsigned.apk', b'x'*8192)])
        with patch.object(signing, 'MAX_BYTES', 4096), self.assertRaises(ValueError):
            signing.stage('android', self.download, self.output, digest)
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()
