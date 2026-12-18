package kanroot

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Helper performs the privileged tail of a catalog install against one
// filesystem root. The root is empty for the live system; a staging tree is
// the same test seam the tools use (PI_KAN_ROOT) and is honored only
// unprivileged.
type Helper struct {
	root  string
	table []Component
}

// New returns a helper over the compiled-in allowlist.
func New(root string) *Helper {
	return &Helper{root: strings.TrimSuffix(root, "/"), table: GeneratedTable}
}

// Live reports whether the helper targets the real filesystem.
func (h *Helper) Live() bool { return h.root == "" }

// Root is the filesystem root the helper targets ("" when live).
func (h *Helper) Root() string { return h.root }

// Place points the component's install root at the store entry of `version`,
// applies the compiled system steps and refreshes their system indexes. A real
// tree left at the install root by an image-bake install is displaced first —
// that is the adoption path from script installs to store installs.
//
// The store entry must already hold the audited, extracted tree: downloading,
// checksum auditing, extraction and store commit stay unprivileged in the
// Agent.
func (h *Helper) Place(component, version string) ([]string, error) {
	return h.applyVersion("place", component, version)
}

// Rollback re-points the install root at an earlier store entry. It is the same
// privileged tail as Place: a component's compiled system steps do not vary by
// version, so re-applying them is exactly the state the target generation held.
// The Agent-side pipeline's pre-image restore is deliberately not part of this
// contract — the helper never reads a caller-editable file to decide what root
// writes, so the compiled table's content is the authority instead.
func (h *Helper) Rollback(component, version string) ([]string, error) {
	return h.applyVersion("rollback", component, version)
}

// Remove takes the component's managed install root away. A store link is
// unlinked and the image-bake tree it displaced comes back — so the undo of a
// failed first deploy lands on the tree that stood there before. A real tree is
// shelved under the state directory rather than destroyed, and a store-only
// component simply goes, along with the fixed system paths its compiled steps
// create. Copy-tree payloads merged into /usr are left behind on purpose:
// enumerating the user-owned store to decide what root deletes would let a
// planted name aim that deletion.
func (h *Helper) Remove(component string) ([]string, error) {
	comp, err := lookup(h.table, component)
	if err != nil {
		return nil, err
	}
	var notes []string
	installRoot := h.fsPath(comp.InstallRoot)
	if !strings.HasPrefix(installRoot, h.fsPath("/opt")+"/") {
		return nil, fmt.Errorf("remove %s: unsafe install root %q", component, installRoot)
	}

	restored := false
	switch info, err := os.Lstat(installRoot); {
	case err == nil && info.Mode()&os.ModeSymlink != 0:
		if err := os.Remove(installRoot); err != nil {
			return nil, fmt.Errorf("remove %s: %w", component, err)
		}
		notes = append(notes, "install root removed: "+comp.InstallRoot)
		back, err := h.restoreShelved(component, installRoot)
		if err != nil {
			return nil, fmt.Errorf("remove %s: %w", component, err)
		}
		if back {
			restored = true
			notes = append(notes, "image-bake tree restored: "+comp.InstallRoot)
		}
	case err == nil:
		// A real tree (an image-bake install) is shelved, never destroyed.
		where, err := h.moveAsideIfReal(component, installRoot)
		if err != nil {
			return nil, fmt.Errorf("remove %s: %w", component, err)
		}
		notes = append(notes, "install root shelved: "+comp.InstallRoot+" -> "+where)
	case os.IsNotExist(err):
		notes = append(notes, "install root already absent: "+comp.InstallRoot)
	default:
		return nil, fmt.Errorf("remove %s: %w", component, err)
	}

	if restored {
		// The restored tree keeps this component's compiled config, which is
		// what its image-bake install carried too.
		stepNotes, hooks, err := h.applySystem(comp, installRoot)
		if err != nil {
			return notes, fmt.Errorf("remove %s: %w", component, err)
		}
		notes = append(notes, stepNotes...)
		hookNotes, err := h.runHooks(hooks)
		if err != nil {
			return notes, fmt.Errorf("remove %s: %w", component, err)
		}
		return append(notes, hookNotes...), nil
	}

	var hooks []string
	for _, step := range comp.System {
		switch s := step.(type) {
		case FileStep:
			target := h.fsPath(s.Path)
			if err := h.assertComponentWrite(target, installRoot); err != nil {
				return nil, fmt.Errorf("remove %s: %w", component, err)
			}
			switch err := os.Remove(target); {
			case err == nil:
				notes = append(notes, "system file removed: "+s.Path)
			case !os.IsNotExist(err):
				return nil, fmt.Errorf("remove %s: %w", component, err)
			}
		case SymlinkStep:
			removed, err := h.removeOwnedLink(h.fsPath(s.To), installRoot)
			if err != nil {
				return nil, fmt.Errorf("remove %s: %w", component, err)
			}
			if removed {
				notes = append(notes, "system symlink removed: "+s.To)
			}
		case SymlinkDirFilesStep:
			linkDir := h.fsPath(s.To)
			removed, err := h.removeOwnedLinksIn(linkDir, installRoot)
			if err != nil {
				return nil, fmt.Errorf("remove %s: %w", component, err)
			}
			for _, name := range removed {
				notes = append(notes, "system symlink removed: "+filepath.Join(s.To, name))
			}
		case CopyTreeStep:
			notes = append(notes, "system copy_tree left in place (not enumerated from the store): "+s.To)
		case DeleteMatchingStep:
			// Deletes at place time have no inverse to remove.
		case HookStep:
			hooks = append(hooks, s.Hook)
		}
	}

	hookNotes, err := h.runHooks(hooks)
	if err != nil {
		return notes, fmt.Errorf("remove %s: %w", component, err)
	}
	return append(notes, hookNotes...), nil
}

