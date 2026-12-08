package api

import (
	"net/http"
	"strings"

	"hypercord/server/internal/modules"
)

// resolveModulePath is only for the authenticated HTTP resource target.
// On a migrated store both URL spellings resolve to the same canonical owner.
func (s *Server) resolveModulePath(r *http.Request) (requested, owner string) {
	requested = strings.TrimSpace(r.PathValue("id"))
	owner = requested
	if requested == modules.BuiltinTamagotchiID && s.modules.MonitorOwner() == modules.BuiltinServerMonitorID {
		owner = modules.BuiltinServerMonitorID
	}
	return
}

func monitorWireState(requested string, state modules.ModuleState) modules.ModuleState {
	if requested == modules.BuiltinTamagotchiID {
		return modules.LegacyMonitorView(state)
	}
	return state
}

func monitorWireKV(requested string, entry modules.KVEntry) modules.KVEntry {
	if requested == modules.BuiltinTamagotchiID && entry.ModuleID == modules.BuiltinServerMonitorID {
		entry.ModuleID = requested
	}
	return entry
}

func (s *Server) monitorEnabled() bool {
	if s.modules == nil {
		return false
	}
	owner := s.modules.MonitorOwner()
	return owner != "" && s.modules.IsEnabled(owner)
}
