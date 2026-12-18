package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseEnforcesTheFixedSubcommandSet(t *testing.T) {
	for _, args := range [][]string{
		{},
		{"place"},
		{"place", "go"},
		{"place", "go", "1.27.4", "extra"},
		{"rollback"},
		{"rollback", "go"},
		{"remove"},
		{"remove", "go", "1"},
		{"exec", "go", "1"},
		{"--help"},
	} {
		var stderr bytes.Buffer
		if _, _, ok := parse(args, &stderr); ok {
			t.Errorf("parse(%q) was accepted", args)
		}
		if !strings.Contains(stderr.String(), "usage:") {
			t.Errorf("parse(%q) printed no usage", args)
		}
	}
	for _, args := range [][]string{
		{"place", "go", "1.27.4"},
		{"rollback", "go", "1.27.4"},
		{"remove", "go"},
	} {
		var stderr bytes.Buffer
		verb, rest, ok := parse(args, &stderr)
		if !ok || verb != args[0] || len(rest) != len(args)-1 {
			t.Errorf("parse(%q) = %q %q", args, verb, rest)
		}
	}
}

func TestRunRefusesToActAsAnyoneButRoot(t *testing.T) {
	t.Setenv(stagingEnv, "")
	var stdout, stderr bytes.Buffer
	if code := run([]string{"remove", "go"}, 1000, &stdout, &stderr); code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "must run as root") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}

func TestRunPlacesThroughTheHelper(t *testing.T) {
	root := t.TempDir()
	t.Setenv(stagingEnv, root)
	store := filepath.Join(root, "var", "lib", "kan-agent", "store", "go", "1.27.4")
	if err := os.MkdirAll(filepath.Join(store, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store, "bin", "go"), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}

	var stdout, stderr bytes.Buffer
	if code := run([]string{"place", "go", "1.27.4"}, 1000, &stdout, &stderr); code != 0 {
		t.Fatalf("exit code = %d, stderr = %q", code, stderr.String())
	}
	if !strings.HasSuffix(strings.TrimSpace(stdout.String()), "ok") {
		t.Fatalf("stdout = %q", stdout.String())
	}
	if !strings.Contains(stdout.String(), "staging root:") {
		t.Fatalf("stdout should name the staging root: %q", stdout.String())
	}
	target, err := os.Readlink(filepath.Join(root, "opt", "go"))
	if err != nil {
		t.Fatal(err)
	}
	if target != "../var/lib/kan-agent/store/go/1.27.4" {
		t.Fatalf("link target = %q", target)
	}
}

// A privileged run ignores the staging variable entirely: no environment value
// may redirect what root writes, so the helper lands on the live paths (and
// fails there early, because this test machine has no store entry).
func TestRunPrivilegedIgnoresTheStagingRoot(t *testing.T) {
	t.Setenv(stagingEnv, t.TempDir())
	var stdout, stderr bytes.Buffer
	// A version no live store can hold, so the helper fails on the live path
	// long before it would write anything.
	if code := run([]string{"place", "go", "no-such-version-12345"}, 0, &stdout, &stderr); code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "/var/lib/kan-agent/store/go/no-such-version-12345") {
		t.Fatalf("expected the live store path in the error, got %q", stderr.String())
	}
	if strings.Contains(stderr.String(), t.TempDir()) {
		t.Fatalf("a privileged run must not use the staging root: %q", stderr.String())
	}
}

func TestRunReportsHelperFailures(t *testing.T) {
	t.Setenv(stagingEnv, t.TempDir())
	var stdout, stderr bytes.Buffer
	if code := run([]string{"place", "nosuch", "1"}, 1000, &stdout, &stderr); code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "kan-root-helper:") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}
