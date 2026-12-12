import tempfile
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path

from scripts.check_sarif_security import findings_from_sarif, main


def make_sarif(severity, results=None):
    return {
        "version": "2.1.0",
        "runs": [
            {
                "tool": {
                    "driver": {
                        "rules": [
                            {
                                "id": "test/rule",
                                "properties": {"security-severity": severity},
                            }
                        ]
                    }
                },
                "results": results if results is not None else [
                    {
                        "ruleId": "test/rule",
                        "message": {"text": "Unsafe input reaches a command."},
                        "locations": [
                            {
                                "physicalLocation": {
                                    "artifactLocation": {"uri": "src/main.go"},
                                    "region": {"startLine": 42},
                                }
                            }
                        ],
                    }
                ],
            }
        ],
    }


class SarifSecurityGateTests(unittest.TestCase):
    def test_high_finding_is_reported(self):
        findings = findings_from_sarif(make_sarif("7.5"))
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0].severity, 7.5)
        self.assertEqual(findings[0].location, "src/main.go:42")

    def test_codeql_extension_rule_is_resolved(self):
        doc = make_sarif('7.8')
        run = doc['runs'][0]
        driver = run['tool']['driver']
        run['tool']['extensions'] = [{'rules': []}, {'rules': driver.pop('rules')}]
        run['results'][0]['rule'] = {'id': 'test/rule', 'index': 0, 'toolComponent': {'index': 1}}
        self.assertEqual(len(findings_from_sarif(doc)), 1)

    def test_conflicting_or_unresolvable_rule_metadata_is_refused(self):
        for ref in ({'id':'different','index':0,'toolComponent':{'index':1}},
                    {'id':'test/rule','index':1,'toolComponent':{'index':1}},
                    {'id':'test/rule','index':0,'toolComponent':{'index':9}}):
            with self.subTest(ref=ref):
                doc=make_sarif('7.8'); run=doc['runs'][0]
                run['tool']['extensions']=[{}, {'rules':run['tool']['driver'].pop('rules')}]
                run['results'][0]['rule']=ref
                with self.assertRaises(ValueError):
                    findings_from_sarif(doc)
        doc=make_sarif('7.8'); doc['runs'][0]['tool']['driver']['rules']=[]
        with self.assertRaises(ValueError):
            findings_from_sarif(doc)

    def test_required_codeql_set_refuses_incomplete_or_failed_reports(self):
        names={'go':'go.sarif','javascript-typescript':'javascript.sarif','java-kotlin':'java.sarif','csharp':'csharp.sarif'}
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            for lang, name in names.items():
                doc=make_sarif('6.0', []); run=doc['runs'][0]
                run['tool']['driver']['name']='CodeQL'
                run['automationDetails']={'id':f'/language:{lang}/'}
                run['invocations']=[{'executionSuccessful':True}]
                folder=root/f'codeql-{lang}-sarif'; folder.mkdir()
                (folder/name).write_text(json.dumps(doc))
            def check(expected):
                with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                    self.assertEqual(main([str(root),'--require-codeql-set']),expected)
            check(0)
            target=root/'codeql-go-sarif/go.sarif'; good=target.read_text(); target.unlink(); check(2)
            target.write_text(good); doc=json.loads(good); doc['runs'][0]['invocations'][0]['executionSuccessful']=False
            target.write_text(json.dumps(doc)); check(2)
            doc=json.loads(good); doc['runs'][0]['automationDetails']['id']='/language:csharp/'
            target.write_text(json.dumps(doc)); check(2)
            target.write_text(good); (target.parent/'extra.sarif').write_text(good); check(2)
            (target.parent/'extra.sarif').unlink(); check(0)
            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                self.assertEqual(main([str(root),'--require-codeql-set','--release-attempt','2']),2)
            for folder in list(root.iterdir()):
                folder.rename(folder.with_name(folder.name+'-attempt-2'))
            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                self.assertEqual(main([str(root),'--require-codeql-set','--release-attempt','2']),0)
                self.assertEqual(main([str(root),'--require-codeql-set','--release-attempt','1']),2)
                self.assertEqual(main([str(root),'--require-codeql-set','--release-attempt','02']),2)
            stale=root/'codeql-go-sarif-attempt-1'; stale.mkdir()
            (stale/'go.sarif').write_text(good)
            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                self.assertEqual(main([str(root),'--require-codeql-set','--release-attempt','2']),2)

    def test_workflow_uses_exact_language_set_and_attempt_scope(self):
        root=Path(__file__).resolve().parents[2]
        workflow=(root/'.github/workflows/security.yml').read_text()
        for name in ('codeql','codeql-windows'):
            job=workflow.split('  '+name+':\n',1)[1].split('\n  codeql-',1)[0]
            self.assertIn('sarif-attempt-{',job)
            self.assertIn('github.run_attempt',job)
        gate=workflow.split('  codeql-gate:\n',1)[1].split('  security-gate:\n',1)[0]
        self.assertIn("format('codeql-*-sarif-attempt-{0}', github.run_attempt)",gate)
        self.assertIn("|| 'codeql-*-sarif'",gate)
        self.assertIn('digest-mismatch: error',gate)
        self.assertIn('args+=(--release-attempt "$GITHUB_RUN_ATTEMPT")',gate)
        self.assertIn('--require-codeql-set --summary-only',gate)

    def test_summary_only_retains_failure_without_logging_finding_details(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'finding.sarif'
            path.write_text(json.dumps(make_sarif('8.0')))
            output=StringIO()
            with redirect_stdout(output):
                self.assertEqual(main([str(path),'--summary-only']),1)
            self.assertIn('1 High/Critical finding',output.getvalue())
            self.assertNotIn('src/main.go',output.getvalue())
            self.assertNotIn('Unsafe input',output.getvalue())

    def test_duplicate_json_and_empty_results_metadata_are_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'report.sarif'
            for payload in ('{"version":"2.1.0","runs":[],"runs":[]}', json.dumps({'version':'2.1.0','runs':[]}), json.dumps({'version':'2.1.0','runs':[{'tool':{'driver':{}}}]})):
                with self.subTest(payload=payload):
                    path.write_text(payload)
                    with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                        self.assertEqual(main([str(path)]),2)

    def test_medium_finding_is_below_default_threshold(self):
        self.assertEqual(findings_from_sarif(make_sarif("6.9")), [])

    def test_rule_index_is_supported_when_rule_id_is_omitted(self):
        result = {
            "ruleIndex": 0,
            "message": {"text": "Critical finding"},
        }
        findings = findings_from_sarif(make_sarif("9.1", [result]))
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0].rule_id, "test/rule")

    def test_invalid_security_severity_is_refused_and_nonsecurity_rules_are_ignored(self):
        for severity in ('not-a-number', 'NaN', 'Infinity', -1, 11, True, None):
            with self.subTest(severity=severity), self.assertRaises(ValueError):
                findings_from_sarif(make_sarif(severity))
        doc = make_sarif('7.8')
        props = doc['runs'][0]['tool']['driver']['rules'][0]['properties']
        props.pop('security-severity')
        self.assertEqual(findings_from_sarif(doc), [])
        props['tags'] = ['security']
        with self.assertRaises(ValueError):
            findings_from_sarif(doc)

    def test_cli_fails_for_high_finding_and_passes_for_medium(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            high = root / "high.sarif"
            high.write_text(__import__("json").dumps(make_sarif("8.0")), encoding="utf-8")
            output = StringIO()
            with redirect_stdout(output):
                self.assertEqual(main([str(high)]), 1)
            self.assertIn("1 High/Critical finding", output.getvalue())

            high.write_text(__import__("json").dumps(make_sarif("5.0")), encoding="utf-8")
            output = StringIO()
            with redirect_stdout(output):
                self.assertEqual(main([str(high)]), 0)
            self.assertIn("security gate passed", output.getvalue())

    def test_cli_fails_when_no_sarif_is_present(self):
        with tempfile.TemporaryDirectory() as directory:
            errors = StringIO()
            with redirect_stderr(errors):
                self.assertEqual(main([directory]), 2)
            self.assertIn("no SARIF files found", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
