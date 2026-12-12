package api

import (
	"bytes"
	"net/http"
	"strings"
	"testing"
)

func TestParseModuleWebhookResponse(t *testing.T) {
	t.Run("valid_json_object", func(t *testing.T) {
		got, err := parseModuleWebhookResponse(http.StatusOK, strings.NewReader(`{"ok":true,"id":"1"}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got["ok"] != true || got["id"] != "1" {
			t.Fatalf("got = %+v, want {ok:true id:1}", got)
		}
	})

	t.Run("empty_and_whitespace_2xx_preserved", func(t *testing.T) {
		for _, status := range []int{http.StatusOK, http.StatusNoContent} {
			got, err := parseModuleWebhookResponse(status, strings.NewReader("   \n\t "))
			if err != nil {
				t.Fatalf("status %d empty body returned err: %v", status, err)
			}
			if got["ok"] != true || got["status"] != status {
				t.Fatalf("status %d got = %+v", status, got)
			}
		}
	})

	t.Run("exact_256_kib_json_object_accepted", func(t *testing.T) {
		prefix := []byte(`{"pad":"`)
		suffix := []byte(`"}`)
		padLen := maxModuleWebhookResponseBytes - len(prefix) - len(suffix)
		payload := append(append(prefix, bytes.Repeat([]byte("a"), padLen)...), suffix...)
		got, err := parseModuleWebhookResponse(http.StatusOK, bytes.NewReader(payload))
		if err != nil {
			t.Fatalf("exact 256 KiB payload failed: %v", err)
		}
		padVal, _ := got["pad"].(string)
		if len(padVal) != padLen {
			t.Fatalf("decoded pad len = %d, want %d", len(padVal), padLen)
		}
	})

	t.Run("overflow_over_256_kib_rejected", func(t *testing.T) {
		oversized := append([]byte(`{"pad":"`), bytes.Repeat([]byte("a"), maxModuleWebhookResponseBytes)...)
		oversized = append(oversized, []byte(`"}`)...)
		if _, err := parseModuleWebhookResponse(http.StatusOK, bytes.NewReader(oversized)); err == nil {
			t.Fatal("expected overflow error for response exceeding 256 KiB")
		}
	})

	t.Run("malformed_non_object_invalid_utf8_and_trailing_rejected", func(t *testing.T) {
		invalidBodies := []struct {
			name string
			body []byte
		}{
			{name: "malformed_truncated_json", body: []byte(`{"ok":`)},
			{name: "json_array", body: []byte(`[1,2]`)},
			{name: "json_string", body: []byte(`"ok"`)},
			{name: "json_number", body: []byte(`123`)},
			{name: "json_bool", body: []byte(`true`)},
			{name: "json_null", body: []byte(`null`)},
			{name: "trailing_garbage", body: []byte(`{"ok":true} extra`)},
			{name: "invalid_utf8", body: []byte{0xff, 0xfe, 0xfd}},
		}
		for _, tc := range invalidBodies {
			t.Run(tc.name, func(t *testing.T) {
				if got, err := parseModuleWebhookResponse(http.StatusOK, bytes.NewReader(tc.body)); err == nil {
					t.Fatalf("%s expected error, got %+v", tc.name, got)
				}
			})
		}
	})

	t.Run("non_2xx_status_rejected", func(t *testing.T) {
		for _, status := range []int{http.StatusForbidden, http.StatusInternalServerError} {
			if _, err := parseModuleWebhookResponse(status, strings.NewReader(`{"ok":true}`)); err == nil {
				t.Fatalf("status %d expected error", status)
			}
		}
	})
}
