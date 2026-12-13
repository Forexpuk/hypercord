package main

import (
	"archive/zip"
	"bytes"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Exercise real cross-compiled binaries and a real Go module cache, entirely
// offline. The synthetic dependency is published to a temporary file proxy.
func TestCollectNoticesFromBuiltBinaries(t *testing.T) {
	dir := t.TempDir()
	proxy := filepath.Join(dir, "proxy")
	app := filepath.Join(dir, "app")
	cache := filepath.Join(dir, "cache")
	const modulePath = "example.test/fixture"
	const version = "v1.0.0"
	const mod = "module example.test/fixture\n\ngo 1.23.0\n"
	base := filepath.Join(proxy, filepath.FromSlash(modulePath), "@v")
	put(t, base, version+".mod", mod)
	put(t, base, version+".info", "{\"Version\":\"v1.0.0\",\"Time\":\"2024-01-01T00:00:00Z\"}")
	put(t, base, "list", version+"\n")
	z, err := os.Create(filepath.Join(base, version+".zip"))
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(z)
	for _, f := range []struct{ name, data string }{
		{"go.mod", mod},
		{"fixture.go", "package fixture\nfunc Value() string { return \"fixture\" }\n"},
		{"LICENSE", "Original fixture license\n"},
		{"nested/NOTICE", "Nested attribution\n"},
	} {
		w, err := zw.Create(modulePath + "@" + version + "/" + f.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(f.data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	put(t, app, "go.mod", "module hypercord/server\n\ngo 1.23.0\n\nrequire "+modulePath+" "+version+"\n")
	put(t, app, "main.go", "package main\nimport (\"fmt\"; \"example.test/fixture\")\nfunc main(){fmt.Println(fixture.Value())}\n")

	old, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(app); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(old); err != nil {
			t.Error(err)
		}
	})
	proxyPath := filepath.ToSlash(proxy)
	if runtime.GOOS == "windows" && !strings.HasPrefix(proxyPath, "/") {
		proxyPath = "/" + proxyPath
	}
	u := url.URL{Scheme: "file", Path: proxyPath}
	for _, kv := range [][2]string{
		{"GOPROXY", u.String()}, {"GONOSUMDB", modulePath},
		{"GONOPROXY", "none"}, {"GOPRIVATE", ""}, {"GOMODCACHE", cache},
		{"GOWORK", "off"}, {"GOFLAGS", ""}, {"GO111MODULE", "on"},
		{"GOTOOLCHAIN", "local"},
	} {
		t.Setenv(kv[0], kv[1])
	}
	goCmd := func(env []string, args ...string) {
		t.Helper()
		cmd := exec.Command("go", args...)
		cmd.Env = append(os.Environ(), env...)
		if data, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("go %v: %v\n%s", args, err, data)
		}
	}
	// Go extracts module directories read-only by default. Keep that real
	// cache behavior during the test, then let Go clean only the private
	// fixture cache before testing removes its temporary directory.
	t.Cleanup(func() {
		cmd := exec.Command("go", "clean", "-modcache")
		cmd.Dir = app
		cmd.Env = append(os.Environ(), "GOMODCACHE="+cache, "GOPROXY=off", "GOTOOLCHAIN=local")
		if data, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("clean fixture module cache: %v\n%s", err, data)
		}
	})
	goCmd(nil, "mod", "tidy")
	var bins []string
	for _, target := range [][2]string{
		{"linux", "amd64"}, {"windows", "amd64"}, {"darwin", "arm64"},
	} {
		bin := filepath.Join(dir, target[0]+"-"+target[1])
		if target[0] == "windows" {
			bin += ".exe"
		}
		goCmd([]string{"CGO_ENABLED=0", "GOOS=" + target[0], "GOARCH=" + target[1]},
			"build", "-trimpath", "-o", bin, ".")
		bins = append(bins, bin)
	}
	// The production collector itself also forces GOPROXY=off.
	t.Setenv("GOPROXY", "off")
	first, err := generate(bins, downloadModule)
	if err != nil {
		t.Fatal(err)
	}
	second, err := generate([]string{bins[2], bins[0], bins[1], bins[0]}, downloadModule)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first, second) || bytes.Count(first, []byte("===== MODULE ")) != 1 {
		t.Fatal("duplicate module or nondeterministic notices")
	}
	for _, want := range []string{
		"example.test/fixture@v1.0.0 (h1:",
		"Original fixture license\n",
		"Nested attribution\n",
	} {
		if !bytes.Contains(first, []byte(want)) {
			t.Fatalf("missing original notice %q", want)
		}
	}
	moduleDir := filepath.Join(cache, filepath.FromSlash(modulePath+"@"+version))
	if err := os.Chmod(moduleDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(moduleDir, "LICENSE"), filepath.Join(dir, "removed-license")); err != nil {
		t.Fatal(err)
	}
	if data, err := generate(bins, downloadModule); err == nil || data != nil {
		t.Fatal("missing licence accepted or partial result returned")
	}
}
