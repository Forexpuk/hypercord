import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps, MEMBER_SESSION, DEFAULT_MEMBER_PERMS } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { useModules } from "../../src/modules/registry";
import type { ClientModuleAdapter } from "../../src/modules/contracts";

export async function runSignedWidgetInstallerUIFlow(): Promise<string[]> {
  const account="synthetic-signed-installer-ui";
  const storageKey="hc_local_client_plugins_v1:"+account;
  const id="community.signed-widget-browser";
  const host=document.createElement("section");
  document.body.appendChild(host);
  const root=createRoot(host);
  const adapters:ClientModuleAdapter[]=[];
  const apiFetch=async()=>({modules:[]});
  const props=makeWorkspaceProps();
  let runtime:ReturnType<typeof useModules>|undefined;
  let setAllowed:(next:boolean)=>void=()=>{};
  let setSelfKnown:(next:boolean)=>void=()=>{};
  let setConnected:(next:boolean)=>void=()=>{};
  function Fixture(){
    const [allowed,changeAllowed]=useState(true);
    setAllowed=changeAllowed;
    const [selfKnown,changeSelfKnown]=useState(true);
    setSelfKnown=changeSelfKnown;
    const [connected,changeConnected]=useState(true);
    setConnected=changeConnected;
    const m=useModules({token:"synthetic-installer-session",userId:account,apiFetch,adapters});
    runtime=m;
    const self={...props.members.find(member=>member.user_id===MEMBER_SESSION.userId)!,
      user_id:account, username:"Synthetic installer",role:"member" as const,
      permissions:{...DEFAULT_MEMBER_PERMS,
        can_install_client_plugins:allowed}};
    return <TemplateWorkspace {...props} wsConnected={connected} session={{...MEMBER_SESSION,userId:account}}
      members={selfKnown ? [...props.members,self] : props.members} modules={m.modules}
      registryState={m.registryState} registryError={m.registryError} localRegistryIssue={m.localRegistryIssue}
      isModuleEnabled={m.isModuleEnabled} resolveModuleContributions={m.resolveContributions}
      onInstallLocalModule={m.installLocalClientModule} onInstallSignedWidget={m.installSignedWidgetPackage}
      onActivateSignedWidget={m.activateInstalledWidget} onRevokeSignedWidget={m.revokeInstalledWidget}
      localDisabledIds={m.localDisabledIds} onSetModuleLocallyDisabled={m.setModuleLocallyDisabled}
      onUpdateModule={m.updateModule} onUninstallModule={m.uninstallModule} onSetModuleEnabled={m.setModuleEnabled}/>;
  }
  const waitFor=async(condition:()=>boolean,label:string)=>{
    const end=performance.now()+5000;
    while(!condition()){
      if(performance.now()>=end) throw new Error("Signed installer UI: "+label);
      await new Promise<void>(r=>requestAnimationFrame(()=>r()));
    }
  };
  const button=(label:string,scope:ParentNode=host)=>Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find(b=>b.textContent?.trim()===label || b.getAttribute("aria-label")===label);
  const click=(label:string,scope:ParentNode=host)=>{
    const b=button(label,scope);
    if(!b||b.disabled) throw new Error("Missing enabled control: "+label);
    b.click();
  };
  const form=()=>host.querySelector<HTMLElement>('[data-testid="signed-widget-installer"]');
  const review=()=>form()?.querySelector<HTMLElement>('[data-testid="signed-widget-review"]');
  const card=()=>host.querySelector<HTMLElement>('[data-catalog-plugin="'+id+'"]');
  const row=()=>runtime?.modules.find(m=>m.module_id===id);
  const fill=async(raw:string|Uint8Array,pin:string)=>{
    const input=form()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    const transfer=new DataTransfer();
    transfer.items.add(new File([raw as string],"widget.json",{type:"application/json"}));
    input.files=transfer.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
    const key=form()!.querySelector<HTMLInputElement>('input:not([type="file"]):not([type="checkbox"])')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(key,pin);
    key.dispatchEvent(new Event("input",{bubbles:true}));
    await waitFor(()=>button("Проверить подпись",form()!)?.disabled===false,"inputs accepted");
    click("Проверить подпись",form()!);
  };
  const confirm=()=>review()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  const style=document.createElement("style");
  const checkGeometry=async()=>{
    // Measure real layout after the existing template transition has finished.
    await waitFor(()=>!form()!.getAnimations().some(a=>a.playState==="running"),"form transition");
    const box=form()!.getBoundingClientRect();
    const dialog=host.querySelector<HTMLDialogElement>("#plugins-dialog")!;
    const modal=dialog.getBoundingClientRect();
    if(box.width<=0 || box.left<modal.left-1 || box.right>modal.right+1 ||
        modal.left< -1 || modal.right>innerWidth+1 ||
        form()!.scrollWidth>form()!.clientWidth+1) throw new Error("Installer form overflows dialog");
    for(const control of form()!.querySelectorAll<HTMLElement>("input,button")){
      const r=control.getBoundingClientRect();
      if(r.width<=0 || r.height<=0 || r.left<box.left-1 || r.right>box.right+1) throw new Error("Installer control overflows form");
    }
    console.info("signed installer geometry",innerWidth,innerHeight,box.width,modal.width);
  };
  try{
    const responses=await Promise.all([fetch("/signed-widget-fixture.json"),fetch("/signed-widget-update-fixture.json"),fetch("/signed-widget-test-trust.json")]);
    if(responses.some(r=>!r.ok)) throw new Error("Signed fixture unavailable");
    const [raw,nextRaw,trust]=await Promise.all([responses[0].text(),responses[1].text(),responses[2].json()]);
    const pin=trust.pinnedPublicKey as string;
    const css=await fetch("/signed-widget-test-theme.css");
    if(!css.ok) throw new Error("Missing actual template stylesheet");
    style.textContent=await css.text();
    document.head.appendChild(style);
    root.render(<CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}><Fixture/></CoreMessageProvider>);
    await waitFor(()=>runtime?.registryState==="ready","registry ready");
    click("Плагины и модули");
    await waitFor(()=>!!host.querySelector<HTMLDialogElement>("#plugins-dialog")?.open,"catalog open");
    click("Установить подписанный пакет");
    await waitFor(()=>!!form(),"installer opened");
    await fill(raw,"00".repeat(32));
    await waitFor(()=>!!form()?.querySelector('[role="alert"]'),"wrong key rejected");
    if(review()||localStorage.getItem(storageKey)!==null) throw new Error("Wrong key wrote record");
    await fill(new Uint8Array([0xc3,0x28]),pin);
    await waitFor(()=>!!form()?.querySelector('[role="alert"]'),"malformed UTF-8 rejected");
    if(review()||localStorage.getItem(storageKey)!==null) throw new Error("Malformed UTF-8 acquired review");
    await fill(" ".repeat(512*1024+1),pin);
    await waitFor(()=>!!form()?.querySelector('[role="alert"]'),"oversized file rejected");
    if(review()||localStorage.getItem(storageKey)!==null) throw new Error("Oversized file acquired review");
    await fill(raw,pin);
    await waitFor(()=>!!review(),"verified preview");
    if(!review()!.textContent?.includes(id)||!review()!.textContent?.includes("SHA-256 пакета")) throw new Error("Review missing identity");
    await checkGeometry();
    if(!button("Установить отключённым",form()!)?.disabled) throw new Error("Unconfirmed install allowed");
    confirm();
    await waitFor(()=>button("Установить отключённым",form()!)?.disabled===false,"approval checked");
    // Changing the selected file invalidates an already checked review.
    await fill(raw+" ",pin);
    await waitFor(()=>!!form()?.querySelector('[role="alert"]'),"changed file rejected");
    if(review()||localStorage.getItem(storageKey)!==null) throw new Error("Old review remained active");
    await fill(raw,pin);
    await waitFor(()=>!!review(),"review restored");
    click("Отмена",form()!);
    await waitFor(()=>!form(),"cancel");
    if(localStorage.getItem(storageKey)!==null) throw new Error("Cancel installed");
    click("Установить подписанный пакет");
    await waitFor(()=>!!form(),"installer reopened");
    await fill(raw,pin);
    await waitFor(()=>!!review(),"new review");
    confirm();
    await waitFor(()=>button("Установить отключённым",form()!)?.disabled===false,"confirm initial");
    const retained=button("Установить отключённым",form()!)!;
    setAllowed(false);
    await waitFor(()=>!form(),"revoke during confirmed preview");
    retained.click();
    if(localStorage.getItem(storageKey)!==null) throw new Error("Retained approval survived permission revoke");
    setAllowed(true);
    await waitFor(()=>!!button("Установить подписанный пакет"),"install permission restored");
    click("Установить подписанный пакет");
    await waitFor(()=>!!form(),"fresh installer");
    await fill(raw,pin);
    await waitFor(()=>!!review(),"fresh preview");
    if(!button("Установить отключённым",form()!)?.disabled) throw new Error("Old approval resurrected");
    confirm();
    await waitFor(()=>button("Установить отключённым",form()!)?.disabled===false,"fresh approval");
    click("Установить отключённым",form()!);
    await waitFor(()=>!!row()?.widget_package&&!!card()&&!form(),"installed disabled card");
    if(row()!.enabled||row()!.widget_package!.envelope!==raw) throw new Error("Wrong stored installation");
    const generation=row()!.widget_package!.generation;
    click("Обновить Signed synthetic widget",card()!);
    await waitFor(()=>!!form(),"signed update form");
    if(host.querySelector("#update-plugin-form")) throw new Error("Unsigned editor exposed");
    await fill(raw,pin);
    await waitFor(()=>!!form()?.querySelector('[role="alert"]'),"equal version rejected");
    await fill(nextRaw,pin);
    await waitFor(()=>!!review(),"updated preview");
    confirm();
    await waitFor(()=>button("Обновить отключённым",form()!)?.disabled===false,"confirm update");
    click("Обновить отключённым",form()!);
    await waitFor(()=>row()?.version==="1.0.1"&&!form(),"updated");
    if(row()!.enabled||row()!.widget_package!.generation===generation) throw new Error("Update inherited generation");
    // Actual signed installation -> explicit activation -> real Shell projection.
    const activation=()=>host.querySelector<HTMLElement>('[data-testid="signed-widget-activation"]');
    const approval=()=>activation()?.querySelector<HTMLElement>('[data-testid="signed-widget-activation-review"]');
    const rail=()=>host.querySelector<HTMLButtonElement>('.rail-footer [data-managed-widget="'+id+'"]');
    const mobile=()=>host.querySelector<HTMLButtonElement>('.mobile-account [data-managed-widget="'+id+'"]');
    const details=()=>host.querySelector<HTMLDialogElement>('#signed-widget-details');
    const catalog=()=>host.querySelector<HTMLDialogElement>('#plugins-dialog');
    const enterPin=async(key:string)=>{
      const input=activation()!.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,key);
      input.dispatchEvent(new Event("input",{bubbles:true}));
      await waitFor(()=>button("Проверить ключ и права",activation()!)?.disabled===false,"activation pin entered");
      click("Проверить ключ и права",activation()!);
    };
    const activate=async(open:boolean)=>{
      click("Запустить Signed synthetic widget",card()!);
      await waitFor(()=>!!activation(),"activation opened");
      await enterPin(pin);
      await waitFor(()=>!!approval(),"activation verified");
      if(!approval()!.textContent?.includes("idleSeconds") || !button("Запустить на 5 минут",activation()!)?.disabled)
        throw new Error("Activation review lacks explicit consent");
      const checks=approval()!.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
      checks[0].click();if(open)checks[1].click();
      await waitFor(()=>button("Запустить на 5 минут",activation()!)?.disabled===false,"activation consent");
      click("Запустить на 5 минут",activation()!);
      await waitFor(()=>!!rail()?.querySelector("svg")&&!!mobile()&&!activation(),"managed Shell projection");
    };
    if(rail()||mobile()) throw new Error("Installed signed package projected without approval");
    click("Запустить Signed synthetic widget",card()!);
    await waitFor(()=>!!activation(),"invalid activation opened");
    await enterPin("00".repeat(32));
    await waitFor(()=>!!activation()?.querySelector('[role=alert]'),"wrong activation key rejected");
    if(approval()||rail()||row()!.enabled)throw new Error("Wrong pin activated package");
    click("Отмена",activation()!);
    await waitFor(()=>!activation(),"activation cancelled");
    await activate(false);
    if(!rail()!.disabled||!mobile()!.disabled)throw new Error("Drawing grant enabled opening");
    setConnected(false);
    await waitFor(()=>rail()?.querySelector("svg rect")?.getAttribute("fill")==="#18181b","live disconnected frame");
    setConnected(true);
    await waitFor(()=>rail()?.querySelector("svg rect")?.getAttribute("fill")==="#818cf8","live reconnected frame");
    click("Отозвать разрешения Signed synthetic widget",card()!);
    await waitFor(()=>!rail()&&!mobile(),"manual revoke removed both surfaces");
    await activate(true);
    if(rail()!.disabled||mobile()!.disabled)throw new Error("Explicit opening grant missing");
    click("Закрыть плагины");
    await waitFor(()=>!catalog()?.open,"catalog closed before widget open");
    if(innerWidth>760){
      const widgetRect=rail()!.getBoundingClientRect();
      const svgRect=rail()!.querySelector("svg")!.getBoundingClientRect();
      if(widgetRect.width<=0||svgRect.width<=0||svgRect.width>widgetRect.width+1||svgRect.height>widgetRect.height+1)
        throw new Error("Managed widget does not fit desktop rail");
      rail()!.click();
    }else{
      // The mobile sidebar is hidden until opened by its existing navigation control.
      const nav=host.querySelector<HTMLButtonElement>(".open-nav");
      if(!nav)throw new Error("Missing mobile navigation control");
      nav.click();
      await waitFor(()=>mobile()!.getBoundingClientRect().width>0,"visible mobile widget");
      mobile()!.click();
    }
    await waitFor(()=>!!details()?.open&&!!details()?.textContent?.includes(id),"own metadata opened");
    const retainedWidget=rail()!;
    setAllowed(false);
    await waitFor(()=>!rail()&&!mobile()&&!details()?.open,"owner permission revoke closed details");
    retainedWidget.click();
    if(details()?.open)throw new Error("Retained widget reopened revoked detail");
    setAllowed(true);
    await waitFor(()=>!!runtime,"owner permission restored");
    if(rail()||mobile())throw new Error("Permission restore resurrected grant");
    click("Плагины и модули");
    await waitFor(()=>!!catalog()?.open,"catalog reopened after revocation");
    await activate(true);
    const stale=rail()!;
    // An actual completed write from a separate same-origin document emits
    // the browser storage event. Preserve all registry rows, alter only bytes.
    const frame=document.createElement("iframe");
    frame.hidden=true;host.appendChild(frame);
    try{
      const original=localStorage.getItem(storageKey)!;
      frame.contentWindow!.localStorage.setItem(storageKey,original+" ");
      await waitFor(()=>!rail()&&!mobile(),"external registry write revoked projection");
      stale.click();
      if(details()?.open)throw new Error("Stale external-write action opened");
      if(localStorage.getItem(storageKey)!==original+" ")throw new Error("External storage write overwritten");
      await runtime!.reloadLocalPlugins();
    }finally{frame.remove();}
    await activate(true);
    runtime!.setModuleLocallyDisabled(id,true);
    await waitFor(()=>!rail()&&!mobile(),"local disable removed projection");
    runtime!.setModuleLocallyDisabled(id,false);
    await waitFor(()=>!rail()&&!mobile(),"local re-enable no grant");
    await activate(false);
    await runtime!.uninstallModule(id);
    await waitFor(()=>!rail()&&!mobile()&&!card(),"uninstall removed projection and row");
    // Restore a disabled fixture to exercise the previous UI permission test.
    await runtime!.installSignedWidgetPackage(nextRaw,pin,()=>true);
    await waitFor(()=>!!card(),"restored staged test fixture");
    click("Установить подписанный пакет");
    await waitFor(()=>!!form(),"open before permission change");
    // Open a verified preview of a new signed package in the initial-install
    // slot is not possible with the equal version; revoke during file entry.
    const before=localStorage.getItem(storageKey);
    setAllowed(false);
    await waitFor(()=>!form()&&!button("Установить подписанный пакет"),"member permission removed");
    if(button("Обновить Signed synthetic widget",card()!)) throw new Error("Denied member update visible");
    setAllowed(true);
    await waitFor(()=>!!button("Установить подписанный пакет"),"permission restored");
    if(form() || localStorage.getItem(storageKey)!==before) throw new Error("Permission restore resurrected installer");
    setSelfKnown(false);
    await waitFor(()=>!button("Установить подписанный пакет"),"missing member denied");
    return ["signed-installer-invalid-and-changed-input","signed-installer-explicit-review-and-cancel",
      "signed-installer-real-workspace-install-update","signed-installer-member-policy",
      "signed-installer-graphite-geometry-"+innerWidth,
      "signed-activation-exact-consent-and-live-frame","signed-activation-own-details-and-owner-revoke",
      "signed-activation-external-write-disable-uninstall"];
  }finally{root.unmount();host.remove();style.remove();localStorage.removeItem(storageKey);}
}
