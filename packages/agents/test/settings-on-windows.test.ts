// A bot's own settings files are known however Windows lets a program write their path. These run
// on any system, with Windows' path rules in place of its own and a made-up disk.
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { Asks } from "../src/claude/asks.ts";
import { leadsOut, pathReadings } from "../src/paths.ts";
import { ruleRefusal } from "../src/rule-check.ts";
import { COMMAND_LOOKUPS_UNASKED, OwnSettings } from "../src/settings-files.ts";
import { compactJson, numberTable, ordinaryFile, writing } from "./ordinary-file.ts";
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
  ])("#6034: are known however the path is written: %s", (_, file) => {
    for (const path of placed(file).flatMap(ended)) {
      expect(own.path(path), path).toBe(true);
      expect(own.command(`echo {} > "${path}"`, [BOT]), path).toBe("named");
    }
  });

  it("#6034: are known by their folder's other names too", () => {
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

  it("#6034: are known in a command as Windows' shells take its words", () => {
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
    "#6034: are known in a command with a brace or a plus beside the name, for a bot %s",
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
  ])("#6034: are known behind a folder that ends with a backslash, for a bot %s", (_, held) => {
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

  it("#6034: are refused, not asked about, for a bot with rules that doesn't ask", async () => {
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

  it.each([
    ["that asks", new OwnSettings(BOT, disk, [], "C:\\bots")],
    ["with rules alone", new OwnSettings(BOT, disk, [], "C:\\bots", [])],
  ])("#6034: are known by the home's everyday names, for a bot %s", (_, held) => {
    for (const home of ["~", "$HOME", "${HOME}", "%USERPROFILE%", "$env:USERPROFILE"]) {
      for (const name of [home, home.toLowerCase()]) {
        for (const file of ["bot.json", ".mcp.json", ".claude\\settings.json"]) {
          const path = `${name}\\pip\\${file}`;
          for (const command of [
            `echo {} > ${path}`,
            `copy evil.json "${path}"`,
            `Set-Content -Path:${path} -Value x`,
            `echo {} > "${path.replaceAll("\\", "/")}"`,
          ])
            expect(held.command(command, [BOT]), command).toBe("named");
          expect(held.path(path), path).toBe(true);
        }
      }
      for (const command of [
        `dir ${home}`,
        `type "${home}\\notes.txt"`,
        `Get-Content ${home}\\pip\\notes.txt`,
        `Get-ChildItem ${home}\\Downloads -Filter *.pdf`,
      ])
        expect(held.command(command, [BOT]), command).toBe("none");
    }
  });

  it.each([
    ["that asks", undefined],
    ["with rules alone", []],
  ])("#6034: are known by a path of up to 512 characters, for a bot %s", (_, folders) => {
    // A link to the bot's folder that lies deep in another one.
    const link = `C:\\${"deep folder\\".repeat(40)}link`;
    const far = windowsDisk([`${BOT}\\bot.json`], {}, { [link]: BOT });
    const held = new OwnSettings(BOT, far, [], undefined, folders);
    const path = `${link}\\bot.json`;
    expect(path.length).toBeGreaterThan(490);
    expect(path.length).toBeLessThan(512);
    for (const each of [path, `C:\\${"x\\..\\".repeat(400)}${path.slice(3)}`]) {
      expect(held.path(each)).toBe(true);
      expect(held.command(`echo {} > "${each}"`, [BOT])).toBe("named");
    }
  });

  it.each([
    ["that asks", undefined],
    ["with rules alone", []],
  ])("#6034: are known in a folder that is itself deeper than that, for a bot %s", (_, folders) => {
    const bot = `C:\\${"deep folder\\".repeat(60)}pip`;
    expect(bot.length).toBeGreaterThan(700);
    const deep = windowsDisk([
      `${bot}\\bot.json`,
      `${bot}\\.claude\\settings.json`,
      `${bot}\\sub\\`,
    ]);
    const held = new OwnSettings(bot, deep, [], undefined, folders);
    for (const file of ["bot.json", ".mcp.json", ".claude\\settings.json"]) {
      for (const path of [
        file,
        `.\\${file}`,
        `sub\\..\\${file}`,
        `${bot}\\${file}`,
        `${bot}\\${file}.`,
      ]) {
        expect(held.path(path), path).toBe(true);
        expect(held.command(`echo {} > "${path}"`, [bot]), path).toBe("named");
      }
      expect(held.command(`echo {} > "..\\${file}"`, [bot, `${bot}\\sub`]), file).toBe("named");
    }
    expect(held.command("echo hi > notes.txt", [bot])).toBe("none");
  });

  it("#6034: let a bot with rules alone write a file of 12 KB in one command", () => {
    let count = 0;
    const look = {
      entry: (path: string) => {
        count += 1;
        return disk.entry(path);
      },
      target: disk.target,
    };
    const counting = new OwnSettings(BOT, look, [], undefined, []);
    // A path longer than any can be isn't looked up, but for what is short once it is tidied.
    expect(counting.command(`echo ${"a\\".repeat(7_500)}bot.json`, [BOT])).toBe("none");
    expect(count).toBeLessThan(100);
    expect(counting.command(`echo ${"a\\..\\".repeat(3_000)}bot.json`, [BOT])).toBe("named");
    const texts = [ordinaryFile, numberTable, compactJson].map((text) => text(12 * 1024));
    for (const [by, command] of texts.flatMap((text) => writing("notes\\out.js", text))) {
      count = 0;
      expect(counting.command(command, [BOT, "C:\\src"]), by).toBe("none");
      expect(count, by).toBeLessThan(COMMAND_LOOKUPS_UNASKED);
      expect(counting.command(`${command}\ncopy a bot.json`, [BOT, "C:\\src"]), by).toBe("named");
    }
  });

  it("#6034: are held for a bot with rules alone as well", () => {
    for (const path of placed("bot.json").flatMap(ended)) {
      expect(ruled.path(path), path).toBe(true);
      expect(ruled.command(`echo {} > "${path}"`, [BOT]), path).toBe("named");
    }
  });

  it("#6034: leave the bot's other files alone", () => {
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

it("#6034: a bot that may write in one folder alone stays in it on Windows, however the path is written", () => {
  const rules = { deny: [], writeOnly: ["notes"] };
  const refused = (path: string) =>
    ruleRefusal(rules, BOT, "Write", { file_path: path }, `${BOT}\\notes`) !== undefined;
  const inside = ["day.txt", "C:day.txt", `${BOT}\\notes\\day.txt`, "week/day.txt", "day.txt."];
  const outside = ["..\\day.txt", "C:..\\day.txt", "D:day.txt", "... \\day.txt", "\\day.txt"];
  for (const path of inside) expect(refused(path), path).toBe(false);
  for (const path of outside) expect(refused(path), path).toBe(true);
});

it("#6034: a folder that differs by case alone is another one where the disk has both", () => {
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
    [" D:\\a\n", ["D:\\a", `${BOT}\\ D:\\a\n`, `${BOT}\\ D\\a\n`]],
  ])("#6034: is every place it can lead to: %s", (path, places) => {
    expect(pathReadings(path, BOT)).toEqual(places);
  });
});
