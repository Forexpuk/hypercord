package config

import (
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"
)

type Config struct {
	HTTPAddr             string
	DataDir              string
	WebDir               string
	AllowedOrigins       []string
	SetupToken           string
	MaxUsers             int
	MaxBots              int
	MCPEnabled           bool
	MCPBootstrapKey      string
	TurnSecret           string
	TurnRealm            string
	TurnHost             string
	SFUTurnHost          string
	SFUForceTurn         bool
	TurnPort             int
	TurnTLSPort          int
	TurnTTLHours         int
	TurnstileSiteKey     string
	TurnstileSecretKey   string
	TurnstileHostnames   []string
	StorageQuotaBytes    int64
	MaxFileBytes         int64
	FileTTLDays          int
	MessageRetentionDays int
	LogLevel             string
	AppVersion           string
	SSHAuthLogPath       string
}

func Load() Config {
	cfg := Config{
		HTTPAddr:             envStr("HTTP_ADDR", ":8080"),
		DataDir:              envStr("DATA_DIR", "./data"),
		WebDir:               envStr("WEB_DIR", ""),
		AllowedOrigins:       envList("CORS_ALLOWED_ORIGINS"),
		SetupToken:           envStr("SETUP_TOKEN", ""),
		MaxUsers:             envInt("MAX_USERS", 10),
		MaxBots:              envInt("MAX_BOTS", 10),
		MCPEnabled:           envBool("MCP_ENABLED", true),
		MCPBootstrapKey:      strings.TrimSpace(os.Getenv("MCP_BOOTSTRAP_KEY")),
		TurnSecret:           envStr("TURN_SECRET", ""),
		TurnRealm:            envStr("TURN_REALM", "localhost"),
		TurnHost:             envStr("TURN_HOST", "localhost"),
		SFUTurnHost:          strings.TrimSpace(os.Getenv("SFU_TURN_HOST")),
		SFUForceTurn:         envBool("SFU_FORCE_TURN", false),
		TurnPort:             envInt("TURN_PORT", 3478),
		TurnTLSPort:          envInt("TURN_TLS_PORT", 5349),
		TurnTTLHours:         envInt("TURN_TTL_HOURS", 12),
		TurnstileSiteKey:     strings.TrimSpace(os.Getenv("TURNSTILE_SITE_KEY")),
		TurnstileSecretKey:   strings.TrimSpace(os.Getenv("TURNSTILE_SECRET_KEY")),
		TurnstileHostnames:   envList("TURNSTILE_HOSTNAMES"),
		StorageQuotaBytes:    int64(envInt("STORAGE_QUOTA_GB", 20)) * 1024 * 1024 * 1024,
		MaxFileBytes:         int64(envInt("MAX_FILE_GB", 4)) * 1024 * 1024 * 1024,
		FileTTLDays:          envInt("FILE_TTL_DAYS", 30),
		MessageRetentionDays: envInt("MESSAGE_RETENTION_DAYS", 0),
		LogLevel:             envStr("LOG_LEVEL", "info"),
		AppVersion:           envStr("HYPERCORD_VERSION", ""),
		SSHAuthLogPath:       strings.TrimSpace(os.Getenv("SSH_AUTH_LOG_PATH")),
	}
	return cfg
}

const bytesPerGiB = int64(1024 * 1024 * 1024)

