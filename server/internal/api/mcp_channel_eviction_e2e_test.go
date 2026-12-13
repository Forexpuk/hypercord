package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"

	"hypercord/server/internal/mcp"
)

func callMCPToolHTTP(t *testing.T, tsURL, mcpSecret, toolName string, args map[string]any) {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": args,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, tsURL+"/mcp", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+mcpSecret)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 5 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("MCP %s HTTP status=%d", toolName, res.StatusCode)
	}
	var out struct {
		Error  any `json:"error"`
		Result *struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Error != nil || out.Result == nil || out.Result.IsError {
		t.Fatalf("MCP %s failed: error=%v result=%+v", toolName, out.Error, out.Result)
	}
}

func joinVoiceAndSFUForEvictionTest(t *testing.T, tsURL, token, channelID string, wantParticipants int) *websocket.Conn {
	t.Helper()
	conn := dialTestWS(t, tsURL, token)
	readWSEvent(t, conn, "voice.snapshot", 3*time.Second)
	sendWSEvent(t, conn, "voice.join", map[string]any{"channel_id": channelID})
	for {
		update := readWSEvent(t, conn, "voice.room_update", 3*time.Second)
		if update["channel_id"] != channelID {
			continue
		}
		if parts, ok := update["participants"].([]any); ok && len(parts) == wantParticipants {
			break
		}
	}

	room := "room_" + channelID
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	sendWSEvent(t, conn, "sfu.join", map[string]any{"room_id": room, "sdp": offer.SDP})
	answer := readWSEvent(t, conn, "sfu.answer", 5*time.Second)
	sdp, ok := answer["sdp"].(string)
	if !ok || answer["room_id"] != room {
		t.Fatalf("invalid SFU answer: %+v", answer)
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: sdp}); err != nil {
		t.Fatal(err)
	}
	return conn
}

func collectEvictionsUntilPong(t *testing.T, conn *websocket.Conn, channelID, wantSFUReason, wantVoiceReason string) (sfuCount, voiceCount int) {
	t.Helper()
	room := "room_" + channelID
	sendWSEvent(t, conn, "ping", nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("reading WS events: %v", err)
		}
		var ev struct {
			Type    string         `json:"t"`
			Payload map[string]any `json:"payload"`
		}
		if err := json.Unmarshal(raw, &ev); err != nil {
			t.Fatal(err)
		}
		switch ev.Type {
		case "sfu.evicted":
			sfuCount++
			if wantSFUReason != "" && (ev.Payload["room_id"] != room || ev.Payload["reason"] != wantSFUReason) {
				t.Fatalf("unexpected sfu.evicted payload: %+v", ev.Payload)
			}
		case "voice.evicted":
			voiceCount++
			if wantVoiceReason != "" && (ev.Payload["channel_id"] != channelID || ev.Payload["reason"] != wantVoiceReason) {
				t.Fatalf("unexpected voice.evicted payload: %+v", ev.Payload)
			}
		case "pong":
			return sfuCount, voiceCount
		}
	}
}

