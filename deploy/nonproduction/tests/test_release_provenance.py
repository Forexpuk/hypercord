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
BINDING = 'https://github.com/Forexpuk/hypercord/attestations/release-source/v1'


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
flags = sys.argv[1:]
trace = Path(os.environ['TRACE'])
with trace.open('a') as out:
    out.write(json.dumps(flags) + '\\n')
if flags[0] == 'api':
    responses = json.loads(os.environ.get('API_FIXTURE', '{}'))
    path = flags[-1]
    if path not in responses:
        sys.exit(1)
    print(json.dumps(responses[path]))
    sys.exit(0)
kind = flags[flags.index('--predicate-type') + 1]
if kind == 'https://slsa.dev/provenance/v1':
    print(os.environ.get('DISCOVERY_FIXTURE',os.environ['FIXTURE']) if '--source-digest' not in flags else os.environ['FIXTURE'])
    sys.exit(int(os.environ['FIXTURE_STATUS']))
if kind != 'https://github.com/Forexpuk/hypercord/attestations/release-source/v1':
    sys.exit(99)
if 'BINDING_FIXTURE' in os.environ:
    print(os.environ['BINDING_FIXTURE'])
else:
    source = flags[flags.index('--source-digest') + 1]
    result = json.loads(os.environ['FIXTURE'])
    for item in result:
        v = item['verificationResult']
        uri = v['signature']['certificate']['runInvocationURI']
        v['statement'] = {'predicate': {'schema': 1, 'source_sha': source, 'workflow_sha': source,
                         'run_invocation': uri, 'artifact_kind': 'oci' if flags[2].startswith('oci://') else 'client-manifest'}}
    print(json.dumps(result))
