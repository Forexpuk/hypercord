pub const ENGLISH_LOCALE: &str = "en";

pub const KEYS: [&str; 5] = [
    "tray.open",
    "tray.server_prod",
    "tray.server_staging",
    "tray.reload",
    "tray.quit",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShellMessages {
    locale: &'static str,
}

impl ShellMessages {
    pub fn default_english() -> Self {
        Self {
            locale: ENGLISH_LOCALE,
        }
    }

    pub fn for_locale(raw: Option<&str>) -> Self {
        let locale = match raw.map(str::trim) {
            Some(value) if value.eq_ignore_ascii_case("ru") => "ru",
            _ => ENGLISH_LOCALE,
        };
        Self { locale }
    }

    pub fn locale(&self) -> &'static str {
        self.locale
    }

    pub fn get(&self, key: &str) -> &'static str {
        if self.locale == "ru" {
            match key {
                "tray.open" => "Открыть HyperCord",
                "tray.server_prod" => "Сервер: Production",
                "tray.server_staging" => "Сервер: Staging",
                "tray.reload" => "Перезагрузить",
                "tray.quit" => "Выход",
                _ => "",
            }
        } else {
            match key {
                "tray.open" => "Open HyperCord",
                "tray.server_prod" => "Server: Production",
                "tray.server_staging" => "Server: Staging",
                "tray.reload" => "Reload",
                "tray.quit" => "Quit",
                _ => "",
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ShellMessages, ENGLISH_LOCALE, KEYS};

    #[test]
    fn english_baseline_covers_all_tray_keys_without_cyrillic() {
        let messages = ShellMessages::default_english();
        assert_eq!(messages.locale(), ENGLISH_LOCALE);
        for key in KEYS {
            let value = messages.get(key);
            assert!(!value.is_empty(), "missing English value for {key}");
            assert!(
                !value
                    .chars()
                    .any(|ch| ('\u{0400}'..='\u{04FF}').contains(&ch)),
                "unexpected Cyrillic in English value for {key}: {value}"
            );
        }
        assert_eq!(messages.get("tray.open"), "Open HyperCord");
        assert_eq!(messages.get("tray.server_prod"), "Server: Production");
        assert_eq!(messages.get("tray.server_staging"), "Server: Staging");
        assert_eq!(messages.get("tray.reload"), "Reload");
        assert_eq!(messages.get("tray.quit"), "Quit");
        assert_eq!(messages.get("unknown.key"), "");
    }

    #[test]
    fn russian_compatibility_resolves_only_for_exact_trimmed_ru() {
        for raw in ["ru", "RU", " ru "] {
            let messages = ShellMessages::for_locale(Some(raw));
            assert_eq!(messages.locale(), "ru");
            assert_eq!(messages.get("tray.open"), "Открыть HyperCord");
            assert_eq!(messages.get("tray.server_prod"), "Сервер: Production");
            assert_eq!(messages.get("tray.server_staging"), "Сервер: Staging");
            assert_eq!(messages.get("tray.reload"), "Перезагрузить");
            assert_eq!(messages.get("tray.quit"), "Выход");
        }
    }

    #[test]
    fn unsupported_or_malformed_locales_fall_back_to_english() {
        for raw in [None, Some(""), Some("ja"), Some("fr-FR"), Some("../evil")] {
            let messages = ShellMessages::for_locale(raw);
            assert_eq!(messages.locale(), ENGLISH_LOCALE);
            assert_eq!(messages.get("tray.open"), "Open HyperCord");
            assert_eq!(messages.get("tray.quit"), "Quit");
        }
    }
}
