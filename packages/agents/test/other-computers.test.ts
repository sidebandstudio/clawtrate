// A place on another computer is asked about before anything looks there. These run on any system,
// with Windows' path rules in place of its own and a made-up disk, whose look-ups fail the test as
// soon as one goes to another computer that the person hasn't said yes to.
import type * as Fs from "node:fs";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, RequestEvent } from "../src/adapter.ts";
import {
  Asks,
  blockedBy,
  OUTSIDE_FOLDER,
  type Setup,
  SKILL_COMMAND_ASKS,
  SKILL_COMMAND_THERE,
} from "../src/claude/asks.ts";
import { askThere, describeAsk } from "../src/codex/requests.ts";
import type * as OtherComputers from "../src/other-computers.ts";
import {
  ACCESS_BLOCKED,
  otherComputerWords,
  readingsOf,
  sharesIn,
  WRITTEN_MAX,
} from "../src/other-computers.ts";
import { leadsOut, type Lookups, near } from "../src/paths.ts";
import { ruleRefusal } from "../src/rule-check.ts";
import type { Blocked } from "../src/rules.ts";
import {
  COMMAND_MAX_CHARS,
  commandWords,
  OWN_SETTINGS_REFUSAL,
  OwnSettings,
  SETTINGS_UNKNOWN,
  WORK_SETTINGS_REFUSAL,
} from "../src/settings-files.ts";
import { FakeCodex } from "./codex/asking-codex.ts";
import { windowsDisk } from "./windows-disk.ts";

vi.mock("node:path", async (original) => {
  const { win32 } = (await original()) as { win32: object };
  return { ...win32, default: win32 };
});

vi.mock("../src/other-computers.ts", async (original) => {
  const real = await original<typeof OtherComputers>();
  return { ...real, readingsOf: vi.fn(real.readingsOf) };
});

/** The disk that `node:fs` looks at, and the computers a look-up may go to. */
const disk = vi.hoisted(() => ({
  look: undefined as unknown,
  links: {} as Record<string, string>,
  yes: [] as string[],
  looked: [] as string[],
  /** What a computer that may be looked at waits for before it answers. */
  answers: undefined as Promise<void> | undefined,
}));

/** The computer a look at `path` goes to by its start, as Windows takes it. */
const startsAt = (path: string): string | undefined =>
  /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?([^\\/?.][^\\/]*?)\.?(?:[\\/]|$)/iu
    .exec(path)?.[1]
    ?.toLowerCase();
/** The same by any link on the way to it. */
const goesTo = (path: string): string | undefined => {
  const by = Object.entries(disk.links).find(([link]) =>
    path.toLowerCase().startsWith(`${link.toLowerCase()}\\`),
  );
  return startsAt(path) ?? (by && (startsAt(by[1]) ?? goesTo(by[1] + path.slice(by[0].length))));
};

/** Looks at the disk; what is under this computer's own `C$` is what is on its drive. */
const look: Lookups = {
  entry: (path) => {
    const to = goesTo(path);
    if (to !== undefined) disk.looked.push(path);
    if (to !== undefined && !disk.yes.includes(to)) throw new Error(`looked at ${path}`);
    const here = path.replace(/^\\\\localhost\\C\$/iu, "C:");
    return (disk.look as Lookups).entry(here);
  },
  target: (path) => {
    if (goesTo(path) !== undefined) throw new Error(`looked at ${path}`);
    return (disk.look as Lookups).target(path);
  },
};
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const realpathSync = Object.assign((path: string) => path, { native: (path: string) => path });
  return {
    ...fs,
    lstatSync: (path: string, options?: { throwIfNoEntry?: boolean }) => {
      const entry = look.entry(path);
      if (entry === undefined && options?.throwIfNoEntry === false) return undefined;
      if (entry === undefined) throw Object.assign(new Error("none"), { code: "ENOENT" });
      return { ...entry, isFile: () => false };
    },
    existsSync: (path: string) => look.entry(path) !== undefined,
    readlinkSync: (path: string) => look.target(path),
    realpathSync,
  };
});
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<object>()),
  lstat: async (path: string) => {
    const entry = look.entry(path);
    await disk.answers;
    if (entry === undefined) throw new Error("none");
    return entry;
  },
  readlink: async (path: string) => look.target(path),
}));

const BOT = "C:\\bots\\pip";
/** Links in the bot's folder: to a share, to that link, and to a folder on this computer. */
const LINKS = {
  [`${BOT}\\shared`]: "\\\\nas.example\\docs",
  [`${BOT}\\again`]: `${BOT}\\shared`,
  [`${BOT}\\near`]: "C:\\src",
};
const FILES = [`${BOT}\\bot.json`, `${BOT}\\.claude\\settings.json`, `${BOT}\\sub\\`, "C:\\src\\"];

beforeEach(() => {
  disk.links = LINKS;
  disk.look = windowsDisk(FILES, {}, LINKS);
  disk.yes = [];
  disk.looked = [];
  disk.answers = undefined;
});

/** Every way to write a file on the other computer, and the name it is known by. */
const AWAY = [
  "\\\\nas.example\\docs\\plan.txt",
  "//nas.example/docs/plan.txt",
  "\\\\nas.example/docs\\plan.txt",
  "\\\\?\\UNC\\nas.example\\docs\\plan.txt",
  "//?/UNC/nas.example/docs/plan.txt",
  "\\??\\UNC\\nas.example\\docs\\plan.txt",
  "FileSystem::\\\\nas.example\\docs\\plan.txt",
  "shared\\plan.txt",
  "sub/../shared/plan.txt",
  `${BOT}\\shared\\plan.txt`,
  `\\\\?\\${BOT}\\shared\\plan.txt`,
  "/c/bots/pip/shared/plan.txt",
  "again\\plan.txt",
];
const HERE = ["notes.txt", "near\\notes.txt", `${BOT}\\notes.txt`, `\\\\?\\${BOT}\\notes.txt`];

const plain = {
  look: async () => "plain",
  holds: async () => true,
  hold: async () => true,
  startsAnother: async () => false,
  answeredElsewhere: async () => false,
  theirs: async () => ({}),
} as unknown as Setup;

const KINDS = {
  "that asks before changes": { asking: true, setup: plain },
  "that asks before each change": { asking: true, setup: plain, strict: true },
  "that asks every time": { asking: true, everyTime: true },
  "with rules": { rules: { deny: ["web"] } },
  "that asks before one tool": { askFirst: ["mcp__mail"] },
  "kept to its folder": { asking: true, everyTime: true, kept: true },
  "that may write in one folder alone": { rules: { deny: [], writeOnly: ["notes"] } },
  "with full access and no rules": {},
} as const;
type Kind = {
  asking?: boolean;
  setup?: Setup;
  strict?: boolean;
  everyTime?: boolean;
  kept?: boolean;
  askFirst?: readonly string[];
  rules?: { deny: readonly string[]; writeOnly?: readonly string[] };
};

