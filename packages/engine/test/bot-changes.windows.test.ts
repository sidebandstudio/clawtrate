// What is found changed in the folder of a bot several people share (#3617), as a run ends and
// between its runs: its instructions, what it is allowed, its files and its links. On Windows too,
// where a path has `\` in it and a link to a folder is a junction.
import type * as fs from "node:fs";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  keepBefore,
  keepChanges,
  keepCutOff,
  keepRun,
  lookAt,
  lookBefore,
  lookKept,
} from "../src/bots/changes.ts";
import { linkBotSkills } from "../src/bots/index.ts";
import { junctionsEnded } from "../src/bots/junctions.ts";
import { keptAlways } from "../src/bots/kept-always.ts";
import { engine, instructs, KITS, ME, OWNERS, skill, THEOS } from "./changed-bots.ts";
import type { Frame } from "./socket.ts";

/**
 * Files and folders another program has open, so they can't be opened: a stand-in for Windows' refusal. Each is
 * named as the engine opens it, with this system's separators, and `refused` says that it was.
 */
const { open, once, refused, turning } = vi.hoisted(() => ({
  open: new Set<string>(),
  /** Those let go again as soon as one was refused. */
  once: new Set<string>(),
  refused: new Set<string>(),
  /** What happens at a path once it was looked up so many times more. */
  turning: new Map<string, { lookups: number; turn: () => void }>(),
}));
/** The path, let go again after the test. */
const holds = (path: string): string => {
  onTestFinished(() => void open.delete(path));
  refused.delete(path);
  return path;
};
/** What opening or looking up something another program has open ends in. */
const busy = () => {
  throw Object.assign(new Error("busy"), { code: "EBUSY" });
};
/** Waits until what is written now is given a later time than the file's: a disk's clock has steps. */
const later = async (file: string): Promise<void> => {
  const probe = join(tempDir("clock-"), "probe");
  await vi.waitFor(
    () => {
      writeFileSync(probe, "");
      expect(statSync(probe).ctimeMs).toBeGreaterThan(statSync(file).ctimeMs);
    },
    { interval: 2 },
  );
};
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  const refuses = (path: unknown) => {
    if (!open.has(String(path)) && !once.delete(String(path))) return;
    refused.add(String(path));
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  };
  const openSync: typeof fs.openSync = (path, ...rest) => {
    refuses(path);
    return original.openSync(path, ...rest);
  };
  const opendirSync: typeof fs.opendirSync = (path, ...rest) => {
    refuses(path);
    return original.opendirSync(path, ...rest);
  };
  const lstatSync = ((path: string, options?: fs.StatSyncOptions) => {
    const entry = original.lstatSync(path, options);
    const at = turning.get(path);
    if (at !== undefined && --at.lookups === 0) {
      turning.delete(path);
      at.turn();
    }
    return entry;
  }) as typeof fs.lstatSync;
  const calls = { ...original, openSync, opendirSync, lstatSync };
  return { ...calls, default: calls };
});

it("#3617: what an agent changed before a restart in the middle of its turn is kept, once", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  e.record.keepLook(turnId, lookKept(lookAt(e.record, e.botsRoot, e.otto)));
  e.write("AGENTS.md", "A line of its own.\n");
  const held = () =>
    e.db.prepare("SELECT files_before AS look FROM turns WHERE id = ?").get(turnId);
  expect(String(held()!.look)).not.toContain("A line of its own.");
  keepCutOff(e.record, e.botsRoot);
  const found = [{ what: "instructions", run: { by: { name: "kit" } } }];
  expect(await e.changes(e.me)).toMatchObject(found);
  expect(held()).toEqual({ look: null });
  // Nothing is left for the next start.
  await instructs(e, e.me, "Be brief.");
  keepCutOff(e.record, e.botsRoot);
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", by: ME }]);
});

it("#3617: what is found changed as a run ends says who started the run, if that is known, and never that they changed it", async () => {
  const e = await engine();
  const kits = e.begins(KITS);
  e.itself(kits.turnId, () => e.write("AGENTS.md", "Be kind.\n"));
  const at = expect.any(Number);
  expect(await e.changes(e.me)).toEqual([
    { what: "instructions", at, run: { by: { name: "kit" } } },
  ]);
  const { line } = e.begins(OWNERS);
  expect(line).toEqual({
    kind: "bot-changed",
    botId: e.otto,
    people: [],
    changes: [],
    since: at,
    at,
    runs: { people: ["kit"], changes: [{ what: "instructions" }], since: at, at },
  });
  // Someone else's turn of the bot ran meanwhile, so either may have written it.
  const mine = e.begins(OWNERS);
  e.itself(kits.turnId, () => e.write("SOUL.md", "Plans.\n"), [mine.turnId]);
  expect((await e.changes(e.me))[0]).toEqual({ what: "job", at, run: {} });
  expect(e.begins(OWNERS).line).toMatchObject({ runs: { people: [], unknown: true } });
});

it("#3617: instructions changed outside a bot's runs are said once in the owner's chat and on its page, with nobody's name", async () => {
  const e = await engine();
  e.write("AGENTS.md", "Be kind.\n");
  e.looks();
  expect(await e.changes(e.me)).toEqual([]);
  e.write("AGENTS.md", "Be quick.\n");
  // Its memory is its own to write.
  e.write("MEMORY.md", "- Likes tea.\n");
  e.looks();
  e.looks();
  const at = expect.any(Number);
  expect(await e.changes(e.me)).toEqual([{ what: "instructions", at, outside: true }]);
  expect(await e.changes(e.kit)).toEqual([]);
  expect(e.begins(KITS).line).toBeUndefined();
  const { taskId } = e.begins(OWNERS);
  expect(e.lines(taskId)).toEqual([
    {
      kind: "bot-changed",
      botId: e.otto,
      people: [],
      unknown: true,
      changes: [{ what: "instructions" }],
      since: at,
      at,
      outside: true,
    },
  ]);
  expect(e.begins(OWNERS).line).toBeUndefined();
  // The look keeps no text.
  expect(e.record.lastLook(e.otto)).not.toContain("Be quick.");
});

it("#3617: what changed outside a bot's runs before a save in Settings is told apart from the save, in a line of its own", async () => {
  const e = await engine();
  e.looks();
  e.write("SOUL.md", "Plans.\n");
  await instructs(e, e.kit, "Be kind.");
  expect(await e.changes(e.me)).toMatchObject([
    { what: "instructions", by: { name: "kit" } },
    { what: "job", outside: true },
  ]);
  const { taskId } = e.begins(OWNERS);
  const [kits, outside, ...more] = e.lines(taskId);
  expect(kits).toMatchObject({ people: ["kit"], changes: [{ what: "instructions" }] });
  expect(kits).not.toHaveProperty("outside");
  expect(outside).toMatchObject({ people: [], changes: [{ what: "job" }], outside: true });
  expect(more).toEqual([]);
});

it("#3617: what a run, a save or the engine itself wrote is not said to have changed outside a bot's runs", async () => {
  const e = await engine();
  const outside = async () => (await e.changes(e.me)).filter((each) => each.outside);
  e.looks();
  const { turnId } = e.begins(KITS);
  keepBefore(e.record, turnId, lookAt(e.record, e.botsRoot, e.otto));
  e.itself(turnId, () => e.write("AGENTS.md", "Be quick.\n"));
  // While a run goes, what changes is that run's to tell.
  e.write("AGENTS.md", "Be quicker.\n");
  e.looks();
  expect(await outside()).toEqual([]);
  e.itself(turnId, () => {});
  e.end(turnId);
  e.looks();
  await instructs(e, e.kit, "Be kind.");
  e.looks();
  // The engine's own work, such as bringing a bot over or moving it, starts the look again.
  e.record.keepLastLook(e.otto, null);
  e.write("AGENTS.md", "Brought over.\n");
  e.looks();
  e.db.prepare("UPDATE bots SET works_on = 'studio' WHERE id = ?").run(e.otto);
  e.write("AGENTS.md", "Moved.\n");
  e.looks();
  e.db.prepare("UPDATE bots SET works_on = NULL WHERE id = ?").run(e.otto);
  e.looks();
  expect(await outside()).toEqual([]);
});

