package keyvalidation

import (
	"crypto/ecdh"
	"crypto/rand"
	"testing"
)

func TestValidX25519PublicKey(t *testing.T) {
	key, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if !ValidX25519PublicKey(key.PublicKey().Bytes()) {
		t.Fatal("valid X25519 key rejected")
	}
	for _, n := range []int{0, 31, 32, 33} {
		if ValidX25519PublicKey(make([]byte, n)) {
			t.Fatalf("invalid public key of length %d accepted", n)
		}
	}
}
