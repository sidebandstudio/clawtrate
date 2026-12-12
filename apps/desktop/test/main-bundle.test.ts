// The packaged app carries no node_modules (packaging/config.ts), and the
// update check builds the app into a temporary folder that reaches none, so the
// desktop main process may require no package at run time: every package it
// imports, through every module it reaches, is one the build bundles
// (electron.vite.config.ts), Electron's own, or Node's.

import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config from "../electron.vite.config.ts";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Every package a module and its relative imports bring in, type-only imports aside. */
function packagesOf(entry: string, seen = new Set<string>()): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+"([^"]+)"|^\s*import\s+"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gm,
    )) {
      const specifier = (match[1] ?? match[2] ?? match[3])!;
      if (specifier.startsWith(".")) visit(resolve(dirname(file), specifier));
      else found.set(specifier, file);
    }
  };
  visit(entry);
  return found;
}

/** A specifier's package: `@scope/name` or `name`. */
function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

type MainBuild = {
  externalizeDeps?: { exclude?: string[] };
  rolldownOptions?: { input?: Record<string, string> };
};

describe("the desktop main bundle", () => {
  const build = (config as { main?: { build?: MainBuild } }).main?.build;
  const bundled = new Set(build?.externalizeDeps?.exclude ?? []);
  const required = (packages: Map<string, string>) =>
    [...packages].filter(([specifier]) => {
      const name = packageName(specifier);
      return (
        !bundled.has(name) &&
        name !== "electron" &&
        !specifier.startsWith("node:") &&
        !builtinModules.includes(name)
      );
    });

  it("requires no package at run time: each one it imports is bundled, Electron's or Node's", () => {
    const packages = packagesOf(resolve(DESKTOP, "src/main/index.ts"));
    expect(required(packages)).toEqual([]);
    // The walk reaches the engine's sockets, which need `ws`.
    expect(packages.get("ws")).toMatch(/(index|engine-runtime|machine-socket)\.ts$/);
    expect(bundled.has("ws")).toBe(true);
  });

  it("builds the settings reader's parse worker as an entry of its own, with `json5` in it", () => {
    expect(build?.rolldownOptions?.input).toEqual({
      index: "src/main/index.ts",
      "settings-parse": "src/setup/settings-parse.ts",
      engine: "src/engine/utility.ts",
    });
    const packages = packagesOf(resolve(DESKTOP, "src/setup/settings-parse.ts"));
    expect(required(packages)).toEqual([]);
    expect(packages.get("json5")).toMatch(/settings-extract\.ts$/);
    expect(bundled.has("json5")).toBe(true);
  });

  // electron-vite's shim puts `const require`, `__filename` and `__dirname` at the top of a
  // built chunk that uses them, after the bundler has named its bindings: a module that declares
  // one of them at its own top makes the chunk fail to load, and the app opens no window.
  it("declares none of the names the module shim adds at the top of a chunk", () => {
    const modules = new Set<string>();
    for (const entry of Object.values(build?.rolldownOptions?.input ?? {}))
      packagesOf(resolve(DESKTOP, entry), modules);
    expect(modules.size).toBeGreaterThan(50);
    const declaring = [...modules].filter((file) =>
      /^(?:export\s+)?(?:const|let|var|function|class)\s+(?:require|__filename|__dirname)\b/m.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(declaring).toEqual([]);
  });

  it("builds the engine's process as an entry of its own, needing no package at run time", () => {
    expect(required(packagesOf(resolve(DESKTOP, "src/engine/utility.ts")))).toEqual([]);
  });
});
