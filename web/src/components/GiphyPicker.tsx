"use client";

import React, { useEffect, useState } from "react";
import { RefreshCw, Search, X } from "lucide-react";

interface GifItem {
  id: string;
  title: string;
  preview: string;
  url: string;
}

export function GiphyPicker({
  token,
  onSelect,
  onClose,
}: {
  token: string;
  onSelect: (url: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<GifItem[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const t = setTimeout(() => {
      setLoading(true);
      setError(null);
      setHiddenIds(new Set());
      fetch(`/api/giphy?q=${encodeURIComponent(query)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((d) => {
          if (!alive) return;
          setItems(Array.isArray(d.items) ? d.items : []);
        })
        .catch((e) => {
          if (!alive || controller.signal.aborted) return;
          setItems([]);
          setError((e as Error).message || "Ошибка загрузки GIF");
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
      controller.abort();
    };
  }, [query, token, reloadNonce]);

  const visibleItems = items.filter((g) => !hiddenIds.has(g.id));

  return (
    <div
      data-testid="giphy-picker"
      className="animate-menu-in absolute bottom-16 left-2 sm:left-4 z-40 w-[calc(100vw-1rem)] sm:w-96 max-w-full rounded-xl border border-zinc-700 bg-[#2b2d31] p-3 shadow-2xl"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase text-zinc-400">GIF</span>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setReloadNonce((n) => n + 1)}
            title="Обновить"
            className="text-zinc-400 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button onClick={onClose} className="text-zinc-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="relative mb-2">
        <Search className="absolute left-2.5 top-2 h-4 w-4 text-zinc-400" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Поиск гифок..."
          className="w-full rounded-lg border border-zinc-700 bg-[#1e1f22] py-1.5 pl-8 pr-3 text-sm text-zinc-100 outline-none focus:border-indigo-500"
          autoFocus
        />
      </div>
      <div className="max-h-72 overflow-y-auto pr-1">
        {loading ? (
          <div className="grid grid-cols-3 gap-1.5">
            {Array.from({ length: 9 }).map((_, idx) => (
              <div key={idx} className="h-24 w-full animate-pulse rounded bg-zinc-800" />
            ))}
          </div>
        ) : error ? (
          <div className="flex h-40 flex-col items-center justify-center gap-2 text-xs text-rose-400">
            <span>Не удалось загрузить GIF: {error}</span>
            <button
              onClick={() => setReloadNonce((n) => n + 1)}
              className="rounded bg-zinc-700 px-2.5 py-1 text-zinc-200 hover:bg-zinc-600"
            >
              Повторить
            </button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex h-40 items-center justify-center text-xs text-zinc-400">Ничего не найдено</div>
        ) : (
          <div className="columns-3 gap-1.5 space-y-1.5">
            {visibleItems.map((g) => (
              <button
                key={g.id}
                data-testid="giphy-item"
                onClick={() => onSelect(g.url || g.preview)}
                title={g.title || "GIF"}
                className="group relative block w-full break-inside-avoid overflow-hidden rounded bg-zinc-900 hover:ring-2 hover:ring-indigo-500"
              >
                <img
                  src={g.preview}
                  alt={g.title}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => {
                    setHiddenIds((prev) => {
                      const next = new Set(prev);
                      next.add(g.id);
                      return next;
                    });
                  }}
                  className="block h-auto w-full object-contain"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
