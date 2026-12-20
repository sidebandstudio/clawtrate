// Architectural lint guardrails: oxlint keeps shared core free of Node/DOM APIs and keeps
// machines isolated to its transport; checkMachinesBoxGuard enforces boxNamed routing.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMachinesBoxGuard, lintBins } from "../tools/lint.ts";
import { tempDir } from "./temp-dir.ts";

const ROOT = join(import.meta.dirname, "..");

function oxlintInTemp(relPath: string, code: string): { status: number | null; output: string } {
  const dir = tempDir("oxlint-guard-");
  copyFileSync(join(ROOT, ".oxlintrc.json"), join(dir, ".oxlintrc.json"));
  const file = join(dir, relPath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, code);
  const res = spawnSync(process.execPath, [lintBins.oxlint, relPath], {
    cwd: dir,
    encoding: "utf8",
  });
  return { status: res.status, output: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

function lintCheckout(): string {
  const dir = tempDir("lint checkout-");
  mkdirSync(join(dir, "tools"));
  mkdirSync(join(dir, "packages/machines/src"), { recursive: true });
  mkdirSync(join(dir, "node_modules"));
  for (const name of ["typescript", "oxlint", "oxfmt"]) {
    symlinkSync(join(ROOT, "node_modules", name), join(dir, "node_modules", name), "junction");
  }
  for (const file of ["tools/lint.ts", ".oxlintrc.json", ".oxfmtrc.json"]) {
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  return dir;
}

describe("lint guardrails", () => {
  it("blocks Node imports and globals in packages/core/src outside src/node", () => {
    const blocked = oxlintInTemp(
      "packages/core/src/probe.ts",
      'import fs from "node:fs";\nexport const v = [fs, process.env];\n',
    );
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain("no-restricted-imports");
    expect(blocked.output).toContain("no-restricted-globals");

    const allowed = oxlintInTemp(
      "packages/core/src/node/spaced & allowed.ts",
      'import fs from "node:fs";\nexport const v = [fs, process.env];\n',
    );
    expect(allowed.status, allowed.output).toBe(0);
  });

  it("blocks non-transport imports and globals in packages/machines/src", () => {
    const blocked = oxlintInTemp(
      "packages/machines/src/probe.ts",
      'import { z } from "zod";\nexport const v = [z, fetch];\n',
    );
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain("no-restricted-imports");
    expect(blocked.output).toContain("no-restricted-globals");

    const allowed = oxlintInTemp(
      "packages/machines/src/probe.ts",
      'import { a } from "./box.ts";\nimport { b } from "@clawtrate/engine/version";\nexport const v = [a, b];\n',
    );
    expect(allowed.status, allowed.output).toBe(0);
  });

  it("#2110: lint reports both tools' failures in a checkout with spaces and no shell shims", () => {
    const dir = lintCheckout();
    writeFileSync(join(dir, "unused.js"), "const unused = 1;\n");
    writeFileSync(join(dir, "bad format.json"), '{"value":1}\n');

    const result = spawnSync(process.execPath, ["tools/lint.ts"], { cwd: dir, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("[oxlint] exited with 1");
    expect(result.stderr).toContain("no-unused-vars");
    expect(result.stderr).toContain("[oxfmt] exited with 1");
    expect(result.stderr).toContain("bad format.json");
  });

  it("#2110: check:changed checks Unicode and leading-dash paths as individual files", () => {
    const dir = lintCheckout();
    copyFileSync(join(ROOT, "tools/check-changed.ts"), join(dir, "tools/check-changed.ts"));
    writeFileSync(join(dir, ".gitignore"), ".*\ntools/\nnode_modules/\n");
    mkdirSync(join(dir, "apps/demo"), { recursive: true });
    const files = ["--probe.ts", "apps/demo/東京 & space.ts"];
    for (const file of files) writeFileSync(join(dir, file), "export const value = 1;\n");

    // Run the real linters and record the workspace filters and related test arguments.
    const recordArgs = "console.log(JSON.stringify(process.argv.slice(2)));\n";
    writeFileSync(join(dir, "tools/typecheck.ts"), recordArgs);
    mkdirSync(join(dir, "node_modules/vitest"));
    writeFileSync(join(dir, "node_modules/vitest/vitest.mjs"), recordArgs);

    // The index and HEAD must agree, or every missing tracked file counts as a deletion.
    const env = {
      ...process.env,
      GIT_DIR: join(dir, ".git"),
      GIT_WORK_TREE: dir,
      GIT_INDEX_FILE: join(dir, ".git/index"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(dir, ".git/empty"),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.quotePath",
      GIT_CONFIG_VALUE_0: "true",
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env });
    git("init", "-q");
    git("-c", "user.name=Test", "-c", "user.email=test", "commit", "--allow-empty", "-qm", "base");
    const result = spawnSync(process.execPath, ["tools/check-changed.ts", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      env,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain(JSON.stringify(["tsconfig.json", "apps/demo/"]));
    expect(result.stdout).toContain(
      JSON.stringify([
        "related",
        "--run",
        "--passWithNoTests",
        ...files.map((file) => `./${file}`),
      ]),
    );
  });

  it("rejects direct transport calls outside box.ts and passes on real machines sources", () => {
    expect(checkMachinesBoxGuard()).toEqual([]);
    const dir = tempDir("machines-guard-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "box.ts"), "export const ok = (t: { run(): void }) => t.run();\n");
    writeFileSync(join(dir, "good.ts"), "export const ok = (box: { run(): void }) => box.run();\n");
    writeFileSync(
      join(dir, "bad.ts"),
      "export const nope = (transport: { run(): void }) => transport.run();\n",
    );
    const found = checkMachinesBoxGuard(dir);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("bad.ts:1:53");
  });
});
