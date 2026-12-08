package ws

import (
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/pion/webrtc/v4"

	"hypercord/server/internal/sfu"
	"hypercord/server/internal/store"
)

// VoiceParticipant describes one live connected device inside a multi-user voice channel.
type VoiceParticipant struct {
	UserID    string `json:"user_id"`
	DeviceID  string `json:"device_id"`
	Muted     bool   `json:"muted"`
	Deafened  bool   `json:"deafened"`
	Speaking  bool   `json:"speaking"`
	CamOn     bool   `json:"cam_on"`
	ScreenOn  bool   `json:"screen_on"`
	MediaE2EE bool   `json:"media_e2ee"`
	JoinedAt  int64  `json:"joined_at"`
}

// VoiceRoomSnapshot summarizes active participants for a single voice channel.
type VoiceRoomSnapshot struct {
	ChannelID    string             `json:"channel_id"`
	Participants []VoiceParticipant `json:"participants"`
}

func (h *Hub) SetModuleEnabledChecker(fn func(string) bool) {
	h.mu.Lock()
	h.moduleEnabled = fn
	h.mu.Unlock()
}

func (h *Hub) isModuleEnabled(moduleID string) bool {
	h.mu.RLock()
	fn := h.moduleEnabled
	h.mu.RUnlock()
	if fn == nil {
		return true
	}
	return fn(moduleID)
}

func (h *Hub) SetSFUICEServers(servers []webrtc.ICEServer) {
	if h.sfu != nil {
		h.sfu.SetICEServers(servers)
	}
}

func (h *Hub) SetSFUICEServersProvider(fn func() []webrtc.ICEServer) {
	if h.sfu != nil {
		h.sfu.SetICEServersProvider(fn)
	}
}

func (h *Hub) SFUMetrics() sfu.MetricsSnapshot {
	if h.sfu == nil {
		return sfu.MetricsSnapshot{}
	}
	return h.sfu.Metrics()
}

func (h *Hub) SFUDirectMuxActive() bool {
	if h.sfu == nil {
		return false
	}
	return h.sfu.DirectMuxActive()
}

func (h *Hub) CloseSFU() {
	if h.sfu != nil {
		h.sfu.CloseAll()
	}
}

func (h *Hub) snapshotVoiceParticipantsLocked(channelID string) []VoiceParticipant {
	members := h.voiceRooms[channelID]
	if len(members) == 0 {
		return []VoiceParticipant{}
	}
	out := make([]VoiceParticipant, 0, len(members))
	for _, p := range members {
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].JoinedAt != out[j].JoinedAt {
			return out[i].JoinedAt < out[j].JoinedAt
		}
		return out[i].DeviceID < out[j].DeviceID
	})
	return out
}

// VoiceRoomsSnapshotForUser returns active voice participants across channels accessible to the user.
func (h *Hub) VoiceRoomsSnapshotForUser(userID, role string) []VoiceRoomSnapshot {
	h.mu.RLock()
	channelIDs := make([]string, 0, len(h.voiceRooms))
	for cid, members := range h.voiceRooms {
		if len(members) > 0 {
			channelIDs = append(channelIDs, cid)
		}
	}
	sort.Strings(channelIDs)
	h.mu.RUnlock()

	out := make([]VoiceRoomSnapshot, 0, len(channelIDs))
	for _, cid := range channelIDs {
		if h.store != nil {
			allowed, err := h.store.CanUserAccessChannel(cid, userID, role)
			if err != nil || !allowed {
				continue
			}
		}
		h.mu.RLock()
		parts := h.snapshotVoiceParticipantsLocked(cid)
		h.mu.RUnlock()
		if len(parts) > 0 {
			out = append(out, VoiceRoomSnapshot{
				ChannelID:    cid,
				Participants: parts,
			})
		}
	}
	return out
}

// queuedVoiceSnapshot holds the original, server-captured room set and
// roster values. Delivery may narrow that set, but must never add rooms.
type queuedVoiceSnapshot struct {
	rooms []VoiceRoomSnapshot
	ts    int64
}

