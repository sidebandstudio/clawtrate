// How packaging compiles connections.node, with a stand-in for the compiler.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type * as FileSystem from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import type { AfterPackContext } from "electron-builder";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { afterPack } from "../packaging/config.ts";
import {
  buildConnections,
  releaseConnections,
  RELEASE_CONNECTION_VARIABLES,
  takeConnections,
} from "../packaging/connections.ts";
import type * as Haptics from "../packaging/haptics.ts";
import { ENGINE_PATCHELF_VERSION } from "../packaging/engine-pins.ts";
import { run } from "../packaging/release-beta.ts";
import { holdsValue, SETTING_NAMES, SETTINGS } from "./fixtures/launches.ts";

vi.mock("../packaging/haptics.ts", async (original) => ({
  ...(await original<typeof Haptics>()),
  nodeHeaders: () => "/headers",
}));

// In place of electron-builder: it says what the tools it starts would be given, and stops there.
vi.mock("electron-builder", () => {
  const platform = { createTarget: () => new Map() };
  return {
    Platform: { MAC: platform, WINDOWS: platform },
    build: () => {
      const { OTHER, ...env } = process.env;
      const named = Object.keys(env).filter((name) => name.startsWith("CLAWTRATE_RELEASE_GOOGLE"));
      throw new Error(`OTHER=${OTHER}, and ${named.join(" ") || "no setting"}`);
    },
  };
});
// The bundler's output, which packaging looks for first, is there.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof FileSystem>();
  const existsSync = (path: string) =>
    /[\\/]out[\\/](main|preload|renderer)[\\/]/.test(path) || fs.existsSync(path);
  return { ...fs, existsSync, default: { ...fs, existsSync } };
});

/** The builds' temporary folder, the folder the module goes to, and one for what the test keeps. */
let temp: string;
let out: string;
let kept: string;
beforeEach(() => {
  temp = tempDir("connections-build-test-");
  out = tempDir("connections-build-out-");
  kept = tempDir("connections-build-kept-");
  vi.stubEnv("TMPDIR", temp);
  onTestFinished(() => void vi.unstubAllEnvs());
});

const own = {
  CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
  CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
  CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail",
};
const early = {
  CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "calendar",
};
const VALUES = /test-desktop-client|made-up|early-client/;

/** Every file under `folder` that holds a value. */
const holding = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((file) => statSync(file).isFile() && VALUES.test(readFileSync(file, "latin1")));

/**
 * A stand-in for xcrun. It notes how it was called, writes what it read to its output and, as
 * clang does, to a piece in its TMPDIR. Then it ends, fails quoting what it read, or never ends and
 * writes more pieces, as a child of its own does.
 */
