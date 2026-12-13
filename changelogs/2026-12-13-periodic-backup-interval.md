# Periodic backup interval survives deployment replacement

The periodic maintenance admission previously read `periodic_backup.captured_at` only from the current deployment record. Successful rollouts replace that record, while the snapshot evidence remains in the contour's private `snapshots/` directory. A later maintenance run could therefore stop the same application before its configured minimum interval had elapsed.

The admission now derives the latest capture timestamp from the retained snapshot history for the selected contour. It validates each record's schema, snapshot ID, contour, phase and archive metadata, and fails closed on malformed or cross-contour evidence. A completed archive capture counts toward the interval even if the later same-container restart did not complete. The old deployment-record timestamp is retained as a fallback for installations without snapshot history.

Regression coverage reproduces the deployment-record replacement and verifies that the next snapshot is refused before observing or stopping the application. No deployment, backup schedule, production host or release was activated.