func (h *Hub) sendVoiceSnapshot(c *Client) {
	liveRole, active := h.liveClientRole(c)
	if !active || c.isMCPClient() {
		return
	}
	snapshot := &queuedVoiceSnapshot{rooms: h.VoiceRoomsSnapshotForUser(c.UserID, liveRole), ts: time.Now().Unix()}
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.clients[c.DeviceID] != c {
		return
	}
	c.trySend(outboundFrame{voiceSnapshot: snapshot})
}

func (h *Hub) renderVoiceSnapshot(c *Client, snapshot *queuedVoiceSnapshot) ([]byte, error) {
	if h.store == nil || c.isMCPClient() {
		return nil, errors.New("voice snapshot recipient unavailable")
	}
	ids := make([]string, 0, len(snapshot.rooms))
	for _, room := range snapshot.rooms {
		ids = append(ids, room.ChannelID)
	}
	visible, err := h.store.FilterVoiceSnapshotChannels(ids, c.UserID, c.DeviceID, c.sessionTokenHash)
	if err != nil {
		return nil, err
	}
	h.mu.RLock()
	current := h.clients[c.DeviceID] == c
	h.mu.RUnlock()
	if !current {
		return nil, errors.New("voice snapshot recipient replaced")
	}
	rooms := make([]VoiceRoomSnapshot, 0, len(snapshot.rooms))
	for _, room := range snapshot.rooms {
		if visible[room.ChannelID] {
			rooms = append(rooms, room)
		}
	}
	raw, err := json.Marshal(map[string]any{"rooms": rooms})
	if err != nil {
		return nil, err
	}
	return json.Marshal(Envelope{Type: "voice.snapshot", TS: snapshot.ts, Payload: raw})
}

func (h *Hub) EvictVoiceUser(userID string) {
	if userID == "" {
		return
	}
	h.mu.RLock()
	var devIDs []string
	for devID, chID := range h.voiceDeviceRoom {
		if rm, ok := h.voiceRooms[chID]; ok {
			if p, exists := rm[devID]; exists && p.UserID == userID {
				devIDs = append(devIDs, devID)
			}
		}
	}
	h.mu.RUnlock()
	for _, devID := range devIDs {
		h.removeDeviceFromVoice(devID)
		if h.sfu != nil {
			h.sfu.RemoveDevice(devID)
		}
		h.SendToDevice(devID, "voice.evicted", map[string]any{
			"reason": "permission_revoked",
		})
	}
}

func (h *Hub) broadcastVoiceRoomUpdate(channelID string) {
	h.mu.RLock()
	parts := h.snapshotVoiceParticipantsLocked(channelID)
	h.mu.RUnlock()
	h.BroadcastChannelEvent(channelID, "voice.room_update", map[string]any{
		"channel_id":   channelID,
		"participants": parts,
	}, "")
}

