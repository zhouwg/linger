/**
 * Kan-Agent Pi extension entry point: the OS-orchestration tool surface.
 *
 * Registers the 7 atomic tools into Pi's tool-calling channel and installs the permission gate.
 * Unlike the standalone Kan-Agent product, this extension adds tools to whatever Agent Linger is
 * running: it does not narrow the active tool set, and it only appends usage guidance to the
 * system prompt because Pi here is Linger's general agent runtime and the Agent's own
 * instructions come from TeamHub.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerPermissionGate } from "./permission.ts";
import { registerProgressReporter } from "./progress.ts";
import { createKanAgentTools } from "./tools.ts";

export { KAN_AGENT_SYSTEM_PROMPT } from "./system-prompt.ts";

/** The tool surface this extension declares to the model: its 7 atomic tools and nothing else. */
export const KAN_AGENT_TOOL_NAMES = [
  "repo_fetch",
  "install_audit",
  "source_patch",
  "sandbox_build",
  "atomic_deploy",
  "system_rollback",
  "sys_inspect",
] as const;

const TOOL_NAME_SET: ReadonlySet<string> = new Set(KAN_AGENT_TOOL_NAMES);

/**
 * Small models type a tool name into bash instead of calling the tool. The refusal has to name
 * the tool or the next attempt repeats the same shell line, so both the pre-call guard and the
 * post-call result rewrite share this detector.
 */
export function shellToolName(command: string): string | undefined {
  for (const line of command.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const tokens = trimmed.split(/\s+/);
    for (let i = 0; i < tokens.length; i += 1) {
      const bare = tokens[i]!.replace(/^['"`]+|['"`]+$/g, "");
      if (bare === "") continue;
      if (TOOL_NAME_SET.has(bare)) return bare;
      // The first non-assignment token decides what the line runs.
      if (!/^[A-Za-z_][A-Za-z_0-9]*=/.test(bare)) {
        // `teamhub <tool>` runs the tool name as a teamhub subcommand, which
        // TeamHub does not have; name it so the refusal can point at the tool.
        const next = tokens[i + 1]?.replace(/^['"`]+|['"`]+$/g, "");
        if (bare === "teamhub" && next !== undefined && TOOL_NAME_SET.has(next))
          return next;
        break;
      }
    }
  }
  return undefined;
}

function toolNameRefusal(name: string, toolName: string): string {
  return (
    `${name} is a tool, not a shell command. Call the ${name} tool ` +
    `with its arguments instead of running its name in ${toolName}.`
  );
}

/**
 * Refuses a shell call whose command runs one of this extension's tool names.
 * A model reading a request that names a tool can type the name into bash
 * instead of calling it; the refusal names the tool so the next call is the
 * tool itself.
 */
export function registerToolNameGuard(pi: ExtensionAPI): () => void {
  return pi.on("tool_call", (event) => {
    if (event.toolName !== "bash" && event.toolName !== "powershell") {
      return undefined;
    }
    const command =
      typeof event.input?.command === "string" ? event.input.command : "";
    const name = shellToolName(command);
    if (name === undefined) return undefined;
    return { block: true, reason: toolNameRefusal(name, event.toolName) };
  });
}

/**
 * A shell call that already ran can only be repaired after the fact: rewrite the
 * "command not found" result so the model retries as a tool call instead of
 * concluding the capability is missing.
 */
export function registerToolNameResultFallback(pi: ExtensionAPI): () => void {
  return pi.on("tool_result", (event) => {
    if (event.toolName !== "bash" && event.toolName !== "powershell") {
      return undefined;
    }
    const command =
      typeof event.input?.command === "string" ? event.input.command : "";
    const name = shellToolName(command);
    if (name === undefined) return undefined;
    const text = event.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
    // "command not found" covers the bare name; `teamhub: usage: Unknown
    // command "<name>"` is the same misroute one layer over.
    if (
      !/(command not found|not recognized as an internal or external|unknown command)/i.test(
        text,
      )
    ) {
      return undefined;
    }
    return {
      content: [{ type: "text", text: toolNameRefusal(name, event.toolName) }],
      isError: true,
    };
  });
}

/**
 * The tool schemas alone do not tell a small model when these tools replace
 * shell commands, so spell out the install pipeline and the list/inspect calls
 * in the prompt the run already builds.
 */
const TOOL_USAGE_SECTION = `Kan-Agent tools for OS components on Kan-Linux (no apt/dnf/pacman):
repo_fetch, install_audit, source_patch, sandbox_build, atomic_deploy, system_rollback, sys_inspect.
- List installable components: call sys_inspect with action=list_catalog.
- Install software: repo_fetch -> install_audit -> atomic_deploy (source class also uses sandbox_build; fix build errors with source_patch).
- Environment or toolchain: sys_inspect action=check_env.
- Kernel messages or build/audit logs: sys_inspect action=read_log (target=kernel or a log name; omit target to list logs).
- Undo a bad deploy: system_rollback.
- For "install <component>": run exactly this, starting now — repo_fetch (component, and the catalog's default_version; never ask which version to install) -> install_audit -> atomic_deploy (same component and version). "system_rollback" is the undo. An install request is finished only when these tools ran in this turn; a reply promising to install, or asking a question the catalog already answers, is never the end of the turn.
- Never answer from guesswork when one of these tools can report it.
- A tool result the person asked for (catalog list, check_env report, log excerpt, generations) is the reply itself: send it in full inside one teamhub message send --content. Never send only a lead-in sentence ("Here are the components:") and leave the content in your reply text; the Room never sees your reply text.
These are tools, not shell commands. Call them as tools; never type their names into bash.`;

// Everything the model must read lives in the section, not in
// promptGuidelines: this host renders a custom sectioned prompt, and pi
// builds its "rules" section (the only place guidelines are rendered) solely
// for pi's own default prompt. Guidelines set here never reach the model.
export function registerToolUsagePrompt(pi: ExtensionAPI): () => void {
  return pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    options.sections = {
      ...options.sections,
      "kan-agent-tools": TOOL_USAGE_SECTION,
    };
    return undefined;
  });
}

export default function kanAgentExtension(pi: ExtensionAPI): void {
  for (const tool of createKanAgentTools()) {
    pi.registerTool(tool);
  }
  registerToolNameGuard(pi);
  registerToolNameResultFallback(pi);
  registerToolUsagePrompt(pi);
  registerPermissionGate(pi);
  // Headless runs otherwise look hung: pi writes the final text only at the end of the run.
  registerProgressReporter(pi);
}
