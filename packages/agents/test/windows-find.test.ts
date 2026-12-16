// Finding Claude Code's and Codex's programs on Windows, and telling whether two paths name the
// same program. Most tests pass the platform in, over a made-up computer; the last ones run on
// Windows only, over files in a temporary folder. No program is ever run.
import {
  appendFileSync,
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { findClaude } from "../src/claude/launch.ts";
import {
  codexLaunch,
  codexNameCall,
  codexNameProgram,
  codexProgramEnv,
  codexSessionLaunch,
  codexToolServerList,
  findCodex,
  findCodexProgram,
  type CodexLaunch,
} from "../src/codex/launch.ts";
import type { CodexProcess } from "../src/codex/transport.ts";
import { CodexAdapter, sessionStart, type ProgramCall, type StartProgram } from "../src/index.ts";
import {
  LAUNCHER_MAX_BYTES,
  ProgramNotFoundError,
  sameProgram,
  THIS_HOST,
  type LaunchHost,
  type ReadAt,
} from "../src/find.ts";
import {
  npmProgramLauncher,
  npmScriptLauncher,
  pnpmProgramLauncher,
  pnpmScriptLauncher,
  PROGRAM,
  windowsHost,
} from "./windows-host.ts";

const NPM = "C:\\Users\\person\\AppData\\Roaming\\npm";
const PNPM = "C:\\Users\\person\\AppData\\Local\\pnpm";
const pathOf = (...folders: string[]) => ({
  Path: folders.join(";"),
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
});
const CLAUDE_ENTRY = "node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
const CODEX_ENTRY = "node_modules\\@openai\\codex\\bin\\codex.js";
const CODEX_X64 = "vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe";
const CODEX_ARM64 = "vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe";

/**
 * Codex's manifest as 0.177.3 is published: each processor's package, by its own name, an alias of
 * Codex at Codex's version and that processor's tag. `declared` replaces those.
 */
const codexManifest = (
  declared: Record<string, string> = Object.fromEntries(
    ["linux-x64", "win32-x64", "win32-arm64"].map((tag) => [
      `@openai/codex-${tag}`,
      `npm:@openai/codex@0.177.3-${tag}`,
    ]),
  ),
  version: unknown = "0.177.3",
) =>
  JSON.stringify({
    name: "@openai/codex",
    version,
    bin: { codex: "bin/codex.js" },
    optionalDependencies: declared,
  });

/** The manifest of Codex's package for a processor, as published for `tag`; `more` replaces fields. */
const platformManifest = (tag = "win32-x64", more: Record<string, unknown> = {}) => {
  const [os, cpu] = tag.split("-");
  return JSON.stringify({
    name: "@openai/codex",
    version: `0.177.3-${tag}`,
    os: [os],
    cpu: [cpu],
    files: ["vendor"],
    ...more,
  });
};

/** Claude Code as npm installs it: three launchers, and its package's program. */
const npmClaude = (launcher = npmProgramLauncher(CLAUDE_ENTRY)) => ({
  [`${NPM}\\claude`]: "#!/bin/sh\n",
  [`${NPM}\\claude.cmd`]: launcher,
  [`${NPM}\\claude.ps1`]: "#!/usr/bin/env pwsh\n",
  [`${NPM}\\${CLAUDE_ENTRY}`]: PROGRAM,
});

/**
 * Codex as npm installs it: its launcher, its script, its manifest, and each processor's package,
 * under the name Codex declares it by, with its manifest and program.
 */
const CODEX_PLATFORMS = `${NPM}\\node_modules\\@openai\\codex\\node_modules\\@openai`;
const npmCodex = () => ({
  [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
  [`${NPM}\\${CODEX_ENTRY}`]: "a script",
  [`${NPM}\\node_modules\\@openai\\codex\\package.json`]: codexManifest(),
  [`${CODEX_PLATFORMS}\\codex-win32-x64\\package.json`]: platformManifest(),
  [`${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`]: PROGRAM,
  [`${CODEX_PLATFORMS}\\codex-win32-arm64\\package.json`]: platformManifest("win32-arm64"),
  [`${CODEX_PLATFORMS}\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe`]:
    PROGRAM,
});

const notFound = (found: Promise<unknown>) => expect(found).rejects.toThrow(ProgramNotFoundError);

/** The furthest from its start a program's PE header is taken. */
const PE_HEADER_FURTHEST = 64 * 1024;

/**
 * A made-up program's start, its PE header at `at` as its DOS header says, for `machine`'s
 * processor, its optional header's magic `magic`; nothing is ever run.
 */
const programWithHeaderAt = (at: number, { machine = 0, magic = 0x20b } = {}) => {
  const image = Buffer.alloc(at + 26);
  image.write("MZ", 0, "latin1");
  image.writeUInt32LE(at, 0x3c);
  image.write("PE", at, "latin1");
  image.writeUInt16LE(machine, at + 4);
  image.writeUInt16LE(magic, at + 24);
  return image.toString("latin1");
};

/** `PROGRAM` with `change` made to its bytes. */
const changed = (change: (bytes: Buffer) => unknown) => {
  const bytes = Buffer.from(PROGRAM, "latin1");
  change(bytes);
  return bytes.toString("latin1");
};

/** Files that are no program's start, though most start with `MZ` as one does, each named for how. */
const NOT_PROGRAMS: Readonly<Record<string, string>> = {
  "MZ alone": "MZ",
  "no MZ, its PE header where it says": changed((bytes) => bytes.write("ZM", 0, "latin1")),
  "cut short in its DOS header": PROGRAM.slice(0, 0x3c + 2),
  "cut short where its PE header starts": PROGRAM.slice(0, 64),
  "cut short in its PE header": PROGRAM.slice(0, 64 + 25),
  "its PE header in its DOS header": changed((bytes) => {
    bytes.writeUInt32LE(16, 0x3c);
    bytes.write("PE", 16, "latin1");
    bytes.writeUInt16LE(0x20b, 16 + 24);
  }),
  "its PE header said to be past its end": changed((bytes) => bytes.writeUInt32LE(4096, 0x3c)),
  "its PE header said to be gigabytes in": changed((bytes) =>
    bytes.writeUInt32LE(0xffff_fff0, 0x3c),
  ),
  "no PE signature where it says": changed((bytes) => bytes.write("NE", 64, "latin1")),
  "an optional header for neither 32 nor 64 bits": changed((bytes) =>
    bytes.writeUInt16LE(0x107, 64 + 24),
  ),
};

/** `windowsHost`, with the first folder of `moved` a junction to its second and all under it there. */
const movedHost = (
  files: Record<string, string>,
  links: Record<string, string>,
  moved?: readonly [string, string],
) => {
  if (moved === undefined) return windowsHost(files, links);
  const [from, to] = moved;
  const there = (path: string) =>
    path.startsWith(`${from}\\`) ? to + path.slice(from.length) : path;
  const move = (paths: Record<string, string>) =>
    Object.fromEntries(Object.entries(paths).map(([path, value]) => [there(path), value]));
  return windowsHost(move(files), { [from]: to, ...move(links) });
};

describe("Claude Code on Windows, with the platform passed in", () => {
  it("is a program on the PATH as Windows finds it: the first qualified folder, a program before a launcher", async () => {
    const host = windowsHost({
      "C:\\Tools\\claude.cmd": npmProgramLauncher(CLAUDE_ENTRY),
      "C:\\Tools\\claude.exe": PROGRAM,
      "C:\\Later\\claude.exe": PROGRAM,
      // A folder that has a program's name is not one.
      "C:\\Folder\\claude.exe\\inside.txt": "",
      "C:\\Relative\\claude.exe": PROGRAM,
    });
    expect(await findClaude(pathOf("C:\\Tools", "C:\\Later"), undefined, host)).toBe(
      "C:\\Tools\\claude.exe",
    );
    expect(await findClaude(pathOf("C:\\Folder", "Relative", "C:\\Later"), undefined, host)).toBe(
      "C:\\Later\\claude.exe",
    );
    expect(await findClaude({}, "C:\\Tools\\claude.exe", host)).toBe("C:\\Tools\\claude.exe");
  });

  it("is the program in its own package that npm's or pnpm's launcher starts, never the launcher", async () => {
    const program = `${NPM}\\${CLAUDE_ENTRY}`;
    expect(await findClaude(pathOf(NPM), undefined, windowsHost(npmClaude()))).toBe(program);
    expect(await findClaude({}, `${NPM}\\claude.cmd`, windowsHost(npmClaude()))).toBe(program);
    // The launcher's names in another case: the program as the file system spells it.
    const shouting = npmProgramLauncher(CLAUDE_ENTRY.toUpperCase());
    expect(await findClaude(pathOf(NPM), undefined, windowsHost(npmClaude(shouting)))).toBe(
      program,
    );

    // pnpm's names its package's folder in its global store, which is a link into `.pnpm`.
    const store = `${PNPM}\\global\\5\\.pnpm\\@anthropic-ai+claude-code@2.1.346\\node_modules\\@anthropic-ai\\claude-code`;
    const pnpm = windowsHost(
      {
        [`${PNPM}\\claude.CMD`]: pnpmProgramLauncher(`global\\5\\${CLAUDE_ENTRY}`),
        [`${store}\\bin\\claude.exe`]: PROGRAM,
      },
      { [`${PNPM}\\global\\5\\node_modules\\@anthropic-ai\\claude-code`]: store },
    );
    expect(await findClaude(pathOf(PNPM), undefined, pnpm)).toBe(`${store}\\bin\\claude.exe`);
  });

  it("is not found for a launcher that leads outside its folder or its package, or to nothing", async () => {
    const elsewhere = "C:\\Users\\person\\AppData\\Roaming\\elsewhere";
    const launching = (target: string, more: Record<string, string> = {}) => ({
      [`${NPM}\\claude.cmd`]: npmProgramLauncher(target),
      ...more,
    });
    const refused: LaunchHost[] = [
      // Up and out of its own folder.
      windowsHost(
        launching(`..\\elsewhere\\${CLAUDE_ENTRY}`, { [`${elsewhere}\\${CLAUDE_ENTRY}`]: "" }),
      ),
      // Its package's folder a junction to a folder outside.
      windowsHost(launching(CLAUDE_ENTRY, { "C:\\Outside\\claude-code\\bin\\claude.exe": "" }), {
        [`${NPM}\\node_modules\\@anthropic-ai\\claude-code`]: "C:\\Outside\\claude-code",
      }),
      // Its program a link out of its package, though still in the launcher's folder.
      windowsHost(
        launching(CLAUDE_ENTRY, {
          [`${NPM}\\node_modules\\@anthropic-ai\\claude-code\\package.json`]: "{}",
          [`${NPM}\\node_modules\\other\\claude.exe`]: "",
        }),
        { [`${NPM}\\${CLAUDE_ENTRY}`]: `${NPM}\\node_modules\\other\\claude.exe` },
      ),
      // Another package's program, a path of its own, or one a variable makes.
      windowsHost(
        launching("node_modules\\other\\bin\\claude.exe", {
          [`${NPM}\\node_modules\\other\\bin\\claude.exe`]: "",
        }),
      ),
      windowsHost({
        [`${NPM}\\claude.cmd`]: `@"C:\\Outside\\${CLAUDE_ENTRY}" %*\r\n`,
        [`C:\\Outside\\${CLAUDE_ENTRY}`]: "",
      }),
      windowsHost(launching(`%OTHER%\\${CLAUDE_ENTRY}`, { [`${NPM}\\${CLAUDE_ENTRY}`]: "" })),
      // Nothing where it leads.
      windowsHost(launching(CLAUDE_ENTRY)),
    ];
    for (const host of refused) await notFound(findClaude(pathOf(NPM), undefined, host));
  });

  it("is not found when its package's folder is a link to another package in the launcher's folder", async () => {
    const pkg = `${NPM}\\node_modules\\@anthropic-ai\\claude-code`;
    // Another package with a program where Claude Code's would be: another name, the same name in
    // another scope, or a folder of Claude Code's name outside `node_modules`.
    for (const other of [
      `${NPM}\\node_modules\\other`,
      `${NPM}\\node_modules\\@someone\\claude-code`,
      `${NPM}\\@anthropic-ai\\claude-code`,
    ]) {
      const host = windowsHost(
        {
          [`${NPM}\\claude.cmd`]: npmProgramLauncher(CLAUDE_ENTRY),
          [`${other}\\package.json`]: "{}",
          [`${other}\\bin\\claude.exe`]: PROGRAM,
        },
        { [pkg]: other },
      );
      await notFound(findClaude(pathOf(NPM), undefined, host));
      await notFound(findClaude({}, `${NPM}\\claude.cmd`, host));
    }
  });

  it("is not found when its program, or its bin folder, is a link to another program in its own package", async () => {
    const pkg = `${NPM}\\node_modules\\@anthropic-ai\\claude-code`;
    // Other programs the package carries, as Claude Code's carries ripgrep's, one of them of its name.
    const tools = `${pkg}\\vendor\\ripgrep\\x64-win32`;
    const files = {
      ...npmClaude(),
      [`${tools}\\rg.exe`]: PROGRAM,
      [`${tools}\\claude.exe`]: PROGRAM,
    };
    for (const links of [
      { [`${NPM}\\${CLAUDE_ENTRY}`]: `${tools}\\rg.exe` },
      { [`${pkg}\\bin`]: tools },
    ]) {
      const host = windowsHost(files, links);
      await notFound(findClaude(pathOf(NPM), undefined, host));
      await notFound(findClaude({}, `${NPM}\\claude.cmd`, host));
    }
    // With no such link it is found, through the PATH's folder in another case or by its short name.
    const short = "C:\\Users\\PERSON~1\\AppData\\Roaming\\npm";
    const plain = windowsHost(files, { "C:\\Users\\PERSON~1": "C:\\Users\\person" });
    for (const folder of [NPM, NPM.toUpperCase(), short])
      expect(await findClaude(pathOf(folder), undefined, plain)).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
  });

  it("never takes a PowerShell launcher, a shell script or a Node script for its program", async () => {
    const files = {
      [`${NPM}\\claude`]: "#!/bin/sh\n",
      [`${NPM}\\claude.ps1`]: "#!/usr/bin/env pwsh\n",
      [`${NPM}\\cli.js`]: "",
    };
    const host = windowsHost(files);
    await notFound(findClaude(pathOf(NPM), undefined, host));
    await notFound(findClaude({ ...pathOf(NPM), PATHEXT: ".PS1;.EXE;.CMD" }, undefined, host));
    for (const given of Object.keys(files)) await notFound(findClaude({}, given, host));
  });

  it("refuses a path given for it that is not absolute by Windows' rules", async () => {
    const host = windowsHost({ "C:\\Tools\\claude.exe": PROGRAM });
    for (const relative of [
      "claude.exe",
      "Tools\\claude.exe",
      "C:claude.exe",
      "\\Tools\\claude.exe",
    ])
      await expect(findClaude({}, relative, host)).rejects.toThrow("must be absolute");
  });

  it("takes no launcher whose text says more than npm's or pnpm's, or starts something else", async () => {
    const entry = `"%dp0%\\${CLAUDE_ENTRY}"`;
    const good = npmProgramLauncher(CLAUDE_ENTRY);
    const lines = good.split("\r\n");
    const files = (launcher: string) =>
      windowsHost({
        [`${NPM}\\claude.cmd`]: launcher,
        [`${NPM}\\${CLAUDE_ENTRY}`]: PROGRAM,
        [`${NPM}\\other.exe`]: PROGRAM,
      });
    for (const launcher of [
      // The right path, but only in a comment: the line that runs starts another program.
      `@ECHO off\r\nREM ${entry}\r\n"%dp0%\\other.exe"   %*\r\n`,
      // npm's launcher with a comment, or one more command, added.
      [...lines.slice(0, 1), `:: ${entry}`, ...lines.slice(1)].join("\r\n"),
      good.replace("   %*", `   %* & "%dp0%\\other.exe"`),
      // A Node script's launcher, which would hand the program to Node.
      npmScriptLauncher(CLAUDE_ENTRY),
      pnpmScriptLauncher(CLAUDE_ENTRY),
    ])
      await notFound(findClaude(pathOf(NPM), undefined, files(launcher)));
    expect(await findClaude(pathOf(NPM), undefined, files(good))).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
  });

  it("is not found for a launcher that is itself a link out of its folder or to a program, which it never reads", async () => {
    const files = {
      "C:\\Outside\\claude.cmd": npmProgramLauncher(CLAUDE_ENTRY),
      [`${NPM}\\${CLAUDE_ENTRY}`]: PROGRAM,
      [`${NPM}\\other.exe`]: PROGRAM,
    };
    for (const target of [
      "C:\\Outside\\claude.cmd",
      `${NPM}\\other.exe`,
      `${NPM}\\${CLAUDE_ENTRY}`,
    ]) {
      const linked = windowsHost(files, { [`${NPM}\\claude.cmd`]: target });
      const read: string[] = [];
      const host: LaunchHost = { ...linked, read: (path) => (read.push(path), linked.read!(path)) };
      await notFound(findClaude(pathOf(NPM), undefined, host));
      await notFound(findClaude({}, `${NPM}\\claude.cmd`, host));
      expect(read).toEqual([]);
    }
  });
});

describe("pnpm 11's global install on Windows, with the platform passed in", () => {
  // As pnpm 11.9 lays it out: launchers in its home's `bin`, each package under its own install
  // folder in `global\v11`, and that a link to the package's one copy in `store\v11\links`.
  const BIN = `${PNPM}\\bin`;
  const LINKS = `${PNPM}\\store\\v11\\links`;
  const CLAUDE_INSTALL = `${PNPM}\\global\\v11\\24d0-1a269683df4`;
  const CLAUDE_STORE = `${LINKS}\\@anthropic-ai\\claude-code\\2.1.346\\56253bbd\\node_modules\\@anthropic-ai\\claude-code`;
  const CLAUDE_TARGET = `..\\global\\v11\\24d0-1a269683df4\\${CLAUDE_ENTRY}`;
  const pnpm11Claude = (
    launcher = pnpmProgramLauncher(CLAUDE_TARGET, false),
    links: Record<string, string> = {},
    files: Record<string, string> = {},
    moved?: readonly [string, string],
  ) =>
    movedHost(
      {
        [`${BIN}\\claude.CMD`]: launcher,
        [`${CLAUDE_INSTALL}\\package.json`]: "{}",
        [`${CLAUDE_STORE}\\bin\\claude.exe`]: PROGRAM,
        ...files,
      },
      { [`${CLAUDE_INSTALL}\\node_modules\\@anthropic-ai\\claude-code`]: CLAUDE_STORE, ...links },
      moved,
    );
  const CODEX_INSTALL = `${PNPM}\\global\\v11\\2484-1a269689cb1`;
  const CODEX_STORE = `${LINKS}\\@openai\\codex\\0.177.3\\dcf17ddb\\node_modules`;
  /**
   * Codex's package for a processor where pnpm 11.9 puts it: the alias Codex declares for it is
   * Codex at another version, so the store holds it under Codex's own name, and the link of the
   * alias's name beside Codex leads there.
   */
  const codexIn = (version: string, hash = "b30f1190") =>
    `${LINKS}\\@openai\\codex\\${version}\\${hash}\\node_modules\\@openai\\codex`;
  const CODEX_PLATFORM = codexIn("0.177.3-win32-x64");
  const pnpm11Codex = (
    launcher = pnpmScriptLauncher(`..\\global\\v11\\2484-1a269689cb1\\${CODEX_ENTRY}`, false),
    links: Record<string, string> = {},
    files: Record<string, string> = {},
    moved?: readonly [string, string],
  ) =>
    movedHost(
      {
        [`${BIN}\\codex.CMD`]: launcher,
        [`${CODEX_INSTALL}\\package.json`]: "{}",
        [`${CODEX_STORE}\\@openai\\codex\\package.json`]: codexManifest(),
        [`${CODEX_STORE}\\@openai\\codex\\bin\\codex.js`]: "a script",
        [`${CODEX_PLATFORM}\\package.json`]: platformManifest(),
        [`${CODEX_PLATFORM}\\${CODEX_X64}`]: PROGRAM,
        ...files,
      },
      {
        [`${CODEX_INSTALL}\\node_modules\\@openai\\codex`]: `${CODEX_STORE}\\@openai\\codex`,
        [`${CODEX_STORE}\\@openai\\codex-win32-x64`]: CODEX_PLATFORM,
        ...links,
      },
      moved,
    );

  it("finds the program its launcher in pnpm's bin starts, through its install's link into the store", async () => {
    const claude = `${CLAUDE_STORE}\\bin\\claude.exe`;
    expect(await findClaude(pathOf(BIN), undefined, pnpm11Claude())).toBe(claude);
    expect(await findClaude({}, `${BIN}\\claude.CMD`, pnpm11Claude())).toBe(claude);
    // With `NODE_PATH` set, as pnpm's other launchers do, and its own copy left in the install.
    const kept = `${CLAUDE_INSTALL}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
    const copy = windowsHost({
      [`${BIN}\\claude.CMD`]: pnpmProgramLauncher(CLAUDE_TARGET),
      [kept]: PROGRAM,
    });
    expect(await findClaude(pathOf(BIN), undefined, copy)).toBe(kept);
    expect(await findCodex(pathOf(BIN), undefined, pnpm11Codex())).toBe(
      `${CODEX_PLATFORM}\\${CODEX_X64}`,
    );
  });

  it("tells Codex pnpm installed it: Codex's package where the store keeps it, and pnpm's mark", async () => {
    const program = `${CODEX_PLATFORM}\\${CODEX_X64}`;
    const root = `${CODEX_STORE}\\@openai\\codex`;
    const managed = { CODEX_MANAGED_PACKAGE_ROOT: root, CODEX_MANAGED_BY_PNPM: "1" };
    // Another manager's mark, in another case, is taken out, as Codex's script takes it out.
    const env = { ...pathOf(BIN), codex_managed_by_npm: "1" };
    expect(await findCodexProgram(env, undefined, pnpm11Codex())).toEqual({
      command: program,
      launcher: { manager: "pnpm", root },
    });
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    expect(await codexSessionLaunch(input, undefined, pnpm11Codex())).toMatchObject({
      command: program,
      env: { ...pathOf(BIN), ...managed },
    });
    expect(await sessionStart("codex", env, pnpm11Codex())).toEqual({
      command: program,
      env: { ...pathOf(BIN), ...managed },
    });
    // The launcher given by its path leads to the same.
    expect(await findCodexProgram({}, `${BIN}\\codex.CMD`, pnpm11Codex())).toEqual({
      command: program,
      launcher: { manager: "pnpm", root },
    });
  });

  it("takes nothing else outside its bin folder: another folder or shape, another place in pnpm's home, or a link out", async () => {
    const outside = { "C:\\Outside\\claude-code\\bin\\claude.exe": PROGRAM };
    const sibling = { [`${PNPM}\\other\\claude-code\\bin\\claude.exe`]: PROGRAM };
    const installLink = `${CLAUDE_INSTALL}\\node_modules\\@anthropic-ai\\claude-code`;
    const refused: [string, LaunchHost][] = [
      // npm never starts a package there.
      [BIN, pnpm11Claude(npmProgramLauncher(CLAUDE_TARGET))],
      // A launcher in a folder that is not pnpm's bin, with the same package beside it.
      [
        "C:\\Tools",
        windowsHost({
          "C:\\Tools\\claude.cmd": pnpmProgramLauncher(CLAUDE_TARGET, false),
          [`C:\\global\\v11\\24d0-1a269683df4\\${CLAUDE_ENTRY}`]: PROGRAM,
        }),
      ],
      // Up past its install, to another folder of pnpm's home, or one folder deeper.
      ...[
        `..\\global\\v11\\..\\..\\other\\${CLAUDE_ENTRY}`,
        `..\\global\\v11\\24d0-1a269683df4\\..\\..\\..\\other\\${CLAUDE_ENTRY}`,
        `..\\global\\v11\\x/../../../other\\${CLAUDE_ENTRY}`,
        `..\\other\\${CLAUDE_ENTRY}`,
        `..\\global\\v11\\24d0-1a269683df4\\deeper\\${CLAUDE_ENTRY}`,
      ].map((target): [string, LaunchHost] => [
        BIN,
        pnpm11Claude(
          pnpmProgramLauncher(target, false),
          { [`${CLAUDE_INSTALL}\\deeper\\node_modules\\@anthropic-ai\\claude-code`]: CLAUDE_STORE },
          { [`${PNPM}\\other\\${CLAUDE_ENTRY}`]: PROGRAM },
        ),
      ]),
      // Its install's link to a folder outside pnpm's home, or to another folder in it.
      [BIN, pnpm11Claude(undefined, { [installLink]: "C:\\Outside\\claude-code" }, outside)],
      [BIN, pnpm11Claude(undefined, { [installLink]: `${PNPM}\\other\\claude-code` }, sibling)],
      // Its program in the store a link out of its package.
      [
        BIN,
        pnpm11Claude(
          undefined,
          { [`${CLAUDE_STORE}\\bin\\claude.exe`]: `${PNPM}\\other\\claude-code\\bin\\claude.exe` },
          sibling,
        ),
      ],
    ];
    for (const [folder, host] of refused)
      await notFound(findClaude(pathOf(folder), undefined, host));

    const refusedCodex = [
      // Its two starts disagreeing, each a Codex script in pnpm's global folder.
      pnpm11Codex(
        pnpmScriptLauncher(`..\\global\\v11\\2484-1a269689cb1\\${CODEX_ENTRY}`, false).replace(
          `node  "%~dp0\\..\\global\\v11\\2484-1a269689cb1`,
          `node  "%~dp0\\..\\global\\v11\\other`,
        ),
      ),
      // The processor's package a link out of the store, or out of pnpm's home.
      ...[`${PNPM}\\other`, "C:\\Outside"].map((elsewhere) =>
        pnpm11Codex(
          undefined,
          { [`${CODEX_STORE}\\@openai\\codex-win32-x64`]: elsewhere },
          { [`${elsewhere}\\package.json`]: "{}", [`${elsewhere}\\${CODEX_X64}`]: PROGRAM },
        ),
      ),
    ];
    for (const host of refusedCodex)
      expect(await findCodex(pathOf(BIN), undefined, host)).toBeUndefined();
  });

  it("takes no other package in the store that its install's link, or Codex's link to its processor's package, leads to", async () => {
    // Another package's folder in the store, as pnpm lays each out, and one of the right name in
    // another scope.
    const others = (name: string) => [
      `${LINKS}\\other\\1.0.0\\0a1b2c3d\\node_modules\\other`,
      `${LINKS}\\@someone\\${name}\\1.0.0\\0a1b2c3d\\node_modules\\@someone\\${name}`,
    ];
    const installLink = `${CLAUDE_INSTALL}\\node_modules\\@anthropic-ai\\claude-code`;
    for (const other of others("claude-code")) {
      const files = { [`${other}\\package.json`]: "{}", [`${other}\\bin\\claude.exe`]: PROGRAM };
      const host = pnpm11Claude(undefined, { [installLink]: other }, files);
      await notFound(findClaude(pathOf(BIN), undefined, host));
    }
    for (const other of others("codex")) {
      // Codex's install a link to another package, with a script, and a program in its own vendor
      // folder where Codex keeps its own copy.
      const own = pnpm11Codex(
        undefined,
        { [`${CODEX_INSTALL}\\node_modules\\@openai\\codex`]: other },
        { [`${other}\\bin\\codex.js`]: "a script", [`${other}\\${CODEX_X64}`]: PROGRAM },
      );
      expect(await findCodex(pathOf(BIN), undefined, own)).toBeUndefined();
    }
    for (const other of others("codex-win32-x64")) {
      const platform = pnpm11Codex(
        undefined,
        { [`${CODEX_STORE}\\@openai\\codex-win32-x64`]: other },
        { [`${other}\\package.json`]: "{}", [`${other}\\${CODEX_X64}`]: PROGRAM },
      );
      expect(await findCodex(pathOf(BIN), undefined, platform)).toBeUndefined();
    }
  });

  it("takes no other program in Claude Code's or Codex's package in the store that a link there leads to", async () => {
    const claudeTool = `${CLAUDE_STORE}\\vendor\\ripgrep\\x64-win32\\rg.exe`;
    const claudeLink = { [`${CLAUDE_STORE}\\bin\\claude.exe`]: claudeTool };
    await notFound(
      findClaude(
        pathOf(BIN),
        undefined,
        pnpm11Claude(undefined, claudeLink, { [claudeTool]: PROGRAM }),
      ),
    );
    const triple = `${CODEX_PLATFORM}\\vendor\\x86_64-pc-windows-msvc`;
    const files = { [`${triple}\\path\\rg.exe`]: PROGRAM, [`${triple}\\path\\codex.exe`]: PROGRAM };
    for (const links of [
      { [`${CODEX_PLATFORM}\\${CODEX_X64}`]: `${triple}\\path\\rg.exe` },
      { [`${triple}\\bin`]: `${triple}\\path` },
    ]) {
      const host = pnpm11Codex(undefined, links, files);
      expect(await findCodex(pathOf(BIN), undefined, host)).toBeUndefined();
      expect(await findCodex({}, `${BIN}\\codex.CMD`, host)).toBeUndefined();
    }
    // The same stores with no such link: each program where its package keeps it.
    const plainClaude = pnpm11Claude(undefined, {}, { [claudeTool]: PROGRAM });
    expect(await findClaude(pathOf(BIN), undefined, plainClaude)).toBe(
      `${CLAUDE_STORE}\\bin\\claude.exe`,
    );
    expect(await findCodex(pathOf(BIN), undefined, pnpm11Codex(undefined, {}, files))).toBe(
      `${CODEX_PLATFORM}\\${CODEX_X64}`,
    );
  });

  it("takes a processor's package of Codex's own name only as Codex declares it: at its version, for Windows on this processor", async () => {
    const own = `${CODEX_STORE}\\@openai\\codex\\package.json`;
    const platformLink = `${CODEX_STORE}\\@openai\\codex-win32-x64`;
    expect(await findCodex(pathOf(BIN), undefined, pnpm11Codex())).toBe(
      `${CODEX_PLATFORM}\\${CODEX_X64}`,
    );
    const arm64 = codexIn("0.177.3-win32-arm64", "41812092");
    const onArm: LaunchHost = {
      ...pnpm11Codex(
        undefined,
        { [`${CODEX_STORE}\\@openai\\codex-win32-arm64`]: arm64 },
        {
          [`${arm64}\\package.json`]: platformManifest("win32-arm64"),
          [`${arm64}\\${CODEX_ARM64}`]: PROGRAM,
        },
      ),
      arch: "arm64",
    };
    expect(await findCodex(pathOf(BIN), undefined, onArm)).toBe(`${arm64}\\${CODEX_ARM64}`);

    const withFiles = (files: Record<string, string>, links: Record<string, string> = {}) =>
      pnpm11Codex(undefined, links, files);
    /** Another package of Codex's name in the same store, with a program where x64's would be. */
    const another = (version: string, manifest: string) => {
      const other = codexIn(version, "0a1b2c3d");
      return withFiles(
        { [`${other}\\package.json`]: manifest, [`${other}\\${CODEX_X64}`]: PROGRAM },
        { [platformLink]: other },
      );
    };
    const elsewhere = `${LINKS}\\elsewhere\\package.json`;
    const refused: LaunchHost[] = [
      // Codex declares no alias for this processor's name, or another than its own for it.
      ...[
        {},
        { "@openai/codex-win32-arm64": "npm:@openai/codex@0.177.3-win32-x64" },
        { "@openai/codex-win32-x64": "npm:@openai/codex@0.177.2-win32-x64" },
        { "@openai/codex-win32-x64": "npm:@openai/codex@^0.177.3-win32-x64" },
        { "@openai/codex-win32-x64": "npm:@openai/codex@0.177.3-win32-arm64" },
        { "@openai/codex-win32-x64": "npm:@someone/codex@0.177.3-win32-x64" },
        { "@openai/codex-win32-x64": "0.177.3-win32-x64" },
      ].map((declared) => withFiles({ [own]: codexManifest(declared) })),
      // Codex's manifest names another package, no version, or is not an object.
      withFiles({ [own]: codexManifest(undefined).replace('"@openai/codex"', '"@someone/codex"') }),
      withFiles({ [own]: codexManifest(undefined, 177) }),
      withFiles({ [own]: "not JSON" }),
      withFiles({ [own]: "[]" }),
      // The package's manifest says another version, package, system or processor, or not only
      // Windows on this one.
      ...[
        { version: "0.177.2-win32-x64" },
        { version: "0.177.3" },
        { version: "0.177.3-win32-arm64" },
        { name: "@someone/codex" },
        { name: "@openai/codex-win32-x64" },
        { os: ["linux"] },
        { os: ["win32", "linux"] },
        { os: "win32" },
        { os: undefined },
        { cpu: ["arm64"] },
        { cpu: ["x64", "arm64"] },
        { cpu: undefined },
      ].map((more) =>
        withFiles({ [`${CODEX_PLATFORM}\\package.json`]: platformManifest("win32-x64", more) }),
      ),
      withFiles({ [`${CODEX_PLATFORM}\\package.json`]: "{}" }),
      // The alias's link to another package of Codex's name in the same store: Codex itself, with a
      // program in its own vendor folder, or its package for another version or processor.
      withFiles(
        { [`${CODEX_STORE}\\@openai\\codex\\${CODEX_X64}`]: PROGRAM },
        { [platformLink]: `${CODEX_STORE}\\@openai\\codex` },
      ),
      another("0.170.0-win32-x64", platformManifest("win32-x64", { version: "0.170.0-win32-x64" })),
      another("0.177.3-win32-arm64", platformManifest("win32-arm64")),
      // Or to a package of another name whose manifest says it is the one Codex declares.
      ...[
        `${LINKS}\\other\\1.0.0\\0a1b2c3d\\node_modules\\other`,
        `${LINKS}\\@someone\\codex\\1.0.0\\0a1b2c3d\\node_modules\\@someone\\codex`,
      ].map((other) =>
        withFiles(
          { [`${other}\\package.json`]: platformManifest(), [`${other}\\${CODEX_X64}`]: PROGRAM },
          { [platformLink]: other },
        ),
      ),
      // Either manifest a link to one elsewhere in the store, or deeper in its own package, that
      // would pass.
      withFiles(
        { [elsewhere]: platformManifest() },
        { [`${CODEX_PLATFORM}\\package.json`]: elsewhere },
      ),
      withFiles({ [elsewhere]: codexManifest() }, { [own]: elsewhere }),
      withFiles(
        { [`${CODEX_PLATFORM}\\vendor\\package.json`]: platformManifest() },
        { [`${CODEX_PLATFORM}\\package.json`]: `${CODEX_PLATFORM}\\vendor\\package.json` },
      ),
      // Codex's script a link deeper in its package, beside a manifest that declares it, while
      // Codex's own manifest does not.
      withFiles(
        {
          [own]: codexManifest({}),
          [`${CODEX_STORE}\\@openai\\codex\\deeper\\package.json`]: codexManifest(),
          [`${CODEX_STORE}\\@openai\\codex\\deeper\\bin\\codex.js`]: "a script",
        },
        {
          [`${CODEX_STORE}\\@openai\\codex\\bin\\codex.js`]: `${CODEX_STORE}\\@openai\\codex\\deeper\\bin\\codex.js`,
        },
      ),
    ];
    for (const host of refused)
      expect(await findCodex(pathOf(BIN), undefined, host)).toBeUndefined();
    // Each processor takes its own of the two.
    expect(await findCodex(pathOf(BIN), undefined, { ...onArm, arch: "x64" })).toBe(
      `${CODEX_PLATFORM}\\${CODEX_X64}`,
    );
  });

  it("reads Codex's manifest, then its processor's package's only when Codex declares it, in npm's layout too, and none for Claude Code", async () => {
    const reading = (host: LaunchHost) => {
      const read: string[] = [];
      return {
        read,
        host: { ...host, read: (path: string) => (read.push(path), host.read!(path)) },
      };
    };
    const own = `${CODEX_STORE}\\@openai\\codex\\package.json`;
    const found = reading(pnpm11Codex());
    expect(await findCodex(pathOf(BIN), undefined, found.host)).toBe(
      `${CODEX_PLATFORM}\\${CODEX_X64}`,
    );
    expect(found.read).toEqual([
      `${BIN}\\codex.cmd`,
      own,
      `${CODEX_STORE}\\@openai\\codex-win32-x64\\package.json`,
    ]);
    const undeclared = reading(pnpm11Codex(undefined, {}, { [own]: codexManifest({}) }));
    expect(await findCodex(pathOf(BIN), undefined, undeclared.host)).toBeUndefined();
    expect(undeclared.read).toEqual([`${BIN}\\codex.cmd`, own]);
    // A manifest that can't be read, such as one past the bound a read keeps to, is none.
    const unread = pnpm11Codex();
    const bounded: LaunchHost = {
      ...unread,
      read: (path) => (path.endsWith("package.json") ? undefined : unread.read!(path)),
    };
    expect(await findCodex(pathOf(BIN), undefined, bounded)).toBeUndefined();

    const npmOwn = `${NPM}\\node_modules\\@openai\\codex\\package.json`;
    const npm = reading(windowsHost(npmCodex()));
    expect(await findCodex(pathOf(NPM), undefined, npm.host)).toBe(
      `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`,
    );
    expect(npm.read).toEqual([
      `${NPM}\\codex.cmd`,
      npmOwn,
      `${CODEX_PLATFORMS}\\codex-win32-x64\\package.json`,
    ]);
    const npmUndeclared = reading(windowsHost({ ...npmCodex(), [npmOwn]: codexManifest({}) }));
    expect(await findCodex(pathOf(NPM), undefined, npmUndeclared.host)).toBeUndefined();
    expect(npmUndeclared.read).toEqual([`${NPM}\\codex.cmd`, npmOwn]);
    const claude = reading(pnpm11Claude());
    expect(await findClaude(pathOf(BIN), undefined, claude.host)).toBe(
      `${CLAUDE_STORE}\\bin\\claude.exe`,
    );
    expect(claude.read).toEqual([`${BIN}\\claude.cmd`]);
  });

  it("reads no manifest of a processor's package that a link puts outside the launcher's folders, nor Codex's for it", async () => {
    // A folder of Codex's own name, outside, whose manifest is what Codex declares.
    const outside = "C:\\Outside\\node_modules\\@openai\\codex";
    const there = {
      [`${outside}\\package.json`]: platformManifest(),
      [`${outside}\\${CODEX_X64}`]: PROGRAM,
    };
    const npmPlatform = `${CODEX_PLATFORMS}\\codex-win32-x64`;
    const npm = windowsHost(
      {
        [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
        [`${NPM}\\${CODEX_ENTRY}`]: "a script",
        [`${NPM}\\node_modules\\@openai\\codex\\package.json`]: codexManifest(),
        ...there,
      },
      { [npmPlatform]: outside },
    );
    expect(await findCodex(pathOf(NPM), undefined, npm)).toBeUndefined();
    expect(npm.reads).toEqual([`${NPM}\\codex.cmd`]);

    const pnpmPlatform = `${CODEX_STORE}\\@openai\\codex-win32-x64`;
    const pnpm = pnpm11Codex(undefined, { [pnpmPlatform]: outside }, there);
    expect(await findCodex(pathOf(BIN), undefined, pnpm)).toBeUndefined();
    expect(pnpm.reads).toEqual([`${BIN}\\codex.cmd`]);
    // Inside the store, a manifest that is itself a link outside is not read either.
    const linked = pnpm11Codex(
      undefined,
      { [`${CODEX_PLATFORM}\\package.json`]: `${outside}\\package.json` },
      there,
    );
    expect(await findCodex(pathOf(BIN), undefined, linked)).toBeUndefined();
    expect(linked.reads).toEqual([
      `${BIN}\\codex.cmd`,
      `${CODEX_STORE}\\@openai\\codex\\package.json`,
    ]);
    // The same layouts with the package where it belongs are read and found.
    expect(await findCodex(pathOf(BIN), undefined, pnpm11Codex())).toBe(
      `${CODEX_PLATFORM}\\${CODEX_X64}`,
    );
  });

  it("takes nothing its global or store folder leads to when that folder, or one on the way, is a link elsewhere", async () => {
    const outside = "C:\\Outside";
    // The store's links folder, or a folder on the way to it, a junction out of pnpm's home or to
    // another folder in it: the package's program is where that junction leads.
    const stores: [string, string][] = [
      [LINKS, `${outside}\\links`],
      [`${PNPM}\\store\\v11`, `${outside}\\v11`],
      [`${PNPM}\\store`, `${outside}\\store`],
      [LINKS, `${PNPM}\\other\\links`],
    ];
    for (const moved of stores) {
      await notFound(findClaude(pathOf(BIN), undefined, pnpm11Claude(undefined, {}, {}, moved)));
      const codex = pnpm11Codex(undefined, {}, {}, moved);
      expect(await findCodex(pathOf(BIN), undefined, codex)).toBeUndefined();
    }
    // The global folder, or the one above it, a junction out, with the package a copy inside it.
    const kept = `${CLAUDE_INSTALL}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
    const copy = { [`${BIN}\\claude.CMD`]: pnpmProgramLauncher(CLAUDE_TARGET), [kept]: PROGRAM };
    for (const moved of [
      [`${PNPM}\\global\\v11`, `${outside}\\v11`],
      [`${PNPM}\\global`, `${outside}\\global`],
    ] as const)
      await notFound(findClaude(pathOf(BIN), undefined, movedHost(copy, {}, moved)));

    // pnpm's whole home a junction, as when it was moved to another drive: all of it is there.
    const home = [PNPM, "D:\\pnpm"] as const;
    expect(await findClaude(pathOf(BIN), undefined, pnpm11Claude(undefined, {}, {}, home))).toBe(
      `${CLAUDE_STORE.replace(PNPM, home[1])}\\bin\\claude.exe`,
    );
    expect(await findCodex(pathOf(BIN), undefined, pnpm11Codex(undefined, {}, {}, home))).toBe(
      `${CODEX_PLATFORM.replace(PNPM, home[1])}\\${CODEX_X64}`,
    );
    expect(await findClaude(pathOf(BIN), undefined, movedHost(copy, {}, home))).toBe(
      kept.replace(PNPM, home[1]),
    );
  });
});

describe("a project's npm install on Windows, with the platform passed in", () => {
  // As npm 11 lays it out: a project's launchers in its `node_modules\.bin`, each starting `..\`
  // and then its package's entry in that `node_modules`, and Codex's package for this processor
  // beside Codex's own.
  const PROJECT = "C:\\work\\project";
  const MODULES = `${PROJECT}\\node_modules`;
  const BIN = `${MODULES}\\.bin`;
  const PLATFORM = `${MODULES}\\@openai\\codex-win32-x64`;
  const local = (entry: string) => `..\\${entry.slice("node_modules\\".length)}`;
  const projectFiles = (): Record<string, string> => ({
    [`${BIN}\\claude.cmd`]: npmProgramLauncher(local(CLAUDE_ENTRY)),
    [`${PROJECT}\\${CLAUDE_ENTRY}`]: PROGRAM,
    [`${BIN}\\codex.cmd`]: npmScriptLauncher(local(CODEX_ENTRY)),
    [`${PROJECT}\\${CODEX_ENTRY}`]: "a script",
    [`${MODULES}\\@openai\\codex\\package.json`]: codexManifest(),
    [`${PLATFORM}\\package.json`]: platformManifest(),
    [`${PLATFORM}\\${CODEX_X64}`]: PROGRAM,
  });
  const project = (files: Record<string, string> = {}, links: Record<string, string> = {}) =>
    windowsHost({ ...projectFiles(), ...files }, links);
  const without = (files: Record<string, string>, ...paths: string[]) =>
    Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)));

  it("finds the program its launcher in the project's .bin starts, in the project's node_modules", async () => {
    const claude = `${PROJECT}\\${CLAUDE_ENTRY}`;
    const codex = `${PLATFORM}\\${CODEX_X64}`;
    for (const bin of [BIN, BIN.toUpperCase()]) {
      expect(await findClaude(pathOf(bin), undefined, project())).toBe(claude);
      expect(await findCodex(pathOf(bin), undefined, project())).toBe(codex);
    }
    expect(await findClaude({}, `${BIN}\\claude.cmd`, project())).toBe(claude);
    expect(await findCodex({}, `${BIN}\\codex.cmd`, project())).toBe(codex);
    const input = { cwd: "C:\\work\\bot", instructions: "", env: pathOf(BIN) };
    expect((await codexSessionLaunch(input, undefined, project())).command).toBe(codex);
    expect(codexNameProgram({ text: "Name it.", ...input }, undefined, project())).toEqual({
      command: codex,
      launcher: { manager: "npm", root: `${MODULES}\\@openai\\codex` },
    });
    // With no processor's package, Codex's own copy, as its script takes it.
    const own = `${MODULES}\\@openai\\codex\\${CODEX_X64}`;
    const alone = windowsHost({
      [`${BIN}\\codex.cmd`]: npmScriptLauncher(local(CODEX_ENTRY)),
      [`${PROJECT}\\${CODEX_ENTRY}`]: "a script",
      [own]: PROGRAM,
    });
    expect(await findCodex(pathOf(BIN), undefined, alone)).toBe(own);
  });

  it("takes nothing outside the project's node_modules, in another package, or in another layout", async () => {
    const outside = "C:\\Outside";
    const codexLink = `${MODULES}\\@openai\\codex`;
    const claudeLink = `${MODULES}\\@anthropic-ai\\claude-code`;
    const other = `${MODULES}\\other`;
    const refused: LaunchHost[] = [
      // Codex's or Claude Code's package a link out of the project, or to another package in it.
      windowsHost(
        {
          ...without(projectFiles(), `${PROJECT}\\${CODEX_ENTRY}`),
          [`${outside}\\codex\\bin\\codex.js`]: "a script",
          [`${outside}\\codex\\${CODEX_X64}`]: PROGRAM,
        },
        { [codexLink]: `${outside}\\codex` },
      ),
      windowsHost(
        {
          [`${BIN}\\codex.cmd`]: npmScriptLauncher(local(CODEX_ENTRY)),
          [`${other}\\bin\\codex.js`]: "a script",
          [`${other}\\${CODEX_X64}`]: PROGRAM,
        },
        { [codexLink]: other },
      ),
      // Codex's package for this processor a link out of the project, or only above it, where
      // Node would look next.
      project(
        {
          [`${outside}\\p\\package.json`]: platformManifest(),
          [`${outside}\\p\\${CODEX_X64}`]: PROGRAM,
        },
        { [PLATFORM]: `${outside}\\p` },
      ),
      windowsHost({
        [`${BIN}\\codex.cmd`]: npmScriptLauncher(local(CODEX_ENTRY)),
        [`${PROJECT}\\${CODEX_ENTRY}`]: "a script",
        [`${MODULES}\\@openai\\codex\\package.json`]: codexManifest(),
        "C:\\work\\node_modules\\@openai\\codex-win32-x64\\package.json": platformManifest(),
        [`C:\\work\\node_modules\\@openai\\codex-win32-x64\\${CODEX_X64}`]: PROGRAM,
      }),
      // The launcher's `.bin` a link elsewhere, a `.bin` outside a `node_modules`, a path that
      // climbs further, and pnpm's launcher with npm's path, which pnpm never writes.
      windowsHost(
        {
          ...without(projectFiles(), `${BIN}\\claude.cmd`, `${BIN}\\codex.cmd`),
          [`${outside}\\.bin\\codex.cmd`]: npmScriptLauncher(local(CODEX_ENTRY)),
        },
        { [BIN]: `${outside}\\.bin` },
      ),
      windowsHost({
        [`${PROJECT}\\tools\\.bin\\codex.cmd`]: npmScriptLauncher(local(CODEX_ENTRY)),
        [`${PROJECT}\\tools\\@openai\\codex\\bin\\codex.js`]: "a script",
        [`${PROJECT}\\tools\\@openai\\codex\\${CODEX_X64}`]: PROGRAM,
      }),
      project({ [`${BIN}\\codex.cmd`]: npmScriptLauncher(`..\\..\\${CODEX_ENTRY}`) }),
      project({ [`${BIN}\\codex.cmd`]: pnpmScriptLauncher(local(CODEX_ENTRY)) }),
    ];
    const bins = [BIN, `${PROJECT}\\tools\\.bin`];
    for (const host of refused)
      for (const bin of bins) expect(await findCodex(pathOf(bin), undefined, host)).toBeUndefined();
    const claudeRefused: LaunchHost[] = [
      windowsHost(
        {
          [`${BIN}\\claude.cmd`]: npmProgramLauncher(local(CLAUDE_ENTRY)),
          [`${outside}\\claude-code\\bin\\claude.exe`]: PROGRAM,
        },
        { [claudeLink]: `${outside}\\claude-code` },
      ),
      windowsHost(
        {
          [`${BIN}\\claude.cmd`]: npmProgramLauncher(local(CLAUDE_ENTRY)),
          [`${other}\\package.json`]: "{}",
          [`${other}\\bin\\claude.exe`]: PROGRAM,
        },
        { [claudeLink]: other },
      ),
    ];
    for (const host of claudeRefused) await notFound(findClaude(pathOf(BIN), undefined, host));
  });
});

describe("a project's pnpm install on Windows, with the platform passed in", () => {
  // As pnpm 11.9 lays it out: a project's launchers in its `node_modules\.bin`, each starting its
  // package's entry in one folder of the project's own store, `..\.pnpm`. Codex's package for this
  // processor is Codex at the alias's version in another folder of that store, and the alias's name
  // beside Codex links there.
  const PROJECT = "C:\\work\\project";
  const MODULES = `${PROJECT}\\node_modules`;
  const BIN = `${MODULES}\\.bin`;
  const STORE = `${MODULES}\\.pnpm`;
  const CLAUDE_AT = "@anthropic-ai+claude-code@2.1.346";
  const CLAUDE = `${STORE}\\${CLAUDE_AT}\\node_modules\\@anthropic-ai\\claude-code`;
  const CODEX_AT = "@openai+codex@0.177.3";
  const CODEX = `${STORE}\\${CODEX_AT}\\node_modules\\@openai\\codex`;
  const ALIAS = `${STORE}\\${CODEX_AT}\\node_modules\\@openai\\codex-win32-x64`;
  const PLATFORM = `${STORE}\\@openai+codex@0.177.3-win32-x64\\node_modules\\@openai\\codex`;
  const inStore = (folder: string, entry: string) => `..\\.pnpm\\${folder}\\${entry}`;
  const projectFiles = (): Record<string, string> => ({
    [`${BIN}\\claude.CMD`]: pnpmProgramLauncher(inStore(CLAUDE_AT, CLAUDE_ENTRY)),
    [`${CLAUDE}\\package.json`]: "{}",
    [`${CLAUDE}\\bin\\claude.exe`]: PROGRAM,
    [`${BIN}\\codex.CMD`]: pnpmScriptLauncher(inStore(CODEX_AT, CODEX_ENTRY)),
    [`${CODEX}\\package.json`]: codexManifest(),
    [`${CODEX}\\bin\\codex.js`]: "a script",
    [`${PLATFORM}\\package.json`]: platformManifest(),
    [`${PLATFORM}\\${CODEX_X64}`]: PROGRAM,
  });
  const project = (
    files: Record<string, string> = {},
    links: Record<string, string> = {},
    moved?: readonly [string, string],
  ) => movedHost({ ...projectFiles(), ...files }, { [ALIAS]: PLATFORM, ...links }, moved);
  const without = (files: Record<string, string>, ...paths: string[]) =>
    Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)));

  it("finds the program its launcher in the project's .bin starts, in the project's own store", async () => {
    const claude = `${CLAUDE}\\bin\\claude.exe`;
    const codex = `${PLATFORM}\\${CODEX_X64}`;
    for (const bin of [BIN, BIN.toUpperCase()]) {
      expect(await findClaude(pathOf(bin), undefined, project())).toBe(claude);
      expect(await findCodex(pathOf(bin), undefined, project())).toBe(codex);
    }
    expect(await findClaude({}, `${BIN}\\claude.CMD`, project())).toBe(claude);
    expect(await findCodex({}, `${BIN}\\codex.CMD`, project())).toBe(codex);
    // Codex is told pnpm installed it, and where the store keeps its package, for every start.
    const env = { ...pathOf(BIN), codex_managed_by_npm: "1" };
    const managed = { CODEX_MANAGED_PACKAGE_ROOT: CODEX, CODEX_MANAGED_BY_PNPM: "1" };
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    expect(await codexSessionLaunch(input, undefined, project())).toMatchObject({
      command: codex,
      env: { ...pathOf(BIN), ...managed },
    });
    expect(codexNameProgram({ text: "Name it.", ...input }, undefined, project())).toEqual({
      command: codex,
      launcher: { manager: "pnpm", root: CODEX },
    });
    expect(await sessionStart("codex", env, project())).toEqual({
      command: codex,
      env: { ...pathOf(BIN), ...managed },
    });
    // With no processor's package, Codex's own copy, as its script takes it.
    const own = `${CODEX}\\${CODEX_X64}`;
    const alone = windowsHost({
      [`${BIN}\\codex.CMD`]: pnpmScriptLauncher(inStore(CODEX_AT, CODEX_ENTRY)),
      [`${CODEX}\\bin\\codex.js`]: "a script",
      [own]: PROGRAM,
    });
    expect(await findCodex(pathOf(BIN), undefined, alone)).toBe(own);
    // The project's whole node_modules a junction to where it really is: all of it is there.
    const there = "D:\\modules\\node_modules";
    expect(await findCodex(pathOf(BIN), undefined, project({}, {}, [MODULES, there]))).toBe(
      codex.replace(MODULES, there),
    );
  });

  it("takes nothing outside the project's own store, or where a .bin or a .pnpm that is a link leads", async () => {
    const outside = "C:\\Outside";
    const other = "C:\\work\\other\\node_modules";
    const named = `${outside}\\node_modules\\@openai\\codex`;
    /** Codex's package for this processor at `path`, as published. */
    const platformAt = (path: string) => ({
      [`${path}\\package.json`]: platformManifest(),
      [`${path}\\${CODEX_X64}`]: PROGRAM,
    });
    const elsewhere = (from: string, to: string) =>
      Object.fromEntries(
        Object.entries(projectFiles()).map(([path, text]) => [path.replace(from, to), text]),
      );
    const otherPackage = `${STORE}\\other@1.0.0\\node_modules\\other`;
    const program = `${PLATFORM}\\${CODEX_X64}`;
    const refused: LaunchHost[] = [
      // The project's `.pnpm` a junction out of it, or to another project's store.
      project({}, {}, [STORE, `${outside}\\.pnpm`]),
      project({}, {}, [STORE, `${other}\\.pnpm`]),
      // Its `.bin` a junction to another project's, beside a store of its own that would pass.
      windowsHost(
        { ...without(projectFiles(), `${BIN}\\codex.CMD`), ...elsewhere(MODULES, other) },
        {
          [BIN]: `${other}\\.bin`,
          [ALIAS]: PLATFORM,
          [ALIAS.replace(MODULES, other)]: PLATFORM.replace(MODULES, other),
        },
      ),
      // Codex's folder of the store, or Codex's package, a junction out of the store; or Codex's
      // package one to another package in it.
      project({}, {}, [`${STORE}\\${CODEX_AT}`, `${outside}\\${CODEX_AT}`]),
      project({}, {}, [CODEX, named]),
      project(
        {
          [`${otherPackage}\\bin\\codex.js`]: "a script",
          [`${otherPackage}\\${CODEX_X64}`]: PROGRAM,
        },
        { [CODEX]: otherPackage },
      ),
      // The alias a junction out of the store, or into another project's, to a package that would
      // pass.
      project(platformAt(named), { [ALIAS]: named }),
      project(platformAt(PLATFORM.replace(MODULES, other)), {
        [ALIAS]: PLATFORM.replace(MODULES, other),
      }),
      // The processor's package's vendor folder, its program or Codex's script a link out.
      project(
        { [`${outside}\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`]: PROGRAM },
        { [`${PLATFORM}\\vendor`]: `${outside}\\vendor` },
      ),
      project({ [`${outside}\\codex.exe`]: PROGRAM }, { [program]: `${outside}\\codex.exe` }),
      project(
        { [`${outside}\\bin\\codex.js`]: "a script" },
        { [`${CODEX}\\bin\\codex.js`]: `${outside}\\bin\\codex.js` },
      ),
      // The processor's package only at the project's top, outside its store, where Node looks next.
      windowsHost({
        ...without(projectFiles(), `${PLATFORM}\\package.json`, program),
        [`${MODULES}\\@openai\\codex-win32-x64\\package.json`]: platformManifest(),
        [`${MODULES}\\@openai\\codex-win32-x64\\${CODEX_X64}`]: PROGRAM,
      }),
      // A path two folders deep in the store, or that climbs out of it, and npm's launcher with
      // pnpm's path.
      project({
        [`${BIN}\\codex.CMD`]: pnpmScriptLauncher(inStore(`${CODEX_AT}\\deeper`, CODEX_ENTRY)),
        [`${STORE}\\${CODEX_AT}\\deeper\\${CODEX_ENTRY}`]: "a script",
        [`${STORE}\\${CODEX_AT}\\deeper\\node_modules\\@openai\\codex\\package.json`]:
          codexManifest(),
      }),
      project({
        [`${BIN}\\codex.CMD`]: pnpmScriptLauncher(inStore("..", CODEX_ENTRY)),
        [`${MODULES}\\${CODEX_ENTRY}`]: "a script",
      }),
      project({ [`${BIN}\\codex.CMD`]: npmScriptLauncher(inStore(CODEX_AT, CODEX_ENTRY)) }),
      // pnpm's launcher in a `.bin` outside a `node_modules`, or in a folder that is not `.bin`.
      windowsHost(
        {
          ...elsewhere(MODULES, `${PROJECT}\\tools`),
          ...without(projectFiles(), `${BIN}\\codex.CMD`),
        },
        {
          [ALIAS.replace(MODULES, `${PROJECT}\\tools`)]: PLATFORM.replace(
            MODULES,
            `${PROJECT}\\tools`,
          ),
        },
      ),
      windowsHost(
        {
          ...without(projectFiles(), `${BIN}\\codex.CMD`),
          [`${MODULES}\\bin\\codex.CMD`]: pnpmScriptLauncher(inStore(CODEX_AT, CODEX_ENTRY)),
        },
        { [ALIAS]: PLATFORM },
      ),
    ];
    const bins = pathOf(BIN, `${PROJECT}\\tools\\.bin`, `${MODULES}\\bin`);
    for (const host of refused) expect(await findCodex(bins, undefined, host)).toBeUndefined();
    const claudeRefused: LaunchHost[] = [
      project({}, {}, [STORE, `${outside}\\.pnpm`]),
      project({}, {}, [CLAUDE, `${outside}\\node_modules\\@anthropic-ai\\claude-code`]),
      project(
        { [`${outside}\\claude.exe`]: PROGRAM },
        {
          [`${CLAUDE}\\bin\\claude.exe`]: `${outside}\\claude.exe`,
        },
      ),
    ];
    for (const host of claudeRefused) await notFound(findClaude(pathOf(BIN), undefined, host));
  });
});

describe("the first program on the PATH, on Windows, with the platform passed in", () => {
  const NATIVE = "C:\\Users\\person\\.local\\bin";
  // npm's launchers, left after their packages were removed, ahead of programs installed on their own.
  const stale = () => ({
    [`${NPM}\\claude.cmd`]: npmProgramLauncher(CLAUDE_ENTRY),
    [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
    [`${NATIVE}\\claude.exe`]: PROGRAM,
    [`${NATIVE}\\codex.exe`]: PROGRAM,
  });

  it("is past a stale or refused launcher, in a later folder or with a later extension", async () => {
    const env = pathOf(NPM, "relative", NATIVE);
    for (const files of [
      stale(),
      // Launchers whose text is not npm's or pnpm's.
      {
        ...stale(),
        [`${NPM}\\claude.cmd`]: `@"%~dp0\\${CLAUDE_ENTRY}" %*\r\n`,
        [`${NPM}\\codex.cmd`]: "@ECHO off\r\n",
        [`${NPM}\\${CLAUDE_ENTRY}`]: PROGRAM,
      },
    ]) {
      const host = windowsHost(files);
      expect(await findClaude(env, undefined, host)).toBe(`${NATIVE}\\claude.exe`);
      expect(await findCodex(env, undefined, host)).toBe(`${NATIVE}\\codex.exe`);
      const input = { cwd: "C:\\work\\bot", instructions: "", env };
      expect((await codexSessionLaunch(input, undefined, host)).command).toBe(
        `${NATIVE}\\codex.exe`,
      );
    }
    // In one folder, PATHEXT's order: a refused `.bat` ahead of npm's `.cmd`.
    const both = windowsHost({
      [`${NPM}\\claude.bat`]: "@ECHO off\r\n",
      ...npmClaude(),
    });
    expect(await findClaude(pathOf(NPM, NATIVE), undefined, both)).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
  });

  it("is past a program that is text, such as one an install left, but not for a path given", async () => {
    const env = pathOf(NPM, NATIVE);
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    for (const text of ['echo "Error: native binary not installed." >&2\nexit 1\n', "", "M"]) {
      const host = windowsHost({
        [`${NPM}\\claude.exe`]: text,
        [`${NPM}\\codex.exe`]: text,
        [`${NATIVE}\\claude.exe`]: PROGRAM,
        [`${NATIVE}\\codex.exe`]: PROGRAM,
      });
      expect(await findClaude(env, undefined, host)).toBe(`${NATIVE}\\claude.exe`);
      expect(await findCodex(env, undefined, host)).toBe(`${NATIVE}\\codex.exe`);
      expect((await codexSessionLaunch(input, undefined, host)).command).toBe(
        `${NATIVE}\\codex.exe`,
      );
      expect(codexNameProgram({ text: "Name it.", ...input }, undefined, host)).toEqual({
        command: `${NATIVE}\\codex.exe`,
      });
      await notFound(findClaude(env, `${NPM}\\claude.exe`, host));
      expect(await findCodex(env, `${NPM}\\codex.exe`, host)).toBeUndefined();
      await notFound(codexSessionLaunch(input, `${NPM}\\codex.exe`, host));
    }
  });

  it("is past a file that is no program's start, though it starts with MZ, itself or through a launcher, but not for a path given", async () => {
    const env = pathOf(NPM, NATIVE);
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    for (const [how, text] of Object.entries(NOT_PROGRAMS)) {
      const direct = windowsHost({
        [`${NPM}\\claude.exe`]: text,
        [`${NPM}\\codex.exe`]: text,
        [`${NATIVE}\\claude.exe`]: PROGRAM,
        [`${NATIVE}\\codex.exe`]: PROGRAM,
      });
      const launched = windowsHost({
        ...stale(),
        ...npmClaude(),
        ...npmCodex(),
        [`${NPM}\\${CLAUDE_ENTRY}`]: text,
        [`${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`]: text,
      });
      for (const host of [direct, launched]) {
        expect(await findClaude(env, undefined, host), how).toBe(`${NATIVE}\\claude.exe`);
        expect(await findCodex(env, undefined, host), how).toBe(`${NATIVE}\\codex.exe`);
        expect((await codexSessionLaunch(input, undefined, host)).command, how).toBe(
          `${NATIVE}\\codex.exe`,
        );
        expect(codexNameProgram({ text: "Name it.", ...input }, undefined, host), how).toEqual({
          command: `${NATIVE}\\codex.exe`,
        });
      }
      // Given by its path, it is none, though a program is on the PATH.
      await notFound(findClaude(env, `${NPM}\\claude.exe`, direct));
      expect(await findCodex(env, `${NPM}\\codex.exe`, direct), how).toBeUndefined();
      await notFound(findClaude(env, `${NPM}\\claude.cmd`, launched));
      expect(await findCodex(env, `${NPM}\\codex.cmd`, launched), how).toBeUndefined();
      await notFound(codexSessionLaunch(input, `${NPM}\\codex.exe`, direct));
    }
    // The program itself, ahead on the PATH, is taken, as it is through its launcher.
    const first = windowsHost({ [`${NPM}\\claude.exe`]: PROGRAM, ...stale() });
    expect(await findClaude(env, undefined, first)).toBe(`${NPM}\\claude.exe`);
    expect(await findClaude(env, undefined, windowsHost({ ...stale(), ...npmClaude() }))).toBe(
      `${NPM}\\${CLAUDE_ENTRY}`,
    );
  });

  it("takes a program's PE header wherever its DOS header puts it, up to a bound, for any processor", async () => {
    const env = pathOf(NPM, NATIVE);
    for (const [text, found] of [
      [programWithHeaderAt(64), true],
      [programWithHeaderAt(PE_HEADER_FURTHEST), true],
      [programWithHeaderAt(PE_HEADER_FURTHEST + 8), false],
      [programWithHeaderAt(64, { machine: 0xaa64 }), true],
      [programWithHeaderAt(64, { machine: 0x14c, magic: 0x10b }), true],
    ] as const) {
      const host = windowsHost({ [`${NPM}\\claude.exe`]: text, ...stale() });
      expect(await findClaude(env, undefined, host)).toBe(
        found ? `${NPM}\\claude.exe` : `${NATIVE}\\claude.exe`,
      );
    }
  });

  it("is in its plain spelling when found through a PATH folder written with \\\\?\\", async () => {
    const host = windowsHost({ "C:\\Tools\\claude.exe": PROGRAM, "C:\\Tools\\codex.exe": PROGRAM });
    const env = pathOf("\\\\?\\C:\\Tools");
    const claude = await findClaude(env, undefined, host);
    expect(claude).toBe("C:\\Tools\\claude.exe");
    // So a sign-in's check takes it as the same program as itself.
    expect(sameProgram(claude, claude, host)).toBe(true);
    expect(await findCodex(env, undefined, host)).toBe("C:\\Tools\\codex.exe");
    expect(await findClaude({}, "\\\\?\\C:\\Tools\\claude.exe", host)).toBe(
      "C:\\Tools\\claude.exe",
    );
    // A launcher found through one leads to its program as the file system resolves it.
    const npm = pathOf(`\\\\?\\${NPM}`);
    expect(await findClaude(npm, undefined, windowsHost(npmClaude()))).toBe(
      `${NPM}\\${CLAUDE_ENTRY}`,
    );
  });

  it("is the first that is good, ahead of a later one", async () => {
    const host = windowsHost({ ...stale(), ...npmClaude() });
    expect(await findClaude(pathOf(NPM, NATIVE), undefined, host)).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
    expect(await findClaude(pathOf(NATIVE, NPM), undefined, host)).toBe(`${NATIVE}\\claude.exe`);
  });

  it("never takes another program for a path given, or for none on the PATH's qualified folders", async () => {
    const host = windowsHost({ ...stale(), "C:\\work\\bot\\claude.exe": PROGRAM });
    const env = pathOf(NATIVE);
    await notFound(findClaude(env, `${NPM}\\claude.cmd`, host));
    await notFound(findClaude(env, `${NPM}\\claude`, host));
    // Nor another of its extensions, past the refused one Windows would start.
    const both = windowsHost({ [`${NPM}\\claude.bat`]: "@ECHO off\r\n", ...npmClaude() });
    await notFound(findClaude({}, `${NPM}\\claude`, both));
    expect(await findClaude({}, `${NPM}\\claude.cmd`, both)).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
    expect(await findCodex(env, `${NPM}\\codex.cmd`, host)).toBeUndefined();
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    await notFound(codexSessionLaunch(input, `${NPM}\\codex.cmd`, host));
    expect(() => codexNameProgram({ text: "Name it.", ...input }, `${NPM}\\codex`, host)).toThrow(
      ProgramNotFoundError,
    );
    // The bot's folder, where a program starts, is never one of them.
    await notFound(findClaude(pathOf(NPM, "."), undefined, host));
  });

  it("is past a launcher whose program is not one, such as text an install left in its place, but not for a path given", async () => {
    const env = pathOf(NPM, NATIVE);
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    for (const text of ['echo "Error: native binary not installed." >&2\nexit 1\n', "", "M"]) {
      const host = windowsHost({
        ...stale(),
        ...npmClaude(),
        ...npmCodex(),
        [`${NPM}\\${CLAUDE_ENTRY}`]: text,
        [`${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`]: text,
      });
      expect(await findClaude(env, undefined, host)).toBe(`${NATIVE}\\claude.exe`);
      expect(await findCodex(env, undefined, host)).toBe(`${NATIVE}\\codex.exe`);
      expect((await codexSessionLaunch(input, undefined, host)).command).toBe(
        `${NATIVE}\\codex.exe`,
      );
      expect(codexNameProgram({ text: "Name it.", ...input }, undefined, host)).toEqual({
        command: `${NATIVE}\\codex.exe`,
      });
      await notFound(findClaude(env, `${NPM}\\claude.cmd`, host));
      expect(await findCodex(env, `${NPM}\\codex.cmd`, host)).toBeUndefined();
    }
    // A look reads a program through one handle: its DOS header, then the start of its PE header
    // where that says, and no more; none past a PE header said to be out of bounds. One it can't
    // open or read is not a program.
    const reading = (files: Record<string, string>) => {
      const found = windowsHost(files);
      const handles: [number, number][][] = [];
      const host: LaunchHost = {
        ...found,
        withFile: (path, use) =>
          found.withFile!(path, (at) => {
            const reads: [number, number][] = [];
            handles.push(reads);
            return use(
              (position, length) => (reads.push([position, length]), at(position, length)),
            );
          }),
      };
      return { host, handles };
    };
    const good = reading(npmClaude());
    expect(await findClaude(pathOf(NPM), undefined, good.host)).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
    expect(good.handles).toEqual([
      [
        [0, 64],
        [64, 26],
      ],
    ]);
    const far = reading({
      ...npmClaude(),
      [`${NPM}\\${CLAUDE_ENTRY}`]: NOT_PROGRAMS["its PE header said to be gigabytes in"]!,
    });
    await notFound(findClaude(pathOf(NPM), undefined, far.host));
    expect(far.handles).toEqual([[[0, 64]]]);
    const found = windowsHost(npmClaude());
    for (const withFile of [
      () => undefined,
      <T>(_: string, use: (at: ReadAt) => T) => use(() => undefined),
    ])
      await notFound(findClaude(pathOf(NPM), undefined, { ...found, withFile }));
  });

  it("never looks on the PATH for a path given, and takes only the file it names with its extension", async () => {
    const host = windowsHost({
      "C:\\Tools\\claude.exe": PROGRAM,
      "C:\\Tools\\codex.exe": PROGRAM,
      // What Windows would try after a missing file that names an extension.
      "C:\\Tools\\missing.cmd.exe": PROGRAM,
      "C:\\Tools\\missing.cmd.com": PROGRAM,
      "C:\\Tools\\missing.exe.exe": PROGRAM,
    });
    const env = pathOf("C:\\Tools");
    const input = { cwd: "C:\\work\\bot", instructions: "", env };
    const name = { text: "Name it.", ...input };
    // With no path given, each agent's own name is looked for on the PATH.
    expect(await findClaude(env, undefined, host)).toBe("C:\\Tools\\claude.exe");
    expect(await findCodex(env, undefined, host)).toBe("C:\\Tools\\codex.exe");
    expect((await codexSessionLaunch(input, undefined, host)).command).toBe("C:\\Tools\\codex.exe");
    expect(codexNameProgram(name, undefined, host).command).toBe("C:\\Tools\\codex.exe");
    // A bare name as Codex's path names no drive or share: it is never looked for on the PATH.
    for (const codexPath of ["codex.exe", "codex", "CODEX.EXE"]) {
      expect(await findCodex(env, codexPath, host)).toBeUndefined();
      await notFound(codexSessionLaunch(input, codexPath, host));
      expect(() => codexNameProgram(name, codexPath, host)).toThrow(ProgramNotFoundError);
    }
    await expect(findClaude(env, "claude.exe", host)).rejects.toThrow("must be absolute");
    // A missing file named with its extension is none, whatever is beside it.
    for (const given of ["C:\\Tools\\missing.cmd", "C:\\Tools\\missing.exe"]) {
      await notFound(findClaude(env, given, host));
      expect(await findCodex(env, given, host)).toBeUndefined();
      await notFound(codexSessionLaunch(input, given, host));
      expect(() => codexNameProgram(name, given, host)).toThrow(ProgramNotFoundError);
    }
    // A path with no extension is the program Windows finds there, as before.
    expect(await findClaude({}, "C:\\Tools\\claude", host)).toBe("C:\\Tools\\claude.exe");
    expect(await findCodex({}, "C:\\Tools\\codex", host)).toBe("C:\\Tools\\codex.exe");
  });
});

describe("Codex on Windows, with the platform passed in", () => {
  it("is the program its npm launcher's script starts, from the package for this processor", async () => {
    expect(await findCodex(pathOf(NPM), undefined, windowsHost(npmCodex()))).toBe(
      `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`,
    );
    expect(await findCodex(pathOf(NPM), undefined, windowsHost(npmCodex(), {}, "arm64"))).toBe(
      `${CODEX_PLATFORMS}\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe`,
    );
  });

  it("takes npm's package for this processor only as Codex declares it, never one an earlier or interrupted install left", async () => {
    const own = `${NPM}\\node_modules\\@openai\\codex\\package.json`;
    const platform = `${CODEX_PLATFORMS}\\codex-win32-x64\\package.json`;
    const program = `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`;
    const later = (tag: string) => `npm:@openai/codex@0.178.0-${tag}`;
    const refused: Record<string, string | undefined>[] = [
      // Codex updated past the package beside it, or that package past Codex.
      {
        [own]: codexManifest(
          {
            "@openai/codex-win32-x64": later("win32-x64"),
            "@openai/codex-win32-arm64": later("win32-arm64"),
          },
          "0.178.0",
        ),
      },
      { [platform]: platformManifest("win32-x64", { version: "0.178.0-win32-x64" }) },
      // Codex's manifest gone, unreadable, or declaring nothing for this processor.
      { [own]: undefined },
      { [own]: "{" },
      { [own]: codexManifest({}) },
      // The package's manifest gone, unreadable, or not Codex's for Windows on this processor.
      ...[undefined, "", "{", "null", "[]", "{}"].map((text) => ({ [platform]: text })),
      ...[
        { name: "@openai/codex-win32-x64" },
        { name: "@someone/codex" },
        { version: "0.177.3" },
        { os: ["linux"] },
        { os: ["win32", "linux"] },
        { cpu: ["arm64"] },
        { cpu: "x64" },
      ].map((more) => ({ [platform]: platformManifest("win32-x64", more) })),
    ];
    for (const change of refused) {
      const files: Record<string, string> = { ...npmCodex() };
      for (const [path, text] of Object.entries(change))
        if (text === undefined) delete files[path];
        else files[path] = text;
      expect(
        await findCodex(pathOf(NPM), undefined, windowsHost(files)),
        JSON.stringify(change),
      ).toBeUndefined();
    }
    // As published, at another version: taken.
    const next = {
      ...npmCodex(),
      [own]: codexManifest(
        {
          "@openai/codex-win32-x64": later("win32-x64"),
          "@openai/codex-win32-arm64": later("win32-arm64"),
        },
        "0.178.0",
      ),
      [platform]: platformManifest("win32-x64", { version: "0.178.0-win32-x64" }),
    };
    expect(await findCodex(pathOf(NPM), undefined, windowsHost(next))).toBe(program);
    // A Codex that brings its program in its own package, with no package for the processor, is
    // taken as its script takes it, with no manifest read.
    const bundled = `${NPM}\\node_modules\\@openai\\codex\\${CODEX_X64}`;
    expect(
      await findCodex(
        pathOf(NPM),
        undefined,
        windowsHost({
          [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
          [`${NPM}\\${CODEX_ENTRY}`]: "a script",
          [bundled]: PROGRAM,
        }),
      ),
    ).toBe(bundled);
  });

  it("finds pnpm's package beside it through its links, or else the program in its own package", async () => {
    // pnpm's store holds the alias Codex declares under Codex's own name, at its version.
    const pnpmStore = `${PNPM}\\global\\5\\.pnpm`;
    const codex = `${pnpmStore}\\@openai+codex@0.177.3\\node_modules\\@openai\\codex`;
    const platform = `${pnpmStore}\\@openai+codex@0.177.3-win32-x64\\node_modules\\@openai\\codex`;
    const pnpm = windowsHost(
      {
        [`${PNPM}\\codex.CMD`]: pnpmScriptLauncher(`global\\5\\${CODEX_ENTRY}`),
        [`${codex}\\package.json`]: codexManifest(),
        [`${codex}\\bin\\codex.js`]: "a script",
        [`${platform}\\package.json`]: platformManifest(),
        [`${platform}\\${CODEX_X64}`]: PROGRAM,
      },
      {
        [`${PNPM}\\global\\5\\node_modules\\@openai\\codex`]: codex,
        [`${pnpmStore}\\@openai+codex@0.177.3\\node_modules\\@openai\\codex-win32-x64`]: platform,
      },
    );
    expect(await findCodex(pathOf(PNPM), undefined, pnpm)).toBe(`${platform}\\${CODEX_X64}`);
    expect((await findCodexProgram(pathOf(PNPM), undefined, pnpm))?.launcher).toEqual({
      manager: "pnpm",
      root: codex,
    });

    const own = windowsHost({
      [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
      [`${NPM}\\${CODEX_ENTRY}`]: "a script",
      [`${NPM}\\node_modules\\@openai\\codex\\${CODEX_X64}`]: PROGRAM,
    });
    expect(await findCodex(pathOf(NPM), undefined, own)).toBe(
      `${NPM}\\node_modules\\@openai\\codex\\${CODEX_X64}`,
    );
  });

  it("is not found past a processor's package without its program, outside its folder, or with no script", async () => {
    const files = npmCodex();
    const withoutProgram = Object.fromEntries(
      Object.entries(files).filter(([path]) => !path.endsWith(`x64\\${CODEX_X64}`)),
    );
    const elsewhere = "C:\\Users\\person\\AppData\\Roaming\\elsewhere";
    const refused: LaunchHost[] = [
      // Its script would stop there, so its own copy is not taken.
      windowsHost({
        ...withoutProgram,
        [`${NPM}\\node_modules\\@openai\\codex\\${CODEX_X64}`]: PROGRAM,
      }),
      // The processor's package a junction to a folder outside, or its program a link out of it.
      windowsHost(
        {
          ...files,
          "C:\\Outside\\codex-win32-x64\\package.json": platformManifest(),
          [`C:\\Outside\\codex-win32-x64\\${CODEX_X64}`]: PROGRAM,
        },
        { [`${CODEX_PLATFORMS}\\codex-win32-x64`]: "C:\\Outside\\codex-win32-x64" },
      ),
      windowsHost(
        { ...files, [`${NPM}\\node_modules\\other\\codex.exe`]: PROGRAM },
        {
          [`${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`]: `${NPM}\\node_modules\\other\\codex.exe`,
        },
      ),
      // Up and out of its own folder, to a whole install there.
      windowsHost({
        [`${NPM}\\codex.cmd`]: npmScriptLauncher(`..\\elsewhere\\${CODEX_ENTRY}`),
        ...Object.fromEntries(
          Object.entries(files)
            .filter(([path]) => !path.endsWith("codex.cmd"))
            .map(([path, text]) => [path.replace(NPM, elsewhere), text]),
        ),
      }),
      windowsHost(
        Object.fromEntries(Object.entries(files).filter(([path]) => !path.endsWith("codex.js"))),
      ),
      windowsHost(files, {}, "ia32"),
    ];
    for (const host of refused)
      expect(await findCodex(pathOf(NPM), undefined, host)).toBeUndefined();
  });

  it("is not found when its package, or the processor's package, is a link to another package in the launcher's folder", async () => {
    const codex = `${NPM}\\node_modules\\@openai\\codex`;
    const platform = `${CODEX_PLATFORMS}\\codex-win32-x64`;
    for (const program of [CODEX_X64, "vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe"]) {
      const refused: LaunchHost[] = [
        // The processor's package another package, or Codex's own with its manifest, with a
        // program where Codex's would be.
        ...[
          `${NPM}\\node_modules\\other`,
          `${NPM}\\node_modules\\@someone\\codex-win32-x64`,
          codex,
        ].map((other) =>
          windowsHost(
            {
              [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
              [`${NPM}\\${CODEX_ENTRY}`]: "a script",
              [`${codex}\\package.json`]: codexManifest(),
              [`${other}\\package.json`]: other === codex ? codexManifest() : platformManifest(),
              [`${other}\\${program}`]: PROGRAM,
            },
            { [platform]: other },
          ),
        ),
        // Codex's own package another package, with a script and a program in its own vendor
        // folder, where Codex keeps its own copy.
        ...[`${NPM}\\node_modules\\other`, `${NPM}\\node_modules\\@someone\\codex`].map((other) =>
          windowsHost(
            {
              [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
              [`${other}\\bin\\codex.js`]: "a script",
              [`${other}\\${program}`]: PROGRAM,
            },
            { [codex]: other },
          ),
        ),
      ];
      for (const host of refused) {
        expect(await findCodex(pathOf(NPM), undefined, host)).toBeUndefined();
        expect(await findCodex({}, `${NPM}\\codex.cmd`, host)).toBeUndefined();
      }
    }
  });

  it("finds Codex 0.100.0's program, in its vendor's codex folder, with the same checks", async () => {
    const OLD_X64 = "vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe";
    const files = Object.fromEntries(
      Object.entries(npmCodex()).filter(([path]) => !path.endsWith(`x64\\${CODEX_X64}`)),
    );
    const platform = `${CODEX_PLATFORMS}\\codex-win32-x64`;
    const host = windowsHost({ ...files, [`${platform}\\${OLD_X64}`]: PROGRAM });
    expect(await findCodex(pathOf(NPM), undefined, host)).toBe(`${platform}\\${OLD_X64}`);
    // With no processor's package, its own copy, as 0.100.0's script takes it.
    const own = `${NPM}\\node_modules\\@openai\\codex`;
    const alone = windowsHost({
      [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
      [`${NPM}\\${CODEX_ENTRY}`]: "a script",
      [`${own}\\${OLD_X64}`]: PROGRAM,
    });
    expect(await findCodex(pathOf(NPM), undefined, alone)).toBe(`${own}\\${OLD_X64}`);

    const refused: LaunchHost[] = [
      // Both places hold a program, as no install lays out.
      windowsHost({ ...npmCodex(), [`${platform}\\${OLD_X64}`]: PROGRAM }),
      // The program a link out of its package.
      windowsHost(
        { ...files, [`${NPM}\\node_modules\\other\\codex.exe`]: PROGRAM },
        { [`${platform}\\${OLD_X64}`]: `${NPM}\\node_modules\\other\\codex.exe` },
      ),
    ];
    for (const each of refused)
      expect(await findCodex(pathOf(NPM), undefined, each)).toBeUndefined();
  });

  it("is not found when its program, its vendor folder or its script is a link to another file in its own package", async () => {
    const platform = `${CODEX_PLATFORMS}\\codex-win32-x64`;
    const triple = `${platform}\\vendor\\x86_64-pc-windows-msvc`;
    const own = `${NPM}\\node_modules\\@openai\\codex`;
    const files = {
      ...npmCodex(),
      [`${triple}\\path\\rg.exe`]: PROGRAM,
      [`${triple}\\path\\codex.exe`]: PROGRAM,
      [`${own}\\lib\\codex.js`]: "a script",
    };
    // Codex's own copy alone, with no processor's package, and another program it carries.
    const alone = {
      [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
      [`${NPM}\\${CODEX_ENTRY}`]: "a script",
      [`${own}\\${CODEX_X64}`]: PROGRAM,
      [`${own}\\vendor\\x86_64-pc-windows-msvc\\path\\rg.exe`]: PROGRAM,
    };
    const refused: LaunchHost[] = [
      windowsHost(files, { [`${platform}\\${CODEX_X64}`]: `${triple}\\path\\rg.exe` }),
      windowsHost(files, { [`${triple}\\bin`]: `${triple}\\path` }),
      windowsHost(files, { [`${NPM}\\${CODEX_ENTRY}`]: `${own}\\lib\\codex.js` }),
      windowsHost(alone, {
        [`${own}\\${CODEX_X64}`]: `${own}\\vendor\\x86_64-pc-windows-msvc\\path\\rg.exe`,
      }),
    ];
    for (const host of refused) {
      expect(await findCodex(pathOf(NPM), undefined, host)).toBeUndefined();
      expect(await findCodex({}, `${NPM}\\codex.cmd`, host)).toBeUndefined();
    }
    // With no such link, each is found, through the PATH's folder in another case or by its short
    // name, and on Arm too.
    const short = "C:\\Users\\PERSON~1\\AppData\\Roaming\\npm";
    const person = { "C:\\Users\\PERSON~1": "C:\\Users\\person" };
    for (const folder of [NPM, NPM.toUpperCase(), short]) {
      expect(await findCodex(pathOf(folder), undefined, windowsHost(files, person))).toBe(
        `${platform}\\${CODEX_X64}`,
      );
      expect(await findCodex(pathOf(folder), undefined, windowsHost(alone, person))).toBe(
        `${own}\\${CODEX_X64}`,
      );
    }
    expect(await findCodex(pathOf(NPM), undefined, windowsHost(files, {}, "arm64"))).toBe(
      `${CODEX_PLATFORMS}\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe`,
    );
  });

  it("is not found when its script is a link out of its package, or its launcher's text is not npm's or pnpm's", async () => {
    const files = npmCodex();
    const withoutScript = Object.fromEntries(
      Object.entries(files).filter(([path]) => !path.endsWith("codex.js")),
    );
    const outside = "C:\\Outside\\codex";
    const refused: LaunchHost[] = [
      // Node would run the script where the link leads, with a whole install beside it there.
      windowsHost(
        {
          ...withoutScript,
          [`${outside}\\bin\\codex.js`]: "a script",
          [`${outside}\\package.json`]: codexManifest(),
          [`${outside}\\node_modules\\@openai\\codex-win32-x64\\package.json`]: platformManifest(),
          [`${outside}\\node_modules\\@openai\\codex-win32-x64\\${CODEX_X64}`]: PROGRAM,
        },
        { [`${NPM}\\${CODEX_ENTRY}`]: `${outside}\\bin\\codex.js` },
      ),
      // Or in another package in the launcher's folder.
      windowsHost(
        { ...withoutScript, [`${NPM}\\node_modules\\other\\bin\\codex.js`]: "a script" },
        { [`${NPM}\\${CODEX_ENTRY}`]: `${NPM}\\node_modules\\other\\bin\\codex.js` },
      ),
      // pnpm's launcher whose two starts disagree, each a Codex script.
      windowsHost({
        ...files,
        [`${NPM}\\codex.cmd`]: pnpmScriptLauncher(CODEX_ENTRY).replace(
          `node  "%~dp0\\${CODEX_ENTRY}"`,
          `node  "%~dp0\\..\\elsewhere\\${CODEX_ENTRY}"`,
        ),
      }),
      // A program's launcher, which would start the script itself.
      windowsHost({ ...files, [`${NPM}\\codex.cmd`]: npmProgramLauncher(CODEX_ENTRY) }),
      // The right script only in a comment, ahead of npm's launcher for another.
      windowsHost({
        ...files,
        [`${NPM}\\codex.cmd`]: `REM "%dp0%\\${CODEX_ENTRY}"\r\n${npmScriptLauncher("other.js")}`,
      }),
    ];
    for (const host of refused)
      expect(await findCodex(pathOf(NPM), undefined, host)).toBeUndefined();
    // pnpm's own launcher, its two starts agreeing.
    expect(
      await findCodex(
        pathOf(NPM),
        undefined,
        windowsHost({ ...files, [`${NPM}\\codex.cmd`]: pnpmScriptLauncher(CODEX_ENTRY) }),
      ),
    ).toBe(`${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`);
  });

  it("starts that program for a session and a name, never cmd.exe, and never a bare name", async () => {
    const host = windowsHost(npmCodex());
    const program = `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`;
    const env = { ...pathOf(NPM), ComSpec: "C:\\Windows\\System32\\cmd.exe" };
    const url = "http://127.0.0.1:1/mcp?a=1&b=2";
    const launch = await codexSessionLaunch(
      { cwd: "C:\\work", instructions: "", env, toolServer: { url, bearerToken: "t" } },
      undefined,
      host,
    );
    expect(launch.command).toBe(program);
    expect(launch.args).toContain(`mcp_servers.clawtrate.url=${JSON.stringify(url)}`);
    expect(launch).not.toHaveProperty("windowsVerbatimArguments");
    const input = { text: "Name it.", env, cwd: "C:\\work\\bot" };
    const named = codexNameProgram(input, undefined, host);
    expect(named.command).toBe(program);
    expect(codexToolServerList(input, named)).toMatchObject({ command: program });
    expect(codexNameCall(input, named)).toMatchObject({ command: program });
    // With no program found, the bot's folder, where Windows would look first, is not asked.
    expect(() => codexNameProgram(input, undefined, windowsHost({}))).toThrow(ProgramNotFoundError);
  });

  it("looks once for a session and starts the program that look found, never a second look's", async () => {
    const found = windowsHost(npmCodex());
    let reads = 0;
    // A second look would read a launcher that leads elsewhere.
    const host: LaunchHost = {
      ...found,
      read: (path) =>
        !path.endsWith("codex.cmd") || (reads += 1) === 1
          ? found.read!(path)
          : npmScriptLauncher(`..\\elsewhere\\${CODEX_ENTRY}`),
    };
    const input = { cwd: "C:\\work\\bot", instructions: "", env: pathOf(NPM) };
    expect(await codexSessionLaunch(input, undefined, host)).toEqual({
      command: `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`,
      args: ["app-server"],
      cwd: "C:\\work\\bot",
      env: {
        ...pathOf(NPM),
        CODEX_MANAGED_PACKAGE_ROOT: `${NPM}\\node_modules\\@openai\\codex`,
        CODEX_MANAGED_BY_NPM: "1",
      },
    });
    expect(reads).toBe(1);
  });

  it("starts nothing for a session when the path given is relative, on no drive's root, or missing", async () => {
    // Windows would find these in the bot's folder, where a session starts.
    const bot = "C:\\work\\bot";
    const host = windowsHost({
      [`${bot}\\codex.exe`]: PROGRAM,
      [`${bot}\\bin\\codex.exe`]: PROGRAM,
      "C:\\Tools\\codex.exe": PROGRAM,
    });
    const input = { cwd: bot, instructions: "", env: {} };
    for (const codexPath of [
      undefined,
      "codex.exe",
      "bin\\codex.exe",
      ".\\codex.exe",
      "C:codex.exe",
      "\\Tools\\codex.exe",
      "C:\\Missing\\codex.exe",
    ])
      await notFound(codexSessionLaunch(input, codexPath, host));
    expect((await codexSessionLaunch(input, "C:\\Tools\\codex.exe", host)).command).toBe(
      "C:\\Tools\\codex.exe",
    );
  });

  it("a session of the adapter with no program found starts nothing, on this computer", async () => {
    const missing = join(tempDir("windows-find-"), "missing", "codex.exe");
    for (const codexPath of [missing, "codex.exe", "C:codex.exe"]) {
      const adapter = new CodexAdapter({ version: "1.2.3", codexPath });
      await notFound(adapter.openSession({ cwd: tempDir("bot-"), instructions: "", env: {} }));
    }
  });
});

describe("the environment Codex starts with on Windows, with the platform passed in", () => {
  const program = `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`;
  const root = `${NPM}\\node_modules\\@openai\\codex`;
  const HOME = "C:\\Users\\person\\codex-work";
  /** What Codex's script sets for npm's install. */
  const managed = { CODEX_MANAGED_PACKAGE_ROOT: root, CODEX_MANAGED_BY_NPM: "1" };
  /** A session's environment: names Codex's script clears, in several cases, and others it keeps. */
  const given = {
    ...pathOf(NPM),
    codex_managed_by_bun: "1",
    Codex_Managed_By_Pnpm: "1",
    CODEX_MANAGED_BY_VITE_PLUS: "1",
    CODEX_MANAGED_BY_NPM: "0",
    codex_managed_package_root: "C:\\Elsewhere",
    Osc7577_Token: "pane",
    PROGRAM_RESUME_TOKEN: "legacy",
    CODEX_MANAGED_BY_NPMX: "kept",
    OTHER: "kept",
  };
  const kept = { ...pathOf(NPM), CODEX_MANAGED_BY_NPMX: "kept", OTHER: "kept" };
  /** Codex's program as a stand-in: each start is kept, and it ends at once. */
  const ending =
    (launches: CodexLaunch[]) =>
    (launch: CodexLaunch): CodexProcess => {
      launches.push(launch);
      return {
        transport: {
          send() {},
          onFrame: () => () => {},
          onExit: (listener) => (listener({ status: "cancelled" }), () => {}),
        },
        stop() {},
      };
    };

  it("is what Codex's script hands it, for every start npm's launcher leads to, each from one look", async () => {
    const found = windowsHost(npmCodex());
    let reads = 0;
    const host: LaunchHost = {
      ...found,
      read: (path) => ((reads += path.endsWith("codex.cmd") ? 1 : 0), found.read!(path)),
    };
    /** One look's worth of reading: the launcher's text, once. */
    const once = async <T>(start: () => Promise<T>): Promise<T> => {
      reads = 0;
      const result = await start();
      expect(reads).toBe(1);
      return result;
    };
    const launches: CodexLaunch[] = [];
    const calls: ProgramCall[] = [];
    const startProgram: StartProgram = (call) => {
      calls.push(call);
      const stdout = call.args.includes("list") ? "[]" : "A name\n";
      return { ended: Promise.resolve({ code: 0, stdout }), stop: () => {} };
    };
    const adapter = new CodexAdapter({
      version: "1.2.3",
      host,
      start: ending(launches),
      startProgram,
    });
    const expected = { ...kept, CODEX_HOME: HOME, ...managed };
    const cwd = "C:\\work";
    const look = { env: given, home: HOME, cwd, signal: new AbortController().signal };

    const session = { cwd, instructions: "", env: given, home: HOME };
    expect(await once(() => codexSessionLaunch(session, undefined, host))).toEqual({
      command: program,
      args: ["app-server"],
      cwd,
      env: expected,
    });
    await once(() => adapter.look(look));
    expect(await once(() => adapter.signInLaunch(look))).toEqual({
      command: program,
      args: ["login"],
      cwd,
      env: expected,
    });
    await once(() => adapter.deviceSignIn(look));
    expect(launches).toEqual([
      { command: program, args: ["app-server"], cwd, env: expected },
      { command: program, args: ["app-server"], cwd, env: expected },
    ]);
    // A task's name: its list and its name start the same program with the same environment.
    await once(() => adapter.nameTask({ text: "Name it.", env: given, home: HOME, cwd }));
    expect(calls.map(({ command, env }) => ({ command, env }))).toEqual([
      { command: program, env: expected },
      { command: program, env: expected },
    ]);
    // A question also lists and starts with a single lookup, including the wrapper's environment.
    await once(() =>
      adapter.askOnce({ prompt: "Pick a color.", model: "test", env: given, home: HOME, cwd }),
    );
    expect(calls.slice(2).map(({ command, env }) => ({ command, env }))).toEqual([
      { command: program, env: expected },
      { command: program, env: expected },
    ]);
    // The engine's own look before a sign-in's start finds the same.
    expect(await sessionStart("codex", { ...given, CODEX_HOME: HOME }, host)).toEqual({
      command: program,
      env: expected,
    });
  });

  it("is the environment as it is for a program found as itself, and anywhere but Windows", async () => {
    const native = "C:\\Users\\person\\.local\\bin";
    const host = windowsHost({ [`${native}\\codex.exe`]: PROGRAM, ...npmCodex() });
    // Ahead of npm's launcher on the PATH, and given by its path.
    const env = { ...given, ...pathOf(native, NPM) };
    const exe = `${native}\\codex.exe`;
    for (const codexPath of [undefined, exe]) {
      expect(await findCodexProgram(env, codexPath, host)).toEqual({ command: exe });
      const input = { cwd: "C:\\work", instructions: "", env };
      expect((await codexSessionLaunch(input, codexPath, host)).env).toEqual(env);
    }
    expect(await sessionStart("codex", env, host)).toEqual({ command: exe, env });
    const adapter = new CodexAdapter({ version: "1.2.3", host });
    const look = { env, cwd: "C:\\work", signal: new AbortController().signal };
    expect((await adapter.signInLaunch(look))?.env).toEqual(env);
    // Elsewhere, and for the name a recording's transport is given, nothing is added or taken out.
    const elsewhere = join(tempDir("codex-elsewhere-"), "codex");
    writeFileSync(elsewhere, "#!/bin/sh\n");
    chmodSync(elsewhere, 0o755);
    expect(await findCodexProgram(given, elsewhere, { ...host, platform: "linux" })).toEqual({
      command: elsewhere,
    });
    expect(codexLaunch({ cwd: "C:\\work", instructions: "", env: given }).env).toEqual(given);
    expect(codexProgramEnv(given, { command: exe })).toEqual(given);
  });

  it("takes out each name Codex's script clears, in any case, then sets the manager's own mark", () => {
    const launcher = (manager: "npm" | "pnpm") => ({
      command: program,
      launcher: { manager, root },
    });
    expect(codexProgramEnv(given, launcher("npm"))).toEqual({ ...kept, ...managed });
    expect(codexProgramEnv(given, launcher("pnpm"))).toEqual({
      ...kept,
      CODEX_MANAGED_PACKAGE_ROOT: root,
      CODEX_MANAGED_BY_PNPM: "1",
    });
  });
});

describe("whether two paths name the same program", () => {
  const host = windowsHost({
    "C:\\Tools\\claude.exe": PROGRAM,
    "C:\\Other\\claude.exe": PROGRAM,
  });
  const program = "C:\\Tools\\claude.exe";

  it("elsewhere, is the same text and nothing else", () => {
    const mac: LaunchHost = { platform: "darwin", exists: () => expect.fail("looked") };
    expect(sameProgram("/opt/bin/claude", "/opt/bin/claude", mac)).toBe(true);
    expect(sameProgram("/opt/bin/claude", "/opt/bin/Claude", mac)).toBe(false);
  });

  it("on Windows, takes another case of the same file, and refuses another file or none", () => {
    expect(sameProgram(program, program, host)).toBe(true);
    expect(sameProgram("c:\\TOOLS\\Claude.EXE", program, host)).toBe(true);
    expect(sameProgram("C:\\Other\\claude.exe", program, host)).toBe(false);
    expect(sameProgram("C:\\Missing\\claude.exe", program, host)).toBe(false);
    expect(sameProgram("C:\\Missing\\claude.exe", "C:\\Missing\\claude.exe", host)).toBe(false);
  });

  it("on Windows, refuses every spelling Windows reads in more than one way", () => {
    for (const spelling of [
      "C:\\Tools\\..\\Tools\\claude.exe",
      "C:\\Tools\\.\\claude.exe",
      "C:\\Tools\\\\claude.exe",
      "C:/Tools/claude.exe",
      "C:\\Tools\\claude.exe.",
      "C:\\Tools\\claude.exe ",
      "C:\\Tools.\\claude.exe",
      "C:\\Tools\\claude.exe::$DATA",
      "\\\\?\\C:\\Tools\\claude.exe",
      "\\\\.\\C:\\Tools\\claude.exe",
      "C:claude.exe",
      "\\Tools\\claude.exe",
      "claude.exe",
    ]) {
      expect(sameProgram(spelling, program, host)).toBe(false);
      expect(sameProgram(program, spelling, host)).toBe(false);
    }
  });

  it("on Windows, refuses a launcher, another path or a name with no program's extension that leads to the program", () => {
    const linked = windowsHost(
      { "C:\\Tools\\claude.exe": PROGRAM },
      {
        "C:\\Tools\\claude.cmd": program,
        "C:\\Tools\\claude.bat": program,
        "C:\\Tools\\claude": program,
        "C:\\Alias\\claude.exe": program,
      },
    );
    for (const alias of [
      "C:\\Tools\\claude.cmd",
      "C:\\Tools\\claude.bat",
      "C:\\Tools\\claude",
      "C:\\Alias\\claude.exe",
    ]) {
      expect(sameProgram(alias, program, linked)).toBe(false);
      expect(sameProgram(program, alias, linked)).toBe(false);
      expect(sameProgram(alias, alias, linked)).toBe(alias === "C:\\Alias\\claude.exe");
    }
    expect(sameProgram("c:\\tools\\CLAUDE.exe", program, linked)).toBe(true);
  });

  it("on Windows, takes two spellings a case-sensitive folder keeps apart for two programs", () => {
    const apart: LaunchHost = { platform: "win32", exists: () => true, real: (path) => path };
    expect(sameProgram("C:\\cs\\claude.exe", "C:\\cs\\Claude.exe", apart)).toBe(false);
    expect(sameProgram("C:\\cs\\claude.exe", "C:\\cs\\claude.exe", apart)).toBe(true);
  });
});

describe("a launcher's or a manifest's text, as this computer reads it", () => {
  /** `node:fs` itself: what is set on it reaches every module's named imports once synced. */
  const fs = createRequire(import.meta.url)("node:fs") as {
    statSync: typeof statSync;
    openSync: typeof openSync;
    readSync: typeof readSync;
    closeSync: typeof closeSync;
  };
  const real = { statSync, openSync, readSync, closeSync };
  /** Runs `body` with `stands` in place of those of `node:fs`, then puts the real ones back. */
  const withFs = (stands: Partial<typeof fs>, body: () => void) => {
    Object.assign(fs, stands);
    syncBuiltinESMExports();
    try {
      body();
    } finally {
      Object.assign(fs, real);
      syncBuiltinESMExports();
    }
  };
  /** A file of `bytes` letters in a folder of its own. */
  const file = (bytes: number) => {
    const path = join(tempDir("launcher-read-"), "codex.cmd");
    writeFileSync(path, "x".repeat(bytes));
    return path;
  };
  /** Reads `path` with each read given at most `most` bytes, keeping how many each read. */
  const readShort = (path: string, most: number, grow?: () => void) => {
    const got: number[] = [];
    let text: string | undefined;
    withFs(
      {
        readSync: ((fd: number, buffer: Buffer, offset: number, length: number, at: number) => {
          if (got.length === 0) grow?.();
          const bytes = real.readSync(fd, buffer, offset, Math.min(length, most), at);
          got.push(bytes);
          return bytes;
        }) as typeof readSync,
      },
      () => (text = THIS_HOST.read!(path)),
    );
    return { text, read: got.reduce((sum, each) => sum + each, 0), reads: got.length };
  };

  it("is the whole file up to its bound, and none past it", () => {
    expect(THIS_HOST.read!(file(0))).toBe("");
    expect(THIS_HOST.read!(file(LAUNCHER_MAX_BYTES))).toBe("x".repeat(LAUNCHER_MAX_BYTES));
    expect(THIS_HOST.read!(file(LAUNCHER_MAX_BYTES + 1))).toBeUndefined();
  });

  it("is none for a file longer than its bound, though its size was looked at before it grew", () => {
    const grown = file(4 * LAUNCHER_MAX_BYTES);
    const before = real.statSync(file(16));
    withFs({ statSync: (() => before) as unknown as typeof statSync }, () =>
      expect(THIS_HOST.read!(grown)).toBeUndefined(),
    );
  });

  it("reads on past short reads, to its bound and one byte more at most, however the file grows", () => {
    const whole = readShort(file(LAUNCHER_MAX_BYTES), 1000);
    expect(whole).toEqual({
      text: "x".repeat(LAUNCHER_MAX_BYTES),
      read: LAUNCHER_MAX_BYTES,
      reads: 67,
    });
    const over = readShort(file(LAUNCHER_MAX_BYTES + 1), 1000);
    expect(over).toEqual({ text: undefined, read: LAUNCHER_MAX_BYTES + 1, reads: 66 });
    // Small when opened, four times its bound by its first read.
    const path = file(16);
    const grows = readShort(path, 1000, () =>
      appendFileSync(path, "y".repeat(4 * LAUNCHER_MAX_BYTES)),
    );
    expect(grows).toEqual({ text: undefined, read: LAUNCHER_MAX_BYTES + 1, reads: 66 });
  });

  it("closes the file it opened when a read fails", () => {
    const path = file(16);
    const opened: number[] = [];
    const closed: number[] = [];
    withFs(
      {
        openSync: ((...args: Parameters<typeof openSync>) => {
          const fd = real.openSync(...args);
          opened.push(fd);
          return fd;
        }) as typeof openSync,
        readSync: (() => {
          throw new Error("made-up read failure");
        }) as typeof readSync,
        closeSync: ((fd: number) => {
          closed.push(fd);
          real.closeSync(fd);
        }) as typeof closeSync,
      },
      () => expect(THIS_HOST.read!(path)).toBeUndefined(),
    );
    expect(opened).toHaveLength(1);
    expect(closed).toEqual(opened);
  });
});

describe("a program's start, as this computer reads it", () => {
  /** `node:fs` itself: what is set on it reaches every module's named imports once synced. */
  const fs = createRequire(import.meta.url)("node:fs") as {
    openSync: typeof openSync;
    readSync: typeof readSync;
    closeSync: typeof closeSync;
  };
  const real = { openSync, readSync, closeSync };
  /**
   * What `use` makes of `path` through `THIS_HOST`, each read given at most `most` bytes or, with
   * `fails`, failing; with the handles opened and closed, and each read's buffer size and position.
   */
  const through = <T>(path: string, use: (at: ReadAt) => T, most = Infinity, fails = false) => {
    const opened: number[] = [];
    const closed: number[] = [];
    const reads: [number, number][] = [];
    Object.assign(fs, {
      openSync: ((...args: Parameters<typeof openSync>) => {
        const fd = real.openSync(...args);
        opened.push(fd);
        return fd;
      }) as typeof openSync,
      readSync: ((fd: number, buffer: Buffer, offset: number, length: number, at: number) => {
        reads.push([buffer.length, at]);
        if (fails) throw new Error("made-up read failure");
        return real.readSync(fd, buffer, offset, Math.min(length, most), at);
      }) as typeof readSync,
      closeSync: ((fd: number) => {
        closed.push(fd);
        real.closeSync(fd);
      }) as typeof closeSync,
    });
    syncBuiltinESMExports();
    try {
      return { made: THIS_HOST.withFile!(path, use), opened, closed, reads };
    } finally {
      Object.assign(fs, real);
      syncBuiltinESMExports();
    }
  };
  const program = () => {
    const path = join(tempDir("program-read-"), "claude.exe");
    writeFileSync(path, PROGRAM);
    return path;
  };
  const bytes = Buffer.from(PROGRAM, "latin1");

  it("is read through one handle, closed after, each read as long as asked and no longer, past short reads", () => {
    const read = through(program(), (at) => [at(0, 64), at(64, 26), at(4096, 26)], 5);
    expect(read.made).toEqual([bytes.subarray(0, 64), bytes.subarray(64, 90), Buffer.alloc(0)]);
    expect(read.opened).toHaveLength(1);
    expect(read.closed).toEqual(read.opened);
    // Five bytes at most a read: 13 for the first 64, 6 for the next 26, and one past the end.
    expect(read.reads).toHaveLength(20);
    expect(new Set(read.reads.map(([size]) => size))).toEqual(new Set([64, 26]));
    expect(read.reads.at(-1)).toEqual([26, 4096]);
  });

  it("is none where it can't be opened, and a read that fails is none, the file closed", () => {
    const missing = through(join(tempDir("program-read-"), "missing.exe"), () => "used");
    expect(missing).toMatchObject({ made: undefined, opened: [], closed: [], reads: [] });
    const failing = through(program(), (at) => [at(0, 64), at(64, 26)], Infinity, true);
    expect(failing.made).toEqual([undefined, undefined]);
    expect(failing.opened).toHaveLength(1);
    expect(failing.closed).toEqual(failing.opened);
  });
});

describe.runIf(process.platform === "win32")("on this Windows computer", () => {
  /** A file at `path`, its folders made; nothing ever runs it. */
  const place = (path: string, text = PROGRAM) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const withNpm = (root: string) => {
    const npm = join(root, "npm");
    place(join(npm, "claude.cmd"), npmProgramLauncher(CLAUDE_ENTRY));
    place(join(npm, "claude.ps1"), "#!/usr/bin/env pwsh\n");
    const claude = place(join(npm, CLAUDE_ENTRY));
    place(join(npm, "codex.cmd"), npmScriptLauncher(CODEX_ENTRY));
    place(join(npm, CODEX_ENTRY), "a script");
    place(join(npm, "node_modules\\@openai\\codex\\package.json"), codexManifest());
    const [name, triple] =
      process.arch === "arm64"
        ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
        : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
    const platform = join(npm, "node_modules\\@openai\\codex\\node_modules\\@openai", name);
    place(join(platform, "package.json"), platformManifest(name.slice("codex-".length)));
    const codex = place(join(platform, "vendor", triple, "bin", "codex.exe"));
    return { npm, claude: realpathSync.native(claude), codex: realpathSync.native(codex) };
  };

  it("finds the program npm's launcher starts, whatever the case of the PATH's folder", async () => {
    const { npm, claude, codex } = withNpm(realpathSync.native(tempDir("windows-find-")));
    for (const folder of [npm, npm.toUpperCase(), npm.toLowerCase()]) {
      expect(await findClaude(pathOf(folder))).toBe(claude);
      expect(await findCodex(pathOf(folder))).toBe(codex);
    }
  });

  it("is not found for a launcher whose package is a junction to a folder outside it, or that climbs out", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const outside = join(root, "outside", "claude-code");
    place(join(outside, "bin", "claude.exe"));
    const linked = join(root, "linked");
    place(join(linked, "claude.cmd"), npmProgramLauncher(CLAUDE_ENTRY));
    mkdirSync(join(linked, "node_modules", "@anthropic-ai"), { recursive: true });
    symlinkSync(outside, join(linked, "node_modules", "@anthropic-ai", "claude-code"), "junction");
    await notFound(findClaude(pathOf(linked)));

    const climbing = join(root, "climbing");
    place(join(climbing, "claude.cmd"), npmProgramLauncher(`..\\outside\\${CLAUDE_ENTRY}`));
    place(join(root, "outside", CLAUDE_ENTRY));
    await notFound(findClaude(pathOf(climbing)));
  });

  it("finds the program pnpm 11's launcher starts through its install's junction into the store, and none a junction takes out", async () => {
    /** pnpm 11's global install of Claude Code in `root`, its install's junction to `pkg`; its bin. */
    const pnpm11 = (root: string, pkg: string) => {
      const home = join(root, "pnpm");
      const install = join(home, "global", "v11", "24d0-1a269683df4");
      place(join(install, "package.json"), "{}");
      const target = `..\\global\\v11\\24d0-1a269683df4\\${CLAUDE_ENTRY}`;
      place(join(home, "bin", "claude.CMD"), pnpmProgramLauncher(target, false));
      mkdirSync(join(install, "node_modules", "@anthropic-ai"), { recursive: true });
      symlinkSync(pkg, join(install, "node_modules", "@anthropic-ai", "claude-code"), "junction");
      return join(home, "bin");
    };
    const root = realpathSync.native(tempDir("windows-find-"));
    const store = join(root, "pnpm", "store", "v11", "links", "@anthropic-ai", "claude-code");
    const pkg = join(store, "2.1.346", "56253bbd", "node_modules", "@anthropic-ai", "claude-code");
    const claude = place(join(pkg, "bin", "claude.exe"));
    expect(await findClaude(pathOf(pnpm11(root, pkg)))).toBe(realpathSync.native(claude));

    for (const elsewhere of [
      ["outside", "claude-code"],
      ["pnpm", "other", "claude-code"],
    ]) {
      const other = realpathSync.native(tempDir("windows-find-"));
      place(join(other, ...elsewhere, "bin", "claude.exe"));
      await notFound(findClaude(pathOf(pnpm11(other, join(other, ...elsewhere)))));
    }
  });

  it("finds none where a junction at pnpm 11's store or global folder leads, and finds it in a home that is a junction", async () => {
    const install = "24d0-1a269683df4";
    const pkg = join("@anthropic-ai", "claude-code", "2.1.346", "56253bbd", "node_modules");
    const installed = join("node_modules", "@anthropic-ai", "claude-code");
    /** pnpm 11's launcher and install in `home`; the install's junction to `to`, unless none. */
    const pnpm11 = (home: string, to?: string) => {
      place(
        join(home, "bin", "claude.CMD"),
        pnpmProgramLauncher(`..\\global\\v11\\${install}\\${CLAUDE_ENTRY}`, false),
      );
      place(join(home, "global", "v11", install, "package.json"), "{}");
      if (to === undefined) return join(home, "bin");
      mkdirSync(join(home, "global", "v11", install, "node_modules", "@anthropic-ai"), {
        recursive: true,
      });
      symlinkSync(to, join(home, "global", "v11", install, installed), "junction");
      return join(home, "bin");
    };

    // The store's links folder a junction out of pnpm's home, the program where it leads.
    const store = realpathSync.native(tempDir("windows-find-"));
    const links = join(store, "outside", "links");
    place(join(links, pkg, "@anthropic-ai", "claude-code", "bin", "claude.exe"));
    mkdirSync(join(store, "pnpm", "store", "v11"), { recursive: true });
    symlinkSync(links, join(store, "pnpm", "store", "v11", "links"), "junction");
    const throughLinks = join(
      store,
      "pnpm",
      "store",
      "v11",
      "links",
      pkg,
      "@anthropic-ai",
      "claude-code",
    );
    await notFound(findClaude(pathOf(pnpm11(join(store, "pnpm"), throughLinks))));

    // pnpm's global folder a junction out, its install with a copy of the package inside.
    const global = realpathSync.native(tempDir("windows-find-"));
    const v11 = join(global, "outside", "v11");
    place(join(v11, install, installed, "bin", "claude.exe"));
    mkdirSync(join(global, "pnpm", "global"), { recursive: true });
    symlinkSync(v11, join(global, "pnpm", "global", "v11"), "junction");
    await notFound(findClaude(pathOf(pnpm11(join(global, "pnpm")))));

    // pnpm's whole home a junction to where it really is.
    const moved = realpathSync.native(tempDir("windows-find-"));
    const real = join(moved, "real-pnpm");
    const program = place(
      join(real, "store", "v11", "links", pkg, "@anthropic-ai", "claude-code", "bin", "claude.exe"),
    );
    pnpm11(real, dirname(dirname(program)));
    symlinkSync(real, join(moved, "pnpm"), "junction");
    expect(await findClaude(pathOf(join(moved, "pnpm", "bin")))).toBe(program);
  });

  it("finds none in another package that a junction at Claude Code's, Codex's or the processor's package leads to, in npm's folder or pnpm 11's store", async () => {
    const [name, triple] =
      process.arch === "arm64"
        ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
        : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
    const vendor = join("vendor", triple, "bin", "codex.exe");
    /** Another package at `path`: its manifest, Claude Code's and Codex's names, and programs. */
    const otherPackage = (path: string) => {
      place(join(path, "package.json"), "{}");
      place(join(path, "bin", "claude.exe"));
      place(join(path, "bin", "codex.js"), "a script");
      place(join(path, vendor));
      return path;
    };
    const junction = (from: string, to: string) => {
      mkdirSync(dirname(from), { recursive: true });
      symlinkSync(to, from, "junction");
    };

    // npm: each of the three packages a junction to another package beside it.
    const npmWith = (link: (npm: string, other: string) => void) => {
      const npm = join(realpathSync.native(tempDir("windows-find-")), "npm");
      place(join(npm, "claude.cmd"), npmProgramLauncher(CLAUDE_ENTRY));
      place(join(npm, "codex.cmd"), npmScriptLauncher(CODEX_ENTRY));
      link(npm, otherPackage(join(npm, "node_modules", "other")));
      return npm;
    };
    const claudeMoved = npmWith((npm, other) =>
      junction(join(npm, "node_modules", "@anthropic-ai", "claude-code"), other),
    );
    await notFound(findClaude(pathOf(claudeMoved)));
    const codexMoved = npmWith((npm, other) =>
      junction(join(npm, "node_modules", "@openai", "codex"), other),
    );
    expect(await findCodex(pathOf(codexMoved))).toBeUndefined();
    const platformMoved = npmWith((npm, other) => {
      place(join(npm, CODEX_ENTRY), "a script");
      junction(
        join(npm, "node_modules", "@openai", "codex", "node_modules", "@openai", name),
        other,
      );
    });
    expect(await findCodex(pathOf(platformMoved))).toBeUndefined();

    // pnpm 11, as 11.9 lays it out: Codex's install a junction into the store, and the link of the
    // alias Codex declares for this processor a junction to Codex at that alias's version, in the
    // store under Codex's own name; or to another package of that name there, or another package.
    const links = (home: string, names: string[], version = "1.0.0") =>
      join(home, "store", "v11", "links", ...names, version, "0a1b2c3d", "node_modules", ...names);
    const tag = name.slice("codex-".length);
    const pnpm11Codex = (platformIn: (home: string, codex: string) => string) => {
      const home = join(realpathSync.native(tempDir("windows-find-")), "pnpm");
      const install = join(home, "global", "v11", "2484-1a269689cb1");
      place(join(install, "package.json"), "{}");
      place(
        join(home, "bin", "codex.CMD"),
        pnpmScriptLauncher(`..\\global\\v11\\2484-1a269689cb1\\${CODEX_ENTRY}`, false),
      );
      const codex = links(home, ["@openai", "codex"], "0.177.3");
      place(join(codex, "package.json"), codexManifest());
      place(join(codex, "bin", "codex.js"), "a script");
      junction(join(install, "node_modules", "@openai", "codex"), codex);
      junction(join(dirname(codex), name), platformIn(home, codex));
      return join(home, "bin");
    };
    /** Codex at `version` in the store, with `manifest` and a program for this processor. */
    const codexAt = (home: string, version: string, manifest: string) => {
      const platform = links(home, ["@openai", "codex"], version);
      place(join(platform, "package.json"), manifest);
      return { platform, program: place(join(platform, vendor)) };
    };
    let program = "";
    const own = pnpm11Codex((home) => {
      const made = codexAt(home, `0.177.3-${tag}`, platformManifest(tag));
      program = made.program;
      return made.platform;
    });
    expect(await findCodex(pathOf(own))).toBe(realpathSync.native(program));
    const otherTag = process.arch === "arm64" ? "win32-x64" : "win32-arm64";
    for (const bin of [
      pnpm11Codex((home) => otherPackage(links(home, ["other"]))),
      // Codex itself, with a program in its own vendor folder.
      pnpm11Codex((_, codex) => (place(join(codex, vendor)), codex)),
      pnpm11Codex(
        (home) =>
          codexAt(home, `0.170.0-${tag}`, platformManifest(tag, { version: `0.170.0-${tag}` }))
            .platform,
      ),
      pnpm11Codex(
        (home) => codexAt(home, `0.177.3-${otherTag}`, platformManifest(otherTag)).platform,
      ),
    ])
      expect(await findCodex(pathOf(bin))).toBeUndefined();

    // pnpm 11: Claude Code's install a junction to another package in the store.
    const home = join(realpathSync.native(tempDir("windows-find-")), "pnpm");
    const install = join(home, "global", "v11", "24d0-1a269683df4");
    place(join(install, "package.json"), "{}");
    place(
      join(home, "bin", "claude.CMD"),
      pnpmProgramLauncher(`..\\global\\v11\\24d0-1a269683df4\\${CLAUDE_ENTRY}`, false),
    );
    junction(
      join(install, "node_modules", "@anthropic-ai", "claude-code"),
      otherPackage(links(home, ["other"])),
    );
    await notFound(findClaude(pathOf(join(home, "bin"))));
  });

  it("finds none that a junction inside Claude Code's or Codex's own package leads to, where its program would be", async () => {
    const [name, triple] =
      process.arch === "arm64"
        ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
        : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
    const npm = join(realpathSync.native(tempDir("windows-find-")), "npm");
    place(join(npm, "claude.cmd"), npmProgramLauncher(CLAUDE_ENTRY));
    place(join(npm, "codex.cmd"), npmScriptLauncher(CODEX_ENTRY));
    place(join(npm, CODEX_ENTRY), "a script");
    // Claude Code's bin folder a junction to another folder of its package, a program there.
    const claude = join(npm, "node_modules", "@anthropic-ai", "claude-code");
    place(join(claude, "vendor", "ripgrep", "claude.exe"));
    symlinkSync(join(claude, "vendor", "ripgrep"), join(claude, "bin"), "junction");
    // The processor's package's program folder a junction to another folder of that package.
    const vendor = join(npm, "node_modules\\@openai\\codex\\node_modules\\@openai", name, "vendor");
    place(join(vendor, "..", "package.json"), "{}");
    place(join(vendor, triple, "path", "codex.exe"));
    symlinkSync(join(vendor, triple, "path"), join(vendor, triple, "bin"), "junction");
    await notFound(findClaude(pathOf(npm)));
    expect(await findCodex(pathOf(npm))).toBeUndefined();
  });

  it("passes npm's launchers whose programs are text an install left in their place, but not for a path given", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const { npm, claude, codex } = withNpm(root);
    const placeholder = 'echo "Error: native binary not installed." >&2\nexit 1\n';
    writeFileSync(claude, placeholder);
    writeFileSync(codex, placeholder);
    const native = join(root, "native");
    const nativeClaude = place(join(native, "claude.exe"));
    const nativeCodex = place(join(native, "codex.exe"));
    expect(await findClaude(pathOf(npm, native))).toBe(nativeClaude);
    expect(await findCodex(pathOf(npm, native))).toBe(nativeCodex);
    await notFound(findClaude(pathOf(native), join(npm, "claude.cmd")));
    expect(await findCodex(pathOf(native), join(npm, "codex.cmd"))).toBeUndefined();

    // A program as large as a real one is read no further than its start.
    writeFileSync(
      claude,
      Buffer.concat([Buffer.from(PROGRAM), Buffer.alloc(4 * LAUNCHER_MAX_BYTES)]),
    );
    expect(await findClaude(pathOf(npm, native))).toBe(claude);
  });

  it("passes a program cut short, or whose PE header is not where it says, ahead on the PATH or behind npm's launcher, but not for a path given", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const claude = place(join(root, "native", "claude.exe"));
    const codex = place(join(root, "native", "codex.exe"));
    const native = dirname(claude);
    for (const [index, [how, text]] of Object.entries(NOT_PROGRAMS).entries()) {
      const ahead = join(root, `ahead-${index}`);
      mkdirSync(ahead);
      for (const name of ["claude.exe", "codex.exe"])
        writeFileSync(join(ahead, name), Buffer.from(text, "latin1"));
      expect(await findClaude(pathOf(ahead, native)), how).toBe(claude);
      expect(await findCodex(pathOf(ahead, native)), how).toBe(codex);
      await notFound(findClaude(pathOf(native), join(ahead, "claude.exe")));
      expect(await findCodex(pathOf(native), join(ahead, "codex.exe")), how).toBeUndefined();
      const npm = withNpm(join(root, `launched-${index}`));
      writeFileSync(npm.claude, Buffer.from(text, "latin1"));
      writeFileSync(npm.codex, Buffer.from(text, "latin1"));
      expect(await findClaude(pathOf(npm.npm, native)), how).toBe(claude);
      expect(await findCodex(pathOf(npm.npm, native)), how).toBe(codex);
    }
    // Each program itself, behind its launcher, is taken.
    const npm = withNpm(join(root, "launched"));
    expect(await findClaude(pathOf(npm.npm, native))).toBe(npm.claude);
    expect(await findCodex(pathOf(npm.npm, native))).toBe(npm.codex);
  });

  it("passes npm's stale launchers for the programs in a later folder, but not for a path given", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const npm = join(root, "npm");
    place(join(npm, "claude.cmd"), npmProgramLauncher(CLAUDE_ENTRY));
    place(join(npm, "codex.cmd"), npmScriptLauncher(CODEX_ENTRY));
    const native = join(root, "native");
    const claude = place(join(native, "claude.exe"));
    const codex = place(join(native, "codex.exe"));
    expect(await findClaude(pathOf(npm, native))).toBe(claude);
    expect(await findCodex(pathOf(npm, native))).toBe(codex);
    await notFound(findClaude(pathOf(native), join(npm, "claude.cmd")));
    expect(await findCodex(pathOf(native), join(npm, "codex.cmd"))).toBeUndefined();
  });

  it("names a task with one look: its list and its name start the same program, though another lands ahead between them", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const first = join(root, "first");
    mkdirSync(first);
    const later = place(join(root, "later", "codex.exe"));
    const calls: ProgramCall[] = [];
    const start: StartProgram = (call) => {
      calls.push(call);
      const list = call.args.includes("list");
      // An install puts another `codex` ahead on the PATH while the list runs.
      if (list) place(join(first, "codex.exe"));
      const stdout = list ? "[]" : "Login failure\n";
      return { ended: Promise.resolve({ code: 0, stdout }), stop: () => {} };
    };
    const adapter = new CodexAdapter({ version: "1.2.3", startProgram: start });
    const env = pathOf(first, dirname(later));
    await expect(adapter.nameTask({ text: "Name it.", env, cwd: root })).resolves.toBe(
      "Login failure",
    );
    expect(calls.map((call) => call.command)).toEqual([later, later]);
  });

  it("takes another case of the same path as the same program, and no other file or spelling", () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const { claude } = withNpm(root);
    const other = place(join(root, "other", "claude.exe"));
    const host = THIS_HOST;
    expect(sameProgram(claude, claude, host)).toBe(true);
    expect(sameProgram(claude.toUpperCase(), claude, host)).toBe(true);
    expect(sameProgram(claude, claude.toLowerCase(), host)).toBe(true);
    expect(sameProgram(other, claude, host)).toBe(false);
    expect(sameProgram(join(root, "missing.exe"), claude, host)).toBe(false);
    // Windows opens the same file through each of these; none is its plain spelling.
    for (const spelling of [`${claude}.`, `${claude} `, `${claude}::$DATA`, `\\\\?\\${claude}`])
      expect(sameProgram(spelling, claude, host)).toBe(false);
  });

  it("finds the program npm's launcher in a project's .bin starts, and none a junction takes out of its node_modules", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const [name, triple] =
      process.arch === "arm64"
        ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
        : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
    /** A project's npm launchers for both agents, in its `node_modules\.bin`. */
    const local = (entry: string) => `..\\${entry.slice("node_modules\\".length)}`;
    const launchers = (modules: string) => {
      place(join(modules, ".bin", "claude.cmd"), npmProgramLauncher(local(CLAUDE_ENTRY)));
      place(join(modules, ".bin", "codex.cmd"), npmScriptLauncher(local(CODEX_ENTRY)));
      return join(modules, ".bin");
    };
    const modules = join(root, "project", "node_modules");
    const bin = launchers(modules);
    const claude = place(join(modules, "@anthropic-ai", "claude-code", "bin", "claude.exe"));
    place(join(modules, "@openai", "codex", "bin", "codex.js"), "a script");
    place(join(modules, "@openai", "codex", "package.json"), codexManifest());
    place(
      join(modules, "@openai", name, "package.json"),
      platformManifest(name.slice("codex-".length)),
    );
    const codex = place(join(modules, "@openai", name, "vendor", triple, "bin", "codex.exe"));
    expect(await findClaude(pathOf(bin))).toBe(claude);
    expect(await findCodex(pathOf(bin))).toBe(codex);

    // Another project whose packages are junctions to the first one's, outside its node_modules.
    const moved = join(root, "moved", "node_modules");
    const movedBin = launchers(moved);
    for (const pkg of [join("@anthropic-ai", "claude-code"), join("@openai", "codex")]) {
      mkdirSync(dirname(join(moved, pkg)), { recursive: true });
      symlinkSync(join(modules, pkg), join(moved, pkg), "junction");
    }
    await notFound(findClaude(pathOf(movedBin)));
    expect(await findCodex(pathOf(movedBin))).toBeUndefined();
  });

  it("finds the program pnpm's launcher in a project's .bin starts in its own store, and none a junction takes out of it", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const [tag, triple] =
      process.arch === "arm64"
        ? ["win32-arm64", "aarch64-pc-windows-msvc"]
        : ["win32-x64", "x86_64-pc-windows-msvc"];
    const codexAt = "@openai+codex@0.177.3";
    /**
     * Codex in the store of a project's `modules` as pnpm lays it out, its processor's package at
     * `platform` and the alias's junction beside Codex leading there; Codex's package and program.
     */
    const store = (
      modules: string,
      platform = join(modules, ".pnpm", `${codexAt}-${tag}`, "node_modules", "@openai", "codex"),
    ) => {
      const scope = join(modules, ".pnpm", codexAt, "node_modules", "@openai");
      place(join(scope, "codex", "package.json"), codexManifest());
      place(join(scope, "codex", "bin", "codex.js"), "a script");
      place(join(platform, "package.json"), platformManifest(tag));
      const program = place(join(platform, "vendor", triple, "bin", "codex.exe"));
      symlinkSync(platform, join(scope, `codex-${tag}`), "junction");
      return { codex: join(scope, "codex"), program };
    };
    /** pnpm's launcher for Codex in the `.bin` of a project's `modules`; that `.bin`. */
    const launcher = (modules: string) => {
      const target = `..\\.pnpm\\${codexAt}\\${CODEX_ENTRY}`;
      place(join(modules, ".bin", "codex.CMD"), pnpmScriptLauncher(target));
      return join(modules, ".bin");
    };
    const modules = join(root, "project", "node_modules");
    const { codex, program } = store(modules);
    const bin = launcher(modules);
    expect(await findCodexProgram(pathOf(bin))).toEqual({
      command: program,
      launcher: { manager: "pnpm", root: codex },
    });

    // The alias a junction to a package of Codex's name out of the store, that would pass.
    const aliased = join(root, "aliased", "node_modules");
    store(aliased, join(root, "outside", "node_modules", "@openai", "codex"));
    expect(await findCodex(pathOf(launcher(aliased)))).toBeUndefined();
    // The project's `.pnpm` a junction to another project's store.
    const linked = join(root, "linked", "node_modules");
    mkdirSync(linked, { recursive: true });
    symlinkSync(join(modules, ".pnpm"), join(linked, ".pnpm"), "junction");
    expect(await findCodex(pathOf(launcher(linked)))).toBeUndefined();
    // Its `.bin` a junction to another project's, beside a store of its own that would pass.
    const own = join(root, "own", "node_modules");
    store(own);
    symlinkSync(bin, join(own, ".bin"), "junction");
    expect(await findCodex(pathOf(join(own, ".bin")))).toBeUndefined();
  });

  it("passes a program that is text ahead on the PATH, but not for a path given", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const text = join(root, "text");
    place(join(text, "claude.exe"), 'echo "Error: native binary not installed." >&2\nexit 1\n');
    place(join(text, "codex.exe"), "");
    const claude = place(join(root, "native", "claude.exe"));
    const codex = place(join(root, "native", "codex.exe"));
    expect(await findClaude(pathOf(text, dirname(claude)))).toBe(claude);
    expect(await findCodex(pathOf(text, dirname(codex)))).toBe(codex);
    await notFound(findClaude(pathOf(dirname(claude)), join(text, "claude.exe")));
    expect(await findCodex(pathOf(dirname(codex)), join(text, "codex.exe"))).toBeUndefined();
  });

  it("finds a program through a PATH folder written with \\\\?\\, in the spelling a sign-in's check takes", async () => {
    const root = realpathSync.native(tempDir("windows-find-"));
    const claude = place(join(root, "native", "claude.exe"));
    const found = await findClaude(pathOf(`\\\\?\\${dirname(claude)}`));
    expect(found).toBe(claude);
    expect(sameProgram(found, found, THIS_HOST)).toBe(true);
    expect(sameProgram(`\\\\?\\${claude}`, found, THIS_HOST)).toBe(false);
  });
});