func (h *Hub) handleVoiceJoin(c *Client, channelID string, muted, deafened, camOn, screenOn, mediaE2EE bool) {
	if c == nil || c.isMCPClient() {
		return
	}
	channelID = strings.TrimSpace(channelID)
	if channelID == "" || len(channelID) > 128 || h.store == nil {
		return
	}
	ch, err := h.store.GetChannel(channelID)
	if err != nil || ch.Kind != "voice" {
		h.SendToDevice(c.DeviceID, "voice.error", map[string]any{
			"channel_id": channelID,
			"error":      "voice channel not found",
		})
		return
	}
	liveRole, perms, active := h.liveClientAccess(c)
	if !active || !perms.CanUseVoice {
		h.SendToDevice(c.DeviceID, "voice.error", map[string]any{
			"channel_id": channelID,
			"error":      "voice permission denied",
		})
		return
	}
	allowed, err := h.store.CanUserAccessChannel(channelID, c.UserID, liveRole)
	if err != nil || !allowed {
		h.SendToDevice(c.DeviceID, "voice.error", map[string]any{
			"channel_id": channelID,
			"error":      "channel access denied",
		})
		return
	}
	maxP := ch.MaxParticipants
	if maxP <= 0 || maxP > sfu.MaxParticipantsPerRoom {
		maxP = sfu.MaxParticipantsPerRoom
	}

	type evictedVoiceDevice struct {
		client    *Client
		peer      sfu.PeerRef
		channelID string
	}
	var evicted []evictedVoiceDevice

	var prevChannelID string
	var prevPeer sfu.PeerRef
	h.mu.Lock()
	if h.clients[c.DeviceID] != c {
		h.mu.Unlock()
		return
	}
	if h.voiceRooms == nil {
		h.voiceRooms = make(map[string]map[string]*VoiceParticipant)
	}
	if h.voiceDeviceRoom == nil {
		h.voiceDeviceRoom = make(map[string]string)
	}
	// Enforce single active voice session per user: evict any OTHER device of the same user.
	for cid, members := range h.voiceRooms {
		for devID, part := range members {
			if part != nil && part.UserID == c.UserID && devID != c.DeviceID {
				delete(members, devID)
				delete(h.voiceDeviceRoom, devID)
				ev := evictedVoiceDevice{client: h.clients[devID], channelID: cid}
				if h.sfu != nil {
					ev.peer = h.sfu.CaptureDevicePeer(devID)
				}
				evicted = append(evicted, ev)
			}
		}
		if len(members) == 0 {
			delete(h.voiceRooms, cid)
		}
	}
	if prev, ok := h.voiceDeviceRoom[c.DeviceID]; ok && prev != "" && prev != channelID {
		prevChannelID = prev
		if h.sfu != nil {
			prevPeer = h.sfu.CaptureRoomPeer("room_"+prev, c.DeviceID)
		}
		if pm := h.voiceRooms[prev]; pm != nil {
			delete(pm, c.DeviceID)
			if len(pm) == 0 {
				delete(h.voiceRooms, prev)
			}
		}
		delete(h.voiceDeviceRoom, c.DeviceID)
	}
	roomMembers := h.voiceRooms[channelID]
	if roomMembers == nil {
		roomMembers = make(map[string]*VoiceParticipant)
		h.voiceRooms[channelID] = roomMembers
	}
	if _, already := roomMembers[c.DeviceID]; !already && len(roomMembers) >= maxP {
		h.mu.Unlock()
		notifiedOnFull := map[string]bool{}
		for _, ev := range evicted {
			if h.sfu != nil {
				h.sfu.RemoveCapturedPeer(ev.peer)
			}
			h.queueVoiceTransferEviction(ev.client, ev.channelID)
			if !notifiedOnFull[ev.channelID] {
				notifiedOnFull[ev.channelID] = true
				h.broadcastVoiceRoomUpdate(ev.channelID)
			}
		}
		if prevChannelID != "" {
			if h.sfu != nil {
				h.sfu.RemoveCapturedPeer(prevPeer)
			}
			if !notifiedOnFull[prevChannelID] {
				h.broadcastVoiceRoomUpdate(prevChannelID)
			}
		}
		h.SendToDevice(c.DeviceID, "voice.error", map[string]any{
			"channel_id": channelID,
			"error":      "voice channel is full",
		})
		return
	}
	now := time.Now().Unix()
	if existing, ok := roomMembers[c.DeviceID]; ok {
		existing.Muted = muted
		existing.Deafened = deafened
		existing.CamOn = camOn
		existing.ScreenOn = screenOn
		existing.MediaE2EE = mediaE2EE
	} else {
		roomMembers[c.DeviceID] = &VoiceParticipant{
			UserID:    c.UserID,
			DeviceID:  c.DeviceID,
			Muted:     muted,
			Deafened:  deafened,
			CamOn:     camOn,
			ScreenOn:  screenOn,
			MediaE2EE: mediaE2EE,
			JoinedAt:  now,
		}
	}
	h.voiceDeviceRoom[c.DeviceID] = channelID
	h.mu.Unlock()

	notifiedRooms := map[string]bool{channelID: true}
	for _, ev := range evicted {
		if h.sfu != nil {
			h.sfu.RemoveCapturedPeer(ev.peer)
		}
		h.queueVoiceTransferEviction(ev.client, ev.channelID)
		if !notifiedRooms[ev.channelID] {
			notifiedRooms[ev.channelID] = true
			h.broadcastVoiceRoomUpdate(ev.channelID)
		}
	}
	if prevChannelID != "" {
		if h.sfu != nil {
			h.sfu.RemoveCapturedPeer(prevPeer)
		}
		if !notifiedRooms[prevChannelID] {
			notifiedRooms[prevChannelID] = true
			h.broadcastVoiceRoomUpdate(prevChannelID)
		}
	}
	h.broadcastVoiceRoomUpdate(channelID)
}

