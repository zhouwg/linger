import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  fileURLToPath(new URL("../", import.meta.url)),
);
const installScript = path.join(
  repositoryRoot,
  "scripts/install-kan-root-helper.sh",
);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function stagingTree() {
  // The script installs the binary beside itself; a stub binary and a copy of
  // the script give the test a self-contained root-helper directory.
  const tree = await mkdtemp(path.join(os.tmpdir(), "linger-kan-root-helper-"));
  temporaryDirectories.push(tree);
  await cp(installScript, path.join(tree, "install-kan-root-helper.sh"));
  await writeFile(path.join(tree, "kan-root-helper"), "#!/bin/sh\n", {
    mode: 0o755,
  });
  return tree;
}

async function stage(tree: string, ...args: string[]) {
  const dest = await mkdtemp(path.join(os.tmpdir(), "linger-kan-dest-"));
  temporaryDirectories.push(dest);
  const { stdout } = await execFileAsync(
    "bash",
    [path.join(tree, "install-kan-root-helper.sh"), ...args],
    { env: { ...process.env, DESTDIR: dest } },
  );
  return { dest, stdout };
}

describe("install-kan-root-helper", () => {
  it("installs the helper, the sudoers rule and the state dir together", async () => {
    const tree = await stagingTree();
    const user = os.userInfo().username;
    const { dest, stdout } = await stage(tree, "--user", user);

    const helper = await stat(
      path.join(dest, "usr/lib/kan-agent/kan-root-helper"),
    );
    expect(helper.isFile()).toBe(true);
    expect(helper.mode & 0o777).toBe(0o755);

    const rule = await readFile(
      path.join(dest, "etc/sudoers.d/kan-root-helper"),
      "utf8",
    );
    for (const verb of ["place", "rollback", "remove"]) {
      expect(rule).toContain(
        `${user} ALL=(root) NOPASSWD: /usr/lib/kan-agent/kan-root-helper ${verb} *`,
      );
    }
    // The rule is validated before it is written (visudo -c), so a parseable
    // file at this path is the artifact the helper's invocation relies on.
    await execFileAsync("visudo", [
      "-c",
      "-f",
      path.join(dest, "etc/sudoers.d/kan-root-helper"),
    ]);

    const state = await stat(path.join(dest, "var/lib/kan-agent"));
    expect(state.isDirectory()).toBe(true);
    expect(state.mode & 0o777).toBe(0o755);
    expect(state.uid).toBe(process.getuid());
    expect(stdout).toContain("done");
  });

  it("names the missing image-bake step when the helper binary is not there", async () => {
    const tree = await stagingTree();
    await rm(path.join(tree, "kan-root-helper"));
    const dest = await mkdtemp(path.join(os.tmpdir(), "linger-kan-dest-"));
    temporaryDirectories.push(dest);
    await expect(
      execFileAsync(
        "bash",
        [
          path.join(tree, "install-kan-root-helper.sh"),
          "--user",
          os.userInfo().username,
        ],
        { env: { ...process.env, DESTDIR: dest } },
      ),
    ).rejects.toThrow(/root-helper directory/);
  });

  it("refuses a live install that is not root", async () => {
    const tree = await stagingTree();
    if (process.getuid() === 0) return;
    await expect(
      execFileAsync(
        "bash",
        [
          path.join(tree, "install-kan-root-helper.sh"),
          "--user",
          os.userInfo().username,
        ],
        { env: { ...process.env, DESTDIR: "" } },
      ),
    ).rejects.toThrow(/runs as root/);
  });

  it("refuses an unknown user", async () => {
    const tree = await stagingTree();
    const dest = await mkdtemp(path.join(os.tmpdir(), "linger-kan-dest-"));
    temporaryDirectories.push(dest);
    await expect(
      execFileAsync(
        "bash",
        [
          path.join(tree, "install-kan-root-helper.sh"),
          "--user",
          "no-such-kan-user",
        ],
        { env: { ...process.env, DESTDIR: dest } },
      ),
    ).rejects.toThrow(/no such user/);
  });

  it("prints usage without --user", async () => {
    const tree = await stagingTree();
    const dest = await mkdtemp(path.join(os.tmpdir(), "linger-kan-dest-"));
    temporaryDirectories.push(dest);
    await expect(
      execFileAsync("bash", [path.join(tree, "install-kan-root-helper.sh")], {
        env: { ...process.env, DESTDIR: dest },
      }),
    ).rejects.toThrow(/usage/);
  });
});
