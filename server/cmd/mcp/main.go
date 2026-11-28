package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/mcp"
)

const (
	maxStdioLineBytes   = 1 << 20
	maxHTTPResponseSize = 2 << 20
)

type bridgeConfig struct {
	BaseURL   string
	APIKey    string
	RoomKey   []byte
	RoomEpoch int
	DeviceID  string
}

func loadConfigFromEnv() (bridgeConfig, error) {
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("HYPERCORD_URL")), "/")
	if base == "" {
		base = "http://127.0.0.1:8080"
	}
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return bridgeConfig{}, fmt.Errorf("invalid HYPERCORD_URL %q", base)
	}

	apiKey := strings.TrimSpace(os.Getenv("HYPERCORD_MCP_KEY"))
	if apiKey == "" {
		apiKey = strings.TrimSpace(os.Getenv("HYPERCORD_TOKEN"))
	}

	var roomKey []byte
	if rawRK := strings.TrimSpace(os.Getenv("HYPERCORD_ROOM_KEY")); rawRK != "" {
		rk, err := decodeB64(rawRK)
		if err != nil || len(rk) != e2ee.KeySize {
			return bridgeConfig{}, errors.New("HYPERCORD_ROOM_KEY must decode to 32 bytes")
		}
		roomKey = rk
	}

	epoch := 1
	if rawEp := strings.TrimSpace(os.Getenv("HYPERCORD_ROOM_EPOCH")); rawEp != "" {
		n, err := strconv.Atoi(rawEp)
		if err != nil || n < 1 {
			return bridgeConfig{}, errors.New("HYPERCORD_ROOM_EPOCH must be a positive integer")
		}
		epoch = n
	}

	devID := strings.TrimSpace(os.Getenv("HYPERCORD_DEVICE_ID"))
	if devID == "" {
		devID = "mcp-stdio"
	}

	return bridgeConfig{
		BaseURL:   base,
		APIKey:    apiKey,
		RoomKey:   roomKey,
		RoomEpoch: epoch,
		DeviceID:  devID,
	}, nil
}

type bridge struct {
	cfg    bridgeConfig
	client *http.Client
}

func newBridge(cfg bridgeConfig) *bridge {
	return &bridge{
		cfg: cfg,
		client: &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (b *bridge) forwardRPC(rawReq []byte) ([]byte, int, error) {
	if b.cfg.APIKey == "" {
		return nil, http.StatusUnauthorized, errors.New("HYPERCORD_MCP_KEY is not configured")
	}
	req, err := http.NewRequest(http.MethodPost, b.cfg.BaseURL+"/mcp", bytes.NewReader(rawReq))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+b.cfg.APIKey)

	resp, err := b.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPResponseSize+1))
	if err != nil {
		return nil, resp.StatusCode, fmt.Errorf("read response: %w", err)
	}
	if len(body) > maxHTTPResponseSize {
		return nil, resp.StatusCode, errors.New("mcp server response exceeds 2 MiB limit")
	}
	if resp.StatusCode >= 400 {
		return body, resp.StatusCode, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return body, resp.StatusCode, nil
}

func (b *bridge) handleLine(line []byte) ([]byte, bool) {
	req, rpcErr := mcp.ParseRPCRequest(line)
	if rpcErr != nil {
		out, _ := json.Marshal(mcp.Response{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   rpcErr,
		})
		return out, true
	}
	if req.JSONRPC != "2.0" || strings.TrimSpace(req.Method) == "" {
		out, _ := json.Marshal(mcp.Response{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &mcp.RPCError{Code: -32600, Message: "invalid jsonrpc request"},
		})
		return out, true
	}

	isToolsCall := req.Method == "tools/call"
	toolName := ""
	forwardPayload := line

	if isToolsCall && len(b.cfg.RoomKey) == e2ee.KeySize {
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err == nil {
			toolName = p.Name
			if p.Arguments == nil {
				p.Arguments = map[string]any{}
			}
			if err := b.encryptToolArguments(p.Name, p.Arguments); err != nil {
				out, _ := json.Marshal(mcp.Response{
					JSONRPC: "2.0",
					ID:      req.ID,
					Result: map[string]any{
						"isError": true,
						"content": []map[string]any{{"type": "text", "text": err.Error()}},
					},
				})
				return out, true
			}
			newParams, _ := json.Marshal(p)
			req.Params = newParams
			forwardPayload, _ = json.Marshal(req)
		}
	}

	respBytes, status, err := b.forwardRPC(forwardPayload)
	if err != nil {
		if len(req.ID) == 0 || req.Method == "notifications/initialized" {
			return nil, false
		}
		code := -32000
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			code = -32001
		}
		out, _ := json.Marshal(mcp.Response{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &mcp.RPCError{Code: code, Message: err.Error()},
		})
		return out, true
	}
	if status == http.StatusAccepted || len(bytes.TrimSpace(respBytes)) == 0 {
		return nil, false
	}

	if isToolsCall && toolName == "chat_list_messages" && len(b.cfg.RoomKey) == e2ee.KeySize {
		if decorated, ok := b.decryptListedMessages(respBytes); ok {
			return decorated, true
		}
	}
	return bytes.TrimSpace(respBytes), true
}

