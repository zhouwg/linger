package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/simplexai-labs/linger/apps/computer/local-daemon/internal/kanroot"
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
	var stdout, stderr bytes.Buffer
	if code := run([]string{"remove", "go"}, 1000, kanroot.New(""), &stdout, &stderr); code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "must run as root") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}

func TestRunPlacesThroughTheHelper(t *testing.T) {
	root := t.TempDir()
	helper := kanroot.New(root)
	store := filepath.Join(root, "var", "lib", "kan-agent", "store", "go", "1.27.4")
	if err := os.MkdirAll(filepath.Join(store, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store, "bin", "go"), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}

	var stdout, stderr bytes.Buffer
	if code := run([]string{"place", "go", "1.27.4"}, 0, helper, &stdout, &stderr); code != 0 {
		t.Fatalf("exit code = %d, stderr = %q", code, stderr.String())
	}
	if !strings.HasSuffix(strings.TrimSpace(stdout.String()), "ok") {
		t.Fatalf("stdout = %q", stdout.String())
	}
	target, err := os.Readlink(filepath.Join(root, "opt", "go"))
	if err != nil {
		t.Fatal(err)
	}
	if target != "../var/lib/kan-agent/store/go/1.27.4" {
		t.Fatalf("link target = %q", target)
	}
}

func TestRunReportsHelperFailures(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run([]string{"place", "nosuch", "1"}, 0, kanroot.New(t.TempDir()), &stdout, &stderr); code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "kan-root-helper:") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}