// LoadValidated parses server configuration strictly and rejects invalid,
// unparsable, out-of-range, or overflowing values fail-closed before startup.
func LoadValidated() (Config, error) {
	var errs []error

	httpAddr, err := envStrStrict("HTTP_ADDR", ":8080")
	if err != nil {
		errs = append(errs, err)
	}
	dataDir, err := envStrStrict("DATA_DIR", "./data")
	if err != nil {
		errs = append(errs, err)
	}
	maxUsers, err := envIntStrict("MAX_USERS", 10)
	if err != nil {
		errs = append(errs, err)
	}
	maxBots, err := envIntStrict("MAX_BOTS", 10)
	if err != nil {
		errs = append(errs, err)
	}
	mcpEnabled, err := envBoolStrict("MCP_ENABLED", true)
	if err != nil {
		errs = append(errs, err)
	}
	sfuForceTurn, err := envBoolStrict("SFU_FORCE_TURN", false)
	if err != nil {
		errs = append(errs, err)
	}
	turnPort, err := envIntStrict("TURN_PORT", 3478)
	if err != nil {
		errs = append(errs, err)
	}
	turnTLSPort, err := envIntStrict("TURN_TLS_PORT", 5349)
	if err != nil {
		errs = append(errs, err)
	}
	turnTTLHours, err := envIntStrict("TURN_TTL_HOURS", 12)
	if err != nil {
		errs = append(errs, err)
	}
	storageQuotaGiB, err := envIntStrict("STORAGE_QUOTA_GB", 20)
	if err != nil {
		errs = append(errs, err)
	}
	var storageQuotaBytes int64
	if err == nil {
		storageQuotaBytes, err = gibToBytes("STORAGE_QUOTA_GB", storageQuotaGiB)
		if err != nil {
			errs = append(errs, err)
		}
	}
	maxFileGiB, err := envIntStrict("MAX_FILE_GB", 4)
	if err != nil {
		errs = append(errs, err)
	}
	var maxFileBytes int64
	if err == nil {
		maxFileBytes, err = gibToBytes("MAX_FILE_GB", maxFileGiB)
		if err != nil {
			errs = append(errs, err)
		}
	}
	fileTTLDays, err := envIntStrict("FILE_TTL_DAYS", 30)
	if err != nil {
		errs = append(errs, err)
	}
	messageRetentionDays, err := envIntStrict("MESSAGE_RETENTION_DAYS", 0)
	if err != nil {
		errs = append(errs, err)
	}

	cfg := Config{
		HTTPAddr:             httpAddr,
		DataDir:              dataDir,
		WebDir:               envStr("WEB_DIR", ""),
		AllowedOrigins:       envList("CORS_ALLOWED_ORIGINS"),
		SetupToken:           envStr("SETUP_TOKEN", ""),
		MaxUsers:             maxUsers,
		MaxBots:              maxBots,
		MCPEnabled:           mcpEnabled,
		MCPBootstrapKey:      strings.TrimSpace(os.Getenv("MCP_BOOTSTRAP_KEY")),
		TurnSecret:           envStr("TURN_SECRET", ""),
		TurnRealm:            envStr("TURN_REALM", "localhost"),
		TurnHost:             envStr("TURN_HOST", "localhost"),
		SFUTurnHost:          strings.TrimSpace(os.Getenv("SFU_TURN_HOST")),
		SFUForceTurn:         sfuForceTurn,
		TurnPort:             turnPort,
		TurnTLSPort:          turnTLSPort,
		TurnTTLHours:         turnTTLHours,
		TurnstileSiteKey:     strings.TrimSpace(os.Getenv("TURNSTILE_SITE_KEY")),
		TurnstileSecretKey:   strings.TrimSpace(os.Getenv("TURNSTILE_SECRET_KEY")),
		TurnstileHostnames:   envList("TURNSTILE_HOSTNAMES"),
		StorageQuotaBytes:    storageQuotaBytes,
		MaxFileBytes:         maxFileBytes,
		FileTTLDays:          fileTTLDays,
		MessageRetentionDays: messageRetentionDays,
		LogLevel:             envStr("LOG_LEVEL", "info"),
		AppVersion:           envStr("HYPERCORD_VERSION", ""),
		SSHAuthLogPath:       strings.TrimSpace(os.Getenv("SSH_AUTH_LOG_PATH")),
	}
	if len(errs) > 0 {
		return Config{}, errors.Join(errs...)
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate checks domain bounds and structural invariants on Config fields
// without logging secret values.
func (c Config) Validate() error {
	var errs []error

	if strings.TrimSpace(c.HTTPAddr) == "" {
		errs = append(errs, errors.New("HTTP_ADDR must not be empty"))
	}
	if strings.TrimSpace(c.DataDir) == "" {
		errs = append(errs, errors.New("DATA_DIR must not be empty"))
	}
	if c.MaxUsers <= 0 {
		errs = append(errs, errors.New("MAX_USERS must be positive"))
	}
	if c.MaxBots < 0 {
		errs = append(errs, errors.New("MAX_BOTS must not be negative"))
	}
	if c.TurnPort < 1 || c.TurnPort > 65535 {
		errs = append(errs, errors.New("TURN_PORT must be between 1 and 65535"))
	}
	if c.TurnTLSPort < 0 || c.TurnTLSPort > 65535 {
		errs = append(errs, errors.New("TURN_TLS_PORT must be between 0 and 65535"))
	}
	if c.TurnTTLHours <= 0 || int64(c.TurnTTLHours) > int64(math.MaxInt64)/int64(time.Hour) {
		errs = append(errs, errors.New("TURN_TTL_HOURS must be positive and fit in time.Duration"))
	}
	if c.StorageQuotaBytes <= 0 {
		errs = append(errs, errors.New("STORAGE_QUOTA_GB must be positive"))
	}
	if c.MaxFileBytes <= 0 {
		errs = append(errs, errors.New("MAX_FILE_GB must be positive"))
	}
	if c.FileTTLDays < 0 || c.FileTTLDays > 3650 {
		errs = append(errs, errors.New("FILE_TTL_DAYS must be between 0 and 3650"))
	}
	if c.MessageRetentionDays < 0 {
		errs = append(errs, errors.New("MESSAGE_RETENTION_DAYS must not be negative"))
	}
	for _, origin := range c.AllowedOrigins {
		if err := validateOrigin(origin); err != nil {
			errs = append(errs, fmt.Errorf("CORS_ALLOWED_ORIGINS: %w", err))
		}
	}
	switch strings.ToLower(strings.TrimSpace(c.LogLevel)) {
	case "", "debug", "verbose", "info", "warn", "warning", "error", "production":
	default:
		errs = append(errs, errors.New("LOG_LEVEL must be one of debug, verbose, info, warn, warning, error, production"))
	}
	return errors.Join(errs...)
}

func validateOrigin(origin string) error {
	u, err := url.Parse(origin)
	if err != nil {
		return errors.New("invalid origin URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return errors.New("scheme must be http or https")
	}
	if u.Hostname() == "" {
		return errors.New("host must not be empty")
	}
	if u.User != nil {
		return errors.New("userinfo is not allowed")
	}
	if u.Path != "" || u.ForceQuery || u.RawQuery != "" || strings.Contains(origin, "#") {
		return errors.New("path, query, and fragment are not allowed")
	}
	if port := u.Port(); port != "" || strings.HasSuffix(u.Host, ":") {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return errors.New("port must be between 1 and 65535")
		}
	}
	return nil
}

func envStrStrict(key, def string) (string, error) {
	v := os.Getenv(key)
	if v == "" {
		return def, nil
	}
	if strings.TrimSpace(v) == "" {
		return "", fmt.Errorf("%s must not be whitespace-only", key)
	}
	return v, nil
}

func envIntStrict(key string, def int) (int, error) {
	v := os.Getenv(key)
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return 0, fmt.Errorf("%s must be a valid integer", key)
	}
	return n, nil
}

func envBoolStrict(key string, def bool) (bool, error) {
	v := os.Getenv(key)
	if v == "" {
		return def, nil
	}
	switch strings.TrimSpace(strings.ToLower(v)) {
	case "1", "true", "yes", "on":
		return true, nil
	case "0", "false", "no", "off":
		return false, nil
	default:
		return false, fmt.Errorf("%s must be a valid boolean", key)
	}
}

func gibToBytes(key string, gib int) (int64, error) {
	if gib <= 0 {
		return 0, fmt.Errorf("%s must be positive", key)
	}
	if int64(gib) > math.MaxInt64/bytesPerGiB {
		return 0, fmt.Errorf("%s overflows signed 64-bit byte limit", key)
	}
	return int64(gib) * bytesPerGiB, nil
}

func envStr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func envBool(key string, def bool) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

// MCPBootstrapKeyValid requires a high-entropy break-glass credential (>= 32 chars,
// no whitespace, at least 10 distinct characters, and Shannon entropy >= 3.2 bits/char)
// so trivial or repeated static values like "aaaa..." are rejected fail-closed.
func (c Config) MCPBootstrapKeyValid() bool {
	key := c.MCPBootstrapKey
	if len(key) < 32 {
		return false
	}
	counts := make(map[rune]int)
	total := 0
	for _, r := range key {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return false
		}
		counts[r]++
		total++
	}
	if len(counts) < 10 || total < 32 {
		return false
	}
	var entropy float64
	fTotal := float64(total)
	for _, cnt := range counts {
		p := float64(cnt) / fTotal
		entropy -= p * math.Log2(p)
	}
	return entropy >= 3.2
}

func envList(key string) []string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return nil
	}
	var out []string
	for _, item := range strings.Split(value, ",") {
		item = strings.TrimRight(strings.TrimSpace(item), "/")
		if item != "" {
			out = append(out, item)
		}
	}
	return out
}

func (c Config) TurnstileConfigured() bool {
	return c.TurnstileSiteKey != "" && c.TurnstileSecretKey != "" && len(c.TurnstileHostnames) > 0
}

func (c Config) TurnstileMisconfigured() bool {
	anyConfigured := c.TurnstileSiteKey != "" || c.TurnstileSecretKey != "" || len(c.TurnstileHostnames) > 0
	return anyConfigured && !c.TurnstileConfigured()
}
