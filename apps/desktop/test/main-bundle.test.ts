// The packaged app carries no node_modules (packaging/config.ts), and the
// update check builds the app into a temporary folder that reaches none, so the
// desktop main process may require no package at run time: every package it
// imports, through every module it reaches, is one the build bundles
// (electron.vite.config.ts), Electron's own, or Node's.

import { readFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import config from "../electron.vite.config.ts";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every package a module and its relative imports bring in, type-only imports aside. With
 * `startup`, only what loads with the module: an `import()` waits, and the workspace's own packages
 * are followed too, each by its package's exports, as the build bundles them.
 */
function importsOf(entry: string, startup = false) {
  const seen = new Set<string>();
  const found = new Map<string, string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+"([^"]+)"|^\s*import\s+"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gm,
    )) {
      if (startup && match[3] !== undefined) continue;
      const specifier = (match[1] ?? match[2] ?? match[3])!;
      if (specifier.startsWith(".")) visit(resolve(dirname(file), specifier));
      else if (startup && specifier.startsWith("@clawtrate/"))
        visit(createRequire(file).resolve(specifier));
      else found.set(specifier, file);
    }
  };
  visit(entry);
  return { modules: seen, packages: found };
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
  let main: ReturnType<typeof importsOf>;
  let engine: ReturnType<typeof importsOf>;
  beforeAll(() => {
    main = importsOf(resolve(DESKTOP, "src/main/index.ts"));
    engine = importsOf(resolve(DESKTOP, "src/engine/utility.ts"));
  });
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
    expect(required(main.packages)).toEqual([]);
    // The walk reaches the engine's sockets, which need `ws`.
    expect(main.packages.get("ws")).toMatch(/(same-computer|engine-runtime|machine-socket)\.ts$/);
    expect(bundled.has("ws")).toBe(true);
  });

  it("#3856: the desktop loads its engine without the web preview's gateway client", () => {
    expect(main.modules).toContain(resolve(DESKTOP, "src/host/engine-runtime.ts"));
    expect(main.modules).not.toContain(resolve(DESKTOP, "src/host/runtime.ts"));
  });

  it("#3860: the window's process starts without the engine, which its own process loads", () => {
    const engineSource = resolve(DESKTOP, "../../packages/engine/src");
    const whole = [resolve(engineSource, "index.ts"), resolve(engineSource, "start.ts")];
    const window = importsOf(resolve(DESKTOP, "src/main/index.ts"), true).modules;
    // The walk goes into the engine's package: the window's process loads its small entries.
    expect(window).toContain(resolve(engineSource, "update-keys.ts"));
    expect(whole.filter((file) => window.has(file))).toEqual([]);
    const own = importsOf(resolve(DESKTOP, "src/engine/utility.ts"), true).modules;
    expect(whole.filter((file) => own.has(file))).toEqual(whole);
  });

  it("asks a running engine something without loading the engine", () => {
    const { modules, packages } = importsOf(
      resolve(DESKTOP, "../../packages/engine/src/control-client.ts"),
    );
    expect(modules.size).toBe(1);
    expect([...packages.keys()].sort()).toEqual(["node:fs", "node:net", "node:path"]);
    const { exports } = JSON.parse(
      readFileSync(resolve(DESKTOP, "../../packages/engine/package.json"), "utf8"),
    ) as { exports: Record<string, string> };
    expect(exports["./control"]).toBe("./src/control-client.ts");
    expect(main.modules).toContain(resolve(DESKTOP, "src/host/same-computer.ts"));
    const engine = [...importsOf(resolve(DESKTOP, "src/host/same-computer.ts")).packages.keys()];
    expect(engine.filter((name) => name.startsWith("@clawtrate/engine"))).toEqual([
      "@clawtrate/engine/control",
      "@clawtrate/engine/lan-addresses",
      "@clawtrate/engine/key-check",
    ]);
    // The check of an engine's key loads the key's own file and its words, and no more.
    const source = resolve(DESKTOP, "../../packages/engine/src");
    const check = importsOf(resolve(source, "key-check.ts"));
    expect([...check.modules].map((file) => file.slice(source.length + 1)).sort()).toEqual([
      "key-check.ts",
      "key-words.ts",
      "lan/key.ts",
      "shell-word.ts",
    ]);
  });

  it("#4124: looking for this Mac's background engine doesn't load the engine", () => {
    const look = importsOf(resolve(DESKTOP, "src/host/this-mac.ts"), true).modules;
    const engineSource = resolve(DESKTOP, "../../packages/engine/src");
    expect(look).toContain(resolve(engineSource, "control-client.ts"));
    expect(look).not.toContain(resolve(engineSource, "index.ts"));
    expect(look).not.toContain(resolve(engineSource, "start.ts"));
  });

  it("builds the app, its engine and the thread beside its icon as its only entries", () => {
    expect(build?.rolldownOptions?.input).toEqual({
      index: "src/main/index.ts",
      engine: "src/engine/utility.ts",
      "icon-watch-thread": "src/main/icon-watch-thread.ts",
    });
  });

  // electron-vite's shim puts `const require`, `__filename` and `__dirname` at the top of a
  // built chunk that uses them, after the bundler has named its bindings: a module that declares
  // one of them at its own top makes the chunk fail to load, and the app opens no window.
  it("declares none of the names the module shim adds at the top of a chunk", () => {
    const modules = new Set([...main.modules, ...engine.modules]);
    expect(modules.size).toBeGreaterThan(50);
    const declaring = [...modules].filter((file) =>
      /^(?:export\s+)?(?:const|let|var|function|class)\s+(?:require|__filename|__dirname)\b/m.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(declaring).toEqual([]);
  });

  it("builds the engine's process as an entry of its own, needing no package at run time", () => {
    expect(required(engine.packages)).toEqual([]);
  });
});
