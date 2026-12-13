import { describe, expect, it, vi } from "vitest";
import {
  BUILTIN_ADAPTERS_CATALOG,
  createKanbanAdapter,
  createMcpAdapter,
  createSoundpadAdapter,
  createWhiteboardAdapter,
} from "./builtin-adapters";
import { BUILTIN_MODULE_IDS, CORE_API_VERSION, type ModuleState } from "./contracts";

function makeState(moduleId: string, name: string): ModuleState {
  return {
    module_id: moduleId,
    kind: "client",
    version: "1.0.0",
    builtin: true,
    enabled: true,
    status: "active",
    settings: {},
    manifest: {
      id: moduleId,
      name,
      kind: "client",
      version: "1.0.0",
      api_version: CORE_API_VERSION,
      description: "",
      permissions: ["ui:rail", "ui:command_palette", "ui:message_action"],
      entrypoints: { client: { slot: "rail", view_type: "declarative", title: name } },
    },
  };
}

describe("builtin-adapters localization", () => {
  it("renders English by default and on unsupported locales with zero Cyrillic in UI strings", () => {
    for (const locale of [undefined, "en", "ja"] as const) {
      const created: Array<{ title: string; description: string }> = [];
      const notices: string[] = [];
      const ctx = {
        isAdmin: false,
        locale,
        notify: (msg: string) => notices.push(msg),
      };

      const wb = createWhiteboardAdapter(vi.fn()).getContributions!(
        makeState(BUILTIN_MODULE_IDS.WHITEBOARD, "Whiteboard"),
        ctx,
      );
      const kb = createKanbanAdapter(vi.fn(), (draft) => created.push(draft)).getContributions!(
        makeState(BUILTIN_MODULE_IDS.KANBAN, "Kanban"),
        ctx,
      );
      const sp = createSoundpadAdapter(vi.fn()).getContributions!(
        makeState(BUILTIN_MODULE_IDS.SOUNDPAD, "Soundpad"),
        ctx,
      );
      const mcpAdmin = createMcpAdapter().getContributions!(
        makeState(BUILTIN_MODULE_IDS.MCP, "MCP"),
        { isAdmin: true, locale },
      );
      const mcpMember = createMcpAdapter().getContributions!(
        makeState(BUILTIN_MODULE_IDS.MCP, "MCP"),
        ctx,
      );

      expect(wb.spotlight?.[0]?.detail).toBe("Shared infinite whiteboard");
      expect(kb.spotlight?.[0]?.detail).toBe("Team Kanban board");
      expect(kb.messageActions?.[0]?.label).toBe("Create Kanban task");
      kb.messageActions?.[0]?.onRun({
        messageId: "m1",
        previewText: "Review PR",
        authorName: "Alice",
        channelTitle: "general",
      });
      expect(created[0]).toEqual({
        title: "Review PR",
        description: "From message by Alice (#general):\n\nReview PR",
      });
      expect(sp.spotlight?.[0]?.detail).toBe("Shared room sound effects and samples");
      expect(sp.callActions?.[0]?.label).toBe("Sounds");
      expect(mcpAdmin.spotlight?.[0]?.detail).toBe("Zero-Knowledge E2EE MCP server and bots");

      mcpMember.open?.();
      expect(notices).toEqual(["MCP management is available to administrators only"]);

      for (const value of [
        wb.spotlight?.[0]?.detail,
        kb.spotlight?.[0]?.detail,
        kb.messageActions?.[0]?.label,
        created[0]?.description,
        sp.spotlight?.[0]?.detail,
        sp.callActions?.[0]?.label,
        mcpAdmin.spotlight?.[0]?.detail,
        notices[0],
      ]) {
        expect(value).not.toMatch(/[А-Яа-яЁё]/u);
      }
    }
  });

  it("supports legacy Russian compatibility catalog when locale is ru", () => {
    const created: Array<{ title: string; description: string }> = [];
    const notices: string[] = [];
    const ctx = {
      isAdmin: false,
      locale: "ru",
      notify: (msg: string) => notices.push(msg),
    };

    const wb = createWhiteboardAdapter(vi.fn()).getContributions!(
      makeState(BUILTIN_MODULE_IDS.WHITEBOARD, "Whiteboard"),
      ctx,
    );
    const kb = createKanbanAdapter(vi.fn(), (draft) => created.push(draft)).getContributions!(
      makeState(BUILTIN_MODULE_IDS.KANBAN, "Kanban"),
      ctx,
    );
    const sp = createSoundpadAdapter(vi.fn()).getContributions!(
      makeState(BUILTIN_MODULE_IDS.SOUNDPAD, "Soundpad"),
      ctx,
    );
    const mcpAdmin = createMcpAdapter().getContributions!(
      makeState(BUILTIN_MODULE_IDS.MCP, "MCP"),
      { isAdmin: true, locale: "ru" },
    );
    const mcpMember = createMcpAdapter().getContributions!(
      makeState(BUILTIN_MODULE_IDS.MCP, "MCP"),
      ctx,
    );

    expect(BUILTIN_ADAPTERS_CATALOG.moduleId).toBe("builtin.adapters");
    expect(wb.spotlight?.[0]?.detail).toBe("Совместная бесконечная доска");
    expect(kb.spotlight?.[0]?.detail).toBe("Командная Kanban-доска");
    expect(kb.messageActions?.[0]?.label).toBe("Создать задачу в Kanban");
    kb.messageActions?.[0]?.onRun({
      messageId: "m1",
      previewText: "Task",
      authorName: "User",
      channelTitle: "Room",
    });
    expect(created[0]?.description).toBe("Из сообщения User (#Room):\n\nTask");
    expect(sp.spotlight?.[0]?.detail).toBe("Общие звуковые эффекты и сэмплы комнаты");
    expect(sp.callActions?.[0]?.label).toBe("Звуки");
    expect(mcpAdmin.spotlight?.[0]?.detail).toBe("Zero-Knowledge E2EE MCP-сервер и боты");
    mcpMember.open?.();
    expect(notices).toEqual(["Управление MCP доступно только администраторам"]);
  });
});
