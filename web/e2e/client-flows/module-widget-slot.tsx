import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { useModules } from "../../src/modules/registry";
import { createTamagotchiAdapter } from "../../src/composition/official-widgets";
import { BUILTIN_MODULE_IDS, type ModuleState } from "../../src/modules/contracts";

export async function runModuleWidgetSlotFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const pet: ModuleState = {
    module_id: BUILTIN_MODULE_IDS.TAMAGOTCHI, builtin: true, kind: "hybrid", version: "2.0.0",
    enabled: true, status: "active", settings: {},
    manifest: {
      id: BUILTIN_MODULE_IDS.TAMAGOTCHI, builtin: true, name: "Synthetic pet",
      kind: "hybrid", version: "2.0.0", api_version: "2.0", permissions: ["ui:rail", "telemetry:read"],
      entrypoints: {client: {slot: "widget", view_type: "builtin", builtin_view: "tamagotchi"}},
    },
  };
  let opens = 0;
  let fail = true;
  const open = () => { opens++; };
  const petAdapter = createTamagotchiAdapter(open);
  petAdapter.onActivate = () => { if (fail) throw new Error("Synthetic widget activation failure"); };
  const generic: ModuleState = {
    ...pet, module_id: "community.widget-example", builtin: false, kind: "client",
    manifest: {
      id: "community.widget-example", name: "Synthetic widget", kind: "client",
      version: "1.0.0", api_version: "2.0", permissions: [],
      entrypoints: {client: {slot: "widget", view_type: "declarative"}},
    },
  };
  let genericOpens = 0;
  const adapters = [petAdapter, {
    id: generic.module_id,
    getContributions: () => ({moduleId: generic.module_id, widgets: [{
      id: "example", moduleId: generic.module_id, slot: "rail-footer" as const,
      onOpen: () => { genericOpens++; },
      render: (onOpen: () => void) => <button data-testid="generic-widget" onClick={onOpen}>Synthetic widget</button>,
    }]}),
  }];
  let runtime: ReturnType<typeof useModules> | undefined;
  let updateConnection: (connected: boolean) => void = () => {};
  const apiFetch = async (path: string) => path === "/api/modules" ? {modules: [generic, pet]} : {};
  const props = makeWorkspaceProps();
  function Fixture() {
    const [connected, setConnected] = useState(true);
    updateConnection = setConnected;
    const m = useModules({token: "synthetic-widget-session", apiFetch, adapters});
    runtime = m;
    return <TemplateWorkspace {...props} wsConnected={connected}
      modules={m.modules} registryState={m.registryState} registryError={m.registryError}
      isModuleEnabled={m.isModuleEnabled} resolveModuleContributions={m.resolveContributions}
      localDisabledIds={m.localDisabledIds} onSetModuleLocallyDisabled={m.setModuleLocallyDisabled} />;
  }
  const waitFor = async (test: () => boolean, label: string) => {
    const end = performance.now() + 5000;
    while (performance.now() < end) {
      if (test()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Widget fixture timed out: " + label);
  };
  const widget = () => host.querySelector<HTMLButtonElement>('.rail-footer [data-testid="tamagotchi-pet"]');
  const mobile = () => host.querySelector<HTMLButtonElement>('.mobile-account [data-module-widget="builtin.tamagotchi:monitor"]');
  try {
    root.render(<Fixture />);
    await waitFor(() => runtime?.adapterStates[pet.module_id] === "failed", "failed adapter");
    if (widget()) throw new Error("Failed pet adapter still renders widget");
    await waitFor(() => Boolean(host.querySelector('.rail-footer [data-testid="generic-widget"]')), "generic widget");
    host.querySelector<HTMLButtonElement>('.rail-footer [data-testid="generic-widget"]')!.click();
    if (genericOpens !== 1) throw new Error("Generic widget did not dispatch once");
    fail = false;
    await runtime!.refreshModules();
    await waitFor(() => Boolean(widget() && mobile()), "registered widget surfaces");
    if (widget()!.nextElementSibling?.getAttribute("aria-label") !== "Настройки") throw new Error("Pet moved from original footer position");
    widget()!.click();
    mobile()!.click();
    if (opens !== 2) throw new Error("Widget actions did not dispatch");
    updateConnection(false);
    await waitFor(() => widget()?.dataset.health === "dead", "live disconnected state");
    updateConnection(true);
    await waitFor(() => widget()?.dataset.health === "ok", "live reconnect state");
    runtime!.setModuleLocallyDisabled(pet.module_id, true);
    await waitFor(() => !widget() && !mobile(), "disabled widget");
    runtime!.setModuleLocallyDisabled(pet.module_id, false);
    await runtime!.refreshModules();
    await waitFor(() => Boolean(widget() && mobile()), "restored widget");
    widget()!.click();
    if (Number(opens) !== 3) throw new Error("Restored widget did not dispatch");
    return ["module-widget-failed-hidden", "module-widget-desktop-mobile", "module-widget-live-state", "module-widget-disable-reenable", "module-generic-widget"];
  } finally { root.unmount(); host.remove(); }
}