// Voice-transfer eviction is a control for the socket and absence of
// membership established by the original roster mutation. Suppress it if
// the recipient has since joined again, including an SFU-only session.
// Caller holds h.mu; capture does not invoke Manager callbacks.
func (h *Hub) voiceTransferEvictionCurrentLocked(c *Client) bool {
	return c != nil && h.clients[c.DeviceID] == c && h.voiceDeviceRoom[c.DeviceID] == "" &&
		(h.sfu == nil || h.sfu.CaptureDevicePeer(c.DeviceID) == (sfu.PeerRef{}))
}

func (h *Hub) queueVoiceTransferEviction(c *Client, channelID string) {
	raw, _ := json.Marshal(map[string]any{"channel_id": channelID, "reason": "connected_elsewhere"})
	b, _ := json.Marshal(Envelope{Type: "voice.evicted", ID: uuid.NewString(), TS: time.Now().Unix(), Payload: raw})
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.voiceTransferEvictionCurrentLocked(c) {
		c.trySend(outboundFrame{payload: b, voiceTransferEviction: true})
	}
}

func (h *Hub) canDeliverVoiceTransferEviction(c *Client) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.voiceTransferEvictionCurrentLocked(c)
}

func (h *Hub) handleVoiceLeave(c *Client, channelID string) {
	if c == nil || c.isMCPClient() {
		return
	}
	channelID = strings.TrimSpace(channelID)
	h.mu.Lock()
	if h.clients[c.DeviceID] != c {
		h.mu.Unlock()
		return
	}
	cur := h.voiceDeviceRoom[c.DeviceID]
	if cur == "" || (channelID != "" && cur != channelID) {
		var peer sfu.PeerRef
		if channelID != "" && h.sfu != nil {
			peer = h.sfu.CaptureRoomPeer("room_"+channelID, c.DeviceID)
		}
		h.mu.Unlock()
		if h.sfu != nil {
			h.sfu.RemoveCapturedPeer(peer)
		}
		return
	}
	var peer sfu.PeerRef
	if h.sfu != nil {
		peer = h.sfu.CaptureRoomPeer("room_"+cur, c.DeviceID)
	}
	delete(h.voiceDeviceRoom, c.DeviceID)
	if members := h.voiceRooms[cur]; members != nil {
		delete(members, c.DeviceID)
		if len(members) == 0 {
			delete(h.voiceRooms, cur)
		}
	}
	h.mu.Unlock()

	if h.sfu != nil {
		h.sfu.RemoveCapturedPeer(peer)
	}
	h.broadcastVoiceRoomUpdate(cur)
}

func (h *Hub) removeDeviceFromVoice(deviceID string) {
	h.mu.Lock()
	cur := h.removeDeviceFromVoiceLocked(deviceID)
	h.mu.Unlock()
	if cur != "" {
		h.broadcastVoiceRoomUpdate(cur)
	}
}

// removeDeviceFromVoiceLocked removes the current roster entry while h.mu
// is held. The caller publishes an updated snapshot after releasing the lock.
func (h *Hub) removeDeviceFromVoiceLocked(deviceID string) string {
	cur := h.voiceDeviceRoom[deviceID]
	if cur != "" {
		delete(h.voiceDeviceRoom, deviceID)
		if members := h.voiceRooms[cur]; members != nil {
			delete(members, deviceID)
			if len(members) == 0 {
				delete(h.voiceRooms, cur)
			}
		}
	}
	return cur
}

