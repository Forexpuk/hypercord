package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"hypercord/server/internal/kanban"
	"hypercord/server/internal/modules"
	"hypercord/server/internal/store"
	"hypercord/server/internal/ws"
)

func (s *Server) initModules() {
	reg := modules.NewRegistry(s.store, s.log)
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if s.hub != nil {
			// Existing clients refresh the legacy discovery view on this event.
			// Project the state without changing the Runtime's own event identity.
			if eventType == "module.updated" {
				if state, ok := payload["module"].(modules.ModuleState); ok && state.ModuleID == modules.BuiltinServerMonitorID {
					copy := make(map[string]any, len(payload))
					for k, v := range payload {
						copy[k] = v
					}
					copy["module"] = modules.LegacyMonitorView(state)
					payload = copy
				}
			}
			s.hub.BroadcastEvent(eventType, payload, "")
		}
	})
	reg.SetEventDeliverer(func(audience modules.EventAudience, actorUserID, eventType string, payload map[string]any) {
		if s.hub == nil {
			return
		}
		switch audience.Scope {
		case "self":
			s.hub.SendToUser(actorUserID, eventType, payload, "")
		case "admins":
			s.hub.BroadcastAdminEvent(eventType, payload, "")
		case "channel":
			s.hub.BroadcastChannelEvent(audience.ChannelID, eventType, payload, "")
		case "room":
			s.hub.BroadcastEvent(eventType, payload, "")
		case "server_only":
			// Internal EventBus only; never fan out to WebSockets.
		}
	})
	if s.store != nil {
		reg.SetChannelAccessChecker(s.store.CanUserAccessChannel)
	}
	reg.SetWebhookCaller(s.callModuleWebhook)

	// Register built-in server handlers whose actions & HTTP routes match every entrypoint declared in builtins.go.
	board := s.store.WhiteboardService()
	reg.RegisterBuiltinHandler(modules.BuiltinWhiteboardID, builtinServerHandler{
		routes: []modules.ModuleRoute{
			{Pattern: "GET /api/whiteboard", RequireAuth: true, Handler: s.handleGetWhiteboard},
		},
		onAction: func(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error) {
			switch action {
			case "status":
				return map[string]any{"module_id": modules.BuiltinWhiteboardID, "enabled": true}, nil
			case "boards.list":
				boards, err := board.Boards()
				if err != nil {
					return nil, err
				}
				return map[string]any{"boards": boards}, nil
			case "board.get":
				boardID, _ := payload["board_id"].(string)
				if strings.TrimSpace(boardID) == "" {
					boardID = "default"
				}
				items, err := board.Elements(boardID)
				if err != nil {
					return nil, err
				}
				return map[string]any{"board_id": boardID, "elements": items}, nil
			default:
				return nil, fmt.Errorf("%w: unsupported whiteboard action %q", modules.ErrPermissionDenied, action)
			}
		},
	})
	reg.RegisterBuiltinHandler(modules.BuiltinKanbanID, builtinServerHandler{
		routes: []modules.ModuleRoute{
			{Pattern: "GET /api/kanban", RequireAuth: true, Handler: s.handleListKanban},
			{Pattern: "GET /api/kanban/{id}", RequireAuth: true, Handler: s.handleGetKanban},
			{Pattern: "POST /api/kanban", RequireAuth: true, Handler: s.handleCreateKanban},
			{Pattern: "PATCH /api/kanban/{id}", RequireAuth: true, Handler: s.handleUpdateKanban},
			{Pattern: "DELETE /api/kanban/{id}", RequireAuth: true, Handler: s.handleDeleteKanban},
			{Pattern: "GET /api/kanban/{id}/comments", RequireAuth: true, Handler: s.handleListKanbanComments},
			{Pattern: "POST /api/kanban/{id}/comments", RequireAuth: true, Handler: s.handleCreateKanbanComment},
			{Pattern: "DELETE /api/kanban/{id}/comments/{comment_id}", RequireAuth: true, Handler: s.handleDeleteKanbanComment},
		},
		onAction: func(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error) {
			switch action {
			case "status":
				return map[string]any{"module_id": modules.BuiltinKanbanID, "enabled": true}, nil
			case "tasks.list":
				res, err := s.kanban.ListTasks(kanban.ListFilter{})
				if err != nil {
					return nil, err
				}
				return map[string]any{"tasks": res.Tasks, "count": res.Total, "columns": res.Columns}, nil
			default:
				return nil, fmt.Errorf("%w: unsupported kanban action %q", modules.ErrPermissionDenied, action)
			}
		},
	})
	reg.RegisterBuiltinHandler(modules.BuiltinMCPID, builtinServerHandler{
		routes: []modules.ModuleRoute{
			{Pattern: "GET /api/admin/mcp-keys", RequireAuth: true, Handler: s.handleListMCPKeys},
			{Pattern: "POST /api/admin/mcp-keys", RequireAuth: true, Handler: s.handleCreateMCPKey},
			{Pattern: "POST /api/admin/mcp-keys/{id}/room-keys", RequireAuth: true, Handler: s.handleGrantMCPKeyRoomKeys},
			{Pattern: "DELETE /api/admin/mcp-keys/{id}", RequireAuth: true, Handler: s.handleRevokeMCPKey},
			{Pattern: "POST /api/mcp/ws-ticket", RequireAuth: false, Handler: s.handleCreateMCPWebSocketTicket},
			{Pattern: "GET /api/bots", RequireAuth: true, Handler: s.handleListBots},
			{Pattern: "POST /api/bots", RequireAuth: true, Handler: s.handleCreateBot},
			{Pattern: "GET /api/bots/{id}", RequireAuth: true, Handler: s.handleGetBot},
			{Pattern: "PATCH /api/bots/{id}", RequireAuth: true, Handler: s.handleUpdateBot},
			{Pattern: "POST /api/bots/{id}/rotate-key", RequireAuth: true, Handler: s.handleRotateBotKey},
			{Pattern: "DELETE /api/bots/{id}", RequireAuth: true, Handler: s.handleDeleteBot},
			{Pattern: "POST /mcp", RequireAuth: false, Handler: s.mcp.ServeHTTP},
			{Pattern: "GET /mcp", RequireAuth: false, Handler: s.mcp.ServeHTTP},
			{Pattern: "DELETE /mcp", RequireAuth: false, Handler: s.mcp.ServeHTTP},
		},
		onDisable: func(ctx context.Context) error {
			if s.auth != nil {
				s.auth.RevokeAllMCPWebSocketTickets()
			}
			if s.hub != nil {
				s.hub.DisconnectAllMCPClients()
			}
			return nil
		},
		onAction: func(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error) {
			switch action {
			case "status":
				return map[string]any{
					"module_id":          modules.BuiltinMCPID,
					"enabled":            true,
					"e2ee_auto_managed":  true,
					"manual_crypto_free": true,
				}, nil
			default:
				return nil, fmt.Errorf("%w: unsupported mcp action %q", modules.ErrPermissionDenied, action)
			}
		},
	})
	reg.RegisterBuiltinHandler(modules.PluginSoundpadID, builtinServerHandler{
		routes: []modules.ModuleRoute{
			{Pattern: "GET /api/soundpad", RequireAuth: true, Handler: s.handleListSoundpad},
			{Pattern: "POST /api/soundpad", RequireAuth: true, Handler: s.handleUploadSoundpad},
			{Pattern: "GET /api/soundpad/{id}", RequireAuth: true, Handler: s.handleDownloadSoundpad},
			{Pattern: "DELETE /api/soundpad/{id}", RequireAuth: true, Handler: s.handleDeleteSoundpad},
		},
		onAction: func(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error) {
			switch action {
			case "status":
				return map[string]any{"module_id": modules.PluginSoundpadID, "enabled": true}, nil
			case "sounds.list":
				items, err := s.store.ListSoundpad()
				if err != nil {
					return nil, err
				}
				if items == nil {
					items = []store.SoundpadItem{}
				}
				return map[string]any{"items": items}, nil
			default:
				return nil, fmt.Errorf("%w: unsupported soundpad action %q", modules.ErrPermissionDenied, action)
			}
		},
	})
	// Both names have the same handler implementation; only one is loaded.
	for _, monitorID := range []string{modules.BuiltinTamagotchiID, modules.BuiltinServerMonitorID} {
		reg.RegisterBuiltinHandler(monitorID, builtinServerHandler{
			onAction: func(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error) {
				switch action {
				case "status":
					return map[string]any{"module_id": monitorID, "enabled": true}, nil
				case "metrics.snapshot":
					online := 0
					if s.hub != nil {
						online = len(s.hub.OnlineDeviceIDs())
					}
					msgs, _ := s.store.MessageCount()
					users, _ := s.store.UserCount()
					return map[string]any{
						"online_devices": online,
						"users":          users,
						"messages":       msgs,
						"ts":             time.Now().Unix(),
					}, nil
				default:
					return nil, fmt.Errorf("%w: unsupported monitor action %q", modules.ErrPermissionDenied, action)
				}
			},
		})
	}

	if err := reg.Bootstrap(context.Background()); err != nil {
		s.log.Error("module registry bootstrap failed", "err", err)
	}
	s.modules = reg
	if s.kanban != nil {
		s.kanban.SetEnabledChecker(func() bool {
			return reg.IsEnabled(modules.BuiltinKanbanID)
		})
	}
	if s.hub != nil {
		s.hub.SetModuleEnabledChecker(reg.IsEnabled)
		ws.RegisterWhiteboardWSModule(s.hub)
		ws.RegisterSoundpadWSModule(s.hub)
	}
	if s.mcp != nil {
		s.mcp.SetModuleEnabledChecker(reg.IsEnabled)
	}
}

