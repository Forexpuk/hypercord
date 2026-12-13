import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { useModules } from "../../src/modules/registry";
import { createLegacyMonitorAdapter } from "../../src/modules/legacy-monitor-adapter";
import { monitorRegistryCompatibility } from "../../src/composition/monitor-compatibility";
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
  const petAdapter = createLegacyMonitorAdapter(open);
  const canonicalId = "builtin.server-monitor";
  const canonical: ModuleState = {...pet, module_id:canonicalId, manifest:{
    ...pet.manifest,id:canonicalId,entrypoints:{client:{slot:"widget",view_type:"builtin",builtin_view:"server-monitor"}},
  }};
  const canonicalAdapter = createLegacyMonitorAdapter(open, canonicalId);
  petAdapter.onActivate = () => { if (fail) throw new Error("Synthetic widget activation failure"); };
  const generic: ModuleState = {
    ...pet, module_id: "community.widget-example", builtin: false, kind: "client",
    manifest: {
      id: "community.widget-example", name: "Synthetic widget", kind: "client",
      version: "1.0.0", api_version: "2.0", permissions: [],
      entrypoints: {client: {slot: "widget", view_type: "declarative"}},
    },
  };
  const hostNav: ModuleState = {...pet, module_id:"builtin.synthetic-navigation", manifest:{
    ...pet.manifest,id:"builtin.synthetic-navigation",name:"Synthetic host navigation",
  }};
  let genericOpens = 0;
  const adapters = [petAdapter, canonicalAdapter, {
    id: hostNav.module_id, catalogVisibility: "hidden" as const,
  }, {
    id: generic.module_id, catalogVisibility: "hidden" as const,
    getContributions: () => ({moduleId: generic.module_id, widgets: [{
      id: "example", moduleId: generic.module_id, slot: "rail-footer" as const,
      onOpen: () => { genericOpens++; },
      render: (onOpen: () => void) => <button data-testid="generic-widget" onClick={onOpen}>Synthetic widget</button>,
    }]}),
  }];
  let runtime: ReturnType<typeof useModules> | undefined;
  let updateConnection: (connected: boolean) => void = () => {};
  let chooseLocale: (locale: string) => void = () => {};
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"monitor.button.mobileLabel": "モニター"}};
  function LocalizedFixture() {
    const [locale, setLocale] = useState("en");
    chooseLocale = setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}><Fixture /></CoreMessageProvider>;
  }
  let serverRows = [generic,pet];
  const apiFetch = async (path: string) => path.split("?")[0] === "/api/modules" ? {modules:[...serverRows,hostNav]} : {};
  const props = makeWorkspaceProps();
  function Fixture() {
    const [connected, setConnected] = useState(true);
    updateConnection = setConnected;
    const m = useModules({token: "synthetic-widget-session", userId: "synthetic-widget-projection-user", apiFetch, adapters, compatibility: monitorRegistryCompatibility});
    runtime = m;
    return <TemplateWorkspace {...props} wsConnected={connected}
      modules={m.modules} catalogModules={m.catalogModules} registryState={m.registryState} registryError={m.registryError}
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
  const widget = () => host.querySelector<HTMLButtonElement>('.rail-footer [data-testid="legacy-monitor-button"]');
  const mobile = () => host.querySelector<HTMLButtonElement>('.mobile-account [data-module-widget="builtin.tamagotchi:monitor"]');
  const prefKey = "hc_client_disabled_modules_v1";
  const originalPreference = localStorage.getItem(prefKey);
  const priorPreference = JSON.stringify([pet.module_id,"community.unrelated-disabled"]);
  localStorage.setItem(prefKey,priorPreference);
  try {
    root.render(<LocalizedFixture />);
    await waitFor(() => runtime?.registryState === "ready", "loaded old preference");
    if(widget() || localStorage.getItem(prefKey)!==priorPreference)
      throw new Error("Old monitor disable preference not preserved read-only");
    runtime!.setModuleLocallyDisabled(pet.module_id,false);

    await waitFor(() => runtime?.adapterStates[pet.module_id] === "failed", "failed adapter");
    if (widget()) throw new Error("Failed monitor adapter still renders widget");
    await waitFor(() => Boolean(host.querySelector('.rail-footer [data-testid="generic-widget"]')), "generic widget");
    host.querySelector<HTMLButtonElement>('.rail-footer [data-testid="generic-widget"]')!.click();
    if (genericOpens !== 1) throw new Error("Generic widget did not dispatch once");
    fail = false;
    await runtime!.refreshModules();
    await waitFor(() => Boolean(widget() && mobile()), "registered widget surfaces");
    const legacyMobile = mobile()!;
    const legacyDesktop = widget()!;
    if (legacyMobile.textContent?.trim() !== "Monitor") throw new Error("Default mobile monitor label is not English");
    chooseLocale("ja");
    await waitFor(() => mobile()?.textContent?.trim() === "モニター", "live Japanese mobile monitor label");
    if (mobile() !== legacyMobile || widget() !== legacyDesktop) throw new Error("Locale replaced monitor navigation");
    chooseLocale("ru");
    await waitFor(() => mobile()?.textContent?.trim() === "Монитор", "live Russian mobile monitor label");
    if (mobile() !== legacyMobile || widget() !== legacyDesktop) throw new Error("Locale replaced legacy monitor navigation");
    if (widget()!.nextElementSibling?.getAttribute("aria-label") !== "Настройки") throw new Error("Monitor moved from original footer position");
    if(host.querySelector('[data-testid="tamagotchi-pet"]')) throw new Error("Compiled pet still present");
    widget()!.click();
    mobile()!.click();
    if (opens !== 2) throw new Error("Widget actions did not dispatch");
    updateConnection(false);
    await waitFor(() => widget()?.dataset.monitorState === "dead", "live disconnected state");
    updateConnection(true);
    await waitFor(() => widget()?.dataset.monitorState === "ok", "live reconnect state");
    const retainedMonitor=widget()!;
    runtime!.setModuleLocallyDisabled(pet.module_id, true);
    await waitFor(() => !widget() && !mobile(), "disabled widget");
    retainedMonitor.click();
    if(opens!==2)throw new Error("Disabled monitor retained authority");
    runtime!.setModuleLocallyDisabled(pet.module_id, false);
    await runtime!.refreshModules();
    await waitFor(() => Boolean(widget() && mobile()), "restored widget");
    widget()!.click();
    if (Number(opens) !== 3) throw new Error("Restored widget did not dispatch");
    const oldWidget=widget()!;
    runtime!.setModuleLocallyDisabled(pet.module_id,true);
    await waitFor(()=>!widget(),"disabled legacy before canonical transition");
    serverRows=[generic,canonical];
    await runtime!.refreshModules();
    if(widget() || !runtime!.localDisabledIds.includes(canonicalId))
      throw new Error("Canonical discovery lost legacy disable preference");
    runtime!.setModuleLocallyDisabled(canonicalId,false);
    await waitFor(()=>widget()?.dataset.monitorOwner===canonicalId &&
      Boolean(host.querySelector('.mobile-account [data-module-widget="builtin.server-monitor:monitor"]')),"canonical desktop/mobile");
    if(mobile())throw new Error("Legacy mobile duplicate");
    const canonicalMobile = host.querySelector<HTMLButtonElement>('.mobile-account [data-module-widget="builtin.server-monitor:monitor"]')!;
    const canonicalDesktop = widget()!;
    chooseLocale("en");
    await waitFor(() => canonicalMobile.textContent?.trim() === "Monitor", "canonical English monitor label");
    chooseLocale("ja");
    await waitFor(() => canonicalMobile.textContent?.trim() === "モニター", "canonical Japanese monitor label");
    chooseLocale("ru");
    await waitFor(() => canonicalMobile.textContent?.trim() === "Монитор", "canonical Russian monitor label");
    if (widget() !== canonicalDesktop || host.querySelector('.mobile-account [data-module-widget="builtin.server-monitor:monitor"]') !== canonicalMobile)
      throw new Error("Locale replaced canonical monitor navigation");
    oldWidget.click();
    if(Number(opens)!==3)throw new Error("Stale legacy action dispatched after transition");
    widget()!.click();
    if(Number(opens)!==4)throw new Error("Canonical action not dispatched");
    runtime!.setModuleLocallyDisabled(canonicalId,true);
    await waitFor(()=>!widget(),"canonical local disable");
    const saved=JSON.parse(localStorage.getItem(prefKey)||"[]");
    if(!saved.includes(pet.module_id)||saved.includes(canonicalId)||!saved.includes("community.unrelated-disabled"))
      throw new Error("Local preference incompatible with old client or unrelated preference changed");
    serverRows=[generic,pet];
    await runtime!.refreshModules();
    if(widget())throw new Error("Rollback lost monitor disable preference");
    runtime!.setModuleLocallyDisabled(pet.module_id,false);
    await waitFor(()=>Boolean(widget()),"legacy after explicit reenable");
    serverRows=[generic,pet,canonical];
    await runtime!.refreshModules();
    await waitFor(()=>!widget()&&!mobile(),"ambiguous monitor hidden");
    if(!host.querySelector('[data-testid="generic-widget"]'))throw new Error("Monitor conflict removed unrelated widget");
    serverRows=[generic,{...canonical,builtin:false}];
    await runtime!.refreshModules();
    if(widget()||runtime!.isModuleEnabled(canonicalId))throw new Error("Inconsistent reserved monitor admitted");
    serverRows=[generic,pet];
    await runtime!.refreshModules();
    await waitFor(()=>Boolean(widget()),"restore valid legacy");
    // Install via the normal registry API in the isolated synthetic test profile.
    const id = "community.widget-declarative";
    await runtime!.installLocalClientModule({
      id, name: "Synthetic declarative widget", kind: "client", version: "1.0.0",
      api_version: "2.0", icon: "activity", permissions: ["ui:rail"],
      entrypoints: {client: {slot: "widget", view_type: "declarative", title: "Synthetic own view"}},
    });
    const dataWidget = () => host.querySelector<HTMLButtonElement>('.rail-footer [data-declarative-widget="' + id + '"]');
    const dataMobile = () => host.querySelector<HTMLButtonElement>('.mobile-account [data-declarative-widget="' + id + '"]');
    const ownView = () => host.querySelector<HTMLDialogElement>("#custom-module-dialog");
    await waitFor(() => Boolean(dataWidget() && dataMobile()), "declarative install");
    if (adapters.some(a => a.id === id)) throw new Error("Declarative widget required a compiled adapter");
    if (host.querySelector('[data-plugin="' + id + '"]')) throw new Error("Default widget duplicated pinned rail");
    dataWidget()!.click();
    await waitFor(() => Boolean(ownView()?.open && ownView()?.textContent?.includes(id)), "declarative own view");
    host.querySelector<HTMLButtonElement>('#custom-module-dialog button[aria-label="Закрыть модуль"]')!.click();
    await waitFor(() => !ownView()?.open, "view closed");
    dataMobile()!.click();
    await waitFor(() => Boolean(ownView()?.open && ownView()?.textContent?.includes(id)), "declarative mobile own view");
    host.querySelector<HTMLButtonElement>('#custom-module-dialog button[aria-label="Закрыть модуль"]')!.click();
    await waitFor(() => !ownView()?.open, "mobile view closed");
    host.querySelector<HTMLButtonElement>('button[aria-label="Плагины и модули"]')!.click();
    await waitFor(() => Boolean(host.querySelector("#plugin-catalog")?.closest("dialog")?.open), "declarative catalog");
    const assertCatalog = () => {
      if (host.querySelector('[data-catalog-plugin="builtin.tamagotchi"],[data-catalog-plugin="builtin.server-monitor"]'))
        throw new Error("Trusted hidden navigation leaked into catalog");
      if (host.querySelector('[data-catalog-plugin="' + hostNav.module_id + '"]'))
        throw new Error("Generic trusted host navigation leaked into catalog");
      if (!host.querySelector('[data-catalog-plugin="' + generic.module_id + '"]'))
        throw new Error("Unrelated widget missing from catalog");
      if(!runtime!.modules.some(m=>m.module_id===hostNav.module_id) || !runtime!.isModuleEnabled(hostNav.module_id))
        throw new Error("Catalog policy changed authoritative module availability");
    };
    assertCatalog();
    runtime!.setModuleLocallyDisabled(pet.module_id,true);
    await waitFor(()=>!widget(),"hidden navigation disabled in catalog");
    assertCatalog();
    runtime!.setModuleLocallyDisabled(pet.module_id,false);
    await waitFor(()=>Boolean(widget()),"hidden navigation reenabled");
    host.querySelector<HTMLButtonElement>('[data-plugin-tab="personal"]')!.click();
    const pin = () => host.querySelector<HTMLButtonElement>('[data-catalog-plugin="' + id + '"] button[aria-label="Закрепить Synthetic declarative widget"]');
    await waitFor(() => Boolean(pin()), "declarative pin control");
    assertCatalog();
    pin()!.click();
    await waitFor(() => !dataWidget() && !!host.querySelector('[data-plugin="' + id + '"]'), "pin without duplicate");
    host.querySelector<HTMLButtonElement>('button[aria-label="Закрыть плагины"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-plugin="' + id + '"] button.pinned-icon')!.click();
    await waitFor(() => Boolean(ownView()?.open && ownView()?.textContent?.includes(id)), "pinned own view");
    host.querySelector<HTMLButtonElement>('#custom-module-dialog button[aria-label="Закрыть модуль"]')!.click();
    await waitFor(() => !ownView()?.open, "pinned view closed");
    host.querySelector<HTMLButtonElement>('[data-plugin="' + id + '"] button.unpin')!.click();
    await waitFor(() => !!dataWidget() && !host.querySelector('[data-plugin="' + id + '"]'), "unpin returns footer");
    await runtime!.setModuleEnabled(id, false);
    await waitFor(() => !dataWidget() && !dataMobile(), "declarative disabled");
    await runtime!.setModuleEnabled(id, true);
    await waitFor(() => Boolean(dataWidget() && dataMobile()), "declarative enabled");
    await runtime!.uninstallModule(id);
    await waitFor(() => !dataWidget() && !dataMobile(), "declarative removed");
    return ["module-widget-failed-hidden", "module-widget-desktop-mobile", "module-widget-mobile-live-locale", "module-widget-live-state", "module-widget-disable-reenable", "module-generic-widget","monitor-canonical-preference-transition","monitor-conflicting-identities-denied","trusted-catalog-projection",
      "declarative-widget-install", "declarative-widget-own-view", "declarative-widget-mobile-view", "declarative-widget-pin", "declarative-widget-disable-reenable", "declarative-widget-remove"];
  } finally {
    root.unmount(); host.remove();
    if(originalPreference===null)localStorage.removeItem(prefKey);
    else localStorage.setItem(prefKey,originalPreference);
  }
}