func TestMCPChannelsUpdateEvictsUnauthorizedVoiceAndSFUUser(t *testing.T) {
	srv, handler := newTestServer(t, 5)
	srv.hub.SetSFUICEServersProvider(nil)
	srv.hub.SetSFUICEServers([]webrtc.ICEServer{})
	t.Cleanup(srv.hub.CloseSFU)

	adminToken := createTestSession(t, srv, "mcp-acl-admin", "admin")
	retainedToken := createTestSession(t, srv, "mcp-acl-retained", "member")
	revokedToken := createTestSession(t, srv, "mcp-acl-revoked", "member")

	admin, err := srv.store.GetUserByUsername("mcp-acl-admin")
	if err != nil {
		t.Fatal(err)
	}
	retained, err := srv.store.GetUserByUsername("mcp-acl-retained")
	if err != nil {
		t.Fatal(err)
	}
	revoked, err := srv.store.GetUserByUsername("mcp-acl-revoked")
	if err != nil {
		t.Fatal(err)
	}

	_, mcpSecret, err := srv.mcp.CreateMCPKeyForUser(
		admin.UserID,
		admin.UserID,
		"admin-eviction-test",
		[]string{mcp.ScopeChannelsRead, mcp.ScopeChannelsWrite},
		"",
		nil,
		0,
	)
	if err != nil {
		t.Fatal(err)
	}

	rr := doJSON(t, handler, http.MethodPost, "/api/channels", adminToken, map[string]any{
		"name":             "MCP ACL Voice",
		"kind":             "voice",
		"max_participants": 4,
		"allowed_users":    []string{admin.UserID, retained.UserID, revoked.UserID},
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create channel: %d %s", rr.Code, rr.Body.String())
	}
	var ch struct {
		ID string `json:"channel_id"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &ch); err != nil || ch.ID == "" {
		t.Fatalf("missing channel_id: %s", rr.Body.String())
	}

	ts := httptest.NewServer(handler)
	defer ts.Close()

	retainedConn := joinVoiceAndSFUForEvictionTest(t, ts.URL, retainedToken, ch.ID, 1)
	revokedConn := joinVoiceAndSFUForEvictionTest(t, ts.URL, revokedToken, ch.ID, 2)
	if srv.hub.SFUMetrics().ActivePeers != 2 {
		t.Fatalf("expected 2 active SFU peers, got %d", srv.hub.SFUMetrics().ActivePeers)
	}

	// Name-only MCP update must preserve existing voice/SFU participants without eviction.
	callMCPToolHTTP(t, ts.URL, mcpSecret, "channels_update", map[string]any{
		"channel_id": ch.ID,
		"name":       "MCP Renamed Voice",
	})
	if srv.hub.SFUMetrics().ActivePeers != 2 {
		t.Fatalf("name-only update evicted SFU peer: ActivePeers=%d", srv.hub.SFUMetrics().ActivePeers)
	}
	sfuN, voiceN := collectEvictionsUntilPong(t, retainedConn, ch.ID, "", "")
	if sfuN != 0 || voiceN != 0 {
		t.Fatalf("name-only update unexpectedly evicted retained user: sfu=%d voice=%d", sfuN, voiceN)
	}
	sfuN, voiceN = collectEvictionsUntilPong(t, revokedConn, ch.ID, "", "")
	if sfuN != 0 || voiceN != 0 {
		t.Fatalf("name-only update unexpectedly evicted second user: sfu=%d voice=%d", sfuN, voiceN)
	}

	// ACL-restricting MCP update must evict the removed user's voice + SFU sessions while retaining authorized users.
	callMCPToolHTTP(t, ts.URL, mcpSecret, "channels_update", map[string]any{
		"channel_id":    ch.ID,
		"name":          "MCP Restricted Voice",
		"allowed_users": []string{admin.UserID, retained.UserID},
	})
	if srv.hub.SFUMetrics().ActivePeers != 1 {
		t.Fatalf("expected 1 active SFU peer after ACL restriction, got %d", srv.hub.SFUMetrics().ActivePeers)
	}
	allowed, err := srv.store.CanUserAccessChannel(ch.ID, revoked.UserID, "member")
	if err != nil || allowed {
		t.Fatalf("expected revoked user ACL to be false, got allowed=%t err=%v", allowed, err)
	}

	sfuEvicted, voiceEvicted := collectEvictionsUntilPong(t, revokedConn, ch.ID, "access_revoked", "access_revoked")
	if sfuEvicted != 1 || voiceEvicted != 1 {
		t.Fatalf("expected 1 sfu.evicted and 1 voice.evicted for revoked user, got sfu=%d voice=%d", sfuEvicted, voiceEvicted)
	}
	sfuRetained, voiceRetained := collectEvictionsUntilPong(t, retainedConn, ch.ID, "", "")
	if sfuRetained != 0 || voiceRetained != 0 {
		t.Fatalf("expected no eviction for retained user, got sfu=%d voice=%d", sfuRetained, voiceRetained)
	}

	rooms := srv.hub.VoiceRoomsSnapshotForUser(admin.UserID, "admin")
	foundRetained := false
	for _, rm := range rooms {
		if rm.ChannelID != ch.ID {
			continue
		}
		for _, p := range rm.Participants {
			if p.UserID == revoked.UserID {
				t.Fatalf("revoked user %s still present in voice room snapshot", revoked.UserID)
			}
			if p.UserID == retained.UserID {
				foundRetained = true
			}
		}
	}
	if !foundRetained {
		t.Fatalf("retained user %s missing from voice room snapshot", retained.UserID)
	}
}

func TestMCPChannelsDeleteEvictsAllVoiceAndSFUUsers(t *testing.T) {
	srv, handler := newTestServer(t, 5)
	srv.hub.SetSFUICEServersProvider(nil)
	srv.hub.SetSFUICEServers([]webrtc.ICEServer{})
	t.Cleanup(srv.hub.CloseSFU)

	adminToken := createTestSession(t, srv, "mcp-del-admin", "admin")
	memberToken := createTestSession(t, srv, "mcp-del-member", "member")

	admin, err := srv.store.GetUserByUsername("mcp-del-admin")
	if err != nil {
		t.Fatal(err)
	}
	member, err := srv.store.GetUserByUsername("mcp-del-member")
	if err != nil {
		t.Fatal(err)
	}

	_, mcpSecret, err := srv.mcp.CreateMCPKeyForUser(
		admin.UserID,
		admin.UserID,
		"admin-delete-eviction-test",
		[]string{mcp.ScopeChannelsRead, mcp.ScopeChannelsWrite},
		"",
		nil,
		0,
	)
	if err != nil {
		t.Fatal(err)
	}

	rr := doJSON(t, handler, http.MethodPost, "/api/channels", adminToken, map[string]any{
		"name":             "MCP Delete Voice",
		"kind":             "voice",
		"max_participants": 4,
		"allowed_users":    []string{admin.UserID, member.UserID},
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create channel: %d %s", rr.Code, rr.Body.String())
	}
	var ch struct {
		ID string `json:"channel_id"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &ch); err != nil || ch.ID == "" {
		t.Fatalf("missing channel_id: %s", rr.Body.String())
	}

	ts := httptest.NewServer(handler)
	defer ts.Close()

	memberConn := joinVoiceAndSFUForEvictionTest(t, ts.URL, memberToken, ch.ID, 1)
	if srv.hub.SFUMetrics().ActivePeers != 1 {
		t.Fatalf("expected 1 active SFU peer before delete, got %d", srv.hub.SFUMetrics().ActivePeers)
	}

	callMCPToolHTTP(t, ts.URL, mcpSecret, "channels_delete", map[string]any{
		"channel_id": ch.ID,
	})

	if srv.hub.SFUMetrics().ActivePeers != 0 {
		t.Fatalf("expected 0 active SFU peers after channels_delete, got %d", srv.hub.SFUMetrics().ActivePeers)
	}
	if _, err := srv.store.GetChannel(ch.ID); err == nil {
		t.Fatal("deleted channel still present in store")
	}

	sfuEvicted, voiceEvicted := collectEvictionsUntilPong(t, memberConn, ch.ID, "channel_closed", "channel_deleted")
	if sfuEvicted != 1 || voiceEvicted != 1 {
		t.Fatalf("expected 1 sfu.evicted and 1 voice.evicted after channels_delete, got sfu=%d voice=%d", sfuEvicted, voiceEvicted)
	}
}
