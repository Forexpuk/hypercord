import json
import os
import re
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

    def test_release_automation_uses_pinned_action_and_main_push_only(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        self.assertRegex(
            workflow,
            r'googleapis/release-please-action@45996ed1f6d02564a971a2fa1b5860e934307cf7',
        )
        trigger_section = workflow.split('permissions:', 1)[0]
        self.assertIn('push:\n    branches: [main]', trigger_section)
        self.assertNotIn('workflow_dispatch:', trigger_section)
        for required in (
            'branches: [main]',
            'actions: write',
            'contents: write',
            'pull-requests: write',
            'gh workflow run ci.yml',
            'gh workflow run security.yml',
            'gh workflow run release.yml',
            '--ref main -f release_tag="$RELEASE_TAG"',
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

    def test_release_management_uses_repository_marker_and_revalidates_after_lock(self):
        workflow = (ROOT / '.github/workflows/release-management.yml').read_text(encoding='utf-8')
        policy = workflow.split('  validate-release-management:\n', 1)[1].split('\n  manage-release:\n', 1)[0]
        manager = workflow.split('  manage-release:\n', 1)[1]

        policy_header = policy.split('    steps:\n', 1)[0]
        self.assertIn("if: ${{ github.repository == 'Forexpuk/hypercord' }}", policy_header)
        permissions_block = policy_header.split('    permissions:\n', 1)[1].split('\n    runs-on:', 1)[0]
        self.assertEqual(permissions_block, '      contents: read')
        outputs_block = policy_header.split('    outputs:\n', 1)[1].split('\n    steps:', 1)[0].rstrip('\n')
        self.assertEqual(outputs_block, '      enabled: ${{ steps.opt-in.outputs.enabled }}')
        self.assertIn('id: opt-in', policy)
        self.assertIn('Checkout main for release policy', policy)
        self.assertIn('RELEASE_MANAGEMENT_MARKER_REF: HEAD', policy)
        self.assertIn('bash scripts/check_release_management_marker_from_git.sh', policy)
        self.assertNotIn('vars.RELEASE_MANAGEMENT_ENABLED', workflow)

        manager_header = manager.split('    steps:\n', 1)[0]
        self.assertIn("github.repository == 'Forexpuk/hypercord'", manager_header)
        self.assertIn("needs.validate-release-management.outputs.enabled == 'true'", manager_header)
        self.assertIn('environment: release-management', manager_header)
        self.assertIn('concurrency:\n      group: hypercord-release-management\n      cancel-in-progress: false', manager_header)

        preflight = manager.split('      - name: Revalidate release opt-in after acquiring the release lock\n', 1)[1].split('\n      - name:', 1)[0]
        preflight_header = preflight.split('        run: |\n', 1)[0]
        self.assertIn('RELEASE_MANAGEMENT_REQUIRE_TOKEN: "true"', preflight_header)
        self.assertIn('RELEASE_PLEASE_TOKEN: ${{ secrets.RELEASE_PLEASE_TOKEN }}', preflight_header)
        self.assertIn('git fetch --no-tags --depth=1 origin main', preflight)
        self.assertLess(preflight.index('git fetch --no-tags --depth=1 origin main'), preflight.index('RELEASE_MANAGEMENT_MARKER_REF=FETCH_HEAD'))
        preflight_lines = [line.strip().rstrip('\\').strip() for line in preflight.splitlines()]
        ref_index = preflight_lines.index('RELEASE_MANAGEMENT_MARKER_REF=FETCH_HEAD')
        self.assertEqual(
            preflight_lines[ref_index:ref_index + 3],
            [
                'RELEASE_MANAGEMENT_MARKER_REF=FETCH_HEAD',
                'RELEASE_MANAGEMENT_MARKER_PATH="$RUNNER_TEMP/release-management.enabled"',
                'bash scripts/check_release_management_marker_from_git.sh',
            ],
        )
        self.assertLess(manager.index('Revalidate release opt-in after acquiring the release lock'), manager.index('Create or update the Release PR and draft tag'))

        release_step = manager.split('      - name: Create or update the Release PR and draft tag\n', 1)[1].split('\n      - name:', 1)[0]
        self.assertIn("if: ${{ steps.release-preflight.outputs.enabled == 'true' }}", release_step)
        self.assertIn('token: ${{ secrets.RELEASE_PLEASE_TOKEN }}', release_step)
        self.assertIn("steps.release-preflight.outputs.enabled == 'false'", manager)
        self.assertIn("steps.release-preflight.outputs.enabled == 'true' && steps.release.outputs.release_created == 'true'", manager)
        self.assertIn("steps.release-preflight.outputs.enabled == 'true' && steps.release.outputs.release_created != 'true'", manager)
        self.assertIn("steps.release-preflight.outputs.enabled == 'true' && steps.release.outputs.release_created != 'true' && steps.release-pr.outputs.exists == 'true'", manager)

    def test_release_management_marker_is_fail_closed_and_checks_token_only_when_enabled(self):
        script = ROOT / 'scripts/check_release_management_marker.sh'
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'release-management.enabled'
            output = Path(directory) / 'github-output'
            cases = (
                ('missing', None, 0, 'enabled=false'),
                ('enabled', b'true\n', 0, 'enabled=true'),
                ('disabled', b'false\n', 0, 'enabled=false'),
                ('uppercase', b'TRUE\n', 1, ''),
                ('mixed-case', b'True\n', 1, ''),
                ('whitespace', b'true \n', 1, ''),
                ('invalid', b'yes\n', 1, ''),
                ('extra-newline', b'true\n\n', 1, ''),
                ('nul-byte', b'true\x00\n', 1, ''),
                ('missing-final-newline', b'true', 1, ''),
            )
            for name, value, expected_status, expected_output in cases:
                with self.subTest(case=name):
                    if marker.is_symlink() or marker.exists():
                        marker.unlink()
                    if value is not None:
                        marker.write_bytes(value)
                    output.write_text('', encoding='utf-8')
                    env = os.environ.copy()
                    env['GITHUB_OUTPUT'] = str(output)
                    env['RELEASE_MANAGEMENT_MARKER_PATH'] = str(marker)
                    env.pop('RELEASE_MANAGEMENT_REQUIRE_TOKEN', None)
                    env.pop('RELEASE_PLEASE_TOKEN', None)
                    result = subprocess.run(
                        ['bash', str(script)], env=env, capture_output=True, text=True, check=False,
                    )
                    self.assertEqual(result.returncode, expected_status, result.stderr + result.stdout)
                    self.assertEqual(output.read_text(encoding='utf-8').strip(), expected_output)

            target = Path(directory) / 'marker-target'
            target.write_bytes(b'true\n')
            if marker.is_symlink() or marker.exists():
                marker.unlink()
            marker.symlink_to(target)
            output.write_text('', encoding='utf-8')
            env = os.environ.copy()
            env['GITHUB_OUTPUT'] = str(output)
            env['RELEASE_MANAGEMENT_MARKER_PATH'] = str(marker)
            result = subprocess.run(['bash', str(script)], env=env, capture_output=True, text=True, check=False)
            self.assertNotEqual(result.returncode, 0, result.stderr + result.stdout)

            marker.unlink()
            marker.write_bytes(b'true\n')
            for token, expected_status, expected_output in (('', 1, ''), ('dedicated-token', 0, 'enabled=true')):
                with self.subTest(token_present=bool(token)):
                    output.write_text('', encoding='utf-8')
                    env = os.environ.copy()
                    env['GITHUB_OUTPUT'] = str(output)
                    env['RELEASE_MANAGEMENT_MARKER_PATH'] = str(marker)
                    env['RELEASE_MANAGEMENT_REQUIRE_TOKEN'] = 'true'
                    env['RELEASE_PLEASE_TOKEN'] = token
                    result = subprocess.run(
                        ['bash', str(script)], env=env, capture_output=True, text=True, check=False,
                    )
                    self.assertEqual(result.returncode, expected_status, result.stderr + result.stdout)
                    self.assertEqual(output.read_text(encoding='utf-8').strip(), expected_output)

            marker.write_bytes(b'false\n')
            output.write_text('', encoding='utf-8')
            env['RELEASE_PLEASE_TOKEN'] = ''
            result = subprocess.run(['bash', str(script)], env=env, capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            self.assertEqual(output.read_text(encoding='utf-8').strip(), 'enabled=false')

    def test_release_management_git_marker_rejects_symlink_and_executable_modes(self):
        wrapper = ROOT / 'scripts/check_release_management_marker_from_git.sh'
        validator = ROOT / 'scripts/check_release_management_marker.sh'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = root / 'repo'
            repo.mkdir()
            output = root / 'github-output'
            materialized = root / 'materialized-marker'

            def git(*args):
                return subprocess.run(
                    ['git', *args], cwd=repo, capture_output=True, text=True, check=True,
                )

            git('init', '-b', 'main')
            git('config', 'user.name', 'Release Marker Test')
            git('config', 'user.email', 'release-marker-test@example.invalid')
            (repo / '.github').mkdir()
            (repo / 'README.md').write_text('fixture\n', encoding='utf-8')
            git('add', '-A')
            git('commit', '-m', 'initial fixture')

            def run_marker(expected_status, expected_output, ref='HEAD'):
                output.write_text('', encoding='utf-8')
                env = os.environ.copy()
                env['GITHUB_OUTPUT'] = str(output)
                env['RELEASE_MANAGEMENT_MARKER_REF'] = ref
                env['RELEASE_MANAGEMENT_MARKER_PATH'] = str(materialized)
                env['RELEASE_MANAGEMENT_VALIDATOR_PATH'] = str(validator)
                result = subprocess.run(
                    ['bash', str(wrapper)], cwd=repo, env=env,
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(result.returncode, expected_status, result.stderr + result.stdout)
                self.assertEqual(output.read_text(encoding='utf-8').strip(), expected_output)

            marker = repo / '.github/release-management.enabled'
            marker.write_bytes(b'true\n')
            git('add', '-A')
            git('commit', '-m', 'enable marker')
            enabled_commit = git('rev-parse', 'HEAD').stdout.strip()
            run_marker(0, 'enabled=true')

            marker.write_bytes(b'false\n')
            git('add', '-A')
            git('commit', '-m', 'disable marker')
            disabled_commit = git('rev-parse', 'HEAD').stdout.strip()
            run_marker(0, 'enabled=false')

            git('reset', '--hard', enabled_commit)
            (repo / '.git/FETCH_HEAD').write_text(f"{disabled_commit}\t\tbranch 'main' of local\n", encoding='utf-8')
            run_marker(0, 'enabled=true', ref='HEAD')
            run_marker(0, 'enabled=false', ref='FETCH_HEAD')
            git('reset', '--hard', disabled_commit)

            marker.unlink()
            target = repo / 'marker-target'
            target.write_bytes(b'true\n')
            marker.symlink_to(target)
            git('add', '-A')
            git('commit', '-m', 'symlink marker')
            run_marker(1, '')

            marker.unlink()
            marker.write_bytes(b'true\n')
            marker.chmod(0o755)
            git('add', '-A')
            git('commit', '-m', 'executable marker')
            run_marker(1, '')

            marker.unlink()
            git('add', '-A')
            git('commit', '-m', 'remove marker')
            run_marker(0, 'enabled=false')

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
        qemu_index = container_job.index('      - name: Set up QEMU for ARM64 image builds\n')
        self.assertLess(prepare_index, qemu_index)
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
        self.assertIn('org.opencontainers.image.source=\"https://github.com/Forexpuk/hypercord\"', dockerfile)
        self.assertIn('org.hypercord.bundle-revision-guard=\"2\"', dockerfile)
        self.assertIn('org.hypercord.offline-migrations=\"1\"', dockerfile)

    def test_server_image_publish_and_deploy_do_not_depend_on_client_signing(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        container_job = workflow.split('  container-publish:', 1)[1].split('  publish:', 1)[0]
        deploy_job = workflow.split('  deploy-production:', 1)[1]
        container_needs = next(line.strip() for line in container_job.splitlines() if line.strip().startswith('needs:'))
        deploy_needs = next(line.strip() for line in deploy_job.splitlines() if line.strip().startswith('needs:'))
        self.assertEqual(container_needs, 'needs: [validate-tag, ci, security]')
        self.assertEqual(deploy_needs, 'needs: [validate-tag, ci, security, container-publish, production-ssh-smoke]')

    def test_deployment_ssh_uses_exact_root_owned_sudo_command(self):
        authorized_keys = (ROOT / 'deploy/authorized_keys.example').read_text(encoding='utf-8')
        sudoers = (ROOT / 'deploy/hypercord-deploy.sudoers').read_text(encoding='utf-8')
        self.assertIn('command="/usr/bin/sudo -n /usr/local/sbin/hypercord-deploy",restrict', authorized_keys)
        self.assertIn('Defaults:hypercord-deploy env_keep += "SSH_ORIGINAL_COMMAND"', sudoers)
        self.assertIn('hypercord-deploy ALL=(root) NOPASSWD: /usr/local/sbin/hypercord-deploy ""', sudoers)
        self.assertNotIn('docker', sudoers.lower())

    def test_release_workflow_requires_versioned_tag_and_scans_before_promotion(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        self.assertIn('workflow_dispatch:', workflow)
        self.assertIn('release_tag:', workflow)
        self.assertIn('Release workflows must be dispatched from main', workflow)
        self.assertIn('environment: release-management', workflow)
        build = workflow.index('candidate-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT')
        scan = workflow.index('Scan both published image platforms by immutable digest')
        promote = workflow.index('Promote scanned digest to version and commit tags')
        self.assertLess(build, scan)
        self.assertLess(scan, promote)
        self.assertIn('Refusing to overwrite immutable tag', workflow)
        self.assertIn('Preflight every target before writing any tag', workflow)
        self.assertIn('Require the Release Please draft release', workflow)
        self.assertIn('cache-disabled: true', workflow)
        self.assertIn('release(tagName:$tag){description}', workflow)

    def test_monitor_migration_artifacts_are_built_attested_and_published(self):
        release = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        ci = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        dockerfile = (ROOT / 'Dockerfile').read_text(encoding='utf-8')
        for arch in ('amd64', 'arm64'):
            name = f'hypercord-monitor-migrate-linux-{arch}'
            self.assertIn(f'GOARCH={arch} go build -trimpath -ldflags="-s -w" -o ../release/{name} ./cmd/monitor-migrate', release)
            for section in ('Upload MCP and monitor migration CLI binaries', 'Attest release artifacts', 'Publish immutable versioned release'):
                block = release.split(f'      - name: {section}\n', 1)[1].split('\n      - name:', 1)[0].split('\n  container-publish:', 1)[0]
                self.assertIn(f'release/{name}', block)
            checksums = release.split('      - name: Generate artifact checksums\n', 1)[1].split('\n      - name:', 1)[0]
            self.assertIn(name, checksums)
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
        smoke_job = release.split('  production-ssh-smoke:\n', 1)[1].split('\n  deploy-production:', 1)[0]
        ci_workflow = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        manual = (ROOT / '.github/workflows/production-smoke.yml').read_text(encoding='utf-8')
        action = (ROOT / '.github/actions/production-ssh-smoke/action.yml').read_text(encoding='utf-8')
        smoke_script = (ROOT / 'deploy/production-ssh-smoke.sh').read_text(encoding='utf-8')

        self.assertNotIn('production-ssh-smoke:', ci_workflow)
        self.assertIn("if: ${{ vars.AUTO_DEPLOY_ENABLED == 'true' }}", smoke_job)
        self.assertIn('needs: [validate-tag, ci, security]', smoke_job)
        self.assertIn('name: production', smoke_job)
        self.assertIn('uses: ./.github/actions/production-ssh-smoke', smoke_job)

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
            'Build and publish immutable release image',
            'Promote scanned digest to version and commit tags',
            'candidate-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT',
            'Refusing to overwrite immutable tag',
            'Promotion partially created the version tag',
            'registry@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373',
        ):
            with self.subTest(required=required):
                self.assertIn(required, e2e)


if __name__ == '__main__':
    unittest.main()
