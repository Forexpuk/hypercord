"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  type FetchLike,
  type LocalizationCatalogClient,
  type LocalizationClientState,
  type ServerLanguagePackMeta,
} from "@/lib/localization/catalog-client";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import {
  CORE_ENGLISH,
  createCoreMessageLookup,
  formatCoreMessage,
  type CoreMessageLookup,
} from "@/lib/localization/core-messages";
import { ENGLISH_LOCALE } from "@/lib/localization/locale-resolution";

export interface LanguageSettingsPanelProps {
  /** Authenticated localization client holding live inventory & resolution state. */
  client: LocalizationCatalogClient;
  /** Current user's bearer token for admin mutation calls. */
  token?: string;
  /** Origin of the active HyperCord server (e.g. "" for same-origin or "https://..."). */
  serverOrigin?: string;
  /** Whether the signed-in user has admin role; admin controls are omitted when false. */
  isAdmin: boolean;
  /** Optional custom fetch implementation (for tests). */
  fetchImpl?: FetchLike;
}

export type AdminMutationErrorCode =
  | "invalid_json"
  | "not_json_object"
  | "http_status"
  | "remote_error";

export interface AdminMutationResult {
  ok: boolean;
  status: number;
  error?: string;
  errorCode?: AdminMutationErrorCode;
}

export type LanguagePanelStatus =
  | { readonly kind: "preferenceUpdated" }
  | { readonly kind: "serverDefaultSet"; readonly locale: string }
  | { readonly kind: "packRemoved"; readonly locale: string }
  | { readonly kind: "packInstalled" };

export type LanguagePanelError =
  | { readonly kind: "raw"; readonly message: string }
  | { readonly kind: "httpStatus"; readonly status: number }
  | {
      readonly kind:
        | "preferenceUpdate"
        | "inventoryNotReady"
        | "serverDefaultUpdate"
        | "fileRead"
        | "emptyPackJson"
        | "invalidJsonSyntax"
        | "notJsonObject"
        | "packInstall";
    }
  | { readonly kind: "packRemove"; readonly locale: string };

const ENGLISH_REFERENCE_LOOKUP = createCoreMessageLookup("en");

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

async function readFailureResult(resp: Response): Promise<AdminMutationResult> {
  try {
    const data = (await resp.json()) as { error?: unknown };
    if (typeof data?.error === "string" && data.error.trim() !== "") {
      return {
        ok: false,
        status: resp.status,
        error: data.error.trim(),
        errorCode: "remote_error",
      };
    }
  } catch {
    // Fall back to semantic HTTP status classification.
  }
  return {
    ok: false,
    status: resp.status,
    error: formatCoreMessage(ENGLISH_REFERENCE_LOOKUP, "settings.language.error.httpStatus", {
      status: resp.status,
    }),
    errorCode: "http_status",
  };
}

function classifyMutationFailure(
  res: AdminMutationResult,
  fallback: LanguagePanelError,
): LanguagePanelError {
  if (res.errorCode === "invalid_json") return { kind: "invalidJsonSyntax" };
  if (res.errorCode === "not_json_object") return { kind: "notJsonObject" };
  if (res.errorCode === "http_status") return { kind: "httpStatus", status: res.status };
  if (res.errorCode === "remote_error" && res.error) return { kind: "raw", message: res.error };
  if (res.error) return { kind: "raw", message: res.error };
  return fallback;
}

export function renderLanguagePanelStatus(t: CoreMessageLookup, status: LanguagePanelStatus): string {
  switch (status.kind) {
    case "preferenceUpdated":
      return t("settings.language.status.preferenceUpdated");
    case "serverDefaultSet":
      return formatCoreMessage(t, "settings.language.status.serverDefaultSet", { locale: status.locale });
    case "packRemoved":
      return formatCoreMessage(t, "settings.language.status.packRemoved", { locale: status.locale });
    case "packInstalled":
      return t("settings.language.status.packInstalled");
  }
}

