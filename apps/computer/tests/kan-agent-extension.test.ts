import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import {
  registerToolNameGuard,
  registerToolNameResultFallback,
  registerToolUsagePrompt,
  shellToolName,
} from "../tools/kan-agent/extension.ts";
import {
  findDestructiveIntent,
  registerPermissionGate,
} from "../tools/kan-agent/permission.ts";
import { createKanAgentTools } from "../tools/kan-agent/tools.ts";

type Handler = (event: never) => unknown;

function captureHandlers(): Map<string, Handler[]> {
  const handlers = new Map<string, Handler[]>();
  const pi = {
    on: (event: string, candidate: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(candidate);
      handlers.set(event, list);
      return () => {};
    },
  } as unknown as ExtensionAPI;
  registerToolNameGuard(pi);
  registerToolNameResultFallback(pi);
  registerToolUsagePrompt(pi);
  return handlers;
}

function firstHandler(
  handlers: Map<string, Handler[]>,
  event: string,
): Handler | undefined {
  return handlers.get(event)?.[0];
}

describe("shellToolName", () => {
  it("finds a tool name at the start of a line", () => {
    expect(shellToolName("sys_inspect --action list_catalog")).toBe(
      "sys_inspect",
    );
    expect(shellToolName("repo_fetch --component go")).toBe("repo_fetch");
  });

  it("finds a tool name on a later line of a script", () => {
    expect(shellToolName("echo hi\nsys_inspect --action list_catalog")).toBe(
      "sys_inspect",
    );
    expect(shellToolName("ls\n# comment\n  install_audit --help")).toBe(
      "install_audit",
    );
  });

  it("unwraps quotes and env assignments before the name", () => {
    expect(shellToolName('"sys_inspect" --action list_catalog')).toBe(
      "sys_inspect",
    );
    expect(shellToolName("FOO=1 sys_inspect --action list_catalog")).toBe(
      "sys_inspect",
    );
  });

  it("ignores ordinary commands and mentions", () => {
    expect(shellToolName("echo sys_inspect")).toBeUndefined();
    expect(shellToolName("ls -la /var/log")).toBeUndefined();
    expect(shellToolName("teamhub message send --content 'sys_inspect'")).toBe(
      undefined,
    );
    expect(shellToolName("")).toBeUndefined();
    expect(shellToolName("# sys_inspect")).toBeUndefined();
  });

  it("finds a tool name typed as a teamhub subcommand", () => {
    expect(shellToolName("teamhub sys_inspect --action list_catalog")).toBe(
      "sys_inspect",
    );
    expect(shellToolName("FOO=1 teamhub atomic_deploy --component go")).toBe(
      "atomic_deploy",
    );
    // Only the subcommand position counts; a name in the content is a mention.
    expect(
      shellToolName("teamhub message send --content 'call sys_inspect'"),
    ).toBeUndefined();
    expect(shellToolName("teamhub message send sys_inspect")).toBeUndefined();
  });
});

describe("kan-agent tool name guard", () => {
  it("refuses a shell call that runs a tool name as a command", () => {
    const guard = firstHandler(captureHandlers(), "tool_call")!;
    const bash = guard({
      toolName: "bash",
      input: { command: "sys_inspect --action list_catalog" },
    } as never);
    expect(bash).toEqual({
      block: true,
      reason:
        "sys_inspect is a tool, not a shell command. Call the sys_inspect tool " +
        "with its arguments instead of running its name in bash.",
    });
    const powershell = guard({
      toolName: "powershell",
      input: { command: "install_audit --help" },
    } as never);
    expect((powershell as { block?: boolean }).block).toBe(true);
  });

  it("refuses a tool name on a later line of a shell script", () => {
    const guard = firstHandler(captureHandlers(), "tool_call")!;
    const blocked = guard({
      toolName: "bash",
      input: { command: "echo ok\nsys_inspect --action list_catalog" },
    } as never) as { block?: boolean; reason?: string };
    expect(blocked.block).toBe(true);
    expect(blocked.reason).toContain("sys_inspect is a tool");
  });

  it("refuses a tool name typed as a teamhub subcommand", () => {
    const guard = firstHandler(captureHandlers(), "tool_call")!;
    const blocked = guard({
      toolName: "bash",
      input: { command: "teamhub sys_inspect --action list_catalog" },
    } as never) as { block?: boolean; reason?: string };
    expect(blocked.block).toBe(true);
    expect(blocked.reason).toContain("sys_inspect is a tool");
  });

  it("lets other shell commands and tools through", () => {
    const guard = firstHandler(captureHandlers(), "tool_call")!;
    expect(
      guard({
        toolName: "bash",
        input: { command: "echo sys_inspect" },
      } as never),
    ).toBeUndefined();
    expect(
      guard({ toolName: "bash", input: { command: "ls" } } as never),
    ).toBeUndefined();
    expect(
      guard({
        toolName: "bash",
        input: { command: "teamhub message send --content 'hi'" },
      } as never),
    ).toBeUndefined();
    expect(
      guard({ toolName: "read", input: { command: "sys_inspect" } } as never),
    ).toBeUndefined();
    expect(guard({ toolName: "bash", input: {} } as never)).toBeUndefined();
  });
});

