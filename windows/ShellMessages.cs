using System;
using System.Collections.Generic;

namespace HyperCord;

/// <summary>
/// Embedded native shell message catalog for the Windows desktop wrapper.
/// Embedded English ("en") is the mandatory baseline and fallback for all
/// unsupported or missing locales.
/// </summary>
public static class ShellMessages
{
    public const string EnglishLocale = "en";

    private static readonly IReadOnlyDictionary<string, string> English = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["app.alreadyRunning"] = "HyperCord is already running (check the system tray icon).",
        ["tray.server"] = "Server",
        ["tray.production"] = "Production (hc.nexxrt.com)",
        ["tray.staging"] = "Staging (gazenwagen.nexxrt.com)",
        ["tray.customServerUrl"] = "Enter another HTTPS URL...",
        ["tray.open"] = "Open HyperCord",
        ["tray.reload"] = "Reload",
        ["tray.checkUpdates"] = "Check for updates...",
        ["tray.exit"] = "Exit",
        ["serverDialog.title"] = "HyperCord Server Address",
        ["serverDialog.prompt"] = "Enter the server HTTPS URL (e.g. https://hc.nexxrt.com):",
        ["serverDialog.connect"] = "Connect",
        ["serverDialog.cancel"] = "Cancel",
        ["serverDialog.invalidUrl"] = "Invalid address. A valid HTTPS URL without embedded credentials is required.",
        ["updates.title"] = "HyperCord Updates",
        ["updates.updateTitle"] = "HyperCord Update",
        ["updates.checkFailed"] = "Failed to check for updates on GitHub Releases.",
        ["updates.available"] = "A new version of HyperCord is available: v{latest} (installed v{current}).\nOpen the release page with SHA256SUMS?",
        ["updates.upToDate"] = "HyperCord is up to date (v{current}).",
        ["updates.networkError"] = "Network error while checking for updates.",
        ["notify.defaultBody"] = "New event in HyperCord",
        ["webview.initError"] = "Failed to start WebView2 Runtime.\nPlease install Microsoft Edge WebView2 Runtime.\n\nDetails: {details}",
        ["webview.errorTitle"] = "HyperCord — Error",
        ["tray.minimizedNotice"] = "Application minimized to the system tray",
    };

    private static readonly IReadOnlyDictionary<string, IReadOnlyDictionary<string, string>> OptionalCatalogs =
        new Dictionary<string, IReadOnlyDictionary<string, string>>(StringComparer.OrdinalIgnoreCase)
        {
            ["ru"] = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["app.alreadyRunning"] = "HyperCord уже запущен (проверьте значок в трее).",
                ["tray.server"] = "Сервер",
                ["tray.production"] = "Продакшен (hc.nexxrt.com)",
                ["tray.staging"] = "Стейджинг (gazenwagen.nexxrt.com)",
                ["tray.customServerUrl"] = "Указать другой HTTPS URL...",
                ["tray.open"] = "Открыть HyperCord",
                ["tray.reload"] = "Перезагрузить",
                ["tray.checkUpdates"] = "Проверить обновления...",
                ["tray.exit"] = "Выход",
                ["serverDialog.title"] = "Адрес сервера HyperCord",
                ["serverDialog.prompt"] = "Введите HTTPS URL сервера (например https://hc.nexxrt.com):",
                ["serverDialog.connect"] = "Подключиться",
                ["serverDialog.cancel"] = "Отмена",
                ["serverDialog.invalidUrl"] = "Некорректный адрес. Требуется валидный HTTPS URL без логина/пароля в ссылке.",
                ["updates.title"] = "Обновления HyperCord",
                ["updates.updateTitle"] = "Обновление HyperCord",
                ["updates.checkFailed"] = "Не удалось проверить обновления на GitHub Releases.",
                ["updates.available"] = "Доступна новая версия HyperCord: v{latest} (установлена v{current}).\nОткрыть страницу релиза с SHA256SUMS?",
                ["updates.upToDate"] = "Установлена актуальная версия HyperCord (v{current}).",
                ["updates.networkError"] = "Ошибка сети при проверке обновлений.",
                ["notify.defaultBody"] = "Новое событие в HyperCord",
                ["webview.initError"] = "Не удалось запустить WebView2 Runtime.\nУстановите Microsoft Edge WebView2 Runtime.\n\nДетали: {details}",
                ["webview.errorTitle"] = "HyperCord — Ошибка",
                ["tray.minimizedNotice"] = "Приложение свёрнуто в трей",
            },
        };

    public static IReadOnlyCollection<string> Keys => (IReadOnlyCollection<string>)English.Keys;

    public static string Get(string key, string? locale = null)
    {
        if (!English.TryGetValue(key, out var englishValue))
        {
            throw new KeyNotFoundException($"Unknown Windows shell message key: '{key}'.");
        }

        if (!string.IsNullOrWhiteSpace(locale) &&
            !string.Equals(locale, EnglishLocale, StringComparison.OrdinalIgnoreCase) &&
            OptionalCatalogs.TryGetValue(locale.Trim(), out var optional) &&
            optional.TryGetValue(key, out var localized) &&
            !string.IsNullOrWhiteSpace(localized))
        {
            return localized;
        }

        return englishValue;
    }

    public static string Format(string key, string? locale, params (string Name, string Value)[] args)
    {
        var result = Get(key, locale);
        foreach (var (name, value) in args)
        {
            result = result.Replace("{" + name + "}", value ?? string.Empty, StringComparison.Ordinal);
        }
        return result;
    }
}
