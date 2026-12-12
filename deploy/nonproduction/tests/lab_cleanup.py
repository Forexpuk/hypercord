"""Best-effort cleanup of resources created by disposable Docker labs."""
import sys


def cleanup_lab(actions, *, primary_error=None):
    failures = []
    for label, action in actions:
        try:
            action()
        except Exception as exc:
            failures.append((label, exc))
            print(f"Lab cleanup failed: {label}: {type(exc).__name__}", file=sys.stderr)
    if failures and primary_error is None:
        labels = ", ".join(label for label, _ in failures)
        raise RuntimeError(f"Lab cleanup failed: {labels}") from failures[0][1]
