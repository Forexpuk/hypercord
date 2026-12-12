"""Release source SBOM must not be generated in a privileged custody job."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest
import hashlib

ROOT = Path(__file__).resolve().parents[3]


def jobs():
    workflow = (ROOT / '.github/workflows/release.yml').read_text()
    return dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                           workflow.split('jobs:\n', 1)[1], re.M | re.S))


def step(job, name):
    return job.split('      - name: ' + name + '\n', 1)[1].split('\n\n      - name:', 1)[0]


def script(job, name):
    return textwrap.dedent(step(job, name).split('        run: |\n', 1)[1])


class SourceSbomIsolationTests(unittest.TestCase):
    def test_source_scan_separate_from_privileged_custody(self):
        all_jobs = jobs()
        self.assertIn('source-sbom', all_jobs)
        producer, consumer = all_jobs['source-sbom'], all_jobs['prepare-publication']
        self.assertIn('ref: ${{ needs.validate-tag.outputs.release_sha }}', producer)
        self.assertIn('    permissions:\n      contents: read\n', producer)
        for forbidden in ('secrets.', 'environment:', 'id-token:', 'attestations:', 'packages:', 'contents: write'):
            self.assertNotIn(forbidden, producer)
        self.assertIn('dst=/work,readonly', producer)
        self.assertIn('--user "$(id -u):$(id -g)"', producer)
        self.assertIn('--cache-dir /cache/trivy', producer)
        self.assertIn('--output /reports/hypercord-sbom.cdx.json /work', producer)
        self.assertIn('ref: ${{ needs.validate-tag.outputs.workflow_sha }}', consumer)
        self.assertIn('source-sbom]', consumer.split('\n    runs-on:', 1)[0])
        self.assertNotIn('fs --include-dev-deps', consumer)
        self.assertIn('artifact-ids: ${{ needs.source-sbom.outputs.artifact_id }}', consumer)
        self.assertIn('digest-mismatch: error', consumer)
        self.assertLess(consumer.index('Validate source SBOM identity'), consumer.index('Download exact source SBOM'))
        self.assertLess(consumer.index('Verify and retain source SBOM'), consumer.index('Generate artifact checksums'))

    def test_exact_source_attempt_and_downloaded_bytes(self):
        consumer = jobs()['prepare-publication']
        identity = script(consumer, 'Validate source SBOM identity')
        retain = script(consumer, 'Verify and retain source SBOM')
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            incoming = root / 'source-sbom'
            release = root / 'release'
            release.mkdir()
            payload = incoming / 'hypercord-sbom.cdx.json'
            data = b'{"bomFormat":"CycloneDX","specVersion":"1.6","version":1,"components":[]}\n'
            env = dict(os.environ, RUNNER_TEMP=temp, RELEASE_SHA='a'*40, SBOM_SOURCE_SHA='a'*40,
                       SBOM_ATTEMPT='2', GITHUB_RUN_ATTEMPT='2', SBOM_ARTIFACT_ID='123',
                       SBOM_SHA256=hashlib.sha256(data).hexdigest())
            def run(body, accepted=True, **changes):
                result = subprocess.run(['bash','-c',body], cwd=root, env=dict(env, **changes),
                                        capture_output=True, timeout=5)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
            run(identity)
            for field, value in (('SBOM_SOURCE_SHA','b'*40), ('SBOM_ATTEMPT','1'),
                                 ('SBOM_ARTIFACT_ID','1,2'), ('SBOM_ARTIFACT_ID',''),
                                 ('SBOM_SHA256','wrong'), ('SBOM_SHA256','a'*64+'\n')):
                with self.subTest(field=field, value=value):
                    run(identity, False, **{field:value})
            incoming.mkdir()
            payload.write_bytes(data)
            run(identity, False)
            run(retain)
            target = release / payload.name
            self.assertEqual(target.read_bytes(), data)
            run(retain, False)  # never overwrite existing release payload
            target.unlink()
            payload.write_bytes(data+b'changed')
            run(retain, False)
            self.assertFalse(target.exists())
            payload.write_bytes(data)
            extra = incoming / '.extra'
            extra.touch()
            run(retain, False)
            extra.unlink()
            payload.unlink()
            run(retain, False)
            external = root / 'external.json'
            external.write_bytes(data)
            payload.symlink_to(external)
            run(retain, False)
            payload.unlink()
            for invalid in (b'{}', data+data, b'not json'):
                payload.write_bytes(invalid)
                run(retain, False, SBOM_SHA256=hashlib.sha256(invalid).hexdigest())
            self.assertFalse(target.exists())
            payload.write_bytes(data)
            run(retain)
            self.assertEqual(target.read_bytes(), data)
