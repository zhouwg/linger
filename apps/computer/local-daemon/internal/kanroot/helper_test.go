package kanroot

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// newStaging builds a helper over a miniature rootfs and a store entry ready to
// place. The store tree is what the unprivileged pipeline would have committed.
func newStaging(t *testing.T, table []Component, component, version string, storeFiles map[string]string) *Helper {
	t.Helper()
	root := t.TempDir()
	h := &Helper{root: root, table: table}
	if component != "" {
		store := h.storePath(component, version)
		for rel, content := range storeFiles {
			path := filepath.Join(store, rel)
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		if len(storeFiles) == 0 {
			if err := os.MkdirAll(store, 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	return h
}

func realTable() []Component { return GeneratedTable }

func component(t *testing.T, name string) Component {
	t.Helper()
	c, err := lookup(realTable(), name)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestPlaceSymlinksStoreEntry(t *testing.T) {
	h := newStaging(t, realTable(), "go", "1.27.4", map[string]string{"bin/go": "x"})
	notes, err := h.Place("go", "1.27.4")
	if err != nil {
		t.Fatal(err)
	}
	root := h.fsPath("/opt/go")
	info, err := os.Lstat(root)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("install root is not a symlink: %v", info.Mode())
	}
	target, err := os.Readlink(root)
	if err != nil {
		t.Fatal(err)
	}
	// A relative symlink keeps the tree movable.
	want := "../var/lib/kan-agent/store/go/1.27.4"
	if target != want {
		t.Fatalf("link target = %q, want %q", target, want)
	}
	if len(notes) == 0 {
		t.Fatal("place returned no notes")
	}
}

func TestPlaceFlipsOverExistingSymlink(t *testing.T) {
	h := newStaging(t, realTable(), "go", "1.27.4", map[string]string{"bin/go": "x"})
	if _, err := h.Place("go", "1.27.4"); err != nil {
		t.Fatal(err)
	}
	store := h.storePath("go", "9.9.9")
	if err := os.MkdirAll(filepath.Join(store, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store, "bin/go"), []byte("y"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("go", "9.9.9"); err != nil {
		t.Fatal(err)
	}
	target, err := os.Readlink(h.fsPath("/opt/go"))
	if err != nil {
		t.Fatal(err)
	}
	if target != "../var/lib/kan-agent/store/go/9.9.9" {
		t.Fatalf("link target = %q, want the 9.9.9 store entry", target)
	}
}

func TestPlaceDisplacesRealTree(t *testing.T) {
	h := newStaging(t, realTable(), "go", "1.27.4", map[string]string{"bin/go": "x"})
	// A real tree left by an image-bake install, read-only like a baked one.
	legacy := h.fsPath("/opt/go")
	if err := os.MkdirAll(filepath.Join(legacy, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "bin/go"), []byte("baked"), 0o444); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(legacy, "bin"), 0o555); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(legacy, 0o555); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("go", "1.27.4"); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("install root still a real tree: %v", info.Mode())
	}
}

func TestPlaceAppliesSymlinkAndFileSteps(t *testing.T) {
	h := newStaging(t, realTable(), "jdk", "21", map[string]string{"bin/java": "x", "bin/javac": "y"})
	if _, err := h.Place("jdk", "21"); err != nil {
		t.Fatal(err)
	}
	java := h.fsPath("/usr/local/bin/java")
	target, err := os.Readlink(java)
	if err != nil {
		t.Fatal(err)
	}
	if target != h.fsPath("/opt/jdk/bin/java") {
		t.Fatalf("system symlink target = %q", target)
	}
	profile, err := os.ReadFile(h.fsPath("/etc/profile.d/jdk.sh"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(profile), "JAVA_HOME") {
		t.Fatalf("profile.d content = %q", profile)
	}
}

func TestPlaceCopyTreeAndDeleteMatching(t *testing.T) {
	h := newStaging(t, realTable(), "libreoffice", "25.2", map[string]string{
		"usr/lib/libreoffice/soffice":                         "bin",
		"usr/share/applications/writer.desktop":               "w",
		"usr/share/applications/libreoffice25.2-draw.desktop": "d",
	})
	// An earlier deploy left the broken menu entries this step prunes.
	pruned := h.fsPath("/usr/share/applications/libreoffice25.2-impress.desktop")
	if err := os.MkdirAll(filepath.Dir(pruned), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pruned, []byte("i"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("libreoffice", "25.2"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(pruned); !os.IsNotExist(err) {
		t.Fatalf("delete_matching left the impress entry behind: %v", err)
	}
	if _, err := os.Lstat(h.fsPath("/usr/share/applications/writer.desktop")); err != nil {
		t.Fatalf("writer entry missing: %v", err)
	}
	if _, err := os.Lstat(h.fsPath("/usr/share/applications/libreoffice25.2-draw.desktop")); !os.IsNotExist(err) {
		t.Fatalf("copied draw entry was not pruned: %v", err)
	}
	if _, err := os.Lstat(h.fsPath("/usr/lib/libreoffice/soffice")); err != nil {
		t.Fatalf("copy_tree payload missing: %v", err)
	}
}

func TestPlaceSkipsHooksOffTheLiveRoot(t *testing.T) {
	h := newStaging(t, realTable(), "firefox", "160.0.1", map[string]string{"firefox": "x"})
	notes, err := h.Place("firefox", "160.0.1")
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(notes, "\n")
	if !strings.Contains(joined, "ldconfig: skipped (not a live root)") {
		t.Fatalf("hook note missing:\n%s", joined)
	}
	conf, err := os.ReadFile(h.fsPath("/etc/ld.so.conf.d/firefox.conf"))
	if err != nil {
		t.Fatal(err)
	}
	if string(conf) != "/opt/firefox\n" {
		t.Fatalf("firefox.conf = %q", conf)
	}
}

func TestPlaceRejectsCallerInput(t *testing.T) {
	h := newStaging(t, realTable(), "go", "1.27.4", map[string]string{"bin/go": "x"})
	for _, tc := range []struct {
		name, version string
	}{
		{"nosuch", "1.27.4"},            // not in the compiled allowlist
		{"go", ""},                      // empty version
		{"go", "/etc"},                  // path separator
		{"go", "../../etc"},             // traversal
		{"go", ".hidden"},               // dot segment
		{"go", strings.Repeat("1", 65)}, // unbounded argv
	} {
		if _, err := h.Place(tc.name, tc.version); err == nil {
			t.Errorf("place %q %q was accepted", tc.name, tc.version)
		}
	}
}

func TestPlaceRequiresRealStoreEntry(t *testing.T) {
	h := newStaging(t, realTable(), "", "", nil)
	if _, err := h.Place("go", "1.27.4"); err == nil || !strings.Contains(err.Error(), "store entry") {
		t.Fatalf("missing store entry: %v", err)
	}

	store := h.storePath("go", "1.27.4")
	if err := os.MkdirAll(filepath.Dir(store), 0o755); err != nil {
		t.Fatal(err)
	}
	elsewhere := h.fsPath("/var/lib/kan-agent/workspace/elsewhere")
	if err := os.MkdirAll(elsewhere, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, store); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("go", "1.27.4"); err == nil || !strings.Contains(err.Error(), "real directory") {
		t.Fatalf("symlink store entry: %v", err)
	}
}

func TestRemoveCleansInstallRootAndFixedConfig(t *testing.T) {
	h := newStaging(t, realTable(), "firefox", "160.0.1", map[string]string{"firefox": "x"})
	if _, err := h.Place("firefox", "160.0.1"); err != nil {
		t.Fatal(err)
	}
	notes, err := h.Remove("firefox")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(h.fsPath("/opt/firefox")); !os.IsNotExist(err) {
		t.Fatalf("install root still there: %v", err)
	}
	if _, err := os.Lstat(h.fsPath("/etc/ld.so.conf.d/firefox.conf")); !os.IsNotExist(err) {
		t.Fatalf("system config still there: %v", err)
	}
	if !strings.Contains(strings.Join(notes, "\n"), "install root removed") {
		t.Fatalf("notes missing the removal:\n%s", notes)
	}
}

func TestRemoveKeepsUnownedLinks(t *testing.T) {
	h := newStaging(t, realTable(), "mimocode", "1.0", map[string]string{"bin/mimo": "x"})
	if _, err := h.Place("mimocode", "1.0"); err != nil {
		t.Fatal(err)
	}
	unowned := h.fsPath("/usr/local/bin/other")
	if err := os.Symlink("/usr/bin/other", unowned); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Remove("mimocode"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(h.fsPath("/usr/local/bin/mimo")); !os.IsNotExist(err) {
		t.Fatalf("owned link still there: %v", err)
	}
	if _, err := os.Lstat(unowned); err != nil {
		t.Fatalf("unowned link was deleted: %v", err)
	}
}

func TestRemoveLeavesCopyTreePayload(t *testing.T) {
	h := newStaging(t, realTable(), "libreoffice", "25.2", map[string]string{
		"usr/lib/libreoffice/soffice": "bin",
	})
	if _, err := h.Place("libreoffice", "25.2"); err != nil {
		t.Fatal(err)
	}
	notes, err := h.Remove("libreoffice")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(h.fsPath("/usr/lib/libreoffice/soffice")); err != nil {
		t.Fatalf("copy_tree payload should stay (it is not enumerated from the store): %v", err)
	}
	if !strings.Contains(strings.Join(notes, "\n"), "left in place") {
		t.Fatalf("notes should say the copy_tree payload stayed:\n%s", notes)
	}
}

func TestRollbackFlipsBack(t *testing.T) {
	h := newStaging(t, realTable(), "go", "1.27.4", map[string]string{"bin/go": "x"})
	store := h.storePath("go", "1.27.3")
	if err := os.MkdirAll(store, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("go", "1.27.4"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("go", "1.27.3"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Rollback("go", "1.27.4"); err != nil {
		t.Fatal(err)
	}
	target, err := os.Readlink(h.fsPath("/opt/go"))
	if err != nil {
		t.Fatal(err)
	}
	if target != "../var/lib/kan-agent/store/go/1.27.4" {
		t.Fatalf("link target = %q, want the 1.27.4 store entry", target)
	}
}

// TestMaliciousTableCannotAimRoot is the confused-deputy boundary: even a table
// carrying out-of-bounds targets must not get root to write or delete them.
// Targets under /etc, /usr and /opt are the reviewed table's authority; these
// are the shapes the bounds layer must refuse on its own.
func TestMaliciousTableCannotAimRoot(t *testing.T) {
	malicious := []Component{{
		Name:        "evil",
		InstallRoot: "/opt/evil",
		System: []Step{
			FileStep{Path: "/boot/evil", Content: "x"},
			FileStep{Path: "/home/user/evil", Content: "x"},
			FileStep{Path: "/var/evil", Content: "x"},
			FileStep{Path: "/opt/other/evil", Content: "x"}, // /opt, but not this root
			SymlinkStep{From: "bin/evil", To: "/usr/local/bin/evil"},
			DeleteMatchingStep{Dir: "/etc", Patterns: []string{"*"}},
		},
	}}
	h := newStaging(t, malicious, "evil", "1", map[string]string{"bin/evil": "x"})

	if _, err := h.Place("evil", "1"); err == nil {
		t.Fatal("place with an out-of-bounds table was accepted")
	}

	// Each offender fails on its own, before the filesystem sees it.
	for _, tc := range []struct {
		label string
		step  Step
	}{
		{"boot file", FileStep{Path: "/boot/evil", Content: "x"}},
		{"home file", FileStep{Path: "/home/user/evil", Content: "x"}},
		{"var file", FileStep{Path: "/var/evil", Content: "x"}},
		{"root file", FileStep{Path: "/root/evil", Content: "x"}},
		{"foreign /opt file", FileStep{Path: "/opt/other/evil", Content: "x"}},
		{"foreign /opt symlink", SymlinkStep{From: "bin/evil", To: "/opt/other/evil"}},
		{"home symlink", SymlinkStep{From: "bin/evil", To: "/home/user/evil"}},
		{"delete outside /usr/share", DeleteMatchingStep{Dir: "/etc", Patterns: []string{"*"}}},
		{"copy_tree to /boot", CopyTreeStep{From: "usr", To: "/boot"}},
	} {
		installRoot := h.fsPath("/opt/evil")
		if _, err := h.applyStep(malicious[0], tc.step, installRoot); err == nil {
			t.Errorf("%s was accepted", tc.label)
		}
	}

	if _, err := h.Remove("evil"); err == nil {
		t.Fatal("remove with an out-of-bounds table was accepted")
	}
}
