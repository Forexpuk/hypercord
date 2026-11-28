package config

import (
	"reflect"
	"testing"
)

func TestLoadParsesExplicitCORSOrigins(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://client.example/, http://localhost:3000, ,")
	cfg := Load()
	want := []string{"https://client.example", "http://localhost:3000"}
	if !reflect.DeepEqual(cfg.AllowedOrigins, want) {
		t.Fatalf("AllowedOrigins = %#v, want %#v", cfg.AllowedOrigins, want)
	}
}

func TestLoadParsesTurnstileSettings(t *testing.T) {
	t.Setenv("TURNSTILE_SITE_KEY", "  site-key  ")
	t.Setenv("TURNSTILE_SECRET_KEY", " secret-key ")
	t.Setenv("TURNSTILE_HOSTNAMES", "chat.example.com, localhost ,")
	cfg := Load()
	if !cfg.TurnstileConfigured() || cfg.TurnstileMisconfigured() {
		t.Fatalf("Turnstile configuration state is wrong: %#v", cfg)
	}
	if cfg.TurnstileSiteKey != "site-key" || cfg.TurnstileSecretKey != "secret-key" {
		t.Fatalf("Turnstile credentials were not trimmed: %#v", cfg)
	}
	want := []string{"chat.example.com", "localhost"}
	if !reflect.DeepEqual(cfg.TurnstileHostnames, want) {
		t.Fatalf("TurnstileHostnames = %#v, want %#v", cfg.TurnstileHostnames, want)
	}
}

func TestTurnstileRejectsPartialConfiguration(t *testing.T) {
	t.Setenv("TURNSTILE_SITE_KEY", "site-key")
	t.Setenv("TURNSTILE_SECRET_KEY", "")
	cfg := Load()
	if cfg.TurnstileConfigured() || !cfg.TurnstileMisconfigured() {
		t.Fatalf("partial Turnstile config should be marked misconfigured: %#v", cfg)
	}
}

func TestTurnstileRequiresExplicitHostnameAllowlist(t *testing.T) {
	t.Setenv("TURNSTILE_SITE_KEY", "site-key")
	t.Setenv("TURNSTILE_SECRET_KEY", "secret-key")
	t.Setenv("TURNSTILE_HOSTNAMES", "")
	cfg := Load()
	if cfg.TurnstileConfigured() || !cfg.TurnstileMisconfigured() {
		t.Fatalf("Turnstile must require an explicit hostname allowlist: %#v", cfg)
	}
}
