package totp

import (
	"encoding/base32"
	"net/url"
	"testing"
	"time"
)

func TestCodeAtRFC6238SHA1Vectors(t *testing.T) {
	secret := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString([]byte("12345678901234567890"))
	vectors := []struct {
		unix int64
		want string
	}{
		{unix: 59, want: "287082"},
		{unix: 1111111109, want: "081804"},
		{unix: 1111111111, want: "050471"},
		{unix: 1234567890, want: "005924"},
		{unix: 2000000000, want: "279037"},
		{unix: 20000000000, want: "353130"},
	}

	for _, vector := range vectors {
		t.Run(time.Unix(vector.unix, 0).UTC().Format(time.RFC3339), func(t *testing.T) {
			got, err := CodeAt(secret, time.Unix(vector.unix, 0))
			if err != nil {
				t.Fatalf("CodeAt() error = %v", err)
			}
			if got != vector.want {
				t.Fatalf("CodeAt() = %q, want %q", got, vector.want)
			}
		})
	}
}

func TestVerifyAllowsOnlyConfiguredAdjacentTimeSteps(t *testing.T) {
	secret := "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" // gitleaks:allow — public RFC 6238 test vector, not a credential
	now := time.Unix(1111111110, 0)

	current, err := CodeAt(secret, now)
	if err != nil {
		t.Fatal(err)
	}
	previous, err := CodeAt(secret, now.Add(-30*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	next, err := CodeAt(secret, now.Add(30*time.Second))
	if err != nil {
		t.Fatal(err)
	}

	for _, code := range []string{current, previous, next} {
		if !Verify(secret, code, now) {
			t.Errorf("Verify() rejected code %q within the accepted time window", code)
		}
	}
	for _, code := range []string{"", "12345", "1234567", "abcdef", " 123456 "} {
		if Verify(secret, code, now) {
			t.Errorf("Verify() accepted malformed code %q", code)
		}
	}
}

func TestGenerateSecretProducesTwentyRandomBytes(t *testing.T) {
	first, err := GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	second, err := GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}

	decoded, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(first)
	if err != nil {
		t.Fatalf("generated secret is not valid unpadded base32: %v", err)
	}
	if len(decoded) != 20 {
		t.Fatalf("decoded secret length = %d, want 20", len(decoded))
	}
	if first == second {
		t.Fatal("two generated TOTP secrets unexpectedly match")
	}
}

func TestOtpauthURIEncodesIssuerAndAccount(t *testing.T) {
	got := OtpauthURI("HyperCord", "alice@example.com", "ABC234")
	parsed, err := url.Parse(got)
	if err != nil {
		t.Fatalf("url.Parse() error = %v", err)
	}
	if parsed.Scheme != "otpauth" || parsed.Host != "totp" {
		t.Fatalf("unexpected URI scheme/host: %s", got)
	}
	if parsed.Query().Get("issuer") != "HyperCord" || parsed.Query().Get("secret") != "ABC234" {
		t.Fatalf("unexpected URI query: %s", got)
	}
	if parsed.Path != "/HyperCord:alice@example.com" {
		t.Fatalf("unexpected URI label: %q", parsed.Path)
	}
}

func FuzzCodeAtRejectsMalformedSecretsWithoutPanicking(f *testing.F) {
	f.Add("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", int64(59))
	f.Add("", int64(0))
	f.Add("not-base32!", int64(1111111111))

	f.Fuzz(func(t *testing.T, secret string, unix int64) {
		if len(secret) > 4096 {
			t.Skip()
		}
		code, err := CodeAt(secret, time.Unix(unix, 0))
		if err == nil && (len(code) != 6 || code < "000000" || code > "999999") {
			t.Fatalf("CodeAt() returned invalid TOTP code %q", code)
		}
	})
}
