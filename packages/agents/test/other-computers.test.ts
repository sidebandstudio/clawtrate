// A place on another computer is asked about before anything looks there. These run on any system,
// with Windows' path rules in place of its own and a made-up disk, whose look-ups fail the test as
// soon as one goes to another computer that the person hasn't said yes to.
import type * as Fs from "node:fs";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, RequestEvent } from "../src/adapter.ts";
import { Asks, OUTSIDE_FOLDER, type Setup, SKILL_COMMAND_ASKS } from "../src/claude/asks.ts";
import { askThere, describeAsk } from "../src/codex/requests.ts";
import { otherComputerWords, sharesIn, withoutWritten } from "../src/other-computers.ts";
import { leadsOut, type Lookups, near } from "../src/paths.ts";
import { ruleRefusal } from "../src/rule-check.ts";
import {
  commandWords,
  OWN_SETTINGS_REFUSAL,
  OwnSettings,
  SETTINGS_UNKNOWN,
} from "../src/settings-files.ts";
import { windowsDisk } from "./windows-disk.ts";

vi.mock("node:path", async (original) => {
  const { win32 } = (await original()) as { win32: object };
  return { ...win32, default: win32 };
});

/** The disk that `node:fs` looks at, and the computers a look-up may go to. */
const disk = vi.hoisted(() => ({
  look: undefined as unknown,
  links: {} as Record<string, string>,
  yes: [] as string[],
  looked: [] as string[],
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

  it(`#NNNN: a bot ${name} is held by a place on another computer before anything looks there`, async () => {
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

  it(`#NNNN: a bot ${name} has no new question about this computer, or a drive the person connected`, async () => {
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

  it("#NNNN: is asked about by the start of a pattern, in braces too", async () => {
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

  it("#NNNN: is asked about when the call runs there, whatever it names", async () => {
    for (const cwd of ["\\\\nas.example\\docs", `${BOT}\\shared`, `${BOT}\\shared\\deep`]) {
      expect(await ruled().hook("Bash", { command: "ls" }, cwd), cwd).toBe("ask");
      expect(await ruled().hook("Read", { file_path: "a.txt" }, cwd), cwd).toBe("ask");
      expect(await ruled().hook("Grep", { pattern: "a" }, cwd), cwd).toBe("ask");
    }
    expect(disk.looked).toEqual([]);
  });

  it("#NNNN: is refused in a skill's own command, where no card can be put", async () => {
    for (const kind of [KINDS["with rules"], KINDS["that asks before changes"]]) {
      const command = "cat //nas.example/docs/plan.txt";
      const says = await botOf(kind).hook("Bash", { command }, BOT, "PreSkillShellCommand");
      expect(says).toBe(SKILL_COMMAND_ASKS);
    }
  });

  it("#NNNN: never turns what the bot's rules or settings refuse into a question", async () => {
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
  ])("#NNNN: a yes to %s there counts for that one call", async (tool, input) => {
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
        expect(action?.reason).toBe("This is on another computer: nas.example");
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

  it("#NNNN: is asked about though a rule in Claude Code allows the call", async () => {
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

  it("#NNNN: is checked for the bot's settings files after the yes, and refused as one", async () => {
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

  it("#NNNN: that doesn't answer in time has the call refused, and holds nothing else up", async () => {
    const own = new OwnSettings(BOT);
    const what = { path: "\\\\off.example\\docs\\a.txt", cwds: [BOT] };
    const never = { look: () => new Promise<never>(() => {}), ms: 30 };
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 5);
    expect(await own.checkThere(what, ["off.example"], never)).toBe("silent");
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(1);
    expect(SETTINGS_UNKNOWN).toMatch(/didn't answer/u);
  });

  it("#NNNN: is looked at after a yes only where the card named it", async () => {
    const own = new OwnSettings(BOT);
    const looked: string[] = [];
    const reach = {
      look: async (path: string) => {
        looked.push(path);
        return { entry: undefined };
      },
      ms: 1_000,
    };
    const command = "copy //one.example/a/x.txt //two.example/b/x.txt";
    expect(await own.checkThere({ command, cwds: [BOT] }, ["one.example"], reach)).toBe("none");
    expect(looked.some((path) => path.includes("one.example"))).toBe(true);
    expect(looked.filter((path) => path.includes("two.example"))).toEqual([]);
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
  ])("#NNNN: is asked about by no path when %s", (_, folder, links, real) => {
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

  it("#NNNN: holds the bot's folder by either name when a link leads to it", () => {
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

  it("#NNNN: is not left by a link whose target can't be read, which counts as leading away", () => {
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
  ])("#NNNN: names the other computer it goes to: %s", (command) => {
    expect(named(command)).toEqual(["nas.example"]);
    expect(disk.looked).toEqual([]);
  });

  it("#NNNN: names each of several, and a name still to be filled in as it is written", () => {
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
    "Set-Content a.ts @'\n//cdn.example/x.js\n'@",
    "@'\n\\\\nas.example\\docs\n'@ | Set-Content a.txt",
  ])("#NNNN: that is an ordinary one names none: %s", (command) => {
    expect(named(command)).toEqual([]);
  });

  it("#NNNN: is read for shares with each slash as it is written", () => {
    const shares = (command: string) => sharesIn(commandWords(withoutWritten(command), "kept"));
    expect(shares("cat //nas.example/docs")).toContain("\\\\nas.example\\docs");
    // Windows takes these too; in a command they are how a pattern is written.
    expect(shares("rg /\\bfoo\\b/")).toEqual([]);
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
  ])("#NNNN: say which it is: %s", (names, words) => {
    expect(otherComputerWords(names)).toBe(words);
  });

  it.each([
    ["nas and it is safe", 'another computer: "nas and it is safe"'],
    ["nas\u202egnp.exe", 'another computer: "nas\\u{202e}gnp.exe"'],
    ["nas\nAllowed", 'another computer: "nas\\nAllowed"'],
    ["nas\u200b", 'another computer: "nas\\u{200b}"'],
    ["nas\u0085", 'another computer: "nas\\u{85}"'],
    ["a, b", 'another computer: "a, b"'],
  ])("#NNNN: show a name the bot made up as what it is: %j", (name, words) => {
    expect(otherComputerWords([name])).toBe(`This is on ${words}`);
  });

  it("#NNNN: cut a long name in the middle, so both of its ends show", () => {
    const words = otherComputerWords([`safe.example.${"a".repeat(500)}.other.example`])!;
    expect(words.length).toBeLessThan(110);
    expect(words).toMatch(/safe\.example\.a+…a+\.other\.example$/u);
  });
});

describe("a question of Codex's", () => {
  const own = new OwnSettings(BOT);
  const put = (method: string, params: object) => {
    const about = { turnId: "t", itemId: "item-1", cwd: BOT, ...params };
    const changed = () => ["\\\\nas.example\\docs\\a.txt"];
    const ask = describeAsk(method, about, own, undefined, changed)!;
    return askThere(ask, method, about, own, { folder: BOT, changed, hook: false });
  };
  const command = "item/commandExecution/requestApproval";

  it.each([
    [command, { command: "cat //nas.example/docs/a.txt", reason: "Only your own notes" }],
    ["item/fileChange/requestApproval", {}],
    [
      "item/permissions/requestApproval",
      {
        permissions: {
          network: null,
          fileSystem: { read: ["\\\\nas.example\\docs"], write: null, entries: null },
        },
      },
    ],
  ])("#NNNN: names the other computer, for this one alone: %s", async (method, params) => {
    const { parts, reply } = put(method, params);
    expect(parts[0]!.action?.reason).toBe("This is on another computer: nas.example");
    expect(parts[0]!.prompt).not.toMatch(/your own notes/u);
    expect(parts[0]!.action).not.toHaveProperty("exact");
    expect(parts[0]!.options.map(({ id }) => id)).not.toContain("acceptForSession");
    expect(disk.looked).toEqual([]);
    disk.yes = ["nas.example"];
    const yes = await reply([{ optionId: "accept" }]);
    const granted = "permissions" in params;
    expect(yes).toEqual(granted ? { ...params, scope: "turn" } : { decision: "accept" });
  });

  it("#NNNN: is refused after the yes when it reaches the bot's settings files", async () => {
    const to = "\\\\localhost\\C$\\bots\\pip\\bot.json";
    const { reply } = put(command, { command: `echo {} > '${to}'` });
    disk.yes = ["localhost"];
    expect(await reply([{ optionId: "accept" }])).toEqual({ decision: "decline" });
  });

  it("#NNNN: stays as it is on this computer", () => {
    const { parts } = put(command, { command: "rm notes.txt", reason: "Not needed" });
    expect(parts[0]!.action).toMatchObject({ exact: true, reason: "Not needed" });
    expect(parts[0]!.options.map(({ id }) => id)).toContain("acceptForSession");
  });
});

it("#NNNN: a bot that may write in one folder alone writes in none that differs by case alone", () => {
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