func (s *Server) mountModuleRoutes(mux *http.ServeMux) {
	if s.modules == nil || mux == nil {
		return
	}
	s.modules.MountRoutes(func(moduleID string, route modules.ModuleRoute) {
		h := s.requireModuleEnabled(moduleID, route.Handler)
		if route.RequireAuth {
			h = s.requireAuth(h)
		}
		mux.HandleFunc(route.Pattern, h)
	})
}

type builtinServerHandler struct {
	routes    []modules.ModuleRoute
	onEnable  func(ctx context.Context, settings map[string]any) error
	onDisable func(ctx context.Context) error
	onAction  func(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error)
}

func (b builtinServerHandler) HTTPRoutes() []modules.ModuleRoute {
	return b.routes
}

func (b builtinServerHandler) OnEnable(ctx context.Context, settings map[string]any) error {
	if b.onEnable != nil {
		return b.onEnable(ctx, settings)
	}
	return nil
}

func (b builtinServerHandler) OnDisable(ctx context.Context) error {
	if b.onDisable != nil {
		return b.onDisable(ctx)
	}
	return nil
}

func (b builtinServerHandler) HandleAction(ctx context.Context, action string, payload map[string]any, actor modules.Actor) (map[string]any, error) {
	if b.onAction == nil {
		return nil, modules.ErrActionNotImplemented
	}
	return b.onAction(ctx, action, payload, actor)
}

