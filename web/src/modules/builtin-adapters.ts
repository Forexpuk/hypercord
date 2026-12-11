import {
  createScopedModuleTranslator,
  MODULE_ENGLISH_LOCALE,
  validateModuleCatalogBundle,
} from "@/module-sdk/localization";
import {
  BUILTIN_MODULE_IDS,
  type ClientModuleAdapter,
  type ModuleContributionContext,
  type ModuleContributions,
  type ModuleState,
  type ScopedCoreAPI,
} from "./contracts";

export const BUILTIN_ADAPTERS_CATALOG = validateModuleCatalogBundle("builtin.adapters", {
  en: {
    "whiteboard.detailFallback": "Shared infinite whiteboard",
    "kanban.detailFallback": "Team Kanban board",
    "kanban.msgActionLabel": "Create Kanban task",
    "kanban.msgDraftDescription": "From message by {author} (#{channel}):\n\n{preview}",
    "soundpad.detailFallback": "Shared room sound effects and samples",
    "soundpad.callActionLabel": "Sounds",
    "mcp.adminOnlyNotice": "MCP management is available to administrators only",
    "mcp.detailFallback": "Zero-Knowledge E2EE MCP server and bots",
  },
  locales: {
    ru: {
      "whiteboard.detailFallback": "Совместная бесконечная доска",
      "kanban.detailFallback": "Командная Kanban-доска",
      "kanban.msgActionLabel": "Создать задачу в Kanban",
      "kanban.msgDraftDescription": "Из сообщения {author} (#{channel}):\n\n{preview}",
      "soundpad.detailFallback": "Общие звуковые эффекты и сэмплы комнаты",
      "soundpad.callActionLabel": "Звуки",
      "mcp.adminOnlyNotice": "Управление MCP доступно только администраторам",
      "mcp.detailFallback": "Zero-Knowledge E2EE MCP-сервер и боты",
    },
  },
});

export const DEFAULT_PINNED_MODULE_IDS: readonly string[] = [
  BUILTIN_MODULE_IDS.WHITEBOARD,
  BUILTIN_MODULE_IDS.KANBAN,
];

export interface BuiltinAdapterRuntimeSnapshot {
  active: boolean;
  settings: Record<string, unknown>;
  lastEventTopic?: string;
}

function makeStatefulBuiltinAdapter(
  id: string,
  buildContributions: (state: ModuleState, ctx: ModuleContributionContext) => ModuleContributions,
): ClientModuleAdapter & { getSnapshot: () => BuiltinAdapterRuntimeSnapshot } {
  let unsub: (() => void) | null = null;
  const snapshot: BuiltinAdapterRuntimeSnapshot = {
    active: false,
    settings: {},
  };

  return {
    id,
    getSnapshot: () => ({ ...snapshot, settings: { ...snapshot.settings } }),
    onActivate(api: ScopedCoreAPI) {
      snapshot.active = true;
      snapshot.settings = api.getSettings();
      if (api.hasPermission("events:subscribe")) {
        unsub = api.subscribe(`mod.${id}.*`, (ev) => {
          snapshot.lastEventTopic = ev.topic;
        });
      }
    },
    onDeactivate() {
      if (unsub) {
        unsub();
        unsub = null;
      }
      snapshot.active = false;
    },
    onSettingsChange(settings: Record<string, unknown>) {
      snapshot.settings = { ...settings };
    },
    getContributions: buildContributions,
  };
}

export function createWhiteboardAdapter(openWhiteboard?: () => void) {
  return makeStatefulBuiltinAdapter(BUILTIN_MODULE_IDS.WHITEBOARD, (state, ctx) => {
    const tr = createScopedModuleTranslator(BUILTIN_ADAPTERS_CATALOG, ctx.locale ?? MODULE_ENGLISH_LOCALE);
    const open = () => openWhiteboard?.();
    const title = state.manifest.entrypoints.client?.title || state.manifest.name;
    const icon = state.manifest.icon || "board";
    return {
      moduleId: state.module_id,
      rail: {
        moduleId: state.module_id,
        icon,
        label: state.manifest.name,
        viewTitle: title,
        onOpen: open,
      },
      spotlight: [
        {
          id: `mod-${state.module_id}`,
          moduleId: state.module_id,
          title: state.manifest.name,
          detail: state.manifest.description || tr.t("whiteboard.detailFallback"),
          icon,
          keys: `module plugin whiteboard доска ${state.module_id} ${state.manifest.name}`,
          onRun: open,
        },
      ],
      open,
    };
  });
}

