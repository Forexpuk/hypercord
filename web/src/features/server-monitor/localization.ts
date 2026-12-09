import { formatMessagePattern, resolveMessage } from "@/module-sdk/localization";

// Catalog ownership stays with Server Monitor, not Core. Legacy Russian
// remains embedded until the independently installable package is migrated.
export const MONITOR_ENGLISH = Object.freeze({
  "monitor.modal.activity": "Online devices / Messages",
  "monitor.modal.availability": "Connection availability ({percent}%)",
  "monitor.modal.average": "avg:",
  "monitor.modal.close": "Close monitor",
  "monitor.modal.cores": "{goroutines} / {cores} cores",
  "monitor.modal.cpu": "Goroutines / CPU",
  "monitor.modal.disconnected": "Disconnected",
  "monitor.modal.gib": "{value} GiB",
  "monitor.modal.goMemory": "Go memory (Alloc / Sys)",
  "monitor.modal.latest": "now:",
  "monitor.modal.loss": "Packet loss (WebRTC)",
  "monitor.modal.memoryPair": "{alloc} / {sys} MiB",
  "monitor.modal.mib": "{value} MiB",
  "monitor.modal.ping": "Ping (RTT)",
  "monitor.modal.pingWs": "Ping (RTT) / WS",
  "monitor.modal.ram": "Server RAM usage",
  "monitor.modal.reload": "Reload",
  "monitor.modal.sfuPeers": "SFU {count} participants",
  "monitor.modal.sshFailed": "Failed SSH attempts (since boot / total)",
  "monitor.modal.sshLogUnavailable": "Host auth.log is not mounted",
  "monitor.modal.title": "Server and connection monitor",
  "monitor.modal.uptime": "Uptime / SFU voice",
  "monitor.modal.versionHint": "This tab is running v{version}. Reload the page to use the new version.",
  "monitor.modal.versionUpdated": "Server updated to v{version}",
  "monitor.modal.versions": "Version (client / server)",
});
export type MonitorMessageKey = keyof typeof MONITOR_ENGLISH;
export const MONITOR_RUSSIAN = Object.freeze({
  "monitor.modal.activity": "Онлайн-устройств / Сообщений",
  "monitor.modal.availability": "Доступность связи ({percent}%)",
  "monitor.modal.average": "ср:",
  "monitor.modal.close": "Закрыть мониторинг",
  "monitor.modal.cores": "{goroutines} / {cores} ядер",
  "monitor.modal.cpu": "Горутины / CPU",
  "monitor.modal.disconnected": "Обрыв",
  "monitor.modal.gib": "{value} ГБ",
  "monitor.modal.goMemory": "Память Go (Alloc / Sys)",
  "monitor.modal.latest": "тек:",
  "monitor.modal.loss": "Потеря пакетов (WebRTC)",
  "monitor.modal.memoryPair": "{alloc} / {sys} МБ",
  "monitor.modal.mib": "{value} МБ",
  "monitor.modal.ping": "Пинг (RTT)",
  "monitor.modal.pingWs": "Пинг (RTT) / WS",
  "monitor.modal.ram": "Нагрузка RAM сервера",
  "monitor.modal.reload": "Обновить",
  "monitor.modal.sfuPeers": "SFU {count} уч.",
  "monitor.modal.sshFailed": "Неудачные SSH (запуск / всего)",
  "monitor.modal.sshLogUnavailable": "Лог хоста auth.log не смонтирован",
  "monitor.modal.title": "Мониторинг сервера и связи",
  "monitor.modal.uptime": "Аптайм / Голос SFU",
  "monitor.modal.versionHint": "Текущая вкладка работает на v{version}. Обновите страницу, чтобы переключиться на новую версию.",
  "monitor.modal.versionUpdated": "Сервер обновлён до v{version}",
  "monitor.modal.versions": "Версия (клиент / сервер)",
} satisfies Record<MonitorMessageKey, string>);
export type MonitorLookup = (key: MonitorMessageKey) => string;
export function createMonitorLookup(locale: string): MonitorLookup {
  return key => resolveMessage(key, MONITOR_ENGLISH, {ru: MONITOR_RUSSIAN}, locale);
}
type MonitorParams = {
  "monitor.modal.availability": {percent: string};
  "monitor.modal.cores": {goroutines: number; cores: number};
  "monitor.modal.gib": {value: string};
  "monitor.modal.memoryPair": {alloc: number; sys: number};
  "monitor.modal.mib": {value: string};
  "monitor.modal.sfuPeers": {count: number};
  "monitor.modal.versionHint": {version: string};
  "monitor.modal.versionUpdated": {version: string};
};
export function formatMonitorMessage<K extends keyof MonitorParams>(t: MonitorLookup, key: K, params: MonitorParams[K]): string {
  return formatMessagePattern(MONITOR_ENGLISH[key], t(key), params);
}
