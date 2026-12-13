"use client";
import React, { useEffect, useRef, useState } from "react";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { formatCoreMessage } from "@/lib/localization/core-messages";
import type { ModuleState } from "@/modules/contracts";
import { reviewWidgetActivation, matchesWidgetActivation, type WidgetActivationConsent, type WidgetActivationReview } from "@/modules/widget-activation";

export function SignedWidgetActivation({mod,accountId,activate,onClose}: {
  mod:ModuleState; accountId:string; activate:(consent:WidgetActivationConsent)=>Promise<void>; onClose():void;
}) {
  const t = useCoreMessages();
  const [pin,setPin]=useState("");
  const [review,setReview]=useState<WidgetActivationReview|null>(null);
  const [approved,setApproved]=useState(false);
  const [open,setOpen]=useState(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  const live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const reset=()=>{setReview(null);setApproved(false);setOpen(false);setError("");};
  const inspect=()=>{
    reset();
    try{setReview(reviewWidgetActivation(mod,pin,accountId));}
    catch(e){setError(e instanceof Error?e.message:t("dialogs.signedWidget.verifyError"));}
  };
  const submit=async()=>{
    if(!live.current||pending.current||!review||!approved)return;
    pending.current=true;setBusy(true);setError("");
    try{
      if(!matchesWidgetActivation(review,reviewWidgetActivation(mod,pin,accountId)))throw new Error(t("dialogs.signedWidget.activation.installChanged"));
      await activate(Object.freeze({...review,allowOpen:open}));
      if(live.current)onClose();
    }catch(e){if(live.current){reset();setError(e instanceof Error?e.message:t("dialogs.signedWidget.activation.launchError"));}}
    finally{pending.current=false;if(live.current)setBusy(false);}
  };
  return <section className="new-plugin signed-widget-installer" data-testid="signed-widget-activation" aria-label={t("dialogs.signedWidget.activation.ariaLabel")}>
    <strong>{mod.manifest.name} · v{mod.version}</strong>
    <p>{t("dialogs.signedWidget.activation.warning")}</p>
    <label className="field">{t("dialogs.signedWidget.activation.keyLabel")}
      <input value={pin} maxLength={64} autoComplete="off" spellCheck={false} disabled={busy}
        onChange={e=>{reset();setPin(e.target.value);}}/>
    </label>
    <button type="button" className="secondary" disabled={busy||!/^[0-9a-f]{64}$/.test(pin)} onClick={inspect}>{t("dialogs.signedWidget.activation.verifyButton")}</button>
    {review&&<div data-testid="signed-widget-activation-review" className="studio-options">
      <p>{t("dialogs.signedWidget.packageSha256")} <code>{review.identity.packageSha256}</code></p>
      <p>{formatCoreMessage(t, "dialogs.signedWidget.activation.factsLabel", { facts: review.facts.join(", ") || t("dialogs.signedWidget.none") })}</p>
      <label className="choice"><input type="checkbox" checked={approved} disabled={busy} onChange={e=>setApproved(e.target.checked)}/>{t("dialogs.signedWidget.activation.allowDisplay")}</label>
      <label className="choice"><input type="checkbox" checked={open} disabled={busy} onChange={e=>setOpen(e.target.checked)}/>{t("dialogs.signedWidget.activation.allowOpen")}</label>
    </div>}
    {error&&<p role="alert">{error}</p>}
    <div className="actions">
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>{t("dialogs.signedWidget.cancel")}</button>
      <button type="button" className="primary" disabled={busy||!review||!approved} onClick={()=>void submit()}>{t("dialogs.signedWidget.activation.launchButton")}</button>
    </div>
  </section>;
}
