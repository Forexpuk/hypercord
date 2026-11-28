"use client";

import React, { useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

export function DateCalendarModal({
  availableDays,
  onSelectDay,
  onClose,
}: {
  availableDays: Set<string>; // YYYY-MM-DD
  onSelectDay: (dayKey: string) => void;
  onClose: () => void;
}) {
  const [cursor, setCursor] = useState(() => new Date());
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDay = new Date(year, month, 1);
  const startOffset = (firstDay.getDay() + 6) % 7; // Mon=0
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const monthName = cursor.toLocaleDateString("ru-RU", { month: "long", year: "numeric" });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        className="w-80 rounded-xl border border-zinc-700 bg-[#2b2d31] p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <button
            onClick={() => setCursor(new Date(year, month - 1, 1))}
            className="rounded p-1 hover:bg-zinc-700"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-sm font-semibold capitalize">{monthName}</span>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setCursor(new Date(year, month + 1, 1))}
              className="rounded p-1 hover:bg-zinc-700"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button onClick={onClose} className="rounded p-1 hover:bg-zinc-700">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-zinc-400 mb-1">
          {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: startOffset }).map((_, i) => (
            <div key={`e-${i}`} />
          ))}
          {Array.from({ length: daysInMonth }, (_, i) => {
            const day = i + 1;
            const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
            const hasMsgs = availableDays.has(key);
            return (
              <button
                key={key}
                disabled={!hasMsgs}
                onClick={() => {
                  onSelectDay(key);
                  onClose();
                }}
                className={`rounded-md py-1.5 text-xs font-medium transition ${
                  hasMsgs
                    ? "bg-indigo-600/80 text-white hover:bg-indigo-500"
                    : "text-zinc-600 cursor-default"
                }`}
              >
                {day}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
