package push

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"errors"
	"log/slog"
	"net/http"
	"testing"
	"time"
)

type roundTripperFunc func(*http.Request) (*http.Response, error)

func (fn roundTripperFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestNewSenderEmptyPath(t *testing.T) {
	s, err := NewSender("", slog.Default())
	if err != nil {
		t.Fatalf("expected nil error for empty path, got %v", err)
	}
	if s != nil {
		t.Fatalf("expected nil sender for empty path")
	}
	if err := s.Send(context.Background(), "tok", "t", "b", "message"); err != nil {
		t.Fatalf("expected nil send on nil sender, got %v", err)
	}
}

func TestSendCancelsOAuthRequestWithContext(t *testing.T) {
	requestStarted := make(chan struct{})
	transport := roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		close(requestStarted)
		<-req.Context().Done()
		return nil, req.Context().Err()
	})

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	sender := &Sender{
		sa: serviceAccount{
			ProjectID:   "test-project",
			ClientEmail: "test@example.com",
			TokenURI:    "https://oauth.example/token",
		},
		rsaKey: key,
		client: &http.Client{Timeout: 10 * time.Second, Transport: transport},
		log:    slog.Default(),
	}
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		result <- sender.Send(ctx, "device-token", "title", "body", "message")
	}()

	select {
	case <-requestStarted:
	case <-time.After(2 * time.Second):
		cancel()
		t.Fatal("OAuth request did not start")
	}
	cancel()

	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("Send error = %v, want context cancellation", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Send did not return after request cancellation")
	}
}