export function renderLanguagePanelError(t: CoreMessageLookup, err: LanguagePanelError): string {
  switch (err.kind) {
    case "raw":
      return err.message;
    case "httpStatus":
      return formatCoreMessage(t, "settings.language.error.httpStatus", { status: err.status });
    case "preferenceUpdate":
      return t("settings.language.error.preferenceUpdate");
    case "inventoryNotReady":
      return t("settings.language.error.inventoryNotReady");
    case "serverDefaultUpdate":
      return t("settings.language.error.serverDefaultUpdate");
    case "packRemove":
      return formatCoreMessage(t, "settings.language.error.packRemove", { locale: err.locale });
    case "fileRead":
      return t("settings.language.error.fileRead");
    case "emptyPackJson":
      return t("settings.language.error.emptyPackJson");
    case "invalidJsonSyntax":
      return t("settings.language.error.invalidJsonSyntax");
    case "notJsonObject":
      return t("settings.language.error.notJsonObject");
    case "packInstall":
      return t("settings.language.error.packInstall");
  }
}

/**
 * Send PUT /api/admin/localization/default with optimistic revision fencing.
 */
export async function adminSetServerDefaultLocale(params: {
  origin: string;
  token: string;
  locale: string;
  expectedRevision: number;
  fetchImpl?: FetchLike;
}): Promise<AdminMutationResult> {
  const fn = params.fetchImpl ?? defaultFetch;
  const resp = await fn(`${params.origin}/api/admin/localization/default`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${params.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      locale: params.locale,
      expected_revision: params.expectedRevision,
    }),
  });
  if (!resp.ok) {
    return readFailureResult(resp);
  }
  return { ok: true, status: resp.status };
}

/**
 * Send POST /api/admin/localization/packs with raw JSON text, revision fencing,
 * and explicit local_origin / replace flags.
 */
export type LanguagePackPreview = { revision: number; pack: ServerLanguagePackMeta };

export async function adminPreviewLanguagePack(params: {
  origin: string;
  token: string;
  rawPackJson: string;
  fetchImpl?: FetchLike;
}): Promise<LanguagePackPreview> {
  const parsed: unknown = JSON.parse(params.rawPackJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid language pack JSON");
  const response = await (params.fetchImpl ?? defaultFetch)(`${params.origin}/api/admin/localization/packs/preview`, {
    method: "POST",
    headers: { Authorization: `Bearer ${params.token}`, "Content-Type": "application/json" },
    body: `{"pack":${params.rawPackJson}}`,
  });
  if (!response.ok) throw new Error("Language pack preview failed");
  const result = await response.json() as LanguagePackPreview;
  if (!Number.isSafeInteger(result.revision) || result.revision < 0 || !result.pack?.local_origin || result.pack.publisher || !/^[0-9a-f]{64}$/.test(result.pack.content_digest)) {
    throw new Error("Invalid language pack preview");
  }
  return result;
}

export async function adminInstallLanguagePack(params: {
  origin: string;
  token: string;
  rawPackJson: string;
  expectedRevision: number;
  expectedDigest: string;
  replace: boolean;
  approveLocalOrigin: boolean;
  fetchImpl?: FetchLike;
}): Promise<AdminMutationResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawPackJson);
  } catch {
    return {
      ok: false,
      status: 0,
      error: CORE_ENGLISH["settings.language.error.invalidJsonSyntax"],
      errorCode: "invalid_json",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 0,
      error: CORE_ENGLISH["settings.language.error.notJsonObject"],
      errorCode: "not_json_object",
    };
  }

  const fn = params.fetchImpl ?? defaultFetch;
  const resp = await fn(`${params.origin}/api/admin/localization/packs`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.token}`,
      "Content-Type": "application/json",
    },
    // Preserve the original pack JSON bytes inside the envelope. Re-parsing and
    // re-stringifying here would collapse duplicate object keys before the server's
    // strict JSON validator can reject them.
    body: `{"pack":${params.rawPackJson},"expected_revision":${JSON.stringify(params.expectedRevision)},"expected_digest":${JSON.stringify(params.expectedDigest)},"replace":${JSON.stringify(params.replace)},"approve_local_origin":${JSON.stringify(params.approveLocalOrigin)}}`,
  });
  if (!resp.ok) {
    return readFailureResult(resp);
  }
  return { ok: true, status: resp.status };
}

/**
 * Send DELETE /api/admin/localization/packs/{locale}?expected_revision=...
 */
export async function adminDeleteLanguagePack(params: {
  origin: string;
  token: string;
  locale: string;
  expectedRevision: number;
  fetchImpl?: FetchLike;
}): Promise<AdminMutationResult> {
  const fn = params.fetchImpl ?? defaultFetch;
  const url = `${params.origin}/api/admin/localization/packs/${encodeURIComponent(params.locale)}?expected_revision=${encodeURIComponent(String(params.expectedRevision))}`;
  const resp = await fn(url, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${params.token}`,
    },
  });
  if (!resp.ok) {
    return readFailureResult(resp);
  }
  return { ok: true, status: resp.status };
}

