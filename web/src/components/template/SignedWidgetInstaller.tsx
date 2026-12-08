"use client";

import React, { useEffect, useRef, useState } from "react";
import type { ModuleManifest, ModuleState } from "@/modules/contracts";
import { MAX_WIDGET_PACKAGE_BYTES, verifyWidgetPackage, type VerifiedWidgetPackage } from "@/modules/widget-package-verification";
import { isNewerWidgetVersion, validateWidgetInstallManifest, type WidgetPackageInstallPolicy } from "@/modules/widget-package-installation";

export type SignedWidgetInstall = (raw: string, pin: string, authorize: WidgetPackageInstallPolicy) => Promise<unknown>;

interface Review {
  readonly raw: string;
  readonly pin: string;
  readonly verified: VerifiedWidgetPackage;
  readonly manifest: ModuleManifest;
  readonly accountId: string;
  readonly previousVersion: string | null;
  readonly previousGeneration: string | null;
}
export function reviewSignedWidget(raw: string, pin: string, accountId: string,
  modules: ModuleState[], targetId?: string): Review {
  const verified = verifyWidgetPackage(raw, pin);
  const manifest = JSON.parse(verified.manifest) as ModuleManifest;
  validateWidgetInstallManifest(manifest);
  const previous = modules.find(m => m.module_id === manifest.id);
  if (!accountId || (targetId && targetId !== manifest.id) ||
      (previous && (previous.install_scope !== "local" || previous.installed_by !== accountId ||
        !previous.widget_package || previous.widget_package.publicKey !== pin ||
        !isNewerWidgetVersion(manifest.version, previous.version))) ||
      (targetId && !previous)) throw new Error("Пакет не соответствует выбранной установке");
  return Object.freeze({raw, pin, verified, manifest, accountId,
    previousVersion:previous?.version ?? null, previousGeneration:previous?.widget_package?.generation ?? null});
}

export function reviewedWidgetPolicy(review: Review): WidgetPackageInstallPolicy {
  const {accountId, previousVersion, previousGeneration} = review;
  const expected = review.verified.identity;
  let consumed = false;
  return request => {
    if (consumed || request.accountId !== accountId ||
        request.operation !== (previousVersion === null ? "install" : "update") ||
        request.previousVersion !== previousVersion || request.previousGeneration !== previousGeneration ||
        request.identity.moduleId !== expected.moduleId || request.identity.moduleVersion !== expected.moduleVersion ||
        request.identity.publisherKeySha256 !== expected.publisherKeySha256 ||
        request.identity.manifestSha256 !== expected.manifestSha256 ||
        request.identity.artifactSha256 !== expected.artifactSha256 ||
        request.identity.packageSha256 !== expected.packageSha256) return false;
    consumed = true;
    return true;
  };
}

export function SignedWidgetInstaller({accountId, modules, targetId, install, onCancel, onInstalled}: {
  accountId: string; modules: ModuleState[]; targetId?: string;
  install: SignedWidgetInstall; onCancel(): void; onInstalled(): void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [pin, setPin] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current++; }, []);
  const invalidate = () => {sequence.current++;setReview(null);setConfirmed(false);setError("");};
  const inspect = async () => {
    if (!file || pending.current) return;
    invalidate();
    const generation = sequence.current;
    pending.current = true;
    setBusy(true);
    try {
      if (file.size > MAX_WIDGET_PACKAGE_BYTES) throw new Error("Файл превышает 512 КиБ");
      // Strict UTF-8; preserve BOM so canonical-envelope validation rejects it.
      const raw = new TextDecoder("utf-8", {fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      if (sequence.current !== generation) return;
      setReview(reviewSignedWidget(raw,pin.trim(),accountId,modules,targetId));
    } catch (e) {
      if (sequence.current === generation) setError(e instanceof Error ? e.message : "Не удалось проверить пакет");
    } finally {pending.current=false;setBusy(false);}
  };
  const submit = async () => {
    if (!review || !confirmed || pending.current) return;
    const generation = sequence.current;
    pending.current = true;setBusy(true);setError("");
    try {
      // Re-read current catalog state before using the exact reviewed bytes.
      const current = reviewSignedWidget(review.raw,review.pin,accountId,modules,targetId);
      if (current.accountId !== review.accountId || current.previousGeneration !== review.previousGeneration ||
          current.previousVersion !== review.previousVersion) throw new Error("Установка изменилась. Проверьте пакет снова.");
      await install(review.raw,review.pin,reviewedWidgetPolicy(review));
      if (sequence.current === generation) onInstalled();
    } catch (e) {
      if (sequence.current === generation) {
        setError(e instanceof Error ? e.message : "Ошибка установки");
        setReview(null);setConfirmed(false);
      }
    } finally {pending.current=false;setBusy(false);}
  };
  return <section className="new-plugin signed-widget-installer" aria-label="Подписанный пакет" data-testid="signed-widget-installer">
    <p className="group-caption">ПОДПИСАННЫЙ ЛОКАЛЬНЫЙ ПАКЕТ</p>
    <p>Получите публичный ключ Ed25519 из независимого доверенного источника.
      Проверка подписи не удостоверяет личность издателя.</p>
    <label className="field">Файл пакета (JSON)
      <input type="file" accept=".json,application/json" disabled={busy}
        onChange={e=>{invalidate();setFile(e.currentTarget.files?.[0] ?? null);}}/>
    </label>
    <label className="field">Публичный ключ Ed25519 (64 hex-символа)
      <input autoComplete="off" spellCheck={false} value={pin} maxLength={64} disabled={busy}
        onChange={e=>{invalidate();setPin(e.target.value);}}/>
    </label>
    <div className="actions">
      <button type="button" className="secondary" disabled={busy||!file||!/^[0-9a-f]{64}$/.test(pin)}
        onClick={()=>void inspect()}>Проверить подпись</button>
    </div>
    {review && <div className="studio-options" data-testid="signed-widget-review">
      <strong>{review.manifest.name} · v{review.manifest.version}</strong>
      <p>{review.manifest.id}{review.previousVersion ? " · обновление с v"+review.previousVersion : " · новая установка"}</p>
      <p>Запрошенные права: {review.manifest.permissions?.join(", ") || "нет"}</p>
      <p>SHA-256 ключа: <code style={{overflowWrap:"anywhere"}}>{review.verified.identity.publisherKeySha256}</code></p>
      <p>SHA-256 пакета: <code style={{overflowWrap:"anywhere"}}>{review.verified.identity.packageSha256}</code></p>
      <p>Пакет будет сохранён отключённым. Разрешения на работу не выдаются.</p>
      <label className="choice"><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={e=>setConfirmed(e.target.checked)}/>Я проверил ключ и одобряю этот пакет</label>
    </div>}
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Отмена</button>
      <button type="button" className="primary" disabled={busy||!review||!confirmed}
        onClick={()=>void submit()}>{review?.previousVersion ? "Обновить отключённым" : "Установить отключённым"}</button>
    </div>
  </section>;
}
