"""Restricted publication observation request and runner contract."""
import importlib.util
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from candidate_evidence import Invalid
from rollout import Refusal
from test_candidate_evidence import candidate, digest
from test_release_publication import record_for
from verify_publication_host import make_request, verify_receipt, verify_host
from deploy_candidate import ssh_command

spec = importlib.util.spec_from_file_location('remote_publication', ROOT / 'remote-publication.py')
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class PublicationGatewayTests(unittest.TestCase):
    def setUp(self):
        self.record = record_for(candidate(), digest('f'))
        self.env = {'GITHUB_REPOSITORY': 'Forexpuk/hypercord', 'GITHUB_REF': 'refs/heads/main',
                    'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_WORKFLOW_REF': 'Forexpuk/hypercord/.github/workflows/release-publication.yml@refs/heads/main',
                    'GITHUB_SHA': 'a'*40, 'GITHUB_WORKFLOW_SHA': 'a'*40, 'GITHUB_RUN_ID': '999', 'GITHUB_RUN_ATTEMPT': '2',
                    'PUBLICATION_APPROVAL_SHA256': digest('a'), 'PUBLICATION_SSH_HOST': 'example.invalid',
                    'PUBLICATION_SSH_KEY': 'synthetic', 'PUBLICATION_SSH_KNOWN_HOSTS': 'synthetic'}
        self.request = make_request(self.record, 'clients', self.env)
        self.receipt = {k:v for k,v in self.request['request'].items() if k != 'schema'}
        self.receipt['schema'] = 1

    def read(self, obj):
        return gateway.read_request(io.BytesIO(json.dumps(obj).encode()))

    def test_exact_request_and_receipt(self):
        self.assertEqual(self.read(self.request), self.request)
        verify_receipt(self.receipt, self.request)
        with patch('verify_publication_host.ssh_exchange', return_value=self.receipt) as exchange:
            verify_host(self.record, 'clients', self.env)
            self.assertEqual(exchange.call_args.args[0], 'publication')
            self.assertEqual(exchange.call_args.args[1], self.request)
        for change in ({'purpose':'image-aliases'}, {'publication_run_attempt':3}, {'schema':True}, {'private':'unexpected'}):
            with self.subTest(change=change), self.assertRaises(Invalid):
                verify_receipt(dict(self.receipt, **change), self.request)

    def test_receipt_requires_exact_json_scalar_types(self):
        import copy
        for path in (('publication_run_attempt',), ('publication_run_id',),
                     ('publication','promotion_run_id'), ('publication','schema'),
                     ('publication','candidate','run_attempt')):
            with self.subTest(path=path):
                receipt=copy.deepcopy(self.receipt)
                parent=receipt
                for key in path[:-1]:
                    parent=parent[key]
                key=path[-1]
                parent[key]=float(parent[key])
                with self.assertRaises(Invalid):
                    verify_receipt(receipt,self.request)
        receipt=copy.deepcopy(self.receipt)
        receipt['publication']['schema']=True
        with self.assertRaises(Invalid):
            verify_receipt(receipt,self.request)

    def test_refuses_wrong_context_and_request(self):
        for field,value in [('GITHUB_WORKFLOW_SHA','b'*40), ('GITHUB_EVENT_NAME','push'), ('GITHUB_WORKFLOW_REF','other'),
                            ('GITHUB_REF','refs/heads/feature'), ('GITHUB_REPOSITORY','other/repo'), ('PUBLICATION_APPROVAL_SHA256','')]:
            with self.subTest(field=field), self.assertRaises((Invalid, Refusal)):
                make_request(self.record,'clients',dict(self.env, **{field:value}))
        for obj in (dict(self.request, approval_sha256='bad'), dict(self.request, shell='id'),
                    dict(self.request, request=dict(self.request['request'], purpose='promote'))):
            with self.assertRaises((Invalid, Refusal, gateway.Denied)):
                self.read(obj)
        for data in (b'', b' '*4097, b'{"request":{},"request":{}}'):
            with self.assertRaises((Invalid, Refusal, gateway.Denied)):
                gateway.read_request(io.BytesIO(data))

    def test_distinct_ssh_identity_and_fixed_command(self):
        cmd = ssh_command('example.invalid','publication','/tmp/key','/tmp/hosts')
        self.assertEqual(cmd[-2:], ['hypercord-publication-verify@example.invalid','verify-publication'])
        self.assertIn('StrictHostKeyChecking=yes',cmd)
        self.assertIn('IdentityAgent=none',cmd)
        self.assertIn('ClearAllForwardings=yes',cmd)

    def test_workflow_requires_observation_before_both_writes(self):
        workflow=(ROOT.parents[1]/'.github/workflows/release-publication.yml').read_text()
        for name,write,purpose in [('publish-image-aliases','bash deploy/nonproduction/publish-image-aliases.sh','image-aliases'),
                                   ('publish-clients','python3 deploy/nonproduction/publish_release.py "$RUNNER_TEMP/bundle.json"','clients')]:
            body=workflow.split('  '+name+':\n',1)[1]
            if name=='publish-image-aliases': body=body.split('  publish-clients:',1)[0]
            marker='python3 deploy/nonproduction/verify_publication_host.py '+purpose
            self.assertLess(body.index(marker),body.index(write))
            self.assertIn('PUBLICATION_SSH_KEY: ${{ secrets.PUBLICATION_SSH_KEY }}',body)
        self.assertNotIn('PROD_PROMOTION_SSH_KEY',workflow)
