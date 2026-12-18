/**
 * Invocation layer for kan-root-helper, the narrow root helper that places
 * official catalog components (docs/0006-a-narrow-root-helper-places-installed-components.md).
 *
 * The Agent does every unprivileged part of an install itself and hands only
 * the privileged tail to the helper through one passwordless sudoers rule. A
 * live run is `sudo -n` against the exact path that rule names — `-n` so a
 * missing rule fails at once instead of hanging on a password prompt. When the
 * helper or its rule is not installed the pipeline fails closed and names the
 * image-bake step; it never falls back to a privileged Agent.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { KanPaths } from "./root.ts";

const run = promisify(execFile);

/** The one path the sudoers rule names; replacing the binary needs root. */
export const ROOT_HELPER_PATH = "/usr/lib/kan-agent/kan-root-helper";

/** The image-bake step that installs the helper, its rule and the state dir. */
export const ROOT_HELPER_INSTALL_STEP =
  "root-helper/install-kan-root-helper.sh";

/** The environment variable the helper reads to target a staging root. */
const STAGING_ENV = "PI_KAN_ROOT";

export type RootHelperVerb = "place" | "rollback" | "remove";

export type RootHelperExec = (
  file: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>;

export type RunRootHelper = (
  verb: RootHelperVerb,
  component: string,
  version?: string,
) => Promise<string[]>;

/**
 * The binary a run targets. Source development may name the freshly built
 * helper (the same shape as LINGER_GO_LOCAL_DAEMON_PATH); a live run through an
 * override is refused by sudo itself, because the sudoers rule names only the
 * fixed installed path.
 */
export function rootHelperPath(_paths: KanPaths): string {
  return process.env.KAN_ROOT_HELPER_PATH ?? ROOT_HELPER_PATH;
}

/** The fail-closed error: the machine is missing the image-bake's artifacts. */
export function rootHelperMissing(detail?: string): Error {
  return new Error(
    `the kan-agent root helper is not available on this machine — run the image-bake step ${ROOT_HELPER_INSTALL_STEP}, which installs the helper binary, its sudoers rule and the ownership of /var/lib/kan-agent together. Installs fail closed rather than fall back to a privileged Agent.${
      detail ? ` (${detail})` : ""
    }`,
  );
}

/** Whether the helper binary is on this machine at all. */
export function rootHelperInstalled(paths: KanPaths): boolean {
  return existsSync(rootHelperPath(paths));
}

/**
 * Run one helper verb. Notes come back as plain lines for the tool record;
 * an operation failure surfaces the helper's own message, while anything else
 * (no binary, no sudoers rule, no sudo) is the missing image-bake step.
 */
export async function runRootHelper(
  paths: KanPaths,
  verb: RootHelperVerb,
  component: string,
  version?: string,
  exec: RootHelperExec = run,
): Promise<string[]> {
  const binary = rootHelperPath(paths);
  if (!existsSync(binary)) {
    throw rootHelperMissing(`${binary} is not there`);
  }
  const argv = version ? [verb, component, version] : [verb, component];
  const live = paths.root === "";
  // A live run goes through the sudoers rule; a staging run writes only inside
  // the staging root and needs no privilege.
  const file = live ? "sudo" : binary;
  const args = live ? ["-n", binary, ...argv] : argv;
  const env = live ? undefined : { ...process.env, [STAGING_ENV]: paths.root };

  const outcome = await exec(file, args, env ? { env } : undefined).then(
    (ok) => ({ ok: true as const, stdout: ok.stdout }),
    (failure: Error & { stderr?: string }) => ({
      ok: false as const,
      stderr: failure.stderr ?? failure.message,
      cause: failure,
    }),
  );
  if (!outcome.ok) {
    // The helper names itself in every error; anything else never reached it.
    if (outcome.stderr.includes("kan-root-helper:")) {
      throw new Error(outcome.stderr.trim(), { cause: outcome.cause });
    }
    throw rootHelperMissing(outcome.stderr.trim().split("\n")[0]);
  }
  return outcome.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && line !== "ok");
}

/** The runner the deploy pipeline uses, bound to one filesystem root. */
export function makeRootHelperRunner(paths: KanPaths): RunRootHelper {
  return (verb, component, version) =>
    runRootHelper(paths, verb, component, version);
}
