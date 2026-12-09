"use client";

import React, { useEffect, useRef, useState } from "react";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { CORE_ENGLISH, formatCoreMessage } from "@/lib/localization/core-messages";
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
  modules: ModuleState[], targetId?: string, mismatchMessage: string = CORE_ENGLISH["dialogs.signedWidget.mismatchError"]): Review {
  const verified = verifyWidgetPackage(raw, pin);
  const manifest = JSON.parse(verified.manifest) as ModuleManifest;
  validateWidgetInstallManifest(manifest);
  const previous = modules.find(m => m.module_id === manifest.id);
  if (!accountId || (targetId && targetId !== manifest.id) ||
      (previous && (previous.install_scope !== "local" || previous.installed_by !== accountId ||
        !previous.widget_package || previous.widget_package.publicKey !== pin ||
        !isNewerWidgetVersion(manifest.version, previous.version))) ||
      (targetId && !previous)) throw new Error(mismatchMessage);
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
  const t = useCoreMessages();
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
      if (file.size > MAX_WIDGET_PACKAGE_BYTES) throw new Error(t("dialogs.signedWidget.fileTooLarge"));
      // Strict UTF-8; preserve BOM so canonical-envelope validation rejects it.
      const raw = new TextDecoder("utf-8", {fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      if (sequence.current !== generation) return;
      setReview(reviewSignedWidget(raw,pin.trim(),accountId,modules,targetId,t("dialogs.signedWidget.mismatchError")));
    } catch (e) {
      if (sequence.current === generation) setError(e instanceof Error ? e.message : t("dialogs.signedWidget.verifyError"));
    } finally {pending.current=false;setBusy(false);}
  };
  const submit = async () => {
    if (!review || !confirmed || pending.current) return;
    const generation = sequence.current;
    pending.current = true;setBusy(true);setError("");
    try {
      // Re-read current catalog state before using the exact reviewed bytes.
      const current = reviewSignedWidget(review.raw,review.pin,accountId,modules,targetId,t("dialogs.signedWidget.mismatchError"));
      if (current.accountId !== review.accountId || current.previousGeneration !== review.previousGeneration ||
          current.previousVersion !== review.previousVersion) throw new Error(t("dialogs.signedWidget.installChanged"));
      await install(review.raw,review.pin,reviewedWidgetPolicy(review));
      if (sequence.current === generation) onInstalled();
    } catch (e) {
      if (sequence.current === generation) {
        setError(e instanceof Error ? e.message : t("dialogs.signedWidget.installError"));
        setReview(null);setConfirmed(false);
      }
    } finally {pending.current=false;setBusy(false);}
  };
  return <section className="new-plugin signed-widget-installer" aria-label={t("dialogs.signedWidget.ariaLabel")} data-testid="signed-widget-installer">
    <p className="group-caption">{t("dialogs.signedWidget.heading")}</p>
    <p>{t("dialogs.signedWidget.keyWarning")}</p>
    <label className="field">{t("dialogs.signedWidget.fileLabel")}
      <input type="file" accept=".json,application/json" disabled={busy}
        onChange={e=>{invalidate();setFile(e.currentTarget.files?.[0] ?? null);}}/>
    </label>
    <label className="field">{t("dialogs.signedWidget.keyLabel")}
      <input autoComplete="off" spellCheck={false} value={pin} maxLength={64} disabled={busy}
        onChange={e=>{invalidate();setPin(e.target.value);}}/>
    </label>
    <div className="actions">
      <button type="button" className="secondary" disabled={busy||!file||!/^[0-9a-f]{64}$/.test(pin)}
        onClick={()=>void inspect()}>{t("dialogs.signedWidget.verifyButton")}</button>
    </div>
    {review && <div className="studio-options" data-testid="signed-widget-review">
      <strong>{review.manifest.name} · v{review.manifest.version}</strong>
      <p>{review.manifest.id}{review.previousVersion ? formatCoreMessage(t, "dialogs.signedWidget.updateFrom", { version: review.previousVersion }) : t("dialogs.signedWidget.newInstall")}</p>
      <p>{formatCoreMessage(t, "dialogs.signedWidget.requestedPermissions", { permissions: review.manifest.permissions?.join(", ") || t("dialogs.signedWidget.none") })}</p>
      <p>{t("dialogs.signedWidget.keySha256")} <code style={{overflowWrap:"anywhere"}}>{review.verified.identity.publisherKeySha256}</code></p>
      <p>{t("dialogs.signedWidget.packageSha256")} <code style={{overflowWrap:"anywhere"}}>{review.verified.identity.packageSha256}</code></p>
      <p>{t("dialogs.signedWidget.savedDisabledNote")}</p>
      <label className="choice"><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={e=>setConfirmed(e.target.checked)}/>{t("dialogs.signedWidget.confirmCheckbox")}</label>
    </div>}
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <button type="button" className="secondary" disabled={busy} onClick={onCancel}>{t("dialogs.signedWidget.cancel")}</button>
      <button type="button" className="primary" disabled={busy||!review||!confirmed}
        onClick={()=>void submit()}>{review?.previousVersion ? t("dialogs.signedWidget.updateDisabled") : t("dialogs.signedWidget.installDisabled")}</button>
    </div>
  </section>;
}
