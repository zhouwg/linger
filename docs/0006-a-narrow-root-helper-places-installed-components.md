---
status: accepted
---

# A narrow root helper places installed components; the Agent never holds root

The official component catalog installs to `/opt/<tool>`, and `/opt` is root-owned on a
stock kan-linux — the desktop user cannot write it. The Agent must install software the
human asks for in natural language, and it must not hold root. We decided that the Agent
does every unprivileged part of an install itself and hands only the privileged tail to a
small root helper invoked through a passwordless sudoers rule, and that the helper decides
what it will write from an allowlist compiled into itself rather than from anything the
caller can edit.

The tail is narrow and exactly known: place the `/opt` install root (a symlink into the
content-addressed store, or a real tree left by an image-bake install), apply the
catalog's `system` config steps under `/etc`, `/usr` and `/opt`, and run their `ldconfig`
or desktop/mime database hooks. Downloading, checksum and origin auditing, extraction,
`in_tree` config placement, store commit and generation bookkeeping all stay unprivileged
in the Agent, where they already live.

That split needs one filesystem concession to work: `/var/lib/kan-agent`, the Agent's own
state directory holding the store and the generation log, is owned by the desktop user.
This is a program writing its own state, not a shared system root, so it is an ordinary
permission and not the boundary being argued about — `/opt` stays root-owned, and the
catalog's install roots are what the helper protects.

The helper is the whole security argument, so it is built to be boring. It is a static
binary with a fixed subcommand set — `place`, `rollback`, `remove` — that takes a
component name and a version and derives every path itself from a table generated at
build time from `component-catalog.json`; it never accepts a path, a URL or a command
from the caller. Its write targets are bounded to `/etc`, `/usr` and `/opt` under the
component's declared install root, it runs hooks by fixed argv through `execFile` with no
shell, and it refuses a component its table does not name. The sudoers rule names the
helper's absolute path under a root-owned directory, so replacing the binary needs root
already; the helper, its table and the rule are installed together at image-bake time.

## Considered Options

- **Make `/opt` writable by the desktop user at image-bake time.** Rejected: it is the
  cheapest option and it would run today's pipeline unchanged, but it hands every process
  the user runs — not just the Agent — the ability to plant system binaries, which is not
  how a Linux filesystem is meant to be laid out. It also makes the install root stop
  meaning anything as a trust boundary, since any local compromise writes it directly.

- **Install to a user-owned root and expose the tools through `PATH`.** Rejected: it needs
  no privilege at all and no new binary, but the catalog's `install_root` convention, the
  `/opt` isolated-root safety rules the substrate already enforces, and the layout
  everything else on the machine expects all assume `/opt`. Serving two layouts makes
  `sys_inspect`, generation rollback and the deletion allowlist each answer twice.

- **A sudoers rule for the Agent process itself, or for a general privileged shell.**
  Rejected: that is root for the Agent under another name. The HLD's position is that the
  model has no general shell and no `sudo`; a rule that grants either to anything the
  model can drive abandons that boundary instead of drawing it.

- **`pkexec` / polkit with a desktop authorization dialog.** Rejected for this product:
  the human already authorized the install in natural language, and a modal password
  prompt per component turns a one-sentence request into a desktop chore. A passwordless
  sudoers rule on one fixed binary is silent and still narrow. If a build ever needs the
  prompt back, the helper is the same one and only the invocation changes.

## Consequences

- The helper is security-critical code and is reviewed before it ships, the way the
  mobile session protocol is.
- The helper's allowlist is generated from `component-catalog.json` at build time and
  compiled in, so there is no runtime file a caller can edit to widen what root will
  write. The generated table is the authority on where a component may land; the Agent's
  copy of the catalog stays the authority on URLs and versions.
- An install fails closed when the helper or its sudoers rule is missing, naming the
  image-bake step to run. It never falls back to a privileged Agent.
- Image bake owns three root-side artifacts together: the helper, the sudoers rule
  naming its absolute path, and the ownership of `/var/lib/kan-agent`. Deploying a tree
  by hand does not create the first two, so a hand-deployed machine reports the missing
  image-bake step instead of half-installing.
- `system_rollback` and the removal of a leftover real `/opt` tree go through the same
  helper and the same allowlist, so the privileged surface is one binary with three
  verbs rather than one entry point per operation.
- The Agent keeps running as the desktop user throughout. A model that hallucinates can
  still ask for any component in the catalog — that is the capability being granted —
  but it cannot aim the helper at a path, a URL or a shell command of its own choosing.
