import { resolveMessage, type MessageCatalog } from "./locale-resolution";

// The embedded English catalog is the reference schema for migrated Core
// surfaces. Add keys here before introducing optional translations.
export const CORE_ENGLISH = Object.freeze({
  "settings.security.title": "Security and devices",
  "settings.security.description": "E2EE keys, active sessions, passkeys and recovery codes.",
  "settings.security.roomKey": "Room key (Epoch #{epoch})",
  "settings.security.localKey": "Local E2EE key is active",
  "settings.security.rotating": "Rotating…",
  "settings.security.rotate": "Reissue key",
  "settings.security.devices": "Active devices ({count})",
  "settings.security.refresh": "Refresh",
  "settings.security.device": "Device",
  "settings.security.current": "{name} (current)",
  "settings.security.sessions": "Sessions: {count} · {id}",
  "settings.security.revoke": "Revoke",
  "settings.security.account": "Current account: @{username}",
  "settings.security.logout.help": "End the session in this browser.",
  "settings.security.logout": "Sign out",
  "settings.security.error.http": "Unable to load the device list ({status}).",
  "settings.security.error.invalid": "The server returned an invalid device list.",
  "settings.security.error.load": "Unable to load devices",
  "settings.media.title": "Calls and Media E2EE",
  "settings.media.description": "Voice room (Go-SFU), peer-to-peer call and device settings.",
  "settings.media.e2ee": "Additional Media E2EE v4",
  "settings.media.e2ee.help": "End-to-end encryption of RTP frames with dynamic key rotation.",
  "settings.media.sfu": "Built-in Go-SFU",
  "settings.media.sfu.help": "Multi-user voice channels for up to 10 participants.",
  "settings.media.ptt": "Push-to-Talk",
  "settings.media.ptt.help": "Transmit voice only while holding a key.",
  "settings.media.ptt.changeKey": "Click to change the key",
  "settings.media.ptt.capture": "Press a key…",
  "settings.media.ptt.space": "Space",
  "settings.media.microphone": "Microphone",
  "settings.media.microphone.help": "Audio source for calls.",
  "settings.media.output": "Output device",
  "settings.media.output.help": "Speakers or headphones.",
  "settings.media.camera": "Camera",
  "settings.media.camera.help": "Video source for video calls.",
  "settings.media.device.default": "Default",
  "settings.media.device.microphone": "Microphone {number}",
  "settings.media.device.output": "Output {number}",
  "settings.media.device.camera": "Camera {number}",
  "settings.media.echo": "Echo cancellation and noise suppression",
  "settings.media.echo.help": "Automatic microphone filtering (AEC / NS / AGC).",
  "settings.media.codec": "Video codec",
  "settings.media.codec.help": "Preferred WebRTC codec.",
  "settings.media.codec.auto": "Auto",
  "settings.media.screenAudio": "Screen sharing audio",
  "settings.media.screenAudio.help": "Capture system audio when sharing a tab or screen.",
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
  "settings.security.title": "Безопасность и устройства",
  "settings.security.description": "Ключи E2EE, активные сессии, Passkey и коды восстановления.",
  "settings.security.roomKey": "Ключ комнаты (Epoch #{epoch})",
  "settings.security.localKey": "Локальный E2EE ключ активен",
  "settings.security.rotating": "Ротация…",
  "settings.security.rotate": "Перевыпустить ключ",
  "settings.security.devices": "Активные устройства ({count})",
  "settings.security.refresh": "Обновить",
  "settings.security.device": "Устройство",
  "settings.security.current": "{name} (текущее)",
  "settings.security.sessions": "Сессий: {count} · {id}",
  "settings.security.revoke": "Отозвать",
  "settings.security.account": "Текущий аккаунт: @{username}",
  "settings.security.logout.help": "Завершить сессию в этом браузере.",
  "settings.security.logout": "Выйти",
  "settings.security.error.http": "Не удалось загрузить список устройств ({status}).",
  "settings.security.error.invalid": "Сервер вернул некорректный список устройств.",
  "settings.security.error.load": "Не удалось загрузить устройства",
  "settings.media.title": "Звонки и Media E2EE",
  "settings.media.description": "Параметры голосовых комнат (Go-SFU), P2P-звонков и устройств.",
  "settings.media.e2ee": "Дополнительное Media E2EE v4",
  "settings.media.e2ee.help": "Сквозное шифрование RTP-кадров с динамической ротацией ключей.",
  "settings.media.sfu": "Встроенный Go-SFU",
  "settings.media.sfu.help": "Многопользовательские голосовые каналы до 10 участников.",
  "settings.media.ptt": "Push-to-Talk (рация)",
  "settings.media.ptt.help": "Передача голоса только при удержании клавиши.",
  "settings.media.ptt.changeKey": "Нажмите для смены клавиши",
  "settings.media.ptt.capture": "Нажмите клавишу…",
  "settings.media.ptt.space": "Пробел",
  "settings.media.microphone": "Микрофон",
  "settings.media.microphone.help": "Источник аудио для звонков.",
  "settings.media.output": "Устройство вывода",
  "settings.media.output.help": "Динамики или наушники.",
  "settings.media.camera": "Камера",
  "settings.media.camera.help": "Источник видео для видеозвонков.",
  "settings.media.device.default": "По умолчанию",
  "settings.media.device.microphone": "Микрофон {number}",
  "settings.media.device.output": "Выход {number}",
  "settings.media.device.camera": "Камера {number}",
  "settings.media.echo": "Эхоподавление и шумоподавление",
  "settings.media.echo.help": "Автоматическая фильтрация микрофона (AEC / NS / AGC).",
  "settings.media.codec": "Видеокодек",
  "settings.media.codec.help": "Приоритетный кодек WebRTC.",
  "settings.media.codec.auto": "Авто",
  "settings.media.screenAudio": "Звук при демонстрации экрана",
  "settings.media.screenAudio.help": "Захватывать системный звук при шаринге вкладки или экрана.",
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

// Restricted plain-text interpolation for the currently migrated message keys.
// This is not a pack parser, general CLDR formatter or admission boundary.
type NumberedDeviceKey = "settings.media.device.microphone" | "settings.media.device.output" | "settings.media.device.camera";
type CoreMessageParams = Record<NumberedDeviceKey, {number: number}> & {
  "settings.security.roomKey": {epoch: number};
  "settings.security.devices": {count: number};
  "settings.security.current": {name: string};
  "settings.security.sessions": {count: number; id: string};
  "settings.security.account": {username: string};
  "settings.security.error.http": {status: number};
};

export function formatCoreMessage<K extends keyof CoreMessageParams>(t: CoreMessageLookup, key: K, params: CoreMessageParams[K]): string {
  const reference = CORE_ENGLISH[key];
  const tokens = (pattern: string) => [...pattern.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/gu)].map(match => match[1]).sort();
  const expected = tokens(reference);
  const candidate = t(key);
  const actual = tokens(candidate);
  const valid = !/[{}]/u.test(candidate.replace(/\{[A-Za-z][A-Za-z0-9]*\}/gu, "")) &&
    actual.length === expected.length && actual.every((name, i) => name === expected[i]);
  const values = params as Record<string, string | number>;
  return (valid ? candidate : reference).replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (_, name: string) => String(values[name]));
}

export function formatNumberedDeviceLabel(t: CoreMessageLookup, key: NumberedDeviceKey, number: number): string {
  return formatCoreMessage(t, key, {number});
}