func (s *Server) callModuleWebhook(ctx context.Context, rawURL string, body map[string]any, secrets map[string]string) (map[string]any, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, errors.New("invalid webhook url")
	}
	if err := validateHTTPSPublicURL(ctx, parsed, net.DefaultResolver); err != nil {
		return nil, fmt.Errorf("webhook blocked: %w", err)
	}
	if !s.acquireExternalFetch() {
		return nil, errors.New("too many concurrent external requests")
	}
	defer s.releaseExternalFetch()

	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, parsed.String(), bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "HyperCord-Modules/2.0")
	if secret := strings.TrimSpace(secrets["webhook_secret"]); secret != "" {
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write(rawBody)
		req.Header.Set("X-HyperCord-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	}

	client := newSafeHTTPSOnlyHTTPClient(5 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	return parseModuleWebhookResponse(resp.StatusCode, resp.Body)
}

const maxModuleWebhookResponseBytes = 256 * 1024

func parseModuleWebhookResponse(statusCode int, body io.Reader) (map[string]any, error) {
	respBytes, err := io.ReadAll(io.LimitReader(body, maxModuleWebhookResponseBytes+1))
	if err != nil {
		return nil, err
	}
	if len(respBytes) > maxModuleWebhookResponseBytes {
		return nil, errors.New("webhook response exceeds 256 KiB limit")
	}
	if statusCode < 200 || statusCode >= 300 {
		return nil, fmt.Errorf("webhook returned status %d", statusCode)
	}
	trimmed := bytes.TrimSpace(respBytes)
	if len(trimmed) == 0 {
		return map[string]any{"ok": true, "status": statusCode}, nil
	}
	if !utf8.Valid(trimmed) {
		return nil, errors.New("webhook response contains invalid UTF-8")
	}
	var out map[string]any
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	if err := dec.Decode(&out); err != nil {
		return nil, fmt.Errorf("invalid webhook JSON response: %w", err)
	}
	if out == nil {
		return nil, errors.New("webhook response must be a JSON object")
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, errors.New("webhook response contains trailing non-whitespace data")
	}
	return out, nil
}

func (s *Server) requireModuleEnabled(moduleID string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.modules != nil && !s.modules.IsEnabled(moduleID) {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{
				"error":     "module is disabled",
				"module_id": moduleID,
			})
			return
		}
		next(w, r)
	}
}

