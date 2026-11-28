# Authentication abuse protection

## Scope

This change adds request-volume limits, account-aware failure tracking, and step-up CAPTCHA for setup, registration, TOTP login, and signed-device login. It applies to the web client and native Flutter clients. It does not replace TOTP or device-key authentication.

## Rate limits

Limits are sliding-window, per source IP, and are enforced by the API server before credential verification:

| Operation | Limit |
|---|---:|
| First-admin setup | 3 requests / hour |
| Invite registration | 8 requests / hour |
| TOTP verification | 10 requests / 15 minutes |
| Login / signed login | 30 requests / 15 minutes |
| Pre-login key-bundle lookup | 40 requests / 15 minutes |
| Login challenge issuance | 10 / minute and 20 / 15 minutes |
| CAPTCHA challenge metadata | 10 / 5 minutes |
| CAPTCHA completion | 5 / 5 minutes |
| CAPTCHA status polling | 180 / 5 minutes |
| Global auth API ceiling | 600 requests / minute (status polling excluded; it has its own per-IP cap) |

The existing failed-authentication guard remains active: 5 failed attempts per IP per minute and a global ceiling of 120 failures per minute. Responses include `Retry-After`.

Step-up CAPTCHA is triggered by either three failures from the same IP within one minute or three failures for the same normalized, hashed account identifier across source IPs within 15 minutes. This does **not** hard-lock an account: a successful authentication clears that account's failure history. That avoids letting an attacker permanently lock out a victim merely by submitting bad credentials.

Counters are bounded and currently in process memory. They reset on server restart. The current deployment is a single API instance; if the service is scaled horizontally, move rate-limit and challenge state to a shared store before adding replicas.

## Cloudflare Turnstile

Turnstile Managed is the selected provider. The Cloudflare Free plan currently includes up to 20 widgets, 10 hostnames per widget, and unlimited challenges/verification requests. Turnstile can be used independently without routing the domain through Cloudflare. No paid Google Cloud or CAPTCHA Enterprise service is required. See [Cloudflare Turnstile plans](https://developers.cloudflare.com/turnstile/plans/) and [deployment overview](https://developers.cloudflare.com/turnstile/).

The CAPTCHA is only requested after suspicious failures. The browser/native client opens the same-origin `/captcha#<opaque-id>` page. The page obtains the public site key and server-selected action, loads Turnstile, and submits the token directly to the API. The API verifies it against Cloudflare Siteverify. The raw Turnstile token is never returned to the client application or logged by HyperCord.

On success, the API issues a random, single-use grant bound to:

- source IP;
- normalized account identifier;
- device ID;
- operation (`setup`, `register`, `verify_totp`, or `login`);
- five-minute expiry.

The client polls the challenge status endpoint and retries the original request with that grant. The grant is consumed once. Cloudflare's Siteverify response must indicate success, the expected action, and a hostname present in the configured allowlist. The server-side HTTP client refuses redirects away from `challenges.cloudflare.com`.

### Activation

The feature is deliberately disabled until the server owner creates a free Turnstile widget and supplies its credentials. Rate limits remain active without CAPTCHA keys. Partial configuration fails closed when a CAPTCHA challenge is required.

Set these server environment variables in the existing `.env` file:

```dotenv
TURNSTILE_SITE_KEY=<public-site-key>
TURNSTILE_SECRET_KEY=<server-secret-key>
TURNSTILE_HOSTNAMES=chat.example.com
```

List every exact public hostname served by the widget. Do not commit the secret key. The public site key is safe to expose in the CAPTCHA page.

### Verification coverage

- API tests cover step-up issuance, challenge metadata, Siteverify success, action and hostname rejection, misconfiguration, grant binding, single-use consumption, and expiry semantics.
- Auth manager tests cover per-IP/action request limits, cross-IP account failure tracking, and account recovery after successful authentication.
- Web production build emits the static `captcha.html` page.
- Flutter uses the system browser on Windows/Android and polls the API for the one-time grant.
- A live Cloudflare challenge cannot be exercised until the owner configures a real widget. Siteverify is tested against a local HTTP test server; no live token or secret is used in tests.

## OAuth / external identity providers

Do not add social login as a replacement for password + TOTP + device-key authentication. If external identity providers become a product requirement, implement OpenID Connect (OIDC) as an optional account-linking layer using Authorization Code + PKCE S256, `state`, `nonce`, strict issuer/audience/signature/expiry validation, and immutable internal user IDs. Never use email as the account's primary key. Keep TOTP and an independent recovery method available when a provider is unlinked or unavailable.

As of 2026-11-28, the latest IETF OAuth 2.1 document is `draft-ietf-oauth-v2-1-17`, published 2026-10-30. It is still an Internet-Draft, not a published RFC. Track the [IETF draft history](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/history/) for changes. Use the current [OAuth 2.0 Security Best Current Practice (RFC 9700)](https://www.rfc-editor.org/rfc/rfc9700.html) and [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) as the normative implementation baseline rather than depending on a draft version.

If external login is later approved, identify an external identity by the immutable `(issuer, subject)` pair, not by email. Require an already-authenticated HyperCord session before linking an additional provider; do not silently merge accounts because two providers return the same email address.

## Local verification — 2026-11-28

- Go `vet ./...` and `go test -race ./...`: pass across all 10 packages.
- API tests cover rate-limit responses, registration/setup/TOTP step-up, Siteverify success, wrong action, unlisted hostname, partial configuration, single-use grant binding, and static CAPTCHA page serving.
- Auth tests cover per-IP/action limits, cross-IP account failures, clearing account failures after successful authentication, grant binding, single use, and expiry.
- Web TypeScript, 11 tests, production static export: pass; `npm audit --audit-level=high`: 0 vulnerabilities.
- Flutter analysis: no errors/warnings under `--no-fatal-infos`; 11 existing informational deprecation lints. Flutter tests: 3/3. Flutter Web release build: pass.
- Production Docker image build and container smoke: `/healthz` and `/captcha` both served successfully. Trivy image scan: 0 CRITICAL/HIGH findings.
- `govulncheck`: no Go vulnerabilities. Trivy source scan: 0 CRITICAL/HIGH vulnerabilities and 0 Dockerfile misconfigurations. Gitleaks, Actionlint, and ShellCheck: pass.

**Not yet verified:** live Cloudflare Siteverify with a real widget/token (requires owner-provided free Turnstile keys); native Windows and Android runtime builds (Windows cannot be executed on this Linux host; Android SDK platform/build-tools are not installed). No production server or environment variables were changed.
