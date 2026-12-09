import type { ModuleKind, ModuleState } from "./contracts";

// Trusted composition input only. These groups describe mutually exclusive
// builtin server identities and a stable UI preference key (first member).
// They do not alias resource targets, caller IDs, dispatch or storage.
export interface BuiltinIdentityGroup {
  readonly ids: readonly string[];
  readonly kind: ModuleKind;
}

export interface RegistryCompatibility {
  readonly discoveryPath: string;
  readonly preferenceId: (id: string) => string;
  readonly expandPreferenceId: (id: string) => readonly string[];
  readonly filterServerModules: (rows: ModuleState[]) => ModuleState[];
}

export function createRegistryCompatibility(
  groups: readonly BuiltinIdentityGroup[] = [],
  discoveryQuery: Readonly<Record<string, string>> = {},
): RegistryCompatibility {
  // Snapshot at composition time. Disallow overlapping identities so that
  // group membership and canonical preference selection are unambiguous.
  const byId = new Map<string, BuiltinIdentityGroup>();
  const rules = groups.map(group => {
    const ids = Object.freeze([...group.ids]);
    if (ids.length < 2 || !["client", "server", "hybrid"].includes(group.kind)) {
      throw new Error("Invalid builtin compatibility group");
    }
    const rule = Object.freeze({ids, kind: group.kind});
    for (const id of ids) {
      if (!/^builtin\.[a-z0-9][a-z0-9._-]*$/.test(id) || byId.has(id)) {
        throw new Error("Invalid or overlapping builtin compatibility identity");
      }
      byId.set(id, rule);
    }
    return rule;
  });
  const query = new URLSearchParams(Object.entries(discoveryQuery)).toString();
  return Object.freeze({
    discoveryPath: "/api/modules" + (query ? "?" + query : ""),
    preferenceId: (id: string) => byId.get(id)?.ids[0] ?? id,
    expandPreferenceId: (id: string) => byId.get(id)?.ids ?? [id],
    filterServerModules: (rows: ModuleState[]) => {
      const excluded = new Set<string>();
      for (const rule of rules) {
        const members = rows.filter(row => byId.get(row.module_id) === rule);
        if (!members.length) continue;
        const row = members[0];
        if (members.length !== 1 || row.builtin !== true || row.kind !== rule.kind ||
            row.manifest?.builtin !== true || row.manifest.id !== row.module_id ||
            row.manifest.kind !== rule.kind || row.widget_package) {
          for (const id of rule.ids) excluded.add(id);
        }
      }
      return excluded.size ? rows.filter(row => !excluded.has(row.module_id)) : rows;
    },
  });
}

export const DEFAULT_REGISTRY_COMPATIBILITY = createRegistryCompatibility();
