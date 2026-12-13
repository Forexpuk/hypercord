// Command collect-notices collects the original notice files of modules linked
// into the specified Go binaries. It does not interpret licence obligations.
package main

import (
	"bytes"
	"debug/buildinfo"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

type module struct {
	Path, Version, Sum string
}

type download struct {
	Path, Version, Sum, Dir, Error string
}

type notice struct {
	path string
	data []byte
}

func binaryModules(binaries []string) ([]module, error) {
	if len(binaries) == 0 {
		return nil, errors.New("no binaries supplied")
	}
	modules := map[string]module{}
	for _, binary := range binaries {
		info, err := buildinfo.ReadFile(binary)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", binary, err)
		}
		if info.Main.Path != "hypercord/server" {
			return nil, fmt.Errorf("%s: unexpected main module %q", binary, info.Main.Path)
		}
		for _, dep := range info.Deps {
			if dep.Replace != nil || dep.Path == "" || dep.Version == "" || !strings.HasPrefix(dep.Sum, "h1:") {
				return nil, fmt.Errorf("%s: unverified or replaced module %s@%s", binary, dep.Path, dep.Version)
			}
			m := module{dep.Path, dep.Version, dep.Sum}
			key := m.Path + "@" + m.Version
			if prior, ok := modules[key]; ok && prior.Sum != m.Sum {
				return nil, fmt.Errorf("inconsistent checksums for %s", key)
			}
			modules[key] = m
		}
	}
	result := make([]module, 0, len(modules))
	for _, m := range modules {
		result = append(result, m)
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Path != result[j].Path {
			return result[i].Path < result[j].Path
		}
		return result[i].Version < result[j].Version
	})
	return result, nil
}

func downloadModule(m module) (string, error) {
	cmd := exec.Command("go", "mod", "download", "-json", m.Path+"@"+m.Version)
	// Use the cache populated during the build; never fetch a new version.
	cmd.Env = append(os.Environ(), "GOPROXY=off", "GOWORK=off")
	data, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("module cache %s@%s: %w: %s", m.Path, m.Version, err, data)
	}
	var d download
	if err := json.Unmarshal(data, &d); err != nil {
		return "", err
	}
	if d.Error != "" || d.Path != m.Path || d.Version != m.Version || d.Sum != m.Sum || d.Dir == "" {
		return "", fmt.Errorf("module metadata mismatch for %s@%s", m.Path, m.Version)
	}
	return d.Dir, nil
}

func hasStem(name, stem string) bool {
	return name == stem || strings.HasPrefix(name, stem+".") ||
		strings.HasPrefix(name, stem+"-") || strings.HasPrefix(name, stem+"_")
}

func primary(name string) bool {
	for _, stem := range []string{"LICENSE", "LICENCE", "COPYING", "UNLICENSE"} {
		if hasStem(name, stem) {
			return true
		}
	}
	return false
}

func noticeName(name string) bool {
	if primary(name) {
		return true
	}
	for _, stem := range []string{"NOTICE", "COPYRIGHT", "PATENTS", "THIRD_PARTY", "THIRD-PARTY", "THIRDPARTY", "AUTHORS"} {
		if hasStem(name, stem) {
			return true
		}
	}
	return false
}

func collect(dir string) ([]notice, error) {
	var notices []notice
	hasPrimary := false
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if entry.Name() == ".git" {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		parts := strings.Split(filepath.ToSlash(rel), "/")
		inLicenses := false
		for _, part := range parts[:len(parts)-1] {
			if strings.EqualFold(part, "LICENSES") || strings.EqualFold(part, "LICENCES") {
				inLicenses = true
			}
		}
		name := strings.ToUpper(entry.Name())
		if !noticeName(name) && !inLicenses {
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("non-regular notice: %s", rel)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if len(bytes.TrimSpace(data)) == 0 {
			return fmt.Errorf("empty notice: %s", rel)
		}
		if (len(parts) == 1 && primary(name)) ||
			(len(parts) == 2 && inLicenses) {
			hasPrimary = true
		}
		notices = append(notices, notice{filepath.ToSlash(rel), data})
		return nil
	})
	if err != nil {
		return nil, err
	}
	if !hasPrimary {
		return nil, errors.New("no root licence or root LICENSES entry found; manual review required")
	}
	sort.Slice(notices, func(i, j int) bool { return notices[i].path < notices[j].path })
	return notices, nil
}

func generate(binaries []string, resolve func(module) (string, error)) ([]byte, error) {
	modules, err := binaryModules(binaries)
	if err != nil {
		return nil, err
	}
	if len(modules) == 0 {
		return nil, errors.New("no third-party module records found")
	}
	var out bytes.Buffer
	fmt.Fprintln(&out, "HyperCord Go dependency notices")
	fmt.Fprintln(&out, "Collected from the exact module versions recorded in the supplied binaries.")
	fmt.Fprintln(&out, "Third-party terms are independent of the HyperCord project licence. This collection is not legal clearance.")
	for _, m := range modules {
		dir, err := resolve(m)
		if err != nil {
			return nil, err
		}
		notices, err := collect(dir)
		if err != nil {
			return nil, fmt.Errorf("%s@%s: %w", m.Path, m.Version, err)
		}
		fmt.Fprintf(&out, "\n===== MODULE %s@%s (%s) =====\n", m.Path, m.Version, m.Sum)
		for _, n := range notices {
			fmt.Fprintf(&out, "\n----- %s -----\n", n.path)
			out.Write(n.data)
			if !bytes.HasSuffix(n.data, []byte("\n")) {
				out.WriteByte('\n')
			}
		}
	}
	return out.Bytes(), nil
}

func run() error {
	output := flag.String("out", "", "output notice file (parent directory must exist)")
	flag.Parse()
	if *output == "" {
		return errors.New("-out is required")
	}
	data, err := generate(flag.Args(), downloadModule)
	if err != nil {
		return err
	}
	// Do not publish a partial collection on failure.
	file, err := os.CreateTemp(filepath.Dir(*output), ".go-notices-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Chmod(0644); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), *output)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