function formatPackLabel(pack: ServerLanguagePackMeta): string {
  return `${pack.display_name} (${pack.locale})`;
}

function formatLocaleDisplay(
  t: CoreMessageLookup,
  locale: string,
  packs: readonly ServerLanguagePackMeta[],
): string {
  if (locale === ENGLISH_LOCALE) return t("settings.language.englishLabel");
  const match = packs.find((p) => p.locale === locale);
  return match ? formatPackLabel(match) : locale;
}

export function LanguagePackDeleteConfirmation({
  pack,
  busy,
  inventoryReady,
  onConfirm,
  onCancel,
}: {
  pack: ServerLanguagePackMeta;
  busy: boolean;
  inventoryReady: boolean;
  onConfirm: (locale: string) => void;
  onCancel: () => void;
}) {
  const t = useCoreMessages();
  const packLabel = formatPackLabel(pack);
  return (
    <div
      role="alert"
      data-testid={`confirm-delete-pack-${pack.locale}`}
      style={{
        padding: "8px 10px",
        borderRadius: "6px",
        background: "var(--panel)",
        border: "1px solid var(--danger, #e5534b)",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
      }}
    >
      <div style={{ color: "var(--ink)", fontSize: "12px" }}>
        {formatCoreMessage(t, "settings.language.admin.confirmDeleteWarning", {
          label: packLabel,
          locale: pack.locale,
        })}
      </div>
      {t.locale !== ENGLISH_LOCALE && (
        <div
          data-testid={`confirm-delete-pack-en-ref-${pack.locale}`}
          style={{ color: "var(--sub)", fontSize: "11px" }}
        >
          {formatCoreMessage(
            ENGLISH_REFERENCE_LOOKUP,
            "settings.language.admin.confirmDeleteWarning",
            { label: packLabel, locale: pack.locale },
          )}
        </div>
      )}
      <div style={{ display: "flex", gap: "8px" }}>
        <button
          type="button"
          data-testid={`confirm-delete-pack-submit-${pack.locale}`}
          disabled={busy || !inventoryReady}
          onClick={() => onConfirm(pack.locale)}
          style={{
            padding: "4px 10px",
            borderRadius: "6px",
            border: "none",
            background: "var(--danger, #e5534b)",
            color: "#fff",
            cursor: busy ? "not-allowed" : "pointer",
            fontSize: "12px",
            fontWeight: 600,
          }}
        >
          {t("settings.language.admin.confirmDeleteSubmit")}
        </button>
        <button
          type="button"
          data-testid={`cancel-delete-pack-${pack.locale}`}
          disabled={busy}
          onClick={onCancel}
          style={{
            padding: "4px 10px",
            borderRadius: "6px",
            border: "1px solid var(--line)",
            background: "transparent",
            color: "var(--ink)",
            cursor: busy ? "not-allowed" : "pointer",
            fontSize: "12px",
          }}
        >
          {t("settings.language.admin.confirmDeleteCancel")}
        </button>
      </div>
    </div>
  );
}

/**
 * Core Settings panel for runtime language selection and admin pack management.
 *
 * Invariants:
 * - Resolves all UI labels, aria-labels, statuses, errors, and warnings through
 *   the active CoreMessageLookup so the panel itself localizes live with per-key
 *   English fallback.
 * - Zero non-English packs installed => user language selector is omitted.
 * - Explicit user choice is persisted per account; dormant preferences are
 *   surfaced when their pack is unavailable without clearing them.
 * - Admin controls (server default, install/update, two-step confirmed delete)
 *   render only when isAdmin is true and pass expected_revision to prevent
 *   stale overwrites.
 */
