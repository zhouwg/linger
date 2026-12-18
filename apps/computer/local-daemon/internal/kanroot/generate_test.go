package kanroot

import (
	"os"
	"strings"
	"testing"
)

// TestGeneratedTableIsFresh pins catalog_gen.go to component-catalog.json:
// regenerate with `go generate ./internal/kanroot` after a catalog change, so
// the reviewed diff of the generated table always matches the catalog.
func TestGeneratedTableIsFresh(t *testing.T) {
	raw, err := os.ReadFile(CatalogPath)
	if err != nil {
		t.Fatal(err)
	}
	want, err := Generate(raw)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(GeneratedFile)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("%s is stale: run `go generate ./internal/kanroot` in apps/computer/local-daemon", GeneratedFile)
	}
}

func TestGeneratedTableCoversTheCatalog(t *testing.T) {
	if _, err := lookup(GeneratedTable, "go"); err != nil {
		t.Fatalf("generated table is empty or missing go: %v", err)
	}
	if _, err := lookup(GeneratedTable, "chrome"); err != nil {
		t.Fatalf("generated table is missing chrome (the nested install root): %v", err)
	}
}

// TestGenerateRejectsWidenedCatalog refuses every shape that would widen what
// root writes, so a catalog edit cannot quietly grow the helper's surface.
func TestGenerateRejectsWidenedCatalog(t *testing.T) {
	for _, tc := range []struct {
		label   string
		catalog string
	}{
		{"install_root outside /opt", `{"components":[{"name":"go","source_type":"binary","install_root":"/etc/cron.d"}]}`},
		{"install_root too deep", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/a/b/c"}]}`},
		{"install_root with dot segment", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/.."}]}`},
		{"system path not absolute", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"file","path":"etc/x","content":"y"}]}}]}`},
		{"system path outside /etc,/usr,/opt", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"file","path":"/boot/x","content":"y"}]}}]}`},
		{"delete_matching outside /usr/share", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"delete_matching","dir":"/etc","patterns":["*"]}]}}]}`},
		{"unknown hook", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"hook","hook":"chmod"}]}}]}`},
		{"unknown step kind", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"exec","cmd":"id"}]}}]}`},
		{"source path escaping the tree", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"symlink","from":"../etc/passwd","to":"/usr/local/bin/x"}]}}]}`},
		{"source path absolute", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go","deploy_profile":{"system":[{"kind":"copy_tree","from":"/etc","to":"/usr"}]}}]}`},
		{"duplicate component", `{"components":[{"name":"go","source_type":"binary","install_root":"/opt/go"},{"name":"go","source_type":"binary","install_root":"/opt/go"}]}`},
		{"bad component name", `{"components":[{"name":"Go","source_type":"binary","install_root":"/opt/go"}]}`},
	} {
		if _, err := Generate([]byte(tc.catalog)); err == nil {
			t.Errorf("%s was accepted", tc.label)
		}
	}
}

func TestGenerateEmitsStableSource(t *testing.T) {
	raw, err := os.ReadFile(CatalogPath)
	if err != nil {
		t.Fatal(err)
	}
	first, err := Generate(raw)
	if err != nil {
		t.Fatal(err)
	}
	second, err := Generate(raw)
	if err != nil {
		t.Fatal(err)
	}
	if string(first) != string(second) {
		t.Fatal("generator output is not deterministic")
	}
	if !strings.HasPrefix(string(first), "// Code generated") {
		t.Fatal("generated source is missing the generated-code header")
	}
}