func (s *Server) actorFromRequest(r *http.Request) modules.Actor {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	username := ""
	if userID != "" && s.store != nil {
		if u, err := s.store.GetUserByID(userID); err == nil {
			username = u.Username
		}
	}
	return modules.Actor{UserID: userID, Username: username, Role: role}
}

func writeModuleError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, modules.ErrModuleNotFound), errors.Is(err, store.ErrNotFound):
		writeErr(w, http.StatusNotFound, err.Error())
	case errors.Is(err, modules.ErrModuleExists):
		writeErr(w, http.StatusConflict, err.Error())
	case errors.Is(err, modules.ErrBuiltinProtected), errors.Is(err, modules.ErrPermissionDenied):
		writeErr(w, http.StatusForbidden, err.Error())
	case errors.Is(err, modules.ErrModuleDisabled):
		writeErr(w, http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, modules.ErrRateLimited):
		writeErr(w, http.StatusTooManyRequests, err.Error())
	case errors.Is(err, modules.ErrActionNotImplemented):
		writeErr(w, http.StatusNotImplemented, err.Error())
	case errors.Is(err, modules.ErrIncompatibleAPI),
		errors.Is(err, modules.ErrMissingDep),
		errors.Is(err, modules.ErrDependentActive),
		errors.Is(err, modules.ErrCyclicDependency),
		errors.Is(err, modules.ErrInvalidManifest),
		errors.Is(err, modules.ErrInvalidEventPayload),
		errors.Is(err, modules.ErrInvalidSettings),
		errors.Is(err, modules.ErrModuleLimit),
		errors.Is(err, modules.ErrKVQuotaExceeded):
		writeErr(w, http.StatusBadRequest, err.Error())
	default:
		writeErr(w, http.StatusInternalServerError, "module operation failed")
	}
}

func (s *Server) handleListModules(w http.ResponseWriter, r *http.Request) {
	if s.modules == nil {
		writeJSON(w, http.StatusOK, map[string]any{"api_version": modules.CoreAPIVersion, "modules": []any{}})
		return
	}
	states := s.modules.List()
	// Default discovery remains the single old wire identity. New clients
	// can opt into canonical discovery without creating a duplicate entry.
	if r.URL.Query().Get("monitor_identity") != "canonical" {
		for i := range states {
			states[i] = modules.LegacyMonitorView(states[i])
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"api_version": modules.CoreAPIVersion,
		"modules":     states,
	})
}

