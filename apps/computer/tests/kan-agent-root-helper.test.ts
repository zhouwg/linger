import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  ComponentCatalog,
  type CatalogEntry,
} from "../tools/kan-agent/catalog.ts";
import {
  atomicDeployBinary,
  systemRollback,
} from "../tools/kan-agent/deploy.ts";
import { KanPaths } from "../tools/kan-agent/root.ts";
import {
  makeRootHelperRunner,
  ROOT_HELPER_PATH,
  ROOT_HELPER_INSTALL_STEP,
  rootHelperInstalled,
  rootHelperMissing,
  runRootHelper,
  type RootHelperExec,
} from "../tools/kan-agent/root-helper.ts";

const execFileAsync = promisify(execFile);
const catalogJson = path.resolve(
  fileURLToPath(new URL("../", import.meta.url)),
  "tools/kan-agent/config/component-catalog.json",
);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(wipe));
});

/** The store is read-only by construction; give the write bits back before cleanup. */
async function wipe(directory: string) {
  await chmod(directory, 0o755).catch(() => {});
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  )) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await wipe(target);
    else await chmod(target, 0o644).catch(() => {});
  }
  await rm(directory, { recursive: true, force: true });
}

async function stagingRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "linger-kan-root-helper-"));
  temporaryDirectories.push(root);
  return new KanPaths(root);
}

/** A fake helper binary the invoker may find, and one the invoker never executes. */
async function fakeHelperBinary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "linger-kan-helper-bin-"));
  temporaryDirectories.push(dir);
  const binary = path.join(dir, "kan-root-helper");
  await writeFile(binary, "#!/bin/sh\n", { mode: 0o755 });
  return binary;
}

