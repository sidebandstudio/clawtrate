// What is found changed in the folder of a bot several people share (#3617), as a run ends and
// between its runs: its instructions, what it is allowed, its files and its links. On Windows too,
// where a path has `\` in it and a link to a folder is a junction.
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { keepBefore, keepChanges, keepCutOff, lookAt, lookKept } from "../src/bots/changes.ts";
import { linkBotSkills } from "../src/bots/index.ts";
import { engine, instructs, KITS, ME, OWNERS, skill } from "./changed-bots.ts";
import type { Frame } from "./socket.ts";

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
