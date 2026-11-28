# Security Policy

## Reporting a vulnerability

Do not publish an exploitable vulnerability in a public issue or pull request.

Use GitHub's **Report a vulnerability** / private vulnerability reporting feature in the repository Security tab when it is enabled. If private reporting is unavailable, contact the repository maintainers through a private GitHub channel and include:

- affected component and version/commit;
- prerequisites and impact;
- a minimal reproducible test case;
- suggested mitigation, if known.

Do not include live credentials, personal data, or production user content in reports.

## Supported security controls

- Changes are checked by the `CI` and `Security` workflows.
- Dependencies are locked where supported and reviewed by automated vulnerability scanners.
- GitHub Actions are pinned to full commit SHAs.
- Release artifacts include SHA-256 checksums; public repositories also receive GitHub artifact provenance attestations.
- Android release APKs are signed using a release keystore supplied through the `android-signing` GitHub Environment.

## Credential handling

- Never commit `.env`, Firebase service-account JSON, signing keystores, private keys, or production API tokens.
- `android/app/google-services.json` is Firebase client configuration and contains a client API key. It is not a substitute for a service-account credential. Restrict that key to the expected Android application and required APIs in Google Cloud.
- `GIPHY_API_KEY` is optional and must be supplied through the server environment. Without it, the server returns curated fallback GIFs.
- If a credential has ever been committed, removing it from the current tree does not revoke it or remove it from Git history. Revoke/rotate it at its provider.
