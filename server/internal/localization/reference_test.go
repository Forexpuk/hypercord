package localization

import "testing"

func TestCoreEnglishReferenceCatalog(t *testing.T) {
	ref := CoreEnglishReference()
	count := CoreEnglishReferenceCount()
	if count == 0 || len(ref) != count {
		t.Fatalf("unexpected CoreEnglishReference count=%d len=%d", count, len(ref))
	}
	if ref["call.scope.sfu"] == "" || ref["settings.appearance.title"] == "" {
		t.Fatalf("expected known Core keys in reference catalog")
	}
	// Mutating returned map must not affect subsequent calls.
	ref["injected.key"] = "mutated"
	delete(ref, "call.scope.sfu")
	fresh := CoreEnglishReference()
	if _, exists := fresh["injected.key"]; exists {
		t.Fatalf("CoreEnglishReference must return a defensive copy")
	}
	if fresh["call.scope.sfu"] == "" {
		t.Fatalf("CoreEnglishReference defensive copy lost original key")
	}
}