func (s *Server) handleGetModule(w http.ResponseWriter, r *http.Request) {
	id, owner := s.resolveModulePath(r)
	st, err := s.modules.Get(owner)
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"module": monitorWireState(id, st)})
}

func (s *Server) handleGetModuleAdmin(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	st, err := s.modules.GetAdmin(owner)
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"module": monitorWireState(id, st)})
}

func (s *Server) handleGetModuleSecrets(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	secrets, err := s.modules.GetSecrets(owner)
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"module_id": id, "secrets": secrets})
}

func (s *Server) handleSetModuleSecret(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	key := strings.TrimSpace(r.PathValue("key"))
	var req struct {
		Value string `json:"value"`
	}
	if err := decodeJSONBody(w, r, &req, 16*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	keys, err := s.modules.SetSecret(owner, key, req.Value, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "module_id": id, "secret_keys": keys})
}

func (s *Server) handleDeleteModuleSecret(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	key := strings.TrimSpace(r.PathValue("key"))
	keys, err := s.modules.DeleteSecret(owner, key)
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "module_id": id, "secret_keys": keys})
}

func (s *Server) handleInstallModule(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	var req struct {
		Manifest *modules.Manifest `json:"manifest"`
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "failed to read body")
		return
	}
	var manifest modules.Manifest
	if err := json.Unmarshal(raw, &req); err == nil && req.Manifest != nil {
		manifest = *req.Manifest
	} else if err := json.Unmarshal(raw, &manifest); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid module manifest JSON")
		return
	}
	st, err := s.modules.Install(r.Context(), manifest, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"module": st})
}

func (s *Server) handleUpdateModule(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	raw, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "failed to read body")
		return
	}
	var req struct {
		Manifest *modules.Manifest `json:"manifest"`
	}
	var manifest modules.Manifest
	if err := json.Unmarshal(raw, &req); err == nil && req.Manifest != nil {
		manifest = *req.Manifest
	} else if err := json.Unmarshal(raw, &manifest); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid module manifest JSON")
		return
	}
	if manifest.ID == "" {
		manifest.ID = id
	}
	if id != owner && manifest.ID == id {
		manifest.ID = owner
	} else if id != owner && manifest.ID != id {
		writeModuleError(w, modules.ErrInvalidManifest)
		return
	}
	st, err := s.modules.Update(r.Context(), owner, manifest, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"module": monitorWireState(id, st)})
}

func (s *Server) handleSetModuleState(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := decodeJSONBody(w, r, &req, 16*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	st, err := s.modules.SetEnabled(r.Context(), owner, req.Enabled, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"module": monitorWireState(id, st)})
}

func (s *Server) handleUpdateModuleSettings(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	var req struct {
		Settings map[string]any `json:"settings"`
	}
	if err := decodeJSONBody(w, r, &req, 64*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	if req.Settings == nil {
		writeErr(w, http.StatusBadRequest, "settings object required")
		return
	}
	st, err := s.modules.UpdateSettings(owner, req.Settings, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"module": monitorWireState(id, st)})
}

func (s *Server) handleUninstallModule(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	id, owner := s.resolveModulePath(r)
	if err := s.modules.Uninstall(r.Context(), owner, s.actorFromRequest(r)); err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "module_id": id})
}