func (h *Helper) applyVersion(verb, component, version string) ([]string, error) {
	comp, err := lookup(h.table, component)
	if err != nil {
		return nil, err
	}
	if err := validateVersion(version); err != nil {
		return nil, err
	}
	store := h.storePath(component, version)
	if err := assertRealDir(store); err != nil {
		return nil, fmt.Errorf("%s %s %s: %w", verb, component, version, err)
	}
	installRoot := h.fsPath(comp.InstallRoot)

	var notes []string
	shelved, err := h.moveAsideIfReal(component, installRoot)
	if err != nil {
		return nil, fmt.Errorf("%s %s %s: %w", verb, component, version, err)
	}
	if shelved != "" {
		notes = append(notes, "image-bake tree shelved: "+comp.InstallRoot+" -> "+shelved)
	}
	// Past the shelving, a failure must put the tree back: an adopt that dies
	// halfway may not leave the machine without its component.
	fail := func(err error) ([]string, error) {
		back, restoreErr := h.restoreShelved(component, installRoot)
		switch {
		case restoreErr != nil:
			return notes, fmt.Errorf("%s %s %s: %v (shelved tree could not be restored: %v)", verb, component, version, err, restoreErr)
		case back:
			notes = append(notes, "image-bake tree restored: "+comp.InstallRoot)
		}
		return notes, fmt.Errorf("%s %s %s: %w", verb, component, version, err)
	}

	if err := flipSymlink(store, installRoot); err != nil {
		return fail(err)
	}
	notes = append(notes, "install root: "+comp.InstallRoot+" -> "+store)

	stepNotes, hooks, err := h.applySystem(comp, installRoot)
	if err != nil {
		return fail(err)
	}
	notes = append(notes, stepNotes...)

	hookNotes, err := h.runHooks(hooks)
	if err != nil {
		return fail(err)
	}
	return append(notes, hookNotes...), nil
}

// applySystem writes the compiled system steps and collects the index hooks to
// refresh afterwards.
func (h *Helper) applySystem(comp Component, installRoot string) ([]string, []string, error) {
	var notes, hooks []string
	for _, step := range comp.System {
		if hook, ok := step.(HookStep); ok {
			hooks = append(hooks, hook.Hook)
			notes = append(notes, "hook: "+hook.Hook)
			continue
		}
		stepNotes, err := h.applyStep(comp, step, installRoot)
		if err != nil {
			return notes, hooks, err
		}
		notes = append(notes, stepNotes...)
	}
	return notes, hooks, nil
}

