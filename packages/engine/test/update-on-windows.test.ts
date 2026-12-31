// The line a person runs on Windows to update a program that is too old for a bot (#8992): the one
// for the very copy a session starts, by where its file lies, and none where that doesn't say how it
// came. Every file is made up, and nothing is started. The lines are run in Windows' own PowerShell,
// against made-up programs, in npm-lines.windows.test.ts.
import { win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { installLine } from "../src/agents/installers.ts";
import { copyOnWindows } from "../src/agents/update.ts";

const HOME = "D:\\People\\sam";
const LOCAL = `${HOME}\\AppData\\Local`;
const NPM = `${HOME}\\AppData\\Roaming\\npm\\node_modules`;
const WINGET = `${LOCAL}\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe`;
const ENV = { UserProfile: HOME, AppData: `${HOME}\\AppData\\Roaming`, LocalAppData: LOCAL };

const CLAUDE = `${HOME}\\.local\\bin\\claude.exe`;
const CLAUDE_BY_NPM = `${NPM}\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
const CODEX = `${LOCAL}\\Programs\\OpenAI\\Codex\\bin\\codex.exe`;
const CODEX_BY_NPM = `${NPM}\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\made-up\\bin\\codex.exe`;
const OPENCODE_BY_NPM = `${NPM}\\opencode-ai\\bin\\opencode.exe`;
/** The script may ask: told not to, it leaves an older layout's copy as it is. */
const CODEX_LINE = "irm https://chatgpt.com/codex/install.ps1 | iex";

/** The copy at `program` on a computer whose folders and files are real, but for `links`. */
const copy = (
  agent: "claude" | "codex" | "opencode" | "copilot",
  program: string | undefined,
  { env = ENV, links = {} }: { env?: Record<string, string>; links?: Record<string, string> } = {},
) =>
  copyOnWindows(agent, "1.0.0", program, env, HOME, {
    realpath: async (path) => {
      const link = Object.keys(links).find((from) => `${path}\\`.startsWith(`${from}\\`));
      return link === undefined ? path : links[link]! + path.slice(link.length);
    },
  });

describe("the line that updates a copy on Windows", () => {
  it.each([
    [
      "Claude Code from its installer",
      "claude",
      CLAUDE,
      '& "$env:USERPROFILE\\.local\\bin\\claude.exe" update',
    ],
    [
      "Claude Code in WinGet's folder",
      "claude",
      `${WINGET}\\claude.exe`,
      "winget upgrade Anthropic.ClaudeCode",
    ],
    [
      "Claude Code from npm",
      "claude",
      CLAUDE_BY_NPM,
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2',
    ],
    ["Codex from its installer", "codex", CODEX, CODEX_LINE],
    [
      "Codex from npm",
      "codex",
      CODEX_BY_NPM,
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" @openai/codex@0',
    ],
    [
      "OpenCode from npm",
      "opencode",
      OPENCODE_BY_NPM,
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" --allow-scripts=opencode-ai opencode-ai@1',
    ],
  ] as const)("#8992: %s has its own", async (_name, agent, program, line) => {
    expect((await copy(agent, program))?.line).toBe(line);
    // In any letter case, as Windows compares names.
    expect((await copy(agent, program.toUpperCase()))?.line).toBe(line);
  });

  it.each([
    ["Claude Code from its installer", "claude", CLAUDE, installLine("claude", "win32")],
    [
      "Claude Code in WinGet's folder",
      "claude",
      `${WINGET}\\claude.exe`,
      "winget install Anthropic.ClaudeCode --force",
    ],
    [
      "Claude Code from npm",
      "claude",
      CLAUDE_BY_NPM,
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2',
    ],
    ["Codex from its installer", "codex", CODEX, CODEX_LINE],
    [
      "Codex from npm",
      "codex",
      CODEX_BY_NPM,
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" @openai/codex@0',
    ],
    ["one put there by hand", "claude", "E:\\Tools\\claude.exe", undefined],
  ] as const)(
    "#8989: %s that doesn't start is installed again as it came, never by itself",
    async (_name, agent, program, again) => {
      expect((await copy(agent, program))?.again).toBe(again);
    },
  );

  it("#8992: a link is followed: WinGet's to Claude Code, and the folder of Codex's installer", async () => {
    const winget = `${LOCAL}\\Microsoft\\WinGet\\Links\\claude.exe`;
    const linked = { [winget]: `${WINGET}\\claude.exe` };
    expect((await copy("claude", winget, { links: linked }))?.line).toBe(
      "winget upgrade Anthropic.ClaudeCode",
    );
    const release = { [win32.dirname(CODEX)]: `${HOME}\\.codex\\packages\\made-up\\bin` };
    expect((await copy("codex", CODEX, { links: release }))?.line).toBe(CODEX_LINE);
  });

  it.each([
    ["pnpm's", "claude", `${LOCAL}\\pnpm\\store\\v11\\@anthropic-ai\\claude-code\\bin\\claude.exe`],
    [
      "another npm folder's",
      "claude",
      "E:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
    ],
    ["another package's in npm's folder", "claude", `${NPM}\\claude-code-tools\\bin\\claude.exe`],
    [
      "WinGet's of another package",
      "claude",
      `${LOCAL}\\Microsoft\\WinGet\\Packages\\Other\\claude.exe`,
    ],
    [
      "WinGet's for the whole PC",
      "claude",
      `C:\\Program Files\\WinGet\\Packages\\${win32.basename(WINGET)}\\claude.exe`,
    ],
    ["one put there by hand", "codex", "E:\\Tools\\codex.exe"],
    ["Claude Code's folder, for Codex", "codex", `${HOME}\\.local\\bin\\codex.exe`],
    ["one put there by hand", "opencode", "E:\\Tools\\opencode.exe"],
    [
      "a launcher in npm's folder that isn't npm's",
      "opencode",
      `${win32.dirname(NPM)}\\opencode.cmd`,
    ],
  ] as const)("#8992: %s copy has none (%s)", async (_name, agent, program) => {
    const found = await copy(agent, program);
    expect(found).toEqual({ version: "1.0.0", mark: expect.any(String) });
  });

  it("#8992: a package of npm's that is a link to somewhere else has none", async () => {
    const linked = { [`${NPM}\\@anthropic-ai\\claude-code`]: "E:\\made-up\\claude-code" };
    expect((await copy("claude", CLAUDE_BY_NPM, { links: linked }))?.line).toBeUndefined();
  });

  it.each(["", "Roaming", "\\Roaming"])(
    "#8992: with %j as the folder of npm's, a copy there has none",
    async (AppData) => {
      expect((await copy("claude", CLAUDE_BY_NPM, { env: { ...ENV, AppData } }))?.line).toBe(
        undefined,
      );
    },
  );

  it("#8992: Claude Code has none where the environment turns its updates off, in any case of its name", async () => {
    for (const [name, value, off] of [
      ["DISABLE_UPDATES", "1", true],
      ["Disable_Updates", "true", true],
      ["DISABLE_UPDATES", "0", false],
      ["DISABLE_AUTOUPDATER", "1", false],
    ] as const) {
      const env = { ...ENV, [name]: value };
      for (const program of [CLAUDE, CLAUDE_BY_NPM, `${WINGET}\\claude.exe`])
        expect((await copy("claude", program, { env }))?.line === undefined).toBe(off);
      expect((await copy("codex", CODEX, { env }))?.line).toBeDefined();
    }
  });

  it("#8992: Codex from its installer has none where the environment gives that another folder", async () => {
    const env = { ...ENV, Codex_Install_Dir: "E:\\Tools" };
    expect((await copy("codex", CODEX, { env }))?.line).toBeUndefined();
    expect((await copy("codex", CODEX_BY_NPM, { env }))?.line).toBeDefined();
  });

  it("#8992: no line holds a path of the person's", async () => {
    for (const [agent, program] of [
      ["claude", CLAUDE],
      ["claude", CLAUDE_BY_NPM],
      ["claude", `${WINGET}\\claude.exe`],
      ["codex", CODEX],
      ["codex", CODEX_BY_NPM],
      ["opencode", OPENCODE_BY_NPM],
    ] as const)
      expect((await copy(agent, program))?.line).not.toContain("sam");
  });

  it("#8992: an agent the engine has no update for, and a program that isn't found, have no copy", async () => {
    expect(await copy("copilot", `${NPM}\\@github\\copilot\\made-up.exe`)).toBeUndefined();
    expect(await copy("claude", undefined)).toBeUndefined();
  });
});
