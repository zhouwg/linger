/**
 * Read-only sys_inspect bodies (HLD §4.6: check_env, read_log).
 *
 * Safety rules this module owns:
 * - check_env never dumps the process environment: only an allowlist of non-secret names,
 *   because the daemon's env carries agent credentials and API keys.
 * - Toolchain probes run fixed argv through execFile (no shell), so a hostile PATH entry
 *   cannot grow arguments and nothing user-supplied reaches a command line.
 * - read_log serves only regular files whose resolved path stays inside the Kan-Agent state
 *   dir; kernel messages come from dmesg or the journal with fixed argv, never from reading
 *   /proc or /dev, and always filtered to warning severity and worse.
 * - Every body is bounded so one inspection cannot flood the model's context.
 */

import { execFile } from "node:child_process";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  totalmem,
  freemem,
  cpus,
  release,
  type as osType,
  arch,
} from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { diskUsage, type KanPaths, UnsafePathError } from "./root.ts";

const run = promisify(execFile);

const MAX_LINES = 120;
const MAX_BYTES = 24_000;
const LOG_SUFFIXES = new Set([".log", ".txt", ".json", ".out", ".err"]);

/**
 * Non-secret environment names only. HOME/USER identify the machine, PATH shows the
 * toolchain search order; nothing that can hold a credential is listed.
 */
const ENV_ALLOWLIST = [
  "HOME",
  "USER",
  "SHELL",
  "PATH",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
];

/** Fixed-argv toolchain probes: name -> argv, all version banners. */
const TOOLCHAIN_PROBES: ReadonlyArray<readonly [string, string[]]> = [
  ["cc", ["--version"]],
  ["gcc", ["--version"]],
  ["clang", ["--version"]],
  ["make", ["--version"]],
  ["cmake", ["--version"]],
  ["meson", ["--version"]],
  ["ninja", ["--version"]],
  ["cargo", ["--version"]],
  ["rustc", ["--version"]],
  ["go", ["version"]],
  ["git", ["--version"]],
  ["ld", ["--version"]],
  ["ldd", ["--version"]],
  ["tar", ["--version"]],
  ["node", ["--version"]],
];

function boundText(text: string): string {
  const lines = text.split("\n");
  const tail = lines.length > MAX_LINES ? lines.slice(-MAX_LINES) : lines;
  let out = tail.join("\n");
  if (out.length > MAX_BYTES) out = out.slice(out.length - MAX_BYTES);
  if (lines.length > MAX_LINES || text.length > out.length) {
    return `… (truncated, showing last ${tail.length} lines)\n${out}`;
  }
  return out;
}

