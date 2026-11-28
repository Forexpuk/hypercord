package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string `json:"jsonrpc"`
	ID      any    `json:"id,omitempty"`
	Result  any    `json:"result,omitempty"`
	Error   any    `json:"error,omitempty"`
}

type mcpServer struct {
	baseURL string
	token   string
	client  *http.Client
}

func newMCPServer() *mcpServer {
	base := strings.TrimRight(os.Getenv("HYPERCORD_URL"), "/")
	if base == "" {
		base = "http://127.0.0.1:8080"
	}
	return &mcpServer{
		baseURL: base,
		token:   os.Getenv("HYPERCORD_TOKEN"),
		client:  &http.Client{Timeout: 10 * time.Second},
	}
}

func (m *mcpServer) api(method, path string, body any) (map[string]any, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, fmt.Errorf("encode request body: %w", err)
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, m.baseURL+path, r)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if m.token != "" {
		req.Header.Set("Authorization", "Bearer "+m.token)
	}
	resp, err := m.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil {
		return nil, fmt.Errorf("read response body: %w", err)
	}
	if len(raw) > 1<<20 {
		return nil, fmt.Errorf("response body exceeds 1 MiB limit")
	}
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	if resp.StatusCode >= 400 {
		return out, fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(raw))
	}
	return out, nil
}

func (m *mcpServer) handleRPC(req rpcRequest) *rpcResponse {
	switch req.Method {
	case "initialize":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": "2024-11-05",
				"capabilities":    map[string]any{"tools": map[string]any{}},
				"serverInfo":      map[string]any{"name": "hypercord-mcp", "version": "1.0.0"},
			},
		}
	case "notifications/initialized":
		return nil
	case "tools/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"tools": []map[string]any{
					{
						"name":        "list_channels",
						"description": "List all HyperCord text channels",
						"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
					},
					{
						"name":        "list_members",
						"description": "List all HyperCord room participants and their online status",
						"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
					},
					{
						"name":        "list_messages",
						"description": "Fetch latest encrypted message envelopes in a channel",
						"inputSchema": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"channel_id": map[string]any{"type": "string"},
								"limit":      map[string]any{"type": "integer"},
							},
						},
					},
					{
						"name":        "trigger_fx",
						"description": "Trigger a visual effect (/pee, /doodoo, /megadoodoo) in a channel",
						"inputSchema": map[string]any{
							"type":       "object",
							"required":   []string{"effect"},
							"properties": map[string]any{"effect": map[string]any{"type": "string"}, "channel_id": map[string]any{"type": "string"}},
						},
					},
				},
			},
		}
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		_ = json.Unmarshal(req.Params, &p)
		var res any
		var err error
		switch p.Name {
		case "list_channels":
			res, err = m.api("GET", "/api/channels", nil)
		case "list_members":
			res, err = m.api("GET", "/api/room/members", nil)
		case "list_messages":
			ch, _ := p.Arguments["channel_id"].(string)
			if ch == "" {
				ch = "general"
			}
			res, err = m.api("GET", "/api/messages?channel_id="+ch+"&limit=25", nil)
		default:
			err = fmt.Errorf("unknown tool: %s", p.Name)
		}
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]any{{"type": "text", "text": err.Error()}},
				},
			}
		}
		b, _ := json.MarshalIndent(res, "", "  ")
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]any{{"type": "text", "text": string(b)}},
			},
		}
	default:
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   map[string]any{"code": -32601, "message": "method not found"},
		}
	}
}

func main() {
	srv := newMCPServer()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			continue
		}
		if resp := srv.handleRPC(req); resp != nil {
			b, _ := json.Marshal(resp)
			fmt.Println(string(b))
		}
	}
}
