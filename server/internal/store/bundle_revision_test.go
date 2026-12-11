package store

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
)

func seedBundleRevisionUser(t *testing.T, st *Store, userID, username string, version int) {
	t.Helper()
	if err := st.CreateUserByAdmin(10, User{
		UserID:         userID,
		Username:       username,
		Role:           "member",
		Permissions:    DefaultUserPermissions("member"),
		KdfSalt:        "salt-" + username,
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		BundleVersion:  2,
		EncKeyBundle:   `{"v":1,"initial":true}`,
	}, Device{
		DeviceID: "dev-" + userID,
		UserID:   userID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	if version != 2 {
		if _, err := st.DB.Exec(`UPDATE users SET bundle_version = ? WHERE user_id = ?`, version, userID); err != nil {
			t.Fatal(err)
		}
	}
}

func TestUpdateUserBundleVersionWithRevisionCAS(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	seedBundleRevisionUser(t, st, "u-v2", "alice-v2", 2)
	u, err := st.GetUserByID("u-v2")
	if err != nil {
		t.Fatal(err)
	}
	if u.BundleRevision != 1 {
		t.Fatalf("initial BundleRevision = %d, want 1", u.BundleRevision)
	}

	exp1 := int64(1)
	newRev, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":2,"step":"first"}`, 2, "", &exp1)
	if err != nil || newRev != 2 {
		t.Fatalf("first CAS update failed: rev=%d err=%v", newRev, err)
	}

	// Competing write using stale expected revision 1 MUST fail with ErrConflict and leave first write intact.
	curRev, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":2,"step":"stale"}`, 2, "", &exp1)
	if !errors.Is(err, ErrConflict) || curRev != 2 {
		t.Fatalf("stale CAS write: rev=%d err=%v, want ErrConflict & rev=2", curRev, err)
	}
	afterStale, err := st.GetUserByID("u-v2")
	if err != nil {
		t.Fatal(err)
	}
	if afterStale.EncKeyBundle != `{"v":2,"step":"first"}` || afterStale.BundleRevision != 2 {
		t.Fatalf("stale write mutated bundle: %q rev=%d", afterStale.EncKeyBundle, afterStale.BundleRevision)
	}

	// v2 -> v1 downgrade MUST fail even when expected revision matches.
	exp2 := int64(2)
	if _, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":1,"downgrade":true}`, 1, "", &exp2); !errors.Is(err, ErrConflict) {
		t.Fatalf("v2->v1 downgrade returned %v, want ErrConflict", err)
	}

	// Concurrent race: 8 goroutines expecting revision 2 -> exactly 1 wins.
	const workers = 8
	start := make(chan struct{})
	var wins atomic.Int32
	var conflicts atomic.Int32
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		idx := i
		go func() {
			defer wg.Done()
			<-start
			rev, err := st.UpdateUserBundleVersionWithRevision("u-v2", fmt.Sprintf(`{"v":2,"winner":%d}`, idx), 2, "", &exp2)
			if err == nil && rev == 3 {
				wins.Add(1)
			} else if errors.Is(err, ErrConflict) {
				conflicts.Add(1)
			} else {
				t.Errorf("unexpected race outcome: rev=%d err=%v", rev, err)
			}
		}()
	}
	close(start)
	wg.Wait()
	if wins.Load() != 1 || conflicts.Load() != workers-1 {
		t.Fatalf("race wins=%d conflicts=%d, want 1 win and %d conflicts", wins.Load(), conflicts.Load(), workers-1)
	}

	// One-way v1 -> v2 migration with matching expectedRevision advances revision.
	seedBundleRevisionUser(t, st, "u-v1", "alice-v1", 1)
	revV1, err := st.UpdateUserBundleVersionWithRevision("u-v1", `{"v":2,"migrated":true}`, 2, "MDEyMzQ1Njc4OWFiY2RlZg", &exp1)
	if err != nil || revV1 != 2 {
		t.Fatalf("v1->v2 migration CAS failed: rev=%d err=%v", revV1, err)
	}
	migrated, err := st.GetUserByID("u-v1")
	if err != nil {
		t.Fatal(err)
	}
	if migrated.BundleVersion != 2 || migrated.BundleRevision != 2 {
		t.Fatalf("unexpected migrated state: ver=%d rev=%d", migrated.BundleVersion, migrated.BundleRevision)
	}
}
