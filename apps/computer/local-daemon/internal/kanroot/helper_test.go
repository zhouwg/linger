package kanroot

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// wipe removes a staging tree whose shelved copies may still carry read-only
// modes from their image-bake origins.
func wipe(t *testing.T, root string) {
	t.Helper()
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, entry := range entries {
		path := filepath.Join(root, entry.Name())
		if entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		if entry.IsDir() {
			wipe(t, path)
			continue
		}
		_ = os.Chmod(path, 0o600)
	}
	_ = os.Chmod(root, 0o700)
	_ = os.RemoveAll(root)
}

// newStaging builds a helper over a miniature rootfs and a store entry ready to
// place. The store tree is what the unprivileged pipeline would have committed.
func newStaging(t *testing.T, table []Component, component, version string, storeFiles map[string]string) *Helper {
	t.Helper()
	root := t.TempDir()
	t.Cleanup(func() { wipe(t, root) })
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

func TestPlaceShelvesRealTree(t *testing.T) {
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
	// The adoption path shelves the tree; it never destroys the only copy.
	shelved := readShelved(t, h, "go")
	if len(shelved) != 1 {
		t.Fatalf("shelved entries = %v, want exactly one", shelved)
	}
	content, err := os.ReadFile(filepath.Join(shelved[0], "bin", "go"))
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "baked" {
		t.Fatalf("shelved tree lost its content: %q", content)
	}
}

func TestRemoveRestoresShelvedTree(t *testing.T) {
	h := newStaging(t, realTable(), "firefox", "160.0.1", map[string]string{"firefox": "x"})
	legacy := h.fsPath("/opt/firefox")
	if err := os.MkdirAll(legacy, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "baked-version"), []byte("159"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Place("firefox", "160.0.1"); err != nil {
		t.Fatal(err)
	}
	notes, err := h.Remove("firefox")
	if err != nil {
		t.Fatal(err)
	}
	// The undo of a managed adopt lands on the tree that stood there before.
	content, err := os.ReadFile(filepath.Join(legacy, "baked-version"))
	if err != nil {
		t.Fatalf("image-bake tree did not come back: %v", err)
	}
	if string(content) != "159" {
		t.Fatalf("restored tree lost its content: %q", content)
	}
	info, err := os.Lstat(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		t.Fatal("install root is still the managed link")
	}
	if len(readShelved(t, h, "firefox")) != 0 {
		t.Fatal("shelf was not consumed by the restore")
	}
	// The restored tree keeps the component's compiled config.
	conf, err := os.ReadFile(h.fsPath("/etc/ld.so.conf.d/firefox.conf"))
	if err != nil {
		t.Fatal(err)
	}
	if string(conf) != "/opt/firefox\n" {
		t.Fatalf("firefox.conf = %q", conf)
	}
	joined := strings.Join(notes, "\n")
	if !strings.Contains(joined, "image-bake tree restored") {
		t.Fatalf("notes missing the restore:\n%s", joined)
	}
}

func TestRemoveShelvesRealTree(t *testing.T) {
	h := newStaging(t, realTable(), "", "", nil)
	legacy := h.fsPath("/opt/go")
	if err := os.MkdirAll(legacy, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "baked-version"), []byte("baked"), 0o644); err != nil {
		t.Fatal(err)
	}
	notes, err := h.Remove("go")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(legacy); !os.IsNotExist(err) {
		t.Fatalf("install root still there: %v", err)
	}
	shelved := readShelved(t, h, "go")
	if len(shelved) != 1 {
		t.Fatalf("shelved entries = %v, want exactly one", shelved)
	}
	if _, err := os.ReadFile(filepath.Join(shelved[0], "baked-version")); err != nil {
		t.Fatalf("shelved tree lost its content: %v", err)
	}
	if !strings.Contains(strings.Join(notes, "\n"), "install root shelved") {
		t.Fatalf("notes missing the shelving:\n%s", notes)
	}
}

func TestPlaceRestoresShelvedTreeOnFailure(t *testing.T) {
	malicious := []Component{{
		Name:        "go",
		InstallRoot: "/opt/go",
		System:      []Step{FileStep{Path: "/boot/evil", Content: "x"}},
	}}
	h := newStaging(t, malicious, "go", "1.27.4", map[string]string{"bin/go": "x"})
	legacy := h.fsPath("/opt/go")
	if err := os.MkdirAll(legacy, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "baked-version"), []byte("baked"), 0o644); err != nil {
		t.Fatal(err)
	}
	// A deploy that dies after the shelving must put the tree back: an adopt
	// may not leave the machine without its component.
	if _, err := h.Place("go", "1.27.4"); err == nil {
		t.Fatal("place with an out-of-bounds table step was accepted")
	}
	content, err := os.ReadFile(filepath.Join(legacy, "baked-version"))
	if err != nil {
		t.Fatalf("image-bake tree did not come back: %v", err)
	}
	if string(content) != "baked" {
		t.Fatalf("restored tree lost its content: %q", content)
	}
	if len(readShelved(t, h, "go")) != 0 {
		t.Fatal("shelf was not consumed by the restore")
	}
}

func TestShelfKeepsNewestOnly(t *testing.T) {
	h := newStaging(t, realTable(), "", "", nil)
	legacy := h.fsPath("/opt/go")
	for _, marker := range []string{"first", "second"} {
		if err := os.MkdirAll(legacy, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(legacy, "marker"), []byte(marker), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := h.moveAsideIfReal("go", legacy); err != nil {
			t.Fatal(err)
		}
	}
	shelved := readShelved(t, h, "go")
	if len(shelved) != 1 {
		t.Fatalf("shelved entries = %v, want exactly one", shelved)
	}
	content, err := os.ReadFile(filepath.Join(shelved[0], "marker"))
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "second" {
		t.Fatalf("kept shelf = %q, want the newest", content)
	}
}

func readShelved(t *testing.T, h *Helper, component string) []string {
	t.Helper()
	entries, err := os.ReadDir(h.shelvedDir(component))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, entry := range entries {
		out = append(out, filepath.Join(h.shelvedDir(component), entry.Name()))
	}
	return out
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
