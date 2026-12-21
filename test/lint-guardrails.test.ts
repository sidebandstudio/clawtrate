// Architectural lint guardrails: oxlint keeps shared core free of Node/DOM APIs and keeps
// machines isolated to its transport; checkMachinesBoxGuard enforces boxNamed routing.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMachinesBoxGuard } from "../tools/lint.ts";
import { tempDir } from "./temp-dir.ts";

const ROOT = join(import.meta.dirname, "..");

function oxlintInTemp(relPath: string, code: string): { status: number | null; output: string } {
  const dir = tempDir("oxlint-guard-");
  copyFileSync(join(ROOT, ".oxlintrc.json"), join(dir, ".oxlintrc.json"));
  const file = join(dir, relPath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, code);
  const bin = join(
    ROOT,
    "node_modules/.bin",
    process.platform === "win32" ? "oxlint.cmd" : "oxlint",
  );
  const res = spawnSync(bin, [relPath], {
    cwd: dir,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return { status: res.status, output: `${res.stdout ?? ""}${res.stderr ?? ""}` };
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
      "packages/core/src/node/probe.ts",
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
