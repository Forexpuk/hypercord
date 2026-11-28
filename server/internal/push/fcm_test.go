package push

import (
	"log/slog"
	"testing"
)

func TestNewSenderEmptyPath(t *testing.T) {
	s, err := NewSender("", slog.Default())
	if err != nil {
		t.Fatalf("expected nil error for empty path, got %v", err)
	}
	if s != nil {
		t.Fatalf("expected nil sender for empty path")
	}
	if err := s.Send("tok", "t", "b", "message"); err != nil {
		t.Fatalf("expected nil send on nil sender, got %v", err)
	}
}
