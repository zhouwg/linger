// Package kanroot is the narrow root helper's allowlist and privileged
// actions (docs/0006-a-narrow-root-helper-places-installed-components.md).
//
// The helper places official catalog components on a kan-linux machine without
// the Agent ever holding root. It takes a component name and a version and
// derives every path from the table generated from component-catalog.json at
// build time; it never accepts a path, a URL or a command from its caller, and
// no runtime file the caller can edit decides where root writes. The store and
// generation log under /var/lib/kan-agent are user-owned by design: they are
// the audited component's own state, and the boundary this package draws is
// where root writes, not what the audited component contains.
package kanroot

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

// Component is one catalog entry's privileged shape: where its install root
// lands and which system steps its deploy profile runs outside the store.
type Component struct {
	// Name is the catalog component name (the only identifier the caller may
	// supply besides the version).
	Name string
	// InstallRoot is the declared install root, /opt/<tool> or
	// /opt/<vendor>/<tool>. It is the unit the store replaces and the only
	// /opt path the helper writes or removes.
	InstallRoot string
	// System are the deploy profile's system steps, applied after the install
	// root points at the store tree.
	System []Step
}

// Step is one system deploy-profile step. Every write target it names must
// stay under the root's /etc, /usr or /opt; source paths are install-tree
// relative and are joined under the component's install root.
type Step interface {
	step()
}

// FileStep writes a whole file under /etc or /usr.
type FileStep struct {
	Path     string
	Content  string
	VMAppend string // appended to Content when the machine is a VM guest
}

// SymlinkStep links one install-tree path to a fixed absolute location.
type SymlinkStep struct {
	From string // install-tree relative
	To   string // absolute
}

// SymlinkDirFilesStep links every top-level file of an install-tree directory
// to a fixed directory under /etc, /usr or /opt.
type SymlinkDirFilesStep struct {
	From string // install-tree relative
	To   string // absolute
}

// CopyTreeStep copies an install-tree directory into the live system the way a
// package install does (directories merge, files and links replace).
type CopyTreeStep struct {
	From string // install-tree relative
	To   string // absolute
}

// DeleteMatchingStep removes the shell-glob matches in one directory. It is
// bounded tighter than write placement: only /usr/share/ subdirectories.
type DeleteMatchingStep struct {
	Dir      string
	Patterns []string
}

// HookStep refreshes one system index (ldconfig or the desktop/mime
// databases) through a fixed argv and no shell.
type HookStep struct {
	Hook string
}

func (FileStep) step()            {}
func (SymlinkStep) step()         {}
func (SymlinkDirFilesStep) step() {}
func (CopyTreeStep) step()        {}
func (DeleteMatchingStep) step()  {}
func (HookStep) step()            {}

// Hook names the helper knows how to run.
const (
	HookLdconfig              = "ldconfig"
	HookUpdateDesktopDatabase = "update_desktop_database"
	HookUpdateMimeDatabase    = "update_mime_database"
)

// knownHooks are the system indexes a compiled step may ask the helper to
// refresh. Each maps to one fixed argv (see Helper.hookArgv).
var knownHooks = map[string]bool{
	HookLdconfig:              true,
	HookUpdateDesktopDatabase: true,
	HookUpdateMimeDatabase:    true,
}

// namePattern is the shape of a catalog component name: a plain lowercase
// identifier with no path separators, so it cannot steer a derived path.
var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// versionPattern is the shape of a version: it starts with an alphanumeric
// and cannot contain a path separator or lead a dot segment.
var versionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]*$`)

const maxVersionLen = 64

// SystemWriteBases are the only trees a system step may write under.
var SystemWriteBases = []string{"/etc", "/usr", "/opt"}

func validateName(name string) error {
	if !namePattern.MatchString(name) {
		return fmt.Errorf("bad component name %q: must match %s", name, namePattern)
	}
	return nil
}

func validateVersion(version string) error {
	if len(version) > maxVersionLen || !versionPattern.MatchString(version) {
		return fmt.Errorf("bad version %q: must match %s and be at most %d bytes", version, versionPattern, maxVersionLen)
	}
	return nil
}

func lookup(table []Component, name string) (Component, error) {
	for _, c := range table {
		if c.Name == name {
			return c, nil
		}
	}
	return Component{}, fmt.Errorf("component %q is not in the compiled allowlist", name)
}

// stateDir is the Agent's own state directory: the content-addressed store and
// the generation log. It is owned by the desktop user (docs/0006); the helper
// only reads the store entry a version names.
func (h *Helper) stateDir() string {
	return h.fsPath("/var/lib/kan-agent")
}

// storePath is the one store entry a component and version name.
func (h *Helper) storePath(component, version string) string {
	return filepath.Join(h.stateDir(), "store", component, version)
}

// fsPath routes an absolute system path under the root the helper targets: the
// live filesystem when root is empty, a staging tree otherwise (tests only).
func (h *Helper) fsPath(abs string) string {
	return h.root + abs
}

// assertWriteAllowed pins one write or deletion target to the system trees a
// catalog component may touch: /etc, /usr or /opt of the targeted root. Trust
// boundary: every target is derived from the compiled table, but a table bug
// must still not be able to aim root at /boot or /home.
func (h *Helper) assertWriteAllowed(target string) error {
	clean := filepath.Clean(target)
	if !strings.HasPrefix(clean, "/") {
		return fmt.Errorf("unsafe path %q: not absolute", target)
	}
	for _, base := range SystemWriteBases {
		if clean == h.fsPath(base) || strings.HasPrefix(clean, h.fsPath(base)+"/") {
			return nil
		}
	}
	return fmt.Errorf("unsafe path %q: outside /etc, /usr and /opt", target)
}

// assertComponentWrite pins one write or deletion target to the system trees a
// catalog component may touch — /etc, /usr or /opt of the targeted root — and,
// under /opt, to the component's own install root. Trust boundary: every target
// is derived from the compiled table, but a table bug must still not be able to
// aim root at /boot, at /home, or at another component's install root.
func (h *Helper) assertComponentWrite(target, installRoot string) error {
	if err := h.assertWriteAllowed(target); err != nil {
		return err
	}
	optBase := h.fsPath("/opt")
	if strings.HasPrefix(target, optBase) && target != installRoot && !strings.HasPrefix(target, installRoot+"/") {
		return fmt.Errorf("unsafe path %q: under /opt but outside %s", target, installRoot)
	}
	return nil
}

// assertUnder pins an install-tree source path under the component's install
// root, so a declared `from` can never reach outside the tree being placed.
func assertUnder(installRoot, from string) (string, error) {
	if from == "" || strings.HasPrefix(from, "/") || strings.Contains(from, "..") {
		return "", fmt.Errorf("unsafe source path %q: must stay inside the install tree", from)
	}
	joined := filepath.Join(installRoot, from)
	if joined != installRoot && !strings.HasPrefix(joined, installRoot+"/") {
		return "", fmt.Errorf("unsafe source path %q: escapes the install root", from)
	}
	return joined, nil
}
