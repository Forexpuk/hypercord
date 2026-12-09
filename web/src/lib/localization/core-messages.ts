import { resolveMessage, type MessageCatalog } from "./locale-resolution";

// The embedded English catalog is the reference schema for migrated Core
// surfaces. Add keys here before introducing optional translations.
export const CORE_ENGLISH = Object.freeze({
  "settings.messages.title": "Messages",
  "settings.messages.description": "Manage message sending in chats.",
  "settings.messages.enterToSend": "Send with Enter",
  "settings.messages.enterToSend.help": "Shift + Enter inserts a line break.",
  "settings.messages.quietByDefault": "Send silently by default",
  "settings.messages.quietByDefault.help": "The bell in the composer changes the mode for the open chat only.",
  "settings.notifications.title": "Notifications",
  "settings.notifications.description": "Preferences for incoming notifications and sounds.",
  "settings.notifications.messageSounds": "Notification sounds",
  "settings.notifications.messageSounds.help": "Play a sound for new messages.",
  "settings.notifications.callSounds": "Incoming call ringtone",
  "settings.notifications.callSounds.help": "Play a sound for incoming peer-to-peer calls.",
  "settings.notifications.callMode": "Call notifications",
  "settings.notifications.callMode.help": "Choose when to show system call notifications.",
  "settings.notifications.callMode.always": "Always",
  "settings.notifications.callMode.foreground": "Only in the open tab",
  "settings.notifications.callMode.never": "Off",
  "settings.notifications.push": "System push notifications",
  "settings.notifications.permissionStatus": "Browser status:",
  "settings.notifications.permission.granted": "Allowed",
  "settings.notifications.permission.denied": "Blocked in the browser",
  "settings.notifications.permission.default": "Not requested",
  "settings.notifications.permission.request": "Allow",
});

export type CoreMessageKey = keyof typeof CORE_ENGLISH;
export type CoreMessageLookup = (key: CoreMessageKey) => string;

// Transitional compiled compatibility catalog. Not an installed pack, and
// not an available-locale inventory. Remove the legacy composition default
// when the complete English baseline and authenticated pack lifecycle land.
export const LEGACY_RUSSIAN = Object.freeze({
  "settings.messages.title": "Сообщения",
  "settings.messages.description": "Управление отправкой в чатах.",
  "settings.messages.enterToSend": "Отправлять по Enter",
  "settings.messages.enterToSend.help": "Shift + Enter оставляет перенос строки.",
  "settings.messages.quietByDefault": "Отправлять без уведомления по умолчанию",
  "settings.messages.quietByDefault.help": "Колокольчик в поле ввода меняет режим только для открытого чата.",
  "settings.notifications.title": "Уведомления",
  "settings.notifications.description": "Предпочтения для входящих уведомлений и звуков.",
  "settings.notifications.messageSounds": "Звуки уведомлений",
  "settings.notifications.messageSounds.help": "Воспроизводить звук при новых сообщениях.",
  "settings.notifications.callSounds": "Рингтон входящих звонков",
  "settings.notifications.callSounds.help": "Звуковое оповещение при входящем P2P-вызове.",
  "settings.notifications.callMode": "Режим уведомлений о звонках",
  "settings.notifications.callMode.help": "Когда показывать системное оповещение о звонке.",
  "settings.notifications.callMode.always": "Всегда",
  "settings.notifications.callMode.foreground": "Только в открытой вкладке",
  "settings.notifications.callMode.never": "Отключено",
  "settings.notifications.push": "Системные push-уведомления",
  "settings.notifications.permissionStatus": "Статус браузера:",
  "settings.notifications.permission.granted": "разрешены",
  "settings.notifications.permission.denied": "заблокированы в браузере",
  "settings.notifications.permission.default": "не запрошены",
  "settings.notifications.permission.request": "Разрешить",
} satisfies Record<CoreMessageKey, string>);

// Only trusted host composition can supply verified catalogs. This lookup
// is not package parsing, admission, validation or a privilege boundary.
export function createCoreMessageLookup(
  locale: string,
  catalogs: Readonly<Record<string, MessageCatalog>> = {},
): CoreMessageLookup {
  return key => resolveMessage(key, CORE_ENGLISH, catalogs, locale);
}
