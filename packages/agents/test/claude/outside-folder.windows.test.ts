// What a bot kept to its folder, or one that asks, may read with no card, by Windows' rules for a
// path. Windows runs each case on its own disk. Any other system runs them too, with Windows' path
// rules in place of its own and a folder that isn't there, but for the case that needs a real link.
import type * as Fs from "node:fs";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import type * as Path from "node:path";
import { win32 } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { Asks, OUTSIDE_FOLDER, type Setup } from "../../src/claude/asks.ts";

const { looked } = vi.hoisted(() => ({ looked: [] as string[] }));

vi.mock("node:path", async (original) => {
  const path = await original<typeof Path>();
  return process.platform === "win32" ? path : { ...path.win32, default: path.win32 };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const lstatSync = (...given: Parameters<typeof fs.lstatSync>) => {
    looked.push(String(given[0]));
    return fs.lstatSync(...given);
  };
  return { ...fs, lstatSync };
});

const { join, parse } = win32;
const onWindows = process.platform === "win32";
const folder = onWindows
  ? join(realpathSync.native(tempDir("outside-folder-")), "bot-1")
  : "C:\\bots\\bot-1";
const drive = parse(folder).root.slice(0, 2);
const otherDrive = drive.toUpperCase() === "D:" ? "E:" : "D:";
const slashed = (path: string) => path.replaceAll("\\", "/");
/** Where Claude Code keeps the conversation, as it says it: its own notes are beside that file. */
const conversation = join(folder, "..", "program", "s.jsonl");

type Call = [tool: string, input: Record<string, unknown>];

const KEPT = "kept to its folder";
const PLAIN = "that asks before changes";
const STRICT = "that asks before each change";

/** What the hook says of one call by a bot in `folder`: refused, put to the person, or let be. */
async function said(bot: string, [tool, input]: Call, transcript = "nowhere") {
  const setup = {
    look: async () => "plain",
    holds: async () => true,
    hold: async () => true,
    answeredElsewhere: async () => false,
    theirs: async () => ({}),
  } as unknown as Setup;
  const kept = bot === KEPT;
  const asks = new Asks(
    ...([() => {}, true, undefined, folder, { name: "clawtrate" }, undefined, undefined] as const),
    ...([kept, kept, [], kept ? undefined : setup, bot === STRICT] as const),
  );
  const output = await asks.beforeTool("turn-1", {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: transcript,
    cwd: folder,
    tool_name: tool,
    tool_input: input,
    tool_use_id: "tool-1",
  } as HookInput);
  const own = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined;
  if (own?.hookEventName !== "PreToolUse") return "let be";
  return own.permissionDecisionReason ?? own.permissionDecision;
}

/**
 * Each place as a pattern, alone and with a `path`, and as the place each other tool reads. A bot
 * kept to its folder has no `LSP`.
 */
const reads = (bot: string, place: string): Call[] => [
  ["Glob", { pattern: `${place}*` }],
  ["Glob", { pattern: `${place}**\\*.md`, path: folder }],
  ["Glob", { pattern: `${place}notes.md`, path: "notes" }],
  ["Glob", { pattern: "*", path: place }],
  ["Grep", { pattern: "a", path: place }],
  ["Read", { file_path: `${place}notes.md` }],
  ...(bot === KEPT ? [] : [["LSP", { operation: "hover", filePath: `${place}a.ts` }] as Call]),
];