async function probeVersion(
  bin: string,
  args: readonly string[],
): Promise<string> {
  try {
    const { stdout } = await run(bin, [...args], {
      timeout: 3_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    return stdout.trim().split("\n")[0] ?? "";
  } catch {
    return "(not found)";
  }
}

/** One-line first CPU model and flag count from /proc/cpuinfo when present. */
function cpuSummary(): string {
  const list = cpus();
  const model = list[0]?.model?.trim() || "unknown";
  let flags: string | undefined;
  try {
    const info = readFileSync("/proc/cpuinfo", "utf8");
    const m = /^flags\s*:\s*(.+)$/m.exec(info);
    if (m?.[1]) flags = m[1].trim().split(/\s+/).length + " flags";
  } catch {
    // Not Linux, or /proc is unavailable.
  }
  return `${model} × ${list.length}${flags ? `, ${flags}` : ""}`;
}

/**
 * Distribution identity from /etc/os-release. os.release() is the kernel
 * version, which a model repeats as "the OS" if the report labels it that way.
 */
function osDistribution(): string {
  try {
    const text = readFileSync("/etc/os-release", "utf8");
    const get = (key: string) =>
      new RegExp(`^${key}=["']?([^"\n'"]+)["']?$`, "m").exec(text)?.[1];
    return (
      get("PRETTY_NAME") ??
      [get("NAME"), get("VERSION_ID")].filter(Boolean).join(" ")
    );
  } catch {
    return `${osType()} (no /etc/os-release)`;
  }
}

/**
 * Read-only environment and toolchain report. Deliberately structured as fixed
 * sections so a small model can quote a line instead of parsing prose.
 */
export async function checkEnv(): Promise<{
  text: string;
  details: Record<string, unknown>;
}> {
  const envLines = ENV_ALLOWLIST.map((name) => {
    const value = process.env[name];
    return value === undefined || value === ""
      ? `- ${name}: (unset)`
      : `- ${name}: ${value}`;
  });

  const toolchain: Array<{ name: string; version: string }> = [];
  for (const [bin, args] of TOOLCHAIN_PROBES) {
    toolchain.push({ name: bin, version: await probeVersion(bin, args) });
  }
  const toolchainLines = toolchain.map((t) => `- ${t.name}: ${t.version}`);

  // The machine's disk, not the install target's: "how big is the disk" is asked about
  // the box, and /opt is only where components land. checkFreeSpace answers that one.
  let diskLine: string;
  let diskTotalMb: number | null = null;
  let diskAvailMb: number | null = null;
  try {
    const disk = diskUsage("/");
    diskTotalMb = disk.totalMb;
    diskAvailMb = disk.availMb;
    diskLine = `- disk on /: ${disk.totalMb} MiB total, ${disk.availMb} MiB free`;
  } catch (e) {
    diskLine = `- disk on /: cannot determine (${(e as Error).message})`;
  }

  const text = [
    "STATUS: OK",
    "step: sys_inspect",
    "action: check_env",
    "## System",
    `- os: ${osDistribution()}`,
    `- kernel: ${osType()} ${release()}`,
    `- arch: ${arch()}`,
    `- cpu: ${cpuSummary()}`,
    `- memory: ${Math.floor(totalmem() / (1024 * 1024))} MiB total, ${Math.floor(freemem() / (1024 * 1024))} MiB free`,
    diskLine,
    "## Environment (non-secret names only)",
    ...envLines,
    "## Toolchain",
    ...toolchainLines,
  ].join("\n");

  return {
    text,
    details: {
      status: "ok",
      tool: "sys_inspect",
      action: "check_env",
      platform: process.platform,
      os_pretty_name: osDistribution(),
      kernel_release: release(),
      arch: arch(),
      cpu_count: cpus().length,
      totalmem_bytes: totalmem(),
      disk_avail_mb: diskAvailMb,
      disk_total_mb: diskTotalMb,
      toolchain,
    },
  };
}

/** Log files under the state dir, newest first. */
export function listLogs(paths: KanPaths): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        // Never follow directory symlinks out of the tree.
        if (!st.isSymbolicLink()) walk(full, depth + 1);
        continue;
      }
      if (!st.isFile()) continue;
      const dot = name.lastIndexOf(".");
      const suffix = dot >= 0 ? name.slice(dot).toLowerCase() : "";
      if (LOG_SUFFIXES.has(suffix)) found.push(full);
    }
  };
  walk(paths.stateDir, 0);
  return found.sort();
}

/**
 * Resolve `target` to a file inside the state dir. Rejects absolute paths outside
 * it, `..` traversal, and symlinks whose real path escapes the tree.
 */
function resolveLogFile(paths: KanPaths, target: string): string {
  if (target.includes("\0")) {
    throw new UnsafePathError("read_log: refusing NUL in path");
  }
  const candidate = isAbsolute(target)
    ? resolve(target)
    : resolve(paths.workspaceDir, target);
  const state = resolve(paths.stateDir);
  const inside = (p: string): boolean =>
    p === state || p.startsWith(state + sep);
  if (!inside(candidate)) {
    throw new UnsafePathError(
      "read_log: refusing path outside the Kan-Agent state directory",
    );
  }
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    throw new UnsafePathError("read_log: file does not exist");
  }
  if (!inside(real)) {
    throw new UnsafePathError(
      "read_log: refusing symlink that escapes the state directory",
    );
  }
  const st = statSync(real);
  if (!st.isFile()) {
    throw new UnsafePathError("read_log: not a regular file");
  }
  return real;
}