// applyStep writes one non-hook system step. Every target passes the
// write-bound before the filesystem sees it.
func (h *Helper) applyStep(comp Component, step Step, installRoot string) ([]string, error) {
	switch s := step.(type) {
	case FileStep:
		target := h.fsPath(s.Path)
		if err := h.assertComponentWrite(target, installRoot); err != nil {
			return nil, err
		}
		content := s.Content
		if s.VMAppend != "" && detectVM() {
			content += s.VMAppend
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return nil, err
		}
		if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
			return nil, err
		}
		return []string{"system file: " + s.Path}, nil
	case SymlinkStep:
		link := h.fsPath(s.To)
		if err := h.assertComponentWrite(link, installRoot); err != nil {
			return nil, err
		}
		source, err := assertUnder(installRoot, s.From)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
			return nil, err
		}
		if err := os.Remove(link); err != nil && !os.IsNotExist(err) {
			return nil, err
		}
		// Absolute link into the install root, like a package install leaves.
		if err := os.Symlink(source, link); err != nil {
			return nil, err
		}
		return []string{"system symlink: " + s.To + " -> " + s.From}, nil
	case SymlinkDirFilesStep:
		sourceDir, err := assertUnder(installRoot, s.From)
		if err != nil {
			return nil, err
		}
		linkDir := h.fsPath(s.To)
		if err := h.assertComponentWrite(linkDir, installRoot); err != nil {
			return nil, err
		}
		entries, err := os.ReadDir(sourceDir)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(linkDir, 0o755); err != nil {
			return nil, err
		}
		var notes []string
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			link := filepath.Join(linkDir, entry.Name())
			if err := h.assertComponentWrite(link, installRoot); err != nil {
				return nil, err
			}
			if err := os.Remove(link); err != nil && !os.IsNotExist(err) {
				return nil, err
			}
			if err := os.Symlink(filepath.Join(sourceDir, entry.Name()), link); err != nil {
				return nil, err
			}
			notes = append(notes, "system symlink: "+filepath.Join(s.To, entry.Name())+" -> "+filepath.Join(s.From, entry.Name()))
		}
		return notes, nil
	case CopyTreeStep:
		sourceDir, err := assertUnder(installRoot, s.From)
		if err != nil {
			return nil, err
		}
		destDir := h.fsPath(s.To)
		if err := h.assertComponentWrite(destDir, installRoot); err != nil {
			return nil, err
		}
		if _, err := os.Lstat(sourceDir); os.IsNotExist(err) {
			return []string{"system copy_tree skipped (not present): " + s.From}, nil
		}
		if err := copyPlacedTree(sourceDir, destDir, h); err != nil {
			return nil, err
		}
		return []string{"system copy_tree: " + s.From + " -> " + s.To}, nil
	case DeleteMatchingStep:
		// Deletion is bounded tighter than write placement: only /usr/share/
		// subdirectories, mirroring the catalog's own rule at runtime too.
		if !strings.HasPrefix(s.Dir, "/usr/share/") {
			return nil, fmt.Errorf("delete_matching is bounded to /usr/share/, got %q", s.Dir)
		}
		dir := h.fsPath(s.Dir)
		if err := h.assertComponentWrite(dir, installRoot); err != nil {
			return nil, err
		}
		files, err := matchFiles(dir, s.Patterns)
		if err != nil {
			return nil, err
		}
		var notes []string
		for _, file := range files {
			if err := h.assertComponentWrite(file, installRoot); err != nil {
				return nil, err
			}
			if err := os.Remove(file); err != nil && !os.IsNotExist(err) {
				return nil, err
			}
			notes = append(notes, "system delete: "+file)
		}
		return notes, nil
	default:
		return nil, fmt.Errorf("system steps may not contain a %T step", step)
	}
}

// shelvedDir is where a displaced image-bake tree waits for its restore: under
// the state directory, never destroyed.
func (h *Helper) shelvedDir(component string) string {
	return filepath.Join(h.stateDir(), "displaced", component)
}

// moveAsideIfReal shelves a real tree standing at the install root and reports
// where it went ("" when nothing stood there). A symlink is left for the flip's
// rename to replace; a real tree is renamed, never deleted — the adoption path
// must not destroy the only copy of an image-bake install. Only the newest
// shelf per component is kept: the latest pre-state is the recovery anchor.
func (h *Helper) moveAsideIfReal(component, installRoot string) (string, error) {
	info, err := os.Lstat(installRoot)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", nil
	}
	if !info.IsDir() {
		return "", fmt.Errorf("refusing to displace non-directory install root %s", installRoot)
	}
	dir := h.shelvedDir(component)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	name := time.Now().UTC().Format("20060102T150405.000000000Z")
	destination := filepath.Join(dir, name)
	// rename(2) refuses a directory that is not itself writable, whatever the
	// parent says. Give the top directory its write bit back — only the top:
	// the tree keeps the modes it had, and a bake tree is already 0755.
	if err := os.Chmod(installRoot, info.Mode()|0o200); err != nil {
		return "", fmt.Errorf("cannot shelve %s: %w", installRoot, err)
	}
	if err := os.Rename(installRoot, destination); err != nil {
		return "", fmt.Errorf("cannot shelve %s as %s, refusing to delete it: %w", installRoot, destination, err)
	}
	if err := pruneShelved(dir, name); err != nil {
		return destination, err
	}
	return destination, nil
}

