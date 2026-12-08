# Tamagotchi data-only widget package

Experimental local signed package for the bounded declarative widget Runtime.
Node.js 18+ and the sibling public SDK signing helper are sufficient to build
it. No Core imports, executable module code, network loader or embedded
publisher trust key.

Build the original offline reference data or the renderable variant:

```sh
node build.mjs > reference.json
node build.mjs --renderable > widget-presentation.json
```

The two existing artifact formats and deterministic drawing bytes are
unchanged. Neither raw drawing is an installable signed package.

## Build a signed package

From a checkout containing this package and the sibling SDK, supply your
own independently managed Ed25519 private key (PEM):

```sh
node package.mjs /path/to/ed25519-private-key.pem > tamagotchi.widget.json
```

The caller controls the signing key and its distribution. The builder does
not generate or enroll trust keys. Obtain the raw 32-byte public key from
an independently trusted source, encoded as 64 lowercase hex characters.
Use the Plugin Manager signed installer to select the JSON file, verify the
key, review the exact package identity and explicitly approve installation.
Enable the widget through the separate activation review; display and the
optional own-module information action require explicit temporary approval.
Do not distribute the private key.

The local package ID is `community.tamagotchi`, version 1.0.0. It requests
only `ui:rail` and `telemetry:read` for six bounded normalized presentation
facts. No server entrypoint, arbitrary action or raw host metrics are
available. The package is distinct from the legacy server
`builtin.tamagotchi` record. It does not replace or migrate that record,
its settings or the separately guarded legacy monitoring navigation.
The monitor remains available from its own control. The signed pet's
optional click opens its own information dialog only.

The compiled legacy pet artwork is retained only as a frozen test reference
outside the product source graph. The client cutover candidate no longer
automatically displays that pet; users must separately install and approve
the signed widget. Compact drawing, badge, bounce and reduced-motion behavior
are covered. Noncompact/scared legacy rendering and the old pet's direct
monitor action are not part of this package profile. No durable publisher
trust service or production release/signing policy is established.
