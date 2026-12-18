import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type Server } from "node:http";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

const execFileAsync = promisify(execFile);
const script = path.resolve(import.meta.dirname, "connect-local-computer.mjs");
const temporaryRoots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve(undefined)));
    }),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { force: true, recursive: true })),
  );
});

// The tree digests the release names; the installed bundle records what it
// was built from. Cases move one side or the other.
const treeAppSha256 = "a".repeat(64);
const treeDepsSha256 = "b".repeat(64);

interface Fixture {
  readonly environment: NodeJS.ProcessEnv;
  readonly treeScript: string;
  readonly installLog: string;
  readonly cliLog: string;
  readonly running: string;
}

// fixture builds a private tree, HOME, and state directory around a stub
// installer and stub CLI, with TeamHub answering on a private port.
const fixture = async (
  options: {
    readonly installedAppSha256?: string;
    readonly installedDepsSha256?: string;
    readonly installerExit?: number;
  } = {},
): Promise<Fixture> => {
  const root = await mkdtemp(path.join(os.tmpdir(), "linger-connect-test-"));
  temporaryRoots.push(root);
  const home = path.join(root, "home");
  const stateDir = path.join(root, "state");
  const installRoot = path.join(
    home,
    ".local/share/linger/computers/local-3000",
  );
  const bundle = path.join(installRoot, "lib-bundle");
  const deps = path.join(installRoot, "deps-deps");
  const tree = path.join(root, "tree");
  const installLog = path.join(root, "installer.log");
  const cliLog = path.join(root, "cli.log");
  const running = path.join(root, "running");

  await mkdir(path.join(tree, "computer-release/files"), { recursive: true });
  await cp(script, path.join(tree, "connect-local-computer.mjs"));
  await writeFile(
    path.join(tree, "computer-release/release.json"),
    `${JSON.stringify(
      {
        targets: {
          "linux-x64": {
            app: {
              file: `app-linux-x64-${treeAppSha256}.tar.gz`,
              sha256: treeAppSha256,
            },
            deps: {
              file: `deps-linux-x64-${treeDepsSha256}.tar.gz`,
              sha256: treeDepsSha256,
              size: 10,
            },
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(tree, "computer-release/linger-computer.sh"),
    `#!/usr/bin/env bash
set -eu
{
  printf 'app=%s\\n' "\${LINGER_COMPUTER_APP_ARCHIVE:-}"
  printf 'app-sha=%s\\n' "\${LINGER_COMPUTER_APP_SHA256:-}"
  printf 'deps=%s\\n' "\${LINGER_COMPUTER_DEPS_ARCHIVE:-}"
  printf 'deps-sha=%s\\n' "\${LINGER_COMPUTER_DEPS_SHA256:-}"
} >> "${installLog}"
exit "${options.installerExit ?? 0}"
`,
    { mode: 0o755 },
  );

  await mkdir(bundle, { recursive: true });
  await mkdir(path.join(deps, "runtime"), { recursive: true });
  await writeFile(
    path.join(installRoot, "web-origin"),
    "http://localhost:3000",
  );
  await writeFile(
    path.join(installRoot, "config.json"),
    '{"runner_id":"runner-1"}\n',
    { mode: 0o600 },
  );
  await writeFile(path.join(installRoot, "active-bundle"), "lib-bundle\n");
  await writeFile(
    path.join(bundle, "app-sha256"),
    `${options.installedAppSha256 ?? treeAppSha256}\n`,
    { mode: 0o600 },
  );
  await symlink("../deps-deps/runtime", path.join(bundle, "runtime"));
  await writeFile(
    path.join(deps, ".sha256"),
    `${options.installedDepsSha256 ?? treeDepsSha256}\n`,
    { mode: 0o600 },
  );

  const binDir = path.join(home, ".local/bin");
  await mkdir(binDir, { recursive: true });
  await writeFile(
    path.join(binDir, "linger-computer-local-3000"),
    `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "${cliLog}"
case "\${1:-}" in
  daemon)
    case "\${2:-}" in
      status)
        state=stopped
        [ -f "${running}" ] && state=running
        printf '{"version":1,"daemon":{"state":"%s","gateway_state":"connected","active_operations":0,"computer_id":"computer-1"}}\\n' "$state"
        ;;
      start) : > "${running}" ;;
      *) exit 2 ;;
    esac ;;
  login) : ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  await mkdir(stateDir, { recursive: true });
  await writeFile(
    path.join(stateDir, "local-owner.json"),
    '{"owner_email":"owner@linger.local","owner_password":"secret"}\n',
    { mode: 0o600 },
  );

  const teamhub = createServer((request, response) => {
    const respond = (body: unknown) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "session=test; Path=/",
      });
      response.end(JSON.stringify(body));
    };
    if (request.method === "POST" && request.url === "/v0/auth/login") {
      respond({ identity: { actors: [{ kind: "human", tenant_id: "t1" }] } });
    } else if (request.method === "GET" && request.url === "/v0/t") {
      respond({});
    } else if (request.url?.startsWith("/v0/tenants/t1/local-computers")) {
      respond({ items: [] });
    } else if (request.method === "POST" && request.url === "/v0/auth/logout") {
      respond({});
    } else {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { code: "NOT_FOUND" } }));
    }
  });
  servers.push(teamhub);
  await new Promise((resolve) => teamhub.listen(0, "127.0.0.1", resolve));
  const address = teamhub.address();
  if (typeof address === "string" || address === null) {
    throw new Error("TeamHub stub did not bind a TCP port");
  }

  return {
    environment: {
      ...process.env,
      HOME: home,
      WEB_PUBLIC_ORIGIN: "http://localhost:3000",
      TEAMHUB_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
      LINGER_STATE_DIR: stateDir,
      LINGER_COMPUTER_BIN_DIR: binDir,
    },
    treeScript: path.join(tree, "connect-local-computer.mjs"),
    installLog,
    cliLog,
    running,
  };
};