func (s *Server) handleListModuleKV(w http.ResponseWriter, r *http.Request) {
	id, owner := s.resolveModulePath(r)
	entries, scope, err := s.modules.ListKV(owner, r.URL.Query().Get("scope"), s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	for i := range entries {
		entries[i] = monitorWireKV(id, entries[i])
	}
	writeJSON(w, http.StatusOK, map[string]any{"module_id": id, "scope": scope, "entries": entries})
}

func (s *Server) handleGetModuleKV(w http.ResponseWriter, r *http.Request) {
	id, owner := s.resolveModulePath(r)
	key := strings.TrimSpace(r.PathValue("key"))
	entry, err := s.modules.GetKV(owner, r.URL.Query().Get("scope"), key, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entry": monitorWireKV(id, entry)})
}

func (s *Server) handleSetModuleKV(w http.ResponseWriter, r *http.Request) {
	id, owner := s.resolveModulePath(r)
	key := strings.TrimSpace(r.PathValue("key"))
	var req struct {
		Value json.RawMessage `json:"value"`
	}
	if err := decodeJSONBody(w, r, &req, 80*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	entry, err := s.modules.SetKV(owner, r.URL.Query().Get("scope"), key, req.Value, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entry": monitorWireKV(id, entry)})
}

func (s *Server) handleDeleteModuleKV(w http.ResponseWriter, r *http.Request) {
	_, owner := s.resolveModulePath(r)
	key := strings.TrimSpace(r.PathValue("key"))
	if err := s.modules.DeleteKV(owner, r.URL.Query().Get("scope"), key, s.actorFromRequest(r)); err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleInvokeModuleAction(w http.ResponseWriter, r *http.Request) {
	id, owner := s.resolveModulePath(r)
	action := strings.TrimSpace(r.PathValue("action"))
	var req struct {
		Payload map[string]any `json:"payload"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSONBody(w, r, &req, 64*1024); err != nil {
			writeJSONDecodeError(w, err)
			return
		}
	}
	if req.Payload == nil {
		req.Payload = map[string]any{}
	}
	result, err := s.modules.InvokeAction(r.Context(), owner, action, req.Payload, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	if id == modules.BuiltinTamagotchiID && owner == modules.BuiltinServerMonitorID && action == "status" {
		result["module_id"] = id
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "module_id": id, "action": action, "result": result})
}

func (s *Server) handleListModuleEvents(w http.ResponseWriter, r *http.Request) {
	if s.modules == nil {
		writeJSON(w, http.StatusOK, map[string]any{"events": []any{}})
		return
	}
	moduleFilter := strings.TrimSpace(r.PathValue("id"))
	if moduleFilter == "" {
		moduleFilter = strings.TrimSpace(r.URL.Query().Get("module_id"))
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	owner := moduleFilter
	if moduleFilter == modules.BuiltinTamagotchiID && s.modules.MonitorOwner() == modules.BuiltinServerMonitorID {
		owner = modules.BuiltinServerMonitorID
	}
	events := s.modules.ListRecentEvents(owner, limit, s.actorFromRequest(r))
	if moduleFilter == modules.BuiltinTamagotchiID && owner != moduleFilter {
		for i := range events {
			if events[i].SourceModule == owner {
				events[i].SourceModule = moduleFilter
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": events})
}

func (s *Server) handleEmitModuleEvent(w http.ResponseWriter, r *http.Request) {
	_, owner := s.resolveModulePath(r)
	var req struct {
		EventID   string                 `json:"event_id,omitempty"`
		Topic     string                 `json:"topic"`
		Payload   map[string]any         `json:"payload"`
		Audience  *modules.EventAudience `json:"audience,omitempty"`
		ChannelID string                 `json:"channel_id,omitempty"`
	}
	if err := decodeJSONBody(w, r, &req, 64*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	if req.Payload == nil {
		req.Payload = map[string]any{}
	}
	audience := modules.EventAudience{Scope: "self"}
	if req.Audience != nil {
		audience = *req.Audience
	} else if strings.TrimSpace(req.ChannelID) != "" {
		audience = modules.EventAudience{Scope: "channel", ChannelID: strings.TrimSpace(req.ChannelID)}
	}
	ev, err := s.modules.EmitModuleEventWithOptions(owner, strings.TrimSpace(req.Topic), req.Payload, audience, req.EventID, s.actorFromRequest(r))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "event_id": ev.EventID, "event": ev})
}
