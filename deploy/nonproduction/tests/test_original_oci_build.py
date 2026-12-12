"""Original OCI attempt custody, independent of the current acceptance run."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import candidate_evidence as evidence

WORKFLOW_SHA = 'b' * 40
INVOCATION = 'https://github.com/Forexpuk/hypercord/actions/runs/123/attempts/2'
RUN_PATH = 'actions/runs/123/attempts/2'
JOBS_PATH = RUN_PATH + '/jobs?per_page=100'
STEPS = (
    'Verify candidate index and platform source identity',
    'Record source binding for newly built OCI candidate',
    'Attest only newly built immutable OCI candidate',
    'Attest source binding only for newly built immutable OCI candidate',
    'Verify trusted OCI build provenance including reuse',
    'Scan both published image platforms by immutable digest',
    'Publish verified reusable candidate tag after security scans',
)


class OriginalOCIBuildTests(unittest.TestCase):
    def setUp(self):
        repo = {'full_name': evidence.REPO, 'id': 100}
        self.run = {'id': 123, 'run_attempt': 2, 'head_sha': WORKFLOW_SHA,
                    'repository': repo, 'head_repository': dict(repo),
                    'head_branch': 'main', 'path': evidence.WORKFLOW,
                    'event': 'workflow_dispatch', 'status': 'completed', 'conclusion': 'failure'}
        self.job = {'name': 'Container / Publish and attest verified immutable OCI candidate',
                    'run_id': 123, 'run_attempt': 2, 'head_sha': WORKFLOW_SHA,
                    'status': 'completed', 'conclusion': 'failure',
                    'steps': [{'name': name, 'status': 'completed', 'conclusion': 'success'} for name in STEPS]}
        self.calls = []

    def api(self, path):
        self.calls.append(path)
        if path == RUN_PATH:
            return copy.deepcopy(self.run)
        if path == JOBS_PATH:
            return {'total_count': 1, 'jobs': [copy.deepcopy(self.job)]}
        raise AssertionError(path)

    def verify(self, invocation=INVOCATION, api=None):
        return evidence.original_oci_workflow(invocation, api=api or self.api)

    def test_exact_original_attempt_not_latest_and_later_failure_allowed(self):
        self.assertEqual(self.verify(), WORKFLOW_SHA)
        self.assertEqual(self.calls, [RUN_PATH, JOBS_PATH])
        # Workflow identity is read from the original run, not inferred from a selected source.
        self.run['head_sha'] = self.job['head_sha'] = 'c' * 40
        self.assertEqual(self.verify(), 'c' * 40)
        self.run['head_sha'] = self.job['head_sha'] = WORKFLOW_SHA
        self.run['conclusion'] = 'cancelled'
        self.job['conclusion'] = 'cancelled'
        self.assertEqual(self.verify(), WORKFLOW_SHA)
        self.job['name'] = 'Container / Build isolated immutable GHCR candidate'
        self.assertEqual(self.verify(), WORKFLOW_SHA)

    def test_untrusted_or_changed_run_refused(self):
        for field, value in (('id', 124), ('id', 123.0), ('run_attempt', 3), ('run_attempt', 2.0), ('head_sha', 'c'*40),
                             ('head_branch', 'feature/test'), ('path', '.github/workflows/ci.yml'),
                             ('event', 'push'), ('status', 'in_progress'), ('conclusion', None),
                             ('repository', {'full_name': 'other/repo', 'id': 100}),
                             ('head_repository', {'full_name': evidence.REPO, 'id': 101})):
            with self.subTest(field=field):
                original = self.run[field]
                self.run[field] = value
                with self.assertRaises(evidence.Invalid):
                    self.verify()
                self.run[field] = original
        for invocation in ('https://github.com/other/repo/actions/runs/123/attempts/2', INVOCATION+'\n', INVOCATION+'/'):
            with self.subTest(invocation=invocation):
                self.calls.clear()
                with self.assertRaises(evidence.Invalid):
                    self.verify(invocation)
                self.assertEqual(self.calls, [])

    def test_missing_skipped_failed_or_duplicate_fresh_steps_refused(self):
        original = copy.deepcopy(self.job['steps'])
        for index in range(len(original)):
            for outcome in ('failure', 'skipped', 'cancelled', None):
                with self.subTest(index=index, outcome=outcome):
                    self.job['steps'] = copy.deepcopy(original)
                    self.job['steps'][index]['conclusion'] = outcome
                    with self.assertRaises(evidence.Invalid):
                        self.verify()
            self.job['steps'] = original[:index] + original[index+1:]
            with self.assertRaises(evidence.Invalid):
                self.verify()
        self.job['steps'] = original + [original[0]]
        with self.assertRaises(evidence.Invalid):
            self.verify()

    def test_job_identity_and_complete_unique_job_list_required(self):
        for field, value in (('name', 'unrelated'), ('run_attempt', 1), ('run_attempt', 2.0), ('run_id', 124), ('run_id', 123.0),
                             ('head_sha', 'c'*40), ('status', 'in_progress'), ('conclusion', 'skipped')):
            with self.subTest(field=field):
                original = self.job[field]
                self.job[field] = value
                with self.assertRaises(evidence.Invalid):
                    self.verify()
                self.job[field] = original
        for data in ({'total_count': 2, 'jobs': [self.job]},
                     {'total_count': 2, 'jobs': [self.job, self.job]},
                     {'total_count': 0, 'jobs': []}):
            with self.subTest(data=data):
                with self.assertRaises(evidence.Invalid):
                    self.verify(api=lambda p: self.api(p) if p == RUN_PATH else data)


if __name__ == '__main__':
    unittest.main()