it("#3617: a script the bot's settings run, and instructions in a folder further down, are changes of the bot too", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  const put = (path: string, text: string) => {
    mkdirSync(join(e.file(path), ".."), { recursive: true });
    e.write(path, text);
  };
  /** What the turn writing these is kept as; null for no change. */
  const kept = async (path: string, text: string) => {
    const before = JSON.stringify(await e.changes(e.me));
    e.itself(turnId, () => put(path, text));
    const now = await e.changes(e.me);
    return JSON.stringify(now) === before ? null : now[0]!.what;
  };
  for (const path of ["tools/check.sh", "tools/other.sh", "server.js", "lib/serve.py"])
    put(path, "One.\n");
  const command = '"$CLAUDE_PROJECT_DIR"/tools/check.sh --all';
  const hooks = { Stop: [{ hooks: [{ type: "command", command }] }] };
  expect(await kept(".claude/settings.json", JSON.stringify({ hooks }))).toBe("allowed");
  const servers = { tides: { command: "node", args: ["server.js"] } };
  expect(await kept(".mcp.json", JSON.stringify({ mcpServers: servers }))).toBe("allowed");
  const toml = '[mcp_servers.tides]\ncommand = "python3"\nargs = ["lib/serve.py"]\n';
  expect(await kept(".codex/config.toml", toml)).toBe("allowed");
  for (const path of ["tools/check.sh", "server.js", "lib/serve.py"])
    expect(await kept(path, "Two.\n"), path).toBe("allowed");
  for (const path of ["site/CLAUDE.md", "site/docs/AGENTS.md", "notes/CLAUDE.local.md"])
    expect(await kept(path, "Be kind.\n"), path).toBe("instructions");
  // The bot's ordinary work is neither.
  for (const path of ["tools/other.sh", "site/README.md"])
    expect(await kept(path, "Three.\n"), path).toBeNull();
});

it("#6989: a script Antigravity's hooks.json runs is found from that file's own folder", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  const put = (path: string, text: string) => {
    mkdirSync(join(e.file(path), ".."), { recursive: true });
    e.write(path, text);
  };
  /** What the turn writing these is kept as; null for no change. */
  const kept = async (path: string, text: string) => {
    const before = JSON.stringify(await e.changes(e.me));
    e.itself(turnId, () => put(path, text));
    const now = await e.changes(e.me);
    return JSON.stringify(now) === before ? null : now[0]!.what;
  };
  // Named from `.agents/`, as Antigravity runs it: `../tools/lint.sh` is the bot's `tools/lint.sh`.
  for (const path of ["tools/lint.sh", "lint.sh", "plugins/tides/tools/check.sh"])
    put(path, "One.\n");
  const hooks = (command: string) =>
    JSON.stringify({ lint: { PostToolUse: [{ hooks: [{ type: "command", command }] }] } });
  expect(await kept(".agents/hooks.json", hooks("sh ../tools/lint.sh"))).toBe("allowed");
  expect(await kept("tools/lint.sh", "Two.\n")).toBe("allowed");
  // The same word read from the bot's folder names a file Antigravity doesn't run.
  expect(await kept("lint.sh", "Two.\n")).toBeNull();
  // A plugin's hooks run from the plugin's own folder.
  expect(
    await kept(".agents/plugins/tides/hooks.json", hooks("../../../plugins/tides/tools/check.sh")),
  ).toBe("allowed");
  expect(await kept("plugins/tides/tools/check.sh", "Two.\n")).toBe("allowed");
});

it("#3617: no word of a bot's settings is kept in the record, however long it is", async () => {
  const e = await engine();
  const long = "tides-".repeat(50);
  const words = [long, "tides-short", "tools/tides-check.sh"];
  mkdirSync(e.file("tools"));
  e.write("tools/tides-check.sh", "One.\n");
  e.looks();
  const servers = { sea: { command: "node", args: ["--header", `Bearer ${words[0]}`, ...words] } };
  e.write(".mcp.json", JSON.stringify({ mcpServers: servers }));
  const look = e.looks();
  // Of these words only the script is a file.
  const scripts = [...look!.files.files.keys()].filter((path) => path.startsWith("!/"));
  expect(scripts).toHaveLength(1);
  const { turnId } = e.begins(KITS);
  keepBefore(e.record, turnId, look);
  e.itself(turnId, () => e.write("tools/tides-check.sh", "Two.\n"));
  expect(await e.changes(e.me)).toMatchObject([{ what: "allowed", run: { by: { name: "kit" } } }]);
  const tables = e.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const kept = tables.map(({ name }) =>
    JSON.stringify(e.db.prepare(`SELECT * FROM "${String(name)}"`).all()),
  );
  // The looks are among what was searched.
  expect(kept.filter((rows) => rows.includes(scripts[0]!))).toHaveLength(2);
  for (const rows of kept) expect(rows).not.toContain("tides-");
});

it("#3617: a file given to a bot counts as a change of it", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  e.itself(turnId, () => {
    mkdirSync(e.file("references"), { recursive: true });
    e.write("references/prices.txt", "Tea 2\n");
    mkdirSync(e.file("memory/tasks"), { recursive: true });
    e.write("memory/tasks/one.md", "- Only here.\n");
  });
  expect(await e.changes(e.me)).toMatchObject([{ what: "file", name: "prices.txt" }]);
  expect(await e.changes(e.me)).toHaveLength(1);
});

it("#3617: a change to anything the agent's program loads from the bot's folder is kept, each under what it is", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const { turnId } = e.begins(KITS);
  const put = (path: string, text: string) => {
    mkdirSync(join(e.file(path), ".."), { recursive: true });
    e.write(path, text);
  };
  /** What the turn changing the file at `path` is kept as. */
  const kept = async (path: string, text = "New.\n") => {
    e.itself(turnId, () => put(path, text));
    const [{ what, name, by, run, at }] = (await e.changes(e.me)) as [Frame];
    expect({ by, run }, path).toEqual({ run: { by: { name: "kit" } } });
    return [what, name, at];
  };
  const last = expect.any(Number);
  for (const path of [
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.override.md",
    ".claude/CLAUDE.md",
    ".claude/rules/house.md",
    ".claude/agents/clerk.md",
    ".claude/something-new.txt",
    ".codex/agents/clerk.toml",
    ".kiro/steering/house.md",
    ".github/copilot-instructions.md",
  ])
    expect(await kept(path), path).toEqual(["instructions", undefined, last]);
  for (const path of [
    ".mcp.json",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude/hooks/before.sh",
    ".codex/config.toml",
    ".codex/hooks.json",
    ".codex/rules/default.rules",
    ".kiro/settings/mcp.json",
    ".github/copilot/settings.json",
  ])
    expect(await kept(path), path).toEqual(["allowed", undefined, last]);
  for (const path of ["skills/invoices/totals.sh", ".claude/skills/letters/SKILL.md"])
    expect(await kept(path), path).toEqual(["skill", path.split("/").at(-2), last]);
  // What `CLAUDE.md` pulls in, and what that pulls in, counts from then on; other files don't.
  put("notes/house.md", "Be kind. See @more.md and `@code.md`.\n");
  put("notes/more.md", "More.\n");
  await kept("CLAUDE.md", "@AGENTS.md\n@notes/house.md\n");
  const count = async () => (await e.changes(e.me)).map((each) => each.at);
  const before = await count();
  e.itself(turnId, () => put("notes/code.md", "Only named.\n"));
  e.itself(turnId, () => put(".claude/worktrees/one/CLAUDE.md", "A checkout.\n"));
  expect(await count()).toEqual(before);
  expect(await kept("notes/more.md")).toEqual(["instructions", undefined, last]);
  expect(await count()).not.toEqual(before);
});

