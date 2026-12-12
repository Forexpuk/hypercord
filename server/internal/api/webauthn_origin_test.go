package api

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"hypercord/server/internal/store"
)

func seedTestPasskeyForOriginTests(t *testing.T, st *store.Store, userID, credID string) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spki, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateWebAuthnCredential(store.WebAuthnCredential{
		CredID:     credID,
		UserID:     userID,
		Name:       "Origin Test Key",
		PubKeySPKI: spki,
		Alg:        -7,
		SignCount:  0,
		CreatedAt:  time.Now().Unix(),
	}); err != nil {
		t.Fatal(err)
	}
}

func sendPasskeyBeginRequest(t *testing.T, h http.Handler, path, tok, host string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	if host != "" {
		req.Host = host
	}
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func extractPasskeyRPID(t *testing.T, isRegister bool, rr *httptest.ResponseRecorder) string {
	t.Helper()
	if isRegister {
		var resp struct {
			RP struct {
				ID string `json:"id"`
			} `json:"rp"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal register response: %v body=%s", err, rr.Body.String())
		}
		return resp.RP.ID
	}
	var resp struct {
		RPID string `json:"rp_id"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal login response: %v body=%s", err, rr.Body.String())
	}
	return resp.RPID
}

func TestWebAuthnOriginConfiguredPolicy(t *testing.T) {
	srv, h, st, adminID, adminTok, _, _, _, _, _ := setupV16APIServer(t)
	seedTestPasskeyForOriginTests(t, st, adminID, "cred-origin-test-1")
	srv.cfg.AllowedOrigins = []string{"https://hc.nexxrt.com:443"}

	cases := []struct {
		name       string
		host       string
		headers    map[string]string
		wantStatus int
		wantRPID   string
	}{
		{
			name:       "configured origin header succeeds",
			host:       "api.internal.local",
			headers:    map[string]string{"Origin": "https://hc.nexxrt.com"},
			wantStatus: http.StatusOK,
			wantRPID:   "hc.nexxrt.com",
		},
		{
			name: "spoofed origin matching host and forwarded proto is rejected",
			host: "evil.example",
			headers: map[string]string{
				"Origin":            "https://evil.example",
				"X-Forwarded-Proto": "https",
			},
			wantStatus: http.StatusForbidden,
		},
		{
			name: "omitted origin with spoofed host and forwarded proto is rejected",
			host: "evil.example",
			headers: map[string]string{
				"X-Forwarded-Proto": "https",
			},
			wantStatus: http.StatusForbidden,
		},
		{
			name:       "omitted origin with allowed host but http scheme mismatch is rejected",
			host:       "hc.nexxrt.com",
			headers:    nil,
			wantStatus: http.StatusForbidden,
		},
		{
			name: "omitted origin matching configured origin via host and forwarded proto succeeds",
			host: "hc.nexxrt.com",
			headers: map[string]string{
				"X-Forwarded-Proto": "https",
			},
			wantStatus: http.StatusOK,
			wantRPID:   "hc.nexxrt.com",
		},
		{
			name:       "malformed origin with userinfo is rejected",
			host:       "hc.nexxrt.com",
			headers:    map[string]string{"Origin": "https://user:pass@hc.nexxrt.com"},
			wantStatus: http.StatusForbidden,
		},
		{
			name:       "malformed origin with path is rejected",
			host:       "hc.nexxrt.com",
			headers:    map[string]string{"Origin": "https://hc.nexxrt.com/path"},
			wantStatus: http.StatusForbidden,
		},
		{
			name:       "malformed origin with query is rejected",
			host:       "hc.nexxrt.com",
			headers:    map[string]string{"Origin": "https://hc.nexxrt.com?q=1"},
			wantStatus: http.StatusForbidden,
		},
		{
			name:       "non-http scheme origin is rejected",
			host:       "hc.nexxrt.com",
			headers:    map[string]string{"Origin": "javascript:alert(1)"},
			wantStatus: http.StatusForbidden,
		},
	}

	endpoints := []struct {
		name       string
		path       string
		tok        string
		body       any
		isRegister bool
	}{
		{name: "register_begin", path: "/api/auth/passkeys/register/begin", tok: adminTok, body: v16PasskeyRegistrationBeginBody(), isRegister: true},
		{name: "login_begin", path: "/api/auth/passkeys/login/begin", body: map[string]any{"username": "alice"}, isRegister: false},
	}

	for _, ep := range endpoints {
		for _, tc := range cases {
			t.Run(ep.name+"/"+tc.name, func(t *testing.T) {
				rr := sendPasskeyBeginRequest(t, h, ep.path, ep.tok, tc.host, ep.body, tc.headers)
				if rr.Code != tc.wantStatus {
					t.Fatalf("%s status = %d, want %d; body=%s", tc.name, rr.Code, tc.wantStatus, rr.Body.String())
				}
				if tc.wantStatus == http.StatusOK {
					if gotRPID := extractPasskeyRPID(t, ep.isRegister, rr); gotRPID != tc.wantRPID {
						t.Fatalf("rp_id = %q, want %q", gotRPID, tc.wantRPID)
					}
				}
			})
		}
	}
}

func TestWebAuthnOriginUnconfiguredLocalPolicy(t *testing.T) {
	srv, h, st, adminID, adminTok, _, _, _, _, _ := setupV16APIServer(t)
	srv.cfg.AllowedOrigins = nil
	seedTestPasskeyForOriginTests(t, st, adminID, "cred-origin-local-1")

	endpoints := []struct {
		name       string
		path       string
		tok        string
		body       any
		isRegister bool
	}{
		{name: "register_begin", path: "/api/auth/passkeys/register/begin", tok: adminTok, body: v16PasskeyRegistrationBeginBody(), isRegister: true},
		{name: "login_begin", path: "/api/auth/passkeys/login/begin", body: map[string]any{"username": "alice"}, isRegister: false},
	}

	for _, ep := range endpoints {
		t.Run(ep.name+"/same_origin_local_succeeds", func(t *testing.T) {
			rr := sendPasskeyBeginRequest(t, h, ep.path, ep.tok, "localhost:8080", ep.body, map[string]string{
				"Origin": "http://localhost:8080",
			})
			if rr.Code != http.StatusOK {
				t.Fatalf("same-origin local request failed: %d %s", rr.Code, rr.Body.String())
			}
			if gotRPID := extractPasskeyRPID(t, ep.isRegister, rr); gotRPID != "localhost" {
				t.Fatalf("rp_id = %q, want %q", gotRPID, "localhost")
			}
		})

		t.Run(ep.name+"/cross_origin_rejected", func(t *testing.T) {
			rr := sendPasskeyBeginRequest(t, h, ep.path, ep.tok, "localhost:8080", ep.body, map[string]string{
				"Origin": "https://evil.example",
			})
			if rr.Code != http.StatusForbidden {
				t.Fatalf("cross-origin request status = %d, want 403; body=%s", rr.Code, rr.Body.String())
			}
		})
	}
}

func TestWebAuthnOriginCanonicalPorts(t *testing.T) {
	for _, tc := range []struct{ raw, origin, rpID string }{
		{"https://example.test:443", "https://example.test", "example.test"},
		{"http://localhost:80", "http://localhost", "localhost"},
		{"https://example.test:8443", "https://example.test:8443", "example.test"},
		{"http://localhost:8080", "http://localhost:8080", "localhost"},
		{"http://[::1]:80", "http://[::1]", "::1"},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got, rpID, ok := parseCanonicalOrigin(tc.raw)
			if !ok || got != tc.origin || rpID != tc.rpID {
				t.Fatalf("got %q %q %v; want %q %q true", got, rpID, ok, tc.origin, tc.rpID)
			}
		})
	}
}

func TestWebAuthnOriginRejectsMalformedAuthority(t *testing.T) {
	for _, raw := range []string{"https://:443", "https://example.test?", "https://example.test#", "https://example.test:", "https://example.test:0", "https://example.test:65536", "https://example.test:9999999999999999999999"} {
		t.Run(raw, func(t *testing.T) {
			if _, _, ok := parseCanonicalOrigin(raw); ok {
				t.Fatal("invalid origin accepted")
			}
		})
	}
}

func FuzzParseCanonicalOrigin(f *testing.F) {
	for _, seed := range []string{"https://example.test", "https://example.test:443", "http://localhost:80", "http://localhost:8080", "https://[::1]:443", "https://example.test/path", "https://", "", "not an origin"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		origin, rpID, ok := parseCanonicalOrigin(raw)
		if !ok {
			return
		}
		if origin == "" || rpID == "" {
			t.Fatal("accepted empty canonical origin or RP ID")
		}
		again, againRPID, valid := parseCanonicalOrigin(origin)
		if !valid || again != origin || againRPID != rpID {
			t.Fatal("canonicalization is not idempotent")
		}
	})
}
