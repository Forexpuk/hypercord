"use client";

import React, { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, KanbanSquare, Plus, Search, Trash2, X } from "lucide-react";

export interface KanbanTask {
  task_id: string;
  title: string;
  description: string;
  column_id: "todo" | "in_progress" | "review" | "done";
  priority: "low" | "medium" | "high";
  assignee_id: string;
  position: number;
  created_by: string;
  created_at: number;
  updated_at: number;
}

interface KanbanMember {
  user_id: string;
  username: string;
  display_name?: string;
  avatar_color?: string;
  avatar_url?: string;
}

const COLUMNS: { id: KanbanTask["column_id"]; label: string; accent: string }[] = [
  { id: "todo", label: "К выполнению", accent: "border-zinc-500" },
  { id: "in_progress", label: "В работе", accent: "border-indigo-500" },
  { id: "review", label: "На проверке", accent: "border-amber-500" },
  { id: "done", label: "Готово", accent: "border-emerald-500" },
];

const PRIORITY_STYLE: Record<KanbanTask["priority"], { label: string; cls: string }> = {
  low: { label: "Низкий", cls: "bg-zinc-700 text-zinc-300" },
  medium: { label: "Средний", cls: "bg-amber-500/20 text-amber-300" },
  high: { label: "Высокий", cls: "bg-rose-500/20 text-rose-300" },
};

