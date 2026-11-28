"""Regression tests for executable bits required by CI and deployment."""

from __future__ import annotations

import os
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
REQUIRED_EXECUTABLES = (
    "android/gradlew",
    "deploy/remote-deploy.sh",
)


class RepositoryFileModeTests(unittest.TestCase):
    def test_required_entrypoints_are_executable_in_git_and_worktree(self) -> None:
        result = subprocess.run(
            ["git", "ls-files", "--stage", "--", *REQUIRED_EXECUTABLES],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        tracked_modes: dict[str, str] = {}
        for line in result.stdout.splitlines():
            metadata, path = line.split("\t", maxsplit=1)
            mode, _object_id, stage = metadata.split()
            self.assertEqual(stage, "0", f"{path} has an unmerged index entry")
            tracked_modes[path] = mode

        for relative_path in REQUIRED_EXECUTABLES:
            with self.subTest(path=relative_path):
                self.assertEqual(
                    tracked_modes.get(relative_path),
                    "100755",
                    f"{relative_path} must be committed with executable mode 100755",
                )
                self.assertTrue(
                    os.access(ROOT / relative_path, os.X_OK),
                    f"{relative_path} must be executable in the checked-out worktree",
                )


if __name__ == "__main__":
    unittest.main()
