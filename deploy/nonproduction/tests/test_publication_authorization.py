"""Fresh publication authorization; actual signatures and private custody."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rollout import Refusal, save, private_record, target_lock
from stage_acceptance import sha256_file
from stage_acceptance_lab import create_key
from test_candidate_evidence import candidate, digest
from test_release_publication import record_for
import publication_authorization as authorization


class PublicationAuthorizationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.stage = Mock(directory=self.root / 'stage')
        self.prod = Mock(control=self.root / 'control', deploy_dir=self.root / 'deploy', lab=True,
                         configuration_digest=digest('e'))
        for path in (self.stage.directory, self.prod.control, self.prod.deploy_dir):
            path.mkdir(mode=0o700)
        self.prod.state_path = self.prod.control / 'promotion.json'
        self.keys = {}
        for principal, policy in (
            ('stage-reviewer', self.stage.directory / 'reviewer-allowed-signers'),
            ('prod-reviewer', self.prod.control / 'reviewer-allowed-signers'),
            ('publisher-reviewer', self.prod.control / 'publication-allowed-signers'),
        ):
            key = self.root / principal
            create_key(key)
            self.keys[principal] = key
            policy.write_text(principal + ' ' + key.with_suffix('.pub').read_text())
            policy.chmod(0o600)
        self.candidate = candidate()
        self.publication = record_for(self.candidate, digest('f'))
        platform = self.candidate['platforms']['amd64']
        self.observed = {'digest': self.candidate['index_digest'], 'image_id': platform['image'],
                         'container_id': 'a'*64, 'project': 'fixture', 'volume': 'fixture_app_data', 'started_at': '2026-12-12T01:00:00Z',
                         'policy_generation': {}, 'runtime_shape': {}}
        self.record = {'schema': 1, 'phase': 'ready', 'promotion_id': 'b'*32, 'approval_sha256': digest('a'),
                       'subject': {'source_sha': self.candidate['source_sha'],
                                   'candidate_digest': self.candidate['index_digest'],
                                   'candidate_run_id': self.candidate['run_id'],
                                   'candidate_run_attempt': self.candidate['run_attempt'],
                                   'candidate_platform': 'amd64', 'candidate_manifest': platform['manifest'],
                                   'candidate_image': platform['image'], 'configuration_digest': digest('e'),
                                   'client_artifacts_digest': digest('f'), 'stage_issuer': 'issuer',
                                   'stage': {'reviewer': 'stage-reviewer'}}, 'observed': self.observed}
        save(self.prod.state_path, self.record)
        self.prod.observe.side_effect = lambda *args, **kwargs: dict(self.observed)
        self.image = {'Id': platform['image'], 'Config': {'Labels': {'org.opencontainers.image.version': self.candidate['release_tag'][1:]}}}
        patcher = patch.object(authorization, 'inspect', return_value=self.image)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.request = authorization.request_for(self.publication, 999, 2, 'c'*40, 'image-aliases')

    def prepare(self):
        return authorization.prepare(self.stage, self.prod, self.request)

    def sign(self, subject, *, reviewer='publisher-reviewer', key=None, expires=None, namespace=authorization.NAMESPACE):
        path = self.prod.control / 'publication-image-aliases-approval.json'
        now = datetime.now(timezone.utc)
        save(path, {'schema': 1, 'subject': subject, 'reviewer': reviewer,
                    'issued_at': (now-timedelta(seconds=1)).isoformat(),
                    'expires_at': (expires or now+timedelta(minutes=5)).isoformat()})
        signature = path.with_suffix('.json.sig')
        signature.unlink(missing_ok=True)
        subprocess.run(['/usr/bin/ssh-keygen','-Y','sign','-f',str(key or self.keys[reviewer]),
                        '-n',namespace,str(path)], check=True,capture_output=True)
        signature.chmod(0o600)
        return sha256_file(path)

    def verify(self, approval, request=None):
        return authorization.verify(self.stage, self.prod, request or self.request, approval)

    def maintenance(self):
        from rollout import retain_deployment_record
        previous = private_record(self.prod.state_path)
        prior = retain_deployment_record(self.prod.control, previous)
        snapshots = self.prod.control / 'snapshots'
        snapshots.mkdir(mode=0o700, exist_ok=True)
        snapshot_id = 'd'*32
        self.observed = dict(self.observed, started_at='2026-12-12T02:00:00Z')
        backup = {'file': 'fixture.tar.gz', 'sha256': 'e'*64}
        record = dict(previous, phase='maintenance-ready', observed=self.observed,
                      prior_maintenance_record_id=prior, last_maintenance_id=snapshot_id,
                      periodic_backup=dict(backup, snapshot_id=snapshot_id))
        save(self.prod.state_path, record)
        save(snapshots / (snapshot_id+'.json'), {'schema':1,'snapshot_id':snapshot_id,
             'contour':'production','phase':'ready','prior_maintenance_record_id':prior,
             'digest':self.observed['digest'],'image_id':self.observed['image_id'],
             'container_id':self.observed['container_id'],'project':self.observed['project'], 'volume':self.observed['volume'],'source_sha':previous['subject']['source_sha'],
             'previous_phase':previous['phase'],'previous_started_at':previous['observed']['started_at'],
             'resumed_started_at':self.observed['started_at'],'backup':backup})

    def test_fresh_signature_after_maintenance_not_old_receipt(self):
        old = self.sign(self.prepare())
        original = self.prod.state_path.read_bytes()
        self.verify(old)
        self.assertEqual(self.prod.state_path.read_bytes(), original)
        self.maintenance()
        current = self.prod.state_path.read_bytes()
        with self.assertRaises(Refusal): self.verify(old)
        fresh = self.sign(self.prepare())
        self.verify(fresh)
        self.assertEqual(self.prod.state_path.read_bytes(), current)
        self.assertNotEqual(fresh, old)
        with self.assertRaises(Refusal): self.verify(fresh, dict(self.request, publication_run_attempt=3))
        self.prod.verify_public_health.assert_called_with(self.observed['image_id'])

    def test_refuses_pending_failed_maintenance_and_runtime_drift(self):
        for phase in ('pending','aborted','recovery-required'):
            save(self.prod.state_path, dict(self.record, phase=phase))
            with self.assertRaises(Refusal): self.prepare()
        save(self.prod.state_path, self.record)
        self.maintenance()
        record = private_record(self.prod.state_path)
        path = self.prod.control/'snapshots'/(record['last_maintenance_id']+'.json')
        snapshot = private_record(path)
        save(path, dict(snapshot,phase='failed'))
        with self.assertRaises(Refusal): self.prepare()
        save(path,snapshot)
        fresh = self.sign(self.prepare())
        self.observed = dict(self.observed,started_at='changed')
        with self.assertRaises(Refusal): self.verify(fresh)

    def test_refuses_wrong_candidate_signature_time_lock_and_policy_overlap(self):
        with self.assertRaises(Refusal):
            authorization.prepare(self.stage,self.prod,dict(self.request,publication=dict(self.publication,client_artifacts_digest=digest('0'))))
        subject = self.prepare()
        with self.assertRaises(Refusal): self.verify(self.sign(subject,expires=datetime.now(timezone.utc)-timedelta(seconds=1)))
        with self.assertRaises(Refusal): self.verify(self.sign(subject,namespace='hypercord-production-promotion'))
        fresh=self.sign(subject)
        with self.assertRaises(Refusal): self.verify(digest('0'))
        with target_lock(SimpleNamespace(directory=self.prod.deploy_dir)):
            with self.assertRaises(Refusal): self.verify(fresh)
        policy = self.prod.control/'publication-allowed-signers'
        policy.write_text('publisher-reviewer '+self.keys['prod-reviewer'].with_suffix('.pub').read_text())
        with self.assertRaises(Refusal): self.verify(self.sign(self.prepare(),key=self.keys['prod-reviewer']))

    def test_persistent_hold_binds_both_purposes_and_fences_mutation(self):
        from production_rollout import require_no_publication_hold
        old = self.sign(self.prepare())
        with self.assertRaisesRegex(Refusal, 'requires an operator hold'):
            authorization.verify(self.stage,self.prod,self.request,old,require_hold=True)
        hold = authorization.establish_hold(self.stage,self.prod,self.request)
        self.assertEqual(authorization.establish_hold(self.stage,self.prod,self.request), hold)
        client_request = dict(self.request, purpose='clients')
        self.assertEqual(authorization.prepare(self.stage,self.prod,client_request)['publication_hold'],hold)
        with self.assertRaisesRegex(Refusal, 'another invocation'):
            authorization.establish_hold(self.stage,self.prod,dict(self.request,publication_run_attempt=3))
        with self.assertRaises(Refusal):
            authorization.verify(self.stage,self.prod,self.request,old,require_hold=True)
        fresh=self.sign(self.prepare())
        authorization.verify(self.stage,self.prod,self.request,fresh,require_hold=True)
        with self.assertRaisesRegex(Refusal, 'publication hold'):
            require_no_publication_hold(self.prod)
        with self.assertRaisesRegex(Refusal, 'confirm'):
            authorization.release_hold(self.stage,self.prod,self.request)
        with self.assertRaises(Refusal):
            authorization.release_hold(self.stage,self.prod,dict(self.request,publication_run_attempt=3),confirmed_no_external_writes=True)
        with target_lock(SimpleNamespace(directory=self.prod.deploy_dir)):
            with self.assertRaises(Refusal):
                authorization.release_hold(self.stage,self.prod,self.request,confirmed_no_external_writes=True)
        authorization.release_hold(self.stage,self.prod,self.request,confirmed_no_external_writes=True)
        require_no_publication_hold(self.prod)
        with self.assertRaises(Refusal):
            authorization.verify(self.stage,self.prod,self.request,fresh,require_hold=True)
        renewed=authorization.establish_hold(self.stage,self.prod,self.request)
        self.assertNotEqual(renewed,hold)
        with self.assertRaises(Refusal):
            authorization.verify(self.stage,self.prod,self.request,fresh,require_hold=True)
        authorization.release_hold(self.stage,self.prod,self.request,confirmed_no_external_writes=True)
        path=self.prod.control/'publication-hold.json'
        path.symlink_to(self.root/'missing')
        with self.assertRaisesRegex(Refusal, 'publication hold'):
            require_no_publication_hold(self.prod)

    def test_health_failure_or_record_change_during_probe_refused(self):
        fresh=self.sign(self.prepare())
        self.prod.verify_public_health.side_effect=Refusal('probe failed')
        with self.assertRaisesRegex(Refusal,'probe failed'): self.verify(fresh)
        self.prod.verify_public_health.side_effect=lambda *_: save(self.prod.state_path,dict(self.record,phase='pending'))
        with self.assertRaises(Refusal): self.verify(fresh)


if __name__ == '__main__':
    unittest.main()
