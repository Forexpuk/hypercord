"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  type FetchLike,
  type LocalizationCatalogClient,
  type LocalizationClientState,
  type ServerLanguagePackMeta,
} from "@/lib/localization/catalog-client";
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

export interface AdminMutationResult {
  ok: boolean;
  status: number;
  error?: string;
}

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

async function readErrorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: unknown };
    if (typeof data?.error === "string" && data.error.trim() !== "") {
      return data.error.trim();
    }
  } catch {
    // Fall back to HTTP status text.
  }
  return `Request failed (HTTP ${resp.status})`;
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
    return { ok: false, status: resp.status, error: await readErrorMessage(resp) };
  }
  return { ok: true, status: resp.status };
}

/**
 * Send POST /api/admin/localization/packs with raw JSON text, revision fencing,
 * and explicit local_origin / replace flags.
 */
export async function adminInstallLanguagePack(params: {
  origin: string;
  token: string;
  rawPackJson: string;
  expectedRevision: number;
  replace: boolean;
  approveLocalOrigin: boolean;
  fetchImpl?: FetchLike;
}): Promise<AdminMutationResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawPackJson);
  } catch {
    return { ok: false, status: 0, error: "Invalid JSON syntax in language pack." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 0, error: "Language pack must be a JSON object." };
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
    body: `{"pack":${params.rawPackJson},"expected_revision":${JSON.stringify(params.expectedRevision)},"replace":${JSON.stringify(params.replace)},"approve_local_origin":${JSON.stringify(params.approveLocalOrigin)}}`,
  });
  if (!resp.ok) {
    return { ok: false, status: resp.status, error: await readErrorMessage(resp) };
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
    return { ok: false, status: resp.status, error: await readErrorMessage(resp) };
  }
  return { ok: true, status: resp.status };
}

function formatPackLabel(pack: ServerLanguagePackMeta): string {
  return `${pack.display_name} (${pack.locale})`;
}

function formatLocaleDisplay(locale: string, packs: readonly ServerLanguagePackMeta[]): string {
  if (locale === ENGLISH_LOCALE) return "English (en)";
  const match = packs.find((p) => p.locale === locale);
  return match ? formatPackLabel(match) : locale;
}

/**
 * Core Settings panel for runtime language selection and admin pack management.
 *
 * Invariants:
 * - Zero non-English packs installed => user language selector is omitted.
 * - Explicit user choice is persisted per account; dormant preferences are
 *   surfaced when their pack is unavailable without clearing them.
 * - Admin controls (server default, install/update, delete) render only when
 *   isAdmin is true and pass expected_revision to prevent stale overwrites.
 */
