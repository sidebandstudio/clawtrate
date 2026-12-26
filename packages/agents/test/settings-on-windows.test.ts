// A bot's own settings files are known however Windows lets a program write their path. These run
// on any system, with Windows' path rules in place of its own and a made-up disk.
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { Asks } from "../src/claude/asks.ts";
import { leadsOut, pathReadings } from "../src/paths.ts";
import { ruleRefusal } from "../src/rule-check.ts";
import { OwnSettings } from "../src/settings-files.ts";
import { windowsDisk } from "./windows-disk.ts";

vi.mock("node:path", async (original) => {
  const { win32 } = (await original()) as { win32: object };
  return { ...win32, default: win32 };
});

const BOT = "C:\\bots\\pip";
/** Of the settings files, `bot.json` and `.claude\settings.json` are made; the others are not. */
const disk = windowsDisk(
  [`${BOT}\\bot.json`, `${BOT}\\.claude\\settings.json`, `${BOT}\\notes.txt`, `${BOT}\\sub\\`],
  { ".claude": "CLAUDE~1", "settings.json": "SETTIN~1.JSO" },
  { "C:\\link": BOT },
);

/** Every way to write the bot's folder in front of `file`, and `file` alone. */
const placed = (file: string): string[] => [
  file,
  `.\\${file}`,
  `./${file}`,
  `sub\\..\\${file}`,
  `C:${file}`,
  `c:${file}`,
  `${BOT}\\${file}`,
  `c:/BOTS/pip\\${file}`,
  `\\bots\\pip\\${file}`,
  `\\\\?\\${BOT}\\${file}`,
  `\\\\.\\${BOT}\\${file}`,
  `\\??\\${BOT}\\${file}`,
  `//?/C:/bots/pip/${file}`,
  `/c/bots/pip/${file}`,
  `/cygdrive/c/bots/pip/${file}`,
  `/proc/cygdrive/c/bots/pip/${file}`,
  `/mnt/c/bots/pip/${file}`,
  `FileSystem::${BOT}\\${file}`,
  `Microsoft.PowerShell.Core\\FileSystem::${BOT}\\${file}`,
  `C:\\bots.\\pip. \\${file}`,
  `C:\\link\\${file}`,
  `C:\\link.\\${file}`,
];

/** `file` with what Windows drops from the end of its name, and in another case. */
const ended = (file: string): string[] =>
  ["", ".", " ", "...", ". .", "::$DATA", ".::$DATA", " ::$data"]
    .map((end) => file + end)
    .concat(file.toUpperCase());

