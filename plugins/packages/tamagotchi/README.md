# Tamagotchi compact presentation prototype

This is an offline, data-only build candidate, not an installable manifest or a public plugin SDK. Build with Node.js 18+:

```sh
node build.mjs > widget-presentation.json
```

The build has no dependencies or imports from Core. Its deterministic JSON contains ordered finite selectors and fifteen compact pet drawing frames. It does not contain executable script, URLs, external resources, event handlers, arbitrary action targets, or raw SVG markup. A test-only reference projection compares the generated frame artwork and state flags with the currently shipped compact pet.

The proposed normalized input facts are connection state, latency, elapsed idle time (zero when no last message is known), aggregate high load, availability of a server version, and update comparison. The host would have to broker and authorize those facts separately. The artifact does not grant access to telemetry, implement a broker, or specify an approved runtime action contract.

The existing scared/noncompact legacy presentation, dynamic tooltip, monitor modal, styles and actual runtime integration are outside this prototype. The current compiled component remains authoritative until the generic renderer, bounded input schema, package identity and migration are separately reviewed and tested. Do not install this JSON as a plugin or enable an arbitrary SVG/HTML renderer to consume it.
