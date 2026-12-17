// The packaged GUI owns the release tree's backend stack: the tree ships the
// stack scripts beside the `linger` Electron binary and the GUI runs them on
// startup and quit. Detection is the sibling `linger-launcher.sh`; a dev
// Electron lives in node_modules with no sibling scripts, so every hook here
// is a no-op outside a release tree.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { Logger } from "./log.js";
import { parseServerUrl } from "./navigation.js";

const START_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 20_000;
const KILL_ESCALATION_MS = 2_000;
const OUTPUT_TAIL_LIMIT = 2_000;

interface ScriptResult {
  readonly ok: boolean;
  readonly ms: number;
  readonly timedOut: boolean;
  readonly error?: string;
  readonly stdout: string;
  readonly stderr: string;
}

export function stackScriptsDirectory(): string | undefined {
  const directory = path.dirname(process.execPath);
  return existsSync(path.join(directory, "linger-launcher.sh"))
    ? directory
    : undefined;
}

function outputTail(buffer: string, chunk: string): string {
  const merged = buffer + chunk;
  return merged.length > OUTPUT_TAIL_LIMIT
    ? merged.slice(merged.length - OUTPUT_TAIL_LIMIT)
    : merged;
}

function runStackScript(
  directory: string,
  script: string,
  timeoutMs: number,
): Promise<ScriptResult> {
  const startedAt = Date.now();
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(path.join(directory, script), [], {
      cwd: directory,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    return Promise.resolve({
      ok: false,
      ms: Date.now() - startedAt,
      timedOut: false,
      error: error instanceof Error ? error.message : String(error),
      stdout: "",
      stderr: "",
    });
  }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: string | undefined;
    let settled = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Already exited.
      }
      escalation = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already exited.
        }
      }, KILL_ESCALATION_MS);
    }, timeoutMs);
    const settle = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (escalation !== undefined) clearTimeout(escalation);
      resolve({
        ok: !timedOut && spawnError === undefined && code === 0,
        ms: Date.now() - startedAt,
        timedOut,
        ...(spawnError !== undefined ? { error: spawnError } : {}),
        stdout,
        stderr,
      });
    };
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout = outputTail(stdout, chunk.toString());
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = outputTail(stderr, chunk.toString());
    });
    child.on("error", (error) => {
      spawnError = error.message;
      settle(null);
    });
    child.on("close", (code) => {
      settle(code);
    });
  });
}

let startInFlight: Promise<boolean> | undefined;

// Whether linger-launcher.sh is bringing the stack up right now. The window
// shows "Starting Linger" for that stretch instead of the unreachable page.
export function isLocalStackStarting(): boolean {
  return startInFlight !== undefined;
}

// Brings up the release tree's stack (teamhub, node services, web). The
// launcher polls the stack's health endpoint before exiting 0, so a zero exit
// means the stack answers. Failures only log: the GUI can still connect to a
// server that is already running. Returns whether the stack came up.
export async function startLocalStack(log: Logger): Promise<boolean> {
  const directory = stackScriptsDirectory();
  if (!directory) return true;
  if (startInFlight) return startInFlight;
  startInFlight = (async () => {
    try {
      const result = await runStackScript(
        directory,
        "linger-launcher.sh",
        START_TIMEOUT_MS,
      );
      if (result.ok) {
        log.info("desktop.local_stack_start", { ms: result.ms });
        return true;
      }
      log.error("desktop.local_stack_start_failed", {
        ms: result.ms,
        timed_out: result.timedOut,
        ...(result.error !== undefined ? { error: result.error } : {}),
        ...(result.stdout ? { stdout: result.stdout } : {}),
        ...(result.stderr ? { stderr: result.stderr } : {}),
      });
      return false;
    } catch (error) {
      log.error("desktop.local_stack_start_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      startInFlight = undefined;
    }
  })();
  return startInFlight;
}

export async function stopLocalStack(log: Logger): Promise<void> {
  const directory = stackScriptsDirectory();
  if (!directory) return;
  try {
    const result = await runStackScript(
      directory,
      "linger-stop.sh",
      STOP_TIMEOUT_MS,
    );
    if (result.ok) {
      log.info("desktop.local_stack_stop", { ms: result.ms });
      return;
    }
    log.warn("desktop.local_stack_stop", {
      ms: result.ms,
      timed_out: result.timedOut,
      ok: false,
      ...(result.error !== undefined ? { error: result.error } : {}),
      ...(result.stdout ? { stdout: result.stdout } : {}),
      ...(result.stderr ? { stderr: result.stderr } : {}),
    });
  } catch (error) {
    log.warn("desktop.local_stack_stop", {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function lingerEnvValue(directory: string, name: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path.join(directory, "config", "linger.env"), "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    if (trimmed.slice(0, separator).trim() !== name) continue;
    const value = trimmed
      .slice(separator + 1)
      .trim()
      .replace(/^["']|["']$/gu, "");
    return value || undefined;
  }
  return undefined;
}

// The origin the release tree's stack serves, for a config.json that names no
// server: the public origin the tree's config names, else its localhost port.
export function treeModeServerUrl(): string | undefined {
  const directory = stackScriptsDirectory();
  if (!directory) return undefined;
  const origin = lingerEnvValue(directory, "WEB_PUBLIC_ORIGIN");
  const parsedOrigin = origin ? parseServerUrl(origin) : undefined;
  if (parsedOrigin) return parsedOrigin;
  const port = lingerEnvValue(directory, "PORT");
  return (
    parseServerUrl(`http://localhost:${port ?? "3000"}`) ??
    "http://localhost:3000"
  );
}