// restoreShelved puts the shelved image-bake tree back at the install root and
// reports whether it did. A shelf that is no longer a real directory is left
// alone — root never moves caller-shaped content into /opt.
func (h *Helper) restoreShelved(component, installRoot string) (bool, error) {
	dir := h.shelvedDir(component)
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	slices.Sort(names)
	source := filepath.Join(dir, names[len(names)-1])
	info, err := os.Lstat(source)
	if err != nil {
		return false, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return false, nil
	}
	switch standing, err := os.Lstat(installRoot); {
	case err == nil && standing.Mode()&os.ModeSymlink != 0:
		// rename(2) will not put a directory over a symlink; the link is this
		// helper's own placement and goes.
		if err := os.Remove(installRoot); err != nil {
			return false, err
		}
	case err == nil:
		return false, fmt.Errorf("refusing to restore over existing %s", installRoot)
	case !os.IsNotExist(err):
		return false, err
	}
	if err := os.Rename(source, installRoot); err != nil {
		return false, err
	}
	return true, nil
}

func pruneShelved(dir, keep string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() == keep {
			continue
		}
		if err := os.RemoveAll(filepath.Join(dir, entry.Name())); err != nil {
			return err
		}
	}
	return nil
}

// flipSymlink atomically makes installRoot point at storePath. A relative
// symlink keeps the tree movable; create-then-rename means a reader never
// observes a missing install root.
func flipSymlink(storePath, installRoot string) error {
	if err := os.MkdirAll(filepath.Dir(installRoot), 0o755); err != nil {
		return err
	}
	target, err := filepath.Rel(filepath.Dir(installRoot), storePath)
	if err != nil {
		return err
	}
	temp := installRoot + ".tmp-" + strconv.Itoa(os.Getpid())
	if err := os.Remove(temp); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.Symlink(target, temp); err != nil {
		return err
	}
	return os.Rename(temp, installRoot)
}

// removeOwnedLink deletes one link only when it points into the component's
// install root, so a shared directory never loses an entry this component does
// not own. It reports whether it removed anything.
func (h *Helper) removeOwnedLink(link, installRoot string) (bool, error) {
	if err := h.assertComponentWrite(link, installRoot); err != nil {
		return false, err
	}
	if !linkOwnedBy(link, installRoot) {
		return false, nil
	}
	if err := os.Remove(link); err != nil && !os.IsNotExist(err) {
		return false, err
	}
	return true, nil
}

// removeOwnedLinksIn deletes the entries of `dir` that point into the
// component's install root and reports their names.
func (h *Helper) removeOwnedLinksIn(dir, installRoot string) ([]string, error) {
	if err := h.assertComponentWrite(dir, installRoot); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var removed []string
	for _, entry := range entries {
		link := filepath.Join(dir, entry.Name())
		if !linkOwnedBy(link, installRoot) {
			continue
		}
		if err := h.assertComponentWrite(link, installRoot); err != nil {
			return nil, err
		}
		if err := os.Remove(link); err != nil && !os.IsNotExist(err) {
			return nil, err
		}
		removed = append(removed, entry.Name())
	}
	return removed, nil
}

// linkOwnedBy reports whether `link` is a symlink whose literal target is
// inside `installRoot`. Place writes exactly those, so nothing else is ours to
// delete.
func linkOwnedBy(link, installRoot string) bool {
	target, err := os.Readlink(link)
	if err != nil {
		return false
	}
	return target == installRoot || strings.HasPrefix(target, installRoot+"/")
}

// runHooks refreshes the system indexes the compiled steps asked for. Hooks
// run only against a live root — a staging tree has no indexes to refresh — and
// each one is a fixed argv through an exec, never a shell. A missing or broken
// index tool is not fatal (install-prebuilts.sh treated them as non-fatal).
func (h *Helper) runHooks(hooks []string) ([]string, error) {
	var notes []string
	for _, hook := range hooks {
		if h.root != "" {
			notes = append(notes, hook+": skipped (not a live root)")
			continue
		}
		argv, err := h.hookArgv(hook)
		if err != nil {
			return notes, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
		cmd.Env = execEnv()
		out, err := cmd.CombinedOutput()
		cancel()
		if err != nil {
			detail := strings.TrimSpace(string(out))
			if detail != "" {
				notes = append(notes, fmt.Sprintf("%s: %v: %s (ignored)", hook, err, detail))
			} else {
				notes = append(notes, fmt.Sprintf("%s: %v (ignored)", hook, err))
			}
			continue
		}
		notes = append(notes, hook+": ok")
	}
	return notes, nil
}

// hookArgv is the one fixed command line per hook. The paths are the index
// tools' own locations; no caller input reaches them.
func (h *Helper) hookArgv(hook string) ([]string, error) {
	switch hook {
	case HookLdconfig:
		return []string{"ldconfig"}, nil
	case HookUpdateDesktopDatabase:
		return []string{"update-desktop-database", h.fsPath("/usr/share/applications")}, nil
	case HookUpdateMimeDatabase:
		return []string{"update-mime-database", h.fsPath("/usr/share/mime")}, nil
	default:
		return nil, fmt.Errorf("unknown hook %q", hook)
	}
}

// execEnv is the helper's whole execution environment: a fixed PATH so no
// caller-supplied search path can pick the index tools.
func execEnv() []string {
	return []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}
}

