// Package keyvalidation provides stateless validation of public key inputs at
// the core/module boundary. It does not expose private keys or encryption operations.
package keyvalidation

import "crypto/ecdh"

// ValidX25519PublicKey rejects incorrect lengths and points for which X25519
// yields an all-zero shared secret. The fixed scalar is public and is used only
// for validation; it is never used to derive application key material.
func ValidX25519PublicKey(publicKey []byte) bool {
	const keySize = 32
	if len(publicKey) != keySize {
		return false
	}
	curve := ecdh.X25519()
	peer, err := curve.NewPublicKey(publicKey)
	if err != nil {
		return false
	}
	var probeScalar [keySize]byte
	probeScalar[0] = 0x42
	probe, err := curve.NewPrivateKey(probeScalar[:])
	if err != nil {
		return false
	}
	_, err = probe.ECDH(peer)
	return err == nil
}
