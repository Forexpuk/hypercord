package ws

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"hypercord/server/internal/sfu"
)

// queuedSFUInitialAnswer binds the original SDP response to the Manager's
// admitted peer incarnation. The channel ID is separately captured from the
// resolved Store channel, not inferred from wire payload.
type queuedSFUInitialAnswer struct {
	roomID string
	ref    sfu.PeerRef
}

func (h *Hub) queueSFUInitialAnswer(c *Client, channelID, roomID string, ref sfu.PeerRef, answerSDP string, peerCount int) bool {
	raw, err := json.Marshal(map[string]any{
		"room_id":    roomID,
		"sdp":        answerSDP,
		"type":       "answer",
		"peer_count": peerCount,
	})
	if err != nil {
		return false
	}
	b, err := json.Marshal(Envelope{Type: "sfu.answer", ID: uuid.NewString(), TS: time.Now().Unix(), Payload: raw})
	if err != nil {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.clients[c.DeviceID] != c || c.isMCPClient() {
		return false
	}
	sent, _ := c.trySend(outboundFrame{
		payload:          b,
		channelID:        channelID,
		sfuInitialAnswer: &queuedSFUInitialAnswer{roomID: roomID, ref: ref},
	})
	return sent
}

func (h *Hub) currentSFUInitialAnswerRecipient(c *Client, audience *queuedSFUInitialAnswer) bool {
	if !h.sfu.IsCurrentPeer(audience.ref, audience.roomID, c.UserID, c.DeviceID) {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.clients[c.DeviceID] == c
}
