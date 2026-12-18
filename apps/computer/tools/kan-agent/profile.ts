/**
 * Deploy-profile engine (HLD §4.9 absorption: install-prebuilts.sh's `setup_*_config` placement
 * becomes `atomic_deploy`'s deploy profile, driven by the catalog's declarative steps).
 *
 * Only the in-tree half runs here: it writes into the component tree before it is committed to
 * the read-only store, so the config is versioned with the artifact and a rollback that flips the
 * symlink restores it for free. The system half (writes under /etc, /usr and /opt and their
 * index hooks) is the root helper's job (docs/0006): root decides what it writes from the
 * allowlist compiled into kan-root-helper, never from this process.
 */

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { CatalogEntry } from "./catalog.ts";
import type { KanPaths } from "./root.ts";

/** Write the in-tree half of the profile into the staged component tree (before it is read-only). */
export function applyInTreeProfile(
  entry: CatalogEntry,
  contentDir: string,
  paths: KanPaths,
  vm: boolean,
): { notes: string[] } {
  const notes: string[] = [];
  for (const step of entry.deploy_profile?.in_tree ?? []) {
    switch (step.kind) {
      case "file": {
        const target = join(contentDir, step.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(
          target,
          step.content + (vm && step.vm_append ? step.vm_append : ""),
          "utf8",
        );
        notes.push(`in_tree file: ${step.path}`);
        break;
      }
      case "copy_file": {
        const from = rootPath(paths, step.from);
        if (!existsSync(from)) {
          if (step.optional) {
            notes.push(`in_tree copy skipped (not present): ${step.from}`);
            break;
          }
          throw new Error(
            `deploy profile: required source missing: ${step.from}`,
          );
        }
        const target = join(contentDir, step.to);
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(from, target);
        notes.push(`in_tree copy: ${step.from} -> ${step.to}`);
        break;
      }
      default:
        throw new Error(
          `deploy profile: in_tree may not contain a "${(step as { kind: string }).kind}" step`,
        );
    }
  }
  return { notes };
}

/** Root-absolute step paths are relative to the target root; install-relative ones are not. */
function rootPath(paths: KanPaths, path: string): string {
  return path.startsWith("/") ? join(paths.root, path) : path;
}

/** Detect a VM guest (install-prebuilts.sh's detect_vm): VM-only prefs must not hit bare metal. */
export function detectVm(): boolean {
  try {
    const virt = execFileSync("systemd-detect-virt", ["--vm"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (virt && virt !== "none") return true;
  } catch {
    // no systemd-detect-virt; fall through to DMI and cpuinfo probes
  }
  try {
    const dmi = [
      "/sys/class/dmi/id/product_name",
      "/sys/class/dmi/id/sys_vendor",
      "/sys/class/dmi/id/board_vendor",
    ]
      .map((p) => {
        try {
          return readFileSync(p, "utf8");
        } catch {
          return "";
        }
      })
      .join("");
    if (
      /QEMU|KVM|Standard PC|VirtualBox|VMware|Virtual Machine|Hyper-V|Microsoft Corporation|Xen|Bochs|Parallels/.test(
        dmi,
      )
    ) {
      return true;
    }
    const cpuinfo = readFileSync("/proc/cpuinfo", "utf8");
    return /^flags.*\shypervisor/m.test(cpuinfo);
  } catch {
    return false;
  }
}