function recordingExec(response: {
  stdout?: string;
  stderr?: string;
  fail?: boolean;
}): {
  exec: RootHelperExec;
  calls: { file: string; args: string[]; env?: NodeJS.ProcessEnv }[];
} {
  const calls: { file: string; args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const exec: RootHelperExec = async (file, args, options) => {
    calls.push({ file, args, env: options?.env });
    if (response.fail) {
      const err = new Error("Command failed") as Error & {
        stderr?: string;
        stdout?: string;
      };
      err.stderr = response.stderr ?? "";
      err.stdout = response.stdout ?? "";
      throw err;
    }
    return { stdout: response.stdout ?? "", stderr: response.stderr ?? "" };
  };
  return { exec, calls };
}

describe("root-helper invocation", () => {
  it("runs a live verb through sudo -n against the installed path", async () => {
    const binary = await fakeHelperBinary();
    process.env.KAN_ROOT_HELPER_PATH = binary;
    try {
      const paths = new KanPaths("/");
      const { exec, calls } = recordingExec({
        stdout: "install root: /opt/go\nok\n",
      });
      const notes = await runRootHelper(paths, "place", "go", "1.27.4", exec);
      expect(calls).toEqual([
        {
          file: "sudo",
          args: ["-n", binary, "place", "go", "1.27.4"],
          env: undefined,
        },
      ]);
      expect(notes).toEqual(["install root: /opt/go"]);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
    // Without the dev override the target is exactly the path the sudoers rule
    // names; sudo refuses any other one.
    expect(process.env.KAN_ROOT_HELPER_PATH).toBeUndefined();
  });

  it("runs a staging verb directly and hands over the staging root", async () => {
    const paths = await stagingRoot();
    const binary = await fakeHelperBinary();
    process.env.KAN_ROOT_HELPER_PATH = binary;
    try {
      const { exec, calls } = recordingExec({ stdout: "ok\n" });
      await runRootHelper(paths, "remove", "go", undefined, exec);
      expect(calls).toHaveLength(1);
      const call = calls[0]!;
      expect(call.file).toBe(binary);
      expect(call.args).toEqual(["remove", "go"]);
      expect(call.env?.PI_KAN_ROOT).toBe(paths.root);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
  });

  it("fails closed naming the image-bake step when the binary is missing", async () => {
    const paths = await stagingRoot();
    process.env.KAN_ROOT_HELPER_PATH = "/no/such/kan-root-helper";
    try {
      await expect(
        runRootHelper(paths, "place", "go", "1.27.4", recordingExec({}).exec),
      ).rejects.toThrow(ROOT_HELPER_INSTALL_STEP);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
  });

  it("fails closed when the run never reached the helper", async () => {
    const paths = await stagingRoot();
    const binary = await fakeHelperBinary();
    process.env.KAN_ROOT_HELPER_PATH = binary;
    try {
      // A missing sudoers rule shows up as a sudo refusal, never as an
      // operation error, so the image-bake step is what gets named.
      const { exec } = recordingExec({
        fail: true,
        stderr: "sudo: a password is required",
      });
      await expect(
        runRootHelper(paths, "place", "go", "1.27.4", exec),
      ).rejects.toThrow(ROOT_HELPER_INSTALL_STEP);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
  });

  it("surfaces the helper's own operation errors verbatim", async () => {
    const paths = await stagingRoot();
    const binary = await fakeHelperBinary();
    process.env.KAN_ROOT_HELPER_PATH = binary;
    try {
      const { exec } = recordingExec({
        fail: true,
        stderr:
          "kan-root-helper: store entry /var/lib/kan-agent/store/go/1 is missing",
      });
      await expect(
        runRootHelper(paths, "place", "go", "1", exec),
      ).rejects.toThrow(/store entry .* is missing/);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
  });

  it("reports the missing artifacts for a machine without the image-bake step", async () => {
    process.env.KAN_ROOT_HELPER_PATH = "/no/such/kan-root-helper";
    try {
      expect(rootHelperInstalled(new KanPaths("/"))).toBe(false);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
    expect(rootHelperMissing().message).toContain(ROOT_HELPER_INSTALL_STEP);
    expect(makeRootHelperRunner(new KanPaths("/"))).toBeTypeOf("function");
    // The dev override must not be able to rename what the sudoers rule names.
    delete process.env.KAN_ROOT_HELPER_PATH;
    const { rootHelperPath } =
      await import("../tools/kan-agent/root-helper.ts");
    expect(rootHelperPath(new KanPaths("/"))).toBe(ROOT_HELPER_PATH);
  });
});

describe("deploy pipeline wiring", () => {
  it("fails closed before any work when the helper is missing", async () => {
    const paths = await stagingRoot();
    process.env.KAN_ROOT_HELPER_PATH = "/no/such/kan-root-helper";
    try {
      const catalog = await loadCatalog();
      const outcome = await atomicDeployBinary(
        { component: "go", version: "1.27.4", artifact: "/no/such/artifact" },
        paths,
        catalog,
      );
      expect(outcome.kind).toBe("error");
      expect(outcome.text).toContain(ROOT_HELPER_INSTALL_STEP);
    } finally {
      delete process.env.KAN_ROOT_HELPER_PATH;
    }
  });

  it("hands the privileged tail to the helper and undoes a failed verify", async () => {
    const paths = await stagingRoot();
    const catalog = await loadCatalog();
    const artifact = await goTarball("1.27.4");
    const calls: string[][] = [];
    const runHelper = async (
      verb: string,
      component: string,
      version?: string,
    ) => {
      calls.push(version ? [verb, component, version] : [verb, component]);
      return [];
    };

    const first = await atomicDeployBinary(
      { component: "go", version: "1.27.4", artifact },
      paths,
      catalog,
      { runHelper },
    );
    // The helper is a spy, so nothing lands at the install root and the health
    // check cannot pass — exactly the undo path a real failed verify takes.
    expect(first.kind).toBe("error");
    expect(calls).toContainEqual(["place", "go", "1.27.4"]);
    // No parent generation exists yet, so the undo is a remove.
    expect(calls).toContainEqual(["remove", "go"]);
    expect(first.text).toContain("install root was removed");
  });

  it("rolls back to the parent version when a deploy with history fails", async () => {
    const paths = await stagingRoot();
    const catalog = await loadCatalog();
    const calls: string[][] = [];
    const runHelper = async (
      verb: string,
      component: string,
      version?: string,
    ) => {
      calls.push(version ? [verb, component, version] : [verb, component]);
      return [];
    };

    await atomicDeployBinary(
      {
        component: "go",
        version: "1.27.4",
        artifact: await goTarball("1.27.4"),
      },
      paths,
      catalog,
      { runHelper },
    );
    calls.length = 0;
    const second = await atomicDeployBinary(
      {
        component: "go",
        version: "1.27.3",
        artifact: await goTarball("1.27.3"),
      },
      paths,
      catalog,
      { runHelper },
    );
    expect(second.kind).toBe("error");
    expect(calls).toContainEqual(["place", "go", "1.27.3"]);
    expect(calls).toContainEqual(["rollback", "go", "1.27.4"]);
    expect(second.text).toContain("rolled back to generation 1");
  });

  it("rolls a generation back through the helper", async () => {
    const paths = await stagingRoot();
    const catalog = await loadCatalog();
    const calls: string[][] = [];
    const runHelper = async (
      verb: string,
      component: string,
      version?: string,
    ) => {
      calls.push(version ? [verb, component, version] : [verb, component]);
      return [];
    };

    await atomicDeployBinary(
      {
        component: "go",
        version: "1.27.4",
        artifact: await goTarball("1.27.4"),
      },
      paths,
      catalog,
      { runHelper },
    );
    calls.length = 0;
    const outcome = await systemRollback(
      { component: "go", generation: "1" },
      paths,
      catalog,
      { runHelper },
    );
    expect(outcome.kind).toBe("ok");
    expect(calls).toEqual([["rollback", "go", "1.27.4"]]);
    expect(outcome.text).toContain("to_generation: 1");
  });
});

async function loadCatalog(): Promise<ComponentCatalog> {
  const raw = JSON.parse(await readFile(catalogJson, "utf8")) as {
    components: CatalogEntry[];
  };
  return new ComponentCatalog(raw.components, { free_space_preflight_mb: 0 });
}

/** The fetched-package fixture: a tarball with one top-level tool tree. */
async function goTarball(version: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "linger-kan-tarball-"));
  temporaryDirectories.push(dir);
  const top = path.join(dir, "go");
  await mkdir(path.join(top, "bin"), { recursive: true });
  await writeFile(path.join(top, "bin", "go"), "#!/bin/sh\necho fake go\n", {
    mode: 0o755,
  });
  const artifact = path.join(dir, `go${version}.linux-amd64.tar.gz`);
  await execFileAsync("tar", ["-czf", artifact, "-C", dir, "go"]);
  return artifact;
}
