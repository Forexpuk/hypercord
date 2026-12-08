# Signed widget presentation prototype

This is an experimental data-only package envelope, not an approved public
SDK, archive format, publisher registry, or production install mechanism.

The envelope is the exact compact ECMAScript JSON serialization, in order, of
`{format, manifest, presentation, signature}`. The format is
`hypercord.widget-package.prototype/1`. The two content fields are strings:
the exact compact normalized local client manifest and the exact pretty JSON
(prototype/2, two-space indentation and one final newline) produced by the
presentation builder. The signature is lowercase hexadecimal Ed25519 over
UTF-8 of `JSON.stringify([format, manifest, presentation])`.

The offline Node helper `signWidgetPackage(manifest, presentation, privateKey)`
accepts an Ed25519 private KeyObject. It does not normalize or validate the
input manifest, distribute keys, or grant trust. The trusted host supplies
the pinned raw 32-byte public key independently, as lowercase hex. The
verifier checks the signature with strict Ed25519 verification, exact
serialization, normalized manifest and bounded presentation; it rejects
duplicate/extra envelope fields, alternate encodings and invalid content.
Limits: 512 KiB envelope, 128 KiB per content string. There are no archive
entries, executable entrypoints or remote URLs in this envelope.

The experimental verified Runtime entrypoint requires a separately installed,
active, account-owned local widget with an exact matching stored manifest.
The owner policy receives the key fingerprint, manifest, presentation and
envelope digests and must independently approve each exact request. It must
signal trust/policy changes for immediate reactive revocation. A valid
signature alone confers no permission.

The original raw-data prototype entrypoints remain separate and are not an
authenticated package admission interface. No production trust root,
publisher identity enrollment, key rotation/revocation service, durable
installation identity, replay/rollback policy or package installation UI is
provided. Do not equate this experiment with an approved production
signature policy.