export function createKanbanAdapter(
  openKanban?: () => void,
  createKanbanFromMessage?: (draft: { title: string; description: string }) => void,
) {
  return makeStatefulBuiltinAdapter(BUILTIN_MODULE_IDS.KANBAN, (state, ctx) => {
    const tr = createScopedModuleTranslator(BUILTIN_ADAPTERS_CATALOG, ctx.locale ?? MODULE_ENGLISH_LOCALE);
    const open = () => openKanban?.();
    const title = state.manifest.entrypoints.client?.title || state.manifest.name;
    const icon = state.manifest.icon || "check";
    return {
      moduleId: state.module_id,
      rail: {
        moduleId: state.module_id,
        icon,
        label: state.manifest.name,
        viewTitle: title,
        onOpen: open,
      },
      spotlight: [
        {
          id: `mod-${state.module_id}`,
          moduleId: state.module_id,
          title: state.manifest.name,
          detail: state.manifest.description || tr.t("kanban.detailFallback"),
          icon,
          keys: `module plugin kanban задачи ${state.module_id} ${state.manifest.name}`,
          onRun: open,
        },
      ],
      messageActions: createKanbanFromMessage
        ? [
            {
              id: `msg-act-${state.module_id}`,
              moduleId: state.module_id,
              label: tr.t("kanban.msgActionLabel"),
              icon: "check",
              onRun: (payload) => {
                createKanbanFromMessage?.({
                  title: payload.previewText.slice(0, 140),
                  description: tr.format("kanban.msgDraftDescription", {
                    author: payload.authorName,
                    channel: payload.channelTitle,
                    preview: payload.previewText,
                  }),
                });
              },
            },
          ]
        : [],
      open,
    };
  });
}

export function createSoundpadAdapter(openSoundpad?: () => void) {
  return makeStatefulBuiltinAdapter(BUILTIN_MODULE_IDS.SOUNDPAD, (state, ctx) => {
    const tr = createScopedModuleTranslator(BUILTIN_ADAPTERS_CATALOG, ctx.locale ?? MODULE_ENGLISH_LOCALE);
    const open = () => openSoundpad?.();
    const title = state.manifest.entrypoints.client?.title || state.manifest.name;
    const icon = state.manifest.icon || "music";
    return {
      moduleId: state.module_id,
      rail: {
        moduleId: state.module_id,
        icon,
        label: state.manifest.name,
        viewTitle: title,
        onOpen: open,
      },
      spotlight: [
        {
          id: `mod-${state.module_id}`,
          moduleId: state.module_id,
          title: state.manifest.name,
          detail: state.manifest.description || tr.t("soundpad.detailFallback"),
          icon,
          keys: `module plugin soundpad звуки саундпад ${state.module_id} ${state.manifest.name}`,
          onRun: open,
        },
      ],
      callActions: openSoundpad ? [{
        id: "soundpad-open", moduleId: state.module_id,
        label: tr.t("soundpad.callActionLabel"), title: "Soundpad", icon: "music", onRun: open,
      }] : [],
      open,
    };
  });
}

export function createMcpAdapter() {
  return makeStatefulBuiltinAdapter(BUILTIN_MODULE_IDS.MCP, (state, ctx) => {
    const tr = createScopedModuleTranslator(BUILTIN_ADAPTERS_CATALOG, ctx.locale ?? MODULE_ENGLISH_LOCALE);
    const open = () => {
      if (ctx.isAdmin) ctx.openSettingsTab?.("mcp");
      else ctx.notify?.(tr.t("mcp.adminOnlyNotice"));
    };
    const icon = "tiles";
    return {
      moduleId: state.module_id,
      spotlight: ctx.isAdmin
        ? [
            {
              id: `mod-${state.module_id}`,
              moduleId: state.module_id,
              title: state.manifest.name,
              detail: state.manifest.description || tr.t("mcp.detailFallback"),
              icon,
              keys: `module plugin mcp bots боты ${state.module_id} ${state.manifest.name}`,
              onRun: open,
            },
          ]
        : [],
      open,
    };
  });
}

/**
 * Returns HyperCord's built-in client module adapters registered at the composition root.
 * Additional host-only navigation adapters are registered by the composition root.
 */
export interface BuiltinClientBindings {
  openWhiteboard?: () => void;
  openKanban?: () => void;
  openSoundpad?: () => void;
  createKanbanFromMessage?: (draft: { title: string; description: string }) => void;
}

export function createBuiltinClientAdapters(bindings: BuiltinClientBindings = {}): ClientModuleAdapter[] {
  return [
    createWhiteboardAdapter(bindings.openWhiteboard),
    createKanbanAdapter(bindings.openKanban, bindings.createKanbanFromMessage),
    createSoundpadAdapter(bindings.openSoundpad),
    createMcpAdapter(),
  ];
}