it("#3617: a link in a bot's folder is told apart by where it leads, and the engine's own links and files are no change", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const { turnId } = e.begins(KITS);
  const shown = await e.changes(e.me);
  const before = lookAt(e.record, e.botsRoot, e.otto);
  await linkBotSkills(e.botsRoot, e.otto);
  // On Windows the program that makes the links, started as the skill was added, may still work.
  // Until it ends it holds the skill's folder, which can't be removed.
  expect(await junctionsEnded(join(e.botsRoot, e.otto))).toBe(true);
  rmSync(e.file("CLAUDE.md"));
  keepChanges(e.record, e.botsRoot, before, { turnId, found: true }, 20_000);
  expect(await e.changes(e.me)).toEqual(shown);
  const elsewhere = tempDir("elsewhere-");
  e.itself(turnId, () => symlinkSync(elsewhere, e.file(".codex"), "junction"));
  expect((await e.changes(e.me))[0]).toMatchObject({
    what: "instructions",
    run: { by: { name: "kit" } },
  });
  e.itself(turnId, () => {
    rmSync(e.file("skills/invoices"), { recursive: true });
    symlinkSync(elsewhere, e.file("skills/invoices"), "junction");
  });
  expect((await e.changes(e.me))[0]).toMatchObject({ what: "skill", run: { by: { name: "kit" } } });
});

it.each(["a skill's folder can't be opened", "a skill's SKILL.md can't be looked up"])(
  "#6174: only the file a run changed is told, also when %s for a moment",
  async (how) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    // On Windows a program of the engine's still makes the skill's links after the answer.
    await junctionsEnded(join(e.botsRoot, e.otto));
    const { turnId } = e.begins(KITS);
    const told = await e.changes(e.me);
    const folder = holds(e.file("skills/invoices"));
    e.itself(turnId, () => {
      e.write(".mcp.json", "{}");
      if (how.includes("folder")) open.add(folder);
      else turning.set(join(folder, "SKILL.md"), { lookups: 1, turn: busy });
    });
    expect([refused.has(folder), turning.size]).toEqual([open.has(folder), 0]);
    const now = [expect.objectContaining({ what: "allowed" }), ...told];
    expect(await e.changes(e.me)).toEqual(now);
    // Nor once it can be looked at again.
    open.clear();
    e.itself(turnId, () => {});
    expect(await e.changes(e.me)).toEqual(now);
  },
);

it.each([
  ["a folder nobody else can open as the run begins", "before", 0],
  ["a folder nobody else can open as the run ends", "after", 0],
  ["made a link right after it was looked up first", "after", 1],
  ["made a link right before it is opened", "after", 2],
])(
  "#6174: a link the engine is making to a new skill is no change of a run: %s",
  async (_how, look, lookups) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    // On Windows a program of the engine's makes the links after the answer, each as a folder that
    // it alone has open and then makes a link. Here the test does so, in a look it chooses.
    await junctionsEnded(join(e.botsRoot, e.otto));
    const link = e.file(".claude/skills/invoices");
    const target = readlinkSync(link);
    unlinkSync(link);
    const turn = () => {
      open.delete(link);
      rmdirSync(link);
      symlinkSync(target, link, "junction");
    };
    const begins = () => {
      mkdirSync(link);
      if (lookups === 0) open.add(holds(link));
      else turning.set(link, { lookups, turn });
    };
    if (look === "before") begins();
    const { turnId } = e.begins(KITS);
    const told = await e.changes(e.me);
    e.itself(turnId, () => {
      if (look === "before") turn();
      e.write(".mcp.json", "{}");
      if (look === "after") begins();
    });
    expect([refused.has(link), turning.size]).toEqual([lookups === 0, 0]);
    expect(await e.changes(e.me)).toEqual([expect.objectContaining({ what: "allowed" }), ...told]);
  },
);

it("#6170: a file that can't be read for a moment, and is as it was, is no change of a run", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  for (const folder of ["site", "notes", "tools"]) mkdirSync(e.file(folder));
  e.write("AGENTS.md", "Be kind.\n");
  e.write("CLAUDE.local.md", "@notes/house.md\n");
  e.write("notes/house.md", "Be brief.\n");
  e.write("site/AGENTS.md", "Be quick.\n");
  e.write("tools/check.sh", "One.\n");
  const servers = { tides: { command: "node", args: ["tools/check.sh"] } };
  e.write(".mcp.json", JSON.stringify({ mcpServers: servers }));
  const { turnId } = e.begins(KITS);
  const before = await e.changes(e.me);
  for (const path of [
    "skills/invoices/SKILL.md",
    "AGENTS.md",
    // As the engine wrote it, which is none of the bot's.
    "CLAUDE.md",
    "notes/house.md",
    "site/AGENTS.md",
    "tools/check.sh",
  ]) {
    const file = holds(e.file(path));
    e.itself(turnId, () => open.add(file));
    expect(refused, path).toContain(file);
    expect(await e.changes(e.me), `${path} is held`).toEqual(before);
    e.itself(turnId, () => open.delete(file));
    expect(await e.changes(e.me), `${path} is let go`).toEqual(before);
  }
});

it("#6170: a change to a file that can't be read is told, also with its size and times as they were", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const { turnId } = e.begins(KITS);
  const at = async (what: string) => (await e.changes(e.me)).find((each) => each.what === what)?.at;
  for (const [path, what] of [
    ["AGENTS.md", "instructions"],
    ["CLAUDE.md", "instructions"],
    ["skills/invoices/SKILL.md", "skill"],
  ] as const) {
    const file = holds(e.file(path));
    const others = readFileSync(file, "utf8").replaceAll(/[a-z]/g, "x");
    for (const [how, change] of [
      ["its size", () => writeFileSync(file, `${others}More.\n`)],
      [
        "its text alone",
        () => writeFileSync(file, readFileSync(file, "utf8").replaceAll("x", "y")),
      ],
      // Windows keeps no such mode.
      ...(process.platform === "win32"
        ? []
        : [["who may run it", () => chmodSync(file, 0o755)] as const]),
    ] as const) {
      await later(file);
      const { atime, mtime } = statSync(file);
      const before = await at(what);
      e.itself(turnId, () => {
        change();
        utimesSync(file, atime, mtime);
        open.add(file);
      });
      expect(refused, path).toContain(file);
      expect(await at(what), `${path}: ${how}`).not.toBe(before);
      open.delete(file);
    }
  }
});

it("#6170: outside a bot's runs, a file that can't be read for a moment is no change, and what it holds is compared once it can be read", async () => {
  const e = await engine();
  e.write("AGENTS.md", "Be kind.\n");
  e.looks();
  const last = (path: string) => new Map(JSON.parse(e.record.lastLook(e.otto)!).files).get(path);
  // A look an earlier version kept has less of each file, and nothing of the engine's own text.
  const { files, ...kept } = JSON.parse(e.record.lastLook(e.otto)!) as {
    files: [string, { part: string; state: string }][];
  };
  const older = files
    .filter(([path]) => path !== "CLAUDE.md")
    .map(([path, { part, state }]) => [path, { part, state }]);
  expect(older).toHaveLength(files.length - 1);
  e.record.keepLastLook(e.otto, JSON.stringify({ ...kept, files: older }));
  e.looks();
  expect(await e.changes(e.me)).toEqual([]);
  for (const path of ["AGENTS.md", "CLAUDE.md"]) {
    const file = holds(e.file(path));
    const read = last(path);
    open.add(file);
    e.looks();
    expect(refused, path).toContain(file);
    expect(last(path), path).toEqual(read);
    // A run that ends while it is held keeps what was read of it too.
    const { turnId } = e.begins(KITS);
    const before = keepBefore(e.record, turnId, e.looks());
    expect(before!.files.files.get(path)).toEqual(read);
    open.delete(file);
    e.itself(turnId, () => open.add(file));
    expect(last(path), path).toEqual(read);
    e.record.keepLook(turnId, null);
    open.delete(file);
    e.looks();
    expect(await e.changes(e.me), path).toEqual([]);
  }
  // Changed while it was held, so it is told once, not again as it can be read.
  const file = e.file("AGENTS.md");
  await later(file);
  const { atime, mtime } = statSync(file);
  open.add(file);
  e.write("AGENTS.md", "Be calm.\n");
  utimesSync(file, atime, mtime);
  e.looks();
  const told = await e.changes(e.me);
  expect(told).toMatchObject([{ what: "instructions", outside: true }]);
  open.delete(file);
  e.looks();
  expect(await e.changes(e.me)).toEqual(told);
});

