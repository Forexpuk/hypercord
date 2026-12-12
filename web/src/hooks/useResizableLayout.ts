"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { formatCoreMessage, type CoreMessageKey } from "@/lib/localization/core-messages";

type GripLabelKey = Exclude<Extract<CoreMessageKey, `layout.grip.${string}`>, "layout.grip.tooltip" | "layout.grip.pixels" | "layout.grip.percent">;

export const LAYOUT_SIZES_STORAGE_KEY = "hypercord.layout-sizes.v1";

export type LayoutSizesMap = Record<string, number>;
export type LayoutResetStatus = "hint" | "restored";

export function clampLayoutSize(value: number, lo: number, hi: number): number {
  const safeLo = Math.min(lo, hi);
  return Math.max(safeLo, Math.min(hi, value));
}

export function sanitizeLayoutSizes(raw: unknown): LayoutSizesMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: LayoutSizesMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k !== "draft" && typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 2500) {
      out[k] = v;
    }
  }
  return out;
}

export function computeSideBounds(opts: {
  isDM: boolean;
  viewportWidth: number;
  railWidth: number;
  navWidth: number;
  navClosed: boolean;
  chatFloor?: number;
}): [number, number] {
  const floor = opts.chatFloor ?? 380;
  const minW = opts.isDM ? 245 : 181;
  const maxCap = opts.isDM ? 436 : 390;
  const available = opts.viewportWidth - opts.railWidth - (opts.navClosed ? 0 : opts.navWidth) - floor;
  const hi = Math.min(maxCap, available);
  return [Math.min(minW, hi), hi];
}

export function loadSavedLayoutSizes(): LayoutSizesMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeLayoutSizes(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveLayoutSizes(sizes: LayoutSizesMap): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY, JSON.stringify(sizes));
  } catch {}
}

interface GripSpec {
  id: string;
  read: () => number;
  factor: number;
  bounds: () => [number, number];
  dialog?: HTMLDialogElement | null;
  anchor?: (() => void) | null;
}

interface HandleRecord {
  el: HTMLDivElement;
  labelKey: GripLabelKey;
  spec: () => GripSpec;
  cleanup: () => void;
}

interface ActiveDrag {
  handle: HandleRecord;
  dimensions: Array<{ spec: GripSpec; axis: "x" | "y"; coord: number; start: number; saved: number | undefined }>;
  pointerId: number;
  moved: boolean;
  followBottom: boolean;
}

/**
 * Exact v14 resizable layout controller (`HC-08`).
 * Attaches accessible `role="separator"` grips to shell panes,
 * inline call surface, Files & Settings splitters, and Studio dialogs / PiP window.
 * Preserves desktop vs mobile drawer widths independently and clamps central chat floor.
 */
