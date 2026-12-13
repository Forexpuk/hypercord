"""The signed candidate image field is an OCI config digest, not a manifest ID."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rollout
import production_rollout


class ImageStoreContractTests(unittest.TestCase):
    def test_classic_store_is_admitted_and_ambiguous_store_refused(self):
        classic = {'driver': 'overlay2', 'status': [['Backing Filesystem', 'extfs'], ['Supports d_type', 'true']]}
        with patch.object(rollout, 'docker', return_value=json.dumps(classic)) as docker:
            rollout.require_config_digest_store()
            docker.assert_called_once_with('info', '--format', '{"driver":{{json .Driver}},"status":{{json .DriverStatus}}}', timeout=10)
        for value in (
            {'driver': 'overlayfs', 'status': [['driver-type', 'io.containerd.snapshotter.v1']]},
            {'driver': 'overlay2', 'status': [['driver-type', 'io.containerd.snapshotter.v1']]},
            {'driver': 'vfs', 'status': classic['status']},
            {'driver': 'overlay2', 'status': None},
            {'driver': 'overlay2', 'status': []},
            {'driver': 'overlay2', 'status': [['Backing Filesystem', 'extfs'], ['Backing Filesystem', 'extfs']]},
            {'driver': 'overlay2', 'status': ['invalid']},
            {'driver': 'overlay2', 'status': [[True, 'extfs']]},
        ):
            with self.subTest(value=value), patch.object(rollout, 'docker', return_value=json.dumps(value)), self.assertRaises(rollout.Refusal):
                rollout.require_config_digest_store()
        for raw in ('', 'null', '{"driver":"overlayfs","driver":"overlay2","status":[["Backing Filesystem","extfs"]]}'):
            with self.subTest(raw=raw), patch.object(rollout, 'docker', return_value=raw), self.assertRaises(rollout.Refusal):
                rollout.require_config_digest_store()
        with patch.object(rollout, 'docker', side_effect=rollout.Refusal('daemon unavailable')), self.assertRaises(rollout.Refusal):
            rollout.require_config_digest_store()

    def test_unsupported_store_refuses_before_target_access(self):
        target = rollout.Target('stage', Path('/not-an-actual-target'), 'hypercord-stage', 'a'*64, '0.5', '256m')
        prod = production_rollout.Production(Path('/not-an-actual-control'), Path('/not-an-actual-target'), 'hypercord', 'a'*64, 'sha256:'+'b'*64)
        with patch.object(rollout, 'require_config_digest_store', side_effect=rollout.Refusal('Unsupported Docker image store')), patch.object(rollout, 'owned') as owned:
            with self.assertRaisesRegex(rollout.Refusal, 'Unsupported Docker image store'):
                target.validate()
            owned.assert_not_called()
        with patch.object(production_rollout, 'require_config_digest_store', side_effect=rollout.Refusal('Unsupported Docker image store')), patch.object(production_rollout, 'owned') as owned:
            with self.assertRaisesRegex(rollout.Refusal, 'Unsupported Docker image store'):
                prod.validate()
            owned.assert_not_called()
