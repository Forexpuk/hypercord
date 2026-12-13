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
                # Old attempt-qualified artifacts lack required source custody.
                self.assertEqual(main([str(root),'--require-codeql-set','--release-attempt','2']),2)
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

    def test_release_reports_require_exact_source_workflow_attempt_and_bytes(self):
        import hashlib
        from scripts.check_sarif_security import CODEQL_REPORTS, require_codeql_set
        source, tree, workflow, workflow_tree = ('a'*40, 'b'*40, 'c'*40, 'd'*40)
        identity = dict(source_sha=source, source_tree=tree, workflow_sha=workflow,
                        workflow_tree=workflow_tree, run_id='123', attempt='2')
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            for lang,name in CODEQL_REPORTS.items():
                doc=make_sarif('6.0', []); run=doc['runs'][0]
                run['tool']['driver']['name']='CodeQL'
                run['automationDetails']={'id':f'/language:{lang}/'}
                run['invocations']=[{'executionSuccessful':True}]
                folder=root/f'codeql-{lang}-sarif-attempt-2'; folder.mkdir()
                report=folder/name; report.write_text(json.dumps(doc))
                sidecar=dict(identity, schema=1, language=lang, report=name,
                             sha256=hashlib.sha256(report.read_bytes()).hexdigest())
                (folder/'source-identity.json').write_text(json.dumps(sidecar))
            def check(): return require_codeql_set(root, '2', release_identity=identity)
            self.assertEqual(len(check()),4)
            cli=[str(root),'--require-codeql-set','--release-attempt','2','--source-sha',source,
                 '--source-tree',tree,'--workflow-sha',workflow,'--workflow-tree',workflow_tree,'--run-id','123']
            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                self.assertEqual(main(cli),0)
                self.assertEqual(main(cli[:-2]),2)
                self.assertEqual(main(cli[:-1]+['124']),2)

            sidecar=root/'codeql-go-sarif-attempt-2/source-identity.json'
            good=sidecar.read_text()
            for key in ('source_sha','source_tree','workflow_sha','workflow_tree','run_id','attempt','language','report','sha256','schema'):
                with self.subTest(key=key):
                    value=json.loads(good); value[key]='wrong'; sidecar.write_text(json.dumps(value))
                    with self.assertRaises(ValueError): check()
            sidecar.write_text(good); sidecar.unlink()
            with self.assertRaises(ValueError): check()
            sidecar.write_text(good); report=sidecar.parent/'go.sarif'
            report.write_text(report.read_text()+' ')
            with self.assertRaises(ValueError): check()
            report.write_text(report.read_text()[:-1]); self.assertEqual(len(check()),4)
            stale=root/'codeql-go-sarif-attempt-1'; stale.mkdir()
            (stale/'go.sarif').write_bytes(report.read_bytes())
            with self.assertRaises(ValueError): check()
            (stale/'go.sarif').unlink(); stale.rmdir()
            value=json.loads(good); value['schema']=True; sidecar.write_text(json.dumps(value))
            with self.assertRaises(ValueError): check()
            sidecar.write_text(good[:-1]+', "schema": 1}')
            with self.assertRaises(ValueError): check()

    def test_exact_workflow_report_binding_step_refuses_wrong_checkout_and_extra_files(self):
        import os
        import subprocess
        import sys
        import textwrap
        workflow=(Path(__file__).resolve().parents[2]/'.github/workflows/security.yml').read_text()
        marker='      - name: Bind release SARIF to selected source and workflow attempt\n'
        blocks=workflow.split(marker)[1:]
        self.assertEqual(len(blocks),2)
        bodies=[textwrap.dedent(b.split('        run: |\n',1)[1].split('\n\n      - name:',1)[0]) for b in blocks]
        self.assertEqual(bodies[0],bodies[1])
        with tempfile.TemporaryDirectory() as directory:
            repo=Path(directory)
            def git(*args):
                return subprocess.check_output(['git',*args],cwd=repo,text=True,stderr=subprocess.DEVNULL).strip()
            git('init','-q'); (repo/'source').write_text('fixture'); git('add','source')
            git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','source')
            source=git('rev-parse','HEAD'); tree=git('rev-parse','HEAD^{tree}')
            git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','workflow')
            workflow_sha=git('rev-parse','HEAD'); git('checkout','--detach',source)
            out=repo/'sarif-results'; out.mkdir(); report=out/'go.sarif'; report.write_text(json.dumps(make_sarif('6.0', [])))
            base=dict(os.environ,SOURCE_SHA=source,SOURCE_TREE=tree,WORKFLOW_SHA=workflow_sha,WORKFLOW_TREE=tree,
                      GITHUB_SHA=workflow_sha,GITHUB_WORKFLOW_SHA=workflow_sha,GITHUB_RUN_ID='123',GITHUB_RUN_ATTEMPT='2',CODEQL_LANGUAGE='go')
            sidecar=out/'source-identity.json'
            def check(accepted=False,**changes):
                result=subprocess.run([sys.executable,'-c',bodies[0]],cwd=repo,env=dict(base,**changes),capture_output=True,text=True)
                self.assertEqual(result.returncode==0,accepted,result.stderr)
                self.assertEqual(sidecar.exists(),accepted)
                if accepted: sidecar.unlink()
            check(accepted=True)
            for field,value in (('SOURCE_SHA',workflow_sha),('SOURCE_TREE','a'*40),('WORKFLOW_SHA',source),
                                ('GITHUB_RUN_ATTEMPT','02'),('GITHUB_RUN_ID','invalid')):
                with self.subTest(field=field): check(**{field:value})
            (repo/'source').write_text('modified'); check(); git('restore','source')
            (out/'extra.sarif').write_text('fixture'); check(); (out/'extra.sarif').unlink()
            check(accepted=True)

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
