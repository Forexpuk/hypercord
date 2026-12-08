package modules

import "encoding/json"

// monitorManifests derives both representations from one authority contract.
// Only presentation metadata and identity change. No capability is added.
func monitorManifests() (legacy, canonical Manifest) {
	for _, m := range BuiltinManifests() {
		if m.ID == BuiltinTamagotchiID {
			legacy = m
			break
		}
	}
	canonical = legacy
	canonical.ID = BuiltinServerMonitorID
	canonical.Name = "Монитор сервера"
	canonical.Description = "Мониторинг сервера: графики RTT, доступности, потерь пакетов, версии и SSH."
	client := *legacy.Entrypoints.Client
	client.BuiltinView = "server-monitor"
	canonical.Entrypoints.Client = &client
	return
}

// Only the exact reviewed offline-renamed manifest or a previous canonical
// seed is accepted, with matching row metadata. Unknown versions, collisions
// and unreviewed authorities must be resolved offline, not auto-adopted.
func canonicalMonitorForExisting(existing map[string]PersistedModule) (Manifest, bool) {
	row, ok := existing[BuiltinServerMonitorID]
	if !ok {
		return Manifest{}, false
	}
	if _, collision := existing[BuiltinTamagotchiID]; collision {
		return Manifest{}, false
	}
	legacy, canonical := monitorManifests()
	legacy.ID = BuiltinServerMonitorID
	oldRaw, oldErr := json.Marshal(legacy)
	newRaw, newErr := json.Marshal(canonical)
	if oldErr != nil || newErr != nil || !row.Builtin || row.ModuleID != canonical.ID ||
		row.Version != canonical.Version || row.Kind != string(canonical.Kind) ||
		(row.ManifestJSON != string(oldRaw) && row.ManifestJSON != string(newRaw)) ||
		ValidateManifest(canonical) != nil {
		return Manifest{}, false
	}
	return canonical, true
}

// MonitorOwner is the sole loaded registry identity. It is not a general
// alias resolver and must not be used to translate module dependency/caller IDs.
func (r *Registry) MonitorOwner() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.entries[BuiltinServerMonitorID] != nil {
		return BuiltinServerMonitorID
	}
	if r.entries[BuiltinTamagotchiID] != nil {
		return BuiltinTamagotchiID
	}
	return ""
}

// LegacyMonitorView translates presentation metadata only, for the legacy
// HTTP/WS transport contract. It never creates a second runtime entry.
func LegacyMonitorView(st ModuleState) ModuleState {
	if st.ModuleID != BuiltinServerMonitorID {
		return st
	}
	legacy, _ := monitorManifests()
	st.ModuleID = legacy.ID
	st.Manifest.ID = legacy.ID
	st.Manifest.Name = legacy.Name
	st.Manifest.Description = legacy.Description
	if st.Manifest.Entrypoints.Client != nil {
		client := *st.Manifest.Entrypoints.Client
		client.BuiltinView = legacy.Entrypoints.Client.BuiltinView
		st.Manifest.Entrypoints.Client = &client
	}
	return st
}

// ValidateMonitorIdentityMove limits operator staging to the exact reviewed
// bundled authority contract. A generic reserved-namespace rename is not
// sufficient to establish equivalence.
func ValidateMonitorIdentityMove(row PersistedModule, target string) error {
	legacy, canonical := monitorManifests()
	var accepted []Manifest
	switch {
	case row.ModuleID == BuiltinTamagotchiID && target == BuiltinServerMonitorID:
		accepted = []Manifest{legacy}
	case row.ModuleID == BuiltinServerMonitorID && target == BuiltinTamagotchiID:
		legacy.ID = BuiltinServerMonitorID
		accepted = []Manifest{legacy, canonical}
	default:
		return ErrBuiltinProtected
	}
	for _, m := range accepted {
		raw, err := json.Marshal(m)
		if err == nil && row.Builtin && row.Kind == string(m.Kind) &&
			row.Version == m.Version && row.ManifestJSON == string(raw) {
			return nil
		}
	}
	return ErrInvalidManifest
}
