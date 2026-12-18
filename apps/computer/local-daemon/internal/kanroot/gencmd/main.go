// Command gencmd regenerates the root helper's compiled-in allowlist from
// apps/computer/tools/kan-agent/config/component-catalog.json. It is run from
// internal/kanroot by `go generate`; a stale catalog_gen.go fails the package's
// freshness test.
package main

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/simplexai-labs/linger/apps/computer/local-daemon/internal/kanroot"
)

func main() {
	catalog := kanroot.CatalogPath
	out := kanroot.GeneratedFile
	for i := 1; i < len(os.Args); i++ {
		switch os.Args[i] {
		case "-catalog":
			i++
			if i == len(os.Args) {
				fail("usage: gencmd [-catalog <file>] [-out <file>]")
			}
			catalog = os.Args[i]
		case "-out":
			i++
			if i == len(os.Args) {
				fail("usage: gencmd [-catalog <file>] [-out <file>]")
			}
			out = os.Args[i]
		default:
			fail("usage: gencmd [-catalog <file>] [-out <file>]")
		}
	}

	raw, err := os.ReadFile(catalog)
	if err != nil {
		fail("read catalog: %v", err)
	}
	src, err := kanroot.Generate(raw)
	if err != nil {
		fail("generate: %v", err)
	}
	if err := os.WriteFile(filepath.Clean(out), src, 0o644); err != nil {
		fail("write %s: %v", out, err)
	}
	fmt.Printf("kanroot: wrote %s from %s\n", out, catalog)
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "gencmd: "+format+"\n", args...)
	os.Exit(1)
}
