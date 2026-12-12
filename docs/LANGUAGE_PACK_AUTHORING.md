# HyperCord Language Pack Authoring Guide

HyperCord ships with embedded **English (`en`)** as the built-in fallback locale. Additional languages are installed at runtime by a server administrator as **data-only UTF-8 JSON language packs** — no client rebuild or source modification is required.

## 1. Schema (v1)

A language pack is a single UTF-8 JSON file (no BOM) with the following fields. Both the uploaded file and its canonical serialized UTF-8 representation must fit within 512 KiB (524,288 bytes). The validator checks both sizes; locale normalization and JSON escaping can change the serialized size.

```json
{
  "schema_version": 1,
  "package_id": "org.example.hypercord.ja",
  "version": "1.0.0",
  "locale": "ja",
  "display_name": "日本語",
  "direction": "ltr",
  "core_schema_version": 1,
  "local_origin": true,
  "messages": {
    "settings.shell.title": "設定",
    "call.scope.sfu": "Go-SFU · {count} 人"
  }
}
```

### Field Rules

- `schema_version`: Must be `1`.
- `core_schema_version`: Must be `1` (matching the server's Core catalog schema).
- `package_id`: Lowercase identifier matching `^[a-z0-9][a-z0-9._-]{1,95}$`.
- `version`: Semantic version `MAJOR.MINOR.PATCH`.
- `locale`: Restricted BCP 47 tag (`language[-Script][-Region]`, e.g. `ja`, `de`, `zh-Hans`, `pt-BR`). Cannot be `en`.
- `display_name`: Autonym shown in the language selector (1–64 Unicode code points, no control or bidi override characters).
- `direction`: Either `"ltr"` or `"rtl"`.
- `local_origin` / `publisher`: Either set `"local_origin": true` (with no `publisher`) for locally authored packs, or declare a publisher for offline authoring validation. Server admission currently supports only explicitly approved local-origin packs; publisher-signed admission requires integration with a verified signing mechanism.
- `messages`: Non-empty map of stable message keys to translated strings (at most 5,000 keys; each value up to 2,048 code points).
  - Duplicate JSON keys and unknown top-level fields are rejected.
  - Placeholders (`{name}`, `{count}`, etc.) must match the exact multiset of placeholders in the English reference message.
  - Missing keys automatically fall back to embedded English (`en`) per key.

## 2. Local Validation CLI

Validate a language pack locally before uploading it to a server. By default, the CLI automatically loads the repository's authoritative Core English reference catalog (`server/internal/localization/core_reference_en.json`, shared with the Go server admission handler) to enforce unknown-key rejection, placeholder multiset parity, and coverage reporting:

```bash
cd web
npm run localization:validate-pack -- scripts/localization/examples/example-ja.pack.json
```

For machine-readable output (including the canonical SHA-256 digest and coverage percentage):

```bash
npm run localization:validate-pack -- path/to/pack.json --json
```

Optional flags:
- `--reference <path>`: Validate against an explicit reference catalog JSON file instead of the default Core English reference.
- `--no-reference`: Run structural/schema validation only without checking key membership or placeholder parity against a reference catalog.

## 3. Server Installation & Rollback (Admin)

> **Acceptance boundary:** a successful local CLI run validates the package against the checked-in Core reference and computes its canonical digest. It does not prove that a target server accepted the upload, that the pack became the selected server default, or that a real client rendered it. Treat server admission and client install/activation as separate integration and release gates.

1. Until the Settings → Language panel is wired into the settings dialog, use the administrator API. Preview the JSON with `POST /api/admin/localization/packs/preview`. Review the returned metadata, full canonical digest and inventory revision. Preview does not install a pack.
2. Submit the same local-origin pack to `POST /api/admin/localization/packs` with explicit `approve_local_origin: true`, the reviewed `expected_digest` and `expected_revision`. Unverified publisher claims are not accepted.
3. To update an installed locale, check **Replace existing pack** (`replace: true`) and supply the current `expected_revision` to prevent stale overwrites.
4. To roll back or remove a pack, call `DELETE /api/admin/localization/packs/{locale}?expected_revision=<rev>`. If the removed pack was the server default, the server atomically resets the default to `en`, and users whose preference pointed to the removed locale fall back cleanly while retaining their dormant preference if the pack is later reinstalled.