describe.each([KEPT, PLAIN, STRICT])("a bot %s", (bot) => {
  const elsewhere = bot === KEPT ? OUTSIDE_FOLDER : "ask";
  const looks = bot === KEPT ? "never looks" : "asks before it looks";
  beforeEach(() => {
    looked.length = 0;
  });
  const goesOut = async (places: readonly string[], transcript?: string) => {
    for (const call of places.flatMap((place) => reads(bot, place)))
      expect(await said(bot, call, transcript), JSON.stringify(call)).toBe(elsewhere);
  };

  it(`#2110: a bot ${bot} ${looks} elsewhere on the drive`, async () => {
    const above = join(folder, "..");
    await goesOut([
      `${above}\\`,
      `${slashed(above)}/`,
      `${slashed(above)}\\bot-2/`,
      `${above}/bot-2\\`,
      `${folder}-2\\`,
      `${above.toLowerCase()}\\`,
      `${drive}\\Users\\`,
      `${drive}\\PROGRA~1\\`,
      `${drive}/Users\\`,
      "\\Users\\",
      "/Users\\",
    ]);
  });

  it(`#6016: a bot ${bot} ${looks} for names beside its folder`, async () => {
    for (const at of [folder, slashed(folder), folder.toLowerCase()]) {
      const open = [`${at}*`, `${at}?\\*`, `${at}{,-2}\\*.md`, `{${at}-2,notes}/*`];
      open.push(`${at}\\[.][.]\\*`, "[.][.]\\*", ".[.]/*", "[.][.]\\bot-2/*", "{[}],.}.\\*");
      open.push("[.-.][.-.]\\*", "{a},.}./*", "{a},.}.\\*");
      for (const pattern of [...open, at, `${at}\\`, `${at}/`, `${at}\\/`])
        for (const path of [undefined, folder, "notes"])
          expect(await said(bot, ["Glob", { pattern, ...(path && { path }) }]), pattern).toBe(
            elsewhere,
          );
    }
  });

  it(`#2110: a bot ${bot} ${looks} above its folder, with either slash`, async () => {
    await goesOut(["..\\", "../", "notes\\..\\..\\", "notes/..\\../", `${folder}\\..\\`]);
  });

  it(`#2110: a bot ${bot} ${looks} on another drive`, async () => {
    await goesOut([`${otherDrive}\\`, `${otherDrive}/bots\\`, otherDrive]);
  });

  it(`#2110: a bot ${bot} ${looks} on a share or a device, by its spelling alone`, async () => {
    const places = [
      "\\\\server\\share\\",
      "//server/share/",
      "\\\\server/share\\menus\\",
      "\\\\?\\UNC\\server\\share\\",
      `\\\\?\\${folder}\\`,
      `\\\\.\\${folder}\\`,
      "\\\\.\\pipe\\",
      "\\??\\UNC\\server\\share\\",
      "FileSystem::\\\\server\\share\\",
      "Microsoft.PowerShell.Core\\FileSystem::\\\\server\\share\\",
    ];
    await goesOut(places);
    // With a conversation, a read may also be of Claude Code's own notes, which need no yes in a
    // plain folder.
    const notes: Call = ["Read", { file_path: join(conversation, "..", "memory", "a.md") }];
    expect(await said(bot, notes, conversation)).toBe(bot === PLAIN ? "let be" : elsewhere);
    await goesOut(places, conversation);
    // The bot's own drive by its long name is this computer's.
    const away = /^[\\/]{2}(?![?.]\\[a-z]:)|server/iu;
    expect(looked.filter((path) => away.test(path))).toEqual([]);
  });

  it(`#2110: a bot ${bot} looks in its own folder with no card, with either slash`, async () => {
    const own = [
      `${folder}\\notes\\`,
      `${slashed(folder)}/notes/`,
      `${slashed(folder)}/notes\\`,
      `${folder.toLowerCase()}\\notes\\`,
      "notes\\",
      "notes/",
      "notes\\week 1/",
    ];
    for (const call of own.flatMap((place) => reads(bot, place)))
      expect(await said(bot, call), JSON.stringify(call)).toBe("let be");
    const usual = ["**\\*.md", "**/*.md", "*.{md,txt}", "{notes,plans}\\**", "notes*"];
    const whole = [`${folder}\\*`, `${slashed(folder)}/*.md`, `${folder}\\{notes,plans}\\*`];
    whole.push(`${folder}\\notes\\`, `${slashed(folder)}/notes/`);
    // The drive and the folder in another case are the same place.
    whole.push(`${folder.toLowerCase()}\\notes*`, `${folder.toUpperCase()}\\*`);
    whole.push("[a-z]*.md", "src\\[!.]*", "app\\[id]\\*", "src\\{a,b}[0-9].md");
    for (const pattern of [...usual, ...whole])
      expect(await said(bot, ["Glob", { pattern }]), pattern).toBe("let be");
    for (const path of [folder.toLowerCase(), slashed(folder).toUpperCase()])
      for (const tool of ["Glob", "Grep"])
        expect(await said(bot, [tool, { pattern: "a", path }]), path).toBe("let be");
  });
});

describe.runIf(onWindows)("#2110: on Windows' own disk", () => {
  it("#2110: a bot asks before a pattern goes through a link that leads out of its folder", async () => {
    mkdirSync(join(folder, "notes"), { recursive: true });
    mkdirSync(join(folder, "..", "bot-2"));
    symlinkSync(join(folder, "..", "bot-2"), join(folder, "out"), "junction");
    symlinkSync(join(folder, "notes"), join(folder, "same"), "junction");
    for (const bot of [KEPT, PLAIN, STRICT]) {
      const elsewhere = bot === KEPT ? OUTSIDE_FOLDER : "ask";
      for (const pattern of ["out\\*", "out/*", `${folder}\\out\\*`])
        expect(await said(bot, ["Glob", { pattern }]), pattern).toBe(elsewhere);
      for (const pattern of ["same\\*", `${folder}\\same\\*`])
        expect(await said(bot, ["Glob", { pattern }]), pattern).toBe("let be");
    }
  });
});
