import { BUILTIN_MODULE_IDS } from "@/modules/contracts";
import { createRegistryCompatibility } from "@/modules/registry-compatibility";

// The legacy preference key stays first for old-client rollback. Older
// servers ignore the discovery query. Only this trusted composition knows
// the monitor identity pair; the generic Runtime does not.
export const monitorRegistryCompatibility = createRegistryCompatibility([
  {ids: [BUILTIN_MODULE_IDS.TAMAGOTCHI, BUILTIN_MODULE_IDS.SERVER_MONITOR], kind: "hybrid"},
], {monitor_identity: "canonical"});