describe("a bot's settings on Windows", () => {
  const own = new OwnSettings(BOT, disk);
  const ruled = new OwnSettings(BOT, disk, [], undefined, []);

  it.each([
    ["one that is there", "bot.json"],
    ["one not made yet", ".mcp.json"],
    ["one in a folder that is there", ".claude\\settings.json"],
    ["one not made yet in a folder that is there", ".claude\\settings.local.json"],
    ["one in a folder not made yet", ".codex\\config.toml"],
  ])("#NNNN: are known however the path is written: %s", (_, file) => {
    for (const path of placed(file).flatMap(ended)) {
      expect(own.path(path), path).toBe(true);
      expect(own.command(`echo {} > "${path}"`, [BOT]), path).toBe("named");
    }
  });

  it("#NNNN: are known by their folder's other names too", () => {
    for (const path of [
      "CLAUDE~1\\SETTIN~1.JSO",
      "CLAUDE~1\\settings.local.json",
      ".claude.\\settings.json",
      ".claude::$INDEX_ALLOCATION",
      ".claude::$INDEX_ALLOCATION\\settings.local.json",
      ".codex.",
      ".codex::$INDEX_ALLOCATION",
      ".codex:$I30:$INDEX_ALLOCATION\\config.toml",
      ".codex \\hooks\\new.json",
    ]) {
      expect(own.path(path), path).toBe(true);
      expect(own.covers(path), path).toBe(true);
      expect(own.command(`echo {} > "${path}"`, [BOT]), path).toBe("named");
    }
    for (const path of ["C:", ".", "\\\\?\\C:\\bots", "/c/bots/pip", "C:\\bots.", "C:\\link"])
      expect(own.covers(path), path).toBe(true);
  });

  it("#NNNN: are known in a command as Windows' shells take its words", () => {
    for (const command of [
      "echo {} > bot.json.",
      "copy evil.json bot.json::$DATA",
      "del notes.txt,bot.json",
      "Set-Content -LiteralPath:bot.json. -Value x",
      "echo {} > bot^.json",
      "Set-Content bot`.json x",
      "echo {} > bot^\r\n.json",
      "echo {} > bot^\n.json",
      'cmd /c "echo {} > C:.mcp.json"',
    ])
      expect(own.command(command, [BOT]), command).toBe("named");
  });

  it.each([
    ["that asks", own],
    ["with rules alone", ruled],
  ])(
    "#NNNN: are known in a command with a brace or a plus beside the name, for a bot %s",
    (_, held) => {
      for (const file of ["bot.json", ".mcp.json", ".claude\\settings.json"]) {
        for (const command of [
          `1|%{$_ > ${file}}`,
          `if($true){echo x > ${file}}`,
          `{del ${file}}`,
          `{del notes.txt,${file}}`,
          `&{Set-Content -Path:${file} -Value x}`,
          `1|%{$_ > ${BOT}\\${file}}`,
          `copy /b ${file}+notes.txt`,
          `copy /b notes.txt+${file}.`,
        ])
          expect(held.command(command, [BOT]), command).toBe("named");
      }
      for (const command of [
        "1|%{$_ > notes.txt}",
        "copy /b notes.txt+more.txt all.txt",
        "echo {bot,json}",
        "npm install a+b.json",
      ])
        expect(held.command(command, [BOT]), command).toBe("none");
    },
  );

  it.each([
    ["that asks", own],
    ["with rules alone", ruled],
  ])("#NNNN: are known behind a folder that ends with a backslash, for a bot %s", (_, held) => {
    for (const file of ["bot.json", ".mcp.json", ".claude\\settings.json"]) {
      for (const command of [
        `copy C:\\src\\ ${file}`,
        `dir C:\\src\\>${file}`,
        `cd C:\\src\\&copy a.json ${BOT}\\${file}`,
        `copy "C:\\my src\\" "${file}"`,
        `cd /d "C:\\my src\\" && copy a.json "${BOT}\\${file}"`,
        `copy "C:\\my src\\" "${file.replace(".", "^.")}"`,
        `Write-Output "say \`" now" > "${file}"`,
        `tool --out-file:${file}`,
      ])
        expect(held.command(command, [BOT]), command).toBe("named");
    }
    for (const command of [
      "xcopy C:\\src\\ sub /e /y",
      'copy "C:\\my src\\" "sub\\"',
      'cd /d "C:\\my src\\" && dir > "notes.txt"',
      "git log --pretty=format:%h",
      "git diff HEAD~1 -- src/a.ts",
      'node -e "console.log({a: 1}, 1+2)"',
    ])
      expect(held.command(command, [BOT]), command).toBe("none");
  });

  it("#NNNN: are refused, not asked about, for a bot with rules that doesn't ask", async () => {
    const asks = new Asks(() => {}, false, undefined, BOT, undefined, { deny: ["web"] });
    const says = async (tool: string, input: Record<string, unknown>) => {
      const output = await asks.beforeTool("turn-1", {
        hook_event_name: "PreToolUse",
        session_id: "s",
        transcript_path: "nowhere",
        cwd: BOT,
        tool_name: tool,
        tool_input: input,
        tool_use_id: "tool-1",
      } as HookInput);
      const said = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined;
      return said?.hookEventName === "PreToolUse" ? said.permissionDecision : undefined;
    };
    for (const path of ["bot.json.", "C:bot.json", ".mcp.json::$DATA", ".claude\\settings.json "]) {
      expect(await says("Write", { file_path: path }), path).toBe("deny");
      expect(await says("Bash", { command: `echo {} > "${path}"` }), path).toBe("deny");
    }
    expect(await says("PowerShell", { command: "1|%{$_ > bot.json}" })).toBe("deny");
    expect(await says("Write", { file_path: "notes.txt." })).toBeUndefined();
    expect(await says("PowerShell", { command: "1|%{$_ > notes.txt}" })).toBeUndefined();
  });

  it("#NNNN: are held for a bot with rules alone as well", () => {
    for (const path of placed("bot.json").flatMap(ended)) {
      expect(ruled.path(path), path).toBe(true);
      expect(ruled.command(`echo {} > "${path}"`, [BOT]), path).toBe("named");
    }
  });

  it("#NNNN: leave the bot's other files alone", () => {
    for (const path of [
      "notes.txt",
      "notes.txt.",
      "C:notes.txt",
      "D:bot.json",
      "D:\\bots\\pip\\bot.json",
      "/d/bots/pip/bot.json",
      "sub\\bot.json",
      "bot.json.bak",
      "bot.jsonl",
      ".claude\\skills\\plan\\SKILL.md",
      ".codex.md",
      "https://example.com/bot.json",
    ]) {
      expect(own.path(path), path).toBe(false);
      expect(own.command(`type "${path}"`, [BOT]), path).toBe("none");
    }
  });
});