function xcrun(then: "ends" | "fails" | "hangs"): string {
  const file = join(kept, "xcrun.cjs");
  const code = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const temp = process.env.TMPDIR;
let input = "";
process.stdin.setEncoding("utf8").on("data", (text) => (input += text)).on("end", () => {
  const named = Object.keys(process.env).filter((name) => name.startsWith("CLAWTRATE_RELEASE_"));
  const mode = fs.statSync(temp).mode & 0o777;
  fs.appendFileSync(${JSON.stringify(join(kept, "calls"))}, JSON.stringify({ args, input, temp, mode, named }) + "\\n");
  const slices = args[0] === "lipo" ? args.slice(2, 4).map((each) => fs.readFileSync(each, "utf8")).join("") : "";
  fs.writeFileSync(args.at(-1), slices + input);
  fs.writeFileSync(join(temp, "piece.o"), input);
  if (${JSON.stringify(then)} === "fails") {
    console.error("error: " + input);
    console.log(input);
    process.exit(1);
  }
  if (${JSON.stringify(then)} === "hangs") {
    const more = 'let n = 0; setInterval(() => require("node:fs").writeFileSync(process.argv[1] + n++, process.argv[2]), 1)';
    const child = require("node:child_process").spawn(process.execPath, ["-e", more, join(temp, "more"), input]);
    fs.writeFileSync(${JSON.stringify(join(kept, "pids"))}, process.pid + " " + child.pid);
    setInterval(() => {}, 1000);
  }
});
`;
  writeFileSync(file, code.replaceAll("\\\\n", "\\n"), { mode: 0o755 });
  return file;
}
interface Call {
  args: string[];
  input: string;
  temp: string;
  mode: number;
  named: string[];
}
const calls = (): Call[] =>
  readFileSync(join(kept, "calls"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call);
const posix = it.skipIf(process.platform === "win32");

posix(
  "#4249: the compiler reads the settings from its input, and its own pieces stay in a private folder that is gone once it ends",
  async () => {
    const env = { ...own, ...early };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    await buildConnections(
      join(out, "connections.node"),
      takeConnections(process.env),
      xcrun("ends"),
    );
    const source = join(import.meta.dirname, "../packaging/mac/connections.m");
    const said = `#define CLAWTRATE_CONNECTIONS ${JSON.stringify(releaseConnections(env))}\n#include ${JSON.stringify(source)}\n`;
    const made = calls();
    expect(made.map(({ args, input }) => [args[0], input])).toEqual([
      ["clang", said],
      ["clang", said],
      ["lipo", ""],
    ]);
    for (const call of made) {
      expect(call.args.join(" ")).not.toMatch(VALUES);
      expect(call.named).toEqual([]);
      expect(call.temp.startsWith(temp)).toBe(true);
      expect(call.mode).toBe(0o700);
    }
    // The module itself holds them, and nothing else does.
    expect(holding(out)).toEqual([join(out, "connections.node")]);
    expect(readdirSync(out)).toEqual(["connections.node"]);
    expect(readdirSync(temp)).toEqual([]);
  },
);

posix(
  "#4249: a failed compile keeps the compiler's words without a client, hides them with one, and leaves no file",
  async () => {
    const failure = (env: NodeJS.ProcessEnv) =>
      buildConnections(join(out, "connections.node"), env, xcrun("fails")).then(
        () => "",
        (error: unknown) => inspect(error, { depth: null }),
      );
    // A group alone carries no client.
    for (const env of [{}, { CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail" }])
      expect(await failure(env)).toContain("error: #define CLAWTRATE_CONNECTIONS");
    for (const env of [own, early]) {
      const printed = await failure(env);
      expect(printed).toContain(
        "connections.node could not be compiled (exit 1). To read the compiler's words, build without Google sign-in settings.",
      );
      expect(printed).not.toMatch(VALUES);
    }
    expect(readdirSync(temp)).toEqual([]);
    expect(readdirSync(out)).toEqual([]);
  },
);

/** Whether the process is still there. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What else listens for the signal, as code: nothing, or one that ends the process its own way. */
const LISTENERS = {
  "": () => "",
  ", where another listener exits,": (signal: string) =>
    `process.on("${signal}", () => process.exit(130));`,
  // As electron-builder's own, which ends what it started first.
  ", where one that listens once exits later,": (signal: string) =>
    `process.once("${signal}", () => setTimeout(() => process.exit(130), 300));`,
};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  for (const [other, listener] of Object.entries(LISTENERS))
    posix(
      `#4249: a build stopped by ${signal}${other} ends the compiler and leaves no file or line with a value`,
      async () => {
        // Node's headers, as beside a real Node.
        mkdirSync(join(kept, "include/node"), { recursive: true });
        writeFileSync(join(kept, "include/node/node_api.h"), "");
        const script = join(kept, "build.mts");
        const packaging = join(import.meta.dirname, "../packaging/connections.ts");
        writeFileSync(
          script,
          `import { buildConnections, takeConnections } from ${JSON.stringify(packaging)};
process.execPath = ${JSON.stringify(join(kept, "bin/node"))};
${listener(signal)}
await buildConnections(${JSON.stringify(join(out, "connections.node"))}, takeConnections(process.env), ${JSON.stringify(xcrun("hangs"))}).catch(() => new Promise(() => {}));
`,
        );
        const build = spawn(process.execPath, [script], {
          env: { ...process.env, ...own, ...early },
        });
        let said = "";
        for (const stream of [build.stdout, build.stderr])
          stream.setEncoding("utf8").on("data", (text: string) => (said += text));
        const ended = new Promise<unknown[]>((resolve) =>
          build.once("close", (...how) => resolve(how)),
        );
        await vi.waitFor(() => expect(existsSync(join(kept, "pids")), said).toBe(true), 10_000);
        await vi.waitFor(() => expect(holding(temp).length).toBeGreaterThan(3), 10_000);
        const pids = readFileSync(join(kept, "pids"), "utf8").split(" ").map(Number);
        // A build that failed to end them leaves none of them behind all the same.
        onTestFinished(() => {
          for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
        });
        build.kill(signal);
        expect(await ended).toEqual(other ? [130, null] : [null, signal]);
        expect(readdirSync(temp)).toEqual([]);
        expect(readdirSync(out)).toEqual([]);
        expect(said).not.toMatch(VALUES);
        await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]));
      },
    );

