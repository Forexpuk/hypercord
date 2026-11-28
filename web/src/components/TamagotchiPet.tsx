"use client";

import React, { useEffect, useState } from "react";

export function TamagotchiPet({
  lastMessageAt,
  scared = false,
  wsConnected = true,
  pingMs = 0,
  serverLoadHigh = false,
  onClick,
}: {
  lastMessageAt: number;
  scared?: boolean;
  wsConnected?: boolean;
  pingMs?: number;
  serverLoadHigh?: boolean;
  onClick?: () => void;
}) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 5000);
    return () => clearInterval(t);
  }, []);

  const isDeadOrLag = !wsConnected || pingMs > 300;
  const silentSec = lastMessageAt > 0 ? Math.max(0, now - lastMessageAt) : 0;
  const isCrying = !scared && !isDeadOrLag && lastMessageAt > 0 && silentSec > 600; // > 10 minutes
  const mins = Math.floor(silentSec / 60);

  // Priority: black on disconnect/high ping -> red on high server load -> amber on scared -> slate on crying -> original indigo
  const bodyFill = isDeadOrLag
    ? "#18181b"
    : serverLoadHigh
    ? "#ef4444"
    : scared
    ? "#f59e0b"
    : isCrying
    ? "#64748b"
    : "#818cf8";

  const strokeColor = isDeadOrLag ? "#f4f4f5" : "#0f172a";

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="tamagotchi-pet"
      data-scared={scared ? "true" : "false"}
      data-health={isDeadOrLag ? "dead" : serverLoadHigh ? "hot" : "ok"}
      title="Нажмите для мониторинга нагрузки сервера"
      className="flex w-full items-center gap-2.5 rounded-xl border border-zinc-700/80 bg-[#1e1f22]/90 px-3 py-2 text-left shadow-sm transition hover:border-indigo-500/70"
    >
      <div className={`relative select-none shrink-0 ${scared ? "animate-screen-shake" : isCrying || isDeadOrLag ? "" : "animate-pet-bounce"}`}>
        <svg width="36" height="36" viewBox="0 0 40 40" className="drop-shadow">
          <rect x="6" y="8" width="28" height="24" rx="10" fill={bodyFill} stroke={isDeadOrLag ? "#52525b" : "none"} strokeWidth="1.5" />
          <polygon points="9,12 13,3 17,10" fill={bodyFill} />
          <polygon points="31,12 27,3 23,10" fill={bodyFill} />
          {isDeadOrLag ? (
            <>
              {/* X eyes on disconnect or >300ms ping */}
              <path d="M12 16 L17 21 M17 16 L12 21" stroke={strokeColor} strokeWidth="2.2" strokeLinecap="round" />
              <path d="M23 16 L28 21 M28 16 L23 21" stroke={strokeColor} strokeWidth="2.2" strokeLinecap="round" />
              <path d="M15 27 L25 27" stroke={strokeColor} strokeWidth="2" strokeLinecap="round" />
            </>
          ) : scared ? (
            <>
              <circle cx="14" cy="18" r="3.6" fill="#ffffff" />
              <circle cx="26" cy="18" r="3.6" fill="#ffffff" />
              <circle cx="14" cy="18" r="1.4" fill="#0f172a" />
              <circle cx="26" cy="18" r="1.4" fill="#0f172a" />
              <ellipse cx="20" cy="26.5" rx="3" ry="3.5" fill="#0f172a" />
              <path d="M32 10 Q35 14 32 16 Q29 14 32 10 Z" fill="#38bdf8" />
            </>
          ) : isCrying ? (
            <>
              <path d="M12 18 L16 20 M16 18 L12 20" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
              <path d="M24 18 L28 20 M28 18 L24 20" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" />
              <path d="M15 27 Q20 23 25 27" stroke="#0f172a" strokeWidth="2" fill="none" strokeLinecap="round" />
            </>
          ) : (
            <>
              <circle cx="14" cy="19" r="2.2" fill="#0f172a" />
              <circle cx="26" cy="19" r="2.2" fill="#0f172a" />
              <path d="M16 25 Q20 29 24 25" stroke="#0f172a" strokeWidth="2" fill="none" strokeLinecap="round" />
            </>
          )}
        </svg>
        {isCrying && (
          <>
            <span className="animate-tear absolute left-1.5 top-4 h-2 w-1.5 rounded-full bg-sky-400" />
            <span className="animate-tear absolute right-1.5 top-4 h-2 w-1.5 rounded-full bg-sky-400" style={{ animationDelay: "0.4s" }} />
          </>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-zinc-200 truncate">
          {!wsConnected
            ? "Нет связи!"
            : pingMs > 300
            ? `Лагает (${pingMs}ms)`
            : serverLoadHigh
            ? "Сервер нагружен!"
            : scared
            ? "ААА! Страшно!"
            : isCrying
            ? "Скучно..."
            : "Тамагочи"}
        </div>
        <div className="text-[10px] text-zinc-400 truncate">
          {wsConnected ? `Ping: ${pingMs} ms • Монитор` : "Переподключение..."}
        </div>
      </div>
    </button>
  );
}