export function useResizableLayout(shellRef: React.RefObject<HTMLDivElement | null>, depsKey: string) {
  const t = useCoreMessages();
  const messagesRef = useRef(t);
  const translateGripsRef = useRef<() => void>(() => {});
  useEffect(() => {
    messagesRef.current = t;
    translateGripsRef.current();
  }, [t]);
  const sizesRef = useRef<LayoutSizesMap>({});
  const resetAllFnRef = useRef<() => void>(() => {});
  const [resetNotice, setResetNotice] = useState<LayoutResetStatus>("hint");

  const resetAllLayoutSizes = useCallback(() => {
    resetAllFnRef.current();
    setResetNotice("restored");
  }, []);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || typeof window === "undefined") return;

    let sizes: LayoutSizesMap = loadSavedLayoutSizes();
    sizesRef.current = sizes;

    const mobileMq = window.matchMedia("(max-width:760px)");
    const handles: HandleRecord[] = [];
    const attachedDialogs = new WeakSet<HTMLDialogElement>();
    const attachedSplitters = new WeakSet<Element>();
    let drag: ActiveDrag | null = null;
    let rafId = 0;

    const getPanes = () => ({
      rail: shell.querySelector<HTMLElement>(":scope > .rail"),
      nav: shell.querySelector<HTMLElement>("#sidebar"),
      roster: shell.querySelector<HTMLElement>("#team-pane"),
      stage: shell.querySelector<HTMLElement>(".stage"),
      scroller: shell.querySelector<HTMLElement>(".scroll"),
      draft: shell.querySelector<HTMLTextAreaElement>("#draft"),
      call: shell.querySelector<HTMLElement>("#call-inline"),
      files: document.querySelector<HTMLElement>("#files-dialog .files-split"),
      settings: document.querySelector<HTMLElement>("#settings-dialog .settings-layout"),
      presentation: document.querySelector<HTMLElement>("#call-media"),
    });

    const getDialogs = () => Array.from(document.querySelectorAll<HTMLDialogElement>("dialog.studio-window:not(.hc-picker)"));

    const round1 = (v: number) => Math.round(v * 10) / 10;

    const apply = () => {
      const panes = getPanes();
      for (const name of ["rail", "nav", "nav-mobile", "roster", "dm", "call", "files", "settings", "presentation"]) {
        const host =
          name === "files"
            ? panes.files
            : name === "settings"
              ? panes.settings
              : name === "presentation"
                ? panes.presentation
                : shell;
        if (!host) continue;
        if (sizes[name] != null) {
          host.style.setProperty(`--size-${name}`, `${sizes[name]}${name === "files" ? "%" : "px"}`);
        } else {
          host.style.removeProperty(`--size-${name}`);
        }
      }

      for (const d of getDialogs()) {
        for (const axis of ["width", "height"] as const) {
          const val = sizes[`${d.id}.${axis}`];
          d.toggleAttribute(`data-layout-${axis}`, val != null);
          if (val != null) d.style.setProperty(`--layout-${axis}`, `${val}px`);
          else d.style.removeProperty(`--layout-${axis}`);
        }
      }
    };

    const translateGrip = (h: HandleRecord) => {
      const messages = messagesRef.current;
      const label = messages(h.labelKey);
      h.el.setAttribute("aria-label", label);
      h.el.title = formatCoreMessage(messages, "layout.grip.tooltip", {label});
      const current = h.el.getAttribute("aria-valuenow");
      if (current !== null && h.el.dataset.axis !== "xy") {
        h.el.setAttribute("aria-valuetext", formatCoreMessage(messages, h.spec().id === "files" ? "layout.grip.percent" : "layout.grip.pixels", {value: Number(current)}));
      }
    };
    translateGripsRef.current = () => {
      for (const h of handles) if (h.el.isConnected) translateGrip(h);
    };

    const update = () => {
      const panes = getPanes();
      if (panes.call && !panes.call.hidden) {
        shell.style.setProperty("--call-row-effective", `${panes.call.offsetHeight}px`);
      } else {
        shell.style.removeProperty("--call-row-effective");
      }
      for (const id of ["files-dialog", "settings-dialog"]) {
        const d = document.getElementById(id) as HTMLDialogElement | null;
        if (d?.open) {
          d.toggleAttribute("data-layout-narrow", d.clientWidth < (id === "files-dialog" ? 520 : 540));
        }
      }
      for (const h of handles) {
        if (!h.el.isConnected || !h.el.getClientRects().length || h.el.dataset.axis === "xy") continue;
        const s = h.spec();
        const cur = s.read();
        if (!Number.isFinite(cur) || cur < 1) continue;
        const [lo, hi] = s.bounds();
        h.el.setAttribute("aria-valuemin", String(Math.round(Math.min(lo, cur))));
        h.el.setAttribute("aria-valuemax", String(Math.round(Math.max(hi, cur))));
        h.el.setAttribute("aria-valuenow", String(Math.round(cur)));
        h.el.setAttribute("aria-valuetext", formatCoreMessage(messagesRef.current, s.id === "files" ? "layout.grip.percent" : "layout.grip.pixels", {value: Math.round(cur)}));
      }
    };

    const refresh = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          update();
        });
      }
    };

    const commit = (changes: Array<{spec: GripSpec; value: number | undefined; restore?: boolean}>) => {
      for (const {spec, value, restore} of changes) {
        if (restore) {
          if (value === undefined) delete sizes[spec.id];
          else sizes[spec.id] = value;
          continue;
        }
        if (value === undefined) continue;
        const [lo, hi] = spec.bounds();
        sizes[spec.id] = round1(clampLayoutSize(value, lo, hi));
      }
      sizesRef.current = sizes;
      apply();
      for (const {spec} of changes) spec.anchor?.();
      const panes = getPanes();
      if (drag?.followBottom && panes.scroller) {
        panes.scroller.scrollTo({ top: panes.scroller.scrollHeight, behavior: "instant" as ScrollBehavior });
      }
      refresh();
    };

    const notifyPipResize = (dialog: HTMLDialogElement | null | undefined, specs: GripSpec[]) => {
      if (dialog?.id !== "demo-call-dialog") return;
      const axes = specs.map(s => s.id.endsWith(".height") ? "y" : "x");
      dialog.dispatchEvent(new CustomEvent("hc-pip-resize-commit", {detail: {axes}}));
    };

    const resetGrip = (specs: GripSpec[]) => {
      const changed = specs.filter(s => sizes[s.id] !== undefined);
      for (const s of specs) delete sizes[s.id];
      sizesRef.current = sizes;
      apply();
      for (const s of specs) s.anchor?.();
      const dlg = specs[0]?.dialog;
      notifyPipResize(dlg, changed);
      saveLayoutSizes(sizes);
      refresh();
    };

    const finishDrag = (cancel: boolean) => {
      if (!drag) return;
      const { handle, dimensions, pointerId, moved } = drag;
      const dialog = dimensions[0].spec.dialog;
      drag = null;
      delete handle.el.dataset.grabbing;
      delete document.documentElement.dataset.resizing;
      if (dialog) delete dialog.dataset.layoutResizing;
      if (handle.el.hasPointerCapture?.(pointerId)) {
        try {
          handle.el.releasePointerCapture(pointerId);
        } catch {}
      }
      if (cancel && moved) {
        for (const {spec, saved} of dimensions) {
          if (saved !== undefined) sizes[spec.id] = saved;
          else delete sizes[spec.id];
        }
        sizesRef.current = sizes;
        apply();
        if (!dialog || dialog.open) for (const {spec} of dimensions) spec.anchor?.();
      }
      // Only a dimension whose entry actually changed can acquire a
      // new placement affinity. Cancellation restores without saving.
      if (dialog?.id === "demo-call-dialog") {
        notifyPipResize(dialog, !cancel && moved
          ? dimensions.filter(d => sizes[d.spec.id] !== d.saved).map(d => d.spec)
          : []);
      }
      if (moved && !cancel) saveLayoutSizes(sizes);
      refresh();
    };

    const addGrip = (
      parent: Element | null,
      css: string,
      axis: "x" | "y" | "xy",
      labelKey: GripLabelKey,
      controls: string | null,
      spec: () => GripSpec,
      second?: () => GripSpec,
    ) => {
      const specs = () => second ? [spec(), second()] : [spec()];
      if (!parent) return;
      // Remove any stale grip of same class first
      parent.querySelectorAll(`:scope > .layout-grip.grip-${css}`).forEach((el) => el.remove());

      const el = document.createElement("div");
      el.className = `layout-grip grip-${css}`;
      el.dataset.axis = axis;
      el.tabIndex = 0;
      // Two-dimensional controls have no single meaningful ARIA range.
      // Keep the keyboard-adjustable separators for each individual axis.
      el.setAttribute("role", axis === "xy" ? "button" : "separator");
      if (axis !== "xy") el.setAttribute("aria-orientation", axis === "x" ? "vertical" : "horizontal");
      else el.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter Space");
      if (controls) el.setAttribute("aria-controls", controls);
      parent.append(el);

      const onPointerDown = (e: PointerEvent) => {
        if (drag || !e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const current = specs();
        const dialog = current[0].dialog;
        if (dialog) dialog.dataset.layoutResizing = "true";
        const panes = getPanes();
        const scroller = panes.scroller;
        drag = {
          handle: rec,
          dimensions: current.map((s, i) => {
            const direction = axis === "xy" ? (i === 0 ? "x" : "y") : axis;
            return {spec:s, axis:direction, coord:direction === "x" ? e.clientX : e.clientY,
              start:s.read(), saved:sizes[s.id]};
          }),
          pointerId: e.pointerId,
          moved: false,
          followBottom:
            !dialog &&
            Boolean(scroller && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 7),
        };
        try {
          el.setPointerCapture(e.pointerId);
        } catch {}
      };

      const onPointerMove = (e: PointerEvent) => {
        if (!drag || drag.pointerId !== e.pointerId || drag.handle !== rec) return;
        const deltas = drag.dimensions.map(d => (d.axis === "x" ? e.clientX : e.clientY) - d.coord);
        if (!drag.moved && deltas.every(delta => Math.abs(delta) < 2)) return;
        if (!drag.moved) {
          drag.moved = true;
          el.dataset.grabbing = "true";
          document.documentElement.dataset.resizing = "";
          document.documentElement.style.setProperty("--drag-cursor", getComputedStyle(el).cursor);
        }
        // A corner drag is one transaction, but each dimension owns its
        // original size entry. Zero movement must not freeze an automatic
        // dimension, and returning to the origin restores its exact entry.
        const changes = drag.dimensions.flatMap((d, i) => {
          const value = d.start + deltas[i] * d.spec.factor;
          const [lo, hi] = d.spec.bounds();
          const effective = round1(clampLayoutSize(value, lo, hi));
          const restore = Math.abs(deltas[i]) < 2 || effective === d.start;
          const next = restore ? d.saved : effective;
          return sizes[d.spec.id] === next ? [] : [{spec:d.spec, value:next, restore}];
        });
        if (changes.length) commit(changes);
      };

      const onPointerUp = (e: PointerEvent) => {
        if (drag?.pointerId === e.pointerId && drag.handle === rec) {
          onPointerMove(e);
          finishDrag(false);
        }
      };

      const onPointerCancel = (e: PointerEvent) => {
        if (drag?.pointerId === e.pointerId && drag.handle === rec) finishDrag(true);
      };

      const onDblClick = (e: MouseEvent) => {
        e.preventDefault();
        resetGrip(specs());
      };

      const onKeyDown = (e: KeyboardEvent) => {
        if (drag) return;
        const current = specs();
        const keys = axis === "xy" ? ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"]
          : axis === "x" ? ["ArrowLeft","ArrowRight"] : ["ArrowUp","ArrowDown"];
        if (![...keys,"Home","End","Enter",...(axis === "xy" ? [" "] : [])].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Home" || e.key === "Enter" || e.key === " ") {
          resetGrip(current);
          return;
        }
        const selected = e.key === "End" ? current : [current[axis === "xy" && ["ArrowUp","ArrowDown"].includes(e.key) ? 1 : 0]];
        const previous = selected.map(s => sizes[s.id]);
        commit(selected.map(s => {
          const step = s.id === "files" ? (e.shiftKey ? 9 : 3) : e.shiftKey ? 32 : 8;
          return {spec:s,value:e.key === "End" ? s.bounds()[1]
            : s.read() + step * (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) * Math.sign(s.factor)};
        }));
        notifyPipResize(current[0].dialog, selected.filter((s, i) => sizes[s.id] !== previous[i]));
        saveLayoutSizes(sizes);
      };

      el.addEventListener("pointerdown", onPointerDown);
      el.addEventListener("pointermove", onPointerMove);
      el.addEventListener("pointerup", onPointerUp);
      el.addEventListener("pointercancel", onPointerCancel);
      el.addEventListener("lostpointercapture", onPointerCancel);
      el.addEventListener("dblclick", onDblClick);
      el.addEventListener("keydown", onKeyDown);

      const rec: HandleRecord = {
        el,
        labelKey,
        spec,
        cleanup: () => {
          el.removeEventListener("pointerdown", onPointerDown);
          el.removeEventListener("pointermove", onPointerMove);
          el.removeEventListener("pointerup", onPointerUp);
          el.removeEventListener("pointercancel", onPointerCancel);
          el.removeEventListener("lostpointercapture", onPointerCancel);
          el.removeEventListener("dblclick", onDblClick);
          el.removeEventListener("keydown", onKeyDown);
          el.remove();
        },
      };
      handles.push(rec);
      translateGrip(rec);
    };

    const panes = getPanes();
    const limits = (lo: number, hi: number): [number, number] => [Math.min(lo, hi), hi];

    // 1. Shell splitters
    addGrip(panes.rail, "rail", "x", "layout.grip.rail", null, () => ({
      id: "rail",
      read: () => panes.rail?.clientWidth || 52,
      factor: 1,
      bounds: () => [48, 86],
    }));

    addGrip(panes.nav, "nav", "x", "layout.grip.nav", "sidebar", () => ({
      id: mobileMq.matches ? "nav-mobile" : "nav",
      read: () => panes.nav?.offsetWidth || 238,
      factor: 1,
      bounds: () =>
        mobileMq.matches
          ? limits(222, window.innerWidth - 44)
          : [181, Math.min(420, window.innerWidth * 0.39)],
    }));

    const sideBounds = (isDM: boolean): [number, number] =>
      computeSideBounds({
        isDM,
        viewportWidth: window.innerWidth,
        railWidth: panes.rail?.offsetWidth || 52,
        navWidth: panes.nav?.offsetWidth || 238,
        navClosed: shell.classList.contains("nav-closed"),
      });

    addGrip(panes.stage, "roster", "x", "layout.grip.roster", "team-pane", () => ({
      id: "roster",
      read: () => panes.roster?.offsetWidth || 302,
      factor: -1,
      bounds: () => sideBounds(false),
    }));

    addGrip(panes.stage, "dm", "x", "layout.grip.dm", "team-pane", () => ({
      id: "dm",
      read: () => (panes.roster?.offsetWidth || 286) + 16,
      factor: -1,
      bounds: () => sideBounds(true),
    }));

    addGrip(panes.stage, "call", "y", "layout.grip.call", "call-inline", () => ({
      id: "call",
      read: () => panes.call?.offsetHeight || 250,
      factor: 1,
      bounds: () => {
        const minH = Math.min(205, window.innerHeight * 0.53);
        return [minH, Math.max(minH, Math.min(window.innerHeight * 0.65, window.innerHeight - 166))];
      },
    }));

    // 2. Attach dynamic grips to open/mounted Studio dialogs + internal Files/Settings splitters
    const attachDialogsAndSplitters = () => {
      const filesSplit = document.querySelector<HTMLElement>("#files-dialog .files-split");
      if (filesSplit && !attachedSplitters.has(filesSplit)) {
        attachedSplitters.add(filesSplit);
        addGrip(filesSplit, "files", "x", "layout.grip.files", "file-list", () => ({
          id: "files",
          read: () => {
            const first = filesSplit.firstElementChild as HTMLElement | null;
            if (!first || !filesSplit.clientWidth) return 46;
            return (first.offsetWidth / filesSplit.clientWidth) * 100;
          },
          factor: filesSplit.clientWidth ? 100 / filesSplit.clientWidth : 0.15,
          bounds: () => [31, 65],
        }));
      }

      const settingsLayout = document.querySelector<HTMLElement>("#settings-dialog .settings-layout");
      if (settingsLayout && !attachedSplitters.has(settingsLayout)) {
        attachedSplitters.add(settingsLayout);
        addGrip(settingsLayout, "settings", "x", "layout.grip.settings", null, () => ({
          id: "settings",
          read: () => settingsLayout.querySelector<HTMLElement>(".settings-nav")?.offsetWidth || 174,
          factor: 1,
          bounds: () => [135, Math.min(250, (settingsLayout.clientWidth || 680) * 0.44)],
        }));
      }

      const presentation = getPanes().presentation;
      if (presentation && !attachedSplitters.has(presentation)) {
        attachedSplitters.add(presentation);
        addGrip(presentation, "presentation", "x", "layout.grip.presentation", "call-presentation-participants", () => ({
          id: "presentation",
          read: () => presentation.querySelector<HTMLElement>("#call-presentation-participants")?.offsetWidth || 80,
          factor: -1,
          bounds: () => {
            const width = presentation.clientWidth;
            return [Math.min(window.matchMedia("(max-width:520px)").matches ? 76 : 80, width * .35), width * .45];
          },
        }));
      }

      for (const d of getDialogs()) {
        if (!d.id || attachedDialogs.has(d)) continue;
        attachedDialogs.add(d);
        d.dataset.layoutWindow = "";
        const isPip = d.id === "demo-call-dialog";
        const edges: Array<"east" | "west" | "bottom" | "top"> = isPip
          ? ["east", "west", "bottom", "top"]
          : ["east", "bottom"];
        const edgeSpec = (edge: "east" | "west" | "bottom" | "top"): GripSpec => {
          const isY = edge === "bottom" || edge === "top";
          const r = d.getBoundingClientRect();
          const sign = edge === "east" || edge === "bottom" ? 1 : -1;
          const cap = () =>
            isY
              ? Math.min(window.innerHeight - 24, parseFloat(getComputedStyle(d).maxHeight) || window.innerHeight - 26)
              : window.innerWidth - 24;
          const vv = window.visualViewport;
          const minEdge = (isY ? vv?.offsetTop : vv?.offsetLeft) || 0;
          const maxEdge = minEdge + ((isY ? vv?.height : vv?.width) || (isY ? window.innerHeight : window.innerWidth));
          const sizeLimit = isPip
            ? sign > 0
              ? maxEdge - (isY ? r.top : r.left) - 12
              : (isY ? r.bottom : r.right) - minEdge - 12
            : Infinity;
          return {
            dialog: d,
            id: `${d.id}.${isY ? "height" : "width"}`,
            read: () => (isY ? d.offsetHeight : d.offsetWidth),
            bounds: () =>
              limits(
                isY ? Math.min(190, window.innerHeight * 0.42) : isPip ? 268 : 320,
                Math.max(Math.min(isY ? r.height : r.width, isY ? 175 : 240), Math.min(cap(), sizeLimit)),
              ),
            factor: sign * (isPip || (isY && d.id === "palette-dialog") ? 1 : 2),
            anchor: isPip
              ? () => {
                  const curW = d.offsetWidth;
                  const curH = d.offsetHeight;
                  const v2 = window.visualViewport;
                  const vx = v2?.offsetLeft ?? 0;
                  const vy = v2?.offsetTop ?? 0;
                  const vw = v2?.width ?? window.innerWidth;
                  const vh = v2?.height ?? window.innerHeight;
                  const left = clampLayoutSize(
                    edge === "west" ? r.right - curW : r.left,
                    vx + 12,
                    Math.max(vx + 12, vx + vw - curW - 12),
                  );
                  const top = clampLayoutSize(
                    edge === "top" ? r.bottom - curH : r.top,
                    vy + 12,
                    Math.max(vy + 12, vy + vh - curH - 12),
                  );
                  if (isY) d.style.setProperty("--pip-y", `${top}px`);
                  else d.style.setProperty("--pip-x", `${left}px`);
                  d.dataset.pipPlaced = "true";
                }
              : null,
          };
        };
        for (const edge of edges) {
          const axis = edge === "bottom" || edge === "top" ? "y" : "x";
          addGrip(d, `window-${edge}`, axis, `layout.grip.window.${edge}`, d.id, () => edgeSpec(edge));
        }
        // A pinned PiP exposes its inward corner, so the drag direction is
        // physical and never forces the anchored opposite edge off-screen.
        addGrip(d, "window-corner", "xy", "layout.grip.window.corner", d.id,
          () => edgeSpec(isPip && d.dataset.pipCorner?.endsWith("w") ? "west" : "east"),
          () => edgeSpec(isPip && d.dataset.pipCorner?.startsWith("n") ? "top" : "bottom"));
      }
      apply();
      refresh();
    };

    attachDialogsAndSplitters();

    // Watch for newly mounted dialogs / internal splitters when modals open
    const mutObserver = new MutationObserver(() => {
      const dialog = drag?.dimensions[0].spec.dialog;
      if (drag && (!drag.handle.el.isConnected || !drag.handle.el.getClientRects().length ||
        (dialog && (!dialog.isConnected || !dialog.open)))) finishDrag(true);
      for (let i=handles.length-1;i>=0;i--) {
        if (!handles[i].el.isConnected) { handles[i].cleanup(); handles.splice(i,1); }
      }
      attachDialogsAndSplitters();
    });
    mutObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "data-presentation-side"] });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(refresh);
      for (const node of [shell, panes.nav, panes.roster, panes.draft, panes.call]) {
        if (node) resizeObserver.observe(node);
      }
    }

    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finishDrag(true);
      }
    };
    const onResize = () => {
      if (drag) finishDrag(true);
      refresh();
    };

    document.addEventListener("keydown", onEsc, true);
    window.addEventListener("resize", onResize, { passive: true });

    resetAllFnRef.current = () => {
      sizes = {};
      sizesRef.current = sizes;
      apply();
      saveLayoutSizes(sizes);
      refresh();
    };

    apply();
    refresh();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      finishDrag(true);
      mutObserver.disconnect();
      resizeObserver?.disconnect();
      document.removeEventListener("keydown", onEsc, true);
      window.removeEventListener("resize", onResize);
      translateGripsRef.current = () => {};
      for (const h of handles) h.cleanup();
    };
  }, [shellRef, depsKey]);

  return { resetAllLayoutSizes, resetNotice };
}
