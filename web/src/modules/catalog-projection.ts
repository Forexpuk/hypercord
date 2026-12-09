import type { ClientModuleAdapter, ModuleState } from "./contracts";

/**
 * Catalog visibility is presentation metadata from trusted host composition,
 * independent of enablement and adapter activation. Packages cannot hide
 * themselves through a manifest field, and ambiguous adapters default to
 * visible. This does not filter the authoritative registry or grant access.
 */
export function selectCatalogModules(
  modules: readonly ModuleState[], adapters: readonly ClientModuleAdapter[],
): ModuleState[] {
  const hidden = new Set<string>();
  const seen = new Set<string>();
  for (const adapter of adapters) {
    if (seen.has(adapter.id)) {
      hidden.delete(adapter.id);
      continue;
    }
    seen.add(adapter.id);
    if (adapter.catalogVisibility === "hidden") hidden.add(adapter.id);
  }
  return modules.filter(mod => !(
    mod.builtin === true && !mod.widget_package &&
    mod.module_id === mod.manifest.id && hidden.has(mod.module_id)
  ));
}