it("#6170: instructions deleted down to the engine's own CLAUDE.md show as removed, whether in a run or outside one", async () => {
  const e = await engine();
  const { turnId } = e.begins(KITS);
  e.itself(turnId, () => rmSync(e.file("AGENTS.md")));
  const at = expect.any(Number);
  const removed = { what: "instructions", at, removed: true };
  const run = { by: { name: "kit" } };
  expect(await e.changes(e.me)).toEqual([{ ...removed, run }]);
  e.write("AGENTS.md", "Be kind.\n");
  e.looks();
  rmSync(e.file("AGENTS.md"));
  e.looks();
  const told = await e.changes(e.me);
  expect(told[0]).toEqual({ ...removed, outside: true });
  // A folder with nothing else in it tells nothing: all of the bot may be on its way elsewhere.
  for (const file of ["SOUL.md", "MEMORY.md"]) rmSync(e.file(file));
  e.looks();
  expect(readFileSync(e.file("CLAUDE.md"), "utf8")).not.toBe("");
  expect(await e.changes(e.me)).toEqual(told);
});

it.each([
  ["as the run ends", false],
  ["right after the save", true],
])(
  "#6174: what someone saves during another person's run is theirs alone when it can't be read %s",
  async (_when, atSave) => {
    const e = await engine();
    e.write("AGENTS.md", "Be brief.\n");
    e.looks();
    const file = holds(e.file("AGENTS.md"));
    const run = e.runs(THEOS);
    e.saves(
      KITS,
      () => e.write("AGENTS.md", "Be kind.\n"),
      atSave ? () => open.add(file) : undefined,
    );
    if (atSave) open.delete(file);
    else open.add(file);
    run.ends();
    const told = await e.changes(e.me);
    expect(told).toEqual([{ what: "instructions", by: { name: "kit" }, at: expect.any(Number) }]);
    // Nor once it can be read, as another run begins and ends.
    open.delete(file);
    e.runs(THEOS).ends();
    expect(await e.changes(e.me)).toEqual(told);
    // What a run changes after a save is still found in it.
    const next = e.runs(THEOS);
    e.saves(KITS, () => e.write("AGENTS.md", "Be calm.\n"));
    e.write("AGENTS.md", "Be loud.\n");
    next.ends();
    expect((await e.changes(e.me))[0]).toMatchObject({ run: { by: { name: "theo" } } });
  },
);

it("#6174: what CLAUDE.md or a settings file names is no change while that file can't be read, and a change of it is told once it can", async () => {
  const e = await engine();
  for (const folder of ["notes", "tools"]) mkdirSync(e.file(folder));
  e.write("CLAUDE.md", "@notes/house.md\n");
  e.write("notes/house.md", "Be brief.\n");
  e.write("tools/check.sh", "One.\n");
  const servers = { tides: { command: "node", args: ["tools/check.sh"] } };
  e.write(".mcp.json", JSON.stringify({ mcpServers: servers }));
  e.looks();
  for (const [names, named, what] of [
    ["CLAUDE.md", "notes/house.md", "instructions"],
    [".mcp.json", "tools/check.sh", "allowed"],
  ] as const) {
    const file = holds(e.file(names));
    const before = await e.changes(e.me);
    // As a run ends, as one begins, and outside them.
    const run = e.runs(KITS);
    open.add(file);
    run.ends();
    e.runs(KITS).ends();
    e.looks();
    expect(await e.changes(e.me), `${names} is held`).toEqual(before);
    open.delete(file);
    e.looks();
    expect(await e.changes(e.me), `${names} is let go`).toEqual(before);

    const changing = e.runs(KITS);
    e.write(named, "Other.\n");
    open.add(file);
    changing.ends();
    open.delete(file);
    e.looks();
    const told = await e.changes(e.me);
    expect(told, named).toHaveLength(before.length + 1);
    expect(told[0], named).toMatchObject({ what, run: { by: { name: "kit" } } });
    e.runs(THEOS).ends();
    expect(await e.changes(e.me), named).toEqual(told);
  }
});

it("#6174: a folder that can't be opened for a moment is no change, and what a run changed in it is told once it can be, as that run's", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  for (const folder of ["memory", "references", ".claude/commands", "site"])
    mkdirSync(e.file(folder), { recursive: true });
  e.write("memory/tides.md", "High at noon.\n");
  e.write("references/map.txt", "North.\n");
  e.write(".claude/commands/go.md", "Go.\n");
  e.write("site/AGENTS.md", "Be quick.\n");
  e.looks();
  const all = [
    ["skills", "skills/invoices/SKILL.md", "skill"],
    ["skills/invoices", "skills/invoices/SKILL.md", "skill"],
    ["memory", "memory/tides.md", "memory"],
    ["references", "references/map.txt", "file"],
    [".claude", ".claude/commands/go.md", "instructions"],
    ["site", "site/AGENTS.md", "instructions"],
  ] as const;
  const before = await e.changes(e.me);
  for (const [name] of all) {
    const folder = holds(e.file(name));
    const run = e.runs(KITS);
    open.add(folder);
    run.ends();
    // One that begins while it is held, and ends once it isn't.
    const next = e.runs(THEOS);
    open.delete(folder);
    next.ends();
    e.looks();
    expect(await e.changes(e.me), name).toEqual(before);
  }
  for (const [name, inside, what] of all) {
    const folder = holds(e.file(name));
    const run = e.runs(KITS);
    writeFileSync(e.file(inside), `Changed under ${name}.\n`);
    open.add(folder);
    run.ends();
    open.delete(folder);
    e.looks();
    const told = (await e.changes(e.me)).filter((each) => each.what === what);
    expect(told[0], name).toMatchObject({ what, run: { by: { name: "kit" } } });
    const at = (await e.changes(e.me)).map((each) => each.at);
    e.runs(THEOS).ends();
    e.looks();
    expect(
      (await e.changes(e.me)).map((each) => each.at),
      name,
    ).toEqual(at);
  }
  // Changed by a run that began while it couldn't be opened, also when the look before it couldn't
  // open it either.
  for (const [from, name, looks] of [
    [THEOS, "theo", 0],
    [KITS, "kit", 2],
  ] as const) {
    const folder = holds(e.file("skills"));
    open.add(folder);
    for (let look = 0; look < looks; look++) e.looks();
    const run = e.runs(from);
    open.delete(folder);
    e.write("skills/invoices/SKILL.md", `By a run of ${name}.\n`);
    run.ends();
    expect((await e.changes(e.me))[0]).toMatchObject({ what: "skill", run: { by: { name } } });
  }
});

it("#6174: a skill saved while the skills can't be opened is its saver's, once, and none of a run that goes on", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const run = e.runs(THEOS);
  const before = await e.changes(e.me);
  const folder = holds(e.file("skills"));
  const add = () => {
    mkdirSync(e.file("skills/tides"));
    e.write("skills/tides/SKILL.md", "When to sail.\n");
  };
  e.saves(KITS, add, () => open.add(folder), { added: "tides" });
  run.ends();
  const told = await e.changes(e.me);
  expect(told).toHaveLength(before.length + 1);
  expect(told[0]).toMatchObject({ what: "skill", name: "tides", by: { name: "kit" } });
  open.delete(folder);
  e.runs(THEOS).ends();
  e.looks();
  expect(await e.changes(e.me)).toEqual(told);
});

