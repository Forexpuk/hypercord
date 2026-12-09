import { resolveMessage, type MessageCatalog } from "./locale-resolution";

// The embedded English catalog is the reference schema for migrated Core
// surfaces. Add keys here before introducing optional translations.
export const CORE_ENGLISH = Object.freeze({
  "settings.shell.title": "Settings",
  "settings.shell.description": "Appearance, messages, notifications and HyperCord preferences. Saved automatically in this browser.",
  "settings.shell.autosave": "Autosave",
  "settings.shell.saved": "Saved",
  "settings.shell.close": "Close settings",
  "settings.shell.categories": "Settings categories",
  "settings.shell.tab.media": "Calls and E2EE",
  "settings.shell.tab.security": "Security",
  "settings.shell.tab.monitor": "Server monitor",
  "settings.shell.tab.mcp": "MCP and bots",
  "settings.appearance.title": "Appearance",
  "settings.appearance.description": "Message density and chat appearance.",
  "settings.appearance.compact": "Compact message list",
  "settings.appearance.compact.help": "Reduce spacing between messages.",
  "settings.appearance.seasonal": "Seasonal effects",
  "settings.appearance.seasonal.help": "Light snow and frost around the message composer.",
  "settings.appearance.smoothScroll": "Smooth scrolling",
  "settings.appearance.smoothScroll.help": "Smooth wheel scrolling and transitions. System reduced motion takes precedence.",
  "settings.appearance.layout.title": "Panel sizes",
  "settings.appearance.layout.reset": "Reset all",
  "settings.appearance.layout.hint": "Drag a boundary. Double-click to restore its default size.",
  "settings.appearance.layout.restored": "Default sizes restored.",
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
  "settings.shell.title": "Настройки",
  "settings.shell.description": "Интерфейс, сообщения, уведомления и параметры HyperCord. Сохраняются в этом браузере автоматически.",
  "settings.shell.autosave": "Автосохранение",
  "settings.shell.saved": "Сохранено",
  "settings.shell.close": "Закрыть настройки",
  "settings.shell.categories": "Категории настроек",
  "settings.shell.tab.media": "Звонки и E2EE",
  "settings.shell.tab.security": "Безопасность",
  "settings.shell.tab.monitor": "Монитор сервера",
  "settings.shell.tab.mcp": "MCP и боты",
  "settings.appearance.title": "Интерфейс",
  "settings.appearance.description": "Плотность ленты и оформление переписки.",
  "settings.appearance.compact": "Компактная лента",
  "settings.appearance.compact.help": "Уменьшает расстояние между строками.",
  "settings.appearance.seasonal": "Сезонные эффекты",
  "settings.appearance.seasonal.help": "Лёгкий снег и иней вокруг поля ввода.",
  "settings.appearance.smoothScroll": "Плавная прокрутка",
  "settings.appearance.smoothScroll.help": "Прокрутка колёсиком и переходы без рывков. Системное уменьшение движения имеет приоритет.",
  "settings.appearance.layout.title": "Размеры панелей",
  "settings.appearance.layout.reset": "Сбросить все",
  "settings.appearance.layout.hint": "Потяните границу. Двойной щелчок возвращает исходный размер.",
  "settings.appearance.layout.restored": "Исходные размеры восстановлены.",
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
