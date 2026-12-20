import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { checkChanged } from "../tools/check-changed.ts";
import { discoverConfigs } from "../tools/typecheck.ts";
import { tempDir } from "./temp-dir.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

// Use real Git paths and record what each check would run, without nesting test runners.
function repository() {
  for (const name of [
    "CI",
    "CLAWTRATE_REAL_AGENTS",
    "CLAWTRATE_TEST_EXCLUDE",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
  ])
    vi.stubEnv(name, undefined);
  const cwd = tempDir("changed-");
  const put = (name: string, content = "") => {
    const file = join(cwd, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(cwd, ".git/empty") },
    });
  git("init", "-q");
  put(".gitignore", "node_modules/\n");
  put("packages/sample/src/index.ts");
  put("node_modules/.modules.yaml");
  put("node_modules/.pnpm/lock.yaml");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "base");
  const run = async (args: string[] = [], action?: () => void) => {
    const calls: Record<string, string[]> = {};
    await checkChanged(cwd, ["HEAD", ...args], (name, _script, options) => {
      calls[name] = options;
      action?.();
    });
    return calls;
  };
  return { cwd, put, run, git };
}

test("#2761: a test edit runs that test and the root typecheck, then reuses the pass until an input changes", async () => {
  const { put, run } = repository();
  put("test/one file é.test.ts", "first");
  const calls = await run();
  expect(calls.oxlint).toEqual(["./test/one file é.test.ts"]);
  expect(discoverConfigs(calls.typecheck!)).toEqual(["tsconfig.json"]);
  expect(calls.vitest?.slice(0, 2)).toEqual(["run", "./test/one file é.test.ts"]);
  expect(await run()).toEqual({});
  put("test/one file é.test.ts", "other");
  expect(await run()).toEqual(calls);
  put("node_modules/.pnpm/lock.yaml", "new install");
  expect(await run()).toEqual(calls);
});

test("#2761: CI always checks and a failed fresh check revokes an earlier pass", async () => {
  const { put, run } = repository();
  put("README.md");
  const calls = await run();
  vi.stubEnv("CI", "true");
  expect(await run()).toEqual(calls);
  vi.stubEnv("CI", undefined);
  await expect(
    run(["--fresh"], () => {
      throw new Error("check failed");
    }),
  ).rejects.toThrow("check failed");
  expect(await run()).toEqual(calls);
});

test("#2761: staging a new file rechecks guards that enumerate tracked files", async () => {
  const { put, git, run } = repository();
  put("test/new.test.ts");
  const before = await run();
  git("add", "test/new.test.ts");
  expect(await run()).toEqual(before);
  expect(await run()).toEqual({});
});

test("#2761: edits made during a check need a new pass", async () => {
  const { put, run } = repository();
  put("readme.md");
  await expect(run([], () => put("later.ts"))).rejects.toThrow("Inputs changed");
  expect((await run()).vitest).toContain("./later.ts");
});

test("#2761: removing a source or staging its rename checks all projects and tests", async () => {
  const { cwd, run, git } = repository();
  renameSync(join(cwd, "packages/sample/src/index.ts"), join(cwd, "moved.ts"));
  git("add", "-A");
  const calls = await run();
  expect(calls.oxlint).toContain("./moved.ts");
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest?.[0]).toBe("run");
  rmSync(join(cwd, "moved.ts"));
  expect((await run()).vitest?.[0]).toBe("run");
});

test("#2761: a package test stays in its workspace and a shared source checks dependents", async () => {
  const { put, run } = repository();
  put("packages/sample/test/edit.test.ts");
  const scoped = await run();
  expect(scoped.typecheck).toEqual(["packages/sample/"]);
  expect(scoped.vitest?.[0]).toBe("run");
  put("packages/sample/src/index.ts", "export const value = 1;");
  const shared = await run();
  expect(shared.typecheck).toEqual([]);
  expect(shared.vitest?.[0]).toBe("related");
});

test("#2761: editing a checked test reruns it without rechecking unchanged sources", async () => {
  const { put, run } = repository();
  put("packages/sample/src/index.ts", "export const n = 1;");
  put("test/first.test.ts", "one");
  put("test/second.test.ts", "two");
  const broad = await run();
  expect(broad.vitest?.[0]).toBe("related");
  put("test/second.test.ts", "new");
  await expect(
    run([], () => {
      throw new Error("edited test failed");
    }),
  ).rejects.toThrow("edited test failed");
  const edit = await run();
  expect(edit.oxlint).toEqual(["./test/second.test.ts"]);
  expect(edit.typecheck).toEqual(["tsconfig.json"]);
  expect(edit.vitest).toEqual(["run", "./test/second.test.ts"]);
  expect(await run()).toEqual({});
  expect(await run(["--fresh"])).toEqual(broad);
  put("packages/sample/src/index.ts", "export const n = 2;");
  expect(await run()).toEqual(broad);
});

test("#2761: project settings check the full graph and test exclusions never seed a pass", async () => {
  const { put, run } = repository();
  put("tsconfig.base.json", "{}");
  vi.stubEnv("CLAWTRATE_TEST_EXCLUDE", "test/example.test.ts");
  expect((await run()).vitest).toEqual(["run"]);
  vi.stubEnv("CLAWTRATE_TEST_EXCLUDE", undefined);
  const calls = await run();
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest).toEqual(["run"]);
  expect(await run()).toEqual({});
});

test("#2761: an unknown typecheck filter cannot pass by running zero projects", () => {
  expect(() => discoverConfigs(["packages/missing/"])).toThrow("No typecheck config");
});
