#!/usr/bin/env bash
# Install kan-root-helper's three root-side artifacts together — the helper
# binary, the sudoers rule naming its absolute path, and the ownership of the
# Agent's state directory (docs/0006-a-narrow-root-helper-places-installed-components.md).
#
# This is the image bake's root-side step. The helper is how the Agent installs
# catalog components without ever holding root, so a machine that skips this
# step must fail closed rather than half-install: nothing falls back to a
# privileged Agent.
#
#   sudo ./install-kan-root-helper.sh --user <desktop-user>
#
# DESTDIR stages the same layout under a prefix (packaging convention; the
# tests use it too); the sudoers rule always names the real /usr/lib path.
set -euo pipefail

TREE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER_SRC="${TREE_DIR}/kan-root-helper"
HELPER_DIR="/usr/lib/kan-agent"
HELPER_PATH="${HELPER_DIR}/kan-root-helper"
SUDOERS_PATH="/etc/sudoers.d/kan-root-helper"
STATE_DIR="/var/lib/kan-agent"
DESTDIR="${DESTDIR:-}"

log() { printf '[kan-root-helper] %s\n' "$*"; }
die() {
    local line
    for line in "$@"; do
        printf '[kan-root-helper] %s\n' "${line}" >&2
    done
    exit 1
}

usage="usage: install-kan-root-helper.sh --user <desktop-user> (run as root; DESTDIR=<prefix> stages instead)"

desktop_user=""
while (( $# > 0 )); do
    case "$1" in
        --user)
            desktop_user="${2:-}"
            shift 2
            ;;
        *)
            die "${usage}"
            ;;
    esac
done
[ -n "${desktop_user}" ] || die "${usage}" \
    "example: sudo ./install-kan-root-helper.sh --user zhouwg"

# A staged install touches nothing real, so it needs no root; the live one does.
if [ -z "${DESTDIR}" ] && [ "$(id -u)" -ne 0 ]; then
    die "this step installs the helper and its sudoers rule, so it runs as root:" \
        "sudo ./install-kan-root-helper.sh --user ${desktop_user}"
fi

id -u "${desktop_user}" >/dev/null 2>&1 || die "no such user: ${desktop_user}"
[ -f "${HELPER_SRC}" ] || die "no helper binary beside this script (${HELPER_SRC})" \
    "run scripts/build.sh build and take the whole root-helper directory"

visudo_bin="$(command -v visudo || true)"
[ -n "${visudo_bin}" ] || visudo_bin="/usr/sbin/visudo"
[ -x "${visudo_bin}" ] || die "visudo is required to validate the sudoers rule"

as_root=()
if [ "$(id -u)" -eq 0 ]; then
    as_root=(-o root -g root)
fi

helper_dest="${DESTDIR}${HELPER_DIR}"
sudoers_dest="${DESTDIR}${SUDOERS_PATH}"
state_dest="${DESTDIR}${STATE_DIR}"

log "installing ${HELPER_PATH} (owned by root)"
mkdir -p "${helper_dest}"
install "${as_root[@]}" -m 0755 "${HELPER_SRC}" "${helper_dest}/kan-root-helper"

# The rule names the absolute path under a root-owned directory, so replacing
# the binary needs root already. One fixed binary, three verbs, no password.
sudoers_tmp="$(mktemp)"
trap 'rm -f "${sudoers_tmp}"' EXIT
cat > "${sudoers_tmp}" <<EOF
# kan-root-helper — the narrow root helper that places catalog components
# (docs/0006-a-narrow-root-helper-places-installed-components.md).
# Installed by install-kan-root-helper.sh at image-bake time; the helper
# validates every argument itself, so this rule names only the fixed binary
# and its three verbs.
${desktop_user} ALL=(root) NOPASSWD: ${HELPER_PATH} place *
${desktop_user} ALL=(root) NOPASSWD: ${HELPER_PATH} rollback *
${desktop_user} ALL=(root) NOPASSWD: ${HELPER_PATH} remove *
EOF
"${visudo_bin}" -c -f "${sudoers_tmp}" >/dev/null || die "generated sudoers rule did not validate; nothing was installed"
log "installing ${SUDOERS_PATH} (passwordless for ${desktop_user})"
mkdir -p "$(dirname "${sudoers_dest}")"
install "${as_root[@]}" -m 0440 "${sudoers_tmp}" "${sudoers_dest}"

log "ensuring ${STATE_DIR} is owned by ${desktop_user}"
mkdir -p "${state_dest}"
if [ "$(id -u)" -eq 0 ]; then
    # Recursive: a root-run of the old pipeline left root-owned store and
    # generation trees behind, and the Agent writes all of this as the user.
    chown -R "${desktop_user}:$(id -gn "${desktop_user}")" "${state_dest}"
fi
chmod 0755 "${state_dest}"

log "done: helper, sudoers rule and state-directory ownership are in place"
