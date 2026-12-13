"""The disposable CI runtime must use the same image identity contract as VPS."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('ci_store',ROOT/'scripts/prepare-ci-classic-docker.py')
store=importlib.util.module_from_spec(spec); spec.loader.exec_module(store)


class CIClassicDockerTests(unittest.TestCase):
    def test_only_disposable_hosted_linux_job_may_prepare_daemon(self):
        env={'GITHUB_ACTIONS':'true','RUNNER_ENVIRONMENT':'github-hosted','RUNNER_OS':'Linux','GITHUB_REPOSITORY':'Forexpuk/hypercord'}
        store.require_context(env,0)
        for change in ({'GITHUB_ACTIONS':'false'},{'RUNNER_ENVIRONMENT':'self-hosted'},{'RUNNER_OS':'Windows'},{'GITHUB_REPOSITORY':'other/repo'}):
            with self.subTest(change=change), self.assertRaises(store.Refusal): store.require_context(dict(env,**change),0)
        with self.assertRaises(store.Refusal): store.require_context(env,1000)

    def test_classic_configuration_preserves_unrelated_fields(self):
        original={'features':{'containerd-snapshotter':True,'buildkit':True},'storage-driver':'overlayfs','log-driver':'json-file','log-opts':{'max-size':'10m'}}
        result=store.classic_config(json.dumps(original).encode())
        self.assertEqual(result,dict(original,features={'containerd-snapshotter':False,'buildkit':True},**{'storage-driver':'overlay2'}))
        self.assertEqual(original['features']['containerd-snapshotter'],True)
        self.assertEqual(store.classic_config(b'{}'),{'features':{'containerd-snapshotter':False},'storage-driver':'overlay2'})
        for raw in (b'null',b'{"features":[]}',b'{"features":{"containerd-snapshotter":"yes"}}',b'{"storage-driver":"vfs"}',b'{"storage-opts":["size=1G"]}',b'{"features":{},"features":{}}'):
            with self.subTest(raw=raw),self.assertRaises(store.Refusal): store.classic_config(raw)

    def test_workloads_and_unknown_backend_refuse_before_configuration(self):
        with patch.object(store,'docker',return_value='existing-workload'):
            with self.assertRaisesRegex(store.Refusal,'workload'): store.require_empty()
        for value in ({'driver':'vfs','status':[]},{'driver':'overlayfs','status':[['driver-type','unknown']]},{'driver':'overlayfs','status':[['driver-type','io.containerd.snapshotter.v1'],['driver-type','io.containerd.snapshotter.v1']]}):
            with self.subTest(value=value), self.assertRaises(store.Refusal): store.require_containerd(value)
        store.require_containerd({'driver':'overlayfs','status':[['driver-type','io.containerd.snapshotter.v1']]})

    def test_already_supported_daemon_does_not_read_or_write_configuration(self):
        with patch.object(store,'require_context'), patch.object(store,'require_config_digest_store'), \
                patch.object(store,'original_config') as read, patch.object(store,'atomic_config') as write, \
                patch.object(store,'system') as system:
            store.prepare()
            read.assert_not_called(); write.assert_not_called(); system.assert_not_called()

    def test_failed_restart_restores_exact_prior_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            config=Path(directory)/'daemon.json'; original=b'{"features":{"containerd-snapshotter":true},"log-driver":"json-file"}\n'
            config.write_bytes(original)
            info=json.dumps({'driver':'overlayfs','status':[['driver-type','io.containerd.snapshotter.v1']]})
            commands=[]
            def system(*args):
                commands.append(args)
                if args[:2]==('/usr/bin/systemctl','restart') and sum(a[:2]==('/usr/bin/systemctl','restart') for a in commands)==1:
                    raise store.Refusal('restart failed')
            with patch.object(store,'CONFIG',config), patch.object(store,'require_context'), \
                    patch.object(store,'require_config_digest_store',side_effect=store.Refusal('unsupported')), \
                    patch.object(store,'docker',return_value=info), patch.object(store,'require_empty'), \
                    patch.object(store,'original_config',return_value=(original,0o640)), \
                    patch.object(store,'system',side_effect=system):
                with self.assertRaisesRegex(store.Refusal,'restart failed'): store.prepare()
            self.assertEqual(config.read_bytes(),original)
            self.assertEqual(config.stat().st_mode & 0o777,0o640)
            self.assertEqual(sum(a[:2]==('/usr/bin/systemctl','restart') for a in commands),2)

    def test_both_workflows_prepare_before_first_docker_use_or_token(self):
        ci=(ROOT/'.github/workflows/ci.yml').read_text().split('  container:\n',1)[1]
        runtime=(ROOT/'.github/workflows/release.yml').read_text().split('  candidate-runtime:\n',1)[1]
        for job,marker in ((ci,'      - name: Validate Compose configuration'),(runtime,'      - name: Verify trusted provenance and pull exact candidate')):
            self.assertLess(job.index('scripts/prepare-ci-classic-docker.py'),job.index(marker))
            self.assertIn('RUNNER_ENVIRONMENT',job.split(marker,1)[0])