sys.exit(int(os.environ.get('BINDING_STATUS', '0')))
''')
        gh.chmod(0o700)
        self.env = dict(os.environ, PATH=temp.name + ':' + os.environ['PATH'], TRACE=str(self.trace),
                        GH_TOKEN='synthetic-read-token')

    def check(self, *args, fixture=None, raw=None, status=0, accepted=False, called=True):
        self.trace.unlink(missing_ok=True)
        # Current-source tests supply the explicit workflow SHA as well.
        args = (*args[:2], SOURCE, *args[2:])
        result = subprocess.run(['bash', str(SCRIPT), *map(str, args)],
                                env=dict(self.env, FIXTURE=raw if raw is not None else json.dumps(fixture),
                                         FIXTURE_STATUS=str(status)), capture_output=True, timeout=5)
        self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
        self.assertEqual(self.trace.exists(), called)
        if called:
            flags = json.loads(self.trace.read_text().splitlines()[0])
            self.assertEqual(flags[:3], ['attestation', 'verify', str(args[0])])
            for flag, value in (('--repo', 'Forexpuk/hypercord'),
                                ('--signer-workflow', 'Forexpuk/hypercord/.github/workflows/release.yml'),
                                ('--source-ref', 'refs/heads/main'), ('--source-digest', SOURCE),
                                ('--signer-digest', SOURCE), ('--predicate-type', 'https://slsa.dev/provenance/v1')):
                self.assertEqual(flags[flags.index(flag)+1], value)
            self.assertIn('--deny-self-hosted-runners', flags)
            if len(args) >= 3:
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

    def test_both_signed_predicates_must_match_exact_invocation_and_subject_role(self):
        for subject, kind, args in ((OCI, 'oci', ('--invocation', INVOCATION)),
                                    (self.subject, 'client-manifest', ('123', '2')),
                                    (OCI, 'oci', ('--resolve-invocation',))):
            good = {'schema': 1, 'source_sha': SOURCE, 'workflow_sha': SOURCE,
                    'run_invocation': INVOCATION, 'artifact_kind': kind}
            def binding(predicate, uri=INVOCATION):
                item = verified(uri)
                item['verificationResult']['statement'] = {'predicate': predicate}
                return item
            cases = [([binding(good)], 0, True), ([], 0, False),
                     ([verified(INVOCATION)], 0, False), ([binding(good)], 1, False),
                     ([binding(good, INVOCATION.replace('/attempts/2', '/attempts/1'))], 0, False)]
            for field, value in (('source_sha', 'c' * 40), ('workflow_sha', 'c' * 40),
                                 ('run_invocation', INVOCATION + '0'), ('artifact_kind', 'wrong'),
                                 ('schema', 2), ('extra', True)):
                cases.append(([binding(dict(good, **{field: value}))], 0, False))
            cases += [([binding(good), binding(dict(good, artifact_kind='wrong'))], 0, False),
                      ([binding(good), binding(good)], 0, True),
                      ([binding(good), binding(dict(good, artifact_kind='wrong'), INVOCATION+'0')], 0, True)]
            for fixture, status, accepted in cases:
                with self.subTest(subject=subject, args=args, fixture=fixture, status=status):
                    self.trace.unlink(missing_ok=True)
                    result = subprocess.run(['bash', str(SCRIPT), str(subject), SOURCE, SOURCE, *args],
                        env=dict(self.env, FIXTURE=json.dumps([verified(INVOCATION)]), FIXTURE_STATUS='0',
                                 BINDING_FIXTURE=json.dumps(fixture), BINDING_STATUS=str(status)),
                        capture_output=True, timeout=5)
                    self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
                    calls = [json.loads(line) for line in self.trace.read_text().splitlines()]
                    self.assertEqual(len(calls), 2)
                    self.assertEqual(calls[0][:3], calls[1][:3])
                    self.assertEqual(calls[1][calls[1].index('--predicate-type') + 1], BINDING)
                    self.assertEqual(calls[0][:calls[0].index('--predicate-type')], calls[1][:calls[1].index('--predicate-type')])
                    if '--resolve-invocation' in args:
                        self.assertEqual(result.stdout.decode(), INVOCATION + '\n' if accepted else '')

    def test_distinct_workflow_sha_is_pinned_independently_of_signed_source(self):
        workflow = 'c' * 40
        predicate = {'schema': 1, 'source_sha': SOURCE, 'workflow_sha': workflow,
                     'run_invocation': INVOCATION, 'artifact_kind': 'client-manifest'}
        for candidate, accepted in ((predicate, True), (dict(predicate, source_sha=workflow), False),
                                    (dict(predicate, workflow_sha=SOURCE), False)):
            with self.subTest(candidate=candidate):
                self.trace.unlink(missing_ok=True)
                binding = verified(INVOCATION)
                binding['verificationResult']['statement'] = {'predicate': candidate}
                result = subprocess.run(['bash', str(SCRIPT), str(self.subject), SOURCE, workflow, '123', '2'],
                    env=dict(self.env, FIXTURE=json.dumps([verified(INVOCATION)]), FIXTURE_STATUS='0',
                             BINDING_FIXTURE=json.dumps([binding])), capture_output=True, timeout=5)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
                calls = [json.loads(line) for line in self.trace.read_text().splitlines()]
                self.assertEqual(len(calls), 2)
                for flags in calls:
                    self.assertEqual(flags[flags.index('--source-digest')+1], workflow)
                    self.assertEqual(flags[flags.index('--signer-digest')+1], workflow)
        self.trace.unlink(missing_ok=True)
        result = subprocess.run(['bash', str(SCRIPT), str(self.subject), SOURCE, '123', '2'],
            env=dict(self.env, FIXTURE=json.dumps([verified(INVOCATION)]), FIXTURE_STATUS='0'),
            capture_output=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.trace.exists())

    def test_source_binding_record_requires_actual_admitted_checkout(self):
        repo = self.root / 'checkout'
        repo.mkdir()
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=repo, stderr=subprocess.PIPE, text=True).strip()
        git('init', '-q')
        git('config', 'user.name', 'Fixture')
        git('config', 'user.email', 'fixture@example.invalid')
        tracked = repo / 'source.txt'
        tracked.write_text('first\n')
        git('add', '.')
        git('commit', '-qm', 'first')
        first = git('rev-parse', 'HEAD')
        tracked.write_text('second\n')
        git('commit', '-qam', 'second')
        source = git('rev-parse', 'HEAD')
        tree = git('rev-parse', 'HEAD^{tree}')
        env = dict(os.environ, GITHUB_REPOSITORY='Forexpuk/hypercord', GITHUB_EVENT_NAME='workflow_dispatch',
                   GITHUB_REF='refs/heads/main',
                   GITHUB_WORKFLOW_REF='Forexpuk/hypercord/.github/workflows/release.yml@refs/heads/main',
                   GITHUB_SHA=source, GITHUB_WORKFLOW_SHA=source, RELEASE_SHA=source, RELEASE_TREE=tree,
                   GITHUB_RUN_ID='123', GITHUB_RUN_ATTEMPT='2')
        generator = SCRIPT.with_name('record-release-source-binding.sh')
        def check(kind='oci', overrides=None, accepted=False):
            result = subprocess.run(['bash', str(generator), kind], cwd=repo, env=dict(env, **(overrides or {})),
                                    capture_output=True, timeout=5)
            self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
            if accepted:
                self.assertEqual(json.loads(result.stdout), {'schema': 1, 'source_sha': source, 'workflow_sha': source,
                    'run_invocation': INVOCATION, 'artifact_kind': kind})
            else:
                self.assertEqual(result.stdout, b'')
        check(accepted=True)
        (repo / 'output.bin').write_bytes(b'expected untracked output')
        check('client-manifest', accepted=True)
        check('wrong')
        for field, value in (('GITHUB_REPOSITORY','Other/hypercord'), ('GITHUB_EVENT_NAME','push'),
                             ('GITHUB_REF','refs/heads/other'), ('GITHUB_WORKFLOW_REF','other'),
                             ('GITHUB_SHA',first), ('GITHUB_WORKFLOW_SHA',first), ('RELEASE_SHA',first),
                             ('RELEASE_TREE','c'*40), ('GITHUB_RUN_ID','0'), ('GITHUB_RUN_ATTEMPT','02')):
            with self.subTest(field=field):
                check(overrides={field:value})
        tracked.write_text('changed\n')
        check()
        git('add', 'source.txt')
        check()
        tracked.write_text('second\n')
        check()
        git('restore', '--staged', '--worktree', 'source.txt')
        git('checkout', '--detach', first)
        check()
        check(overrides={'RELEASE_SHA':first, 'RELEASE_TREE':git('rev-parse','HEAD^{tree}')})
        git('checkout', '--detach', source)
        check(accepted=True)

    def test_release_source_binding_steps_attest_exact_subjects_before_custody(self):
        root = SCRIPT.parents[2]
        workflow = (root / '.github/workflows/release.yml').read_text()
        def step(name):
            return workflow.split('      - name: ' + name + '\n',1)[1].split('\n\n      - name:',1)[0]
        for kind, record, attest, verify_name, custody in (
                ('oci', 'Record source binding for newly built OCI candidate',
                 'Attest source binding only for newly built immutable OCI candidate',
                 'Verify trusted OCI build provenance including reuse', 'Scan both published image platforms by immutable digest'),
                ('client-manifest', 'Record source binding for client manifest', 'Attest source binding for client manifest',
                 'Verify client manifest provenance and source binding before custody', 'Upload immutable candidate publication bundle')):
            with self.subTest(kind=kind):
                positions = [workflow.index('      - name: ' + name) for name in (record,attest,verify_name,custody)]
                self.assertEqual(positions, sorted(positions))
                self.assertIn('record-release-source-binding.sh ' + kind, step(record))
                self.assertIn('RELEASE_TREE: ${{ needs.validate-tag.outputs.release_tree }}', step(record))
                self.assertIn('actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6', step(attest))
                self.assertIn('predicate-type: ' + BINDING, step(attest))
                self.assertIn('push-to-registry: false', step(attest))
                self.assertIn('create-storage-record: false', step(attest))
                self.assertIn('verify-release-provenance.sh', step(verify_name))
                if kind == 'oci':
                    for part in (step(record),step(attest)):
                        self.assertIn("if: ${{ steps.build.outputs.fresh == 'true' }}", part)
                    self.assertIn('subject-digest: ${{ steps.build.outputs.digest }}', step(attest))
                else:
                    self.assertIn('subject-path: release/release-manifest.json', step(attest))

    def test_manifest_has_no_legacy_or_malformed_id_fallback(self):
        for args in ((self.subject, SOURCE), (self.subject, SOURCE, '123'),
                     (self.subject, SOURCE, '0', '2'), (self.subject, SOURCE, '123', '02'),
                     (self.subject, SOURCE, '123', 'bad'), (self.subject, 'bad', '123', '2')):
            with self.subTest(args=args):
                self.check(*args, fixture=[verified(INVOCATION)], called=False)

    def test_oci_reuse_resolves_one_verified_invocation(self):
        older = INVOCATION.replace('/attempts/2', '/attempts/1')
        for fixture, accepted in (([verified(older)], True), ([verified(older), verified(older)], True),
                                  ([verified(older), verified(INVOCATION)], False),
                                  ([verified(None), verified(older)], False), ([], False),
                                  ([verified(older + '\n')], False),
                                  ([verified(older.replace('Forexpuk', 'Other'))], False)):
            with self.subTest(fixture=fixture):
                self.check(OCI, SOURCE, '--resolve-invocation', fixture=fixture, accepted=accepted)
        self.check(OCI, SOURCE, '--resolve-invocation', fixture=[verified(older)], status=1)
        self.check(OCI, SOURCE, "--invocation", older, fixture=[verified(older)], accepted=True)
        self.check(OCI, SOURCE, "--invocation", older, fixture=[verified(INVOCATION)])
        self.check(OCI, SOURCE, fixture=None, called=False)
        self.check(OCI, SOURCE, older, fixture=[verified(older)], called=False)
        self.check(OCI, SOURCE, '--invocation', '--resolve-invocation', fixture=[verified(older)], called=False)
        for subject in ('oci://ghcr.io/nexxrt/hypercord:latest',
                        OCI.replace('nexxrt', 'other'), OCI[:-1]):
            self.check(subject, SOURCE, '--resolve-invocation', fixture=None, called=False)

    def test_fresh_oci_requires_exact_build_invocation(self):
        for uri, accepted in ((INVOCATION, True), (INVOCATION.replace('/attempts/2', '/attempts/1'), False),
                              (INVOCATION.replace('/runs/123', '/runs/124'), False), (None, False)):
            with self.subTest(uri=uri):
                self.check(OCI, SOURCE, '123', '2', fixture=[verified(uri)], accepted=accepted)
        self.check(OCI, SOURCE, '123', '2', fixture=[verified(INVOCATION)], status=1)
        for args in ((OCI, SOURCE, '123'), (OCI, SOURCE, '123', '0'),
                     (OCI, SOURCE, '', '2'), (OCI.replace('@sha256:', ':sha256-'), SOURCE, '123', '2')):
            with self.subTest(args=args):
                self.check(*args, fixture=[verified(INVOCATION)], called=False)

    def test_release_oci_workflow_preserves_fresh_and_reused_identity_boundary(self):
        root = SCRIPT.parents[2]
        step = (root / '.github/workflows/release.yml').read_text().split(
            '      - name: Verify trusted OCI build provenance including reuse\n', 1)[1].split('\n\n      - name:', 1)[0]
        self.assertIn('FRESH: ${{ steps.build.outputs.fresh }}', step)
        body = step.split('        run: ', 1)[1]
        script = textwrap.dedent(body[2:]) if body.startswith('|\n') else body
        old_uri = INVOCATION.replace('/attempts/2', '/attempts/1')
        from test_original_oci_build import OriginalOCIBuildTests
        custody = OriginalOCIBuildTests()
        custody.setUp()
        custody.run.update(head_sha=SOURCE, run_attempt=1)
        custody.job.update(head_sha=SOURCE, run_attempt=1)
        path = 'repos/Forexpuk/hypercord/actions/runs/123/attempts/1'
        api_fixture = {path: custody.run, path+'/jobs?per_page=100': {'total_count': 1, 'jobs': [custody.job]}}
        for fresh, uri, accepted, called, exact in (
                ('true', INVOCATION, True, True, True),
                ('true', old_uri, False, True, True),
                ('false', old_uri, True, True, True),
                ('', INVOCATION, False, False, False),
                ('TRUE', INVOCATION, False, False, False),
                ('unknown', INVOCATION, False, False, False)):
            with self.subTest(fresh=fresh, uri=uri):
                self.trace.unlink(missing_ok=True)
                output = self.root / 'outputs'
                output.unlink(missing_ok=True)
                result = subprocess.run(['bash', '-c', script], cwd=root,
                    env=dict(self.env, GITHUB_OUTPUT=str(self.root / 'outputs'), IMAGE_DIGEST=OCI.split('@')[1], RELEASE_SHA=SOURCE,
                             FRESH=fresh, GITHUB_SHA=SOURCE, GITHUB_WORKFLOW_SHA=SOURCE, GITHUB_RUN_ID='123', GITHUB_RUN_ATTEMPT='2',
                             FIXTURE=json.dumps([verified(uri)]), FIXTURE_STATUS='0', API_FIXTURE=json.dumps(api_fixture)),
                    capture_output=True, timeout=10)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
                self.assertEqual(self.trace.exists(), called)
                self.assertEqual(output.exists(), accepted)
                if accepted:
                    self.assertEqual(output.read_text(), 'build_invocation=' + uri + '\nbuild_workflow_sha=' + SOURCE + '\n')
                if called:
                    flags = json.loads(self.trace.read_text().splitlines()[0])
                    self.assertEqual(flags[2], OCI)
                    self.assertEqual('--format' in flags, exact)
                    calls = [json.loads(line) for line in self.trace.read_text().splitlines()]
                    self.assertEqual([x[-1] for x in calls if x[0]=='api'], list(api_fixture) if fresh=='false' and accepted else [])
                    if fresh=='false' and accepted:
                        attestation_calls = [x for x in calls if x[0]=='attestation']
                        self.assertEqual(len(attestation_calls),3)
                        self.assertNotIn('--source-digest',attestation_calls[0])
                        self.assertNotIn('--signer-digest',attestation_calls[0])
                        for pinned in attestation_calls[1:]:
                            self.assertEqual(pinned[pinned.index('--source-digest')+1],SOURCE)
                            self.assertEqual(pinned[pinned.index('--signer-digest')+1],SOURCE)
                        self.assertEqual([x[0] for x in calls],['attestation','api','api','attestation','attestation'])
        # Authenticated API custody is independently required even when both
        # cryptographic verifier responses succeed. No release output on error.
        for bad in ({}, {**api_fixture, path: dict(custody.run, head_sha='c'*40)},
                    {**api_fixture, path+'/jobs?per_page=100': {'total_count': 0, 'jobs': []}}):
            with self.subTest(api=bad):
                output.unlink(missing_ok=True)
                result = subprocess.run(['bash','-c',script], cwd=root,
                    env=dict(self.env, GITHUB_OUTPUT=str(output), IMAGE_DIGEST=OCI.split('@')[1], RELEASE_SHA=SOURCE,
                             FRESH='false', GITHUB_SHA=SOURCE, GITHUB_WORKFLOW_SHA=SOURCE, GITHUB_RUN_ID='123', GITHUB_RUN_ATTEMPT='2',
                             FIXTURE=json.dumps([verified(old_uri)]), FIXTURE_STATUS='0', API_FIXTURE=json.dumps(bad)),
                    capture_output=True, timeout=10)
                self.assertNotEqual(result.returncode,0)
                self.assertFalse(output.exists())

    def test_original_discovery_never_exports_unpinned_or_ambiguous_evidence(self):
        from test_original_oci_build import OriginalOCIBuildTests
        custody = OriginalOCIBuildTests(); custody.setUp()
        custody.run.update(head_sha=SOURCE, run_attempt=2)
        custody.job.update(head_sha=SOURCE, run_attempt=2)
        path='repos/Forexpuk/hypercord/actions/runs/123/attempts/2'
        api={path:custody.run,path+'/jobs?per_page=100':{'total_count':1,'jobs':[custody.job]}}
        helper=SCRIPT.with_name('resolve-original-oci-build.sh')
        older=INVOCATION.replace('/attempts/2','/attempts/1')
        for discovered,pinned,accepted in (([verified(INVOCATION)],[verified(INVOCATION)],True),
            ([verified(INVOCATION),verified(INVOCATION)],[verified(INVOCATION)],True),
            ([verified(INVOCATION),verified(older)],[verified(INVOCATION)],False),
            ([verified(None)],[verified(INVOCATION)],False),
            ([verified(INVOCATION)],[verified(older)],False),
            ([verified(INVOCATION)],[],False)):
            with self.subTest(discovered=discovered,pinned=pinned):
                result=subprocess.run(['bash',str(helper),OCI,SOURCE],
                    env=dict(self.env,DISCOVERY_FIXTURE=json.dumps(discovered),FIXTURE=json.dumps(pinned),FIXTURE_STATUS='0',API_FIXTURE=json.dumps(api)),capture_output=True,timeout=10)
                self.assertEqual(result.returncode==0,accepted,result.stderr)
                self.assertEqual(result.stdout.decode(),INVOCATION+' '+SOURCE+'\n' if accepted else '')
        # Distinct SHA is valid metadata but does not authorize a historical build today.
        custody.run['head_sha']=custody.job['head_sha']='c'*40
        result=subprocess.run(['bash',str(helper),OCI,SOURCE],
            env=dict(self.env,FIXTURE=json.dumps([verified(INVOCATION)]),FIXTURE_STATUS='0',API_FIXTURE=json.dumps(api)),capture_output=True,timeout=10)
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(result.stdout,b'')

    def test_deployment_oci_consumer_reverifies_pinned_build_identity(self):
        from test_candidate_evidence import candidate
        record = candidate()
        path = self.root / 'candidate.json'
        docker = self.root / 'docker'
        docker.write_text('#!/bin/sh\ncat >/dev/null\nexit 0\n')
        docker.chmod(0o700)
        correct = record['oci_build_invocation']
        for fields, uri, accepted, called in (
                ({}, correct, True, True),
                ({}, INVOCATION, False, True),
                ({'oci_build_invocation': '--resolve-invocation'}, correct, False, False),
                ({'oci_build_invocation': None}, correct, False, False),
                ({'oci_build_invocation': correct + '\n'}, correct, False, False),
                ({'oci_build_invocation': correct + '\x00'}, correct, False, False),
                ({'schema': 1}, correct, False, False),
                ({'schema': 2}, correct, False, False),
                ({'workflow_sha': SOURCE+'\n'}, correct, False, False),
                ({'oci_build_workflow_sha': SOURCE+'\x00'}, correct, False, False),
                ({'workflow_sha': 'c'*40}, correct, False, False),
                ({'oci_build_workflow_sha': 'c'*40}, correct, False, False)):
            with self.subTest(fields=fields, uri=uri):
                path.write_text(json.dumps(dict(record, **fields)))
                self.trace.unlink(missing_ok=True)
                result = subprocess.run(['bash', str(SCRIPT.with_name('verify-candidate-oci.sh')), str(path)],
                    env=dict(self.env, GITHUB_ACTOR='fixture', FIXTURE=json.dumps([verified(uri)]), FIXTURE_STATUS='0'),
                    capture_output=True, timeout=10)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
                self.assertEqual(self.trace.exists(), called)
                if called:
                    self.assertEqual(json.loads(self.trace.read_text().splitlines()[0])[2], OCI)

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