const runConnect = (current: Fixture) =>
  execFileAsync(process.execPath, [current.treeScript], {
    env: current.environment,
  });

describe("connect-local-computer", () => {
  it("only starts an installation that already matches this tree", async ({
    expect,
  }) => {
    const current = await fixture();

    await runConnect(current);

    await expect(readFile(current.installLog, "utf8")).rejects.toThrow();
    await expect(readFile(current.cliLog, "utf8")).resolves.toContain(
      "daemon start",
    );
    await expect(readFile(current.running, "utf8")).resolves.toBe("");
  });

  it("upgrades in place when the tree's app build changed", async ({
    expect,
  }) => {
    const current = await fixture({
      installedAppSha256: "c".repeat(64),
    });

    await runConnect(current);

    const log = await readFile(current.installLog, "utf8");
    expect(log).toContain(`app-sha=${treeAppSha256}`);
    expect(log).toContain(`deps-sha=${treeDepsSha256}`);
    await expect(readFile(current.cliLog, "utf8")).resolves.toContain(
      "daemon start",
    );
  });

  it("upgrades in place when only the tree's dependency package changed", async ({
    expect,
  }) => {
    const current = await fixture({
      installedDepsSha256: "d".repeat(64),
    });

    await runConnect(current);

    await expect(readFile(current.installLog, "utf8")).resolves.toContain(
      `deps-sha=${treeDepsSha256}`,
    );
    await expect(readFile(current.cliLog, "utf8")).resolves.toContain(
      "daemon start",
    );
  });

  it("keeps the installed Computer when the upgrade is refused", async ({
    expect,
  }) => {
    const current = await fixture({
      installedAppSha256: "c".repeat(64),
      installerExit: 1,
    });

    const result = await runConnect(current);

    expect(result.stdout).toContain("keeping the installed one");
    await expect(readFile(current.cliLog, "utf8")).resolves.toContain(
      "daemon start",
    );
    await expect(readFile(current.running, "utf8")).resolves.toBe("");
  });
});
