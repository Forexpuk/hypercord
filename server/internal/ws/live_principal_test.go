package ws

import (
	"log/slog"
	"testing"

	"hypercord/server/internal/store"
)

// Persist the principal for handler fixtures that intentionally bypass the
// HTTP handshake. Cached client roles are not an authentication source.
func seedHubTestPrincipal(t *testing.T, st *store.Store, id, role string) {
	t.Helper()
	if _, err := st.DB.Exec(
		`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at) VALUES (?, ?, ?, '', ?, ?, '', 1)`,
		id, id, role, make([]byte, 32), make([]byte, 32),
	); err != nil {
		t.Fatal(err)
	}
}

func TestLivePrincipalFailsClosed(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedHubTestPrincipal(t, st, "active-member", "member")
	seedHubTestPrincipal(t, st, "disabled-admin", "admin")
	if _, err := st.DB.Exec("UPDATE users SET disabled=1 WHERE user_id='disabled-admin'"); err != nil {
		t.Fatal(err)
	}
	hub := NewHub(st, slog.Default())
	for _, tc := range []struct {
		name   string
		hub    *Hub
		client *Client
		role   string
		active bool
	}{
		{"missing", hub, &Client{UserID: "missing", Role: "admin"}, "", false},
		{"store unavailable", NewHub(nil, slog.Default()), &Client{UserID: "active-member", Role: "admin"}, "", false},
		{"nil client", hub, nil, "", false},
		{"disabled", hub, &Client{UserID: "disabled-admin", Role: "admin"}, "", false},
		{"persisted role", hub, &Client{UserID: "active-member", Role: "admin"}, "member", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			role, perms, active := tc.hub.liveClientAccess(tc.client)
			if role != tc.role || active != tc.active {
				t.Fatalf("unexpected access: role=%q active=%v", role, active)
			}
			if !active && perms != (store.UserPermissions{}) {
				t.Fatal("denied principal has permissions")
			}
			if active && perms.CanDeleteAnyMessages {
				t.Fatal("cached admin role granted admin permissions")
			}
		})
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	role, perms, active := hub.liveClientAccess(&Client{UserID: "active-member", Role: "admin"})
	if active || role != "" || perms != (store.UserPermissions{}) {
		t.Fatal("database error did not fail closed")
	}
}
