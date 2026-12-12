import json
import re
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from scripts.version import read_version

ROOT = Path(__file__).resolve().parents[2]


class ReleaseAutomationConfigTests(unittest.TestCase):
    def setUp(self):
        self.config = json.loads((ROOT / 'release-please-config.json').read_text(encoding='utf-8'))
        self.manifest = json.loads((ROOT / '.release-please-manifest.json').read_text(encoding='utf-8'))

    def test_release_admission_checks_selected_version_metadata_with_trusted_checker(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        step = workflow.split('      - name: Validate canonical version and release tag\n', 1)[1].split('\n\n      - name:', 1)[0]
        for name, output in (('RELEASE_SHA', 'release_sha'), ('RELEASE_TREE', 'release_tree'), ('RELEASE_TAG', 'release_tag')):
            self.assertIn(f'{name}: ${{{{ steps.resolve.outputs.{output} }}}}', step)
        self.assertIn('run: python3 -I scripts/version.py check-commit-tag "$RELEASE_SHA" "$RELEASE_TREE" "$RELEASE_TAG"', step)
        self.assertNotIn('git checkout', step)
        self.assertNotIn('git archive', step)

    def test_release_dispatch_rejects_tag_at_a_different_commit(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        step = workflow.split('      - name: Resolve and validate selected release tag\n', 1)[1]
        body = step.split('        run: |\n', 1)[1].split('\n\n      - name:', 1)[0]
        script = '\n'.join(line[10:] for line in body.splitlines())
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=repo, text=True, stderr=subprocess.DEVNULL).strip()
            git('init', '-q')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'release')
            release_sha = git('rev-parse', 'HEAD')
            git('tag', 'v1.2.3')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'later main')
            later_sha = git('rev-parse', 'HEAD')
            output = repo / 'output'
            env = dict(os.environ, GITHUB_REPOSITORY='Forexpuk/hypercord', GITHUB_EVENT_NAME='workflow_dispatch',
                       GITHUB_REF='refs/heads/main', GITHUB_WORKFLOW_REF='Forexpuk/hypercord/.github/workflows/release.yml@refs/heads/main',
                       GITHUB_WORKFLOW_SHA=release_sha, REQUESTED_TAG='v1.2.3', GITHUB_OUTPUT=str(output))
            mismatch = subprocess.run(['bash', '-c', script], cwd=repo,
                env=dict(env, GITHUB_SHA=release_sha), capture_output=True, text=True)
            self.assertNotEqual(mismatch.returncode, 0, 'Checkout does not match the trusted dispatch SHA')
            self.assertFalse(output.exists())
            git('checkout', '--detach', release_sha)
            good = subprocess.run(['bash', '-c', script], cwd=repo, env=dict(env, GITHUB_SHA=release_sha), capture_output=True, text=True)
            self.assertEqual(good.returncode, 0, good.stderr + good.stdout)
            self.assertIn(f'release_sha={release_sha}', output.read_text())
            self.assertIn(f'release_tree={git("rev-parse", "HEAD^{tree}")}', output.read_text())
            self.assertIn(f'workflow_sha={release_sha}', output.read_text())
            self.assertIn(f'workflow_tree={git("rev-parse", "HEAD^{tree}")}', output.read_text())
            output.unlink()
            unexpected = repo / 'unexpected-source.txt'
            unexpected.write_text('unexpected source input\n')
            dirty = subprocess.run(['bash', '-c', script], cwd=repo,
                env=dict(env, GITHUB_SHA=release_sha), capture_output=True, text=True)
            self.assertNotEqual(dirty.returncode, 0, dirty.stdout)
            self.assertFalse(output.exists(), 'A dirty admission checkout must not authorize source outputs')
            unexpected.unlink()
            git('checkout', '--detach', later_sha)
            bad = subprocess.run(['bash', '-c', script], cwd=repo,
                                 env=dict(env, GITHUB_SHA=later_sha, GITHUB_WORKFLOW_SHA=later_sha),
                                 capture_output=True, text=True)
            self.assertNotEqual(bad.returncode, 0, bad.stdout)
            self.assertFalse(output.exists(), 'A mismatched tag must not produce authorized release outputs')
            self.assertIn('Historical release source is not yet admitted', bad.stdout + bad.stderr)
            git('checkout', '--detach', release_sha)
            for field, value in (('GITHUB_WORKFLOW_SHA', later_sha), ('GITHUB_WORKFLOW_REF', 'other'),
                                 ('GITHUB_REPOSITORY', 'Other/hypercord'), ('GITHUB_EVENT_NAME', 'push')):
                with self.subTest(field=field):
                    refused = subprocess.run(['bash', '-c', script], cwd=repo,
                        env=dict(env, **{'GITHUB_SHA': release_sha, field:value}), capture_output=True, text=True)
                    self.assertNotEqual(refused.returncode, 0)
                    self.assertFalse(output.exists())
            for expected in (later_sha, 'invalid'):
                refused = subprocess.run(['bash', '-c', script], cwd=repo,
                    env=dict(env, GITHUB_SHA=release_sha, EXPECTED_SOURCE_SHA=expected), capture_output=True, text=True)
                self.assertNotEqual(refused.returncode, 0)
                self.assertFalse(output.exists())
            exact = subprocess.run(['bash', '-c', script], cwd=repo,
                env=dict(env, GITHUB_SHA=release_sha, EXPECTED_SOURCE_SHA=release_sha), capture_output=True, text=True)
            self.assertEqual(exact.returncode, 0, exact.stderr + exact.stdout)
            output.unlink()
            for expected, source in ((later_sha, release_sha), ('invalid', release_sha), (release_sha, '')):
                with self.subTest(expected_workflow=expected, expected_source=source):
                    refused = subprocess.run(['bash', '-c', script], cwd=repo,
                        env=dict(env, GITHUB_SHA=release_sha, EXPECTED_SOURCE_SHA=source, EXPECTED_WORKFLOW_SHA=expected),
                        capture_output=True, text=True)
                    self.assertNotEqual(refused.returncode, 0, refused.stdout + refused.stderr)
                    self.assertFalse(output.exists())
            bound = subprocess.run(['bash', '-c', script], cwd=repo,
                env=dict(env, GITHUB_SHA=release_sha, EXPECTED_SOURCE_SHA=release_sha, EXPECTED_WORKFLOW_SHA=release_sha),
                capture_output=True, text=True)
            self.assertEqual(bound.returncode, 0, bound.stdout + bound.stderr)
            output.unlink()
            git('tag', 'v01.2.3', release_sha)
            noncanonical = subprocess.run(['bash', '-c', script], cwd=repo,
                env=dict(env, GITHUB_SHA=release_sha, REQUESTED_TAG='v01.2.3'), capture_output=True, text=True)
            self.assertNotEqual(noncanonical.returncode, 0)
            self.assertFalse(output.exists())

    def test_ci_oci_builds_use_the_selected_checkout_revision(self):
        workflow = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        job = workflow.split('  container:\n', 1)[1]
        steps = ('Build multi-platform OCI archive (amd64 + arm64) and populate local build cache',
                 'Load amd64 image from local build cache for smoke test and Trivy scan')
        for name in steps:
            step = job.split('      - name: '+name+'\n', 1)[1].split('\n\n      - name:',1)[0]
            self.assertIn('SOURCE_SHA: ${{ inputs.release_sha || github.sha }}',step)
            self.assertIn('--build-arg HYPERCORD_REVISION="$SOURCE_SHA"',step)
            self.assertIn('"$(git rev-parse --verify HEAD)" == "$SOURCE_SHA"',step)
            self.assertNotIn('HYPERCORD_REVISION="$GITHUB_SHA"',step)
        self.assertIn('--revision "$SOURCE_SHA"',job)
        self.assertIn('org.opencontainers.image.revision',job)

    def test_release_jobs_verify_exact_source_tree_before_build(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        expected_jobs = {'android-build', 'android-release', 'windows-build', 'windows-release', 'linux-release', 'mcp-cli-release',
                         'prepare-publication', 'container-resolve', 'container-build', 'container-publish', 'candidate-runtime', 'source-sbom'}
        jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                               workflow.split('jobs:\n', 1)[1], re.M | re.S))
        selected = {name for name, body in jobs.items()
                    if 'ref: ${{ needs.validate-tag.outputs.release_sha }}' in body}
        policy_jobs = {'candidate-runtime', 'android-release', 'windows-release', 'prepare-publication', 'container-resolve', 'container-publish'}
        self.assertEqual(selected, expected_jobs - policy_jobs)
        policy = {name for name, body in jobs.items()
                  if 'ref: ${{ needs.validate-tag.outputs.workflow_sha }}' in body}
        self.assertEqual(policy, policy_jobs)
        self.assertIn('release_tree: ${{ steps.resolve.outputs.release_tree }}', jobs['validate-tag'])
        scripts = set()
        for name in sorted(expected_jobs):
            with self.subTest(job=name):
                steps = re.split(r'^      - name: ', jobs[name], flags=re.M)[1:]
                field = 'workflow_sha' if name in policy_jobs else 'release_sha'
                role = 'workflow' if name in policy_jobs else 'source'
                checkout = next(i for i, step in enumerate(steps)
                                if f'ref: ${{{{ needs.validate-tag.outputs.{field} }}}}' in step)
                guard = steps[checkout + 1]
                self.assertIn(f'CHECKOUT_ROLE: {role}', guard)
                self.assertIn('WORKFLOW_SHA: ${{ needs.validate-tag.outputs.workflow_sha }}', guard)
                self.assertIn('WORKFLOW_TREE: ${{ needs.validate-tag.outputs.workflow_tree }}', guard)
                self.assertTrue(guard.startswith('Verify exact release checkout\n'), guard)
                self.assertIn('RELEASE_SHA: ${{ needs.validate-tag.outputs.release_sha }}', guard)
                self.assertIn('RELEASE_TREE: ${{ needs.validate-tag.outputs.release_tree }}', guard)
                self.assertIn('shell: bash', guard)
                body = guard.split('        run: |\n', 1)[1]
                scripts.add('\n'.join(line[10:] for line in body.splitlines() if line.strip()))
        self.assertEqual(len(scripts), 1)
        script = scripts.pop()
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=repo, text=True,
                                               stderr=subprocess.DEVNULL).strip()
            git('init', '-q')
            source = repo / 'source.txt'
            source.write_text('original\n')
            git('add', 'source.txt')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'release')
            sha, tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')
            source.write_text('later\n')
            git('add', 'source.txt')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'later')
            later, later_tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')
            base = dict(os.environ, GITHUB_REPOSITORY='Forexpuk/hypercord', GITHUB_EVENT_NAME='workflow_dispatch',
                        GITHUB_REF='refs/heads/main', GITHUB_WORKFLOW_REF='Forexpuk/hypercord/.github/workflows/release.yml@refs/heads/main',
                        GITHUB_SHA=sha, GITHUB_WORKFLOW_SHA=sha, WORKFLOW_SHA=sha, WORKFLOW_TREE=tree, CHECKOUT_ROLE='source')
            def check(expected_sha=sha, expected_tree=tree, *, accepted=False, **changes):
                result = subprocess.run(['bash', '-c', script], cwd=repo,
                                        env=dict(base, RELEASE_SHA=expected_sha, RELEASE_TREE=expected_tree, **changes),
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
            check()
            git('checkout', '--detach', sha)
            check(accepted=True)
            check(accepted=True, CHECKOUT_ROLE='workflow')
            check(CHECKOUT_ROLE='wrong')
            check(later, tree)
            check(sha, later_tree)
            check('', tree)
            check(sha, 'not-a-tree')
            for changes in ({'WORKFLOW_SHA':later}, {'WORKFLOW_TREE':later_tree},
                            {'GITHUB_WORKFLOW_SHA':later}, {'GITHUB_REPOSITORY':'Other/hypercord'},
                            {'GITHUB_EVENT_NAME':'push'}, {'GITHUB_WORKFLOW_REF':'other'}):
                check(**changes)
            source.write_text('modified\n')
            check()
            git('add', 'source.txt')
            check()
            git('restore', '--staged', '--worktree', 'source.txt')
            extra = repo / 'unexpected.txt'
            extra.write_text('unexpected\n')
            check()
            extra.unlink()
            check(accepted=True)

    def test_reusable_release_checks_bind_all_source_jobs(self):
        release = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        workflows = {'ci': {'version', 'server', 'web', 'server-e2e', 'android', 'windows', 'linux', 'container'},
                     'security': {'workflow-audit', 'secrets', 'source-policy', 'dependencies', 'licenses', 'yara',
                                  'codeql', 'codeql-windows', 'codeql-gate'}}
        scripts = set()
        for name, expected_jobs in workflows.items():
            with self.subTest(workflow=name):
                caller = release.split(f'    uses: ./.github/workflows/{name}.yml\n', 1)[1].split('\n\n', 1)[0]
                self.assertIn('    with:\n      release_sha: ${{ needs.validate-tag.outputs.release_sha }}\n'
                              '      release_tree: ${{ needs.validate-tag.outputs.release_tree }}', caller)
                workflow = (ROOT / f'.github/workflows/{name}.yml').read_text(encoding='utf-8')
                self.assertIn('  workflow_call:\n    inputs:\n      release_sha:\n        required: true\n'
                              '        type: string\n      release_tree:\n        required: true\n'
                              '        type: string', workflow)
                jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                                       workflow.split('jobs:\n', 1)[1], re.M | re.S))
                checkout_jobs = {job for job, body in jobs.items() if 'uses: actions/checkout@' in body}
                self.assertEqual(checkout_jobs - {'pull-request-title'}, expected_jobs)
                self.assertEqual(workflow.count('      - name: Verify admitted release source\n'), len(expected_jobs))
                for job in sorted(expected_jobs):
                    body = jobs[job]
                    self.assertRegex(body, r'uses: actions/checkout@[^\n]+\n        with:\n'
                                     r'(?:          [^\n]+\n)+\n      - name: Verify admitted release source\n')
                    guard = body.split('      - name: Verify admitted release source\n', 1)[1].split('\n\n', 1)[0]
                    self.assertIn("if: ${{ inputs.release_sha != '' || inputs.release_tree != '' || inputs.workflow_sha != '' || inputs.workflow_tree != '' || startsWith(github.workflow_ref, format('{0}/.github/workflows/release.yml@', github.repository)) }}", guard)
                    self.assertIn('RELEASE_SHA: ${{ inputs.release_sha }}', guard)
                    self.assertIn('RELEASE_TREE: ${{ inputs.release_tree }}', guard)
                    self.assertIn('shell: bash', guard)
                    script = guard.split('        run: |\n', 1)[1]
                    scripts.add('\n'.join(line[10:] for line in script.splitlines() if line.strip()))
                if 'pull-request-title' in jobs:
                    self.assertNotIn('Verify admitted release source', jobs['pull-request-title'])
                    self.assertIn("if: ${{ github.event_name == 'pull_request' }}", jobs['pull-request-title'])
        self.assertEqual(len(scripts), 1)
        script = scripts.pop()
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=repo, text=True,
                                               stderr=subprocess.DEVNULL).strip()
            git('init', '-q')
            source = repo / 'source.txt'
            source.write_text('original\n')
            git('add', 'source.txt')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'release')
            sha, tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')
            env = dict(os.environ, GITHUB_REPOSITORY='Forexpuk/hypercord', GITHUB_REF='refs/heads/main',
                       GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_SHA=sha, GITHUB_WORKFLOW_SHA=sha,
                       RELEASE_SHA=sha, RELEASE_TREE=tree, WORKFLOW_SHA=sha, WORKFLOW_TREE=tree, CHECKOUT_ROLE='source',
                       GITHUB_WORKFLOW_REF='Forexpuk/hypercord/.github/workflows/release.yml@refs/heads/main')
            def check(accepted=False, **changes):
                result = subprocess.run(['bash', '-c', script], cwd=repo, env=dict(env, **changes),
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
            check(accepted=True)
            check(accepted=True, CHECKOUT_ROLE='workflow')
            for changes in ({'CHECKOUT_ROLE':'wrong'}, {'WORKFLOW_SHA':''}, {'WORKFLOW_TREE':''},
                            {'WORKFLOW_SHA':'a'*40}, {'WORKFLOW_TREE':'a'*40}, {'GITHUB_WORKFLOW_SHA':'a'*40},
                            {'GITHUB_REPOSITORY':'Other/hypercord'}, {'RELEASE_SHA': ''}, {'RELEASE_TREE': ''}, {'RELEASE_SHA': 'a' * 40},
                            {'RELEASE_TREE': 'a' * 40}, {'GITHUB_SHA': 'a' * 40},
                            {'GITHUB_REF': 'refs/heads/feature'}, {'GITHUB_EVENT_NAME': 'push'},
                            {'GITHUB_WORKFLOW_REF': 'Forexpuk/hypercord/.github/workflows/ci.yml@refs/heads/main'}):
                with self.subTest(changes=changes):
                    check(**changes)
            source.write_text('modified\n')
            check()
            git('restore', '--worktree', 'source.txt')
            (repo / 'unexpected.txt').write_text('unexpected\n')
            check()
            (repo / 'unexpected.txt').unlink()
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'later')
            later = git('rev-parse', 'HEAD')
            check()
            for role in ('source', 'workflow'):
                # Even an otherwise valid workflow context cannot currently admit historical source.
                check(CHECKOUT_ROLE=role, WORKFLOW_SHA=later, GITHUB_SHA=later, GITHUB_WORKFLOW_SHA=later)
            git('checkout', '--detach', sha)
            check(accepted=True)

    def test_clean_trivy_gate_is_independent_of_dependency_execution(self):
        workflow = (ROOT / '.github/workflows/security.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                               workflow.split('jobs:\n',1)[1], re.M | re.S))
        clean = jobs['source-policy']
        self.assertIn('ref: ${{ inputs.release_sha || \'\' }}', clean)
        self.assertIn('Verify admitted release source', clean)
        self.assertIn('permissions:\n      contents: read', clean)
        self.assertNotIn('npm ci', clean)
        self.assertNotIn('gradlew', clean)
        self.assertNotIn('go mod download', clean)
        self.assertIn('fs --config "" --ignorefile ""', clean)
        self.assertIn('dst=/work,readonly', clean)
        self.assertIn('--scanners vuln,misconfig', clean)
        self.assertIn('--severity CRITICAL,HIGH', clean)
        self.assertIn('--ignore-unfixed --exit-code 1 /work', clean)
        self.assertIn('source-policy', jobs['security-gate'].split('    runs-on:',1)[0])
        self.assertIn('SOURCE_POLICY_RESULT: ${{ needs.source-policy.result }}', jobs['security-gate'])
        self.assertIn('"$SOURCE_POLICY_RESULT"', jobs['security-gate'])
        for name in ('dependencies','licenses'):
            with self.subTest(job=name):
                body = jobs[name]
                self.assertIn('fs --config "" --ignorefile ""', body)
                self.assertIn('dst=/work,readonly', body)
                self.assertIn('dst=/reports', body)
                self.assertNotIn('--output /work/', body)
        release = (ROOT / '.github/workflows/release.yml').read_text()
        sbom = release.split('  source-sbom:\n',1)[1].split('  prepare-publication:',1)[0]
        self.assertIn('fs --config "" --ignorefile ""', sbom)

    def test_security_dependency_resolution_does_not_run_npm_lifecycle_scripts(self):
        import textwrap
        workflow = (ROOT / '.github/workflows/security.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                               workflow.split('jobs:\n',1)[1], re.M | re.S))
        for name in ('dependencies', 'licenses'):
            body=jobs[name]
            self.assertIn('run: npm ci --ignore-scripts --include=dev',body)
            self.assertIn('SOURCE_SHA: ${{ inputs.release_sha || github.sha }}',body)
            self.assertIn('git diff --quiet HEAD --',body)
            self.assertIn('"$(git rev-parse --verify HEAD)" == "$SOURCE_SHA"',body)
            self.assertLess(body.index('Install locked Web dependencies'),body.index('Verify resolved dependency source integrity'))
            scan='Scan all source and development dependencies with Trivy' if name=='dependencies' else 'Scan Go, npm, Gradle, NuGet and OS package licences with Trivy'
            self.assertLess(body.index('Verify resolved dependency source integrity'),body.index(scan))
        ci=(ROOT/'.github/workflows/ci.yml').read_text()
        self.assertIn('run: npm ci\n',ci)
        guards=[]
        for name in ('dependencies','licenses'):
            step=jobs[name].split('      - name: Verify resolved dependency source integrity\n',1)[1].split('\n\n      - name:',1)[0]
            guards.append(textwrap.dedent(step.split('        run: |\n',1)[1]))
        self.assertEqual(guards[0],guards[1])
        with tempfile.TemporaryDirectory() as temp:
            repo=Path(temp)
            def git(*args):
                return subprocess.check_output(['git',*args],cwd=repo,text=True,stderr=subprocess.DEVNULL).strip()
            git('init','-q'); (repo/'source').write_text('fixture'); git('add','source')
            git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','source')
            sha=git('rev-parse','HEAD')
            def check(accepted, expected=sha):
                result=subprocess.run(['bash','-c',guards[0]],cwd=repo,env=dict(os.environ,SOURCE_SHA=expected),capture_output=True,timeout=5)
                self.assertEqual(result.returncode==0,accepted,result.stderr)
            check(True)
            check(False,'a'*40)
            (repo/'source').write_text('modified'); check(False); git('restore','source')
            git('rm','source'); check(False); git('restore','--staged','--worktree','source')
            check(True)

    def test_security_gate_requires_clean_source_scan_success(self):
        workflow = (ROOT / '.github/workflows/security.yml').read_text()
        gate = workflow.split('  security-gate:\n',1)[1]
        shell = '\n'.join(line[10:] for line in gate.split('        run: |\n',1)[1].splitlines())
        fields = re.findall(r'^          ([A-Z_]+_RESULT):', gate, re.M)
        self.assertIn('SOURCE_POLICY_RESULT', fields)
        env = dict(os.environ, **dict.fromkeys(fields, 'success'))
        def check(values, accepted):
            result = subprocess.run(['bash','-c',shell], env=values, capture_output=True, timeout=5)
            self.assertEqual(result.returncode == 0, accepted, result.stdout+result.stderr)
        check(env, True)
        for field in fields:
            for outcome in ('failure','cancelled','skipped',''):
                with self.subTest(field=field, outcome=outcome):
                    check(dict(env, **{field:outcome}), False)
        missing = dict(env)
        missing.pop('SOURCE_POLICY_RESULT')
        check(missing, False)

    def test_release_secret_and_yara_scans_use_separate_trusted_policy(self):
        workflow = (ROOT / '.github/workflows/security.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                               workflow.split('jobs:\n',1)[1], re.M | re.S))
        for name in ('secrets', 'yara'):
            with self.subTest(job=name):
                body = jobs[name]
                self.assertIn("ref: ${{ inputs.workflow_sha || '' }}", body)
                self.assertIn('CHECKOUT_ROLE: workflow', body)
                self.assertIn('ref: ${{ inputs.release_sha }}', body)
                self.assertIn('path: _release_scan_source', body)
                self.assertIn('Verify separate selected scan source', body)
                self.assertIn('CHECKOUT_ROLE: source', body)
                self.assertLess(body.index('Verify admitted release source'), body.index('Checkout separate selected scan source'))
                self.assertLess(body.index('Checkout separate selected scan source'), body.index('Verify separate selected scan source'))
        self.assertIn('bash "$POLICY_ROOT/scripts/scan-yara.sh" . "$POLICY_ROOT/security/yara"', jobs['yara'])
        self.assertIn('--config "$POLICY_ROOT/.gitleaks.toml"', jobs['secrets'])
        self.assertIn('--baseline-path "$POLICY_ROOT/.gitleaks-baseline.json"', jobs['secrets'])
        self.assertIn('Refuse source-controlled Gitleaks ignore file', jobs['secrets'])

    def test_release_explicitly_selects_workflow_policy_and_source_checkouts(self):
        release = (ROOT / '.github/workflows/release.yml').read_text()
        for field in ('workflow_sha', 'workflow_tree'):
            self.assertIn(f'{field}: ${{{{ steps.resolve.outputs.{field} }}}}', release)
        for name in ('ci', 'security'):
            caller = release.split(f'    uses: ./.github/workflows/{name}.yml\n', 1)[1].split('\n\n', 1)[0]
            for field in ('workflow_sha', 'workflow_tree'):
                self.assertIn(f'{field}: ${{{{ needs.validate-tag.outputs.{field} }}}}', caller)
            workflow = (ROOT / f'.github/workflows/{name}.yml').read_text()
            jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                                   workflow.split('jobs:\n', 1)[1], re.M | re.S))
            for job, body in jobs.items():
                if 'Verify admitted release source' not in body:
                    continue
                with self.subTest(workflow=name, job=job):
                    policy = job in ('workflow-audit', 'codeql-gate', 'secrets', 'yara')
                    role = 'workflow' if policy else 'source'
                    field = 'workflow_sha' if policy else 'release_sha'
                    self.assertIn(f"ref: ${{{{ inputs.{field} || '' }}}}", body)
                    self.assertIn(f'CHECKOUT_ROLE: {role}', body)
                    self.assertIn('WORKFLOW_SHA: ${{ inputs.workflow_sha }}', body)
                    self.assertIn('WORKFLOW_TREE: ${{ inputs.workflow_tree }}', body)
        # Release-only inputs must not alter ordinary PR-title checkout.
        ci = (ROOT / '.github/workflows/ci.yml').read_text()
        title = ci.split('  pull-request-title:\n', 1)[1].split('  server:\n', 1)[0]
        self.assertNotIn('ref: ${{ inputs.', title)

    def test_manager_tracks_only_returned_dispatch_run(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        step = workflow.split('      - name: Dispatch and verify the candidate build pipeline\n', 1)[1]
        body = step.split('        run: |\n', 1)[1].split('\n\n      - name:', 1)[0]
        script = '\n'.join(line[10:] for line in body.splitlines())
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            fake = root / 'gh'
            fake.write_text("""#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
with Path(os.environ['TRACE']).open('a') as out:
    out.write(json.dumps(args) + '\\n')
sha = 'a' * 40
if 'git/ref/tags/v1.2.3' in ' '.join(args):
    print(json.dumps({'object': {'type': 'commit', 'sha': sha}}))
elif any(arg.endswith('/git/ref/heads/main') for arg in args):
    print(os.environ['MAIN_REPLY'])
elif any(arg.endswith('/dispatches') for arg in args):
    assert '-H' in args and 'X-GitHub-Api-Version: 2026-03-10' in args
    body = json.load(sys.stdin)
    assert body == {'ref': 'main', 'inputs': {'release_tag': 'v1.2.3', 'expected_source_sha': sha, 'expected_workflow_sha': sha}}
    print(os.environ['DISPATCH_REPLY'])
elif any(arg.endswith('/actions/runs/42') for arg in args):
    calls = [json.loads(line) for line in Path(os.environ['TRACE']).read_text().splitlines()]
    watched = any(c[:3] == ['run', 'watch', '42'] for c in calls)
    print(os.environ['FINAL_REPLY'] if watched else os.environ['RUN_REPLY'])
elif args[:3] == ['run', 'watch', '42']:
    sys.exit(0)
else:
    sys.exit(1)
""")
            # Keep polling deterministic and avoid delays in negative fixtures.
            (root / 'sleep').write_text('#!/bin/sh\nexit 0\n')
            fake.chmod(0o700)
            (root / 'sleep').chmod(0o700)
            trace = root / 'trace'
            sha = 'a' * 40
            run = {'id': 42, 'head_sha': sha, 'head_branch': 'main', 'event': 'workflow_dispatch',
                   'path': '.github/workflows/release.yml', 'repository': {'full_name': 'Forexpuk/hypercord'},
                   'head_repository': {'full_name': 'Forexpuk/hypercord'}, 'run_attempt': 1, 'status': 'completed', 'conclusion': 'success'}
            dispatch = {'workflow_run_id': 42}
            env = dict(os.environ, PATH=temp + ':' + os.environ['PATH'], TRACE=str(trace),
                       GITHUB_REPOSITORY='Forexpuk/hypercord', GITHUB_SHA='b'*40,
                       RELEASE_TAG='v1.2.3', DISPATCH_REPLY=json.dumps(dispatch), RUN_REPLY=json.dumps(run), FINAL_REPLY=json.dumps(run), MAIN_REPLY=json.dumps({'ref': 'refs/heads/main', 'object': {'type': 'commit', 'sha': sha}}))
            for reply, metadata, accepted in ((dispatch, run, True), ({}, run, False),
                    ({'workflow_run_id': '42'}, run, False), (dispatch, dict(run, head_sha='b'*40), False),
                    (dispatch, dict(run, id=43), False), (dispatch, dict(run, path='.github/workflows/ci.yml'), False),
                    (dispatch, dict(run, head_branch='other'), False), (dispatch, dict(run, run_attempt=2), False)):
                with self.subTest(reply=reply, metadata=metadata):
                    trace.write_text('')
                    result = subprocess.run(['bash', '-c', script], cwd=root,
                        env=dict(env, DISPATCH_REPLY=json.dumps(reply), RUN_REPLY=json.dumps(metadata)),
                        capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode == 0, accepted, result.stdout + result.stderr)
                    calls = [json.loads(line) for line in trace.read_text().splitlines()]
                    self.assertEqual(any(c[:3] == ['run', 'watch', '42'] for c in calls), accepted)
                    self.assertFalse(any(c[:2] == ['run', 'list'] for c in calls))
            for main in ({'ref': 'refs/heads/main', 'object': {'type': 'commit', 'sha': 'b'*40}},
                         {'ref': 'refs/heads/other', 'object': {'type': 'commit', 'sha': sha}},
                         {'ref': 'refs/heads/main', 'object': {'type': 'tag', 'sha': sha}}, {}):
                with self.subTest(main=main):
                    trace.write_text('')
                    result = subprocess.run(['bash', '-c', script], cwd=root,
                        env=dict(env, MAIN_REPLY=json.dumps(main)), capture_output=True, text=True, timeout=10)
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    calls = [json.loads(line) for line in trace.read_text().splitlines()]
                    self.assertFalse(any(arg.endswith('/dispatches') for c in calls for arg in c))
                    self.assertFalse(any(c[:2] == ['run', 'watch'] for c in calls))
            for final in (dict(run, run_attempt=2), dict(run, conclusion='failure'), dict(run, status='in_progress')):
                with self.subTest(final=final):
                    trace.write_text('')
                    result = subprocess.run(['bash', '-c', script], cwd=root,
                        env=dict(env, FINAL_REPLY=json.dumps(final)), capture_output=True, text=True, timeout=10)
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    calls = [json.loads(line) for line in trace.read_text().splitlines()]
                    self.assertTrue(any(c[:3] == ['run', 'watch', '42'] for c in calls))

    def test_release_manager_pins_its_own_policy_checkout(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        checkout = workflow.split('      - name: Checkout trusted release management policy\n', 1)[1].split('\n\n',1)[0]
        self.assertIn('ref: ${{ github.workflow_sha }}', checkout)
        self.assertIn('persist-credentials: false', checkout)
        step = workflow.split('      - name: Require the canonical main branch\n',1)[1].split('\n\n      - name:',1)[0]
        self.assertLess(workflow.index('      - name: Require the canonical main branch'), workflow.index('      - name: Require the Release Please credential'))
        script = '\n'.join(line[10:] for line in step.split('        run: |\n',1)[1].splitlines())
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=repo, text=True, stderr=subprocess.DEVNULL).strip()
            git('init','-q')
            git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','policy')
            sha=git('rev-parse','HEAD')
            base=dict(os.environ,GITHUB_REPOSITORY='Forexpuk/hypercord',GITHUB_REF='refs/heads/main',
                      GITHUB_WORKFLOW_REF='Forexpuk/hypercord/.github/workflows/release-management.yml@refs/heads/main',
                      GITHUB_EVENT_NAME='push',GITHUB_SHA=sha,GITHUB_WORKFLOW_SHA=sha)
            def check(accepted=False, **changes):
                result=subprocess.run(['bash','-c',script],cwd=repo,env=dict(base,**changes),capture_output=True,text=True)
                self.assertEqual(result.returncode==0,accepted,result.stdout+result.stderr)
            check(accepted=True)
            check(accepted=True,GITHUB_EVENT_NAME='workflow_dispatch')
            for field,value in (('GITHUB_SHA','a'*40),('GITHUB_WORKFLOW_SHA','a'*40),('GITHUB_REPOSITORY','Other/hypercord'),
                                ('GITHUB_REF','refs/heads/feature'),('GITHUB_EVENT_NAME','pull_request'),('GITHUB_WORKFLOW_REF','other')):
                with self.subTest(field=field): check(**{field:value})
            (repo/'unexpected').write_text('untracked input')
            check()
            (repo/'unexpected').unlink()
            git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','new main')
            check()
            git('checkout','--detach',sha)
            check(accepted=True)

    def test_release_manager_opt_in_requires_exact_lowercase_true(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        step = workflow.split('      - name: Require exact lowercase release opt-in\n', 1)[1]
        body = step.split('        run: |\n', 1)[1].split('\n\n      - name:', 1)[0]
        script = '\n'.join(line[10:] for line in body.splitlines())
        for value, expected in (('true', 0), ('TRUE', 1), ('True', 1), (' true', 1), ('false', 1), ('', 1)):
            with self.subTest(value=value):
                result = subprocess.run(['bash', '-c', script],
                    env=dict(os.environ, RELEASE_MANAGEMENT_ENABLED=value), capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stdout + result.stderr)

    def test_release_please_manifest_tracks_the_canonical_product_version(self):
        self.assertEqual(self.manifest, {'.': read_version(ROOT)})

    def test_release_please_bootstrap_is_a_full_git_sha(self):
        self.assertRegex(self.config['bootstrap-sha'], re.compile(r'^[0-9a-f]{40}$'))

    def test_release_please_updates_every_product_version_mirror(self):
        package = self.config['packages']['.']
        self.assertEqual(self.config['release-type'], 'simple')
        self.assertEqual(package['release-type'], 'simple')
        self.assertEqual(package['version-file'], 'VERSION')
        self.assertEqual(
            {(entry['path'], entry['jsonpath']) for entry in package['extra-files'] if entry['type'] == 'json'},
            {
                ('web/package.json', '$.version'),
                ('web/package-lock.json', '$.version'),
                ('web/package-lock.json', "$.packages[''].version"),
                ('linux/tauri.conf.json', '$.version'),
            },
        )
        self.assertEqual(
            [entry for entry in package['extra-files'] if entry['type'] != 'json'],
            [{'type': 'generic', 'path': 'server/internal/modules/product_version.go'}],
        )
        self.assertTrue(self.config['draft'])
        self.assertTrue(self.config['force-tag-creation'])
        self.assertTrue(self.config['include-v-in-tag'])
        self.assertFalse(self.config['include-component-in-tag'])

    def test_release_automation_uses_pinned_action_and_explicit_workflow_dispatch(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        self.assertRegex(
            workflow,
            r'googleapis/release-please-action@45996ed1f6d02564a971a2fa1b5860e934307cf7',
        )
        for required in (
            'branches: [main]',
            'workflow_dispatch:',
            "if: ${{ vars.RELEASE_MANAGEMENT_ENABLED == 'true' }}",
            'actions: write',
            'contents: write',
            'pull-requests: write',
            'gh workflow run ci.yml',
            'gh workflow run security.yml',
            'actions/workflows/release.yml/dispatches',
            'X-GitHub-Api-Version: 2026-03-10',
            'expected_source_sha:$sha',
            'gh run watch',
            'local baseline="$2"',
            'databaseId > $baseline',
            "author_is_bot=\"$(jq -r '.author.is_bot' <<<\"$pr_json\")\"",
            "app/github-actions",
            "github-actions[bot]",
        ):
            with self.subTest(required=required):
                self.assertIn(required, workflow)


    def test_release_manager_bridges_exact_dispatch_runs_to_required_commit_statuses(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        publisher = (ROOT / 'scripts/publish_release_statuses.py').read_text(encoding='utf-8')
        step = workflow.split('      - name: Run CI and Security and report required Release PR statuses\n', 1)[1]

        self.assertIn('statuses: write', workflow)
        self.assertIn('python3 scripts/publish_release_statuses.py', step)
        self.assertIn('--state pending', step)
        self.assertIn('--state finalize', step)
        self.assertLess(step.index('--state pending'), step.index('gh workflow run ci.yml'))
        self.assertLess(step.index('ci_run_id="$(wait_for_workflow ci.yml'), step.index('--state finalize'))
        self.assertIn('gh run watch "$run_id" --interval 10 >&2', step)
        self.assertIn('workflow_dispatch', publisher)
        self.assertIn('headSha', publisher)
        self.assertIn('headBranch', publisher)
        self.assertIn('workflowName', publisher)
        self.assertIn('CI / quality-gate', publisher)
        self.assertIn('Security / security-gate', publisher)
        self.assertIn('repos/{repo}/statuses/{sha}', publisher)
        self.assertIn('github-actions[bot]', publisher)
        self.assertIn('target_url', publisher)

    def test_release_please_bot_identity_is_consistent_across_manager_and_ci(self):
        manager = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        ci = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')

        self.assertIn(".author.is_bot", manager)
        self.assertIn("'app/github-actions'", manager)
        self.assertIn("'github-actions[bot]'", manager)
        self.assertIn("github.event.pull_request.user.login == 'app/github-actions'", ci)
        self.assertIn("github.event.pull_request.user.login == 'github-actions[bot]'", ci)

    def test_private_ghcr_scan_receives_isolated_read_only_docker_credentials(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        self.assertIn('DOCKER_CONFIG: ${{ github.workspace }}/../hypercord-docker-config', workflow)
        self.assertIn('install -d -m 700 "$DOCKER_CONFIG"', workflow)
        self.assertIn('chmod 600 "$DOCKER_CONFIG/config.json"', workflow)
        container_job = workflow.split('  container-publish:\n', 1)[1]
        prepare_index = container_job.index('      - name: Prepare isolated Docker credentials directory\n')
        auth_index = container_job.index('      - name: Authenticate to GitHub Container Registry\n')
        self.assertLess(prepare_index, auth_index)
        self.assertLess(container_job.index('Stage verified OCI layout before registry authentication'), auth_index)
        self.assertNotIn('Set up QEMU for ARM64 image builds', container_job)
        scan_step = container_job.split('      - name: Scan both published image platforms by immutable digest\n', 1)[1].split('\n      - name:', 1)[0]
        self.assertIn('-v "$DOCKER_CONFIG:/root/.docker:ro"', scan_step)
        self.assertNotIn('-v "$HOME/.docker:/root/.docker:ro"', workflow)
        self.assertIn('rm -rf "$DOCKER_CONFIG"', workflow)

    def test_container_image_namespace_matches_personal_repository_owner(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        deploy = (ROOT / 'deploy/remote-deploy.sh').read_text(encoding='utf-8')
        image_env = (ROOT / 'deploy/image.env.example').read_text(encoding='utf-8')
        dockerfile = (ROOT / 'Dockerfile').read_text(encoding='utf-8')
        self.assertIn('IMAGE: ghcr.io/nexxrt/hypercord', workflow)
        self.assertIn("readonly IMAGE_NAME='ghcr.io/nexxrt/hypercord'", deploy)
        self.assertIn('HYPERCORD_IMAGE=ghcr.io/nexxrt/hypercord@sha256:', image_env)
        self.assertIn('org.opencontainers.image.source=\"https://github.com/nexxrt/safkjkgfasgfkdjalkaffa\"', dockerfile)

    def test_production_promotion_requires_verified_candidate_and_protected_job(self):
        workflow = (ROOT / '.github/workflows/production-promotion.yml').read_text(encoding='utf-8')
        release = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        ci = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        self.assertIn('candidate_run_id:', workflow)
        self.assertIn('candidate_run_attempt:', workflow)
        self.assertNotIn('image_digest:', workflow)
        self.assertIn('PRODUCTION_PROMOTION_ENABLED', workflow)
        self.assertEqual(workflow.count('LEGACY_PROD: ${{ vars.AUTO_DEPLOY_ENABLED }}'), 2)
        self.assertIn('needs: [verify-candidate]', workflow)
        self.assertIn('name: production-promotion', workflow)
        self.assertIn('Reverify candidate and policy after Environment approval', workflow)
        self.assertEqual(workflow.count('candidate_evidence.py verify'), 3)
        self.assertIn('CANDIDATE_RECORD: ${{ needs.verify-candidate.outputs.candidate }}', workflow)
        self.assertIn('PROD_APPROVAL_SHA256: ${{ secrets.PROD_APPROVAL_SHA256 }}', workflow)
        self.assertNotIn('self-hosted', workflow)
        self.assertNotIn('continue-on-error', workflow)
        self.assertNotIn('always()', workflow)
        self.assertNotIn('docker build', workflow)
        self.assertNotIn('secrets.PRODUCTION_', workflow)
        for text in (ci, release):
            self.assertIn('python3 deploy/nonproduction/tests/production-rollout-e2e.py', text)

    def test_release_refuses_legacy_direct_production_before_candidate_build(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        self.assertNotIn('  deploy-production:', workflow)
        self.assertNotIn('  production-ssh-smoke:', workflow)
        self.assertNotIn('secrets.PRODUCTION_', workflow)
        self.assertNotIn('"deploy $GITHUB_ACTOR $IMAGE_DIGEST"', workflow)
        marker = '      - name: Refuse legacy direct production deployment\n'
        self.assertLess(workflow.index(marker), workflow.index('      - name: Checkout full history'))
        block = workflow.split(marker, 1)[1].split('\n\n      - name:', 1)[0]
        self.assertIn('LEGACY_PROD: ${{ vars.AUTO_DEPLOY_ENABLED }}', block)
        body = block.split('        run: |\n', 1)[1]
        script = '\n'.join(line[10:] for line in body.splitlines())
        for flag, expected in (('', 0), ('false', 0), ('true', 1)):
            with self.subTest(flag=flag):
                result = subprocess.run(['bash', '-euo', 'pipefail', '-c', script],
                                        env=dict(os.environ, LEGACY_PROD=flag),
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stdout + result.stderr)

    def test_client_signing_has_fresh_runner_and_exact_artifact_custody(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z][a-z0-9-]+):\n(.*?)(?=^  [a-z][a-z0-9-]+:\n|\Z)',
                               workflow.split('jobs:\n', 1)[1], re.M | re.S))
        for platform in ('android', 'windows'):
            with self.subTest(platform=platform):
                build, signer = jobs[platform+'-build'], jobs[platform+'-release']
                self.assertNotIn('environment:', build)
                self.assertNotIn('secrets.', build)
                self.assertNotIn('id-token: write', build)
                self.assertIn('permissions:\n      contents: read', build)
                self.assertIn('ref: ${{ needs.validate-tag.outputs.release_sha }}', build)
                self.assertIn('artifact_id: ${{ steps.unsigned.outputs.artifact-id }}', build)
                self.assertIn('artifact_digest: ${{ steps.unsigned.outputs.artifact-digest }}', build)
                self.assertIn(f'environment: {platform}-signing', signer)
                self.assertIn(f'needs: [validate-tag, {platform}-build]', signer)
                self.assertIn('ref: ${{ needs.validate-tag.outputs.workflow_sha }}', signer)
                self.assertIn(f'artifact-ids: ${{{{ needs.{platform}-build.outputs.artifact_id }}}}', signer)
                self.assertIn('skip-decompress: true', signer)
                self.assertIn('digest-mismatch: error', signer)
                self.assertIn('Validate unsigned artifact identity', signer)
                self.assertIn('Extract only verified unsigned release files', signer)
                self.assertLess(signer.index('Validate unsigned artifact identity'), signer.index('artifact-ids:'))
                self.assertLess(signer.index('Extract only verified unsigned release files'), signer.index('secrets.'))
                for forbidden in ('./gradlew', 'dotnet publish', 'dotnet restore', 'npm ci', 'cargo build'):
                    self.assertNotIn(forbidden, signer)
                self.assertIn(f'{platform}-release', jobs['prepare-publication'].split('    runs-on:',1)[0])
        self.assertIn('app-release-unsigned.apk', jobs['android-build'])
        self.assertIn('sign-release-android.sh', jobs['android-release'])

    def test_oci_build_and_privileged_registry_custody_are_separate(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text()
        plan = workflow.split('  container-resolve:\n',1)[1].split('  container-build:',1)[0]
        build = workflow.split('  container-build:\n',1)[1].split('  container-publish:',1)[0]
        publish = workflow.split('  container-publish:\n',1)[1].split('  candidate-runtime:',1)[0]
        self.assertIn('packages: read', plan)
        for forbidden in ('packages: write','id-token:', 'attestations:', 'docker buildx build'):
            self.assertNotIn(forbidden, plan)
        self.assertIn('permissions:\n      contents: read\n', build)
        for forbidden in ('packages:', 'id-token:', 'attestations:', 'secrets.', 'docker login', 'DOCKER_CONFIG:', '--push', 'environment:'):
            self.assertNotIn(forbidden, build)
        self.assertIn("if: ${{ needs.container-resolve.outputs.disposition == 'build' }}", build)
        self.assertIn('artifact-ids: ${{ needs.container-build.outputs.artifact_id }}', publish)
        self.assertIn('skip-decompress: true', publish)
        self.assertIn('digest-mismatch: error', publish)
        self.assertLess(publish.index('Validate exact OCI artifact identity and attempt'), publish.index('Download exact raw OCI archive artifact'))
        self.assertLess(publish.index('Stage verified OCI layout before registry authentication'), publish.index('Authenticate to GitHub Container Registry'))
        self.assertLess(publish.index('Scan pinned OCI transport before registry access'), publish.index('Authenticate to GitHub Container Registry'))
        self.assertIn('resolve-release-image.sh', publish)
        self.assertNotIn('docker buildx build', publish)
        self.assertNotIn('Set up QEMU', publish)
        self.assertIn('if: ${{ steps.build.outputs.fresh == \'true\' }}', publish)

    def test_oci_transport_context_rejects_stale_or_mixed_artifact_inputs(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text()
        step = workflow.split('      - name: Validate exact OCI artifact identity and attempt\n', 1)[1].split('\n\n      - name:',1)[0]
        shell = '\n'.join(line[10:] for line in step.split('        run: |\n',1)[1].splitlines())
        sha, digest = 'a'*40, 'sha256:'+'b'*64
        base = dict(os.environ, GITHUB_RUN_ATTEMPT='2', PLAN_ATTEMPT='2', BUILD_ATTEMPT='2',
                    DISPOSITION='build', PLAN_DIGEST='', BUILD_SOURCE=sha, RELEASE_SHA=sha, BUILD_DIGEST=digest,
                    UNSIGNED_ARTIFACT_ID='123', UNSIGNED_ARTIFACT_DIGEST='c'*64)
        def check(env, expected):
            result = subprocess.run(['bash','-c',shell], cwd=ROOT, env=env, capture_output=True, timeout=5)
            self.assertEqual(result.returncode == 0, expected, result.stdout+result.stderr)
        check(base, True)
        for field, value in (('PLAN_ATTEMPT','1'), ('BUILD_ATTEMPT','1'), ('BUILD_SOURCE','d'*40),
                             ('BUILD_DIGEST','bad'), ('PLAN_DIGEST',digest), ('UNSIGNED_ARTIFACT_ID','1,2'),
                             ('UNSIGNED_ARTIFACT_DIGEST','bad'), ('DISPOSITION','unknown')):
            with self.subTest(field=field):
                check(dict(base, **{field:value}), False)
        reuse = dict(base, DISPOSITION='reuse', PLAN_DIGEST=digest, BUILD_DIGEST='',
                     UNSIGNED_ARTIFACT_ID='', UNSIGNED_ARTIFACT_DIGEST='')
        check(reuse, True)
        for field, value in (('BUILD_DIGEST',digest), ('UNSIGNED_ARTIFACT_ID','123'),
                             ('UNSIGNED_ARTIFACT_DIGEST','c'*64), ('PLAN_DIGEST',''), ('BUILD_ATTEMPT','1')):
            with self.subTest(reuse=field):
                check(dict(reuse, **{field:value}), False)

    def test_server_candidate_build_does_not_depend_on_client_signing(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        container_job = workflow.split('  container-publish:', 1)[1].split('  publish:', 1)[0]
        container_needs = next(line.strip() for line in container_job.splitlines() if line.strip().startswith('needs:'))
        self.assertEqual(container_needs, 'needs: [validate-tag, container-resolve, container-build]')
        self.assertIn('needs: [validate-tag, ci, security]', workflow.split('  container-resolve:', 1)[1].split('  container-build:', 1)[0])
        self.assertIn('needs: [validate-tag, container-resolve]', workflow.split('  container-build:', 1)[1].split('  container-publish:', 1)[0])

    def test_deployment_ssh_uses_exact_root_owned_sudo_command(self):
        authorized_keys = (ROOT / 'deploy/authorized_keys.example').read_text(encoding='utf-8')
        sudoers = (ROOT / 'deploy/hypercord-deploy.sudoers').read_text(encoding='utf-8')
        self.assertIn('command="/usr/bin/sudo -n /usr/local/sbin/hypercord-deploy",restrict', authorized_keys)
        self.assertIn('Defaults:hypercord-deploy env_keep += "SSH_ORIGINAL_COMMAND"', sudoers)
        self.assertIn('hypercord-deploy ALL=(root) NOPASSWD: /usr/local/sbin/hypercord-deploy ""', sudoers)
        self.assertNotIn('docker', sudoers.lower())

    def test_candidate_runtime_uses_published_digest_before_evidence(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        job = workflow.split('  candidate-runtime:\n', 1)[1]
        self.assertIn('needs: [validate-tag, ci, security, container-publish]', job)
        self.assertIn('packages: read', job)
        self.assertNotIn('secrets.', job)
        self.assertNotIn('docker build', job)
        self.assertIn('IMAGE_DIGEST: ${{ needs.container-publish.outputs.digest }}', job)
        self.assertIn('ref: ${{ needs.validate-tag.outputs.workflow_sha }}', job)
        self.assertIn('docker pull --platform linux/amd64 "$image"', job)
        self.assertIn('ghcr.io/nexxrt/hypercord@$IMAGE_DIGEST', job)
        for script in ('vps-smoke.sh', 'ingress-smoke.sh', 'media-lab-smoke.sh'):
            self.assertIn(f'bash deploy/nonproduction/{script} "$IMAGE_ID"', job)
        self.assertNotIn('continue-on-error', job)

    def test_nonproduction_workflow_consumes_verified_candidate_not_user_digest(self):
        workflow = (ROOT / '.github/workflows/nonproduction-rollout.yml').read_text(encoding='utf-8')
        release = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        self.assertIn('candidate_run_id:', workflow)
        self.assertIn('candidate_run_attempt:', workflow)
        self.assertNotIn('image_digest:', workflow)
        self.assertIn('NONPRODUCTION_DEPLOY_ENABLED', workflow)
        self.assertEqual(workflow.count('LEGACY_PROD: ${{ vars.AUTO_DEPLOY_ENABLED }}'), 3)
        self.assertIn('refs/heads/main', workflow)
        self.assertIn('needs: [verify-candidate, deploy-development]', workflow)
        self.assertEqual(workflow.count('CANDIDATE_RECORD: ${{ needs.verify-candidate.outputs.candidate }}'), 2)
        self.assertEqual(workflow.count('Recheck environment policy and candidate attempt after approval'), 2)
        self.assertIn('name: development', workflow)
        self.assertIn('name: staging', workflow)
        self.assertNotIn('secrets.PRODUCTION_', workflow)
        self.assertNotIn('always()', workflow)
        self.assertNotIn('continue-on-error', workflow)
        self.assertNotIn('self-hosted', workflow)
        self.assertIn('group: nonproduction-rollout-', workflow)
        runtime = release.split('  candidate-runtime:\n', 1)[1]
        self.assertLess(runtime.index('Run disposable same-host'), runtime.index('Record verified candidate evidence'))
        self.assertLess(runtime.index('Record verified candidate evidence'), runtime.index('Upload immutable candidate evidence'))
        self.assertIn('release-candidate-${{ github.run_id }}-${{ github.run_attempt }}', runtime)

    def test_reusable_candidate_tag_is_created_only_after_both_security_scans(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        build = workflow.split('      - name: Build immutable OCI archive without registry credentials\n', 1)[1].split('      - name: Upload immutable unsigned OCI archive', 1)[0]
        publish = workflow.split('      - name: Publish or reuse exact immutable OCI candidate\n', 1)[1].split('      - name: Verify candidate index', 1)[0]
        self.assertIn('--output "type=oci,dest=$RUNNER_TEMP/oci-build/image.tar"', build)
        self.assertNotIn('--push', build)
        self.assertIn('attempt_tag="candidate-$release_sha-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"', publish)
        self.assertIn('image copy "ocidir:///layout@$BUILD_DIGEST" "$IMAGE:$attempt_tag"', publish)
        self.assertIn('Attempt-specific candidate already exists; refusing overwrite.', publish)
        self.assertNotIn('candidate-verified-', publish)
        verified = workflow.index('      - name: Verify trusted OCI build provenance including reuse')
        scan = workflow.index('      - name: Scan both published image platforms by immutable digest')
        reusable = workflow.index('      - name: Publish verified reusable candidate tag after security scans')
        alpine = workflow.index('      - name: Record Alpine source provenance for both candidate platforms')
        self.assertLess(verified, scan)
        self.assertLess(scan, reusable)
        self.assertLess(reusable, alpine)
        self.assertIn('candidate-verified-$RELEASE_SHA', workflow[reusable:alpine])
        self.assertNotIn('candidate-$RELEASE_SHA', workflow[reusable:alpine])

    def test_release_workflow_builds_only_candidates_and_requires_provenance(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        publication = (ROOT / '.github/workflows/release-publication.yml').read_text(encoding='utf-8')
        aliases = (ROOT / 'deploy/nonproduction/publish-image-aliases.sh').read_text(encoding='utf-8')
        self.assertIn('workflow_dispatch:', workflow)
        self.assertIn('release_tag:', workflow)
        self.assertIn('Release workflows must be dispatched from canonical main', workflow)
        self.assertIn('environment: release-candidate', workflow)
        build = workflow.index('candidate-$release_sha')
        scan = workflow.index('Scan both published image platforms by immutable digest')
        attest = workflow.index('Attest only newly built immutable OCI candidate')
        verify = workflow.index('Verify trusted OCI build provenance including reuse')
        self.assertLess(build, attest)
        self.assertLess(attest, verify)
        self.assertLess(verify, scan)
        self.assertIn("if: ${{ steps.build.outputs.fresh == 'true' }}", workflow)
        self.assertNotIn('Promote scanned digest to version and commit tags', workflow)
        self.assertNotIn('softprops/action-gh-release', workflow)
        self.assertNotIn('git push --force', workflow)
        self.assertNotIn('contents: write', workflow)
        self.assertIn('release-bundle-${{ github.run_id }}-${{ github.run_attempt }}', workflow)
        self.assertIn('publish-image-aliases.sh', publication)
        self.assertIn('Refusing to overwrite immutable tag', aliases)
        self.assertIn('Preflight every target before writing any tag', aliases)
        self.assertIn('Require the Release Please draft release', workflow)
        self.assertIn('cache-disabled: true', workflow)
        self.assertEqual(workflow.count('secrets.RELEASE_DRAFT_READ_TOKEN'), 2)
        self.assertNotIn('secrets.RELEASE_PLEASE_TOKEN', workflow)
        self.assertNotIn('secrets.RELEASE_MANAGEMENT_TOKEN', workflow)
        self.assertIn('read-release-draft.sh', workflow)

    def test_final_publication_requires_completed_production_evidence_and_independent_gates(self):
        publication = (ROOT / '.github/workflows/release-publication.yml').read_text(encoding='utf-8')
        promotion = (ROOT / '.github/workflows/production-promotion.yml').read_text(encoding='utf-8')
        self.assertIn('promotion_run_id:', publication)
        self.assertIn('promotion_run_attempt:', publication)
        self.assertNotIn('image_digest:', publication)
        self.assertIn('RELEASE_PUBLICATION_ENABLED', publication)
        self.assertIn('group: hypercord-production-deploy', publication)
        self.assertIn('group: hypercord-production-deploy', promotion)
        self.assertEqual(publication.count('needs: [verify-promotion]'), 2)
        self.assertEqual(publication.count('name: release-publication'), 2)
        self.assertIn('artifact-ids: ${{ steps.bundle.outputs.artifact_id }}', publication)
        self.assertIn('digest-mismatch: error', publication)
        self.assertIn('release_bundle.py verify', publication)
        self.assertEqual(publication.count('verify-release-provenance.sh'), 2)
        self.assertNotIn('docker build', publication)
        self.assertNotIn('continue-on-error', publication)
        self.assertNotIn('always()', publication)
        self.assertNotIn('PROD_PROMOTION_SSH_KEY', publication)
        self.assertIn('release-promotion-${{ github.run_id }}-${{ github.run_attempt }}', promotion)
        self.assertIn('Upload public build-only promotion evidence', promotion)

    def test_promotion_retains_verified_evidence_before_host_mutation(self):
        workflow = (ROOT / '.github/workflows/production-promotion.yml').read_text(encoding='utf-8')
        ordered = ('Resolve exact release bundle for retention', 'Download original client bundle for retention',
                   'Verify retained client manifest and provenance', 'Retain authenticated candidate record',
                   'Retain exact client bundle', 'Confirm retained evidence before production mutation',
                   'Promote exact candidate through host-side signed acceptance gate',
                   'Verify public production HTTPS endpoint',
                   'Upload public build-only promotion evidence')
        positions = [workflow.index('      - name: ' + step) for step in ordered]
        self.assertEqual(positions, sorted(positions))
        self.assertEqual(workflow.count('retention-days: 90'), 2)
        self.assertIn('retention-days: 30', workflow)
        self.assertIn('digest-mismatch: error', workflow)
        self.assertIn('RETAINED_MANIFEST_DIGEST: ${{ steps.retained-manifest.outputs.digest }}', workflow)
        self.assertNotIn('PROD_PROMOTION_SSH_KEY', workflow[:positions[-3]])
        publication = (ROOT / '.github/workflows/release-publication.yml').read_text(encoding='utf-8')
        self.assertIn(".publication.promotion_run_id", publication)
        self.assertNotIn(".publication.candidate.run_id", publication)

    def test_monitor_migration_artifacts_are_built_attested_and_published(self):
        release = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        ci = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        dockerfile = (ROOT / 'Dockerfile').read_text(encoding='utf-8')
        for arch in ('amd64', 'arm64'):
            name = f'hypercord-monitor-migrate-linux-{arch}'
            self.assertIn(f'GOARCH={arch} go build -trimpath -ldflags="-s -w" -o ../release/{name} ./cmd/monitor-migrate', release)
            for section in ('Upload MCP and monitor migration CLI binaries', 'Attest release artifacts'):
                block = release.split(f'      - name: {section}\n', 1)[1].split('\n      - name:', 1)[0].split('\n  container-publish:', 1)[0]
                self.assertIn(f'release/{name}', block)
            checksums = release.split('      - name: Generate artifact checksums\n', 1)[1].split('\n      - name:', 1)[0]
            self.assertIn(name, checksums)
            bundle = (ROOT / 'deploy/nonproduction/release_bundle.py').read_text(encoding='utf-8')
            self.assertIn(name, bundle)
        self.assertIn('-o /out/hypercord-monitor-migrate ./cmd/monitor-migrate', dockerfile)
        self.assertIn('COPY --from=server-builder /out/hypercord-monitor-migrate /app/hypercord-monitor-migrate', dockerfile)
        self.assertIn('CMD ["/app/hypercord-server"]', dockerfile)
        self.assertIn('bash scripts/tests/e2e/monitor-container-maintenance.sh hypercord:ci', ci)

    def test_feature_branch_checks_are_pr_canonical_not_duplicated_on_push(self):
        for filename in ('.github/workflows/ci.yml', '.github/workflows/security.yml'):
            workflow = (ROOT / filename).read_text(encoding='utf-8')
            self.assertRegex(workflow, r'(?m)^  push:\n    branches: \[main\]$')
            self.assertNotIn("'feature/**'", workflow)

    def test_production_ssh_smoke_is_tag_scoped_and_uses_only_a_no_token_probe(self):
        release = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        ci_workflow = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        manual = (ROOT / '.github/workflows/production-smoke.yml').read_text(encoding='utf-8')
        action = (ROOT / '.github/actions/production-ssh-smoke/action.yml').read_text(encoding='utf-8')
        smoke_script = (ROOT / 'deploy/production-ssh-smoke.sh').read_text(encoding='utf-8')

        self.assertNotIn('production-ssh-smoke:', ci_workflow)
        self.assertNotIn('production-ssh-smoke:', release)
        self.assertNotIn('secrets.PRODUCTION_', release)

        self.assertIn('workflow_dispatch:', manual)
        self.assertIn('[[ "$GITHUB_REF_TYPE" == tag && "$GITHUB_REF" == refs/tags/v* ]]', manual)
        self.assertIn('git merge-base --is-ancestor "$GITHUB_SHA" origin/main', manual)
        self.assertIn('environment:\n      name: production', manual)
        self.assertIn('uses: ./.github/actions/production-ssh-smoke', manual)

        self.assertIn('PRODUCTION_HOST: ${{ inputs.production-host }}', action)
        self.assertIn('PRODUCTION_USER: ${{ inputs.production-user }}', action)
        self.assertIn('PRODUCTION_SSH_PRIVATE_KEY: ${{ inputs.ssh-private-key }}', action)
        self.assertIn('PRODUCTION_SSH_KNOWN_HOSTS: ${{ inputs.ssh-known-hosts }}', action)
        self.assertIn('run: bash deploy/production-ssh-smoke.sh', action)
        self.assertIn('ssh-keygen -F "$PRODUCTION_HOST" -f "$ssh_dir/known_hosts"', smoke_script)
        self.assertIn('SHA256:qoM57uPukHaYEUDu7aevwhsT8htPK2T1QH8bKzZseoY', smoke_script)
        self.assertIn('"deploy $GITHUB_ACTOR sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"', smoke_script)
        self.assertIn('</dev/null 2>&1)', smoke_script)
        self.assertIn('[[ "$status" -ne 1 ]]', smoke_script)
        self.assertIn('Missing ephemeral GHCR read token on stdin.', smoke_script)
        self.assertNotIn('GHCR_TOKEN', smoke_script)
        self.assertNotRegex(smoke_script, r'\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b')

    def test_release_image_promotion_e2e_is_required_in_multiarch_ci(self):
        workflow = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        script = ROOT / 'scripts/tests/e2e/release-image-promotion.sh'
        self.assertTrue(script.is_file())
        self.assertTrue(script.stat().st_mode & 0o111)
        self.assertIn('bash scripts/tests/e2e/release-image-promotion.sh', workflow)
        e2e = script.read_text(encoding='utf-8')
        for required in (
            'Publish or reuse exact immutable OCI candidate',
            'Promote scanned digest to version and commit tags',
            'candidate-verified-$GITHUB_SHA',
            'Verify retry before promotion reuses the candidate without rebuilding',
            'Conflicting existing release aliases',
            'Refusing to overwrite immutable tag',
            'Promotion partially created the version tag',
            'registry@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373',
        ):
            with self.subTest(required=required):
                self.assertIn(required, e2e)


if __name__ == '__main__':
    unittest.main()
