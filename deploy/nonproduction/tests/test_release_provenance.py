"""Exercise the actual provenance wrapper with a synthetic verified CLI response."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'verify-release-provenance.sh'
SOURCE = 'a' * 40
OCI = 'oci://ghcr.io/nexxrt/hypercord@sha256:' + 'b' * 64
INVOCATION = 'https://github.com/Forexpuk/hypercord/actions/runs/123/attempts/2'


def verified(uri):
    return {'verificationResult': {'signature': {'certificate': {'runInvocationURI': uri}}}}


class ProvenanceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.subject = self.root / 'release-manifest.json'
        self.subject.write_text('{}\n')
        self.trace = self.root / 'trace.json'
        gh = self.root / 'gh'
        gh.write_text('''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
Path(os.environ['TRACE']).write_text(json.dumps(sys.argv[1:]))
print(os.environ['FIXTURE'])
sys.exit(int(os.environ['FIXTURE_STATUS']))
''')
        gh.chmod(0o700)
        self.env = dict(os.environ, PATH=temp.name + ':' + os.environ['PATH'], TRACE=str(self.trace),
                        GH_TOKEN='synthetic-read-token')

    def check(self, *args, fixture=None, raw=None, status=0, accepted=False, called=True):
        self.trace.unlink(missing_ok=True)
        result = subprocess.run(['bash', str(SCRIPT), *map(str, args)],
                                env=dict(self.env, FIXTURE=raw if raw is not None else json.dumps(fixture),
                                         FIXTURE_STATUS=str(status)), capture_output=True, timeout=5)
        self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
        self.assertEqual(self.trace.exists(), called)
        if called:
            flags = json.loads(self.trace.read_text())
            self.assertEqual(flags[:3], ['attestation', 'verify', str(args[0])])
            for flag, value in (('--repo', 'Forexpuk/hypercord'),
                                ('--signer-workflow', 'Forexpuk/hypercord/.github/workflows/release.yml'),
                                ('--source-ref', 'refs/heads/main'), ('--source-digest', SOURCE),
                                ('--signer-digest', SOURCE), ('--predicate-type', 'https://slsa.dev/provenance/v1')):
                self.assertEqual(flags[flags.index(flag)+1], value)
            self.assertIn('--deny-self-hosted-runners', flags)
            if str(args[0]) == str(self.subject):
                self.assertEqual(flags[flags.index('--format')+1], 'json')
            else:
                self.assertNotIn('--format', flags)

    def test_manifest_requires_exact_certificate_invocation(self):
        for fixture, accepted in (([verified(INVOCATION)], True),
                                  ([verified(INVOCATION.replace('/attempts/2', '/attempts/1'))], False),
                                  ([verified(INVOCATION.replace('/runs/123', '/runs/124'))], False),
                                  ([verified(INVOCATION.replace('Forexpuk', 'Other'))], False),
                                  ([verified(INVOCATION + '/')], False),
                                  ([verified(None)], False), ([], False), ({}, False),
                                  ([{'verificationResult': {'statement': {'predicate': {'runInvocationURI': INVOCATION}}}}], False),
                                  ([verified('different'), verified(INVOCATION)], True)):
            with self.subTest(fixture=fixture):
                self.check(self.subject, SOURCE, '123', '2', fixture=fixture, accepted=accepted)
        for raw in ('not json', json.dumps([verified(INVOCATION)])+'\n[]'):
            self.check(self.subject, SOURCE, '123', '2', raw=raw)
        self.check(self.subject, SOURCE, '123', '2', fixture=[verified(INVOCATION)], status=1)

    def test_manifest_has_no_legacy_or_malformed_id_fallback(self):
        for args in ((self.subject, SOURCE), (self.subject, SOURCE, '123'),
                     (self.subject, SOURCE, '0', '2'), (self.subject, SOURCE, '123', '02'),
                     (self.subject, SOURCE, '123', 'bad'), (self.subject, 'bad', '123', '2')):
            with self.subTest(args=args):
                self.check(*args, fixture=[verified(INVOCATION)], called=False)

    def test_oci_reuse_does_not_require_current_acceptance_run(self):
        self.check(OCI, SOURCE, fixture=None, accepted=True)
        self.check(OCI, SOURCE, fixture=None, status=1)
        self.check(OCI, SOURCE, '123', '2', fixture=None, called=False)
        for subject in ('oci://ghcr.io/nexxrt/hypercord:latest',
                        OCI.replace('nexxrt', 'other'), OCI[:-1]):
            self.check(subject, SOURCE, fixture=None, called=False)

    def test_both_workflow_consumers_use_original_candidate_invocation(self):
        from test_candidate_evidence import candidate
        from test_release_publication import bundle, record_for
        subject = candidate()
        invocation = (f"https://github.com/Forexpuk/hypercord/actions/runs/{subject['run_id']}"
                      f"/attempts/{subject['run_attempt']}")
        wrong = 'https://github.com/Forexpuk/hypercord/actions/runs/999999/attempts/1'
        root = SCRIPT.parents[2]
        runner = self.root / 'runner'
        runner.mkdir()
        (runner / 'candidate.json').write_text(json.dumps(subject))
        output = runner / 'output'
        env = dict(self.env, RUNNER_TEMP=str(runner), GITHUB_OUTPUT=str(output),
                   GITHUB_RUN_ID='999999', GITHUB_RUN_ATTEMPT='1', FIXTURE_STATUS='0')
        for workflow, step, directory in (
            ('production-promotion', 'Verify retained client manifest and provenance', 'retained-bundle'),
            ('release-publication', 'Verify approved manifest and its provenance', 'release-bundle'),
        ):
            (runner / directory).mkdir()
            digest = bundle(runner / directory, subject)
            (runner / 'bundle.json').write_text(json.dumps({'publication': record_for(subject, digest)}))
            body = (root / '.github/workflows' / (workflow + '.yml')).read_text().split('      - name: ' + step + '\n', 1)[1]
            script = textwrap.dedent(body.split('        run: |\n', 1)[1].split('\n\n      - name:', 1)[0])
            for uri, accepted in ((wrong, False), (invocation, True)):
                with self.subTest(workflow=workflow, uri=uri):
                    output.unlink(missing_ok=True)
                    self.trace.unlink(missing_ok=True)
                    result = subprocess.run(['bash', '-c', script], cwd=root,
                        env=dict(env, FIXTURE=json.dumps([verified(uri)])), capture_output=True, timeout=10)
                    self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
                    self.assertTrue(self.trace.exists(), 'Bundle and approval checks must reach provenance verification')
                    if workflow == 'production-promotion':
                        self.assertEqual(output.exists(), accepted)
                        if accepted:
                            self.assertEqual(output.read_text(), 'digest=' + digest + '\n')


if __name__ == '__main__':
    unittest.main()
