// Finding Claude Code's and Codex's programs on Windows, and telling whether two paths name the
// same program. Most tests pass the platform in, over a made-up computer; the last ones run on
// Windows only, over files in a temporary folder. No program is ever run.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { findClaude } from "../src/claude/launch.ts";
import {
  codexNameCall,
  codexNameProgram,
  codexSessionLaunch,
  codexToolServerList,
  findCodex,
} from "../src/codex/launch.ts";
import { CodexAdapter, type ProgramCall, type StartProgram } from "../src/index.ts";
import {
  LAUNCHER_MAX_BYTES,
  ProgramNotFoundError,
  sameProgram,
  THIS_HOST,
  type LaunchHost,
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

/** Codex as npm installs it: its launcher, its script, and the program of each processor's package. */
const CODEX_PLATFORMS = `${NPM}\\node_modules\\@openai\\codex\\node_modules\\@openai`;
const npmCodex = () => ({
  [`${NPM}\\codex.cmd`]: npmScriptLauncher(CODEX_ENTRY),
  [`${NPM}\\${CODEX_ENTRY}`]: "a script",
  [`${CODEX_PLATFORMS}\\codex-win32-x64\\package.json`]: "{}",
  [`${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`]: PROGRAM,
  [`${CODEX_PLATFORMS}\\codex-win32-arm64\\package.json`]: "{}",
  [`${CODEX_PLATFORMS}\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe`]:
    PROGRAM,
});

const notFound = (found: Promise<unknown>) => expect(found).rejects.toThrow(ProgramNotFoundError);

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

  it("reads Codex's manifest, then its processor's package's only when Codex declares it, and none for npm's layout or Claude Code", async () => {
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

    const npm = reading(windowsHost(npmCodex()));
    expect(await findCodex(pathOf(NPM), undefined, npm.host)).toBe(
      `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`,
    );
    expect(npm.read).toEqual([`${NPM}\\codex.cmd`]);
    const claude = reading(pnpm11Claude());
    expect(await findClaude(pathOf(BIN), undefined, claude.host)).toBe(
      `${CLAUDE_STORE}\\bin\\claude.exe`,
    );
    expect(claude.read).toEqual([`${BIN}\\claude.cmd`]);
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
      expect(codexNameProgram({ text: "Name it.", ...input }, undefined, host)).toBe(
        `${NATIVE}\\codex.exe`,
      );
      await notFound(findClaude(env, `${NPM}\\claude.cmd`, host));
      expect(await findCodex(env, `${NPM}\\codex.cmd`, host)).toBeUndefined();
    }
    // A look reads a program's first two bytes and no more; one it can't read is not a program.
    const found = windowsHost(npmClaude());
    const asked: number[] = [];
    const counting: LaunchHost = {
      ...found,
      head: (path, length) => (asked.push(length), found.head!(path, length)),
    };
    expect(await findClaude(pathOf(NPM), undefined, counting)).toBe(`${NPM}\\${CLAUDE_ENTRY}`);
    expect(asked).toEqual([2]);
    await notFound(findClaude(pathOf(NPM), undefined, { ...found, head: () => undefined }));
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
          "C:\\Outside\\codex-win32-x64\\package.json": "{}",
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
              [`${other}\\package.json`]: other === codex ? codexManifest() : "{}",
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
          [`${outside}\\node_modules\\@openai\\codex-win32-x64\\package.json`]: "{}",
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
    expect(named).toBe(program);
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
        (reads += 1) === 1 ? found.read!(path) : npmScriptLauncher(`..\\elsewhere\\${CODEX_ENTRY}`),
    };
    const input = { cwd: "C:\\work\\bot", instructions: "", env: pathOf(NPM) };
    expect(await codexSessionLaunch(input, undefined, host)).toEqual({
      command: `${CODEX_PLATFORMS}\\codex-win32-x64\\${CODEX_X64}`,
      args: ["app-server"],
      cwd: "C:\\work\\bot",
      env: pathOf(NPM),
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
    const [name, triple] =
      process.arch === "arm64"
        ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
        : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
    const platform = join(npm, "node_modules\\@openai\\codex\\node_modules\\@openai", name);
    place(join(platform, "package.json"), "{}");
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
    writeFileSync(claude, Buffer.concat([Buffer.from("MZ"), Buffer.alloc(4 * LAUNCHER_MAX_BYTES)]));
    expect(THIS_HOST.head!(claude, 2)).toBe("MZ");
    expect(await findClaude(pathOf(npm, native))).toBe(claude);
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
});
