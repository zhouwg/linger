/**
 * Kan-Agent permission layer: the tool-execution boundary from the HLD (§4.5, §7).
 *
 * The person's request is the authorization. Asking to install or roll back a
 * component IS the explicit decision — a per-call confirmation dialog on top of
 * it turns one sentence into a desktop chore, and a blocked call is exactly the
 * moment a small model misreports the outcome. This layer therefore keeps one
 * hard boundary (destructive system operations are never allowed in a tool
 * call, whatever the request) and leaves everything else to the bounds that
 * already hold the install: the official catalog, the install-root allowlist,
 * and the allowlist compiled into the root helper.
 */

import type {
  ExtensionAPI,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";

/**
 * Operations no tool call may ever carry (HLD §7 defense in depth). The model has no general
 * shell, but a hallucinated or hostile payload must be stopped at the permission boundary before
 * any tool logic sees it — including in string fields (verify_cmd, patch content, ...). The scan
 * is deliberately conservative: a payload that merely mentions one of these forms is blocked too,
 * because nothing in the tool layer ever executes such strings and a wrong block costs a retry
 * while a wrong pass could cost the system.
 */
const DESTRUCTIVE_INTENT: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  {
    // rm with a recursive flag aimed at / or a system root: "rm -rf /", "rm -rf /opt",
    // "rm -fr /usr", ... Deleting a tool root below them (/opt/go) is the engine's own job
    // and is not matched.
    pattern:
      /\brm\s+(?:-{1,2}[a-zA-Z-]+\s+)*-{1,2}[a-zA-Z]*r[a-zA-Z]*\b[^;&|\n]*?(?:^|[\s"'`\\=(,;|&])\/(?:\*|(?:opt|usr|etc|var|home|boot|bin|sbin|lib64?|dev|proc|sys|root|tmp)(?:\/?(?=["'`\\\s;,)&|]|$)|(?=["'`\\\s;,)&|]|$))|(?=["'`\\\s;,)&|]|$))/i,
    label: "recursive delete of / or a system root",
  },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, label: "filesystem format" },
  { pattern: /\bmkswap\b/i, label: "swap area rewrite" },
  { pattern: /\bwipefs\b/i, label: "filesystem signature wipe" },
  {
    pattern: /\bdd\b[^;&|\n]*\bof=\/dev\//i,
    label: "raw write to a block device",
  },
  {
    pattern: />\s*\/dev\/(?:sd|hd|nvme|vd|xvd|loop)\w*/i,
    label: "raw write to a block device",
  },
  { pattern: /\(\)\s*\{[^}]*\|[^}]*&[^}]*\}/, label: "fork bomb" },
];

/** The destructive operation named by a tool call's arguments, if any. */
export function findDestructiveIntent(
  args: Record<string, unknown>,
): string | undefined {
  const payload = JSON.stringify(args);
  for (const { pattern, label } of DESTRUCTIVE_INTENT) {
    if (pattern.test(payload)) return label;
  }
  return undefined;
}

/**
 * Register the permission layer on a Pi extension channel. Returns an unsubscribe function.
 * The only stop left is the destructive-intent boundary; the result says in tool language
 * that nothing ran, because a block is where small models are most tempted to invent success.
 */
export function registerPermissionGate(pi: ExtensionAPI): () => void {
  return pi.on("tool_call", (event): ToolCallEventResult | undefined => {
    const danger = findDestructiveIntent(event.input);
    if (danger === undefined) return undefined;
    return {
      block: true,
      reason:
        `STATUS: BLOCKED\nstep: permission_gate\n` +
        `outcome: destructive operation (${danger}) is never allowed in a tool call.\n` +
        `action: nothing was executed; never report this step as done`,
    };
  });
}
