import {
  type ModuleManifest,
  type ModulePermission,
  type ModuleSettingField,
} from "./contracts";
import {
  createCoreMessageLookup,
  formatCoreMessage,
  type CoreMessageLookup,
} from "@/lib/localization/core-messages";

const DEFAULT_ENGLISH_LOOKUP = createCoreMessageLookup("en");

const MODULE_ID_RE = /^[a-z][a-z0-9._-]{1,63}$/;
const SETTING_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/;
const ACTION_ID_RE = /^[a-zA-Z0-9._-]{1,48}$/;
const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const MAX_LOCAL_CLIENT_PLUGINS = 32;
export const MAX_CLIENT_MANIFEST_BYTES = 128 * 1024;

const CLIENT_ALLOWED_PERMISSIONS = new Set<ModulePermission>([
  "events:subscribe",
  "channels:read",
  "messages:read",
  "voice:read",
  "files:read",
  "ui:rail",
  "ui:command_palette",
  "ui:message_action",
  "ui:settings_tab",
  "storage:module",
  "telemetry:read",
]);

const ALLOWED_SLOTS = new Set(["", "rail", "modal", "panel", "widget", "settings_tab", "background"]);

export function validateClientPluginManifest(
  raw: unknown,
  lookup: CoreMessageLookup = DEFAULT_ENGLISH_LOOKUP,
): ModuleManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(lookup("registry.manifest.mustBeObject"));
  }
  const serialized = JSON.stringify(raw);
  if (new TextEncoder().encode(serialized).length > MAX_CLIENT_MANIFEST_BYTES) {
    throw new Error(lookup("registry.manifest.exceedsMaxBytes"));
  }

  const m = raw as Partial<ModuleManifest>;
  const id = typeof m.id === "string" ? m.id.trim() : "";
  if (!MODULE_ID_RE.test(id)) {
    throw new Error(formatCoreMessage(lookup, "registry.manifest.invalidId", { id }));
  }
  if (id.startsWith("builtin.")) {
    throw new Error(lookup("registry.manifest.reservedBuiltinPrefix"));
  }

  const name = typeof m.name === "string" ? m.name.trim() : "";
  if (!name || name.length > 64) {
    throw new Error(lookup("registry.manifest.invalidNameLength"));
  }

  const description = typeof m.description === "string" ? m.description.trim() : "";
  if (description.length > 280) {
    throw new Error(lookup("registry.manifest.descriptionTooLong"));
  }

  const version = typeof m.version === "string" ? m.version.trim() : "";
  if (!SEMVER_RE.test(version)) {
    throw new Error(formatCoreMessage(lookup, "registry.manifest.invalidSemver", { version }));
  }

  const apiVersion = typeof m.api_version === "string" ? m.api_version : "";
  if (apiVersion.trim() !== apiVersion || !/^v?2\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.test(apiVersion)) {
    throw new Error(formatCoreMessage(lookup, "registry.manifest.incompatibleApiVersion", { apiVersion }));
  }

  if (m.kind !== "client") {
    throw new Error(lookup("registry.manifest.clientKindOnly"));
  }

  if (!m.entrypoints || typeof m.entrypoints !== "object" || Array.isArray(m.entrypoints)) {
    throw new Error(lookup("registry.manifest.missingClientEntrypoint"));
  }
  if (m.entrypoints.server != null) {
    throw new Error(lookup("registry.manifest.serverEntrypointForbidden"));
  }
  const ce = m.entrypoints.client;
  if (!ce || typeof ce !== "object" || Array.isArray(ce)) {
    throw new Error(lookup("registry.manifest.missingClientEntrypoint"));
  }
  const slot = ce.slot ?? "modal";
  if (!ALLOWED_SLOTS.has(slot)) {
    throw new Error(formatCoreMessage(lookup, "registry.manifest.unsupportedSlot", { slot }));
  }
  const viewType = ce.view_type ?? "declarative";
  if (viewType !== "declarative") {
    throw new Error(lookup("registry.manifest.declarativeViewOnly"));
  }
  if (typeof ce.declarative_markdown === "string" && ce.declarative_markdown.length > 8192) {
    throw new Error(lookup("registry.manifest.markdownTooLong"));
  }

  if (m.permissions !== undefined && !Array.isArray(m.permissions)) {
    throw new Error(lookup("registry.manifest.permissionsMustBeArray"));
  }
  if (ce.actions !== undefined && !Array.isArray(ce.actions)) {
    throw new Error(lookup("registry.manifest.actionsMustBeArray"));
  }
  if (m.settings_schema !== undefined && !Array.isArray(m.settings_schema)) {
    throw new Error(lookup("registry.manifest.settingsSchemaMustBeArray"));
  }

  const perms: ModulePermission[] = [];
  if (Array.isArray(m.permissions)) {
    const seen = new Set<string>();
    for (const p of m.permissions) {
      if (typeof p !== "string" || !CLIENT_ALLOWED_PERMISSIONS.has(p as ModulePermission)) {
        throw new Error(formatCoreMessage(lookup, "registry.manifest.permissionForbidden", { permission: String(p) }));
      }
      if (!seen.has(p)) {
        seen.add(p);
        perms.push(p as ModulePermission);
      }
    }
  }

  const seenActions = new Set<string>();
  const cleanActions = Array.isArray(ce.actions)
    ? ce.actions.map((act) => {
        if (!act || typeof act !== "object" || Array.isArray(act)) {
          throw new Error(lookup("registry.manifest.invalidClientAction"));
        }
        const actId = typeof act.id === "string" ? act.id.trim() : "";
        if (!ACTION_ID_RE.test(actId) || seenActions.has(actId)) {
          throw new Error(formatCoreMessage(lookup, "registry.manifest.invalidOrDuplicateActionId", { actionId: actId }));
        }
        seenActions.add(actId);
        const label = typeof act.label === "string" ? act.label.trim() : "";
        if (!label || label.length > 64) {
          throw new Error(formatCoreMessage(lookup, "registry.manifest.invalidActionLabel", { actionId: actId }));
        }
        if (act.server_action) {
          throw new Error(formatCoreMessage(lookup, "registry.manifest.serverActionForbidden", { serverAction: act.server_action }));
        }
        if (act.event_topic && !act.event_topic.startsWith(`mod.${id}.`)) {
          throw new Error(formatCoreMessage(lookup, "registry.manifest.invalidActionEventTopic", { actionId: actId, id }));
        }
        return {
          id: actId,
          label,
          ...(act.event_topic ? { event_topic: act.event_topic } : {}),
          ...(act.input_label ? { input_label: String(act.input_label).slice(0, 64) } : {}),
        };
      })
    : [];

  const cleanSchema: ModuleSettingField[] = [];
  if (Array.isArray(m.settings_schema)) {
    if (m.settings_schema.length > 64) {
      throw new Error(lookup("registry.manifest.tooManySettingsFields"));
    }
    const seenKeys = new Set<string>();
    for (const field of m.settings_schema) {
      if (!field || typeof field !== "object" || Array.isArray(field)) {
        throw new Error(lookup("registry.manifest.invalidSettingField"));
      }
      if (typeof field.key !== "string" || !SETTING_KEY_RE.test(field.key) || seenKeys.has(field.key)) {
        throw new Error(formatCoreMessage(lookup, "registry.manifest.invalidOrDuplicateSettingKey", { key: field.key }));
      }
      seenKeys.add(field.key);
      if (!["boolean", "string", "number", "select"].includes(field.type)) {
        throw new Error(formatCoreMessage(lookup, "registry.manifest.unsupportedSettingType", { type: field.type }));
      }
      if (field.secret) {
        throw new Error(formatCoreMessage(lookup, "registry.manifest.secretSettingForbidden", { key: field.key }));
      }
      if (field.type === "select" && (!Array.isArray(field.options) || field.options.length === 0)) {
        throw new Error(formatCoreMessage(lookup, "registry.manifest.selectSettingOptionsRequired", { key: field.key }));
      }
      cleanSchema.push({ ...field });
    }
  }

  const clean: ModuleManifest = {
    id,
    name,
    version,
    description,
    kind: "client",
    builtin: false,
    api_version: apiVersion,
    ...(typeof m.min_core_version === "string" && m.min_core_version.trim()
      ? { min_core_version: m.min_core_version.trim() }
      : {}),
    ...(typeof m.author === "string" && m.author.trim() ? { author: m.author.trim().slice(0, 64) } : {}),
    icon: typeof m.icon === "string" && m.icon.trim() ? m.icon.trim().slice(0, 32) : "puzzle",
    category: typeof m.category === "string" && m.category.trim() ? m.category.trim().slice(0, 32) : "custom",
    permissions: perms,
    entrypoints: {
      client: {
        slot,
        view_type: "declarative",
        title: typeof ce.title === "string" && ce.title.trim() ? ce.title.trim().slice(0, 64) : name,
        ...(typeof ce.subtitle === "string" && ce.subtitle.trim() ? { subtitle: ce.subtitle.trim().slice(0, 120) } : {}),
        ...(typeof ce.declarative_markdown === "string" ? { declarative_markdown: ce.declarative_markdown } : {}),
        ...(cleanActions.length > 0 ? { actions: cleanActions } : {}),
      },
    },
    ...(cleanSchema.length > 0 ? { settings_schema: cleanSchema } : {}),
  };
  // Persisted canonical manifests must also fit the admission limit on restore.
  if (new TextEncoder().encode(JSON.stringify(clean)).length > MAX_CLIENT_MANIFEST_BYTES) {
    throw new Error(lookup("registry.manifest.normalizedExceedsMaxBytes"));
  }
  return clean;
}

export function buildLocalDefaultSettings(
  schema?: ModuleSettingField[],
  existing?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of schema || []) {
    const candidate = existing && field.key in existing ? existing[field.key] : field.default;
    if (field.type === "boolean") {
      out[field.key] = typeof candidate === "boolean" ? candidate : Boolean(field.default);
    } else if (field.type === "number") {
      const n = Number(candidate);
      out[field.key] = Number.isFinite(n) ? n : Number(field.default ?? 0);
    } else if (field.type === "select") {
      const s = typeof candidate === "string" ? candidate : String(field.default ?? field.options?.[0] ?? "");
      out[field.key] = field.options?.includes(s) ? s : (field.options?.[0] ?? "");
    } else {
      out[field.key] = candidate == null ? "" : String(candidate);
    }
  }
  return out;
}