export function LanguageSettingsPanel({
  client,
  token = "",
  serverOrigin,
  isAdmin,
  fetchImpl,
}: LanguageSettingsPanelProps) {
  const [locState, setLocState] = useState<LocalizationClientState>(() => client.getState());
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Admin install form state
  const [rawPackJson, setRawPackJson] = useState("");
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [approveLocalOrigin, setApproveLocalOrigin] = useState(false);

  useEffect(() => {
    setLocState(client.getState());
    return client.subscribe((next) => setLocState(next));
  }, [client]);

  const effectiveOrigin = serverOrigin ?? locState.instanceOrigin;
  const { resolution, packs, revision, offlineFallback } = locState;
  const inventoryReady = revision >= 0;

  const selectedPreferenceValue =
    resolution.preference && !resolution.preferenceUnavailable ? resolution.preference : "";

  const handlePreferenceChange = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      const nextVal = e.target.value;
      setBusy(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        await client.setPreference(nextVal === "" ? null : nextVal);
        setStatusMessage("Language preference updated.");
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to update language preference.");
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  const handleServerDefaultChange = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      if (revision < 0) {
        setErrorMessage("Localization inventory is not loaded yet. Please retry after it finishes loading.");
        return;
      }
      const nextLocale = e.target.value;
      setBusy(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await adminSetServerDefaultLocale({
          origin: effectiveOrigin,
          token,
          locale: nextLocale,
          expectedRevision: revision,
          fetchImpl,
        });
        if (!res.ok) {
          setErrorMessage(res.error ?? "Failed to update server default language.");
          return;
        }
        await client.sync();
        setStatusMessage(`Server default language set to ${nextLocale}.`);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to update server default language.");
      } finally {
        setBusy(false);
      }
    },
    [client, effectiveOrigin, fetchImpl, revision, token],
  );

  const handleDeletePack = useCallback(
    async (locale: string) => {
      if (revision < 0) {
        setErrorMessage("Localization inventory is not loaded yet. Please retry after it finishes loading.");
        return;
      }
      setBusy(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await adminDeleteLanguagePack({
          origin: effectiveOrigin,
          token,
          locale,
          expectedRevision: revision,
          fetchImpl,
        });
        if (!res.ok) {
          setErrorMessage(res.error ?? `Failed to remove language pack (${locale}).`);
          return;
        }
        await client.sync();
        setStatusMessage(`Removed language pack (${locale}).`);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : `Failed to remove language pack (${locale}).`);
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
      setErrorMessage(null);
    } catch {
      setErrorMessage("Failed to read selected file.");
    }
  }, []);

  const handleInstallPack = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (revision < 0) {
        setErrorMessage("Localization inventory is not loaded yet. Please retry after it finishes loading.");
        return;
      }
      if (!rawPackJson.trim()) {
        setErrorMessage("Select or paste a language pack JSON file first.");
        return;
      }
      setBusy(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await adminInstallLanguagePack({
          origin: effectiveOrigin,
          token,
          rawPackJson,
          expectedRevision: revision,
          replace: replaceExisting,
          approveLocalOrigin,
          fetchImpl,
        });
        if (!res.ok) {
          setErrorMessage(res.error ?? "Failed to install language pack.");
          return;
        }
        await client.sync();
        setRawPackJson("");
        setReplaceExisting(false);
        setApproveLocalOrigin(false);
        setStatusMessage("Language pack installed.");
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to install language pack.");
      } finally {
        setBusy(false);
      }
    },
    [approveLocalOrigin, client, effectiveOrigin, fetchImpl, rawPackJson, replaceExisting, revision, token],
  );

  return (
    <section
      className="settings-section"
      aria-label="Language settings"
      data-testid="language-settings-panel"
    >
      <div className="settings-card">
        <h3 style={{ margin: "0 0 6px", fontSize: "14px", color: "var(--ink)" }}>
          Interface Language
        </h3>
        <p style={{ margin: "0 0 12px", fontSize: "12.5px", color: "var(--sub)" }}>
          Active language: <strong>{formatLocaleDisplay(resolution.effectiveLocale, packs)}</strong>
          {offlineFallback ? " (offline verified cache)" : ""}
        </p>

        {resolution.showSelector ? (
          <div className="settings-row" style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <label htmlFor="hc-user-locale-select" style={{ fontSize: "13px", color: "var(--ink)" }}>
              Language
            </label>
            <select
              id="hc-user-locale-select"
              data-testid="user-locale-select"
              aria-label="Interface language"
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
                Follow server default ({formatLocaleDisplay(resolution.serverDefault, packs)})
              </option>
              <option value={ENGLISH_LOCALE}>English (en)</option>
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
            English (en) is the embedded default. Additional language options appear automatically when an administrator installs a language pack.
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
            Your saved language preference ({resolution.preference}) is not currently installed on this server. Using{" "}
            {formatLocaleDisplay(resolution.effectiveLocale, packs)} until it becomes available again.
          </p>
        )}
      </div>

      {statusMessage && (
        <p role="status" data-testid="language-status" style={{ fontSize: "12.5px", color: "var(--accent)", margin: "8px 0" }}>
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p role="alert" data-testid="language-error" style={{ fontSize: "12.5px", color: "var(--danger, #e5534b)", margin: "8px 0" }}>
          {errorMessage}
        </p>
      )}

      {isAdmin && (
        <div className="settings-card" data-testid="admin-localization-section" style={{ marginTop: "14px" }}>
          <h3 style={{ margin: "0 0 8px", fontSize: "14px", color: "var(--ink)" }}>
            Server Language Packs (Admin)
          </h3>
          {!inventoryReady && (
            <p data-testid="localization-inventory-loading" role="status" style={{ fontSize: "12px", color: "var(--muted)" }}>
              Load the server localization inventory before changing the default locale or packs.
            </p>
          )}

          <div className="settings-row" style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "14px" }}>
            <label htmlFor="hc-server-default-locale" style={{ fontSize: "13px", color: "var(--ink)" }}>
              Server default
            </label>
            <select
              id="hc-server-default-locale"
              data-testid="server-default-locale-select"
              aria-label="Server default language"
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
              <option value={ENGLISH_LOCALE}>English (en)</option>
              {packs.map((pack) => (
                <option key={pack.locale} value={pack.locale}>
                  {formatPackLabel(pack)}
                </option>
              ))}
            </select>
          </div>

          <div style={{ marginBottom: "14px" }}>
            <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--ink)", marginBottom: "6px" }}>
              Installed packs ({packs.length})
            </div>
            {packs.length === 0 ? (
              <p style={{ margin: 0, fontSize: "12px", color: "var(--sub)" }}>
                No optional language packs installed.
              </p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "8px" }}>
                {packs.map((pack) => (
                  <li
                    key={pack.locale}
                    data-testid={`installed-pack-${pack.locale}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "12px",
                      padding: "8px 10px",
                      borderRadius: "6px",
                      border: "1px solid var(--line)",
                      fontSize: "12px",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, color: "var(--ink)" }}>
                        {pack.display_name} ({pack.locale}) · v{pack.version} · {pack.direction.toUpperCase()}
                      </div>
                      <div style={{ color: "var(--sub)", fontFamily: '"Geist Mono Local", monospace', fontSize: "11px" }}>
                        {pack.local_origin ? "local_origin" : (pack.publisher || "verified")} ·{" "}
                        {pack.translated_keys}/{pack.reference_keys} keys · sha256:{pack.content_digest.slice(0, 12)}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`delete-pack-${pack.locale}`}
                      disabled={busy || !inventoryReady}
                      onClick={() => handleDeletePack(pack.locale)}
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
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <form onSubmit={handleInstallPack} data-testid="install-pack-form" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--ink)" }}>
              Install or update language pack (JSON)
            </div>
            <input
              type="file"
              accept=".json,application/json"
              aria-label="Language pack JSON file"
              disabled={busy || !inventoryReady}
              onChange={handleFileSelected}
            />
            <textarea
              aria-label="Language pack JSON payload"
              rows={4}
              placeholder='{"schema_version": 1, "package_id": "...", "locale": "ja", ...}'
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
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--ink)" }}>
              <input
                type="checkbox"
                checked={approveLocalOrigin}
                disabled={busy || !inventoryReady}
                onChange={(e) => setApproveLocalOrigin(e.target.checked)}
              />
              Approve local-origin pack
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--ink)" }}>
              <input
                type="checkbox"
                checked={replaceExisting}
                disabled={busy || !inventoryReady}
                onChange={(e) => setReplaceExisting(e.target.checked)}
              />
              Replace existing pack for this locale
            </label>
            <div>
              <button
                type="submit"
                disabled={busy || !inventoryReady || !rawPackJson.trim()}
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
                {busy ? "Working..." : "Install pack"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
