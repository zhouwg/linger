import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isLocalStackStarting,
  startLocalStack,
  stopLocalStack,
  stackScriptsDirectory,
  treeModeServerUrl,
} from "./local-stack.js";
import type { Logger } from "./log.js";

interface LoggedEvent {
  readonly level: "info" | "warn" | "error";
  readonly event: string;
  readonly fields: Record<string, unknown>;
}

function captureLogger(): { events: LoggedEvent[]; log: Logger } {
  const events: LoggedEvent[] = [];
  return {
    events,
    log: {
      info: (event, fields) =>
        events.push({ level: "info", event, fields: fields ?? {} }),
      warn: (event, fields) =>
        events.push({ level: "warn", event, fields: fields ?? {} }),
      error: (event, fields) =>
        events.push({ level: "error", event, fields: fields ?? {} }),
    },
  };
}

const tempDirs: string[] = [];
let originalExecPath: string;

beforeEach(() => {
  originalExecPath = process.execPath;
});

afterEach(() => {
  process.execPath = originalExecPath;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

function makeTreeDir(scripts: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "linger-local-stack-"));
  tempDirs.push(dir);
  for (const [name, body] of Object.entries(scripts)) {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  }
  process.execPath = path.join(dir, "linger");
  return dir;
}

describe("stackScriptsDirectory", () => {
  it("is undefined without a sibling launcher script", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "linger-local-stack-"));
    tempDirs.push(dir);
    process.execPath = path.join(dir, "linger");
    expect(stackScriptsDirectory()).toBeUndefined();
  });

  it("is the executable's directory beside a launcher script", () => {
    const dir = makeTreeDir({ "linger-launcher.sh": "exit 0" });
    expect(stackScriptsDirectory()).toBe(dir);
  });
});

describe("treeModeServerUrl", () => {
  it("is undefined outside a release tree", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "linger-local-stack-"));
    tempDirs.push(dir);
    process.execPath = path.join(dir, "linger");
    expect(treeModeServerUrl()).toBeUndefined();
  });

  it("defaults to the localhost origin the bundled stack serves", () => {
    makeTreeDir({ "linger-launcher.sh": "exit 0" });
    expect(treeModeServerUrl()).toBe("http://localhost:3000");
  });

  it("reads WEB_PUBLIC_ORIGIN from config/linger.env", () => {
    const dir = makeTreeDir({ "linger-launcher.sh": "exit 0" });
    mkdirSync(path.join(dir, "config"));
    writeFileSync(
      path.join(dir, "config", "linger.env"),
      "TEAMHUB_DATABASE_URL=postgres://db\nWEB_PUBLIC_ORIGIN=http://127.0.0.1:3100\n",
    );
    expect(treeModeServerUrl()).toBe("http://127.0.0.1:3100");
  });

  it("falls back to the PORT of config/linger.env", () => {
    const dir = makeTreeDir({ "linger-launcher.sh": "exit 0" });
    mkdirSync(path.join(dir, "config"));
    writeFileSync(
      path.join(dir, "config", "linger.env"),
      "WEB_PUBLIC_ORIGIN=\nPORT=3200\n",
    );
    expect(treeModeServerUrl()).toBe("http://localhost:3200");
  });
});

describe("startLocalStack", () => {
  it("does nothing outside a release tree", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "linger-local-stack-"));
    tempDirs.push(dir);
    process.execPath = path.join(dir, "linger");
    const { events, log } = captureLogger();
    await expect(startLocalStack(log)).resolves.toBe(true);
    expect(events).toEqual([]);
  });

  it("runs the launcher script and logs the start", async () => {
    makeTreeDir({ "linger-launcher.sh": "echo up" });
    const { events, log } = captureLogger();
    await expect(startLocalStack(log)).resolves.toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("desktop.local_stack_start");
    expect(events[0]?.level).toBe("info");
  });

  it("logs the failure output when the launcher exits non-zero", async () => {
    makeTreeDir({ "linger-launcher.sh": "echo boom >&2\nexit 3" });
    const { events, log } = captureLogger();
    await expect(startLocalStack(log)).resolves.toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("desktop.local_stack_start_failed");
    expect(events[0]?.fields.stderr).toContain("boom");
    expect(events[0]?.fields.timed_out).toBe(false);
  });

  it("reports starting while the launcher runs and clears it when done", async () => {
    makeTreeDir({ "linger-launcher.sh": "sleep 0.2" });
    const { log } = captureLogger();
    const started = startLocalStack(log);
    expect(isLocalStackStarting()).toBe(true);
    await expect(started).resolves.toBe(true);
    expect(isLocalStackStarting()).toBe(false);
  });
});

describe("stopLocalStack", () => {
  it("does nothing outside a release tree", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "linger-local-stack-"));
    tempDirs.push(dir);
    process.execPath = path.join(dir, "linger");
    const { events, log } = captureLogger();
    await stopLocalStack(log);
    expect(events).toEqual([]);
  });

  it("runs the stop script and logs the stop", async () => {
    makeTreeDir({
      "linger-launcher.sh": "exit 0",
      "linger-stop.sh": "echo down",
    });
    const { events, log } = captureLogger();
    await stopLocalStack(log);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("desktop.local_stack_stop");
    expect(events[0]?.level).toBe("info");
  });

  it("logs and continues when the stop script is missing", async () => {
    makeTreeDir({ "linger-launcher.sh": "exit 0" });
    const { events, log } = captureLogger();
    await stopLocalStack(log);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("desktop.local_stack_stop");
    expect(events[0]?.level).toBe("warn");
    expect(events[0]?.fields.ok).toBe(false);
  });
});
