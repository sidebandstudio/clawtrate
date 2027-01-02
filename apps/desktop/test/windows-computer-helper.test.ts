// The Windows computer helper (#2880) away from Windows: its rules and request reader under the
// address and undefined-behaviour sanitizers, and proof that no build packages it. The Windows CI
// job builds and runs it with the Microsoft compiler (test/computer-helper.windows.test.ts).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { AfterPackContext } from "electron-builder";
import { expect, it, vi } from "vitest";
import { afterPack, builderConfig } from "../packaging/config.ts";
import { windowsSigningRequested } from "../packaging/signing.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const native = join(import.meta.dirname, "windows");
const APP = join(import.meta.dirname, "..");
const ROOT = join(APP, "..", "..");

function compile(source: string, output: string) {
  execFileSync("cc", [
    "-std=c17",
    "-Wall",
    "-Wextra",
    "-Wpedantic",
    "-Wshadow",
    "-Werror",
    "-g",
    "-O1",
    "-fsanitize=address,undefined",
    "-fno-sanitize-recover=all",
    join(native, source),
    "-o",
    output,
  ]);
}

it.skipIf(process.platform === "win32")(
  "#2880: the Windows computer helper's rules hold on made-up facts, with every fact that can refuse refusing",
  () => {
    const test = join(tempDir("computer-helper-"), "rules");
    compile("computer-helper-rules.c", test);
    execFileSync(test, [], { stdio: "pipe" });
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "#2880: the Windows computer helper's request reader takes changed, random and made-up lines without a fault",
  () => {
    const test = join(tempDir("computer-helper-"), "fuzz");
    compile("computer-helper-fuzz.c", test);
    const out = execFileSync(test, ["3", "2880"], { encoding: "utf8", stdio: "pipe" });
    const [, lines = "0", good = "0"] = /^(\d+) lines, (\d+) read as good$/m.exec(out) ?? [];
    expect(Number(lines)).toBeGreaterThan(10_000);
    expect(Number(good)).toBeGreaterThan(Number(lines) / 20);
  },
  60_000,
);

/** Every file under a folder, as paths relative to the repository. */
function files(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => relative(ROOT, path).split("\\").join("/"));
}

it("#2880: no ordinary or release build packages the Windows computer helper", async () => {
  const signed = { WIN_CSC_LINK: "made-up.pfx", WIN_CSC_KEY_PASSWORD: "made-up-value" };
  expect(windowsSigningRequested(signed)).toBe(true);
  for (const env of [{}, signed]) {
    const config = builderConfig(env, "45.7.0");
    expect(JSON.stringify(config)).not.toMatch(/computer-helper|packaging\/windows/);
    expect(config).not.toHaveProperty("extraResources");
    expect(config).not.toHaveProperty("extraFiles");
    expect(config.win).not.toHaveProperty("extraResources");
    expect(config.win).not.toHaveProperty("extraFiles");
    // What a Windows build does after packing: the fuses, and nothing written beside the app.
    const out = tempDir("computer-helper-pack-");
    const addElectronFuses = vi.fn();
    const context = {
      electronPlatformName: "win32",
      appOutDir: out,
      packager: { addElectronFuses },
    };
    await afterPack(env)(context as unknown as AfterPackContext);
    expect(addElectronFuses).toHaveBeenCalledOnce();
    expect(readdirSync(out)).toEqual([]);
  }
  // Nothing the app, its builds or its engine are made from names the helper.
  const sources = [
    ...files(join(APP, "src")),
    ...files(join(APP, "packaging")).filter((path) => !path.includes("/packaging/windows/")),
    ...files(join(ROOT, "packages", "engine", "src")),
    ...files(join(ROOT, "packages", "engine", "scripts")),
    "apps/desktop/electron.vite.config.ts",
    "apps/desktop/package.json",
  ];
  expect(sources.length).toBeGreaterThan(100);
  const naming = sources.filter((path) =>
    /computer-helper/.test(readFileSync(join(ROOT, path), "utf8")),
  );
  expect(naming).toEqual([]);
});
