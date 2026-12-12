package config

import (
	"net/url"
	"reflect"
	"strconv"
	"strings"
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

func TestLoadParsesMCPAndBotSettings(t *testing.T) {
	t.Setenv("MCP_ENABLED", "false")
	t.Setenv("MAX_BOTS", "25")
	t.Setenv("MCP_BOOTSTRAP_KEY", "  short-key  ")
	cfg := Load()
	if cfg.MCPEnabled {
		t.Fatal("expected MCP_ENABLED=false to disable MCP")
	}
	if cfg.MaxBots != 25 {
		t.Fatalf("MaxBots = %d, want 25", cfg.MaxBots)
	}
	if cfg.MCPBootstrapKeyValid() {
		t.Fatal("bootstrap key shorter than 32 chars must be rejected")
	}

	t.Setenv("MCP_ENABLED", "true")
	t.Setenv("MCP_BOOTSTRAP_KEY", strings.Repeat("a", 32))
	cfg = Load()
	if cfg.MCPBootstrapKeyValid() {
		t.Fatal("low-entropy repeated bootstrap key must be rejected")
	}

	t.Setenv("MCP_BOOTSTRAP_KEY", "hc_boot_9f8e7d6c5b4a3210_ZyXwVuTsRqPo")
	cfg = Load()
	if !cfg.MCPEnabled || !cfg.MCPBootstrapKeyValid() {
		t.Fatalf("expected valid high-entropy MCP config, got %#v", cfg)
	}
}

func TestLoadValidatedAcceptsValidSettings(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://client.example/, http://localhost:3000")
	t.Setenv("TURN_TLS_PORT", "0")
	t.Setenv("MAX_BOTS", "0")
	t.Setenv("FILE_TTL_DAYS", "0")
	t.Setenv("LOG_LEVEL", "Production")

	cfg, err := LoadValidated()
	if err != nil {
		t.Fatalf("expected valid config to load cleanly, got %v", err)
	}
	if cfg.MaxBots != 0 || cfg.TurnTLSPort != 0 || cfg.FileTTLDays != 0 {
		t.Fatalf("expected zero optional TURN_TLS_PORT and FILE_TTL_DAYS, got tls=%d ttl=%d", cfg.TurnTLSPort, cfg.FileTTLDays)
	}
}

func TestLoadValidatedRejectsMalformedAndOutOfRangeValues(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
	}{
		{name: "whitespace HTTP_ADDR", env: map[string]string{"HTTP_ADDR": "   "}},
		{name: "whitespace DATA_DIR", env: map[string]string{"DATA_DIR": " \t "}},
		{name: "malformed MCP_ENABLED", env: map[string]string{"MCP_ENABLED": "maybe"}},
		{name: "malformed SFU_FORCE_TURN", env: map[string]string{"SFU_FORCE_TURN": "nope"}},
		{name: "unparsable MAX_USERS", env: map[string]string{"MAX_USERS": "abc"}},
		{name: "unparsable MAX_BOTS", env: map[string]string{"MAX_BOTS": "abc"}},
		{name: "unparsable TURN_PORT", env: map[string]string{"TURN_PORT": "abc"}},
		{name: "unparsable TURN_TLS_PORT", env: map[string]string{"TURN_TLS_PORT": "abc"}},
		{name: "unparsable TURN_TTL_HOURS", env: map[string]string{"TURN_TTL_HOURS": "abc"}},
		{name: "unparsable STORAGE_QUOTA_GB", env: map[string]string{"STORAGE_QUOTA_GB": "abc"}},
		{name: "unparsable MAX_FILE_GB", env: map[string]string{"MAX_FILE_GB": "abc"}},
		{name: "unparsable FILE_TTL_DAYS", env: map[string]string{"FILE_TTL_DAYS": "abc"}},
		{name: "unparsable MESSAGE_RETENTION_DAYS", env: map[string]string{"MESSAGE_RETENTION_DAYS": "abc"}},
		{name: "zero MAX_USERS", env: map[string]string{"MAX_USERS": "0"}},
		{name: "negative MAX_USERS", env: map[string]string{"MAX_USERS": "-1"}},
		{name: "negative MAX_BOTS", env: map[string]string{"MAX_BOTS": "-1"}},
		{name: "zero TURN_PORT", env: map[string]string{"TURN_PORT": "0"}},
		{name: "high TURN_PORT", env: map[string]string{"TURN_PORT": "65536"}},
		{name: "negative TURN_TLS_PORT", env: map[string]string{"TURN_TLS_PORT": "-1"}},
		{name: "high TURN_TLS_PORT", env: map[string]string{"TURN_TLS_PORT": "65536"}},
		{name: "zero TURN_TTL_HOURS", env: map[string]string{"TURN_TTL_HOURS": "0"}},
		{name: "negative TURN_TTL_HOURS", env: map[string]string{"TURN_TTL_HOURS": "-1"}},
		{name: "zero STORAGE_QUOTA_GB", env: map[string]string{"STORAGE_QUOTA_GB": "0"}},
		{name: "overflow STORAGE_QUOTA_GB", env: map[string]string{"STORAGE_QUOTA_GB": "8589934592"}},
		{name: "zero MAX_FILE_GB", env: map[string]string{"MAX_FILE_GB": "0"}},
		{name: "overflow MAX_FILE_GB", env: map[string]string{"MAX_FILE_GB": "8589934592"}},
		{name: "negative FILE_TTL_DAYS", env: map[string]string{"FILE_TTL_DAYS": "-1"}},
		{name: "high FILE_TTL_DAYS", env: map[string]string{"FILE_TTL_DAYS": "3651"}},
		{name: "negative MESSAGE_RETENTION_DAYS", env: map[string]string{"MESSAGE_RETENTION_DAYS": "-1"}},
		{name: "invalid LOG_LEVEL", env: map[string]string{"LOG_LEVEL": "invalid-level"}},
		{name: "invalid CORS scheme", env: map[string]string{"CORS_ALLOWED_ORIGINS": "ftp://example.com"}},
		{name: "CORS userinfo", env: map[string]string{"CORS_ALLOWED_ORIGINS": "https://user:pass@example.com"}},
		{name: "CORS path", env: map[string]string{"CORS_ALLOWED_ORIGINS": "https://example.com/path"}},
		{name: "CORS query", env: map[string]string{"CORS_ALLOWED_ORIGINS": "https://example.com?q=1"}},
		{name: "CORS fragment", env: map[string]string{"CORS_ALLOWED_ORIGINS": "https://example.com#frag"}},
		{name: "CORS invalid url", env: map[string]string{"CORS_ALLOWED_ORIGINS": "://bad"}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			if _, err := LoadValidated(); err == nil {
				t.Fatalf("expected LoadValidated() to fail for %s", tc.name)
			}
		})
	}
}