it("#6174: what a run changes in a folder that can't be opened isn't taken for someone's save of something else", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  e.write("AGENTS.md", "Be brief.\n");
  mkdirSync(e.file("references"));
  e.looks();
  const [skills, given] = [holds(e.file("skills")), holds(e.file("references"))];
  const run = e.runs(THEOS);
  e.saves(
    KITS,
    () => e.write("AGENTS.md", "Be kind.\n"),
    () => open.add(skills),
  );
  // A file Kit gives it is Kit's, though it is seen only once the folder opens.
  const map = "references/map.txt";
  e.saves(
    KITS,
    () => e.write(map, "North.\n"),
    () => open.add(given),
    { wrote: map },
  );
  writeFileSync(e.file("skills/invoices/SKILL.md"), "By the run.\n");
  run.ends();
  open.clear();
  e.looks();
  const told = await e.changes(e.me);
  const of = (what: string) => told.filter((each) => each.what === what);
  expect(of("instructions")).toMatchObject([{ by: { name: "kit" } }]);
  expect(of("file")).toMatchObject([{ name: "map.txt", by: { name: "kit" } }]);
  expect(of("skill")[0]).toMatchObject({ name: "invoices", run: { by: { name: "theo" } } });
  expect(told.some((each) => each.what === "skill" && (each.by as Frame)?.name === "kit")).toBe(
    false,
  );
});

it.each([
  ["skills/invoices", { what: "skill", name: "invoices" }],
  [".claude/commands", { what: "instructions" }],
])(
  "#6174: a folder that stays shut for more than a minute (%s) is told as a change once, if it isn't as it was",
  async (name, part) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    mkdirSync(e.file(".claude/commands"), { recursive: true });
    e.write(".claude/commands/go.md", "Go.\n");
    e.looks();
    const before = await e.changes(e.me);
    const folder = holds(e.file(name));
    const run = e.runs(KITS);
    await later(folder);
    writeFileSync(join(folder, "more.md"), "More.\n");
    open.add(folder);
    run.ends();
    e.looks();
    expect(await e.changes(e.me)).toEqual(before);
    e.later(61_000);
    e.looks();
    const told = await e.changes(e.me);
    expect(told[0]).toMatchObject({ ...part, run: { by: { name: "kit" } } });
    expect(told[0]).not.toHaveProperty("removed");
    e.later(61_000);
    e.looks();
    open.delete(folder);
    e.looks();
    e.runs(THEOS).ends();
    expect(await e.changes(e.me)).toEqual(told);
  },
);

it("#6174: what a run that a restart cut off changed in a folder that can't be opened is told once it can be", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const folder = holds(e.file("skills"));
  const before = await e.changes(e.me);
  const { turnId } = e.runs(KITS);
  writeFileSync(e.file("skills/invoices/SKILL.md"), "By Kit's run.\n");
  open.add(folder);
  keepCutOff(e.record, e.botsRoot);
  e.end(turnId);
  expect(await e.changes(e.me)).toEqual(before);
  // The next start, with the folder open again.
  open.delete(folder);
  keepCutOff(e.record, e.botsRoot);
  e.looks();
  const told = await e.changes(e.me);
  expect(told[0]).toMatchObject({ what: "skill", run: { by: { name: "kit" } } });
  e.runs(THEOS).ends();
  expect(await e.changes(e.me)).toEqual(told);
});

it("#6174: what a run changed in a folder that couldn't be opened as someone's save began stays that run's, and what the save wrote is its saver's", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  e.write("AGENTS.md", "Be brief.\n");
  mkdirSync(e.file("references"));
  e.looks();
  const run = e.runs(THEOS);
  e.write("skills/invoices/SKILL.md", "By Theo's run.\n");
  const folders = [holds(e.file("skills")), holds(e.file("references"))];
  const map = "references/map.txt";
  for (const [wrote, text] of [
    ["AGENTS.md", "Be kind.\n"],
    [map, "North.\n"],
  ] as const) {
    for (const folder of folders) open.add(folder);
    const save = () => {
      open.clear();
      e.write(wrote, text);
    };
    e.saves(KITS, save, undefined, { wrote });
  }
  const of = async (what: string) => (await e.changes(e.me)).filter((each) => each.what === what);
  expect(await of("skill")).toMatchObject([{ by: ME }]);
  expect(await of("instructions")).toMatchObject([{ by: { name: "kit" } }]);
  expect(await of("file")).toMatchObject([{ name: "map.txt", by: { name: "kit" } }]);
  run.ends();
  expect((await of("skill"))[0]).toMatchObject({
    name: "invoices",
    run: { by: { name: "theo" } },
  });
  e.looks();
  e.runs(KITS).ends();
  expect((await of("skill"))[0]).toMatchObject({ run: { by: { name: "theo" } } });
  expect(await of("file")).toMatchObject([{ name: "map.txt", by: { name: "kit" } }]);
});

it("#6174: what was changed by hand in a folder that couldn't be opened as a save began is told as outside the bot's runs", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  mkdirSync(e.file(".claude/commands"), { recursive: true });
  e.write(".claude/commands/go.md", "Go.\n");
  e.looks();
  const before = await e.changes(e.me);
  const folders = [holds(e.file("skills")), holds(e.file(".claude"))];
  e.write("skills/invoices/SKILL.md", "By hand.\n");
  e.write(".claude/commands/go.md", "By hand.\n");
  for (const folder of folders) open.add(folder);
  const save = () => {
    open.clear();
    e.write("SOUL.md", "Helps with bills.\n");
  };
  e.saves(KITS, save, undefined, { wrote: "SOUL.md" });
  const told = await e.changes(e.me);
  expect(told).toHaveLength(before.length + 1);
  expect(told[0]).toMatchObject({ what: "job", by: { name: "kit" } });
  e.runs(THEOS).ends();
  const later = await e.changes(e.me);
  expect(later[0]).toMatchObject({ what: "instructions", outside: true });
  expect(later.filter((each) => each.what === "skill")).toEqual(
    before.filter((each) => each.what === "skill"),
  );
});

it("#6174: what a bot's own tool wrote to is all that is its turn's of a folder that couldn't be opened as it began", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const run = e.runs(THEOS);
  e.write("skills/invoices/SKILL.md", "By Theo's run.\n");
  const folder = holds(e.file("skills"));
  open.add(folder);
  const before = lookBefore(e.record, e.botsRoot, e.otto);
  open.delete(folder);
  e.write("MEMORY.md", "Bills are due on the 1st.\n");
  keepChanges(e.record, e.botsRoot, before, { turnId: e.begins(KITS).turnId });
  const made = await e.changes(e.me);
  expect(made[0]).toMatchObject({ what: "memory", by: { name: "kit" } });
  expect(made.filter((each) => each.what === "skill")).toMatchObject([{ by: ME }]);
  run.ends();
  expect((await e.changes(e.me)).find((each) => each.what === "skill")).toMatchObject({
    run: { by: { name: "theo" } },
  });
});

it.each([
  ["stays shut for more than a minute", true],
  ["opens again", false],
])(
  "#6174: a folder that had changed before a run began and %s is told as changed outside the runs, once",
  async (_how, shut) => {
    const e = await engine();
    mkdirSync(e.file(".claude/commands"), { recursive: true });
    e.write(".claude/commands/go.md", "Go.\n");
    e.looks();
    await skill(e, e.me, "invoices");
    const folders = [holds(e.file(".claude/commands")), holds(e.file("skills/invoices"))];
    for (const folder of folders) {
      await later(folder);
      writeFileSync(join(folder, "more.md"), "More.\n");
      open.add(folder);
    }
    const run = e.runs(THEOS);
    if (!shut) open.clear();
    run.ends();
    e.later(61_000);
    e.looks();
    const outside = (await e.changes(e.me)).find(({ what }) => what === "instructions");
    expect(outside).toMatchObject({ outside: true });
    e.runs(THEOS).ends();
    e.later(61_000);
    open.clear();
    e.looks();
    const told = await e.changes(e.me);
    expect(told).toHaveLength(2);
    expect(told).toContainEqual(outside);
    // A skill changed by hand is found in the run, which may have changed it as well.
    expect(told.find(({ what }) => what === "skill")).toMatchObject({
      run: { by: { name: "theo" } },
    });
    e.runs(KITS).ends();
    expect(await e.changes(e.me)).toEqual(told);
  },
);

