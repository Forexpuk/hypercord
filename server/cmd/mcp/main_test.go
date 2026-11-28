package main

import "testing"

func TestMCPInitializeAndToolsList(t *testing.T) {
	srv := newMCPServer()
	initResp := srv.handleRPC(rpcRequest{JSONRPC: "2.0", ID: 1, Method: "initialize"})
	if initResp == nil || initResp.Error != nil {
		t.Fatalf("initialize failed: %+v", initResp)
	}
	toolsResp := srv.handleRPC(rpcRequest{JSONRPC: "2.0", ID: 2, Method: "tools/list"})
	if toolsResp == nil || toolsResp.Error != nil {
		t.Fatalf("tools/list failed: %+v", toolsResp)
	}
	resMap := toolsResp.Result.(map[string]any)
	tools := resMap["tools"].([]map[string]any)
	if len(tools) < 3 {
		t.Fatalf("expected >= 3 MCP tools, got %d", len(tools))
	}
}
