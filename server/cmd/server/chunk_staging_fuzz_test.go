package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// Generate actual CreateTemp artifacts, alongside distinct names that cannot
// be produced by the staging writer. Check filesystem state after both passes.
func FuzzCleanupInterruptedChunkStaging(f *testing.F) {
	f.Add(uint32(0), "unrelated")
	f.Add(uint32(1048575), "000-999.part")
	f.Add(^uint32(0), "")
	f.Fuzz(func(t *testing.T, index uint32, suffix string) {
		// Keep the fixture portable and bounded to a single filename component.
		if len(suffix) > 40 {
			suffix = suffix[:40]
		}
		suffix = fmt.Sprintf("%x", []byte(suffix))
		dir := t.TempDir()
		root := filepath.Join(dir, "uploads")
		if err := os.Mkdir(root, 0700); err != nil {
			t.Fatal(err)
		}
		id := uuid.NewString()
		prefix := fmt.Sprintf(".staging-%s-%d-", id, index)
		tmp, err := os.CreateTemp(root, prefix+"*.part")
		if err != nil {
			t.Fatal(err)
		}
		if err := tmp.Close(); err != nil {
			t.Fatal(err)
		}
		keep := []string{
			prefix + "x" + suffix + ".part", prefix + suffix + ".part.backup",
			".staging-" + strings.ToUpper("abcdefab-1234-5678-90ab-abcdefabcdef") + "-0-123.part",
			".staging-" + id + "--123.part", ".staging-" + id + "-0-.part",
			".staging-" + id + "-0-1-2.part", "unrelated-" + suffix,
		}
		for _, name := range keep {
			if err := os.WriteFile(filepath.Join(root, name), []byte("preserve"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		// A directory matching the staging grammar must never be removed.
		subdir := filepath.Join(root, ".staging-"+uuid.NewString()+"-0-123.part")
		if err := os.Mkdir(subdir, 0700); err != nil {
			t.Fatal(err)
		}
		for pass := 0; pass < 2; pass++ {
			if err := cleanupInterruptedChunkStaging(dir); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(tmp.Name()); !os.IsNotExist(err) {
				t.Fatalf("staging remains: %v", err)
			}
			for _, name := range keep {
				data, err := os.ReadFile(filepath.Join(root, name))
				if err != nil || string(data) != "preserve" {
					t.Fatalf("unrelated file %q changed: %v", name, err)
				}
			}
			if info, err := os.Stat(subdir); err != nil || !info.IsDir() {
				t.Fatalf("matching directory changed: %v", err)
			}
		}
	})
}