export function KanbanBoardModal({
  isOpen,
  token,
  members,
  syncNonce,
  onClose,
}: {
  isOpen: boolean;
  token: string;
  members: KanbanMember[];
  syncNonce: number;
  onClose: () => void;
}) {
  const [tasks, setTasks] = useState<KanbanTask[]>([]);
  const [search, setSearch] = useState("");
  const [filterAssignee, setFilterAssignee] = useState("");
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<KanbanTask> & { isNew?: boolean } | null>(null);

  const loadTasks = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/kanban", { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const d = await res.json();
        setTasks(Array.isArray(d.tasks) ? d.tasks : []);
      }
    } catch {}
  }, [token]);

  useEffect(() => {
    if (isOpen) void loadTasks();
  }, [isOpen, syncNonce, loadTasks]);

  if (!isOpen) return null;

  const memberMap = Object.fromEntries(members.map((m) => [m.user_id, m]));

  const filtered = tasks.filter((t) => {
    if (filterAssignee && t.assignee_id !== filterAssignee) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!t.title.toLowerCase().includes(q) && !t.description.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const moveTask = async (task: KanbanTask, targetCol: KanbanTask["column_id"]) => {
    if (task.column_id === targetCol) return;
    const updated = { ...task, column_id: targetCol };
    setTasks((prev) => prev.map((t) => (t.task_id === task.task_id ? updated : t)));
    await fetch(`/api/kanban/${encodeURIComponent(task.task_id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(updated),
    }).catch(() => {});
  };

  const saveEditing = async () => {
    if (!editing || !editing.title?.trim()) return;
    if (editing.isNew) {
      const res = await fetch("/api/kanban", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: editing.title.trim(),
          description: editing.description || "",
          column_id: editing.column_id || "todo",
          priority: editing.priority || "medium",
          assignee_id: editing.assignee_id || "",
        }),
      });
      if (res.ok) {
        setEditing(null);
        await loadTasks();
      }
    } else if (editing.task_id) {
      const res = await fetch(`/api/kanban/${encodeURIComponent(editing.task_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: editing.title.trim(),
          description: editing.description || "",
          column_id: editing.column_id || "todo",
          priority: editing.priority || "medium",
          assignee_id: editing.assignee_id || "",
          position: editing.position || 0,
        }),
      });
      if (res.ok) {
        setEditing(null);
        await loadTasks();
      }
    }
  };

  const deleteTask = async (taskId: string) => {
    setTasks((prev) => prev.filter((t) => t.task_id !== taskId));
    await fetch(`/api/kanban/${encodeURIComponent(taskId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  };

  return (
    <div
      data-testid="kanban-modal"
      onClick={onClose}
      className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-modal-in flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-zinc-700 bg-[#2b2d31] shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-[#232428] px-4 py-3">
          <div className="flex items-center gap-2">
            <KanbanSquare className="h-5 w-5 text-indigo-400" />
            <h2 className="text-base font-bold text-white">Доска задач</h2>
            <span className="rounded-full bg-zinc-700 px-2 py-0.5 text-xs text-zinc-300">{tasks.length}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск задач..."
                className="w-36 sm:w-48 rounded-lg border border-zinc-700 bg-[#1e1f22] py-1.5 pl-8 pr-2 text-xs text-white outline-none focus:border-indigo-500"
              />
            </div>
            <select
              value={filterAssignee}
              onChange={(e) => setFilterAssignee(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-[#1e1f22] px-2.5 py-1.5 text-xs text-zinc-200 outline-none focus:border-indigo-500"
            >
              <option value="">Все исполнители</option>
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.display_name || m.username}
                </option>
              ))}
            </select>
            <button
              data-testid="kanban-add-btn"
              onClick={() => setEditing({ isNew: true, title: "", description: "", column_id: "todo", priority: "medium", assignee_id: "" })}
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 active:scale-95 transition"
            >
              <Plus className="h-3.5 w-3.5" /> Новая задача
            </button>
            <button onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-700 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Columns */}
        <div className="grid flex-1 grid-cols-1 gap-3 overflow-y-auto p-4 md:grid-cols-4">
          {COLUMNS.map((col, colIdx) => {
            const colTasks = filtered.filter((t) => t.column_id === col.id);
            return (
              <div
                key={col.id}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (!dragTaskId) return;
                  const found = tasks.find((t) => t.task_id === dragTaskId);
                  if (found) void moveTask(found, col.id);
                  setDragTaskId(null);
                }}
                className={`flex flex-col rounded-xl border-t-2 ${col.accent} bg-[#1e1f22] p-2.5`}
              >
                <div className="mb-2.5 flex items-center justify-between px-1">
                  <span className="text-xs font-bold uppercase tracking-wide text-zinc-300">{col.label}</span>
                  <div className="flex items-center gap-1">
                    <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-zinc-400">{colTasks.length}</span>
                    <button
                      onClick={() => setEditing({ isNew: true, title: "", description: "", column_id: col.id, priority: "medium", assignee_id: "" })}
                      title="Добавить в колонку"
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex-1 space-y-2 overflow-y-auto">
                  {colTasks.map((t) => {
                    const assignee = t.assignee_id ? memberMap[t.assignee_id] : null;
                    const prio = PRIORITY_STYLE[t.priority] || PRIORITY_STYLE.medium;
                    return (
                      <div
                        key={t.task_id}
                        draggable
                        onDragStart={() => setDragTaskId(t.task_id)}
                        onClick={() => setEditing(t)}
                        className="group cursor-pointer rounded-xl border border-zinc-800 bg-[#2b2d31] p-3 shadow-sm transition hover:border-indigo-500/60"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-100 leading-snug">{t.title}</span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteTask(t.task_id);
                            }}
                            title="Удалить"
                            className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-zinc-400 hover:bg-rose-600/20 hover:text-rose-400 transition"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {t.description && (
                          <p className="mt-1 line-clamp-2 text-[11px] text-zinc-400">{t.description}</p>
                        )}
                        <div className="mt-2.5 flex items-center justify-between gap-1">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${prio.cls}`}>
                            {prio.label}
                          </span>
                          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            {colIdx > 0 && (
                              <button
                                onClick={() => void moveTask(t, COLUMNS[colIdx - 1].id)}
                                title={`Переместить в «${COLUMNS[colIdx - 1].label}»`}
                                className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white"
                              >
                                <ArrowLeft className="h-3 w-3" />
                              </button>
                            )}
                            {colIdx < COLUMNS.length - 1 && (
                              <button
                                onClick={() => void moveTask(t, COLUMNS[colIdx + 1].id)}
                                title={`Переместить в «${COLUMNS[colIdx + 1].label}»`}
                                className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white"
                              >
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            )}
                            {assignee && (
                              <div
                                title={assignee.display_name || assignee.username}
                                style={{ backgroundColor: assignee.avatar_color || "#5865F2" }}
                                className="flex h-5 w-5 items-center justify-center overflow-hidden rounded-full text-[9px] font-bold text-white"
                              >
                                {assignee.avatar_url ? (
                                  <img src={assignee.avatar_url} alt="" className="h-full w-full object-cover" />
                                ) : (
                                  (assignee.display_name || assignee.username)[0]?.toUpperCase()
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Create / Edit Task Sub-Modal */}
        {editing && (
          <div
            onClick={() => setEditing(null)}
            className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="animate-modal-in w-full max-w-md rounded-2xl border border-zinc-700 bg-[#2b2d31] p-5 shadow-2xl space-y-3"
            >
              <h3 className="text-sm font-bold text-white">{editing.isNew ? "Новая задача" : "Редактировать задачу"}</h3>
              <input
                data-testid="kanban-title-input"
                autoFocus
                value={editing.title || ""}
                onChange={(e) => setEditing((cur) => ({ ...cur, title: e.target.value }))}
                placeholder="Название задачи"
                className="w-full rounded-lg border border-zinc-700 bg-[#1e1f22] px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
              />
              <textarea
                rows={3}
                value={editing.description || ""}
                onChange={(e) => setEditing((cur) => ({ ...cur, description: e.target.value }))}
                placeholder="Описание (необязательно)"
                className="w-full resize-none rounded-lg border border-zinc-700 bg-[#1e1f22] px-3 py-2 text-xs text-white outline-none focus:border-indigo-500"
              />
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div>
                  <label className="mb-1 block text-[10px] uppercase text-zinc-400">Статус</label>
                  <select
                    value={editing.column_id || "todo"}
                    onChange={(e) => setEditing((cur) => ({ ...cur, column_id: e.target.value as KanbanTask["column_id"] }))}
                    className="w-full rounded-lg border border-zinc-700 bg-[#1e1f22] px-2 py-1.5 text-zinc-200"
                  >
                    {COLUMNS.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] uppercase text-zinc-400">Приоритет</label>
                  <select
                    value={editing.priority || "medium"}
                    onChange={(e) => setEditing((cur) => ({ ...cur, priority: e.target.value as KanbanTask["priority"] }))}
                    className="w-full rounded-lg border border-zinc-700 bg-[#1e1f22] px-2 py-1.5 text-zinc-200"
                  >
                    <option value="low">Низкий</option>
                    <option value="medium">Средний</option>
                    <option value="high">Высокий</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] uppercase text-zinc-400">Исполнитель</label>
                  <select
                    value={editing.assignee_id || ""}
                    onChange={(e) => setEditing((cur) => ({ ...cur, assignee_id: e.target.value }))}
                    className="w-full rounded-lg border border-zinc-700 bg-[#1e1f22] px-2 py-1.5 text-zinc-200"
                  >
                    <option value="">Не назначен</option>
                    {members.map((m) => (
                      <option key={m.user_id} value={m.user_id}>{m.display_name || m.username}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button onClick={() => setEditing(null)} className="rounded-lg px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700">
                  Отмена
                </button>
                <button
                  data-testid="kanban-save-btn"
                  onClick={() => void saveEditing()}
                  className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  Сохранить
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