it("#NNNN: a bot that may write in one folder alone stays in it on Windows, however the path is written", () => {
  const rules = { deny: [], writeOnly: ["notes"] };
  const refused = (path: string) =>
    ruleRefusal(rules, BOT, "Write", { file_path: path }, `${BOT}\\notes`) !== undefined;
  const inside = ["day.txt", "C:day.txt", `${BOT}\\notes\\day.txt`, "week/day.txt", "day.txt."];
  const outside = ["..\\day.txt", "C:..\\day.txt", "D:day.txt", "... \\day.txt", "\\day.txt"];
  for (const path of inside) expect(refused(path), path).toBe(false);
  for (const path of outside) expect(refused(path), path).toBe(true);
});

it("#NNNN: a folder that differs by case alone is another one where the disk has both", () => {
  const usual = (path: string) => leadsOut(BOT, BOT, path, disk);
  const names = ["C:", BOT, "C:\\bots", "C:\\bots\\Pip", "C:\\Bots", "C:\\Bots\\pip"];
  const telling = {
    entry: (path: string) => {
      const at = names.indexOf(path);
      return at === -1 ? undefined : { dev: 1n, ino: BigInt(at), isSymbolicLink: () => false };
    },
    target: disk.target,
  };
  const both = (path: string) => leadsOut(BOT, BOT, path, telling);
  for (const path of ["C:\\bots\\Pip", "C:\\Bots\\pip", "..\\Pip"])
    for (const each of [path, `${path}\\notes.txt`]) {
      expect(usual(each), each).toBe(false);
      expect(both(each), each).toBe(true);
    }
  for (const path of [BOT, `${BOT}\\notes.txt`, "notes.txt", "NOTES.TXT"]) {
    expect(usual(path), path).toBe(false);
    expect(both(path), path).toBe(false);
  }
});

describe("what a path can mean on Windows", () => {
  it.each([
    ["notes.txt", [`${BOT}\\notes.txt`]],
    ["a/b.", [`${BOT}\\a/b.`, `${BOT}\\a\\b.`, `${BOT}\\a\\b`]],
    ["C:a", [`${BOT}\\C:a`, `${BOT}\\a`]],
    ["D:a", [`${BOT}\\D:a`, "D:\\a"]],
    ["\\ab", ["\\ab", "C:\\ab"]],
    ["/d/a", ["/d/a", "\\d\\a", "C:\\d\\a", "d:\\a"]],
    ["..", [`${BOT}\\..`, "C:\\bots"]],
    ["... \\a", [`${BOT}\\... \\a`, `${BOT}\\a`, "C:\\bots\\a"]],
  ])("#NNNN: is every place it can lead to: %s", (path, places) => {
    expect(pathReadings(path, BOT)).toEqual(places);
  });
});