it.each([
  ["skills/invoices", "skills/invoices/SKILL.md", { what: "skill", name: "invoices" }],
  ["memory", "memory/house.md", { what: "memory" }],
  ["references", "references/prices.md", { what: "file", name: "prices.md" }],
])(
  "#6174: what a run changes in %s is that run's, also when the folder had changed before it began and was shut then",
  async (name, file, part) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    mkdirSync(e.file(name), { recursive: true });
    e.write(file, "Before.\n");
    e.looks();
    const folder = holds(e.file(name));
    await later(folder);
    // Something that is no part of what the bot goes by moves the folder's times and no more.
    mkdirSync(join(folder, "empty"));
    open.add(folder);
    const run = e.runs(THEOS);
    open.clear();
    e.write(file, "By the run.\n");
    run.ends();
    expect((await e.changes(e.me))[0]).toMatchObject({ ...part, run: { by: { name: "theo" } } });
  },
);

it("#6174: instructions changed by hand in a folder that was shut as other instructions were saved are told as outside the runs", async () => {
  const e = await engine();
  mkdirSync(e.file(".claude/commands"), { recursive: true });
  e.write(".claude/commands/go.md", "Go.\n");
  e.looks();
  const folder = holds(e.file(".claude"));
  e.write(".claude/commands/go.md", "By hand.\n");
  open.add(folder);
  const save = () => {
    open.clear();
    e.write("AGENTS.md", "Be kind.\n");
  };
  e.saves(KITS, save, undefined, { wrote: "AGENTS.md" });
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", by: { name: "kit" } }]);
  e.runs(THEOS).ends();
  expect(await e.changes(e.me)).toMatchObject([{ what: "instructions", outside: true }]);
});

/** Each kept change of `what`, oldest first: who it is from, and how it was found. */
const rowsOf = ({ db }: Awaited<ReturnType<typeof engine>>, what: string) =>
  db
    .prepare("SELECT person_id AS person, found FROM bot_changes WHERE what = ? ORDER BY sequence")
    .all(what)
    .map(({ person, found }) => [person, ["made", "found in a run", "outside"][Number(found)]]);

it("#6174: what a run changes is told beside an older change by hand of the same part, in a folder that was shut as it began", async () => {
  const e = await engine();
  mkdirSync(e.file(".claude/commands"), { recursive: true });
  e.write(".claude/commands/go.md", "Go.\n");
  e.looks();
  const folder = holds(e.file(".claude/commands"));
  await later(folder);
  writeFileSync(join(folder, "more.md"), "By hand.\n");
  open.add(folder);
  const run = e.runs(THEOS);
  open.clear();
  e.write("AGENTS.md", "By the run.\n");
  run.ends();
  expect(rowsOf(e, "instructions")).toEqual([
    ["", "outside"],
    ["theo", "found in a run"],
  ]);
});

it("#6174: what a run changes is told beside someone's save of the same skill, whose folder was shut right after", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  e.looks();
  const run = e.runs(THEOS);
  const folder = holds(e.file("skills/invoices"));
  const wrote = "skills/invoices/SKILL.md";
  const save = () => e.write(wrote, "By Kit.\n");
  e.saves(KITS, save, () => open.add(folder), { wrote });
  open.clear();
  e.write("skills/invoices/other.md", "By the run.\n");
  run.ends();
  expect(rowsOf(e, "skill").slice(1)).toEqual([
    ["kit", "made"],
    ["theo", "found in a run"],
  ]);
});

it("#6174: what the later of two runs changed isn't told as the earlier one's, when each ended with the folder shut", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  mkdirSync(e.file("memory"));
  e.write("memory/house.md", "Before.\n");
  e.looks();
  const [folder, memory] = [holds(e.file("skills/invoices")), holds(e.file("memory"))];
  const first = e.runs(THEOS);
  open.add(folder);
  first.ends();
  const second = e.runs(KITS);
  open.clear();
  e.write("skills/invoices/SKILL.md", "By Kit's run.\n");
  // One place more than the first one waits for.
  open.add(folder).add(memory);
  second.ends();
  open.clear();
  e.looks();
  const [told] = await e.changes(e.me);
  expect(told).toMatchObject({ what: "skill", run: {} });
  expect(told!.run).not.toHaveProperty("by");
});

it("#6174: an Always allow the owner takes away during someone's run is the owner's change, also when its folder was shut as they did", async () => {
  const e = await engine();
  e.db.prepare("UPDATE bots SET kept_always_json = ?").run('["claude"]');
  mkdirSync(e.file(".claude"));
  const allow = ["Bash(ls)", "Bash(date)"];
  e.write(".claude/settings.local.json", JSON.stringify({ permissions: { allow } }));
  e.looks();
  const run = e.runs(THEOS);
  const { hash } = keptAlways(join(e.botsRoot, e.otto))!;
  // Shut for the look before the save, and for no other.
  once.add(holds(e.file(".claude")));
  await e.ask(e.me, "call", "bot.kept-always.remove", { index: 1, hash });
  expect(once.size).toBe(0);
  run.ends();
  expect(await e.changes(e.me)).toMatchObject([{ what: "allowed", by: ME }]);
});

it("#6174: what a run changes in the instructions of a folder further down, that was shut as it began and was never looked at, is found in it", async () => {
  const e = await engine();
  mkdirSync(e.file("projects/x"), { recursive: true });
  e.write("projects/x/AGENTS.md", "Before.\n");
  e.record.keepLastLook(e.otto, null);
  const folder = holds(e.file("projects/x"));
  open.add(folder);
  const run = e.runs(THEOS);
  expect(refused).toContain(folder);
  open.clear();
  e.write("projects/x/AGENTS.md", "By the run.\n");
  run.ends();
  expect(rowsOf(e, "instructions")).toEqual([["theo", "found in a run"]]);
  e.looks();
  e.runs(KITS).ends();
  expect(rowsOf(e, "instructions")).toEqual([["theo", "found in a run"]]);
});

/** `peer` asks for a save that is refused, as what it was made from isn't what is there now. */
const isRefused = async (
  { otto }: Awaited<ReturnType<typeof engine>>,
  peer: Awaited<ReturnType<typeof engine>>["me"],
  kind: string,
  payload: Frame,
) => {
  peer.send({ t: "call", id: "refused", kind, payload: { botId: otto, ...payload } });
  let answer = await peer.next();
  while (answer.id !== "refused") answer = await peer.next();
  expect(answer).toMatchObject({ ok: false });
};

it("#6174: only a save that went through is told as that person's change: an Always allow a run added is found in it, when the owner's removal was refused", async () => {
  const e = await engine();
  e.db.prepare("UPDATE bots SET kept_always_json = ?").run('["claude"]');
  mkdirSync(e.file(".claude"));
  const allows = (...allow: string[]) =>
    e.write(".claude/settings.local.json", JSON.stringify({ permissions: { allow } }));
  allows("Bash(ls)");
  e.looks();
  const { hash } = keptAlways(join(e.botsRoot, e.otto))!;
  const run = e.runs(THEOS);
  allows("Bash(ls)", "Bash(date)");
  // Shut for the look before the save, and for no other.
  once.add(holds(e.file(".claude")));
  await isRefused(e, e.me, "bot.kept-always.remove", { index: 0, hash });
  expect(once.size).toBe(0);
  run.ends();
  expect(rowsOf(e, "allowed")).toEqual([["theo", "found in a run"]]);
});

it.each([
  { known: "known", changes: false },
  { known: "known", changes: true },
  { known: "not known", changes: false },
  { known: "not known", changes: true },
])(
  "#6174: a refused save of a skill in a shut folder is no change of that person's, with the folder $known before and a run that changes it: $changes",
  async ({ known, changes }) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    e.looks();
    const before = rowsOf(e, "skill");
    if (known !== "known") e.record.keepLastLook(e.otto, null);
    const name = "skills/invoices/SKILL.md";
    const folder = holds(e.file("skills/invoices"));
    open.add(folder);
    const run = changes ? e.runs(THEOS) : undefined;
    await isRefused(e, e.kit, "bot.file.write", { name, text: "Kit's.\n", hash: "0".repeat(64) });
    open.clear();
    if (changes) e.write(name, "By the run.\n");
    run?.ends();
    e.looks();
    const found = changes ? [["theo", "found in a run"]] : [];
    expect(rowsOf(e, "skill")).toEqual([...before, ...found]);
  },
);

