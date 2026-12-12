package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func put(t *testing.T, dir, path, text string) {
	t.Helper()
	p := filepath.Join(dir, filepath.FromSlash(path))
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestCollectPreservesOriginalFilesAndNestedNotices(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, "LICENSE", "original licence\r\n")
	put(t, dir, "sub/NOTICE.txt", "nested attribution\n")
	put(t, dir, "LICENSES/MIT.txt", "SPDX text\n")
	put(t, dir, "README.md", "not a notice")
	got, err := collect(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[0].path != "LICENSE" ||
		!bytes.Equal(got[0].data, []byte("original licence\r\n")) ||
		got[1].path != "LICENSES/MIT.txt" || got[2].path != "sub/NOTICE.txt" {
		t.Fatalf("unexpected notices: %+v", got)
	}
}

func TestCollectRequiresPrimaryLicence(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, "sub/NOTICE", "attribution")
	if _, err := collect(dir); err == nil {
		t.Fatal("missing root licence accepted")
	}
	put(t, dir, "LICENSE", " \n")
	if _, err := collect(dir); err == nil {
		t.Fatal("empty licence accepted")
	}
}

func TestCollectRejectsNoticeSymlink(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(target, []byte("outside"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(dir, "LICENSE")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, err := collect(dir); err == nil {
		t.Fatal("notice symlink accepted")
	}
}

func TestBinaryModulesRejectsMissingAndInvalidInput(t *testing.T) {
	if _, err := binaryModules(nil); err == nil {
		t.Fatal("no binaries accepted")
	}
	dir := t.TempDir()
	put(t, dir, "not-a-binary", "invalid")
	if _, err := binaryModules([]string{filepath.Join(dir, "not-a-binary")}); err == nil {
		t.Fatal("invalid binary accepted")
	}
}
