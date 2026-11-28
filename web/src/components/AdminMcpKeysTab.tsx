"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Key,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
} from "lucide-react";
import { copyToClipboard } from "@/lib/sound";
import {
  MCP_PRESET_META,
  MCP_PRESET_SCOPES,
  MCP_SCOPE_GROUPS,
  buildCreateMCPKeyPayload,
  buildMcpConnectionSnippets,
  filterAssignableScopes,
  formatUnixTimestamp,
  getPresetsForRole,
  isAdminOnlyScope,
  resolveKeyStatus,
  type AdminChannelOption,
  type AdminMemberOption,
  type MCPAPIKeyRecord,
  type MCPScope,
  type MCPScopePreset,
} from "@/lib/mcp-admin";

interface CreatedKeyReveal {
  key: MCPAPIKeyRecord;
  apiKey: string;
}

export function AdminMcpKeysTab({
  token,
  currentUserId,
  members,
  channels,
  isOpen,
}: {
  token?: string;
  currentUserId: string;
  members: AdminMemberOption[];
  channels: AdminChannelOption[];
  isOpen: boolean;
}) {
  const [keys, setKeys] = useState<MCPAPIKeyRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  // Create key form state
  const [keyName, setKeyName] = useState("");
  const [ownerUserId, setOwnerUserId] = useState(currentUserId);
  const [selectedPreset, setSelectedPreset] = useState<MCPScopePreset | "custom">("kanban");
  const [selectedScopes, setSelectedScopes] = useState<MCPScope[]>([...MCP_PRESET_SCOPES.kanban]);
  const [showCustomScopes, setShowCustomScopes] = useState(false);
  const [allowedChannels, setAllowedChannels] = useState<string[]>([]);
  const [expiryMode, setExpiryMode] = useState<"never" | "24" | "168" | "720" | "2160" | "custom">("720");
  const [customExpiryHours, setCustomExpiryHours] = useState("72");
  const [creating, setCreating] = useState(false);

  // One-time secret reveal stays purely in React memory
  const [createdSecret, setCreatedSecret] = useState<CreatedKeyReveal | null>(null);
  const [showSnippets, setShowSnippets] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Revoke confirmation
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const memberMap = useMemo(() => {
    const map = new Map<string, AdminMemberOption>();
    for (const m of members) map.set(m.user_id, m);
    return map;
  }, [members]);

  const channelMap = useMemo(() => {
    const map = new Map<string, AdminChannelOption>();
    for (const c of channels) map.set(c.channel_id, c);
    return map;
  }, [channels]);

  const selectedOwner = memberMap.get(ownerUserId);
  const selectedOwnerRole = selectedOwner?.role ?? "member";
  const availablePresets = useMemo(() => getPresetsForRole(selectedOwnerRole), [selectedOwnerRole]);

  useEffect(() => {
    if (!ownerUserId && currentUserId) {
      setOwnerUserId(currentUserId);
    }
  }, [currentUserId, ownerUserId]);

  // Drop admin-only scopes when switching owner to non-admin/bot
  useEffect(() => {
    setSelectedScopes((prev) => filterAssignableScopes(selectedOwnerRole, prev));
    if (selectedPreset !== "custom" && !availablePresets.includes(selectedPreset)) {
      setSelectedPreset("bot");
      setSelectedScopes([...MCP_PRESET_SCOPES.bot]);
    }
  }, [selectedOwnerRole, availablePresets, selectedPreset]);

  // Clear one-time secrets when modal closes
  useEffect(() => {
    if (!isOpen) {
      setCreatedSecret(null);
      setShowSnippets(false);
      setConfirmRevokeId(null);
    }
  }, [isOpen]);

  const fetchKeys = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/mcp-keys", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Ошибка загрузки ключей (${res.status})`);
      }
      setKeys(Array.isArray(data?.keys) ? data.keys : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить MCP-ключи");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (isOpen && token) {
      fetchKeys();
    }
  }, [isOpen, token, fetchKeys]);

  const markCopied = (id: string, value: string) => {
    copyToClipboard(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
  };

  const applyPreset = (preset: MCPScopePreset) => {
    setSelectedPreset(preset);
    setSelectedScopes(filterAssignableScopes(selectedOwnerRole, MCP_PRESET_SCOPES[preset]));
  };

  const toggleScope = (scope: MCPScope) => {
    if (selectedOwnerRole !== "admin" && isAdminOnlyScope(scope)) return;
    setSelectedPreset("custom");
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const toggleChannel = (channelId: string) => {
    setAllowedChannels((prev) =>
      prev.includes(channelId) ? prev.filter((c) => c !== channelId) : [...prev, channelId],
    );
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || creating) return;
    setError(null);

    let expiresInHours: number | null = null;
    if (expiryMode === "custom") {
      expiresInHours = Number.parseInt(customExpiryHours.trim(), 10);
    } else if (expiryMode !== "never") {
      expiresInHours = Number.parseInt(expiryMode, 10);
    }

    const built = buildCreateMCPKeyPayload({
      name: keyName,
      ownerUserId,
      ownerRole: selectedOwnerRole,
      scopes: selectedScopes,
      allowedChannels,
      expiresInHours,
    });
    if (!built.ok) {
      setError(built.error);
      return;
    }

    setCreating(true);
    try {
      const res = await fetch("/api/admin/mcp-keys", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(built.payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Ошибка создания ключа (${res.status})`);
      }
      if (data?.key && typeof data?.api_key === "string") {
        setCreatedSecret({ key: data.key, apiKey: data.api_key });
        setShowSnippets(false);
      }
      setKeyName("");
      setAllowedChannels([]);
      await fetchKeys();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Не удалось создать MCP-ключ");
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!token || revokingId) return;
    setRevokingId(keyId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/mcp-keys/${encodeURIComponent(keyId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Ошибка отзыва ключа (${res.status})`);
      }
      setConfirmRevokeId(null);
      await fetchKeys();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Не удалось отозвать ключ");
    } finally {
      setRevokingId(null);
    }
  };

  const activeCount = useMemo(
    () => keys.filter((k) => resolveKeyStatus(k) === "active").length,
    [keys],
  );
  const visibleKeys = useMemo(
    () => (showRevoked ? keys : keys.filter((k) => resolveKeyStatus(k) === "active")),
    [keys, showRevoked],
  );

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8080";
  const snippets = useMemo(
    () => (createdSecret ? buildMcpConnectionSnippets(origin, createdSecret.apiKey) : null),
    [createdSecret, origin],
  );

  return (
    <div className="space-y-5" data-testid="admin-mcp-keys-panel">
      {/* Summary & refresh bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-700/80 bg-[#1e1f22] px-4 py-3">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div>
            <span className="text-zinc-400">Всего ключей: </span>
            <span className="font-bold text-white">{keys.length}</span>
          </div>
          <div>
            <span className="text-zinc-400">Активных: </span>
            <span className="font-bold text-emerald-400">{activeCount}</span>
          </div>
          <div>
            <span className="text-zinc-400">Отозванных / истёкших: </span>
            <span className="font-bold text-zinc-300">{keys.length - activeCount}</span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={showRevoked}
              onChange={(e) => setShowRevoked(e.target.checked)}
              className="rounded border-zinc-600 bg-zinc-800 accent-indigo-500"
            />
            Показать отозванные
          </label>
          <button
            type="button"
            onClick={fetchKeys}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Обновить
          </button>
        </div>
      </div>

      {error && (
        <div
          data-testid="mcp-keys-error"
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300"
        >
          {error}
        </div>
      )}

      {/* One-time created key secret banner */}
      {createdSecret && (
        <div
          data-testid="mcp-created-secret-banner"
          className="rounded-xl border border-emerald-500/50 bg-emerald-950/30 p-4 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                <Key className="h-4 w-4" />
                Ключ «{createdSecret.key.name}» создан
              </div>
              <p className="mt-1 text-xs text-zinc-300">
                Сохраните этот секретный ключ сейчас — повторно посмотреть его после закрытия будет невозможно.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreatedSecret(null)}
              className="rounded-lg bg-zinc-800/80 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-700 hover:text-white"
            >
              Скрыть ключ
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-[#1e1f22] px-3 py-2">
            <code
              data-testid="mcp-created-secret-value"
              className="flex-1 break-all font-mono text-xs text-emerald-300 select-all"
            >
              {createdSecret.apiKey}
            </code>
            <button
              type="button"
              onClick={() => markCopied("secret", createdSecret.apiKey)}
              className="flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              {copiedId === "secret" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedId === "secret" ? "Скопировано" : "Копировать"}
            </button>
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowSnippets((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-medium text-emerald-300 hover:text-emerald-200"
            >
              <Terminal className="h-3.5 w-3.5" />
              Как подключить (curl / PowerShell / MCP config)
              {showSnippets ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            {showSnippets && snippets && (
              <div className="mt-2.5 space-y-2.5 text-xs">
                {[
                  { id: "curl", label: "curl (Streamable HTTP POST /mcp)", value: snippets.curlCmd },
                  { id: "ps", label: "PowerShell", value: snippets.powershellCmd },
                  { id: "stdio", label: "stdio config (hypercord-mcp)", value: snippets.stdioConfigJson },
                ].map((item) => (
                  <div key={item.id} className="rounded-lg border border-zinc-700/80 bg-[#1e1f22] p-2.5">
                    <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-zinc-400">
                      <span>{item.label}</span>
                      <button
                        type="button"
                        onClick={() => markCopied(item.id, item.value)}
                        className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                      >
                        {copiedId === item.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedId === item.id ? "Скопировано" : "Копировать"}
                      </button>
                    </div>
                    <pre className="overflow-x-auto font-mono text-[11px] text-zinc-200 whitespace-pre-wrap break-all">
                      {item.value}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create Key Form */}
      <form
        onSubmit={handleCreateKey}
        className="rounded-xl border border-zinc-700/80 bg-[#1e1f22] p-4 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Plus className="h-4 w-4 text-indigo-400" />
            Выпустить новый MCP-ключ
          </h3>
          <span className="text-[11px] text-zinc-400">SHA-256 на сервере • Заголовок Authorization: Bearer</span>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-zinc-400">Название ключа</label>
            <input
              data-testid="mcp-key-name-input"
              type="text"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="Например: cursor-kanban"
              maxLength={80}
              className="w-full rounded-lg border border-zinc-700 bg-[#2b2d31] px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-zinc-400">Владелец</label>
            <select
              data-testid="mcp-key-owner-select"
              value={ownerUserId}
              onChange={(e) => setOwnerUserId(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-[#2b2d31] px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            >
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  @{m.username} ({m.is_bot ? "bot" : m.role})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-zinc-400">Срок действия</label>
            <div className="flex gap-2">
              <select
                value={expiryMode}
                onChange={(e) => setExpiryMode(e.target.value as typeof expiryMode)}
                className="w-full rounded-lg border border-zinc-700 bg-[#2b2d31] px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value="24">24 часа</option>
                <option value="168">7 дней</option>
                <option value="720">30 дней</option>
                <option value="2160">90 дней</option>
                <option value="never">Бессрочный</option>
                <option value="custom">Свой (часы)</option>
              </select>
              {expiryMode === "custom" && (
                <input
                  type="number"
                  min={1}
                  max={87600}
                  value={customExpiryHours}
                  onChange={(e) => setCustomExpiryHours(e.target.value)}
                  className="w-24 rounded-lg border border-zinc-700 bg-[#2b2d31] px-2.5 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                />
              )}
            </div>
          </div>
        </div>

        {/* Presets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-zinc-400">Профиль прав (Preset)</span>
            <span className="text-[11px] text-zinc-400">Выбрано прав: {selectedScopes.length}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {availablePresets.map((preset) => {
              const active = selectedPreset === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  title={MCP_PRESET_META[preset].description}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    active
                      ? "border-indigo-500 bg-indigo-600/25 text-indigo-200"
                      : "border-zinc-700 bg-[#2b2d31] text-zinc-300 hover:border-zinc-500"
                  }`}
                >
                  {MCP_PRESET_META[preset].label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShowCustomScopes((v) => !v)}
              className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-[#2b2d31] px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-500"
            >
              Настроить права вручную
              {showCustomScopes ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
          {selectedOwnerRole !== "admin" && (
            <div className="flex items-center gap-1.5 text-[11px] text-amber-300/90">
              <Lock className="h-3 w-3 shrink-0" />
              Для владельца с ролью «{selectedOwnerRole}» административные права (users:write, bots:write, channels:write, keys:admin) недоступны.
            </div>
          )}
        </div>

        {/* Granular scopes grid */}
        {showCustomScopes && (
          <div className="grid gap-3 rounded-lg border border-zinc-700/70 bg-[#2b2d31]/70 p-3 md:grid-cols-2">
            {MCP_SCOPE_GROUPS.map((group) => (
              <div key={group.id} className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase text-zinc-400">{group.label}</div>
                <div className="space-y-1">
                  {group.scopes.map(({ scope, label }) => {
                    const adminOnly = isAdminOnlyScope(scope);
                    const disabled = adminOnly && selectedOwnerRole !== "admin";
                    const checked = selectedScopes.includes(scope);
                    return (
                      <label
                        key={scope}
                        className={`flex items-center justify-between gap-2 rounded px-2 py-1 text-xs ${
                          disabled
                            ? "cursor-not-allowed opacity-45"
                            : "cursor-pointer hover:bg-zinc-700/40"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            disabled={disabled}
                            checked={checked}
                            onChange={() => toggleScope(scope)}
                            className="rounded border-zinc-600 bg-zinc-800 accent-indigo-500"
                          />
                          <span className="truncate text-zinc-200">{label}</span>
                        </span>
                        <code className="shrink-0 font-mono text-[10px] text-zinc-400">{scope}</code>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Channel restriction */}
        {channels.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase text-zinc-400">
                Ограничение по каналам (опционально)
              </span>
              <span className="text-[11px] text-zinc-400">
                {allowedChannels.length === 0 ? "Все доступные каналы" : `Выбрано: ${allowedChannels.length}`}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {channels.map((ch) => {
                const selected = allowedChannels.includes(ch.channel_id);
                return (
                  <button
                    key={ch.channel_id}
                    type="button"
                    onClick={() => toggleChannel(ch.channel_id)}
                    className={`rounded-md border px-2 py-1 text-xs transition ${
                      selected
                        ? "border-emerald-500 bg-emerald-600/20 text-emerald-200"
                        : "border-zinc-700 bg-[#2b2d31] text-zinc-300 hover:border-zinc-500"
                    }`}
                  >
                    #{ch.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button
            data-testid="mcp-key-create-btn"
            type="submit"
            disabled={creating}
            className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Key className="h-3.5 w-3.5" />
            {creating ? "Создание..." : "Создать MCP-ключ"}
          </button>
        </div>
      </form>

      {/* Existing keys list */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
          Выпущенные ключи ({visibleKeys.length})
        </h3>

        {loading && keys.length === 0 ? (
          <div className="rounded-xl border border-zinc-700/80 bg-[#1e1f22] p-6 text-center text-xs text-zinc-400">
            Загрузка MCP-ключей...
          </div>
        ) : visibleKeys.length === 0 ? (
          <div className="rounded-xl border border-zinc-700/80 bg-[#1e1f22] p-6 text-center text-xs text-zinc-400">
            {showRevoked ? "MCP-ключи ещё не создавались." : "Нет активных MCP-ключей."}
          </div>
        ) : (
          <div className="space-y-2">
            {visibleKeys.map((k) => {
              const status = resolveKeyStatus(k);
              const owner = memberMap.get(k.owner_user_id);
              return (
                <div
                  key={k.key_id}
                  data-testid={`mcp-key-row-${k.key_id}`}
                  className="rounded-xl border border-zinc-700/80 bg-[#1e1f22] p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-sm text-white">{k.name}</span>
                        <code className="rounded bg-[#2b2d31] px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                          {k.key_prefix}...
                        </code>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            status === "active"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : status === "revoked"
                                ? "bg-rose-500/20 text-rose-300"
                                : "bg-amber-500/20 text-amber-300"
                          }`}
                        >
                          {status === "active" ? "Активен" : status === "revoked" ? "Отозван" : "Истёк"}
                        </span>
                        {k.bot_id && (
                          <span className="rounded bg-emerald-600/25 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                            BOT
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                        <span>
                          Владелец:{" "}
                          <span className="text-zinc-200">
                            @{owner?.username || k.owner_user_id}
                          </span>
                        </span>
                        <span>Создан: {formatUnixTimestamp(k.created_at)}</span>
                        <span>Использован: {formatUnixTimestamp(k.last_used_at)}</span>
                        {k.expires_at && <span>Истекает: {formatUnixTimestamp(k.expires_at)}</span>}
                        {k.revoked_at && <span className="text-rose-300">Отозван: {formatUnixTimestamp(k.revoked_at)}</span>}
                      </div>
                    </div>

                    {status === "active" && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {confirmRevokeId === k.key_id ? (
                          <>
                            <button
                              type="button"
                              disabled={revokingId === k.key_id}
                              onClick={() => handleRevokeKey(k.key_id)}
                              className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                            >
                              {revokingId === k.key_id ? "Отзыв..." : "Подтвердить"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(null)}
                              className="rounded-lg bg-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-600"
                            >
                              Отмена
                            </button>
                          </>
                        ) : (
                          <button
                            data-testid={`mcp-key-revoke-${k.key_id}`}
                            type="button"
                            onClick={() => setConfirmRevokeId(k.key_id)}
                            className="flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Отозвать
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
                      <Shield className="h-3 w-3" /> Права:
                    </span>
                    {k.scopes.map((s) => (
                      <code
                        key={s}
                        className="rounded bg-[#2b2d31] px-1.5 py-0.5 font-mono text-[10px] text-indigo-300"
                      >
                        {s}
                      </code>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                    <span>Каналы:</span>
                    {k.allowed_channels.length === 0 ? (
                      <span className="text-zinc-300">Все доступные</span>
                    ) : (
                      k.allowed_channels.map((chId) => (
                        <span
                          key={chId}
                          className="rounded bg-[#2b2d31] px-1.5 py-0.5 text-[10px] text-emerald-300"
                        >
                          #{channelMap.get(chId)?.name || chId}
                        </span>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
