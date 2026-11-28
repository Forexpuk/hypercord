import tempfile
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

    def test_invalid_or_missing_severity_is_ignored(self):
        self.assertEqual(findings_from_sarif(make_sarif("not-a-number")), [])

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