/**
 * Kernel messages through fixed argv only, filtered to warning severity and worse so
 * one inspection serves errors instead of boot noise a model then has to sift. Every
 * attempt applies the same filter: dmesg `--level` takes explicit level names, the
 * journal's `-p` is a floor. dmesg is the direct source but kernel.dmesg_restrict=1
 * denies it to an unprivileged desktop user, so fall back to the journal, which reads
 * the same ring without the capability. The journal's kernel filter is spelled `-k`:
 * systemd renamed the long form from `--kernel` to `--dmesg`, so only the short option
 * is portable. An unfiltered attempt is not offered: it would make the report's
 * severity depend on which source answered.
 */
async function readKernelLog(): Promise<{ text: string; source: string }> {
  const attempts: Array<[string, string[], string]> = [
    [
      "dmesg",
      ["--level=emerg,alert,crit,err,warn", "--color=never"],
      "dmesg, warning and worse",
    ],
    [
      "journalctl",
      ["-k", "--no-pager", "-n", "80", "-p", "warning"],
      "journal -k, warning and worse",
    ],
    [
      "journalctl",
      ["--dmesg", "--no-pager", "-n", "80", "-p", "warning"],
      "journal --dmesg, warning and worse",
    ],
  ];
  const errors: string[] = [];
  for (const [bin, args, label] of attempts) {
    try {
      const { stdout } = await run(bin, args, {
        timeout: 4_000,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      });
      if (stdout.trim() !== "") return { text: stdout, source: label };
      errors.push(`${bin} ${args.join(" ")}: empty output`);
    } catch (e) {
      errors.push(
        `${bin} ${args.join(" ")}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return {
    text: `kernel log unavailable (dmesg is restricted on this machine and the journal did not answer)\n${errors.join("\n")}`,
    source: "unavailable",
  };
}

/**
 * Read-only log retrieval. `target` is a log name under the workspace, an absolute
 * path inside the state dir, or one of the aliases "kernel"/"dmesg".
 */
export async function readLog(
  paths: KanPaths,
  target: string | undefined,
): Promise<{ text: string; details: Record<string, unknown> }> {
  if (target === undefined || target === "") {
    const logs = listLogs(paths);
    const body =
      logs.length === 0
        ? "(no logs recorded yet)"
        : logs
            .map((p) => `- ${p.slice(resolve(paths.stateDir).length + 1) || p}`)
            .join("\n");
    return {
      text: [
        "STATUS: OK",
        "step: sys_inspect",
        "action: read_log",
        "Available logs (pass one as target):",
        body,
        'Aliases: target="kernel" (or "dmesg") for kernel messages.',
      ].join("\n"),
      details: {
        status: "ok",
        tool: "sys_inspect",
        action: "read_log",
        logs: logs.map((p) => p.slice(resolve(paths.stateDir).length + 1)),
      },
    };
  }

  const alias = target.toLowerCase();
  if (alias === "kernel" || alias === "dmesg") {
    const { text: body, source } = await readKernelLog();
    return {
      text: [
        "STATUS: OK",
        "step: sys_inspect",
        "action: read_log",
        `source: kernel (${source})`,
        boundText(body),
      ].join("\n"),
      details: {
        status: "ok",
        tool: "sys_inspect",
        action: "read_log",
        source: "kernel",
        kernel_source: source,
      },
    };
  }

  const file = resolveLogFile(paths, target);
  const body = boundText(readFileSync(file, "utf8"));
  return {
    text: [
      "STATUS: OK",
      "step: sys_inspect",
      "action: read_log",
      `source: ${file}`,
      body,
    ].join("\n"),
    details: {
      status: "ok",
      tool: "sys_inspect",
      action: "read_log",
      source: file,
    },
  };
}