posix("#4249: what packaging takes out of its environment, no program it starts is given", () => {
  for (const [name, value] of Object.entries({ ...SETTINGS, OTHER: "kept" }))
    vi.stubEnv(name, value);
  expect(takeConnections(process.env)).toMatchObject({ ...SETTINGS, OTHER: "kept" });
  const tool = run("/usr/bin/env", []).stdout;
  expect(tool).toContain("OTHER=kept");
  expect(tool).not.toMatch(/CLAWTRATE_RELEASE_GOOGLE/);
  expect(holdsValue(tool)).toBe(false);
});

/**
 * Puts a stand-in for each of `tools` in `kept`: it notes its name, its first argument and the
 * settings it sees, by their names alone, then runs its own line of shell.
 */
function standIns(tools: Record<string, string>) {
  const values = Object.entries(SETTINGS).filter(([name]) => !name.endsWith("GROUPS"));
  for (const [tool, then] of Object.entries(tools))
    writeFileSync(
      join(kept, tool),
      `#!/bin/sh
{
  echo "${tool} $1:"
  env | sed -n 's/^\\(CLAWTRATE_RELEASE_GOOGLE[A-Z_]*\\)=.*/\\1/p' | sort
${values.map(([name, value]) => `  case "$*" in *${value}*) echo "${name} in its arguments";; esac`).join("\n")}
} >> '${join(kept, "seen")}'
${then}
`,
      { mode: 0o755 },
    );
  return () => readFileSync(join(kept, "seen"), "utf8").trim().split("\n");
}

