"use client";

import React from "react";
import {
  createScopedModuleTranslator,
  MODULE_ENGLISH_LOCALE,
  validateModuleCatalogBundle,
} from "@/module-sdk/localization";

export const SERVER_MONITOR_CATALOG = validateModuleCatalogBundle("builtin.server-monitor", {
  en: {
    "mon.currentShort": "cur:",
    "mon.avgShort": "avg:",
    "mon.unitGb": "GB",
    "mon.unitMb": "MB",
    "mon.title": "Server and connection monitoring",
    "mon.closeAria": "Close monitoring",
    "mon.updateTitle": "Server updated to v{version}",
    "mon.updateDesc": "This tab is running v{version}. Reload the page to switch to the new version.",
    "mon.reload": "Reload",
    "mon.pingTitle": "Ping (RTT)",
    "mon.uptimeTitle": "Connection availability ({percent}%)",
    "mon.packetLossTitle": "Packet loss (WebRTC)",
    "mon.ramUsage": "Server RAM usage",
    "mon.pingWs": "Ping (RTT) / WS",
    "mon.disconnected": "Disconnected",
    "mon.goMemory": "Go memory (Alloc / Sys)",
    "mon.goroutinesCpu": "Goroutines / CPU",
    "mon.cores": "{count} cores",
    "mon.onlineMessages": "Online devices / Messages",
    "mon.uptimeSfu": "Uptime / Voice SFU",
    "mon.sfuPeers": " • SFU {count} peers",
    "mon.versionLabel": "Version (client / server)",
    "mon.sshFailed": "Failed SSH (boot / total)",
    "mon.sshLogMissing": "Host auth.log is not mounted",
  },
  locales: {
    ru: {
      "mon.currentShort": "тек:",
      "mon.avgShort": "ср:",
      "mon.unitGb": "ГБ",
      "mon.unitMb": "МБ",
      "mon.title": "Мониторинг сервера и связи",
      "mon.closeAria": "Закрыть мониторинг",
      "mon.updateTitle": "Сервер обновлён до v{version}",
      "mon.updateDesc": "Текущая вкладка работает на v{version}. Обновите страницу, чтобы переключиться на новую версию.",
      "mon.reload": "Обновить",
      "mon.pingTitle": "Пинг (RTT)",
      "mon.uptimeTitle": "Доступность связи ({percent}%)",
      "mon.packetLossTitle": "Потеря пакетов (WebRTC)",
      "mon.ramUsage": "Нагрузка RAM сервера",
      "mon.pingWs": "Пинг (RTT) / WS",
      "mon.disconnected": "Обрыв",
      "mon.goMemory": "Память Go (Alloc / Sys)",
      "mon.goroutinesCpu": "Горутины / CPU",
      "mon.cores": "{count} ядер",
      "mon.onlineMessages": "Онлайн-устройств / Сообщений",
      "mon.uptimeSfu": "Аптайм / Голос SFU",
      "mon.sfuPeers": " • SFU {count} уч.",
      "mon.versionLabel": "Версия (клиент / сервер)",
      "mon.sshFailed": "Неудачные SSH (запуск / всего)",
      "mon.sshLogMissing": "Лог хоста auth.log не смонтирован",
    },
  },
});
import { RefreshCw, ShieldAlert, X } from "lucide-react";
import type { ServerMetricsState } from "@/hooks/useWebSocketConnection";
import { isServerVersionNewer, normalizeVersionStr } from "@/module-sdk/version-display";

export interface TelemetryPoint {
  ts: number;
  pingMs: number;
  available: number; // 100 when connected, 0 when disconnected
  packetLossPct: number;
}

