// kan-root-helper is the narrow root helper that places official catalog
// components on a kan-linux machine (docs/0006-a-narrow-root-helper-places-installed-components.md).
//
// It runs as root through one passwordless sudoers rule naming this absolute
// path, and does only the privileged tail of an install: point a component's
// install root at its store entry, apply the compiled system steps under /etc,
// /usr and /opt, and refresh their system indexes. Every path is derived from
// the allowlist compiled into this binary at build time; the caller supplies a
// component name and a version and nothing else. It never accepts a path, a URL
// or a command.
package main

import (
	"fmt"
	"io"
	"os"

	"github.com/simplexai-labs/linger/apps/computer/local-daemon/internal/kanroot"
)

// stagingEnv names the one staging root the tools use for tests. It is honored
// only unprivileged: a privileged run always targets the live filesystem, so no
// environment value can ever redirect what root writes. sudo's rule does not
// pass the variable, and root does not need it.
const stagingEnv = "PI_KAN_ROOT"

const usage = `usage: kan-root-helper place <component> <version>
       kan-root-helper rollback <component> <version>
       kan-root-helper remove <component>`

func main() {
	os.Exit(run(os.Args[1:], os.Geteuid(), os.Stdout, os.Stderr))
}

// run is the whole command: strict argv shapes, a root check, then one helper
// verb. The staging root is read from the one environment variable the tools
// use; privileged runs ignore it and act on the live filesystem.
func run(args []string, euid int, stdout, stderr io.Writer) int {
	verb, rest, ok := parse(args, stderr)
	if !ok {
		return 1
	}
	root := os.Getenv(stagingEnv)
	if euid == 0 {
		root = ""
	}
	helper := kanroot.New(root)
	// The sudoers rule is what makes this binary root; refusing to act as
	// anyone else keeps a misplaced copy from half-installing as a user.
	if helper.Live() && euid != 0 {
		fmt.Fprintln(stderr, "kan-root-helper: must run as root (installed and invoked through the sudoers rule at /etc/sudoers.d/kan-root-helper)")
		return 1
	}
	if !helper.Live() {
		fmt.Fprintf(stdout, "staging root: %s (not the live filesystem)\n", helper.Root())
	}

	var (
		notes []string
		err   error
	)
	switch verb {
	case "place":
		notes, err = helper.Place(rest[0], rest[1])
	case "rollback":
		notes, err = helper.Rollback(rest[0], rest[1])
	case "remove":
		notes, err = helper.Remove(rest[0])
	}
	for _, note := range notes {
		fmt.Fprintln(stdout, note)
	}
	if err != nil {
		fmt.Fprintf(stderr, "kan-root-helper: %v\n", err)
		return 1
	}
	fmt.Fprintln(stdout, "ok")
	return 0
}

// parse enforces the fixed subcommand set and each verb's exact arity. Anything
// else is a usage error before the filesystem is touched.
func parse(args []string, stderr io.Writer) (verb string, rest []string, ok bool) {
	fail := func() (string, []string, bool) {
		fmt.Fprintln(stderr, usage)
		return "", nil, false
	}
	if len(args) < 1 {
		return fail()
	}
	verb, rest = args[0], args[1:]
	switch verb {
	case "place", "rollback":
		if len(rest) != 2 {
			return fail()
		}
	case "remove":
		if len(rest) != 1 {
			return fail()
		}
	default:
		return fail()
	}
	return verb, rest, true
}