posix.each([
  [
    "the engine's packaging",
    "engine-package.ts",
    () => [
      ...["--version", "0.0.0-test.1", "--targets", "linux-x64", "--unsigned"],
      ...["--out", join(out, "engine")],
    ],
    ["patchelf --version:", "git rev-parse:", "pnpm engine:build:"],
    "pnpm engine:build failed.",
  ],
  [
    "a release",
    "release-beta.ts",
    () => ["--withdraw", "0.2.1"],
    ["gh api:"],
    "Could not read the repository's releases from GitHub.",
  ],
] as const)(
  "#4249: %s, run as its own command, gives none of the settings to the tools it starts",
  (_, script, args, started, said) => {
    const seen = standIns({
      patchelf: `echo "patchelf ${ENGINE_PATCHELF_VERSION}"`,
      git: `[ "$1" != rev-parse ] || echo ${"a".repeat(40)}`,
      gh: "exit 1",
      pnpm: "exit 1",
    });
    const env = {
      ...{ ...process.env, ...SETTINGS, SOURCE_DATE_EPOCH: "1" },
      PATH: `${kept}:${process.env.PATH}`,
    };
    // A stand-in does say what it sees.
    spawnSync(join(kept, "gh"), [SETTINGS.CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET], { env });
    expect(seen().slice(1)).toEqual([
      ...SETTING_NAMES.toSorted(),
      "CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET in its arguments",
    ]);
    writeFileSync(join(kept, "seen"), "");
    const program = join(import.meta.dirname, "../packaging", script);
    const ran = spawnSync(process.execPath, [program, ...args()], { env, encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(1);
    expect(ran.stderr).toContain(said);
    expect(seen()).toEqual(started);
    expect(holdsValue(ran.stdout + ran.stderr)).toBe(false);
  },
);

it("#4249: the app's bundler, which runs before its packaging on macOS and Windows, is given no setting", () => {
  const { scripts } = JSON.parse(
    readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  for (const target of ["mac", "win"])
    expect(scripts[`package:${target}`]).toBe(
      `node packaging/bundle.ts && node packaging/build.ts ${target}`,
    );
  // In place of the bundler: it writes what it was called with and given, and ends.
  const seen = join(kept, "bundler.json");
  const stand = join(kept, "bundler.cjs");
  writeFileSync(
    stand,
    `if (/electron-vite\\.js$/.test(process.argv[1])) {
  const { argv, env } = process;
  require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: argv.slice(2), env }));
  process.exit(7);
}
`,
  );
  const ran = spawnSync(process.execPath, [join(import.meta.dirname, "../packaging/bundle.ts")], {
    env: {
      ...{ ...process.env, ...own, ...early, OTHER: "kept" },
      NODE_OPTIONS: `--require ${JSON.stringify(stand)}`,
    },
    encoding: "utf8",
  });
  // The bundler's own end is this step's.
  expect(ran.status, ran.stderr).toBe(7);
  const { args, env } = JSON.parse(readFileSync(seen, "utf8")) as Record<string, object>;
  expect(args).toEqual(["build"]);
  expect(env).toMatchObject({ OTHER: "kept" });
  for (const name of RELEASE_CONNECTION_VARIABLES) expect(env).not.toHaveProperty(name);
});

posix("#4249: a candidate's build gives none of the settings to the tools it starts", () => {
  // In place of git, the first of them: it writes what it was given, and fails.
  const seen = join(kept, "git-env");
  writeFileSync(join(kept, "git"), `#!/bin/sh\nenv > '${seen}'\nexit 1\n`, { mode: 0o755 });
  const wrapper = join(import.meta.dirname, "../packaging/candidate-build.ts");
  const { GITHUB_ACTIONS: _, ...env } = process.env;
  const ran = spawnSync(process.execPath, [wrapper, join(out, "staging"), "0.1.0"], {
    env: {
      ...{ ...env, ...own, ...early, OTHER: "kept", SOURCE_DATE_EPOCH: "1" },
      CLAWTRATE_UPDATE_FEED_URL: "https://updates.example.com/feed.json",
      PATH: `${kept}:${env.PATH}`,
    },
    encoding: "utf8",
  });
  expect(ran.status).toBe(1);
  expect(existsSync(seen), ran.stderr).toBe(true);
  const given = readFileSync(seen, "utf8");
  expect(given).toContain("OTHER=kept");
  expect(given).not.toMatch(/CLAWTRATE_RELEASE_GOOGLE/);
  expect(existsSync(join(out, "staging"))).toBe(false);
});

posix.each([
  ["and it bundles", 0],
  ["and the bundler fails", 5],
])(
  "#4249: of what a candidate's build starts on a Mac, only the app's packaging is given the settings, %s",
  (_, bundled) => {
    // Loaded before the build: it answers every program, and leaves the checkout's own file alone.
    const seen = join(kept, "seen.json");
    const stand = join(kept, "stand.cjs");
    writeFileSync(
      stand,
      `const programs = require("node:child_process");
const fs = require("node:fs");
const { writeFileSync } = fs;
const settings = ${JSON.stringify(SETTINGS)};
const all = [];
const note = (command, args, options) => {
  const env = options?.env ?? process.env;
  const said = args.join(" ");
  const held = Object.keys(settings).filter((name) => name in env || (!name.endsWith("GROUPS") && said.includes(settings[name])));
  all.push({ start: args.slice(0, 2).join(" "), held, pnpm: env.npm_config_user_agent });
  writeFileSync(${JSON.stringify(seen)}, JSON.stringify(all));
};
programs.execFileSync = (command, args, options) => {
  note(command, args, options);
  return args[0] === "rev-parse" ? "a".repeat(40) : "";
};
programs.spawnSync = (command, args, options) => {
  note(command, args, options);
  return { status: args[0] === "packaging/bundle.ts" ? ${bundled} : 7 };
};
fs.writeFileSync = (file, ...rest) => {
  if (!String(file).endsWith("package.json")) writeFileSync(file, ...rest);
};
Object.defineProperty(process, "platform", { value: "darwin" });
require("node:module").syncBuiltinESMExports();
`,
    );
    const wrapper = join(import.meta.dirname, "../packaging/candidate-build.ts");
    const { GITHUB_ACTIONS: _ci, npm_config_user_agent: _pnpm, ...env } = process.env;
    const ran = spawnSync(process.execPath, [wrapper, join(out, "staging"), "0.1.0"], {
      env: {
        ...{ ...env, ...SETTINGS, SOURCE_DATE_EPOCH: "1" },
        CLAWTRATE_UPDATE_FEED_URL: "https://updates.example.com/feed.json",
        CLAWTRATE_PACKAGE_OUTPUT: join(out, "built"),
        NODE_OPTIONS: `--require ${JSON.stringify(stand)}`,
      },
      encoding: "utf8",
    });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain(`Packaging failed (exit ${bundled || 7}).`);
    const none = { held: [] };
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual([
      { start: "rev-parse HEAD", ...none },
      { start: "status --porcelain", ...none },
      { start: "packaging/bundle.ts", ...none },
      // electron-builder finds the workspace by the name pnpm gives.
      ...(bundled ? [] : [{ start: "packaging/build.ts mac", held: SETTING_NAMES, pnpm: "pnpm" }]),
    ]);
    expect(holdsValue(ran.stdout + ran.stderr)).toBe(false);
    expect(holding(temp)).toEqual([]);
    expect(holding(out)).toEqual([]);
  },
);

it("#4249: packaging the app gives none of the settings to electron-builder's own tools", async () => {
  const { packageDesktop } = await import("../packaging/build.ts");
  for (const [name, value] of Object.entries({ ...own, ...early, OTHER: "kept" }))
    vi.stubEnv(name, value);
  const { platform } = process;
  onTestFinished(() => void Object.defineProperty(process, "platform", { value: platform }));
  for (const [target, on] of [
    ["mac", "darwin"],
    ["win", "win32"],
  ] as const) {
    for (const [name, value] of Object.entries(own)) process.env[name] = value;
    Object.defineProperty(process, "platform", { value: on });
    await expect(packageDesktop(target)).rejects.toThrow("OTHER=kept, and no setting");
  }
});

it("#4249: the Mac app isn't packaged for a client that lacks a setting, and the refusal names the variable and no value", async () => {
  const addElectronFuses = vi.fn();
  const context = {
    electronPlatformName: "darwin",
    appOutDir: temp,
    packager: { addElectronFuses },
  } as unknown as AfterPackContext;
  for (const name of ["CLAWTRATE_RELEASE_GOOGLE_", "CLAWTRATE_RELEASE_GOOGLE_EARLY_"]) {
    const id = { [`${name}CLIENT_ID`]: "made-up-value" };
    const both = { ...id, [`${name}CLIENT_SECRET`]: "made-up-value" };
    const noGroup = `${name}GROUPS names no group: ${name}CLIENT_ID is set, and Google sign-in needs mail, calendar or both.`;
    for (const [env, refusal] of [
      [
        id,
        `${name}CLIENT_SECRET is missing: ${name}CLIENT_ID is set, and Google sign-in needs both.`,
      ],
      [both, noGroup],
      [{ ...both, [`${name}GROUPS`]: "gmail" }, noGroup],
    ] as const)
      await expect(afterPack(env)(context)).rejects.toThrow(new Error(refusal));
  }
  expect(addElectronFuses).not.toHaveBeenCalled();
  expect(readdirSync(temp)).toEqual([]);
});
