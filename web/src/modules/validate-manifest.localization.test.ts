import { describe, expect, it } from "vitest";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import { validateClientPluginManifest } from "./validate-manifest";

const BASE_MANIFEST = {
  id: "community.sample",
  name: "Sample",
  version: "1.0.0",
  kind: "client",
  api_version: "2.0",
  entrypoints: {
    client: {
      slot: "modal",
      view_type: "declarative",
      declarative_markdown: "Hello",
    },
  },
};

describe("Client plugin manifest validation localization", () => {
  it("throws embedded English errors by default without Cyrillic across validation categories", () => {
    const cases: unknown[] = [
      null,
      { ...BASE_MANIFEST, id: "BAD!" },
      { ...BASE_MANIFEST, id: "builtin.spoof" },
      { ...BASE_MANIFEST, version: "not-semver" },
      { ...BASE_MANIFEST, api_version: "1.0" },
      { ...BASE_MANIFEST, kind: "hybrid" },
      { ...BASE_MANIFEST, permissions: ["server:kv"] },
      {
        ...BASE_MANIFEST,
        entrypoints: {
          client: {
            slot: "modal",
            view_type: "declarative",
            actions: [{ id: "a1", label: "Run", event_topic: "other.topic" }],
          },
        },
      },
      {
        ...BASE_MANIFEST,
        settings_schema: [{ key: "mode", type: "select", options: [] }],
      },
    ];

    for (const bad of cases) {
      let message = "";
      try {
        validateClientPluginManifest(bad);
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message).not.toBe("");
      expect(message).not.toMatch(/[А-Яа-яЁё]/u);
    }
  });

  it("preserves transitional Russian compatibility and partial locale fallback", () => {
    const ru = createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN });
    expect(() => validateClientPluginManifest(null, ru)).toThrow("Манифест должен быть JSON-объектом");
    expect(() => validateClientPluginManifest({ ...BASE_MANIFEST, kind: "hybrid" }, ru)).toThrow(
      'Локально на клиенте можно устанавливать только плагины с kind: "client"',
    );

    const ja = createCoreMessageLookup("ja", {
      ja: {
        "registry.manifest.mustBeObject": "マニフェストは JSON オブジェクトである必要があります",
      },
    });
    expect(() => validateClientPluginManifest(null, ja)).toThrow("マニフェストは JSON オブジェクトである必要があります");
    // Unprovided key falls back to English
    expect(() => validateClientPluginManifest({ ...BASE_MANIFEST, kind: "hybrid" }, ja)).toThrow(
      'Only plugins with kind: "client" can be installed locally on the client',
    );
  });
});
