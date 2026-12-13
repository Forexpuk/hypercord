package store

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func currentBundleRevisionGeneration(t *testing.T, st *Store) string {
	t.Helper()
	generation, err := st.GetBundleRevisionGeneration()
	if err != nil || len(generation) != 32 {
		t.Fatalf("read bundle revision generation: %q %v", generation, err)
	}
	return generation
}

func seedBundleRevisionUser(t *testing.T, st *Store, userID, username string, version int) {
	t.Helper()
	user := User{
		UserID:         userID,
		Username:       username,
		Role:           "member",
		Permissions:    DefaultUserPermissions("member"),
		KdfSalt:        "salt-" + username,
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		BundleVersion:  version,
		EncKeyBundle:   `{"v":1,"initial":true}`,
	}
	device := Device{DeviceID: "dev-" + userID, UserID: userID}
	var err error
	if version == 2 {
		err = st.CreateUserByAdmin(10, user, device, nil)
	} else {
		err = st.CreateUserAndDevice(user, device, nil)
	}
	if err != nil {
		t.Fatal(err)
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
	// Existing clients may omit the revision. The new server serializes that write
	// against the current database revision and advances the counter, while only
	// revision-aware callers receive stale-snapshot protection.
	legacyRevision, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":2,"revisionless":true}`, 2, "", nil, currentBundleRevisionGeneration(t, st))
	if err != nil || legacyRevision != 2 {
		t.Fatalf("revisionless compatibility update revision=%d err=%v, want success at revision 2", legacyRevision, err)
	}
	if err := st.UpdateUserBundleVersion("u-v2", `{"v":2,"legacy-wrapper":true}`, 2, ""); err != nil {
		t.Fatalf("revisionless compatibility wrapper returned %v, want success", err)
	}

	exp1 := int64(1)
	if revision, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":2,"stale-after-legacy":true}`, 2, "", &exp1, currentBundleRevisionGeneration(t, st)); !errors.Is(err, ErrConflict) || revision != 3 {
		t.Fatalf("stale CAS after legacy write revision=%d err=%v, want ErrConflict at revision 3", revision, err)
	}
	exp3 := int64(3)
	newRev, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":2,"step":"first"}`, 2, "", &exp3, currentBundleRevisionGeneration(t, st))
	if err != nil || newRev != 4 {
		t.Fatalf("first CAS update failed: rev=%d err=%v", newRev, err)
	}

	var pendingPermits int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM bundle_revision_write_authorizations WHERE user_id = ?`, "u-v2").Scan(&pendingPermits); err != nil || pendingPermits != 0 {
		t.Fatalf("successful CAS left %d authorization permits, err=%v", pendingPermits, err)
	}

	// Competing write using stale expected revision 3 MUST fail with ErrConflict and leave first write intact.
	curRev, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":2,"step":"stale"}`, 2, "", &exp3, currentBundleRevisionGeneration(t, st))
	if !errors.Is(err, ErrConflict) || curRev != 4 {
		t.Fatalf("stale CAS write: rev=%d err=%v, want ErrConflict & rev=4", curRev, err)
	}
	afterStale, err := st.GetUserByID("u-v2")
	if err != nil {
		t.Fatal(err)
	}
	if afterStale.EncKeyBundle != `{"v":2,"step":"first"}` || afterStale.BundleRevision != 4 {
		t.Fatalf("stale write mutated bundle: %q rev=%d", afterStale.EncKeyBundle, afterStale.BundleRevision)
	}

	// v2 -> v1 downgrade MUST fail even when expected revision matches.
	exp4 := int64(4)
	if _, err := st.UpdateUserBundleVersionWithRevision("u-v2", `{"v":1,"downgrade":true}`, 1, "", &exp4, currentBundleRevisionGeneration(t, st)); !errors.Is(err, ErrConflict) {
		t.Fatalf("v2->v1 downgrade returned %v, want ErrConflict", err)
	}

	// Concurrent race: 8 goroutines expecting revision 4 -> exactly 1 wins.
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
			rev, err := st.UpdateUserBundleVersionWithRevision("u-v2", fmt.Sprintf(`{"v":2,"winner":%d}`, idx), 2, "", &exp4, currentBundleRevisionGeneration(t, st))
			if err == nil && rev == 5 {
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
	expV1 := int64(1)
	revV1, err := st.UpdateUserBundleVersionWithRevision("u-v1", `{"v":2,"migrated":true}`, 2, "MDEyMzQ1Njc4OWFiY2RlZg", &expV1, currentBundleRevisionGeneration(t, st))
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

func TestRevisionlessBundleWritersSerializeAndAdvanceRevision(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedBundleRevisionUser(t, st, "u-legacy-race", "alice-legacy-race", 2)

	const workers = 8
	start := make(chan struct{})
	revisions := make(chan int64, workers)
	errorsCh := make(chan error, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		idx := i
		go func() {
			defer wg.Done()
			<-start
			revision, err := st.UpdateUserBundleVersionWithRevision(
				"u-legacy-race", fmt.Sprintf(`{"v":2,"legacy_writer":%d}`, idx), 2, "", nil, currentBundleRevisionGeneration(t, st),
			)
			if err != nil {
				errorsCh <- err
				return
			}
			revisions <- revision
		}()
	}
	close(start)
	wg.Wait()
	close(revisions)
	close(errorsCh)
	for err := range errorsCh {
		t.Errorf("serialized legacy write failed: %v", err)
	}
	seen := make(map[int64]bool, workers)
	for revision := range revisions {
		if revision < 2 || revision > workers+1 || seen[revision] {
			t.Errorf("legacy write returned duplicate or out-of-range revision %d", revision)
		}
		seen[revision] = true
	}
	if len(seen) != workers {
		t.Fatalf("legacy writes committed %d unique revisions, want %d", len(seen), workers)
	}
	user, err := st.GetUserByID("u-legacy-race")
	if err != nil {
		t.Fatal(err)
	}
	if user.BundleRevision != workers+1 {
		t.Fatalf("legacy writes left revision %d, want %d", user.BundleRevision, workers+1)
	}
	var pending int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM bundle_revision_write_authorizations`).Scan(&pending); err != nil || pending != 0 {
		t.Fatalf("legacy writes left %d authorization permits, err=%v", pending, err)
	}
}

func TestBundleRevisionWriteGuardBlocksLegacyWritersAndReinstallInvalidatesSnapshots(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedBundleRevisionUser(t, st, "u-guard", "alice-guard", 2)

	initial, err := st.GetUserByID("u-guard")
	if err != nil {
		t.Fatal(err)
	}
	legacyWrite := `{"v":2,"legacy":true}`
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ? WHERE user_id = ?`, legacyWrite, "u-guard"); err == nil {
		t.Fatal("database guard accepted a revisionless legacy bundle write")
	}
	// The previous application image incremented bundle_revision but did not
	// validate expected_bundle_revision. It must also fail without a CAS permit.
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ?, bundle_revision = bundle_revision + 1 WHERE user_id = ?`, legacyWrite, "u-guard"); err == nil {
		t.Fatal("database guard accepted a stale legacy writer that incremented the revision")
	}
	afterBlocked, err := st.GetUserByID("u-guard")
	if err != nil {
		t.Fatal(err)
	}
	if afterBlocked.EncKeyBundle != initial.EncKeyBundle || afterBlocked.BundleRevision != initial.BundleRevision {
		t.Fatalf("blocked legacy write changed bundle/revision: %q rev=%d", afterBlocked.EncKeyBundle, afterBlocked.BundleRevision)
	}

	expected := int64(1)
	if revision, err := st.UpdateUserBundleVersionWithRevision("u-guard", `{"v":2,"new-image":true}`, 2, "", &expected, currentBundleRevisionGeneration(t, st)); err != nil || revision != 2 {
		t.Fatalf("new-image CAS update revision=%d err=%v, want 2", revision, err)
	}

	// Simulate a rollback to an older image on a volume whose guard was removed
	// by an older/partial restore. The old writer changes the bundle without
	// advancing its revision. Re-running migrations must detect the incomplete
	// guard and invalidate all snapshots before CAS is enabled again.
	if _, err := st.DB.Exec(`DROP TRIGGER users_bundle_revision_write_guard`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`CREATE TRIGGER users_bundle_revision_write_guard BEFORE UPDATE OF enc_key_bundle ON users BEGIN SELECT 1; END`); err != nil {
		t.Fatal(err)
	}
	legacyDuringRollback := `{"v":2,"old-image-write":true}`
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ? WHERE user_id = ?`, legacyDuringRollback, "u-guard"); err != nil {
		t.Fatalf("simulate legacy writer with incomplete guard: %v", err)
	}
	if err := st.migrate(); err != nil {
		t.Fatalf("reinstall revision guard: %v", err)
	}
	afterReinstall, err := st.GetUserByID("u-guard")
	if err != nil {
		t.Fatal(err)
	}
	if afterReinstall.EncKeyBundle != legacyDuringRollback || afterReinstall.BundleRevision != 3 {
		t.Fatalf("guard reinstall did not preserve data and invalidate snapshots: %q rev=%d", afterReinstall.EncKeyBundle, afterReinstall.BundleRevision)
	}
	staleExpected := int64(2)
	if revision, err := st.UpdateUserBundleVersionWithRevision("u-guard", `{"v":2,"stale-client":true}`, 2, "", &staleExpected, currentBundleRevisionGeneration(t, st)); !errors.Is(err, ErrConflict) || revision != 3 {
		t.Fatalf("pre-rollback snapshot accepted after guard reinstall: revision=%d err=%v", revision, err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ? WHERE user_id = ?`, legacyWrite, "u-guard"); err == nil {
		t.Fatal("reinstalled database guard accepted a legacy rollback writer")
	}
	if _, err := st.DB.Exec(`UPDATE users SET pqc_kem_pubkey = ?, enc_key_bundle = ? WHERE user_id = ?`, []byte{1, 2, 3}, legacyWrite, "u-guard"); err == nil {
		t.Fatal("reinstalled database guard accepted a legacy PQC enrollment without revision advancement")
	}

	if _, err := st.DB.Exec(`UPDATE users SET bundle_revision = bundle_revision - 1 WHERE user_id = ?`, "u-guard"); err == nil {
		t.Fatal("database guard accepted a bundle revision rollback")
	}

	// Database restore must invalidate snapshots and clear any transaction-scoped
	// authorization residue even when the trigger itself is present.
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation) VALUES (?, ?, ?)`, "u-guard", 4, currentBundleRevisionGeneration(t, st)); err != nil {
		t.Fatal(err)
	}
	if err := st.InvalidateBundleRevisionsAfterRestore(); err != nil {
		t.Fatal(err)
	}
	var pendingAuthorizations int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM bundle_revision_write_authorizations`).Scan(&pendingAuthorizations); err != nil {
		t.Fatal(err)
	}
	if pendingAuthorizations != 0 {
		t.Fatalf("restore left %d pending bundle revision authorizations", pendingAuthorizations)
	}
	afterRestore, err := st.GetUserByID("u-guard")
	if err != nil {
		t.Fatal(err)
	}
	if afterRestore.BundleRevision != 4 {
		t.Fatalf("restore invalidation revision=%d, want 4", afterRestore.BundleRevision)
	}
	if afterRestore.BundleRevisionGeneration == afterReinstall.BundleRevisionGeneration || len(afterRestore.BundleRevisionGeneration) != 32 {
		t.Fatal("restore did not rotate the bundle revision generation")
	}
	postRestoreRevision := afterRestore.BundleRevision
	if revision, err := st.UpdateUserBundleVersionWithRevision("u-guard", `{"v":2,"pre-restore-generation":true}`, 2, "", &postRestoreRevision, afterReinstall.BundleRevisionGeneration); !errors.Is(err, ErrConflict) || revision != afterRestore.BundleRevision {
		t.Fatalf("pre-restore generation accepted after restore: revision=%d err=%v", revision, err)
	}
}

func TestBundleRevisionWriteGuardRepairsMalformedAuthorizationTable(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedBundleRevisionUser(t, st, "u-table-guard", "alice-table-guard", 2)

	before, err := st.GetUserByID("u-table-guard")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`DROP TRIGGER users_bundle_revision_write_guard`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`DROP TRIGGER users_bundle_revision_write_authorization_cleanup`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`DROP TABLE bundle_revision_write_authorizations`); err != nil {
		t.Fatal(err)
	}
	// Keep the expected trigger SQL but deliberately weaken the same-named table:
	// no PK, FK, NOT NULL or positive-revision CHECK.
	if _, err := st.DB.Exec(`CREATE TABLE bundle_revision_write_authorizations (user_id TEXT, expected_revision INTEGER)`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(bundleRevisionWriteGuardSQL); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(bundleRevisionWriteAuthorizationCleanupSQL); err != nil {
		t.Fatal(err)
	}

	if err := st.migrate(); err != nil {
		t.Fatalf("repair malformed authorization table and reinstall guards: %v", err)
	}
	after, err := st.GetUserByID("u-table-guard")
	if err != nil {
		t.Fatal(err)
	}
	if after.BundleRevision != before.BundleRevision+1 {
		t.Fatalf("malformed authorization table repair revision=%d, want %d", after.BundleRevision, before.BundleRevision+1)
	}
	generation := currentBundleRevisionGeneration(t, st)
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision) VALUES (?, ?)`, "u-table-guard", after.BundleRevision); err == nil {
		t.Fatal("repaired authorization table accepted a legacy permit without a restore generation")
	}
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation) VALUES (?, ?, ?)`, "u-table-guard", 0, generation); err == nil {
		t.Fatal("repaired authorization table accepted a non-positive expected revision")
	}
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation) VALUES (?, ?, ?), (?, ?, ?)`, "u-table-guard", after.BundleRevision, generation, "u-table-guard", after.BundleRevision, generation); err == nil {
		t.Fatal("repaired authorization table accepted duplicate per-user CAS permits")
	}
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation) VALUES (?, ?, ?)`, "missing-user", 1, generation); err == nil {
		t.Fatal("repaired authorization table accepted a permit for a missing user")
	}
	staleGeneration := strings.Repeat("0", 32)
	if staleGeneration == generation {
		staleGeneration = strings.Repeat("1", 32)
	}
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation) VALUES (?, ?, ?)`, "u-table-guard", after.BundleRevision, staleGeneration); err != nil {
		t.Fatalf("insert stale-generation permit fixture: %v", err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ?, bundle_revision = bundle_revision + 1 WHERE user_id = ?`, `{"v":2,"stale-generation":true}`, "u-table-guard"); err == nil {
		t.Fatal("database trigger accepted a permit from a previous restore generation")
	}
	if _, err := st.DB.Exec(`DELETE FROM bundle_revision_write_authorizations WHERE user_id = ?`, "u-table-guard"); err != nil {
		t.Fatal(err)
	}
}

func TestBundleRevisionWriteGuardInvalidatesSnapshotsWhenAuthorizationResidueExists(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedBundleRevisionUser(t, st, "u-residue", "alice-residue", 2)

	before, err := st.GetUserByID("u-residue")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation) VALUES (?, ?, ?)`, "u-residue", before.BundleRevision, currentBundleRevisionGeneration(t, st)); err != nil {
		t.Fatal(err)
	}

	if err := st.migrate(); err != nil {
		t.Fatalf("startup must repair persisted one-shot authorization residue: %v", err)
	}
	after, err := st.GetUserByID("u-residue")
	if err != nil {
		t.Fatal(err)
	}
	if after.BundleRevision != before.BundleRevision+1 {
		t.Fatalf("startup did not invalidate snapshots after authorization residue: before=%d after=%d", before.BundleRevision, after.BundleRevision)
	}
	var pending int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM bundle_revision_write_authorizations`).Scan(&pending); err != nil || pending != 0 {
		t.Fatalf("startup left %d pending authorizations, err=%v", pending, err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ?, bundle_revision = bundle_revision + 1 WHERE user_id = ?`, `{"v":2,"legacy":true}`, "u-residue"); err == nil {
		t.Fatal("repaired database accepted an unauthorized legacy bundle write")
	}
}

func TestBundleRevisionWriteGuardRepairsMalformedRestoreGeneration(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	seedBundleRevisionUser(t, st, "u-generation-repair", "generation-repair", 2)
	before, err := st.GetUserByID("u-generation-repair")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE server_meta SET value = 'not-a-generation' WHERE name = 'bundle_revision_generation'`); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	after, err := reopened.GetUserByID("u-generation-repair")
	if err != nil {
		t.Fatal(err)
	}
	if !isValidBundleRevisionGeneration(after.BundleRevisionGeneration) || after.BundleRevisionGeneration == "not-a-generation" {
		t.Fatalf("startup did not repair malformed restore generation: %q", after.BundleRevisionGeneration)
	}
	if after.BundleRevision != before.BundleRevision+1 {
		t.Fatalf("startup did not invalidate revisions after generation repair: before=%d after=%d", before.BundleRevision, after.BundleRevision)
	}
}