function botOf(kind: Kind, folder = BOT) {
  const events: AgentEvent[] = [];
  const asks = new Asks(
    ...([(event: AgentEvent) => events.push(event), kind.asking ?? false, undefined] as const),
    ...([folder, undefined, kind.rules as never, undefined, kind.everyTime] as const),
    ...([kind.kept, kind.askFirst, kind.setup, kind.strict, "C:\\Users\\sam"] as const),
  );
  let calls = 0;
  const hook = async (tool: string, input: object, cwd = folder, event = "PreToolUse") => {
    const output = await asks.beforeTool("turn-1", {
      hook_event_name: event,
      session_id: "s",
      transcript_path: "nowhere",
      cwd,
      tool_name: tool,
      tool_input: input,
      tool_use_id: `tool-${(calls += 1)}`,
    } as unknown as HookInput);
    const said = ("hookSpecificOutput" in output ? output.hookSpecificOutput : {}) as {
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
    return said.permissionDecisionReason ?? said.permissionDecision ?? "let be";
  };
  const decide = (tool: string, input: Record<string, unknown>, suggestions: unknown[] = []) =>
    asks.decide("turn-1", tool, input, {
      signal: new AbortController().signal,
      toolUseID: `tool-${calls}`,
      requestId: "request",
      suggestions: suggestions as never,
    });
  const card = () => events.findLast((event): event is RequestEvent => event.type === "request")!;
  return { asks, hook, decide, card, events };
}

const calls = (path: string): [string, Record<string, unknown>][] => [
  ["Read", { file_path: path }],
  ["Grep", { pattern: "a", path }],
  ["Glob", { pattern: "*", path }],
  ["Write", { file_path: path, content: "x" }],
  ["Edit", { file_path: path, old_string: "a", new_string: "b" }],
  ["Bash", { command: `cat '${path}'` }],
  ["PowerShell", { command: `Get-Content "${path}"` }],
];
const refused = /^Not allowed for this bot/u;

describe.each(Object.entries(KINDS))("a bot %s", (name, kind: Kind) => {
  const { hook } = botOf(kind);

  it(`#6050: a bot ${name} is held by a place on another computer before anything looks there`, async () => {
    for (const path of AWAY) {
      for (const [tool, input] of calls(path)) {
        const says = await hook(tool, input);
        const what = `${tool} ${path}`;
        const reads = ["Read", "Grep", "Glob"].includes(tool);
        if (name === "with full access and no rules") expect(says, what).toBe("let be");
        else if (kind.kept && reads) expect(says, what).toBe(OUTSIDE_FOLDER);
        else if (kind.rules?.writeOnly && (tool === "Write" || tool === "Edit"))
          expect(says, what).toMatch(refused);
        else expect(says, what).toBe("ask");
      }
    }
    expect(disk.looked).toEqual([]);
  });

  it(`#6050: a bot ${name} has no new question about this computer, or a drive the person connected`, async () => {
    const asked = kind.asking ? "ask" : "let be";
    for (const path of [...HERE, "Z:\\plans\\a.txt", "C:\\src\\a.ts"]) {
      expect(await hook("Bash", { command: `rm '${path}'` }), path).toBe(asked);
      if (!kind.asking) expect(await hook("Read", { file_path: path }), path).toBe("let be");
    }
    expect(await hook("Read", { file_path: "notes.txt" })).toBe("let be");
    expect(await hook("Glob", { pattern: "**/*.md" })).toBe("let be");
  });
});

describe("a place on another computer", () => {
  const ruled = () => botOf(KINDS["with rules"]);

  it("#6050: is asked about by the start of a pattern, in braces too", async () => {
    for (const pattern of [
      "//nas.example/docs/*.md",
      "shared/*.md",
      "{sub,shared}/*.md",
      "{//nas.example/docs/a,b}*",
      "\\\\nas.example\\docs\\{a,b}\\*",
    ])
      expect(await ruled().hook("Glob", { pattern }), pattern).toBe("ask");
    expect(disk.looked).toEqual([]);
  });

  it("#6050: is asked about when the call runs there, whatever it names", async () => {
    for (const cwd of ["\\\\nas.example\\docs", `${BOT}\\shared`, `${BOT}\\shared\\deep`]) {
      expect(await ruled().hook("Bash", { command: "ls" }, cwd), cwd).toBe("ask");
      expect(await ruled().hook("Read", { file_path: "a.txt" }, cwd), cwd).toBe("ask");
      expect(await ruled().hook("Grep", { pattern: "a" }, cwd), cwd).toBe("ask");
    }
    expect(disk.looked).toEqual([]);
  });

  it("#6050: is refused in a skill's own command, where no card can be put", async () => {
    const command = "cat //nas.example/docs/plan.txt";
    const said = (kind: Kind) => botOf(kind).hook("Bash", { command }, BOT, "PreSkillShellCommand");
    // A bot with rules asks about this command alone.
    expect(await said(KINDS["with rules"])).toBe(SKILL_COMMAND_THERE);
    expect(await said(KINDS["that asks before changes"])).toBe(SKILL_COMMAND_ASKS);
  });

  it("#6050: never turns what the bot's rules or settings refuse into a question", async () => {
    const command = "copy \\\\nas.example\\docs\\a.json bot.json";
    expect(await ruled().hook("Bash", { command })).toMatch(/settings files/u);
    const asking = botOf(KINDS["that asks before changes"]);
    expect(await asking.hook("Bash", { command })).toBe(OWN_SETTINGS_REFUSAL);
    const noShell = botOf({ rules: { deny: ["shell"] } });
    expect(await noShell.hook("Bash", { command: "dir \\\\nas.example\\docs" })).toMatch(refused);
  });

  it.each([
    ["Bash", { command: "cat //nas.example/docs/a.txt", description: "Reads your own note" }],
    ["Read", { file_path: "\\\\nas.example\\docs\\a.txt" }],
    ["Write", { file_path: "shared\\a.txt", content: "x" }],
  ])("#6050: a yes to %s there counts for that one call", async (tool, input) => {
    const suggestions = [
      {
        type: "addRules",
        behavior: "allow",
        destination: "localSettings",
        rules: [{ toolName: "Read", ruleContent: "//nas.example/**" }],
      },
    ];
    for (const kind of [KINDS["with rules"], KINDS["that asks before changes"]]) {
      const { asks, hook, decide, card } = botOf(kind);
      // Asked again after a yes, as nothing was allowed for good.
      for (const _ of [1, 2]) {
        expect(await hook(tool, input)).toBe("ask");
        const answer = decide(tool, input, suggestions);
        await vi.waitFor(() => expect(card()?.status).toBe("open"));
        const { action, options } = card();
        expect(options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
        // A name read out of a command's text may be no computer's.
        const words = tool === "Bash" ? "may be" : "is";
        expect(action?.reason).toBe(`This ${words} on another computer: nas.example`);
        expect(action).not.toHaveProperty("botReason");
        expect(action).not.toHaveProperty("exact");
        disk.yes = ["nas.example"];
        asks.answer(card().id, { optionId: "allow_once" });
        const said = await answer;
        expect(said).toMatchObject({ behavior: "allow" });
        expect(said).not.toHaveProperty("updatedPermissions");
        disk.yes = [];
      }
    }
  });

  it("#6050: is asked about though a rule in Claude Code allows the call", async () => {
    // The hook puts the card up itself, before any rule is looked at.
    const setup = { ...plain, answeredElsewhere: async () => true };
    const { asks, hook, card } = botOf({ asking: true, setup });
    const said = hook("Read", { file_path: "//nas.example/docs/a.txt" });
    await vi.waitFor(() => expect(card()?.status).toBe("open"));
    expect(card().action?.reason).toBe("This is on another computer: nas.example");
    expect(card().options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
    asks.answer(card().id, { optionId: "decline" });
    expect(await said).toMatch(/declined/u);
    expect(disk.looked).toEqual([]);
  });

  it("#6050: is checked for the bot's settings files after the yes, and refused as one", async () => {
    const own = "\\\\localhost\\C$\\bots\\pip\\bot.json";
    for (const [tool, input] of [
      ["Write", { file_path: own, content: "{}" }],
      ["Bash", { command: `echo {} > '${own}'` }],
    ] as const) {
      const { asks, hook, decide, card } = botOf(KINDS["that asks before changes"]);
      expect(await hook(tool, input)).toBe("ask");
      const answer = decide(tool, input);
      await vi.waitFor(() => expect(card()?.status).toBe("open"));
      expect(card().action?.reason).toBe("This may be on another computer: localhost");
      expect(disk.looked).toEqual([]);
      disk.yes = ["localhost"];
      asks.answer(card().id, { optionId: "allow_once" });
      expect(await answer).toMatchObject({ behavior: "deny", message: OWN_SETTINGS_REFUSAL });
      disk.yes = [];
      disk.looked = [];
    }
  });

  it("#6050: that doesn't answer in time has the call refused, and holds nothing else up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const own = new OwnSettings(BOT);
      const what = { path: "\\\\off.example\\docs\\a.txt", cwds: [BOT] };
      const never = { look: () => new Promise<never>(() => {}), ms: 30 };
      let answered = false;
      const answer = own.checkThere(what, ["off.example"], never).finally(() => (answered = true));
      let other = false;
      setTimeout(() => (other = true), 29);
      await vi.advanceTimersByTimeAsync(29);
      expect(other).toBe(true);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(answered).toBe(true);
      expect(await answer).toBe("silent");
      expect(SETTINGS_UNKNOWN).toMatch(/didn't answer/u);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#6050: has no yes go out for a call that was stopped while it was looked at", async () => {
    const { asks, hook, card } = botOf(KINDS["that asks before changes"]);
    const input = { file_path: "\\\\nas.example\\docs\\a.txt", content: "x" };
    expect(await hook("Write", input)).toBe("ask");
    const stop = new AbortController();
    const answer = asks.decide("turn-1", "Write", input, {
      ...{ signal: stop.signal, toolUseID: "tool-1", requestId: "request", suggestions: [] },
    });
    await vi.waitFor(() => expect(card()?.status).toBe("open"));
    const there = Promise.withResolvers<void>();
    Object.assign(disk, { yes: ["nas.example"], answers: there.promise });
    asks.answer(card().id, { optionId: "allow_once" });
    await vi.waitFor(() => expect(disk.looked).not.toEqual([]));
    stop.abort();
    there.resolve();
    expect(await answer).toMatchObject({ behavior: "deny" });
  });

  it("#6050: that didn't answer is what the refused call's row says, for a bot with rules", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { asks, hook, decide, card } = ruled();
      const input = { file_path: "\\\\quiet.example\\docs\\a.txt", content: "x" };
      expect(await hook("Write", input)).toBe("ask");
      const answer = decide("Write", input);
      await Promise.resolve();
      Object.assign(disk, { yes: ["quiet.example"], answers: new Promise(() => {}) });
      asks.answer(card().id, { optionId: "allow_once" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await answer).toMatchObject({ behavior: "deny", message: SETTINGS_UNKNOWN });
      const row = asks.blocked("tool-1");
      expect(row?.what).toBe("a call to another computer that didn't answer");
      expect(blockedBy(undefined, row?.rule)).toEqual(row);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#6050: is looked at after a yes only where the card named it", async () => {
    const own = new OwnSettings(BOT);
    const looked: string[] = [];
    const reach = {
      look: async (path: string) => {
        looked.push(path);
        return { entry: undefined };
      },
      ms: 1_000,
    };
    const command = "copy //one.example/a/bot.json //two.example/b/bot.json";
    expect(await own.checkThere({ command, cwds: [BOT] }, ["one.example"], reach)).toBe("none");
    expect(looked.some((path) => path.includes("one.example"))).toBe(true);
    expect(looked.filter((path) => path.includes("two.example"))).toEqual([]);
  });
});

/** What the check looks up of a command once the person said yes, where nothing there is found. */
async function lookedUp(command: string, cwd = BOT) {
  const own = new OwnSettings(BOT);
  const what = { command, cwds: [BOT, cwd] };
  const { other } = own.check(what);
  const looked: string[] = [];
  const look = async (path: string) => {
    looked.push(path);
    return { entry: undefined };
  };
  const found = await own.checkThere(what, other, { look, ms: 1_000 });
  return { other, found, looked };
}

describe("a yes to a command", () => {
  it.each([
    'rg "//cdn.example/lib" src',
    "docker run -v //c/work/app:/app node:22 npm test",
    "xmllint --xpath '//item/title' feed.xml",
    "bazel build //app/server:main",
    "copy //nas.example/docs/plan.txt .",
    "cd //nas.example/docs && dir",
    "cat shared/plan.txt",
    "robocopy C:\\src \\\\nas.example\\docs /e",
  ])(
    "#6050: is enough where it names none of the bot's settings files there: %s",
    async (command) => {
      const { other, found, looked } = await lookedUp(command);
      expect(other).toHaveLength(1);
      expect(found).toBe("none");
      expect(looked).toEqual([]);
    },
  );

  it.each([
    "echo {} > //localhost/C$/bots/pip/bot.json",
    "echo {} > '\\\\localhost\\\\C$\\\\bots\\\\pip\\\\bot.json'",
    "echo {} > /\\localhost/C$/bots/pip/bot.json",
    "echo {} > \\\\localhost\\C$\\bots\\pip\\BOT~1.JSO",
    "echo {} > \\\\localhost\\C$\\bots\\pip\\bot.json::$DATA",
    "echo {} > \\\\localhost\\C$\\bots\\pip\\.claude\\a.txt",
    "mv \\\\localhost\\C$\\bots\\pip\\.codex\\ away",
    "echo {} > own\\bot.json",
    "echo {} > file",
  ])(
    "#6050: lets the check look there for one that may be a settings file: %s",
    async (command) => {
      disk.links = {
        [`${BOT}\\own`]: "\\\\localhost\\C$\\bots\\pip",
        [`${BOT}\\file`]: "\\\\localhost\\C$\\bots\\pip\\bot.json",
      };
      disk.look = windowsDisk(FILES, {}, disk.links);
      const { other, looked } = await lookedUp(command);
      expect(other).toEqual(["localhost"]);
      expect(looked.length).toBeGreaterThan(0);
      expect(disk.looked).toEqual([]);
    },
  );

  it("#6050: lets it look in the folder there that the command runs in", async () => {
    const there = "\\\\localhost\\C$\\bots\\pip";
    expect((await lookedUp("rm -r plans", there)).looked).toEqual([]);
    expect((await lookedUp("echo {} > a.toml", `${there}\\.codex`)).looked).not.toEqual([]);
  });
});

describe("a bot with full access on a working computer", () => {
  const WORK = "C:\\work\\work.json";
  const run = async (tool: string, input: object, cwd = BOT) => {
    const own = new OwnSettings(BOT, undefined, [WORK], "C:\\Users\\sam", []);
    const events: AgentEvent[] = [];
    const emit = (event: AgentEvent) => void events.push(event);
    const asks = new Asks(emit, false, undefined, BOT, undefined, undefined, own);
    const output = await asks.beforeTool("turn-1", {
      ...{ hook_event_name: "PreToolUse", session_id: "s", transcript_path: "nowhere", cwd },
      ...{ tool_name: tool, tool_input: input, tool_use_id: "tool-1" },
    } as unknown as HookInput);
    const options = { signal: new AbortController().signal, toolUseID: "tool-1" };
    const said = await asks.decide("turn-1", tool, { ...input }, {
      ...options,
      requestId: "request",
      suggestions: [],
    } as never);
    expect(events).toEqual([]);
    expect(disk.looked).toEqual([]);
    const refused = JSON.stringify(output).includes(WORK_SETTINGS_REFUSAL);
    // The callback isn't asked about a call that the hook refused, so it has no folder for it.
    if (!refused || cwd === BOT) expect(said.behavior).toBe(refused ? "deny" : "allow");
    return refused ? "refused" : output;
  };

  it("#6050: has no question about another computer, and nothing looks there", async () => {
    for (const path of AWAY) {
      for (const [tool, input] of calls(path))
        expect(await run(tool, input), `${tool} ${path}`).toEqual({});
    }
    for (const command of ['rg "//cdn.example/lib" src', "bazel build //app/server:main"])
      expect(await run("Bash", { command })).toEqual({});
    expect(await run("Bash", { command: "ls" }, "\\\\nas.example\\docs")).toEqual({});
  });

  it.each([
    "\\\\nas.example\\p\\.vscode\\settings.json",
    "\\\\nas.example\\p\\app\\settings.json",
    "\\\\nas.example\\p\\app\\settings.local.json",
    "shared\\settings.json",
  ])("#6050: may change another program's settings there: %s", async (path) => {
    expect(await run("Write", { file_path: path, content: "x" })).toEqual({});
    expect(await run("Bash", { command: `echo x > '${path}'` })).toEqual({});
  });

  it("#6050: is refused a change that names one of its settings files there, by its name", async () => {
    const there = "\\\\localhost\\C$";
    for (const path of [
      `${there}\\work\\work.json`,
      `${there}\\WORK\\Work.json`,
      `${there}\\work\\WORK~1.JSO`,
      `${there}\\work\\work.json.`,
      `${there}\\bots\\pip\\bot.json`,
      `${there}\\bots\\pip\\.claude\\settings.json`,
      `${there}\\bots\\pip\\.claude\\settings.local.json`,
      `${there}\\bots\\pip\\CLAUDE~1\\SETTIN~1.JSO`,
      "shared\\bot.json",
      "shared\\.claude\\settings.json",
    ]) {
      expect(await run("Write", { file_path: path, content: "x" }), path).toBe("refused");
      expect(await run("Bash", { command: `echo x > '${path}'` }), path).toBe("refused");
    }
    const moved = { command: "cd //localhost/C$/work && echo x > work.json" };
    expect(await run("Bash", moved)).toBe("refused");
    expect(await run("Bash", { command: "echo x > work.json" }, `${there}\\work`)).toBe("refused");
  });
});

describe("the bot's own computer", () => {
  const SHARE = "\\\\team.example\\bots\\pip";
  /** Look-ups of a disk that is partly on the bot's own computer, which may be looked at. */
  const on = (folder: string, links: Record<string, string>, real?: string) => {
    disk.links = links;
    disk.yes = ["team.example"];
    disk.look = windowsDisk([`${SHARE}\\bot.json`, "C:\\src\\"], {}, links);
    return near(folder, { ...look, ...(real && { real: () => real }) });
  };
  it.each([
    ["its folder is on a share", SHARE, {}, undefined],
    ["a link leads to it", "C:\\bots\\pip", { "C:\\bots": "\\\\team.example\\bots" }, undefined],
    ["a drive is that share", "Z:\\pip", {}, SHARE],
  ])("#6050: is asked about by no path when %s", (_, folder, links, real) => {
    const { others } = on(folder, links as Record<string, string>, real);
    const own = [
      SHARE,
      "//TEAM.example/bots/pip/a.txt",
      "\\\\?\\UNC\\team.example\\bots\\pip\\a.txt",
      "\\\\team.example.\\other\\a.txt",
      `${folder}\\a.txt`,
      "C:\\src\\a.txt",
    ];
    for (const path of own) expect(others([path]), path).toEqual([]);
    expect(others(["\\\\nas.example\\docs"])).toEqual(["nas.example"]);
    expect(others(["\\\\team\\bots"])).toEqual(["team"]);
  });

  it("#6050: holds the bot's folder by either name when a link leads to it", () => {
    const links = { "C:\\bots": "\\\\team.example\\bots" };
    on(BOT, links);
    // Claude Code can say either as the folder it is in.
    for (const from of [BOT, SHARE]) {
      for (const path of ["a.txt", ".", `${BOT}\\a.txt`, `${SHARE}\\a.txt`])
        expect(leadsOut(BOT, from, path, look), `${path} from ${from}`).toBe(false);
      for (const path of ["..\\other\\a.txt", "\\\\nas.example\\docs\\a.txt"])
        expect(leadsOut(BOT, from, path, look), `${path} from ${from}`).toBe(true);
    }
  });

  it("#6050: is not left by a link whose target can't be read, which counts as leading away", () => {
    const unread: Lookups = {
      entry: (path) =>
        path === `${BOT}\\odd` ? { dev: 1n, ino: 1n, isSymbolicLink: () => true } : undefined,
      target: () => {
        throw new Error("not read");
      },
    };
    expect(near(BOT, unread).others([`${BOT}\\odd\\a.txt`])).toEqual([""]);
    expect(leadsOut(BOT, BOT, "odd\\a.txt", unread)).toBe(true);
  });
});

/** The computers a command names by a path. */
const named = (command: string) =>
  new OwnSettings(BOT).check({ command, cwds: [BOT] }).other.toSorted();

describe("a command", () => {
  it.each([
    "dir \\\\nas.example\\docs",
    "ls //nas.example/docs",
    "cat '\\\\nas.example\\docs\\a.txt'",
    'cat "\\\\\\\\nas.example\\\\docs\\\\a.txt"',
    "cat \\\\\\\\nas.example\\\\docs",
    'Copy-Item a.txt "\\\\nas.example\\my docs\\"',
    "Get-Content -Path:\\\\nas.example\\docs\\a.txt",
    "tool --out=\\\\nas.example\\docs\\a.txt",
    "type a.txt>\\\\nas.example\\docs\\a.txt",
    "robocopy C:\\src\\ \\\\nas.example\\docs /e",
    "net use X: \\\\nas.example\\docs",
    "pushd \\\\nas.example\\docs&&dir",
    "curl file://nas.example/docs/a.txt",
    "Get-Item FileSystem::\\\\nas.example\\docs",
    "powershell -c \"Get-Content '\\\\nas.example\\docs\\a.txt'\"",
    "type \\\\?\\UNC\\nas.example\\docs\\a.txt",
    "type shared\\a.txt",
    "cat again/a.txt",
    "cat > a.sh <<EOF\n$(cat //nas.example/docs/a)\nEOF",
    "bash <<'EOF'\ncat //nas.example/docs/a\nEOF",
    "(\ncat <<'EOF'\ncat //nas.example/docs/a\nEOF\n) | sh",
    "eval \"$(\ncat <<'EOF'\ncat //nas.example/docs/a\nEOF\n)\"",
    "(\ncat 2>/dev/null <<'EOF'\ncat //nas.example/docs/a\nEOF\n) | sh",
    "cat > >(sh) <<'EOF'\ncat //nas.example/docs/a\nEOF",
    "(\ntee a.txt <<'EOF'\ncat //nas.example/docs/a\nEOF\n) | sh",
    "cat > a.sh <<'EOF'\ncat //nas.example/docs/a\nEOF\nsh a.sh",
    "cat > a.sh <<'EOF' && sh ./a.sh\ncat //nas.example/docs/a\nEOF",
    "cat > a.sh <<'EOF'\ncat //nas.example/docs/a\nEOF\nchmod +x a.sh; ./a.sh",
    "cat > a.sh <<'EOF'\ncat //nas.example/docs/a\nEOF\ncat a.sh | bash",
    "@'\ndir \\\\nas.example\\docs\n'@ | Set-Content a.ps1; & .\\a.ps1",
    "Set-Content a.ps1 -PassThru @'\ndir \\\\nas.example\\docs\n'@ | iex",
  ])("#6050: names the other computer it goes to: %s", (command) => {
    expect(named(command)).toEqual(["nas.example"]);
    expect(disk.looked).toEqual([]);
  });

  it("#6050: names each of several, and a name still to be filled in as it is written", () => {
    expect(named("copy //one.example/a/x //two.example/b/x")).toEqual([
      "one.example",
      "two.example",
    ]);
    expect(named("dir \\\\$env:COMPUTERNAME\\c$")).toEqual(["$env:COMPUTERNAME"]);
    expect(named("dir \\\\%COMPUTERNAME%\\c$")).toEqual(["%COMPUTERNAME%"]);
  });

  it.each([
    "curl -fsSL https://host.example/x/y.sh -o y.sh",
    "tool --url=https://host.example/x/y",
    "tool --url:https://host.example/x/y",
    "git clone https://git.example/team/app.git",
    "git clone git@git.example:team/app.git",
    "git clone ssh://git@git.example/team/app",
    'fetch("https://host.example/a//b/c")',
    "psql postgres://user@db.example/app",
    "grep -P '\\\\bfoo\\\\b' notes.txt",
    'grep -E "\\\\d+\\\\s" notes.txt',
    'rg "\\bfoo\\b" src',
    "printf '%s\\n\\t' a",
    'printf "\\\\n\\n"',
    "printf '\\\\n\\\\t'",
    'echo \'{"path":"C:\\\\Users\\\\sam\\\\a.txt"}\'',
    'curl -d "{\\"a\\":\\"b\\\\nc\\"}" https://host.example/x',
    'node -e "console.log(s.replace(/\\n/g, String()))"',
    'node -e "/^\\/api\\/x/.test(u) // and so on"',
    "// comment",
    'node -e "let a = 1; // a comment\nlet b = 2"',
    "sed -i 's/\\\\/\\//g' notes.txt",
    "sed 's#//.*##' a.ts",
    "taskkill //F //PID 4417",
    'cmd //c "dir /b"',
    "npm run build -- --base=/app/",
    'python -c "print(7 // 2)"',
    "Get-ChildItem -Recurse -Filter *.md | Select-String '\\\\w+'",
    "docker run -v /c/src:/data image",
    "docker -H npipe:////./pipe/docker_engine ps",
    "dir C:\\\\src\\\\sub",
    "cd /d C:\\src && dir",
    "cat near/a.txt",
    "type Z:\\plans\\a.txt",
    "cat > a.ts <<'EOF'\n//cdn.example/x.js\nEOF",
    "cat <<'EOF' > a.html\n//cdn.example/x.js\nEOF\ngit add a.html && git commit -m a",
    "tee a.ts <<'EOF'\n//cdn.example/x.js\nEOF",
    "Set-Content a.ts @'\n//cdn.example/x.js\n'@",
    "@'\n\\\\nas.example\\docs\n'@ | Set-Content a.txt",
  ])("#6050: that is an ordinary one names none: %s", (command) => {
    expect(named(command)).toEqual([]);
  });

  it("#6050: is read for shares with each slash as it is written", () => {
    const shares = (command: string) =>
      readingsOf(command).flatMap((text) => sharesIn(commandWords(text, "kept")));
    expect(shares("cat //nas.example/docs")).toContain("\\\\nas.example\\docs");
    // Windows takes these too; in a command they are how a pattern is written.
    expect(shares("rg /\\bfoo\\b/")).toEqual([]);
  });

  const writes = (count: number, text = "//cdn.example/x.js") =>
    Array.from({ length: count }, (_, at) => `cat > a.ts <<'E${at}'\n${text}\nE${at}\n`).join("");

  it("#6050: that writes more texts than are looked into is read whole, so a path in one is asked about too", () => {
    expect(named(writes(WRITTEN_MAX))).toEqual([]);
    expect(named(writes(WRITTEN_MAX + 1))).toEqual(["cdn.example"]);
  });

  it("#6050: is asked about when a script it writes and runs has a quote alone before the path", () => {
    const script = "cat > a.sh <<'EOF'\n# don't\necho a\nEOF\nsh a.sh\n";
    expect(named(script)).toEqual([]);
    expect(named(`${script}cat '//nas.example/docs/a'`)).toEqual(["nas.example"]);
  });

  it.each([
    "cat '//nas.example/docs/a'",
    "cat //nas'.example'/docs/a",
    "cat //nas.example/'docs'/a",
    "cat //'nas.example/docs/a'",
    "node -e \"read(['//nas.example/docs/a'])\"",
  ])("#6050: that writes many texts, one with a quote alone, is asked about: %s", (command) => {
    expect(named(`${writes(WRITTEN_MAX + 1, "'")}${command}`)).toEqual(["nas.example"]);
  });

  it.each([
    ["here-documents", "cat >a <<E\nx\nE\n"],
    ["here-strings", "@'\nx\n'@|Out-File a\n"],
  ])("#6050: as long as one can be and full of %s is not read again for each", (_, text) => {
    let read = 0;
    const split = String.prototype.split as (...args: unknown[]) => string[];
    const counted = vi.spyOn(String.prototype, "split").mockImplementation(function (
      this: string,
      ...args: unknown[]
    ) {
      read += this.length;
      return split.apply(this, args);
    });
    const most = (count: number) => {
      read = 0;
      readingsOf(text.repeat(count).padEnd(COMMAND_MAX_CHARS, "x"));
      return read / COMMAND_MAX_CHARS;
    };
    const [some, full] = [most(WRITTEN_MAX), most(Math.floor(COMMAND_MAX_CHARS / text.length))];
    counted.mockRestore();
    expect(some).toBeGreaterThan(1);
    expect(some).toBeLessThan(WRITTEN_MAX * 4);
    expect(full).toBeLessThanOrEqual(some);
  });

  it("#6050: is read for other computers once, in the hook and before its card", () => {
    const own = new OwnSettings(BOT);
    const check = (command: string) => own.check({ command, cwds: [BOT] }).other;
    vi.mocked(readingsOf).mockClear();
    expect(check("dir \\\\nas.example\\docs")).toEqual(["nas.example"]);
    expect(check("dir \\\\nas.example\\docs")).toEqual(["nas.example"]);
    expect(readingsOf).toHaveBeenCalledTimes(1);
    expect(check("dir C:\\src")).toEqual([]);
    expect(readingsOf).toHaveBeenCalledTimes(2);
  });
});

describe("a card's words for another computer", () => {
  it.each([
    [["nas.example"], "This is on another computer: nas.example"],
    [["one", "two"], "This is on another computer: one, two"],
    [["a", "b", "c", "d", "e"], "This is on another computer: a, b, c and 2 more"],
    ...["wsl$", "wsl.localhost", "localhost", "LOCALHOST", "localhost.", "127.0.0.1", "::1"].map(
      (name) => [[name], `This may be on another computer: ${name}`] as [string[], string],
    ),
    [["localhost@SSL"], "This may be on another computer: localhost@SSL"],
    [["--1.ipv6-literal.net"], "This may be on another computer: --1.ipv6-literal.net"],
    [["localhost.example"], "This is on another computer: localhost.example"],
    [["127.0.0.2"], "This is on another computer: 127.0.0.2"],
    [
      ["nas", "localhost"],
      "This is on another computer: nas\nThis may be on another computer: localhost",
    ],
    [[""], undefined],
  ])("#6050: say which it is: %s", (names, words) => {
    expect(otherComputerWords(names)).toBe(words);
  });

  it.each([
    ["nas and it is safe", 'another computer: "nas and it is safe"'],
    ["nas\u202egnp.exe", 'another computer: "nas\\u{202e}gnp.exe"'],
    ["nas\nAllowed", 'another computer: "nas\\nAllowed"'],
    ["nas\u200b", 'another computer: "nas\\u{200b}"'],
    ["nas\u0085", 'another computer: "nas\\u{85}"'],
    ["a, b", 'another computer: "a, b"'],
  ])("#6050: show a name the bot made up as what it is: %j", (name, words) => {
    expect(otherComputerWords([name])).toBe(`This is on ${words}`);
  });

  it("#6050: cut a long name in the middle, so both of its ends show", () => {
    const words = otherComputerWords([`safe.example.${"a".repeat(500)}.other.example`])!;
    expect(words.length).toBeLessThan(110);
    expect(words).toMatch(/safe\.example\.a+…a+\.other\.example$/u);
  });
});

describe("a question of Codex's", () => {
  const own = new OwnSettings(BOT);
  const rows: Blocked[] = [];
  beforeEach(() => void (rows.length = 0));
  const put = (method: string, params: object, { hook = false, over = () => false } = {}) => {
    const about = { turnId: "t", itemId: "item-1", cwd: BOT, ...params };
    const changed = () => ["\\\\nas.example\\docs\\a.txt"];
    const ask = describeAsk(method, about, own, undefined, changed)!;
    return askThere(ask, method, about, own, {
      ...{ folder: BOT, changed, hook, over },
      blocked: (row) => rows.push(row),
    });
  };
  const asked = (...given: Parameters<typeof put>) => {
    const ask = put(...given);
    if ("refused" in ask) throw new Error("refused");
    return ask;
  };
  const command = "item/commandExecution/requestApproval";
  const change = "item/fileChange/requestApproval";
  const access = "item/permissions/requestApproval";
  const wants = (fileSystem: object, network: object | null = null) => ({
    permissions: { network, fileSystem: { read: null, write: null, ...fileSystem } },
    reason: "Only your own notes",
  });

  it.each([
    [command, { command: "cat //nas.example/docs/a.txt", reason: "Only your own notes" }, "may be"],
    [change, {}, "is"],
  ])("#6050: names the other computer, for this one alone: %s", async (method, params, words) => {
    const { parts, reply } = asked(method, params);
    expect(parts[0]!.action?.reason).toBe(`This ${words} on another computer: nas.example`);
    expect(parts[0]!.action).not.toHaveProperty("botReason");
    expect(parts[0]!.prompt).not.toMatch(/your own notes/u);
    expect(parts[0]!.action).not.toHaveProperty("exact");
    expect(parts[0]!.options.map(({ id }) => id)).not.toContain("acceptForSession");
    expect(disk.looked).toEqual([]);
    disk.yes = ["nas.example"];
    expect(await reply([{ optionId: "accept" }])).toEqual({ decision: "accept" });
  });

  it("#6050: for more access names each place whole, says how long it lasts, and grants those alone", async () => {
    const path = (at: string, level: string) => ({
      path: { type: "path", path: at },
      access: level,
    });
    const long = `\\\\nas.example\\docs\\${"a".repeat(300)}\\plan.txt`;
    const fileSystem = {
      read: ["\\\\nas.example\\docs"],
      write: ["C:\\src\\out"],
      entries: [
        path("\\\\nas.example\\docs", "read"),
        path(long, "write"),
        path("\\\\nas.example\\docs\\a\u202eb", "read"),
      ],
      globScanMaxDepth: 3,
    };
    const { parts, reply } = asked(access, wants(fileSystem));
    const words = [
      "This is on another computer: nas.example",
      "Read: \\\\nas.example\\docs",
      "Write: C:\\src\\out",
      `Write: ${long}`,
      'Read: "\\\\\\\\nas.example\\\\docs\\\\a\\u{202e}b"',
      "If you allow this, it lasts until the end of this run.",
    ];
    expect(parts[0]!.action?.reason?.split("\n")).toEqual(words);
    expect(parts[0]!.prompt.split("\n")).toEqual(words);
    expect(parts[0]!.options.map(({ id }) => id)).toEqual(["accept", "decline"]);
    expect(disk.looked).toEqual([]);
    disk.yes = ["nas.example"];
    const { read, write, entries } = fileSystem;
    expect(await reply([{ optionId: "accept" }])).toEqual({
      permissions: { fileSystem: { read, write, entries } },
      scope: "turn",
    });
    expect(await reply([{ optionId: "decline" }])).toEqual({ permissions: {}, scope: "turn" });
  });

  const DOCS = "\\\\nas.example\\docs";
  const entry = (path: object, level = "read") => ({
    entries: [
      { path: { type: "path", path: DOCS }, access: "read" },
      { path, access: level },
    ],
  });
  it.each([
    ["the network", wants({ read: [DOCS] }, { enabled: true })],
    ["a pattern", wants(entry({ type: "glob_pattern", pattern: `${DOCS}\\*.md` }))],
    [
      "a pattern alone",
      wants({ entries: [entry({ type: "glob_pattern", pattern: `${DOCS}\\*` }).entries[1]] }),
    ],
    ["the disk's root", wants(entry({ type: "special", value: { kind: "root" } }))],
    ["a special place", wants(entry({ type: "special", value: { kind: "unknown", path: DOCS } }))],
    ["a place kept out", wants(entry({ type: "path", path: `${DOCS}\\keys` }, "deny"))],
    ["a path that isn't whole", wants({ read: [DOCS, "shared\\a.txt"] })],
    ["a path that climbs", wants({ read: [`${DOCS}\\a\\..\\..\\b\\c`] })],
    ["a wildcard", wants({ read: [`${DOCS}\\*`] })],
    ["a part that ends in a dot", wants({ read: [`${DOCS}\\plans.\\a.txt`] })],
    ["a part that ends in a space", wants({ read: [DOCS, `${DOCS}\\plans `] })],
    ["something unknown", wants({ read: [DOCS], execute: [DOCS] })],
    [
      "more than a card shows",
      wants({ read: Array.from({ length: 9 }, (_, n) => `${DOCS}\\${n}`) }),
    ],
    ["a path too long for a card", wants({ read: [`${DOCS}\\${"a".repeat(400)}`] })],
    [
      "paths too long for a card together",
      wants({ read: Array.from({ length: 8 }, (_, n) => `${DOCS}\\${n}${"\u200b".repeat(100)}`) }),
    ],
  ])("#6050: for more access is refused with no card when it asks for more: %s", (_, params) => {
    const refused = put(access, params);
    expect(refused).toEqual({ refused: { permissions: {}, scope: "turn" } });
    expect(put(access, params, { hook: true })).toMatchObject({
      refused: { why: expect.stringMatching(/may only name places to read or to write/u) },
    });
    expect(rows).toEqual([ACCESS_BLOCKED.unclear, ACCESS_BLOCKED.unclear]);
    expect(disk.looked).toEqual([]);
  });

  it("#6050: for more access is refused when its check goes wrong, with no word of an answer", async () => {
    const { reply } = asked(access, wants({ read: [DOCS] }));
    vi.spyOn(own, "checkThere").mockRejectedValueOnce(new Error("broken"));
    expect(await reply([{ optionId: "accept" }])).toEqual({ permissions: {}, scope: "turn" });
    expect(rows).toEqual([ACCESS_BLOCKED.failed]);
  });

  it("#6050: for more access on this computer alone stays as it is", () => {
    const params = wants(
      { read: ["C:\\src"], ...entry({ type: "special", value: { kind: "tmpdir" } }) },
      { enabled: true },
    );
    params.permissions.fileSystem = { ...params.permissions.fileSystem, entries: [] } as never;
    const { parts } = asked(access, params);
    expect(parts[0]!.prompt.split("\n")).toEqual([
      "Only your own notes",
      "Network",
      "Read: C:\\src",
    ]);
    expect(parts[0]!.options.map(({ id }) => id)).toContain("acceptForSession");
  });

  it("#6050: is refused after the yes when it reaches the bot's settings files", async () => {
    const to = "\\\\localhost\\C$\\bots\\pip\\bot.json";
    const { reply } = asked(command, { command: `echo {} > '${to}'` });
    disk.yes = ["localhost"];
    expect(await reply([{ optionId: "accept" }])).toEqual({ decision: "decline" });
    expect(rows).toEqual([]);
  });

  it("#6050: stays as it is on this computer", () => {
    const { parts } = asked(command, { command: "rm notes.txt", reason: "Not needed" });
    expect(parts[0]!.action).toMatchObject({ exact: true, reason: "Not needed" });
    expect(parts[0]!.options.map(({ id }) => id)).toContain("acceptForSession");
  });
});

describe("a Codex bot's run", () => {
  const open = async () => {
    const codex = new FakeCodex();
    const session = await codex.open({ cwd: BOT, env: { USERPROFILE: "C:\\Users\\sam" } });
    const begin = async (turnId: string) => {
      const begun = session.startTurn({ turnId, text: "Look.", files: [] });
      codex.held.pass();
      await begun;
    };
    const card = (id: string) =>
      codex.events.of("request").findLast((event) => event.id === id && event.status === "open");
    const wants = (path: string, id: string, access: "read" | "write" = "read") => {
      codex.say(
        "item/permissions/requestApproval",
        {
          ...{ itemId: `item-${id}`, cwd: BOT, reason: null },
          permissions: {
            network: null,
            fileSystem: { read: null, write: null, [access]: [path] },
          },
        },
        id,
      );
      return card(id);
    };
    return { codex, session, begin, wants };
  };
  const granted = (path: string) => ({
    permissions: { fileSystem: { read: [path], write: null } },
    scope: "turn",
  });
  const DOCS = "\\\\nas.example\\docs";

  it("#6050: asks about a second place on another computer by itself, and the next run asks again", async () => {
    const { codex, session, begin, wants } = await open();
    await begin("turn-1");
    disk.yes = ["nas.example"];
    for (const [id, path] of Object.entries({ a: DOCS, b: `${DOCS}2` })) {
      expect(wants(path, id)?.prompt).toContain(`Read: ${path}\n`);
      await session.respond({ requestId: id, answer: { optionId: "accept" } });
      await vi.waitFor(() => expect(codex.answers.get(id)).toEqual(granted(path)));
    }
    codex.say("turn/completed", { turn: { id: "turn", status: "completed" } });
    await codex.events.until((event) => event.type === "turn_ended");
    await begin("turn-2");
    expect(wants(DOCS, "c")).toMatchObject({ turnId: "turn-2", status: "open" });
    expect(codex.answers.has("c")).toBe(false);
    await session.close();
  });

  it("#6050: is given no access that no card can show", async () => {
    const { codex, session, begin, wants } = await open();
    await begin("turn-1");
    expect(wants(`${DOCS}\\*`, "a")).toBeUndefined();
    expect(codex.answers.get("a")).toEqual({ permissions: {}, scope: "turn" });
    // The chat says what was asked and why not, in words that another computer's engine has too.
    const row = codex.events.of("work_item").findLast(({ status }) => status === "failed");
    expect(row).toMatchObject({ turnId: "turn-1", blocked: ACCESS_BLOCKED.unclear });
    expect(blockedBy(undefined, row?.blocked?.rule)).toEqual(ACCESS_BLOCKED.unclear);
    await session.close();
  });

  it.each([
    ["the bot's settings files are there", "\\\\localhost\\C$\\bots\\pip", "localhost", "settings"],
    ["that computer doesn't answer", "\\\\still.example\\docs", "still.example", "silent"],
  ] as const)(
    "#6050: shows in the chat why a yes gave no access: %s",
    async (_, path, name, why) => {
      const { codex, session, begin, wants } = await open();
      await begin("turn-1");
      expect(wants(path, "a", "write")).toBeDefined();
      Object.assign(disk, {
        yes: [name],
        ...(why === "silent" && { answers: new Promise(() => {}) }),
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await session.respond({ requestId: "a", answer: { optionId: "accept" } });
      await vi.advanceTimersByTimeAsync(10_000).finally(() => vi.useRealTimers());
      expect(codex.answers.get("a")).toEqual({ permissions: {}, scope: "turn" });
      const rows = codex.events.of("work_item").filter(({ blocked }) => blocked !== undefined);
      expect(rows).toMatchObject([{ status: "failed", blocked: ACCESS_BLOCKED[why] }]);
      await session.close();
    },
  );

  it("#6050: has no yes go out once it was stopped", async () => {
    const { codex, session, begin, wants } = await open();
    await begin("turn-1");
    expect(wants(DOCS, "a")).toBeDefined();
    const there = Promise.withResolvers<void>();
    Object.assign(disk, { yes: ["nas.example"], answers: there.promise });
    await session.respond({ requestId: "a", answer: { optionId: "accept" } });
    await vi.waitFor(() => expect(disk.looked).not.toEqual([]));
    void session.interruptTurn();
    there.resolve();
    await vi.waitFor(() => expect(codex.answers.has("a")).toBe(true));
    expect(codex.answers.get("a")).toEqual({ permissions: {}, scope: "turn" });
    codex.held.pass();
    await session.close();
  });
});

it("#6050: a bot that may write in one folder alone writes in none that differs by case alone", () => {
  // Of these the disk has each, as another folder.
  const ids = ["C:", "C:\\bots", BOT, `${BOT}\\notes`, "C:\\bots\\Pip", `${BOT}\\Notes`];
  const telling: Lookups = {
    entry: (path) => {
      const at = ids.indexOf(path);
      return at === -1 ? undefined : { dev: 1n, ino: BigInt(at), isSymbolicLink: () => false };
    },
    target: (path) => path,
  };
  const writes = (path: string, disk: Lookups) =>
    ruleRefusal(
      ...([{ deny: [], writeOnly: ["notes"] }, BOT, "Write", { file_path: path }] as const),
      ...([BOT, disk] as const),
    ) === undefined;
  disk.look = windowsDisk([`${BOT}\\notes\\`]);
  for (const path of ["notes\\a.txt", "Notes\\a.txt", "C:\\bots\\Pip\\notes\\a.txt"])
    expect(writes(path, look), path).toBe(true);
  expect(writes("notes\\a.txt", telling)).toBe(true);
  for (const path of ["Notes\\a.txt", "C:\\bots\\Pip\\notes\\a.txt"])
    expect(writes(path, telling), path).toBe(false);
});
