import { describe, expect, it } from "vitest";
import type { ChatMessage, Member, UserPermissions } from "./chat-types";
import { messageActionPermissions } from "./message-action-permissions";

const message: ChatMessage = {
  seq: 1, message_id: "fixture-message", channel_id: "general", sender_user_id: "self",
  sender_device_id: "fixture-device", key_epoch: 1, text: "fixture", created_at: 1,
};
const permissions: UserPermissions = {
  can_create_channels: false, can_edit_own_messages: true, can_delete_own_messages: true,
  can_delete_any_messages: false, can_pin_messages: true, can_upload_files: true,
  can_manage_kanban: true, can_use_whiteboard: true, can_use_voice: true, can_use_p2p_calls: true,
  can_trigger_fx: true, can_use_shared_media: true, can_install_client_plugins: true,
};
const self: Member = {
  user_id: "self", username: "fixture", role: "member", identity_pubkey: "",
  status_text: "", status_color: "", online: true, online_device_ids: [], permissions,
};
const denied = { edit: false, delete: false, pin: false };
const other = { ...message, sender_user_id: "other" };

describe("message action permissions", () => {
  it("uses explicit grants and distinguishes own from other messages", () => {
    expect(messageActionPermissions(message, self)).toEqual({edit:true, delete:true, pin:true});
    expect(messageActionPermissions(other, self)).toEqual({edit:false, delete:false, pin:true});
    const moderator = { ...self, permissions: { ...permissions, can_delete_own_messages:false, can_delete_any_messages:true } };
    expect(messageActionPermissions(message, moderator)).toEqual({edit:true, delete:false, pin:true});
    expect(messageActionPermissions(other, moderator)).toEqual({edit:false, delete:true, pin:true});
  });
  it("reflects revocations and regrants without cached role overrides", () => {
    const revoked = { ...self, role:"admin", permissions:{...permissions, can_edit_own_messages:false, can_delete_own_messages:false, can_pin_messages:false} };
    expect(messageActionPermissions(message, revoked)).toEqual(denied);
    expect(messageActionPermissions(message, self)).toEqual({edit:true, delete:true, pin:true});
  });
  it("does not grant authority without a resolved member and permissions", () => {
    expect(messageActionPermissions(message, null)).toEqual(denied);
    expect(messageActionPermissions(message, {...self, role:"admin", permissions:undefined})).toEqual(denied);
  });
  it.each([
    {is_system:true}, {sender_user_id:""}, {sender_user_id:"system"}, {deleted:true}, {text:"📞CALL:::other:::00:02"},
  ])("excludes immutable or deleted messages: %j", (override) => {
    expect(messageActionPermissions({...message,...override}, {...self, role:"admin", permissions:{...permissions, can_delete_any_messages:true}})).toEqual(denied);
  });
});
