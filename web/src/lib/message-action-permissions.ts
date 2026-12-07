import type { ChatMessage, Member } from "./chat-types";
import { getChatMessageContent } from "./chat-message-content";

/** UI affordances only. The server independently authorizes every mutation. */
export function messageActionPermissions(message: ChatMessage, self: Member | null) {
  const permissions = self?.permissions;
  if (!permissions || message.deleted || message.is_system || !message.sender_user_id ||
      message.sender_user_id === "system" || getChatMessageContent(message).kind === "call") {
    return { edit: false, delete: false, pin: false };
  }
  const own = message.sender_user_id === self.user_id;
  return {
    edit: own && permissions.can_edit_own_messages === true,
    delete: own ? permissions.can_delete_own_messages === true : permissions.can_delete_any_messages === true,
    pin: permissions.can_pin_messages === true,
  };
}