it.each(["was told as changed already", "was never looked at"])(
  "#6174: what a run changes in a folder that was shut as it began and %s is found in it",
  async (how) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    const folder = holds(e.file("skills/invoices"));
    if (how.startsWith("was told")) {
      e.looks();
      const run = e.runs(KITS);
      await later(folder);
      writeFileSync(join(folder, "more.md"), "More.\n");
      open.add(folder);
      run.ends();
      e.later(61_000);
      e.looks();
      expect((await e.changes(e.me))[0]).toMatchObject({ run: { by: { name: "kit" } } });
    } else {
      e.record.keepLastLook(e.otto, null);
      open.add(folder);
    }
    const run = e.runs(THEOS);
    open.clear();
    e.write("skills/invoices/SKILL.md", "By Theo's run.\n");
    run.ends();
    expect((await e.changes(e.me))[0]).toMatchObject({
      what: "skill",
      run: { by: { name: "theo" } },
    });
  },
);

/** How often a change of the bot's instructions was told. */
const timesTold = ({ db }: Awaited<ReturnType<typeof engine>>) =>
  db
    .prepare("SELECT payload_json AS payload FROM events WHERE kind = 'bot.changed'")
    .all()
    .filter(({ payload }) => String(payload).includes('"instructions"')).length;

it("#6174: what a run changes is told beside someone's save that was told late, also when another run began meanwhile", async () => {
  const e = await engine();
  mkdirSync(e.file(".claude/commands"), { recursive: true });
  e.write(".claude/commands/go.md", "Go.\n");
  e.looks();
  const run = e.runs(THEOS);
  const folder = holds(e.file(".claude/commands"));
  const wrote = ".claude/commands/go.md";
  const save = () => e.write(wrote, "By Kit.\n");
  e.saves(KITS, save, () => open.add(folder), { wrote });
  e.write("AGENTS.md", "By Theo's run.\n");
  const other = e.runs(KITS);
  open.clear();
  run.ends([other.turnId]);
  other.ends([run.turnId]);
  // Either run may have written it, so nobody is named for it.
  expect(rowsOf(e, "instructions")).toEqual([
    ["kit", "made"],
    ["", "found in a run"],
  ]);
});

it("#6174: a run's change that was told already isn't told again after someone's save that was told late", async () => {
  const e = await engine();
  mkdirSync(e.file(".claude/commands"), { recursive: true });
  e.write(".claude/commands/go.md", "Go.\n");
  e.looks();
  const run = e.runs(THEOS);
  const other = e.runs(KITS);
  e.write("AGENTS.md", "By one of them.\n");
  other.ends([run.turnId]);
  expect(timesTold(e)).toBe(1);
  const folder = holds(e.file(".claude/commands"));
  // A new file that comes before the others there.
  const wrote = ".claude/commands/a.md";
  const save = () => e.write(wrote, "By Kit.\n");
  e.saves(KITS, save, () => open.add(folder), { wrote });
  open.clear();
  run.ends([other.turnId]);
  expect(rowsOf(e, "instructions")).toEqual([
    ["", "found in a run"],
    ["kit", "made"],
  ]);
  expect(timesTold(e)).toBe(2);
});

it.each(["as it began", "as it began and right after"])(
  "#6174: what someone saves during another's run is theirs, in a folder nothing was known of that was shut %s",
  async (how) => {
    const e = await engine();
    mkdirSync(e.file(".claude/commands"), { recursive: true });
    e.write(".claude/commands/go.md", "Go.\n");
    const folder = holds(e.file(".claude/commands"));
    e.record.keepLastLook(e.otto, null);
    open.add(folder);
    const run = e.runs(THEOS);
    const wrote = ".claude/commands/go.md";
    const save = () => {
      open.clear();
      e.write(wrote, "By Kit.\n");
    };
    const shut = how.endsWith("after") ? () => void open.add(folder) : undefined;
    e.saves(KITS, save, shut, { wrote });
    open.clear();
    run.ends();
    expect(rowsOf(e, "instructions")).toEqual([["kit", "made"]]);
  },
);

it("#6174: however many runs end while a folder can't be opened, what waits stays small, and nobody is named for it", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  const folder = holds(e.file("skills"));
  open.add(folder);
  const waits = () => JSON.parse(e.record.lateLooks(e.otto)!) as { by: { beside: string[] } }[];
  const run = (from: typeof KITS) => {
    e.runs(from).ends();
    e.later(61_000);
  };
  for (let runs = 0; runs < 4; runs++) run(KITS);
  expect(waits()).toMatchObject([{ by: { beside: [] } }]);
  for (let runs = 0; runs < 4; runs++) run(runs % 2 === 0 ? THEOS : KITS);
  expect(waits()).toHaveLength(1);
  expect(waits()[0]!.by.beside).toHaveLength(1);
  open.delete(folder);
  e.write("skills/invoices/SKILL.md", "At last.\n");
  e.looks();
  const [told] = await e.changes(e.me);
  expect(told).toMatchObject({ what: "skill", run: {} });
  expect(told!.run).not.toHaveProperty("by");
});

/** A bot with two files of instructions: Settings saves `AGENTS.md`, and a run may write either. */
const withInstructions = async () => {
  const e = await engine();
  e.write("CLAUDE.md", "Before.\n");
  e.write("AGENTS.md", "Before.\n");
  e.looks();
  const owner = String(e.db.prepare("SELECT connected_by AS id FROM connections").get()!.id);
  return { ...e, owner };
};

it.each(["ends", "is cut off by a restart"])(
  "#8819: what a run wrote and what someone else saved before the run %s are each shown once, with whose run and whose save it was",
  async (how) => {
    const e = await withInstructions();
    const run = e.runs(THEOS);
    e.write("CLAUDE.md", "By the run.\n");
    await instructs(e, e.kit, "By Kit.\n");
    if (how === "ends") run.ends();
    else {
      keepCutOff(e.record, e.botsRoot);
      keepCutOff(e.record, e.botsRoot);
      e.end(run.turnId);
    }
    e.looks();
    expect(rowsOf(e, "instructions")).toEqual([
      ["kit", "made"],
      ["theo", "found in a run"],
    ]);
    expect(timesTold(e)).toBe(2);
    const { line, taskId, turnId } = e.begins(OWNERS);
    const changes = [{ what: "instructions" }];
    expect(line).toMatchObject({ people: ["kit"], changes, runs: { people: ["theo"], changes } });
    e.end(turnId);
    e.begins(OWNERS, taskId);
    expect(e.lines(taskId)).toHaveLength(1);
    // Only the owner is shown them.
    expect(await e.changes(e.kit)).toEqual([]);
  },
);

it.each([
  {
    run: "before",
    told: [
      ["theo", "found in a run"],
      ["kit", "made"],
    ],
  },
  {
    run: "after",
    told: [
      ["kit", "made"],
      ["theo", "found in a run"],
    ],
  },
  {
    run: "before and after",
    told: [
      ["kit", "made"],
      ["theo", "found in a run"],
    ],
  },
])(
  "#8819: a run that writes the same file $run someone's save of it has its change shown beside the save",
  async ({ run: when, told }) => {
    const e = await withInstructions();
    const run = e.runs(THEOS);
    if (when.startsWith("before")) e.write("AGENTS.md", "By the run.\n");
    await instructs(e, e.kit, "By Kit.\n");
    if (when.endsWith("after")) e.write("AGENTS.md", "By the run again.\n");
    run.ends();
    e.looks();
    expect(rowsOf(e, "instructions")).toEqual(told);
    expect(timesTold(e)).toBe(when === "before and after" ? 3 : 2);
  },
);

it("#8819: two people's saves during another's run are each shown once with who saved, beside what the run wrote", async () => {
  const e = await withInstructions();
  const run = e.runs(THEOS);
  e.write("CLAUDE.md", "By the run.\n");
  await instructs(e, e.kit, "By Kit.\n");
  await instructs(e, e.me, "By the owner.\n");
  run.ends();
  e.looks();
  expect(rowsOf(e, "instructions")).toEqual([
    ["kit", "made"],
    [e.owner, "made"],
    ["theo", "found in a run"],
  ]);
  expect(timesTold(e)).toBe(3);
});