func (h *Hub) handleVoiceState(c *Client, muted, deafened, speaking, camOn, screenOn bool) {
	if c == nil || c.isMCPClient() {
		return
	}
	h.mu.Lock()
	// The frame may have been read before this socket was replaced.
	// Check the connection incarnation in the roster mutation lock.
	if h.clients[c.DeviceID] != c {
		h.mu.Unlock()
		return
	}
	cur := h.voiceDeviceRoom[c.DeviceID]
	if cur == "" {
		h.mu.Unlock()
		return
	}
	p := h.voiceRooms[cur][c.DeviceID]
	if p == nil {
		h.mu.Unlock()
		return
	}
	structuralChange := p.Muted != muted || p.Deafened != deafened || p.CamOn != camOn || p.ScreenOn != screenOn
	speakingChange := p.Speaking != speaking
	p.Muted = muted
	p.Deafened = deafened
	p.Speaking = speaking && !muted
	p.CamOn = camOn
	p.ScreenOn = screenOn
	actualSpeaking := p.Speaking
	h.mu.Unlock()

	if structuralChange {
		h.broadcastVoiceRoomUpdate(cur)
	} else if speakingChange {
		h.BroadcastChannelEvent(cur, "voice.speaking", map[string]any{
			"channel_id": cur,
			"user_id":    c.UserID,
			"device_id":  c.DeviceID,
			"speaking":   actualSpeaking,
		}, "")
	}
}

// queuedVoiceKey captures both endpoints at admission. Participant objects
// survive in-room state changes but not leave/rejoin.
type queuedVoiceKey struct {
	source                     *Client
	sourceMember, targetMember *VoiceParticipant
}

// queueVoiceKey binds a key packet to the current source and recipient
// connections and membership incarnations.
func (h *Hub) queueVoiceKey(sender *Client, channelID, deviceID, eventType string, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	b, err := json.Marshal(Envelope{Type: eventType, ID: uuid.NewString(), TS: time.Now().Unix(), Payload: raw})
	if err != nil {
		return
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	target := h.clients[deviceID]
	members := h.voiceRooms[channelID]
	sourceMember, targetMember := members[sender.DeviceID], members[deviceID]
	if h.clients[sender.DeviceID] != sender || sourceMember == nil || sourceMember.UserID != sender.UserID ||
		target == nil || target.isMCPClient() || targetMember == nil || targetMember.UserID != target.UserID ||
		h.voiceDeviceRoom[sender.DeviceID] != channelID || h.voiceDeviceRoom[deviceID] != channelID {
		return
	}
	select {
	case target.Send <- outboundFrame{payload: b, channelID: channelID, voiceKey: &queuedVoiceKey{source: sender, sourceMember: sourceMember, targetMember: targetMember}}:
	default:
	}
}

func (h *Hub) canDeliverVoiceKey(c *Client, frame outboundFrame) bool {
	key := frame.voiceKey
	if key == nil || key.source == nil || c.isMCPClient() || key.source.isMCPClient() || h.store == nil {
		return false
	}
	allowed, err := h.store.CanVoiceKeyReceive(frame.channelID,
		store.VoicePrincipal{UserID: c.UserID, DeviceID: c.DeviceID, SessionHash: c.sessionTokenHash},
		store.VoicePrincipal{UserID: key.source.UserID, DeviceID: key.source.DeviceID, SessionHash: key.source.sessionTokenHash})
	return err == nil && allowed && h.currentVoiceKeyAudience(c, frame.channelID, key)
}

// Check both endpoints in one Hub snapshot, after the persisted authority
// check. No Hub lock is held across SQLite queries or network writes.
func (h *Hub) currentVoiceKeyAudience(c *Client, channelID string, key *queuedVoiceKey) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	current := func(client *Client, member *VoiceParticipant) bool {
		return client != nil && member != nil && h.clients[client.DeviceID] == client &&
			h.voiceDeviceRoom[client.DeviceID] == channelID &&
			h.voiceRooms[channelID][client.DeviceID] == member && member.UserID == client.UserID
	}
	return key != nil && current(c, key.targetMember) && current(key.source, key.sourceMember)
}

// handleVoiceKeyDist relays an E2EE media key distribution packet strictly between two
// devices currently joined to the exact same voice channel.
func (h *Hub) handleVoiceKeyDist(c *Client, channelID, toDeviceID string, epoch int64, sealedKey, nonce string, revokeOld bool) {
	if c == nil || c.isMCPClient() || channelID == "" || toDeviceID == "" || epoch <= 0 || sealedKey == "" || len(sealedKey) > 8192 || len(nonce) > 256 {
		return
	}
	h.queueVoiceKey(c, channelID, toDeviceID, "voice.key_dist", map[string]any{
		"channel_id":      channelID,
		"from_user_id":    c.UserID,
		"from_device_id":  c.DeviceID,
		"epoch":           epoch,
		"sealed_key":      sealedKey,
		"nonce":           nonce,
		"revoke_old_keys": revokeOld,
	})
}