export function LanguageSettingsPanel({
  client,
  token = "",
  serverOrigin,
  isAdmin,
  fetchImpl,
}: LanguageSettingsPanelProps) {
  const t = useCoreMessages();
  const [locState, setLocState] = useState<LocalizationClientState>(() => client.getState());
  const [busy, setBusy] = useState(false);
  const [statusState, setStatusState] = useState<LanguagePanelStatus | null>(null);
  const [errorState, setErrorState] = useState<LanguagePanelError | null>(null);
  const [confirmDeleteLocale, setConfirmDeleteLocale] = useState<string | null>(null);

  // Admin install form state
  const [rawPackJson, setRawPackJson] = useState("");
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [approveLocalOrigin, setApproveLocalOrigin] = useState(false);
  const [preview, setPreview] = useState<(LanguagePackPreview & { raw: string; origin: string; token: string }) | null>(null);


  useEffect(() => {
    setLocState(client.getState());
    return client.subscribe((next) => setLocState(next));
  }, [client]);

  const effectiveOrigin = serverOrigin ?? locState.instanceOrigin;
  const { resolution, packs, revision, offlineFallback, activeDigest } = locState;
  const inventoryReady = revision >= 0;
  const currentPreview = preview && preview.raw === rawPackJson && preview.revision === revision && preview.origin === effectiveOrigin && preview.token === token ? preview : null;
  useEffect(() => {
    setPreview(null);
    setApproveLocalOrigin(false);
  }, [rawPackJson, revision, effectiveOrigin, token]);


  useEffect(() => {
    if (confirmDeleteLocale && !packs.some((p) => p.locale === confirmDeleteLocale)) {
      setConfirmDeleteLocale(null);
    }
  }, [confirmDeleteLocale, packs]);

  const selectedPreferenceValue =
    resolution.preference && !resolution.preferenceUnavailable ? resolution.preference : "";

  const handlePreferenceChange = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      const nextVal = e.target.value;
      setBusy(true);
      setErrorState(null);
      setStatusState(null);
      try {
        await client.setPreference(nextVal === "" ? null : nextVal);
        setStatusState({ kind: "preferenceUpdated" });
      } catch {
        setErrorState({ kind: "preferenceUpdate" });
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  const handleServerDefaultChange = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      if (revision < 0) {
        setErrorState({ kind: "inventoryNotReady" });
        return;
      }
      const nextLocale = e.target.value;
      setBusy(true);
      setErrorState(null);
      setStatusState(null);
      try {
        const res = await adminSetServerDefaultLocale({
          origin: effectiveOrigin,
          token,
          locale: nextLocale,
          expectedRevision: revision,
          fetchImpl,
        });
        if (!res.ok) {
          setErrorState(classifyMutationFailure(res, { kind: "serverDefaultUpdate" }));
          return;
        }
        await client.sync();
        setStatusState({ kind: "serverDefaultSet", locale: nextLocale });
      } catch {
        setErrorState({ kind: "serverDefaultUpdate" });
      } finally {
        setBusy(false);
      }
    },
    [client, effectiveOrigin, fetchImpl, revision, token],
  );

  const handleConfirmDeletePack = useCallback(
    async (locale: string) => {
      if (revision < 0) {
        setErrorState({ kind: "inventoryNotReady" });
        return;
      }
      setBusy(true);
      setErrorState(null);
      setStatusState(null);
      try {
        const res = await adminDeleteLanguagePack({
          origin: effectiveOrigin,
          token,
          locale,
          expectedRevision: revision,
          fetchImpl,
        });
        if (!res.ok) {
          setErrorState(classifyMutationFailure(res, { kind: "packRemove", locale }));
          return;
        }
        setConfirmDeleteLocale(null);
        await client.sync();
        setStatusState({ kind: "packRemoved", locale });
      } catch {
        setErrorState({ kind: "packRemove", locale });
      } finally {
        setBusy(false);
      }
    },
    [client, effectiveOrigin, fetchImpl, revision, token],
  );

  const handleFileSelected = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setRawPackJson(text);
      setErrorState(null);
    } catch {
      setErrorState({ kind: "fileRead" });
    }
  }, []);

  const handlePreviewPack = useCallback(async () => {
    setPreview(null);
    setApproveLocalOrigin(false);
    setErrorState(null);
    setStatusState(null);
    setBusy(true);
    try {
      const result = await adminPreviewLanguagePack({ origin: effectiveOrigin, token, rawPackJson, fetchImpl });
      if (result.revision !== revision) {
        await client.sync();
        setErrorState({ kind: "inventoryNotReady" });
        return;
      }
      setPreview({ ...result, raw: rawPackJson, origin: effectiveOrigin, token });
    } catch {
      setErrorState({ kind: "packInstall" });
    } finally {
      setBusy(false);
    }
  }, [client, effectiveOrigin, fetchImpl, rawPackJson, revision, token]);

  const handleInstallPack = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (revision < 0) {
        setErrorState({ kind: "inventoryNotReady" });
        return;
      }
      if (!rawPackJson.trim()) {
        setErrorState({ kind: "emptyPackJson" });
        return;
      }
      if (!currentPreview || !approveLocalOrigin) {
        setErrorState({ kind: "packInstall" });
        return;
      }
      setBusy(true);
      setErrorState(null);
      setStatusState(null);
      try {
        const res = await adminInstallLanguagePack({
          origin: effectiveOrigin,
          token,
          rawPackJson,
          expectedRevision: currentPreview.revision,
          expectedDigest: currentPreview.pack.content_digest,
          replace: replaceExisting,
          approveLocalOrigin,
          fetchImpl,
        });
        if (!res.ok) {
          setErrorState(classifyMutationFailure(res, { kind: "packInstall" }));
          return;
        }
        await client.sync();
        setRawPackJson("");
        setReplaceExisting(false);
        setApproveLocalOrigin(false);
        setStatusState({ kind: "packInstalled" });
      } catch {
        setErrorState({ kind: "packInstall" });
      } finally {
        setBusy(false);
      }
    },
    [approveLocalOrigin, currentPreview, client, effectiveOrigin, fetchImpl, rawPackJson, replaceExisting, revision, token],
  );

  const offlineSuffix = offlineFallback
    ? activeDigest
      ? t("settings.language.offlineDigestVerified")
      : t("settings.language.offlineFallback")
    : "";

  return (
    <section
      className="settings-section"
      aria-label={t("settings.language.sectionAria")}
      data-testid="language-settings-panel"
    >
      <div className="settings-card">
        <h3 style={{ margin: "0 0 6px", fontSize: "14px", color: "var(--ink)" }}>
          {t("settings.language.title")}
        </h3>
        <p style={{ margin: "0 0 12px", fontSize: "12.5px", color: "var(--sub)" }}>
          {t("settings.language.activePrefix")}{" "}
          <strong>{formatLocaleDisplay(t, resolution.effectiveLocale, packs)}</strong>
          {offlineSuffix}
        </p>

        {resolution.showSelector ? (
          <div className="settings-row" style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <label htmlFor="hc-user-locale-select" style={{ fontSize: "13px", color: "var(--ink)" }}>
              {t("settings.language.selectorLabel")}
            </label>
            <select
              id="hc-user-locale-select"
              data-testid="user-locale-select"
              aria-label={t("settings.language.selectorAria")}
              value={selectedPreferenceValue}
              disabled={busy}
              onChange={handlePreferenceChange}
              style={{
                padding: "6px 10px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                background: "var(--bg)",
                color: "var(--ink)",
                fontSize: "13px",
              }}
            >
              <option value="">
                {formatCoreMessage(t, "settings.language.followServerDefault", {
                  locale: formatLocaleDisplay(t, resolution.serverDefault, packs),
                })}
              </option>
              <option value={ENGLISH_LOCALE}>{t("settings.language.englishLabel")}</option>
              {packs.map((pack) => (
                <option key={pack.locale} value={pack.locale}>
                  {formatPackLabel(pack)}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p
            data-testid="zero-packs-notice"
            style={{ margin: 0, fontSize: "12.5px", color: "var(--sub)" }}
          >
            {t("settings.language.zeroPacksNotice")}
          </p>
        )}

        {resolution.preferenceUnavailable && resolution.preference && (
          <p
            role="status"
            data-testid="dormant-preference-notice"
            style={{
              margin: "10px 0 0",
              padding: "8px 10px",
              borderRadius: "6px",
              background: "var(--panel)",
              border: "1px solid var(--line)",
              fontSize: "12px",
              color: "var(--sub)",
            }}
          >
            {formatCoreMessage(t, "settings.language.dormantNotice", {
              preference: resolution.preference,
              effective: formatLocaleDisplay(t, resolution.effectiveLocale, packs),
            })}
          </p>
        )}
      </div>

      {statusState && (
        <p role="status" data-testid="language-status" style={{ fontSize: "12.5px", color: "var(--accent)", margin: "8px 0" }}>
          {renderLanguagePanelStatus(t, statusState)}
        </p>
      )}
      {errorState && (
        <p role="alert" data-testid="language-error" style={{ fontSize: "12.5px", color: "var(--danger, #e5534b)", margin: "8px 0" }}>
          {renderLanguagePanelError(t, errorState)}
        </p>
      )}

      {isAdmin && (
        <div className="settings-card" data-testid="admin-localization-section" style={{ marginTop: "14px" }}>
          <h3 style={{ margin: "0 0 8px", fontSize: "14px", color: "var(--ink)" }}>
            {t("settings.language.admin.title")}
          </h3>
          {!inventoryReady && (
            <p data-testid="localization-inventory-loading" role="status" style={{ fontSize: "12px", color: "var(--muted)" }}>
              {t("settings.language.admin.loadingHint")}
            </p>
          )}

          <div className="settings-row" style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "14px" }}>
            <label htmlFor="hc-server-default-locale" style={{ fontSize: "13px", color: "var(--ink)" }}>
              {t("settings.language.admin.serverDefaultLabel")}
            </label>
            <select
              id="hc-server-default-locale"
              data-testid="server-default-locale-select"
              aria-label={t("settings.language.admin.serverDefaultAria")}
              value={resolution.serverDefault}
              disabled={busy || !inventoryReady}
              onChange={handleServerDefaultChange}
              style={{
                padding: "6px 10px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                background: "var(--bg)",
                color: "var(--ink)",
                fontSize: "13px",
              }}
            >
              <option value={ENGLISH_LOCALE}>{t("settings.language.englishLabel")}</option>
              {packs.map((pack) => (
                <option key={pack.locale} value={pack.locale}>
                  {formatPackLabel(pack)}
                </option>
              ))}
            </select>
          </div>

          <div style={{ marginBottom: "14px" }}>
            <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--ink)", marginBottom: "6px" }}>
              {formatCoreMessage(t, "settings.language.admin.installedPacksHeading", { count: packs.length })}
            </div>
            {packs.length === 0 ? (
              <p style={{ margin: 0, fontSize: "12px", color: "var(--sub)" }}>
                {t("settings.language.admin.noInstalledPacks")}
              </p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "8px" }}>
                {packs.map((pack) => {
                  const isConfirming = confirmDeleteLocale === pack.locale;
                  const provenance = pack.local_origin
                    ? "local_origin"
                    : pack.publisher || t("settings.language.admin.provenanceVerified");
                  return (
                    <li
                      key={pack.locale}
                      data-testid={`installed-pack-${pack.locale}`}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                        padding: "8px 10px",
                        borderRadius: "6px",
                        border: "1px solid var(--line)",
                        fontSize: "12px",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
                        <div>
                          <div style={{ fontWeight: 600, color: "var(--ink)" }}>
                            {pack.display_name} ({pack.locale}) · v{pack.version} · {pack.direction.toUpperCase()}
                          </div>
                          <div style={{ color: "var(--sub)", fontFamily: '"Geist Mono Local", monospace', fontSize: "11px" }}>
                            {formatCoreMessage(t, "settings.language.admin.packMeta", {
                              provenance,
                              translated: pack.translated_keys,
                              reference: pack.reference_keys,
                              digest: pack.content_digest.slice(0, 12),
                            })}
                          </div>
                        </div>
                        {!isConfirming && (
                          <button
                            type="button"
                            data-testid={`delete-pack-${pack.locale}`}
                            disabled={busy || !inventoryReady}
                            onClick={() => {
                              setErrorState(null);
                              setStatusState(null);
                              setConfirmDeleteLocale(pack.locale);
                            }}
                            style={{
                              padding: "4px 10px",
                              borderRadius: "6px",
                              border: "1px solid var(--line)",
                              background: "transparent",
                              color: "var(--danger, #e5534b)",
                              cursor: busy ? "not-allowed" : "pointer",
                              fontSize: "12px",
                            }}
                          >
                            {t("settings.language.admin.removeAction")}
                          </button>
                        )}
                      </div>

                      {isConfirming && (
                        <LanguagePackDeleteConfirmation
                          pack={pack}
                          busy={busy}
                          inventoryReady={inventoryReady}
                          onConfirm={(loc) => void handleConfirmDeletePack(loc)}
                          onCancel={() => setConfirmDeleteLocale(null)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <form onSubmit={handleInstallPack} data-testid="install-pack-form" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--ink)" }}>
              {t("settings.language.admin.installHeading")}
            </div>
            <input
              type="file"
              accept=".json,application/json"
              aria-label={t("settings.language.admin.fileInputAria")}
              disabled={busy || !inventoryReady}
              onChange={handleFileSelected}
            />
            <textarea
              aria-label={t("settings.language.admin.textareaAria")}
              rows={4}
              placeholder={t("settings.language.admin.textareaPlaceholder")}
              value={rawPackJson}
              disabled={busy || !inventoryReady}
              onChange={(e) => setRawPackJson(e.target.value)}
              style={{
                width: "100%",
                padding: "8px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                background: "var(--bg)",
                color: "var(--ink)",
                fontFamily: '"Geist Mono Local", monospace',
                fontSize: "11.5px",
              }}
            />
            <div>
              <button type="button" className="secondary" data-testid="preview-language-pack" disabled={busy || !inventoryReady || !rawPackJson.trim()} onClick={() => void handlePreviewPack()}>
                {t("settings.language.admin.previewAction")}
              </button>
            </div>
            {currentPreview && (
              <div data-testid="language-pack-preview" style={{ overflowWrap: "anywhere", fontSize: "12px" }}>
                <strong>{currentPreview.pack.display_name} ({currentPreview.pack.locale}) · {currentPreview.pack.package_id} · v{currentPreview.pack.version}</strong>
                <div>{formatCoreMessage(t, "settings.language.admin.packMeta", { provenance: "local_origin", translated: currentPreview.pack.translated_keys, reference: currentPreview.pack.reference_keys, digest: currentPreview.pack.content_digest })}</div>
                <p>{ENGLISH_REFERENCE_LOOKUP("settings.language.admin.previewWarning")}</p>
              </div>
            )}
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--ink)" }}>
              <input
                type="checkbox"
                checked={Boolean(currentPreview && approveLocalOrigin)}
                disabled={busy || !inventoryReady || !currentPreview}
                onChange={(e) => setApproveLocalOrigin(e.target.checked)}
              />
              {t("settings.language.admin.approveLocalOrigin")}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--ink)" }}>
              <input
                type="checkbox"
                checked={replaceExisting}
                disabled={busy || !inventoryReady}
                onChange={(e) => setReplaceExisting(e.target.checked)}
              />
              {t("settings.language.admin.replaceExisting")}
            </label>
            <div>
              <button
                type="submit"
                disabled={busy || !inventoryReady || !currentPreview || !approveLocalOrigin}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  border: "none",
                  background: "var(--accent)",
                  color: "#fff",
                  cursor: busy || !rawPackJson.trim() ? "not-allowed" : "pointer",
                  fontSize: "12.5px",
                  fontWeight: 600,
                }}
              >
                {busy ? t("settings.language.admin.working") : t("settings.language.admin.installAction")}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
