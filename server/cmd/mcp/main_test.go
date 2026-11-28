package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"hypercord/server/internal/e2ee"
)

func TestBridgeStdioJSONRPCErrorsAndAuthHeader(t *testing.T) {
	var seenAuth string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mcp" || r.Method != http.MethodPost {
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		seenAuth = r.Header.Get("Authorization")
		body, _ := io.ReadAll(r.Body)
		var req map[string]any
		_ = json.Unmarshal(body, &req)
		if req["method"] == "notifications/initialized" {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0",
			"id":      req["id"],
			"result":  map[string]any{"ok": true},
		})
	}))
	defer ts.Close()

	b := newBridge(bridgeConfig{
		BaseURL:   ts.URL,
		APIKey:    "hcmcp_testpref_secretvalue",
		RoomEpoch: 1,
		DeviceID:  "mcp-dev-1",
	})

	input := strings.Join([]string{
		`{invalid-json`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
	}, "\n") + "\n"

	var out bytes.Buffer
	if err := b.serveStdio(strings.NewReader(input), &out); err != nil {
		t.Fatalf("serveStdio: %v", err)
	}
	if seenAuth != "Bearer hcmcp_testpref_secretvalue" {
		t.Fatalf("Authorization header = %q", seenAuth)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 stdout lines (parse error + tools/list, none for notification), got %d: %q", len(lines), out.String())
	}
	var errResp map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &errResp); err != nil {
		t.Fatal(err)
	}
	if errObj, _ := errResp["error"].(map[string]any); errObj == nil || int(errObj["code"].(float64)) != -32700 {
		t.Fatalf("expected -32700 parse error on line 1, got %s", lines[0])
	}
}

func TestBridgeClientSideE2EEEncryptAndDecrypt(t *testing.T) {
	roomKey := make([]byte, e2ee.KeySize)
	if _, err := rand.Read(roomKey); err != nil {
		t.Fatal(err)
	}

	var storedMsg map[string]any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			ID     any            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.Unmarshal(body, &req)
		args, _ := req.Params["arguments"].(map[string]any)
		toolName, _ := req.Params["name"].(string)

		w.Header().Set("Content-Type", "application/json")
		switch toolName {
		case "chat_send_message":
			if _, leaked := args["plaintext"]; leaked {
				t.Fatalf("plaintext leaked to server!")
			}
			if _, leaked := args["text"]; leaked {
				t.Fatalf("text leaked to server!")
			}
			storedMsg = map[string]any{
				"seq":              1,
				"message_id":       args["message_id"],
				"channel_id":       "general",
				"sender_user_id":   "u-1",
				"sender_device_id": args["sender_device_id"],
				"key_epoch":        args["key_epoch"],
				"ciphertext":       args["ciphertext"],
				"nonce":            args["nonce"],
			}
			resText, _ := json.Marshal(map[string]any{"message_id": args["message_id"], "seq": 1, "inserted": true})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": req.ID,
				"result": map[string]any{"content": []map[string]any{{"type": "text", "text": string(resText)}}},
			})
		case "chat_list_messages":
			resText, _ := json.Marshal(map[string]any{"channel_id": "general", "messages": []any{storedMsg}})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": req.ID,
				"result": map[string]any{"content": []map[string]any{{"type": "text", "text": string(resText)}}},
			})
		}
	}))
	defer ts.Close()

	t.Setenv("HYPERCORD_URL", ts.URL)
	t.Setenv("HYPERCORD_MCP_KEY", strings.Repeat("a", 16))
	t.Setenv("HYPERCORD_ROOM_KEY", base64.RawURLEncoding.EncodeToString(roomKey))
	t.Setenv("HYPERCORD_ROOM_EPOCH", "1")
	t.Setenv("HYPERCORD_DEVICE_ID", "mcp-client-1")

	cfg, err := loadConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	b := newBridge(cfg)

	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"chat_send_message","arguments":{"channel_id":"general","plaintext":"Zero-knowledge secret message"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"chat_list_messages","arguments":{"channel_id":"general"}}}`,
	}, "\n") + "\n"

	var out bytes.Buffer
	if err := b.serveStdio(strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	if storedMsg["ciphertext"] == "" || strings.Contains(storedMsg["ciphertext"].(string), "Zero-knowledge") {
		t.Fatalf("server did not receive valid ciphertext: %+v", storedMsg)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 output lines, got %d", len(lines))
	}
	var listResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[1]), &listResp); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(listResp.Result.Content[0].Text, "Zero-knowledge secret message") {
		t.Fatalf("expected locally decrypted message in chat_list_messages output, got: %s", listResp.Result.Content[0].Text)
	}
}