// assertRealDir requires a store entry to be a real directory, not a symlink:
// the install root may point into the store, but the store entry itself is the
// audited tree and must be one.
func assertRealDir(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("store entry %s is missing: the Agent must fetch, extract and commit first", path)
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("store entry %s is not a real directory", path)
	}
	return nil
}

// makeWritableTree restores write permission so a read-only store tree can be
// deleted. Symlinks are skipped: chmod follows them and would flip the mode of
// whatever they point at.
func makeWritableTree(root string) {
	_ = os.Chmod(root, 0o755)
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
			makeWritableTree(path)
			continue
		}
		_ = os.Chmod(path, 0o644)
	}
}

// copyPlacedTree places a store tree into the live system the way a package
// install does: directories merge into their destination (it may hold entries
// this payload does not own), files and links replace any stale entry an
// earlier deploy left there, and symlinks are copied verbatim so a relative
// link stays relative. Placed files become owner-writable again — the store is
// read-only by construction and those modes must not leak into a live copy.
func copyPlacedTree(sourceDir, destDir string, h *Helper) error {
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(sourceDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		source := filepath.Join(sourceDir, entry.Name())
		dest := filepath.Join(destDir, entry.Name())
		if err := h.assertWriteAllowed(dest); err != nil {
			return err
		}
		if entry.IsDir() {
			if err := copyPlacedTree(source, dest, h); err != nil {
				return err
			}
			continue
		}
		if err := os.RemoveAll(dest); err != nil && !os.IsNotExist(err) {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 {
			target, err := os.Readlink(source)
			if err != nil {
				return err
			}
			if err := os.Symlink(target, dest); err != nil {
				return err
			}
			continue
		}
		if err := copyFile(source, dest); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(source, dest string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, info.Mode().Perm()|0o200)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// matchFiles returns the files of `dir` matching any shell-glob pattern with
// `*` wildcards only.
func matchFiles(dir string, patterns []string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var regexps []*regexp.Regexp
	for _, pattern := range patterns {
		quoted := strings.Split(pattern, "*")
		for i := range quoted {
			quoted[i] = regexp.QuoteMeta(quoted[i])
		}
		regexps = append(regexps, regexp.MustCompile("^"+strings.Join(quoted, ".*")+"$"))
	}
	var out []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		for _, re := range regexps {
			if re.MatchString(entry.Name()) {
				out = append(out, filepath.Join(dir, entry.Name()))
				break
			}
		}
	}
	return out, nil
}

// detectVM reports a VM guest (install-prebuilts.sh's detect_vm): VM-only
// config must not hit bare metal. The helper detects this itself — the caller
// does not get to choose the content variant.
func detectVM() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	cmd := exec.CommandContext(ctx, "systemd-detect-virt", "--vm")
	cmd.Env = execEnv()
	out, err := cmd.Output()
	cancel()
	if err == nil {
		virt := strings.TrimSpace(string(out))
		if virt != "" && virt != "none" {
			return true
		}
	}
	var dmi strings.Builder
	for _, path := range []string{
		"/sys/class/dmi/id/product_name",
		"/sys/class/dmi/id/sys_vendor",
		"/sys/class/dmi/id/board_vendor",
	} {
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		dmi.Write(raw)
	}
	if vmDmiPattern.MatchString(dmi.String()) {
		return true
	}
	cpuinfo, err := os.ReadFile("/proc/cpuinfo")
	if err != nil {
		return false
	}
	return cpuinfoHypervisorPattern.Match(cpuinfo)
}

var vmDmiPattern = regexp.MustCompile(`QEMU|KVM|Standard PC|VirtualBox|VMware|Virtual Machine|Hyper-V|Microsoft Corporation|Xen|Bochs|Parallels`)

var cpuinfoHypervisorPattern = regexp.MustCompile(`(?m)^flags.*\shypervisor`)
