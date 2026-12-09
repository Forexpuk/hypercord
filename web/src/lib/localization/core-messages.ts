import { canonicalLocale, resolveMessage, type MessageCatalog } from "./locale-resolution";

// The embedded English catalog is the reference schema for migrated Core
// surfaces. Add keys here before introducing optional translations.
export const CORE_ENGLISH = Object.freeze({
  "dialogs.shortcuts.title": "Keyboard shortcuts",
  "dialogs.shortcuts.description": "Quick navigation and keyboard controls.",
  "dialogs.shortcuts.close": "Close keyboard shortcuts",
  "dialogs.shortcuts.desktop": "Available on desktop",
  "dialogs.shortcuts.dismiss": "Close",
  "dialogs.shortcuts.palette": "Open the command palette and quick navigation",
  "dialogs.shortcuts.send": "Send message / insert a line break",
  "dialogs.shortcuts.context": "Open the selected item’s context menu",
  "dialogs.shortcuts.escape": "Close a window or menu, or cancel resizing",
  "dialogs.shortcuts.resize.keys": "Arrow keys on a separator",
  "dialogs.shortcuts.resize": "Resize the panel (Shift: larger step; Home: reset)",
  "dialogs.shortcuts.pip.keys": "Arrow keys on the PiP call window",
  "dialogs.shortcuts.pip": "Move the PiP window (Shift + arrow: snap to edge; Home: reset)",
  "dialogs.shortcuts.ptt.keys": "V (during a call)",
  "dialogs.shortcuts.ptt": "Push-to-Talk (when enabled in settings)",
  "layout.grip.rail": "Toolbar width",
  "layout.grip.nav": "Chat list width",
  "layout.grip.roster": "Member list width",
  "layout.grip.dm": "Conversation partner panel width",
  "layout.grip.draft": "Message field height",
  "layout.grip.call": "Call height",
  "layout.grip.files": "File list width",
  "layout.grip.settings": "Category list width",
  "layout.grip.window.east": "Window width",
  "layout.grip.window.west": "Window width (left edge)",
  "layout.grip.window.bottom": "Window height",
  "layout.grip.window.top": "Window height (top edge)",
  "layout.grip.tooltip": "{label} · Double-click to reset",
  "layout.grip.pixels": "{value} px",
  "layout.grip.percent": "{value}%",
  "settings.monitor.title": "Server monitor and diagnostics",
  "settings.monitor.description": "Connection telemetry, server load and local client logs.",
  "settings.monitor.online": "Online ({ping} ms)",
  "settings.monitor.reconnecting": "Reconnecting…",
  "settings.monitor.version": "Version",
  "settings.monitor.versions": "v{server} (client v{client})",
  "settings.monitor.packetLoss": "WebRTC packet loss",
  "settings.monitor.uptime": "Uptime / Goroutines",
  "settings.monitor.uptime.days": "{days}d {hours}h",
  "settings.monitor.uptime.hours": "{hours}h {minutes}m",
  "settings.monitor.uptime.minutes": "{minutes}m {seconds}s",
  "settings.monitor.rtt": "WebSocket latency (RTT)",
  "settings.monitor.availability": "Connection availability",
  "settings.monitor.sparkline.ms": "{latest} ms · avg {average}",
  "settings.monitor.sparkline.percent": "{latest} % · avg {average}",
  "settings.monitor.logs": "Client log ({count})",
  "settings.monitor.logLevel.production": "Production",
  "settings.monitor.logLevel.debug": "Debug",
  "settings.monitor.logLevel.verbose": "Verbose",
  "settings.monitor.export": "Export",
  "settings.monitor.empty": "No log entries yet…",
  "settings.securityV2.recovery.title": "TOTP recovery codes",
  "settings.securityV2.recovery.count": "Unused codes: {remaining} of {total}",
  "settings.securityV2.recovery.help": "One-time sign-in codes if you lose your authenticator phone",
  "settings.securityV2.recovery.generate": "Generate 8 codes",
  "settings.securityV2.recovery.warning": "Store these codes safely. They cannot be shown again:",
  "settings.securityV2.recovery.copy": "Copy",
  "settings.securityV2.recovery.copied": "Copied",
  "settings.securityV2.recovery.error": "Unable to generate recovery codes",
  "settings.securityV2.recovery.http": "Unable to generate recovery codes (HTTP {status})",
  "settings.securityV2.passkey.title": "Passkeys / WebAuthn (Windows Hello / biometrics)",
  "settings.securityV2.passkey.name": "Key name (e.g. Windows Hello laptop)",
  "settings.securityV2.passkey.add": "Add passkey",
  "settings.securityV2.passkey.details": "Algorithm: {algorithm} • Uses: {count}",
  "settings.securityV2.passkey.delete": "Delete passkey: {name}",
  "settings.securityV2.passkey.unsupported": "WebAuthn / passkeys are not supported by this browser.",
  "settings.securityV2.passkey.cancelled": "Passkey registration cancelled",
  "settings.securityV2.passkey.noSpki": "The browser did not return an SPKI public key",
  "settings.securityV2.passkey.added": "Passkey added successfully!",
  "settings.securityV2.passkey.error": "Unable to add passkey",
  "settings.securityV2.passkey.http": "Unable to add passkey (HTTP {status})",
  "settings.securityV2.passkey.deleteHttp": "Unable to delete passkey (HTTP {status})",
  "settings.securityV2.pqc.title": "Post-quantum protection (FIPS 203 ML-KEM-1024 + AES-256-GCM)",
  "settings.securityV2.pqc.help": "Hybrid room-key sealing using X25519 + ML-KEM-1024 (protection against Harvest Now, Decrypt Later)",
  "settings.securityV2.pqc.activate": "Activate PQC",
  "settings.securityV2.pqc.saved": "Hybrid post-quantum FIPS 203 ML-KEM-1024 key (1568 bytes) registered and saved in encrypted storage.",
  "settings.securityV2.pqc.registered": "Hybrid post-quantum FIPS 203 ML-KEM-1024 key (1568 bytes) registered.",
  "settings.securityV2.pqc.error": "Unable to activate PQC",
  "settings.securityV2.pqc.http": "Unable to activate PQC (HTTP {status})",
  "settings.securityV2.audit.show": "Security and key rotation audit log (show)",
  "settings.securityV2.audit.hide": "Security and key rotation audit log (hide)",
  "settings.securityV2.audit.empty": "No audit entries yet.",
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
export type CoreMessageLookup = ((key: CoreMessageKey) => string) & {readonly locale: string};

// Transitional compiled compatibility catalog. Not an installed pack, and
// not an available-locale inventory. Remove the legacy composition default
// when the complete English baseline and authenticated pack lifecycle land.
export const LEGACY_RUSSIAN = Object.freeze({
  "dialogs.shortcuts.title": "Горячие клавиши",
  "dialogs.shortcuts.description": "Быстрая навигация и управление с клавиатуры.",
  "dialogs.shortcuts.close": "Закрыть горячие клавиши",
  "dialogs.shortcuts.desktop": "Доступно на десктопе",
  "dialogs.shortcuts.dismiss": "Закрыть",
  "dialogs.shortcuts.palette": "Открыть командную палитру и быстрый переход",
  "dialogs.shortcuts.send": "Отправить сообщение / перенос строки",
  "dialogs.shortcuts.context": "Открыть контекстное меню выбранного элемента",
  "dialogs.shortcuts.escape": "Закрыть окно, меню или отменить перетаскивание границы",
  "dialogs.shortcuts.resize.keys": "Стрелки на разделителе",
  "dialogs.shortcuts.resize": "Изменить ширину/высоту панели (Shift — крупный шаг, Home — сброс)",
  "dialogs.shortcuts.pip.keys": "Стрелки на окне звонка PiP",
  "dialogs.shortcuts.pip": "Сдвинуть PiP-окно (Shift + стрелка — примагнитить к краю, Home — сброс)",
  "dialogs.shortcuts.ptt.keys": "V (в звонке)",
  "dialogs.shortcuts.ptt": "Push-to-Talk (при включённой рации в настройках)",
  "layout.grip.rail": "Ширина панели инструментов",
  "layout.grip.nav": "Ширина списка чатов",
  "layout.grip.roster": "Ширина списка участников",
  "layout.grip.dm": "Ширина панели собеседника",
  "layout.grip.draft": "Высота поля сообщения",
  "layout.grip.call": "Высота звонка",
  "layout.grip.files": "Ширина списка файлов",
  "layout.grip.settings": "Ширина списка категорий",
  "layout.grip.window.east": "Ширина окна",
  "layout.grip.window.west": "Ширина окна (левый край)",
  "layout.grip.window.bottom": "Высота окна",
  "layout.grip.window.top": "Высота окна (верхний край)",
  "layout.grip.tooltip": "{label} · Двойной щелчок: сбросить",
  "layout.grip.pixels": "{value} пикс.",
  "layout.grip.percent": "{value}%",
  "settings.monitor.title": "Монитор сервера и диагностика",
  "settings.monitor.description": "Телеметрия соединения, нагрузка сервера и локальные клиентские логи.",
  "settings.monitor.online": "Онлайн ({ping} мс)",
  "settings.monitor.reconnecting": "Переподключение…",
  "settings.monitor.version": "Версия",
  "settings.monitor.versions": "v{server} (клиент v{client})",
  "settings.monitor.packetLoss": "Потери WebRTC",
  "settings.monitor.uptime": "Аптайм / Горутины",
  "settings.monitor.uptime.days": "{days}д {hours}ч",
  "settings.monitor.uptime.hours": "{hours}ч {minutes}м",
  "settings.monitor.uptime.minutes": "{minutes}м {seconds}с",
  "settings.monitor.rtt": "Задержка WebSocket (RTT)",
  "settings.monitor.availability": "Доступность канала",
  "settings.monitor.sparkline.ms": "{latest} мс · ср {average}",
  "settings.monitor.sparkline.percent": "{latest} % · ср {average}",
  "settings.monitor.logs": "Клиентский журнал ({count})",
  "settings.monitor.logLevel.production": "production",
  "settings.monitor.logLevel.debug": "debug",
  "settings.monitor.logLevel.verbose": "verbose",
  "settings.monitor.export": "Экспорт",
  "settings.monitor.empty": "Записей пока нет…",
  "settings.securityV2.recovery.title": "Резервные коды восстановления TOTP",
  "settings.securityV2.recovery.count": "Осталось неиспользованных: {remaining} из {total}",
  "settings.securityV2.recovery.help": "Одноразовые коды для входа при потере телефона с аутентификатором",
  "settings.securityV2.recovery.generate": "Сгенерировать 8 кодов",
  "settings.securityV2.recovery.warning": "Сохраните эти коды в надёжном месте — повторно показать их невозможно:",
  "settings.securityV2.recovery.copy": "Копировать",
  "settings.securityV2.recovery.copied": "Скопировано",
  "settings.securityV2.recovery.error": "Не удалось сгенерировать коды",
  "settings.securityV2.recovery.http": "Не удалось сгенерировать коды (HTTP {status})",
  "settings.securityV2.passkey.title": "Passkeys / WebAuthn (Windows Hello / Биометрия)",
  "settings.securityV2.passkey.name": "Название ключа (напр. Ноутбук Windows Hello)",
  "settings.securityV2.passkey.add": "Добавить Passkey",
  "settings.securityV2.passkey.details": "Алгоритм: {algorithm} • Использований: {count}",
  "settings.securityV2.passkey.delete": "Удалить Passkey: {name}",
  "settings.securityV2.passkey.unsupported": "WebAuthn / Passkeys не поддерживаются этим браузером.",
  "settings.securityV2.passkey.cancelled": "Регистрация Passkey отменена",
  "settings.securityV2.passkey.noSpki": "Браузер не вернул публичный ключ SPKI",
  "settings.securityV2.passkey.added": "Passkey успешно добавлен!",
  "settings.securityV2.passkey.error": "Не удалось добавить Passkey",
  "settings.securityV2.passkey.http": "Не удалось добавить Passkey (HTTP {status})",
  "settings.securityV2.passkey.deleteHttp": "Ошибка удаления Passkey (HTTP {status})",
  "settings.securityV2.pqc.title": "Постквантовая защита (FIPS 203 ML-KEM-1024 + AES-256-GCM)",
  "settings.securityV2.pqc.help": "Гибридное запечатывание ключей комнаты X25519 + ML-KEM-1024 (защита от Harvest Now, Decrypt Later)",
  "settings.securityV2.pqc.activate": "Активировать PQC",
  "settings.securityV2.pqc.saved": "Гибридный постквантовый ключ FIPS 203 ML-KEM-1024 (1568 Б) зарегистрирован и сохранён в зашифрованном хранилище.",
  "settings.securityV2.pqc.registered": "Гибридный постквантовый ключ FIPS 203 ML-KEM-1024 (1568 Б) зарегистрирован.",
  "settings.securityV2.pqc.error": "Не удалось активировать PQC",
  "settings.securityV2.pqc.http": "Не удалось активировать PQC (HTTP {status})",
  "settings.securityV2.audit.show": "Журнал аудита безопасности и ротаций ключей (показать)",
  "settings.securityV2.audit.hide": "Журнал аудита безопасности и ротаций ключей (скрыть)",
  "settings.securityV2.audit.empty": "Записей аудита пока нет.",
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
  const canonical = canonicalLocale(locale) ?? "en";
  return Object.freeze(Object.assign((key: CoreMessageKey) => resolveMessage(key, CORE_ENGLISH, catalogs, canonical), {locale: canonical}));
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
  "layout.grip.tooltip": {label: string};
  "layout.grip.pixels": {value: number};
  "layout.grip.percent": {value: number};
  "settings.monitor.online": {ping: number};
  "settings.monitor.versions": {server: string; client: string};
  "settings.monitor.uptime.days": {days: number; hours: number};
  "settings.monitor.uptime.hours": {hours: number; minutes: number};
  "settings.monitor.uptime.minutes": {minutes: number; seconds: number};
  "settings.monitor.sparkline.ms": {latest: string; average: string};
  "settings.monitor.sparkline.percent": {latest: string; average: string};
  "settings.monitor.logs": {count: number};
  "settings.securityV2.recovery.count": {remaining: number; total: number};
  "settings.securityV2.recovery.http": {status: number};
  "settings.securityV2.passkey.details": {algorithm: string; count: number};
  "settings.securityV2.passkey.delete": {name: string};
  "settings.securityV2.passkey.http": {status: number};
  "settings.securityV2.passkey.deleteHttp": {status: number};
  "settings.securityV2.pqc.http": {status: number};
};

// Compare the restricted placeholder grammar used by the current formatter.
// This helper is not a language-pack admission validator.
export function corePlaceholderNames(pattern: string): string[] | null {
  const tokens = [...pattern.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/gu)].map(match => match[1]).sort();
  return /[{}]/u.test(pattern.replace(/\{[A-Za-z][A-Za-z0-9]*\}/gu, "")) ? null : tokens;
}

export function matchingCorePlaceholders(reference: string, candidate: string): boolean {
  const expected = corePlaceholderNames(reference);
  const actual = corePlaceholderNames(candidate);
  return expected !== null && actual !== null && actual.length === expected.length && actual.every((name, i) => name === expected[i]);
}

// Keep the TypeScript parameter contract in sync with embedded English literals.
type PlaceholderNames<S extends string> = S extends `${string}{${infer P}}${infer Rest}` ? P | PlaceholderNames<Rest> : never;
type ExpectedParamKeys = {[K in CoreMessageKey]: PlaceholderNames<(typeof CORE_ENGLISH)[K]> extends never ? never : K}[CoreMessageKey];
type ParameterContractErrors = Exclude<ExpectedParamKeys, keyof CoreMessageParams> | Exclude<keyof CoreMessageParams, ExpectedParamKeys> | {
  [K in keyof CoreMessageParams & CoreMessageKey]: Exclude<keyof CoreMessageParams[K], PlaceholderNames<(typeof CORE_ENGLISH)[K]>> | Exclude<PlaceholderNames<(typeof CORE_ENGLISH)[K]>, keyof CoreMessageParams[K]>
}[keyof CoreMessageParams & CoreMessageKey];
type AssertNever<T extends never> = T;
// Type-only regression guard, verified by the standard typecheck.
type CoreParameterContract = AssertNever<ParameterContractErrors>;

export function formatCoreMessage<K extends keyof CoreMessageParams>(t: CoreMessageLookup, key: K, params: CoreMessageParams[K]): string {
  const reference = CORE_ENGLISH[key];
  const candidate = t(key);
  const valid = matchingCorePlaceholders(reference, candidate);
  const values = params as Record<string, string | number>;
  return (valid ? candidate : reference).replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (_, name: string) => String(values[name]));
}

export function formatNumberedDeviceLabel(t: CoreMessageLookup, key: NumberedDeviceKey, number: number): string {
  return formatCoreMessage(t, key, {number});
}

// Render dates in the effective Core locale, never in the browser's unrelated default.
export function formatCoreDateTime(t: CoreMessageLookup, date: Date): string {
  const locale = Intl.DateTimeFormat.supportedLocalesOf([t.locale]).length ? t.locale : "en";
  return date.toLocaleString(locale);
}
