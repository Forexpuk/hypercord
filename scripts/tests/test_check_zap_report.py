from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "check_zap_report.py"
SPEC = importlib.util.spec_from_file_location("check_zap_report", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ZapReportTests(unittest.TestCase):
    def test_high_risk_alerts_fail(self) -> None:
        report = {"site": [{"alerts": [{"riskcode": "3", "alert": "SQL Injection", "pluginid": "40018"}]}]}
        self.assertEqual(len(MODULE.high_risk_alerts(report)), 1)

    def test_medium_and_low_alerts_remain_reviewable(self) -> None:
        report = {"site": [{"alerts": [{"riskcode": "2"}, {"riskcode": "1"}, {"riskcode": "0"}]}]}
        self.assertEqual(MODULE.high_risk_alerts(report), [])

    def test_invalid_schema_rejected(self) -> None:
        with self.assertRaises(ValueError):
            MODULE.high_risk_alerts({"alerts": []})

    def test_empty_site_list_and_missing_alerts_are_rejected(self) -> None:
        for report in ({"site": []}, {"site": [{}]}):
            with self.subTest(report=report):
                with self.assertRaises(ValueError):
                    MODULE.high_risk_alerts(report)

    def test_missing_or_invalid_risk_code_is_rejected(self) -> None:
        for alert in ({"alert": "Unknown"}, {"riskcode": "4"}, {"riskcode": None}, {"riskcode": True}):
            with self.subTest(alert=alert):
                with self.assertRaises(ValueError):
                    MODULE.high_risk_alerts({"site": [{"alerts": [alert]}]})

    def test_report_file_gate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "zap.json"
            path.write_text(json.dumps({"site": [{"alerts": []}]}), encoding="utf-8")
            self.assertEqual(MODULE.high_risk_alerts(json.loads(path.read_text())), [])


if __name__ == "__main__":
    unittest.main()
