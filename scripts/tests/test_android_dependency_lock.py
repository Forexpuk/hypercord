from __future__ import annotations

import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
LOCKFILE = ROOT / "android" / "app" / "gradle.lockfile"


class AndroidDependencyLockTests(unittest.TestCase):
    def test_agp_navigation_runtime_stdlib_variants_remain_locked(self) -> None:
        """AGP 9.5 resolves stdlib-common from runtime variants during navigation processing.

        Gradle's dependency report emits this module as a constraint, so a normal
        --write-locks run or a Dependabot lockfile refresh can silently drop the
        runtime configurations while leaving the lint configurations in place.
        """
        lines = LOCKFILE.read_text(encoding="utf-8").splitlines()
        matches = [
            line
            for line in lines
            if line.startswith("org.jetbrains.kotlin:kotlin-stdlib-common:")
        ]

        self.assertEqual(
            len(matches),
            1,
            "gradle.lockfile must contain exactly one kotlin-stdlib-common entry",
        )
        locked_configurations = set(matches[0].split("=", maxsplit=1)[1].split(","))
        required_configurations = {
            "debugLintChecksClasspath",
            "debugRuntimeClasspath",
            "debugUnitTestLintChecksClasspath",
            "debugUnitTestRuntimeClasspath",
            "releaseLintChecksClasspath",
            "releaseRuntimeClasspath",
        }
        missing = sorted(required_configurations - locked_configurations)
        self.assertFalse(
            missing,
            "AGP 9.5 requires kotlin-stdlib-common locked for these configurations: "
            + ", ".join(missing),
        )


if __name__ == "__main__":
    unittest.main()