func TestConfigValidateRejectsInvalidDirectStruct(t *testing.T) {
	cfg := Load()
	cfg.HTTPAddr = ""
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected Validate() to fail on empty HTTPAddr")
	}
}

func TestLoadValidatedRedactsInvalidValues(t *testing.T) {
	for _, tc := range []struct{ key, value string }{
		{"MAX_USERS", "synthetic-confidential-value"},
		{"CORS_ALLOWED_ORIGINS", "https://synthetic-confidential-value@example.test"},
		{"CORS_ALLOWED_ORIGINS", "https://synthetic-confidential-value%zz.example"},
	} {
		t.Run(tc.key+tc.value, func(t *testing.T) {
			t.Setenv(tc.key, tc.value)
			_, err := LoadValidated()
			if err == nil {
				t.Fatal("expected validation failure")
			}
			if !strings.Contains(err.Error(), tc.key) || strings.Contains(err.Error(), "synthetic-confidential-value") {
				t.Fatal("validation error does not identify field safely")
			}
		})
	}
}
func TestLoadValidatedRejectsTurnDurationOverflow(t *testing.T) {
	t.Setenv("TURN_TTL_HOURS", "2562048")
	if _, err := LoadValidated(); err == nil {
		t.Fatal("overflowing TURN duration accepted")
	}
	t.Setenv("TURN_TTL_HOURS", "2562047")
	if _, err := LoadValidated(); err != nil {
		t.Fatalf("maximum representable TURN duration rejected: %v", err)
	}
}

func TestValidateOriginAuthorityBoundaries(t *testing.T) {
	for _, raw := range []string{"https://:443", "https://example.test?", "https://example.test#", "https://example.test:", "https://example.test:0", "https://example.test:65536", "https://example.test:9999999999999999999999"} {
		t.Run(raw, func(t *testing.T) {
			t.Setenv("CORS_ALLOWED_ORIGINS", raw)
			if _, err := LoadValidated(); err == nil {
				t.Fatal("invalid origin accepted")
			}
		})
	}
	for _, raw := range []string{"https://example.test", "https://example.test:443", "http://localhost:1", "http://localhost:65535", "https://[::1]:443", "https://[::1]"} {
		t.Run(raw, func(t *testing.T) {
			t.Setenv("CORS_ALLOWED_ORIGINS", raw)
			if _, err := LoadValidated(); err != nil {
				t.Fatalf("valid origin rejected: %v", err)
			}
		})
	}
}

func FuzzValidateOrigin(f *testing.F) {
	for _, seed := range []string{"https://example.test", "http://localhost:3000", "https://[::1]:443", "https://example.test/path", "https://", "https://user@example.test", "invalid"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		err := validateOrigin(raw)
		if err != nil {
			switch err.Error() {
			case "invalid origin URL", "scheme must be http or https", "host must not be empty", "userinfo is not allowed", "path, query, and fragment are not allowed", "port must be between 1 and 65535":
			default:
				t.Fatal("unexpected diagnostic class")
			}
			return
		}
		u, parseErr := url.Parse(raw)
		if parseErr != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Path != "" || u.ForceQuery || u.RawQuery != "" || strings.Contains(raw, "#") {
			t.Fatal("accepted origin violates structural constraints")
		}
		if port := u.Port(); port != "" || strings.HasSuffix(u.Host, ":") {
			n, err := strconv.Atoi(port)
			if err != nil || n < 1 || n > 65535 {
				t.Fatal("accepted origin has invalid port")
			}
		}
	})
}
