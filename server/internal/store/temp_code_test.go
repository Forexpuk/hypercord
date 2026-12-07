package store

import (
	"sync"
	"testing"
)

func TestTemporaryCodeSingleUse(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const user = "temp-code-fixture"
	if err := st.CreateUserAndDevice(User{
		UserID: user, Username: user, Role: "member", KdfSalt: "fixture",
		AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32),
		EncKeyBundle: "fixture", CreatedAt: 1,
	}, Device{DeviceID: "temp-code-device", UserID: user, DeviceName: "fixture", CreatedAt: 1, LastSeenAt: 1}, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetTempTotpCode(user, "123456"); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCode(user, "") || st.ConsumeTempTotpCode(user, "654321") || st.ConsumeTempTotpCode("missing", "123456") {
		t.Fatal("invalid code or account accepted")
	}
	if _, err := st.DB.Exec(`CREATE TRIGGER reject_test_code_clear BEFORE UPDATE OF temp_totp_code ON users WHEN NEW.temp_totp_code = '' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCode(user, "123456") {
		t.Fatal("consumption reported success despite failed write")
	}
	if _, err := st.DB.Exec("DROP TRIGGER reject_test_code_clear"); err != nil {
		t.Fatal(err)
	}

	const attempts = 16
	start := make(chan struct{})
	results := make(chan bool, attempts)
	var wg sync.WaitGroup
	for i := 0; i < attempts; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); <-start; results <- st.ConsumeTempTotpCode(user, "123456") }()
	}
	close(start)
	wg.Wait()
	close(results)
	accepted := 0
	for ok := range results {
		if ok {
			accepted++
		}
	}
	if accepted != 1 {
		t.Fatalf("accepted %d concurrent consumptions; want exactly one", accepted)
	}
	if st.ConsumeTempTotpCode(user, "123456") {
		t.Fatal("consumed code accepted again")
	}
	if !st.GetUserTotpResetRequired(user) {
		t.Fatal("consumption cleared the pending factor replacement flag")
	}
	if err := st.SetTempTotpCode(user, "234567"); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCode(user, "123456") || !st.ConsumeTempTotpCode(user, "234567") {
		t.Fatal("replacement code lifecycle failed")
	}
}