function SparklineChart({
  title,
  unit,
  values,
  avgValues,
  stroke,
  fill,
  maxHint,
  testId,
  currentLabel,
  avgLabel,
}: {
  title: string;
  unit: string;
  values: number[];
  avgValues?: number[];
  stroke: string;
  fill: string;
  maxHint?: number;
  testId: string;
  currentLabel: string;
  avgLabel: string;
}) {
  const safeVals = values.length > 0 ? values : [0];
  const latest = safeVals[safeVals.length - 1];
  const avgSrc = avgValues && avgValues.length > 0 ? avgValues : safeVals;
  const avg = avgSrc.reduce((a, b) => a + b, 0) / avgSrc.length;
  const maxVal = Math.max(maxHint ?? 1, ...safeVals);
  const w = 240;
  const h = 48;
  const stepX = safeVals.length > 1 ? w / (safeVals.length - 1) : w;

  const points = safeVals.map((v, idx) => {
    const x = safeVals.length > 1 ? idx * stepX : w;
    const clamped = Math.max(0, Math.min(maxVal, v));
    const y = h - 4 - (clamped / maxVal) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const lineD = safeVals.length > 1 ? `M ${points.join(" L ")}` : `M 0,${points[0].split(",")[1]} L ${w},${points[0].split(",")[1]}`;
  const areaD = `${lineD} L ${w},${h} L 0,${h} Z`;

  return (
    <div data-testid={testId} className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="font-semibold text-zinc-300">{title}</span>
        <span className="font-mono text-zinc-400">
          {currentLabel} <strong className="text-white">{latest.toFixed(unit === "ms" ? 0 : 1)}{unit}</strong> • {avgLabel} {avg.toFixed(unit === "ms" ? 0 : 1)}{unit}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-12 w-full overflow-visible">
        <path d={areaD} fill={fill} />
        <path d={lineD} fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function ServerMonitorModal({
  isOpen,
  onClose,
  locale = MODULE_ENGLISH_LOCALE,
  wsConnected,
  pingMs,
  packetLossPct,
  serverMetrics,
  clientVersion,
  telemetryHistory,
  formatDuration,
}: {
  isOpen: boolean;
  onClose: () => void;
  locale?: string;
  wsConnected: boolean;
  pingMs: number;
  packetLossPct: number;
  serverMetrics: ServerMetricsState | null;
  clientVersion: string;
  telemetryHistory: TelemetryPoint[];
  formatDuration: (sec: number) => string;
}) {
  if (!isOpen) return null;
  const tr = createScopedModuleTranslator(SERVER_MONITOR_CATALOG, locale);

  const normClient = normalizeVersionStr(clientVersion);
  const normServer = normalizeVersionStr(serverMetrics?.version);
  const updateAvailable = isServerVersionNewer(normServer, normClient);

  const pingSeries = telemetryHistory.map((p) => p.pingMs);
  const connectedPings = telemetryHistory.filter((p) => p.available > 0).map((p) => p.pingMs);
  const availSeries = telemetryHistory.map((p) => p.available);
  const lossSeries = telemetryHistory.map((p) => p.packetLossPct);
  const uptimePct =
    availSeries.length > 0 ? availSeries.reduce((a, b) => a + b, 0) / availSeries.length : wsConnected ? 100 : 0;

  const formatRAMSize = (mb: number) =>
    mb >= 1024 ? `${(mb / 1024).toFixed(2)} ${tr.t("mon.unitGb")}` : `${mb.toFixed(0)} ${tr.t("mon.unitMb")}`;
  const hasHostRAM = Boolean(
    serverMetrics?.ram_available &&
      typeof serverMetrics.ram_total_mb === "number" &&
      serverMetrics.ram_total_mb > 0,
  );
  const ramPct = hasHostRAM ? Math.max(0, Math.min(100, Number(serverMetrics?.ram_percent ?? 0))) : 0;
  const ramBarColor = ramPct >= 90 ? "bg-rose-500" : ramPct >= 70 ? "bg-amber-400" : "bg-emerald-400";
  const ramTextColor = ramPct >= 90 ? "text-rose-400" : ramPct >= 70 ? "text-amber-300" : "text-emerald-400";

  return (
    <div
      data-testid="server-monitor-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-zinc-700/90 bg-[#232329] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-white">{tr.t("mon.title")}</h3>
          <button type="button" aria-label={tr.t("mon.closeAria")} onClick={onClose} className="text-zinc-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Version mismatch update banner (Yellow hard-hat -> reload -> White hard-hat) */}
        {updateAvailable && (
          <div
            data-testid="monitor-update-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/60 bg-amber-500/15 px-3.5 py-2.5 text-xs text-amber-200"
          >
            <div>
              <div className="font-bold text-amber-300">{tr.format("mon.updateTitle", { version: normServer })}</div>
              <div className="text-[11px] text-amber-200/80">
                {tr.format("mon.updateDesc", { version: normClient })}
              </div>
            </div>
            <button
              type="button"
              data-testid="monitor-reload-client-btn"
              onClick={() => window.location.reload()}
              className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-zinc-950 hover:bg-amber-300"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {tr.t("mon.reload")}
            </button>
          </div>
        )}

        {/* Real-time Telemetry Sparklines */}
        <div className="space-y-2.5">
          <SparklineChart
            testId="chart-ping"
            title={tr.t("mon.pingTitle")}
            unit="ms"
            values={pingSeries.length ? pingSeries : [pingMs]}
            avgValues={connectedPings.length ? connectedPings : undefined}
            stroke="#34d399"
            fill="rgba(52, 211, 153, 0.14)"
            maxHint={120}
            currentLabel={tr.t("mon.currentShort")}
            avgLabel={tr.t("mon.avgShort")}
          />
          <SparklineChart
            testId="chart-availability"
            title={tr.format("mon.uptimeTitle", { percent: uptimePct.toFixed(1) })}
            unit="%"
            values={availSeries.length ? availSeries : [wsConnected ? 100 : 0]}
            stroke="#818cf8"
            fill="rgba(129, 140, 248, 0.14)"
            maxHint={100}
            currentLabel={tr.t("mon.currentShort")}
            avgLabel={tr.t("mon.avgShort")}
          />
          <SparklineChart
            testId="chart-packet-loss"
            title={tr.t("mon.packetLossTitle")}
            unit="%"
            values={lossSeries.length ? lossSeries : [packetLossPct]}
            stroke="#fb7185"
            fill="rgba(251, 113, 133, 0.14)"
            maxHint={10}
            currentLabel={tr.t("mon.currentShort")}
            avgLabel={tr.t("mon.avgShort")}
          />
        </div>

        {/* Core Server Metrics */}
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="col-span-2 rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3" data-testid="monitor-ram-usage">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">{tr.t("mon.ramUsage")}</span>
              <span className={`font-mono text-sm font-bold ${hasHostRAM ? ramTextColor : "text-white"}`}>
                {hasHostRAM
                  ? `${formatRAMSize(serverMetrics?.ram_used_mb ?? 0)} / ${formatRAMSize(serverMetrics?.ram_total_mb ?? 0)} (${ramPct.toFixed(1)}%)`
                  : serverMetrics
                    ? `Go: ${serverMetrics.alloc_mb} / ${serverMetrics.sys_mb} ${tr.t("mon.unitMb")}`
                    : "—"}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className={`h-full rounded-full transition-all duration-300 ${hasHostRAM ? ramBarColor : "bg-indigo-400"}`}
                style={{
                  width: `${
                    hasHostRAM
                      ? ramPct
                      : serverMetrics && serverMetrics.sys_mb > 0
                        ? Math.min(100, (serverMetrics.alloc_mb / serverMetrics.sys_mb) * 100)
                        : 0
                  }%`,
                }}
              />
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.pingWs")}</div>
            <div className={`mt-1 text-base font-bold ${!wsConnected || pingMs > 300 ? "text-rose-400" : "text-emerald-400"}`}>
              {wsConnected ? `${pingMs} ms • OK` : tr.t("mon.disconnected")}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.packetLossTitle")}</div>
            <div
              data-testid="monitor-packet-loss"
              className={`mt-1 text-base font-bold ${packetLossPct > 2 ? "text-rose-400" : "text-emerald-400"}`}
            >
              {packetLossPct.toFixed(1)}%
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.goMemory")}</div>
            <div className="mt-1 text-sm font-bold text-white">
              {serverMetrics ? `${serverMetrics.alloc_mb} / ${serverMetrics.sys_mb} ${tr.t("mon.unitMb")}` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.goroutinesCpu")}</div>
            <div className="mt-1 text-sm font-bold text-white">
              {serverMetrics ? `${serverMetrics.goroutines} / ${tr.format("mon.cores", { count: serverMetrics.num_cpu })}` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.onlineMessages")}</div>
            <div className="mt-1 text-sm font-bold text-white">
              {serverMetrics ? `${serverMetrics.ws_clients} / ${serverMetrics.db_messages}` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.uptimeSfu")}</div>
            <div className="mt-1 text-sm font-bold text-white">
              {serverMetrics
                ? `${formatDuration(serverMetrics.uptime_sec)}${typeof serverMetrics.sfu_peers === "number" ? tr.format("mon.sfuPeers", { count: serverMetrics.sfu_peers }) : ""}`
                : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3">
            <div className="text-zinc-400">{tr.t("mon.versionLabel")}</div>
            <div data-testid="monitor-app-version" className="mt-1 text-sm font-bold font-mono text-white">
              v{normClient} {normServer ? `/ v${normServer}` : ""}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-700/70 bg-[#1e1f22] p-3" data-testid="monitor-ssh-failed">
            <div className="flex items-center gap-1 text-zinc-400">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
              <span>{tr.t("mon.sshFailed")}</span>
            </div>
            <div className="mt-1 text-sm font-bold font-mono text-amber-300">
              {serverMetrics
                ? `${serverMetrics.ssh_failed_since_boot ?? 0} / ${serverMetrics.ssh_failed_total ?? 0}`
                : "—"}
            </div>
            {serverMetrics && serverMetrics.ssh_log_available === false && (
              <div className="mt-0.5 text-[10px] text-zinc-500">{tr.t("mon.sshLogMissing")}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