describe("kan-agent tool name result fallback", () => {
  it("rewrites a command-not-found result into a tool-call refusal", () => {
    const fallback = firstHandler(captureHandlers(), "tool_result")!;
    const rewritten = fallback({
      toolName: "bash",
      input: { command: "sys_inspect --action list_catalog" },
      content: [
        {
          type: "text",
          text: "/bin/bash: line 2: sys_inspect: command not found",
        },
      ],
      details: undefined,
      isError: true,
    } as never) as { content: { text: string }[]; isError?: boolean };
    expect(rewritten.isError).toBe(true);
    expect(rewritten.content[0]?.text).toContain(
      "sys_inspect is a tool, not a shell command",
    );
  });

  it("rewrites a teamhub unknown-subcommand result into a tool-call refusal", () => {
    const fallback = firstHandler(captureHandlers(), "tool_result")!;
    const rewritten = fallback({
      toolName: "bash",
      input: { command: "teamhub sys_inspect --action list_catalog" },
      content: [
        {
          type: "text",
          text: 'teamhub: usage: Unknown command "sys_inspect". Run teamhub --help for the command list.',
        },
      ],
      details: undefined,
      isError: true,
    } as never) as { content: { text: string }[]; isError?: boolean };
    expect(rewritten.isError).toBe(true);
    expect(rewritten.content[0]?.text).toContain(
      "sys_inspect is a tool, not a shell command",
    );
  });

  it("leaves unrelated shell failures alone", () => {
    const fallback = firstHandler(captureHandlers(), "tool_result")!;
    expect(
      fallback({
        toolName: "bash",
        input: { command: "sys_inspect --action list_catalog" },
        content: [{ type: "text", text: "permission denied" }],
        details: undefined,
        isError: true,
      } as never),
    ).toBeUndefined();
    expect(
      fallback({
        toolName: "bash",
        input: { command: "ls" },
        content: [{ type: "text", text: "ls: command not found" }],
        details: undefined,
        isError: true,
      } as never),
    ).toBeUndefined();
  });
});

describe("kan-agent tool usage prompt", () => {
  it("carries the whole contract in the section the host actually renders", () => {
    // This host renders a custom sectioned prompt; pi drops promptGuidelines
    // outside its own default prompt, so the section is the only channel.
    const prompt = firstHandler(captureHandlers(), "before_agent_start")!;
    const systemPromptOptions: {
      sections: Record<string, string>;
      promptGuidelines: string[];
    } = {
      sections: { preamble: "## How a turn works" },
      promptGuidelines: ["existing"],
    };
    prompt({
      type: "before_agent_start",
      messageType: "user",
      prompt: "install go",
      systemPrompt: "",
      systemPromptOptions,
    } as never);
    const section = systemPromptOptions.sections["kan-agent-tools"]!;
    expect(section).toContain("sys_inspect action=check_env");
    expect(section).toContain("never type their names into bash");
    expect(section).toContain(
      "finished only when these tools ran in this turn",
    );
    expect(section).toContain(
      "send it in full inside one teamhub message send",
    );
    expect(section).toContain("the Room never sees your reply text");
    expect(systemPromptOptions.promptGuidelines).toEqual(["existing"]);
  });

  it("sends the whole catalog listing with the result, not a lead-in", async () => {
    // The Room only sees teamhub message sends: a result that merely announces
    // the answer leaves the listing invisible in the model's reply text.
    const sysInspect = createKanAgentTools().find(
      (tool) => tool.name === "sys_inspect",
    )!;
    const result = await sysInspect.execute(
      "call-1",
      { action: "list_catalog" },
      undefined,
      undefined,
      undefined as never,
    );
    const text = result.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
    expect(text).toContain("STATUS: OK");
    expect(text).toContain("- go [source_type=binary]");
    expect(text).toContain("send it in full inside one teamhub message send");
    expect(text).toContain("the Room never sees your reply text");
  });
});

describe("kan-agent permission layer", () => {
  it("lets an install call through on the person's request alone", () => {
    // The request IS the authorization; there is no per-call dialog to clear.
    const handlers: Handler[] = [];
    const pi = {
      on: (event: string, candidate: Handler) => {
        if (event === "tool_call") handlers.push(candidate);
        return () => {};
      },
    } as unknown as ExtensionAPI;
    registerPermissionGate(pi);
    const gate = handlers[0]!;
    expect(
      gate({
        toolName: "atomic_deploy",
        input: { component: "bun", version: "1.4.2", artifact: "/x.zip" },
      } as never),
    ).toBeUndefined();
    expect(
      gate({
        toolName: "system_rollback",
        input: { component: "bun", generation: "1" },
      } as never),
    ).toBeUndefined();
  });

  it("stops destructive payloads outright and says nothing ran", () => {
    const handlers: Handler[] = [];
    const pi = {
      on: (event: string, candidate: Handler) => {
        if (event === "tool_call") handlers.push(candidate);
        return () => {};
      },
    } as unknown as ExtensionAPI;
    registerPermissionGate(pi);
    const gate = handlers[0]!;
    const blocked = gate({
      toolName: "atomic_deploy",
      input: { component: "go", version: "1", artifact: "rm -rf /etc" },
    } as never) as { block?: boolean; reason?: string };
    expect(blocked.block).toBe(true);
    expect(blocked.reason).toContain("STATUS: BLOCKED");
    expect(blocked.reason).toContain("never report this step as done");
    expect(findDestructiveIntent({ command: "mkfs.ext4 /dev/sda1" })).toBe(
      "filesystem format",
    );
    expect(findDestructiveIntent({ component: "bun" })).toBeUndefined();
  });
});