// handleVoiceKeyRequest relays a pull-sync request for the current dynamic voice E2EE media key
// strictly to peers currently joined to the same voice channel.
func (h *Hub) handleVoiceKeyRequest(c *Client, channelID, toDeviceID, reason string) {
	if c == nil || c.isMCPClient() || channelID == "" || len(reason) > 64 {
		return
	}
	h.mu.RLock()
	senderRoom := h.voiceDeviceRoom[c.DeviceID]
	if senderRoom != channelID {
		h.mu.RUnlock()
		return
	}
	var recipients []string
	if toDeviceID != "" {
		if toDeviceID != c.DeviceID && h.voiceDeviceRoom[toDeviceID] == channelID {
			recipients = []string{toDeviceID}
		}
	} else {
		for devID := range h.voiceRooms[channelID] {
			if devID != c.DeviceID {
				recipients = append(recipients, devID)
			}
		}
	}
	h.mu.RUnlock()
	payload := map[string]any{
		"channel_id":     channelID,
		"from_user_id":   c.UserID,
		"from_device_id": c.DeviceID,
		"reason":         reason,
	}
	for _, devID := range recipients {
		h.queueVoiceKey(c, channelID, devID, "voice.key_request", payload)
	}
}

// EvictVoiceChannel removes all participants and closes all SFU sessions for a deleted voice channel.
func (h *Hub) EvictVoiceChannel(channelID string) {
	h.mu.Lock()
	members := h.voiceRooms[channelID]
	var devIDs []string
	for devID := range members {
		devIDs = append(devIDs, devID)
		if h.voiceDeviceRoom[devID] == channelID {
			delete(h.voiceDeviceRoom, devID)
		}
	}
	delete(h.voiceRooms, channelID)
	h.mu.Unlock()

	if h.sfu != nil {
		h.sfu.EvictRoom("room_" + channelID)
	}
	for _, devID := range devIDs {
		h.SendToDevice(devID, "voice.evicted", map[string]any{
			"channel_id": channelID,
			"reason":     "channel_deleted",
		})
	}
	h.BroadcastEvent("voice.room_update", map[string]any{
		"channel_id":   channelID,
		"participants": []VoiceParticipant{},
	}, "")
}

// EvictUnauthorizedVoiceUsers kicks any active participant who lost ACL access to a voice channel.
func (h *Hub) EvictUnauthorizedVoiceUsers(channelID string) {
	if h.store == nil {
		return
	}
	h.mu.RLock()
	members := h.voiceRooms[channelID]
	snapshot := make([]VoiceParticipant, 0, len(members))
	for _, p := range members {
		snapshot = append(snapshot, *p)
	}
	h.mu.RUnlock()
	if len(snapshot) == 0 {
		return
	}

	evictedAny := false
	for _, p := range snapshot {
		role := "member"
		if u, err := h.store.GetUserByID(p.UserID); err == nil {
			role = u.Role
		}
		allowed, err := h.store.CanUserAccessChannel(channelID, p.UserID, role)
		if err != nil || !allowed {
			evictedAny = true
			h.mu.Lock()
			if m := h.voiceRooms[channelID]; m != nil {
				delete(m, p.DeviceID)
				if len(m) == 0 {
					delete(h.voiceRooms, channelID)
				}
			}
			if h.voiceDeviceRoom[p.DeviceID] == channelID {
				delete(h.voiceDeviceRoom, p.DeviceID)
			}
			h.mu.Unlock()
			if h.sfu != nil {
				h.sfu.EvictUserFromRoom("room_"+channelID, p.UserID)
			}
			h.SendToDevice(p.DeviceID, "voice.evicted", map[string]any{
				"channel_id": channelID,
				"reason":     "access_revoked",
			})
		}
	}
	if evictedAny {
		h.broadcastVoiceRoomUpdate(channelID)
	}
}