func (b *bridge) encryptToolArguments(toolName string, args map[string]any) error {
	switch toolName {
	case "chat_send_message", "bots_send_message", "chat_edit_message":
	default:
		return nil
	}

	// Only encrypt client-side if caller passed plaintext/text without ciphertext.
	if ct, _ := args["ciphertext"].(string); ct != "" {
		return nil
	}
	plaintext, hasPlain := args["plaintext"].(string)
	if !hasPlain || plaintext == "" {
		plaintext, hasPlain = args["text"].(string)
	}
	if !hasPlain || plaintext == "" {
		return nil
	}

	messageID, _ := args["message_id"].(string)
	if messageID == "" {
		messageID = uuid.NewString()
		args["message_id"] = messageID
	}

	deviceID, _ := args["sender_device_id"].(string)
	if deviceID == "" {
		if toolName == "bots_send_message" {
			botID, _ := args["bot_id"].(string)
			deviceID = "bot-" + botID
		} else {
			deviceID = b.cfg.DeviceID
			args["sender_device_id"] = deviceID
		}
	}

	epoch := b.cfg.RoomEpoch
	if epF, ok := args["key_epoch"].(float64); ok && int(epF) >= 1 {
		epoch = int(epF)
	} else if toolName != "chat_edit_message" {
		args["key_epoch"] = epoch
	}

	ct, nonce, err := e2ee.EncryptMessage(b.cfg.RoomKey, messageID, deviceID, epoch, map[string]any{"text": plaintext})
	if err != nil {
		return err
	}
	args["ciphertext"] = ct
	args["nonce"] = nonce
	delete(args, "plaintext")
	delete(args, "text")
	if toolName == "chat_edit_message" {
		delete(args, "sender_device_id")
		delete(args, "key_epoch")
	}
	return nil
}

func (b *bridge) decryptListedMessages(rawResp []byte) ([]byte, bool) {
	var rpcResp struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id,omitempty"`
		Result  struct {
			IsError bool `json:"isError,omitempty"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
		Error any `json:"error,omitempty"`
	}
	if err := json.Unmarshal(rawResp, &rpcResp); err != nil || rpcResp.Error != nil || rpcResp.Result.IsError || len(rpcResp.Result.Content) == 0 {
		return nil, false
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(rpcResp.Result.Content[0].Text), &payload); err != nil {
		return nil, false
	}
	msgs, ok := payload["messages"].([]any)
	if !ok {
		return nil, false
	}
	for _, rawMsg := range msgs {
		m, ok := rawMsg.(map[string]any)
		if !ok {
			continue
		}
		if del, _ := m["deleted"].(bool); del {
			continue
		}
		epF, _ := m["key_epoch"].(float64)
		if int(epF) != b.cfg.RoomEpoch {
			continue
		}
		msgID, _ := m["message_id"].(string)
		devID, _ := m["sender_device_id"].(string)
		ct, _ := m["ciphertext"].(string)
		nonce, _ := m["nonce"].(string)
		if msgID == "" || ct == "" || nonce == "" {
			continue
		}
		if plain, err := e2ee.DecryptMessage(b.cfg.RoomKey, msgID, devID, int(epF), ct, nonce); err == nil {
			m["decrypted"] = plain
		}
	}
	pretty, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return nil, false
	}
	rpcResp.Result.Content[0].Text = string(pretty)
	out, err := json.Marshal(rpcResp)
	if err != nil {
		return nil, false
	}
	return out, true
}

func (b *bridge) serveStdio(in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 0, 64*1024), maxStdioLineBytes)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		if respBytes, ok := b.handleLine(line); ok {
			if _, err := out.Write(append(respBytes, '\n')); err != nil {
				return err
			}
		}
	}
	return scanner.Err()
}

func decodeB64(s string) ([]byte, error) {
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.StdEncoding.DecodeString(s)
}

func main() {
	cfg, err := loadConfigFromEnv()
	if err != nil {
		fmt.Fprintf(os.Stderr, "hypercord-mcp config error: %v\n", err)
		os.Exit(1)
	}
	b := newBridge(cfg)
	if err := b.serveStdio(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "hypercord-mcp io error: %v\n", err)
		os.Exit(1)
	}
}
