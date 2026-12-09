import { describe, expect, it } from "vitest";
import { createMonitorLookup, formatMonitorMessage, MONITOR_ENGLISH, MONITOR_RUSSIAN, type MonitorMessageKey } from "./localization";
import { CORE_ENGLISH } from "../../lib/localization/core-messages";
import { validateCatalog } from "../../lib/localization/catalog-validation";
import { matchingMessagePlaceholders } from "../../module-sdk/localization";

const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
describe("Server Monitor owns its message catalogs", () => {
  it("has complete English and optional Russian, with no overlapping Core keys", () => {
    const keys = Object.keys(MONITOR_ENGLISH) as MonitorMessageKey[];
    expect(keys).toHaveLength(25);
    expect(Object.keys(MONITOR_RUSSIAN).sort()).toEqual([...keys].sort());
    expect(keys.every(key => !Object.hasOwn(CORE_ENGLISH, key))).toBe(true);
    expect({...validateCatalog(encode(MONITOR_ENGLISH), MONITOR_ENGLISH, true)}).toEqual(MONITOR_ENGLISH);
    expect({...validateCatalog(encode(MONITOR_RUSSIAN), MONITOR_ENGLISH, true)}).toEqual(MONITOR_RUSSIAN);
    for (const key of keys) expect(matchingMessagePlaceholders(MONITOR_ENGLISH[key], MONITOR_RUSSIAN[key]), key).toBe(true);
  });
  it("follows exact canonical locale and falls back only to its own English catalog", () => {
    for (const key of Object.keys(MONITOR_ENGLISH) as MonitorMessageKey[]) {
      expect(createMonitorLookup("ru")(key)).toBe(MONITOR_RUSSIAN[key]);
      expect(createMonitorLookup("RU")(key)).toBe(MONITOR_RUSSIAN[key]);
      for (const locale of ["ja", "ru-RU", "en", "invalid/tag"]) expect(createMonitorLookup(locale)(key)).toBe(MONITOR_ENGLISH[key]);
    }
  });
  it("interpolates literal values and preserves legacy telemetry formatting", () => {
    const ru = createMonitorLookup("ru");
    expect(formatMonitorMessage(ru,"monitor.modal.memoryPair",{alloc:32.1,sys:80.4})).toBe("32.1 / 80.4 МБ");
    const en = createMonitorLookup("ja");
    expect(formatMonitorMessage(en,"monitor.modal.versionUpdated",{version:"3.0.0-{version}"})).toBe("Server updated to v3.0.0-{version}");
    expect(formatMonitorMessage(en,"monitor.modal.sfuPeers",{count:3})).toBe("SFU 3 participants");
  });
});
