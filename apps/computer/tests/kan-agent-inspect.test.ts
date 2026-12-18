import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkEnv, listLogs, readLog } from "../tools/kan-agent/inspect.ts";
import { resolveKanPaths, UnsafePathError } from "../tools/kan-agent/root.ts";

const roots: string[] = [];
let originalRoot: string | undefined;

function stageRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "kan-inspect-"));
  roots.push(root);
  process.env.PI_KAN_ROOT = root;
  mkdirSync(path.join(root, "var/lib/kan-agent/workspace"), {
    recursive: true,
  });
  return root;
}

beforeEach(() => {
  originalRoot = process.env.PI_KAN_ROOT;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.PI_KAN_ROOT;
  else process.env.PI_KAN_ROOT = originalRoot;
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});

describe("checkEnv", () => {
  it("reports system and toolchain without dumping the environment", async () => {
    process.env.KAN_SECRET_TOKEN = "super-secret-value";
    stageRoot();
    const { text, details } = await checkEnv();
    expect(text).toContain("STATUS: OK");
    expect(text).toContain("## System");
    expect(text).toContain("## Toolchain");
    // Distribution and kernel are separate lines: os.release() is the kernel.
    expect(text).toMatch(/^- os: /m);
    expect(text).toMatch(/^- kernel: /m);
    expect(text).toMatch(/^- arch: /m);
    expect(text).not.toContain("super-secret-value");
    expect(text).not.toContain("KAN_SECRET_TOKEN");
    // PATH is allowlisted; secrets are not.
    expect(text).toContain("- PATH:");
    // The disk is the machine's root filesystem, not the /opt install target,
    // and it carries the total: "how big is the disk" is otherwise unanswerable.
    const diskLine = text.split("\n").find((l) => l.startsWith("- disk on "));
    expect(diskLine).toMatch(/^- disk on \/: \d+ MiB total, \d+ MiB free$/);
    expect(diskLine).not.toContain("/opt");
    expect(details.action).toBe("check_env");
    expect(details.disk_total_mb).toBeGreaterThan(0);
    expect(Array.isArray(details.toolchain)).toBe(true);
    delete process.env.KAN_SECRET_TOKEN;
  });
});

describe("readLog", () => {
  it("lists logs and reads one under the workspace", async () => {
    const root = stageRoot();
    const ws = path.join(root, "var/lib/kan-agent/workspace/go-1.2");
    mkdirSync(ws, { recursive: true });
    writeFileSync(
      path.join(ws, "install-audit.log"),
      "verdict: pass\nline two\n",
    );
    const paths = resolveKanPaths();

    const listed = await readLog(paths, undefined);
    expect(listed.text).toContain("install-audit.log");
    expect(listed.details.status).toBe("ok");

    const read = await readLog(paths, "go-1.2/install-audit.log");
    expect(read.text).toContain("verdict: pass");
    expect(read.text).toContain("STATUS: OK");
    expect(read.details.action).toBe("read_log");
  });

  it("refuses paths outside the state dir and symlink escapes", async () => {
    const root = stageRoot();
    const paths = resolveKanPaths();
    writeFileSync(path.join(root, "outside.log"), "secret\n");
    // Absolute path outside the state dir.
    await expect(
      readLog(paths, path.join(root, "outside.log")),
    ).rejects.toBeInstanceOf(UnsafePathError);
    // Traversal.
    await expect(readLog(paths, "../../outside.log")).rejects.toBeInstanceOf(
      UnsafePathError,
    );
    // Symlink that points outside.
    const ws = path.join(root, "var/lib/kan-agent/workspace");
    symlinkSync(path.join(root, "outside.log"), path.join(ws, "escape.log"));
    await expect(readLog(paths, "escape.log")).rejects.toBeInstanceOf(
      UnsafePathError,
    );
  });

  it("lists only log-like files", () => {
    const root = stageRoot();
    const ws = path.join(root, "var/lib/kan-agent/workspace");
    writeFileSync(path.join(ws, "install-audit.log"), "a\n");
    writeFileSync(path.join(ws, "notes.bin"), "binary\n");
    const names = listLogs(resolveKanPaths()).map((p) => path.basename(p));
    expect(names).toContain("install-audit.log");
    expect(names).not.toContain("notes.bin");
  });

  it("reads kernel messages through whichever source the machine allows", async () => {
    stageRoot();
    const read = await readLog(resolveKanPaths(), "kernel");
    expect(read.text).toContain("STATUS: OK");
    expect(read.text).toContain("action: read_log");
    // The source line names what actually answered (dmesg or the journal) and the
    // severity filter, so the report never depends on which one won for its scope.
    expect(read.text).toMatch(/^source: kernel \(.+, warning and worse\)$/m);
    expect(read.details.source).toBe("kernel");
    expect(typeof read.details.kernel_source).toBe("string");
    expect(read.details.kernel_source).toMatch(/warning and worse$/);
  });
});
