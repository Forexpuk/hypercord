"use client";
import React, { useEffect, useRef, useState } from "react";
import type { ModuleState } from "@/modules/contracts";
import { reviewWidgetActivation, matchesWidgetActivation, type WidgetActivationConsent, type WidgetActivationReview } from "@/modules/widget-activation";

export function SignedWidgetActivation({mod,accountId,activate,onClose}: {
  mod:ModuleState; accountId:string; activate:(consent:WidgetActivationConsent)=>Promise<void>; onClose():void;
}) {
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
    catch(e){setError(e instanceof Error?e.message:"Не удалось проверить пакет");}
  };
  const submit=async()=>{
    if(!live.current||pending.current||!review||!approved)return;
    pending.current=true;setBusy(true);setError("");
    try{
      if(!matchesWidgetActivation(review,reviewWidgetActivation(mod,pin,accountId)))throw new Error("Установка изменилась");
      await activate(Object.freeze({...review,allowOpen:open}));
      if(live.current)onClose();
    }catch(e){if(live.current){reset();setError(e instanceof Error?e.message:"Не удалось запустить виджет");}}
    finally{pending.current=false;if(live.current)setBusy(false);}
  };
  return <section className="new-plugin signed-widget-installer" data-testid="signed-widget-activation" aria-label="Разрешения виджета">
    <strong>{mod.manifest.name} · v{mod.version}</strong>
    <p>Проверьте ключ издателя из независимого доверенного источника. Разрешения действуют до пяти минут и не сохраняются после завершения сеанса.</p>
    <label className="field">Публичный ключ Ed25519
      <input value={pin} maxLength={64} autoComplete="off" spellCheck={false} disabled={busy}
        onChange={e=>{reset();setPin(e.target.value);}}/>
    </label>
    <button type="button" className="secondary" disabled={busy||!/^[0-9a-f]{64}$/.test(pin)} onClick={inspect}>Проверить ключ и права</button>
    {review&&<div data-testid="signed-widget-activation-review" className="studio-options">
      <p>SHA-256 пакета: <code>{review.identity.packageSha256}</code></p>
      <p>Метрики для отображения: {review.facts.join(", ")||"нет"}</p>
      <label className="choice"><input type="checkbox" checked={approved} disabled={busy} onChange={e=>setApproved(e.target.checked)}/>Разрешаю отображение и указанные метрики</label>
      <label className="choice"><input type="checkbox" checked={open} disabled={busy} onChange={e=>setOpen(e.target.checked)}/>Разрешаю открывать информационное окно этого модуля</label>
    </div>}
    {error&&<p role="alert">{error}</p>}
    <div className="actions">
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>Отмена</button>
      <button type="button" className="primary" disabled={busy||!review||!approved} onClick={()=>void submit()}>Запустить на 5 минут</button>
    </div>
  </section>;
}
