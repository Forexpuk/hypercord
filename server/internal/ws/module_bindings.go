package ws

import (
	"encoding/json"
	"strings"
	"time"

	"hypercord/server/internal/whiteboard"
)

const (
	wsModuleWhiteboardID = "builtin.whiteboard"
	wsModuleSoundpadID   = "plugin.soundpad"
)

// RegisterWhiteboardWSModule binds the trusted Whiteboard socket adapter.
// Session, lifecycle, permission, channel policy and delivery stay in Hub.
func RegisterWhiteboardWSModule(h *Hub) {
	if h == nil {
		return
	}
	for _, event := range whiteboard.SocketEvents() {
		h.RegisterModuleWSHandler(wsModuleWhiteboardID, event.Name, func(hub *Hub, c *Client, _ string, payload json.RawMessage) {
			if event.RequiresPermission {
				if _, perms, active := hub.liveClientAccess(c); !active || !perms.CanUseWhiteboard {
					return
				}
			}
			var ops whiteboard.SocketOperations
			if event.Persistent {
				if hub.store == nil {
					return
				}
				ops = hub.store.WhiteboardService()
			}
			delivery, ok := whiteboard.HandleSocketEvent(event.Name, payload, whiteboard.SocketContext{
				ActorID: c.UserID, Now: time.Now().Unix(),
				CanAccessChannel: func(channelID string) bool { return hub.canAccessChannel(c, channelID) },
			}, ops)
			if !ok {
				return
			}
			exclude := c.DeviceID
			if delivery.IncludeSender {
				exclude = ""
			}
			if delivery.ChannelID != "" {
				hub.BroadcastChannelEvent(delivery.ChannelID, event.Name, delivery.Payload, exclude)
			} else {
				hub.BroadcastEvent(event.Name, delivery.Payload, exclude)
			}
		})
	}
}

// RegisterSoundpadWSModule binds Soundpad WebSocket playback triggers onto the Hub
// with automatic enabled-state gating under builtin.soundpad.
func RegisterSoundpadWSModule(h *Hub) {
	if h == nil {
		return
	}
	h.RegisterModuleWSHandler(wsModuleSoundpadID, "soundpad.trigger", func(hub *Hub, c *Client, _ string, payload json.RawMessage) {
		if _, perms, active := hub.liveClientAccess(c); !active || !perms.CanTriggerFX {
			return
		}
		var p struct {
			Effect    string `json:"effect"`
			ChannelID string `json:"channel_id"`
			SoundID   string `json:"sound_id,omitempty"`
			SoundName string `json:"sound_name,omitempty"`
		}
		if err := json.Unmarshal(payload, &p); err != nil ||
			len(p.ChannelID) == 0 || len(p.ChannelID) > 128 ||
			strings.TrimSpace(p.SoundID) == "" || len(p.SoundID) > 128 ||
			len(p.SoundName) > 256 ||
			!hub.canAccessChannel(c, p.ChannelID) {
			return
		}
		hub.BroadcastChannelEvent(p.ChannelID, "fx.trigger", map[string]any{
			"from_user_id": c.UserID,
			"effect":       "soundpad",
			"channel_id":   p.ChannelID,
			"sound_id":     p.SoundID,
			"sound_name":   p.SoundName,
		}, "")
	})
}