it.each([
  { file: "another file", began: "before", ended: "ended" },
  { file: "another file", began: "before", ended: "were cut off by a restart" },
  { file: "the same file", began: "before", ended: "ended" },
  { file: "the same file", began: "after", ended: "ended" },
])(
  "#8819: with two people's runs that $ended, one begun $began the write, and a save of $file, a run is named only when no other can have made it",
  async ({ file, began, ended }) => {
    const e = await withInstructions();
    const run = e.runs(THEOS);
    const early = began === "before" ? e.runs(KITS) : undefined;
    e.write(file === "the same file" ? "AGENTS.md" : "CLAUDE.md", "By one of them.\n");
    const other = early ?? e.runs(KITS);
    await instructs(e, e.me, "By the owner.\n");
    if (ended === "ended") {
      other.ends([run.turnId]);
      run.ends([other.turnId]);
    } else keepCutOff(e.record, e.botsRoot);
    const made = [e.owner, "made"];
    const found = [began === "before" ? "" : "theo", "found in a run"];
    expect(rowsOf(e, "instructions")).toEqual(
      file === "the same file" ? [found, made] : [made, found],
    );
    expect(timesTold(e)).toBe(2);
  },
);

it("#8819: what a run writes over with a tool of the bot's own is shown once, as its person's", async () => {
  const e = await withInstructions();
  const run = e.runs(THEOS);
  e.write("AGENTS.md", "By the run.\n");
  const before = lookBefore(e.record, e.botsRoot, e.otto);
  e.write("AGENTS.md", "By its tool.\n");
  keepChanges(e.record, e.botsRoot, before, { turnId: run.turnId });
  run.ends();
  expect(rowsOf(e, "instructions")).toEqual([["theo", "made"]]);
  expect(timesTold(e)).toBe(1);
});

it("#8819: a file one run made and another took away again names nobody's run, and doesn't hold up someone's save of it", async () => {
  const e = await withInstructions();
  mkdirSync(e.file("memory"), { recursive: true });
  e.looks();
  const run = e.runs(THEOS);
  const name = "memory/house.md";
  e.write(name, "Go.\n");
  const other = e.runs(KITS);
  unlinkSync(e.file(name));
  await e.ask(e.me, "call", "bot.file.write", { name, text: "By the owner.\n", hash: null });
  other.ends([run.turnId]);
  run.ends([other.turnId]);
  expect(rowsOf(e, "memory")).toEqual([[e.owner, "made"]]);
});

it.each(["both runs go on", "the first run ended", "the second run ended"])(
  "#8819: a file a run changed and put back is no change of the run that began in between, when someone saves it while %s",
  async (when) => {
    const e = await withInstructions();
    const run = e.runs(THEOS);
    e.write("AGENTS.md", "By the run.\n");
    const other = e.runs(KITS);
    e.write("AGENTS.md", "Before.\n");
    if (when.startsWith("the first")) run.ends([other.turnId]);
    if (when.startsWith("the second")) other.ends([run.turnId]);
    await instructs(e, e.me, "By the owner.\n");
    if (!when.startsWith("the second")) other.ends([run.turnId]);
    if (!when.startsWith("the first")) run.ends([other.turnId]);
    expect(rowsOf(e, "instructions")).toEqual([[e.owner, "made"]]);
    expect(timesTold(e)).toBe(1);
  },
);

it.each([
  { file: "put back", ended: "first", told: [] },
  { file: "left changed", ended: "second", told: [["theo", "found in a run"]] },
])(
  "#8819: a file a run changed and $file is told rightly when the $ended run ends while its folder is shut, and someone then saves it",
  async ({ file, ended, told }) => {
    const e = await withInstructions();
    mkdirSync(e.file("memory"), { recursive: true });
    e.write("memory/house.md", "Before.\n");
    e.looks();
    const run = e.runs(THEOS);
    e.write("memory/house.md", "By the run.\n");
    const other = e.runs(KITS);
    if (file === "put back") e.write("memory/house.md", "Before.\n");
    const folder = holds(e.file("memory"));
    open.add(folder);
    if (ended === "first") run.ends([other.turnId]);
    else other.ends([run.turnId]);
    expect(refused).toContain(folder);
    open.clear();
    const wrote = "memory/house.md";
    e.saves(OWNERS, () => e.write(wrote, "By the owner.\n"), undefined, { wrote });
    if (ended === "first") other.ends([run.turnId]);
    else run.ends([other.turnId]);
    expect(rowsOf(e, "memory")).toEqual([...told, [e.owner, "made"]]);
  },
);

it.each(["", ", its look kept by an earlier version", ", after a restart"])(
  "#8819: what a run wrote is shown beside someone's save also when a message sent before its own began later%s",
  async (how) => {
    const e = await withInstructions();
    const sent = (from: typeof KITS) => {
      const text = { taskId: e.chat(from), text: "Hello" };
      const messageId = e.commit("message.send", text, from).receipt.made[0]!;
      return e.record.view((state) => state.turnOfMessage(messageId))!.id;
    };
    const [early, late] = [sent(KITS), sent(THEOS)];
    const begin = (turnId: string) => {
      e.commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
      return keepBefore(e.record, turnId, e.looks());
    };
    if (how.includes("restart")) {
      begin(early);
      begin(late);
      keepCutOff(e.record, e.botsRoot);
    }
    const again = how.includes("restart")
      ? (turnId: string) => keepBefore(e.record, turnId, e.looks())
      : begin;
    const before = again(late);
    if (how.includes("version")) {
      const { begun, ...look } = JSON.parse(e.record.lookOf(late)!);
      expect(begun).toBe(1);
      e.record.keepLook(late, JSON.stringify(look));
    }
    e.write("CLAUDE.md", "By the run.\n");
    again(early);
    await instructs(e, e.me, "By the owner.\n");
    keepRun(e.record, e.botsRoot, before, { turnId: late, beside: [early] });
    expect(rowsOf(e, "instructions")).toEqual([
      [e.owner, "made"],
      ["", "found in a run"],
    ]);
    expect(timesTold(e)).toBe(2);
  },
);

it.each(["could", "couldn't"])(
  "#8819: a skill put back with a file that only a later run's look knew is shown as from who put it back, when the first run %s look into it",
  async (how) => {
    const e = await engine();
    await skill(e, e.me, "invoices");
    e.looks();
    const [text, more] = ["skills/invoices/SKILL.md", "skills/invoices/more.md"];
    const folder = holds(e.file("skills/invoices"));
    if (how === "couldn't") {
      e.record.keepLastLook(e.otto, null);
      open.add(folder);
    }
    const run = e.runs(THEOS);
    open.clear();
    e.write(more, "More.\n");
    const other = e.runs(KITS);
    for (const each of [text, more]) unlinkSync(e.file(each));
    const back = () => [text, more].forEach((each) => e.write(each, "Put back.\n"));
    e.saves(OWNERS, back, undefined, { added: "invoices" });
    other.ends([run.turnId]);
    run.ends([other.turnId]);
    const [last] = await e.changes(e.me);
    expect(last).toMatchObject({ what: "skill", name: "invoices", by: ME });
    // Either run may have taken the files away, also one that couldn't see them as it began.
    expect(rowsOf(e, "skill")).toContainEqual(["", "found in a run"]);
  },
);

it("#8819: a skill someone removes during a run is shown as removed by them, also when the run took a file of it away", async () => {
  const e = await engine();
  await skill(e, e.me, "invoices");
  e.write("skills/invoices/more.md", "More.\n");
  e.looks();
  const run = e.runs(THEOS);
  unlinkSync(e.file("skills/invoices/more.md"));
  await e.ask(e.kit, "call", "bot.skill.remove", { name: "invoices" });
  run.ends();
  expect((await e.changes(e.me))[0]).toMatchObject({ removed: true, by: { name: "kit" } });
});
