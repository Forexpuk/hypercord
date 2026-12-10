import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ServerMonitorModal } from "./ServerMonitorModal";

describe("LOC-06 ServerMonitorModal module-owned localization", () => {
  it("renders English baseline, falls back to English for unsupported locales, and preserves Russian compatibility", () => {
    const baseProps = {
      isOpen: true,
      onClose: () => {},
      wsConnected: true,
      pingMs: 18,
      packetLossPct: 0.2,
      serverMetrics: {
        version: "2.4.0",
        load_high: false,
        alloc_mb: 32,
        sys_mb: 64,
        goroutines: 24,
        num_cpu: 4,
        ws_clients: 3,
        db_messages: 120,
        uptime_sec: 3600,
        sfu_peers: 2,
        ssh_failed_since_boot: 0,
        ssh_failed_total: 1,
        ssh_log_available: false,
      },
      clientVersion: "2.3.0",
      telemetryHistory: [{ ts: 1, pingMs: 18, available: 100, packetLossPct: 0.2 }],
      formatDuration: () => "1h 0m",
    };

    const enHtml = renderToStaticMarkup(<ServerMonitorModal {...baseProps} locale="en" />);
    expect(enHtml).toContain("Server and connection monitoring");
    expect(enHtml).toContain("Server updated to v2.4.0");
    expect(enHtml).toContain("4 cores");
    expect(enHtml).toContain("SFU 2 peers");
    expect(enHtml).toContain("Host auth.log is not mounted");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(<ServerMonitorModal {...baseProps} locale="ja" />);
    expect(jaHtml).toContain("Server and connection monitoring");
    expect(jaHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const defaultHtml = renderToStaticMarkup(<ServerMonitorModal {...baseProps} />);
    expect(defaultHtml).toContain("Server and connection monitoring");
    expect(defaultHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderToStaticMarkup(<ServerMonitorModal {...baseProps} locale="ru" />);
    expect(ruHtml).toContain("Мониторинг сервера и связи");
    expect(ruHtml).toContain("Сервер обновлён до v2.4.0");
    expect(ruHtml).toContain("4 ядер");
  });
});
