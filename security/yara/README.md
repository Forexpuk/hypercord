# HyperCord YARA-X rules

These first-party rules are deliberately small and conservative. They provide a
working malware-pattern gate and a deterministic EICAR self-test; they are not a
replacement for endpoint protection or a maintained commercial threat-intel feed.

- `EICAR_Test_Signature` is a pipeline self-test only. The test payload is
  generated in a temporary directory and is never committed or packaged.
- `PHP_Generic_Webshell_Obfuscation` requires PHP execution, base64 decoding,
  and request-controlled input together. It is a heuristic, not proof of malware.
- `Shell_Reverse_Shell_Command_Combination` requires four common reverse-shell
  primitives in one file. It is also heuristic.

Every production detection must be triaged before blocking releases. Add rules
only with provenance, license compatibility, test fixtures, and documented
false-positive expectations. Do not copy rules from third-party feeds without
checking their current license and external-variable requirements.

CI pins the official YARA-X release archive and verifies its SHA-256 before use.
The same rules scan source files and the extracted root filesystem of the
built Linux server image. Release artifacts are scanned again before publishing.

## Optional VirusTotal reputation lookup

The release workflow can query VirusTotal by SHA-256 without uploading artifacts.
To enable it, set the repository variable `VT_REPUTATION_SCAN_ENABLED` to
`true` and add `VT_API_KEY` to the protected `release-management`
GitHub Environment. The key is written to a mode-`0600` temporary curl
configuration and removed when the step exits.

A missing hash record (HTTP 404) is reported as unknown; the artifact is not
uploaded. Malicious or suspicious detections and API/schema errors fail the
release gate. Review the report and resolve the finding before retrying the
release. This reputation lookup complements, but does not replace, YARA-X,
CodeQL, dependency scanning, or DAST.
