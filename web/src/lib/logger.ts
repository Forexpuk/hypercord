export type LogLevel = "production" | "debug" | "verbose";

export interface LogEntry {
  ts: string;
  level: "error" | "warn" | "info" | "debug" | "verbose";
  category: string;
  message: string;
  data?: unknown;
}

const LEVEL_RANK: Record<LogEntry["level"], number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  verbose: 4,
};

const MODE_MAX_RANK: Record<LogLevel, number> = {
  production: 1, // warn + error
  debug: 3,      // info + debug + warn + error
  verbose: 4,    // everything including RTP/ICE candidate details
};

class ClientLogger {
  private mode: LogLevel = "debug";
  private entries: LogEntry[] = [];
  private listeners = new Set<() => void>();
  private maxEntries = 500;

  constructor() {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("hc_log_level") as LogLevel | null;
      if (saved === "production" || saved === "debug" || saved === "verbose") {
        this.mode = saved;
      }
    }
  }

  getMode(): LogLevel {
    return this.mode;
  }

  setMode(mode: LogLevel) {
    this.mode = mode;
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("hc_log_level", mode);
      } catch {}
    }
    this.info("LOG", `Log level set to ${mode}`);
  }

  getEntries(): LogEntry[] {
    return this.entries;
  }

  clear() {
    this.entries = [];
    this.notify();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  private emit(level: LogEntry["level"], category: string, message: string, data?: unknown) {
    if (LEVEL_RANK[level] > MODE_MAX_RANK[this.mode]) return;
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      category,
      message,
      data,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.notify();

    const prefix = `[${entry.ts.slice(11, 23)}] [${level.toUpperCase()}] [${category}] ${message}`;
    if (level === "error") {
      console.error(prefix, data ?? "");
    } else if (level === "warn") {
      console.warn(prefix, data ?? "");
    } else if (level === "info") {
      console.info(prefix, data ?? "");
    } else {
      console.debug(prefix, data ?? "");
    }
  }

  error(category: string, message: string, data?: unknown) {
    this.emit("error", category, message, data);
  }

  warn(category: string, message: string, data?: unknown) {
    this.emit("warn", category, message, data);
  }

  info(category: string, message: string, data?: unknown) {
    this.emit("info", category, message, data);
  }

  debug(category: string, message: string, data?: unknown) {
    this.emit("debug", category, message, data);
  }

  verbose(category: string, message: string, data?: unknown) {
    this.emit("verbose", category, message, data);
  }

  exportText(): string {
    return this.entries
      .map((e) => `${e.ts} [${e.level.toUpperCase()}] [${e.category}] ${e.message}${e.data !== undefined ? " " + JSON.stringify(e.data) : ""}`)
      .join("\n");
  }
}

export const logger = new ClientLogger();
