import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  addSkillFile,
  botCallers,
  botEffectHandlers,
  botReaders,
  checkBots,
  createBot,
  linkBotSkills,
  purgeRemovedBot,
  recheckFolder,
  removeBot,
  type EffectHandler,
  type EngineRecord,
  type Shell,
} from "../../src/index.ts";
import * as scan from "../../src/bots/scan.ts";
import { carriesLinksOut } from "../../src/bots/skills.ts";
import { recordPath, testRecord } from "../helpers.ts";
import { owner, serve, type Frame } from "../socket.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

const commit = (record: EngineRecord, kind: string, payload: Frame, id = `${kind}-1`) =>
  record.commit({ id, kind, payload, at: 1000 });

/** Follow the owner's shell while a folder goes missing, comes back or moves to a new id. */
async function engine(extra: Record<string, EffectHandler> = {}) {
  const root = tempDir("bots-");
  const record = testRecord();
  const handlers = { ...botEffectHandlers(record, root), ...extra };
  const worker = record.startWorker({ handlers });
  const server = await serve(record, {
    readers: botReaders({ record, botsRoot: root }),
    callers: botCallers({ record, botsRoot: root }),
  });
  const peer = await owner(server.port);
  peer.send({ t: "follow", stream: "shell" });
  let shell = (await peer.next()) as unknown as Shell;
  let n = 0;
  const ask = async (frame: Frame) => {
    peer.send(frame.t === "ping" ? frame : { ...frame, id: `bot-${++n}` });
    for (;;) {
      const next = await peer.next();
      if (next.t !== "shell") return next;
      shell = next as unknown as Shell;
    }
  };
  const settle = async (id: string) => {
    await worker.drain();
    await ask({ t: "ping" });
    return shell.bots.find((bot) => bot.id === id);
  };
  const command = (kind: string, payload: Frame) => ask({ t: "command", kind, payload });
  return {
    root,
    record,
    command,
    settle,
    read: (kind: string, payload: Frame) => ask({ t: "read", kind, payload }),
    async ready() {
      await command("bot.create", { name: "Notes", job: "Keeps notes.", agent: "codex" });
      expect(await settle("notes")).toMatchObject({ status: "ready" });
      return "notes";
    },
    removed: () => {
      const entry = record.view((state) => state.bot("notes")!.removedEntry!);
      return join(root, ".removed", entry);
    },
  };
}

/**
 * Copies a folder as a copy that keeps links does: each file and folder copied, each link made
 * again holding the target it holds, a junction on Windows.
 */
function copyKeepingLinks(from: string, to: string): void {
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    const source = join(from, name);
    const entry = lstatSync(source);
    if (entry.isSymbolicLink()) {
      symlinkSync(readlinkSync(source), join(to, name), "junction");
    } else if (entry.isDirectory()) copyKeepingLinks(source, join(to, name));
    else cpSync(source, join(to, name));
  }
}

/**
 * Every entry under `folder`, without following a link, by its file id: a file's bytes, a folder,
 * a link's target.
 */
function everyEntry(folder: string): Record<string, string> {
  const tree: Record<string, string> = {};
  const visit = (path: string) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      const entry = lstatSync(full, { bigint: true });
      const at = `${relative(folder, full)} ${entry.ino}`;
      if (entry.isSymbolicLink()) tree[at] = `link ${readlinkSync(full)}`;
      else if (entry.isDirectory()) {
        tree[at] = "folder";
        visit(full);
      } else tree[at] = readFileSync(full).toString("base64");
    }
  };
  visit(folder);
  return tree;
}

describe.runIf(process.platform === "win32")("a bot's skill links when its folder returns", () => {
  it("#2112: deleting a bot for good never follows junctions to another bot's skills", () => {
    const root = tempDir("bots-");
    const first = createBot(root, { name: "First", agent: "codex" });
    const other = createBot(root, { name: "Other", agent: "codex" });
    addSkillFile(root, other.id, ["skills", "alpha", "SKILL.md"], bytes("# Keep this"));
    const folder = join(root, other.id);
    const target = join(folder, "skills", "alpha");
    expect(readFileSync(join(target, "SKILL.md"), "utf8")).toBe("# Keep this");
    const before = everyEntry(folder);
    for (const place of [".claude", ".agents"]) {
      const at = join(root, first.id, place, "skills");
      mkdirSync(at, { recursive: true });
      symlinkSync(target, join(at, "alpha"), "junction");
    }
    const entry = removeBot(root, first.id, 1000);
    const removed = join(root, ".removed", entry);
    for (const place of [".claude", ".agents"]) {
      expect(readlinkSync(join(removed, place, "skills", "alpha"))).toBe(target);
    }
    expect(purgeRemovedBot(root, entry)).toBe("deleted");
    expect(existsSync(removed)).toBe(false);
    expect(everyEntry(folder)).toEqual(before);
  });

  it("F-762: Check again leaves a returned folder missing while a skill link leads outside it", async () => {
    const e = await engine();
    const botId = await e.ready();
    const folder = join(e.root, botId);
    const away = join(e.root, ".away");
    const check = () => e.read("bot.file", { botId, name: "AGENTS.md" });
    renameSync(folder, away);
    const missing = await check();
    expect(missing).toMatchObject({ ok: false });

    renameSync(away, folder);
    const link = join(folder, ".claude", "skills", "alpha");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(tempDir("elsewhere-"), link, "junction");
    const before = everyEntry(folder);
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle(botId)).toMatchObject({ failure: "missing" });
    expect(await check()).toMatchObject({ ok: false, reason: missing.reason });
    expect(await e.settle(botId)).toMatchObject({ failure: "missing" });
    expect(everyEntry(folder)).toEqual(before);

    rmdirSync(link);
    expect(await check()).toMatchObject({ ok: true });
    expect(await e.settle(botId)).toMatchObject({ status: "ready", failure: null });
  });

  it("F-762: queued changes leave a returned folder alone while a skill link leads outside it", async () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    commit(record, "bot.update", { botId, model: "m-1" }, "update-1");
    commit(record, "bot.update", { botId, model: "m-2" }, "update-2");
    const picture = { creature: "owl", colour: "teal" };
    expect(commit(record, "bot.picture", { botId, picture }).receipt.status).toBe("accepted");
    const handlers = botEffectHandlers(record, botsRoot);
    const change = handlers["bot.change"]!;
    const folder = join(botsRoot, botId);
    let runs = 0;
    let before: Record<string, string> | undefined;
    handlers["bot.change"] = async (effect) => {
      if (++runs === 2) {
        const link = join(folder, ".agents", "skills", "alpha");
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(tempDir("elsewhere-"), link, "junction");
        before = everyEntry(folder);
      }
      return change(effect);
    };
    await record.startWorker({ handlers }).drain();
    expect(runs).toBe(2);
    expect(everyEntry(folder)).toEqual(before);
    expect(record.view((state) => state.bot(botId))).toMatchObject({ failure: "missing" });
  });

  it("F-762: a read that finds the folder gone keeps it missing, so a folder put back with a link out of it is neither read nor written", async () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    // Two changes queued together: the worker starts them as one batch.
    commit(record, "bot.update", { botId, model: "m-1" }, "update-1");
    commit(record, "bot.update", { botId, model: "m-2" }, "update-2");
    const read = botReaders({ record, botsRoot })["bot.file"]!;
    const check = () => read({ botId, name: "AGENTS.md" }, new AbortController().signal);
    const row = () => {
      const { status, failure } = record.view((state) => state.bot(botId)) ?? {};
      return { status, failure };
    };
    const missing = await check();
    expect(missing).toMatchObject({ refused: expect.stringContaining("folder is missing") });
    // Put back before the queued writes run, with a link out of it where its agent looks.
    const folder = join(botsRoot, botId);
    createBot(botsRoot, { id: botId, name: "Bot", job: "", agent: "codex", at: 0 });
    rmSync(join(folder, "CLAUDE.md"));
    const link = join(folder, ".claude", "skills", "alpha");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(tempDir("elsewhere-"), link, "junction");
    const before = everyEntry(folder);
    const kept = row();
    // A restart before the queued writes must not repair this folder first.
    await checkBots({ record, botsRoot });
    const edit = botCallers({ record, botsRoot })["bot.file.write"]!;
    expect(edit({ botId, name: "USER.md", text: "New", hash: null })).toEqual({
      refused: "No such bot.",
    });
    const again = await check();
    await record.startWorker({ handlers: botEffectHandlers(record, botsRoot) }).drain();
    expect({ kept, again, tree: everyEntry(folder), row: row() }).toEqual({
      kept: { status: "ready", failure: "missing" },
      again: missing,
      tree: before,
      row: { status: "failed", failure: "missing" },
    });
    // With the link taken out, Check again finds the folder, and the bot is ready.
    rmdirSync(link);
    expect(await check()).toMatchObject({ value: { text: expect.any(String) } });
    expect(row()).toEqual({ status: "ready", failure: null });
  });

  it("at start adopts a held put-back folder once its person takes the engine's links out of it", async () => {
    const e = await engine();
    await e.ready();
    addSkillFile(e.root, "notes", ["skills", "alpha", "SKILL.md"], bytes("# the first alpha\n"));
    expect(await linkBotSkills(e.root, "notes")).toEqual([]);
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const removed = e.removed();
    const copy = join(e.root, "notes");
    copyKeepingLinks(removed, copy);
    writeFileSync(join(copy, "skills", "alpha", "SKILL.md"), "# the copy's alpha\n");
    // Held at each start while it carries them.
    for (let start = 0; start < 2; start++) {
      await checkBots({ record: e.record, botsRoot: e.root });
      expect(await e.settle("notes-2")).toBeUndefined();
    }
    for (const place of [".claude", ".agents"]) {
      rmdirSync(join(copy, place, "skills", "alpha"));
    }
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("notes-2")).toMatchObject({ status: "ready" });
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    for (let step = 0; step < 2; step++) {
      for (const id of ["notes", "notes-2"]) expect(await linkBotSkills(e.root, id)).toEqual([]);
    }
    for (const [id, text] of [
      ["notes", "# the first alpha\n"],
      ["notes-2", "# the copy's alpha\n"],
    ] as const) {
      for (const place of [".claude", ".agents"]) {
        const at = join(e.root, id, place, "skills", "alpha");
        expect(readlinkSync(at)).toBe(join(e.root, id, "skills", "alpha"));
        expect(readFileSync(join(at, "SKILL.md"), "utf8")).toBe(text);
      }
    }
  });

  it("#2112: a routine waits for the async scan and refuses a replacement folder", async () => {
    const root = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot: root });
    const botId = "bot-1";
    commit(record, "bot.folder", { botId, missing: true });
    const make = () => createBot(root, { id: botId, name: "Bot", job: "", agent: "codex", at: 0 });
    make();
    const pending = Promise.withResolvers<scan.PlaceRead[]>();
    const read = vi.spyOn(scan, "scanPlaces").mockReturnValueOnce(pending.promise);
    const signal = new AbortController().signal;
    const row = () => record.view((state) => state.bot(botId));
    try {
      const check = recheckFolder(record, root, botId, signal);
      expect(read).toHaveBeenCalledOnce();
      expect(row()?.failure).toBe("missing");
      renameSync(join(root, botId), join(root, ".aside"));
      make();
      pending.resolve([{ state: "none" }, { state: "none" }]);
      await check;
      expect(row()?.failure).toBe("missing");
    } finally {
      read.mockRestore();
    }
    await recheckFolder(record, root, botId, signal);
    expect(row()).toMatchObject({ status: "ready", failure: null });
  });

  it("at start holds back a put-back folder whose link leads back through its old id", async () => {
    const e = await engine();
    await e.ready();
    addSkillFile(e.root, "notes", ["skills", "alpha", "SKILL.md"], bytes("# the first alpha\n"));
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const removed = e.removed();
    // A junction keeps the old id even if the folder moves. It needs no symlink privilege.
    const copy = join(e.root, "notes");
    cpSync(removed, copy, { recursive: true });
    writeFileSync(join(copy, "skills", "alpha", "SKILL.md"), "# the copy's alpha\n");
    mkdirSync(join(copy, ".claude", "skills"), { recursive: true });
    const link = join(copy, ".claude", "skills", "alpha");
    symlinkSync(join(copy, "skills", "alpha"), link, "junction");
    // Also check the scan result for a relative link that leaves and re-enters by that id.
    const relativeLink = {
      name: "alpha",
      tag: 0xa000_000c,
      target: join("..", "..", "..", "notes", "skills", "alpha"),
      parts: ["skills", "alpha"],
      kinds: ["dir", "dir"],
    };
    const read = vi
      .spyOn(scan, "scanPlaces")
      .mockResolvedValueOnce([{ state: "read", links: [relativeLink] }, { state: "none" }]);
    try {
      expect(await carriesLinksOut(copy, true)).toBe(true);
      expect(read).toHaveBeenCalledOnce();
    } finally {
      read.mockRestore();
    }
    const asWas = (path: string) => [readlinkSync(path), lstatSync(path, { bigint: true }).ino];
    const was = asWas(link);
    await checkBots({ record: e.record, botsRoot: e.root });
    // Moved to a new id, the link would lead into the first bot's skills once it is back.
    expect(await e.settle("notes-2")).toBeUndefined();
    expect(asWas(link)).toEqual(was);
    renameSync(copy, join(e.root, ".put-aside"));
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(await linkBotSkills(e.root, "notes")).toEqual([]);
    expect(
      readFileSync(join(e.root, "notes", ".claude", "skills", "alpha", "SKILL.md"), "utf8"),
    ).toBe("# the first alpha\n");
    const aside = join(e.root, ".put-aside");
    expect(asWas(join(aside, ".claude", "skills", "alpha"))).toEqual(was);
    expect(readFileSync(join(aside, "skills", "alpha", "SKILL.md"), "utf8")).toBe(
      "# the copy's alpha\n",
    );
  });

  it("at start holds back a found folder whose link passes through a junction on the way out", async () => {
    const e = await engine();
    createBot(e.root, { id: "found", name: "Found", job: "", agent: "claude" });
    addSkillFile(e.root, "found", ["skills", "alpha", "SKILL.md"], bytes("# found's alpha\n"));
    const elsewhere = tempDir("elsewhere-");
    mkdirSync(join(elsewhere, "skills", "alpha"), { recursive: true });
    writeFileSync(join(elsewhere, "skills", "alpha", "SKILL.md"), "# not found's\n");
    // A link spelled inside the folder, whose way passes through a junction out of it.
    const folder = join(e.root, "found");
    symlinkSync(elsewhere, join(folder, "via"), "junction");
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    symlinkSync(join(folder, "via", "skills", "alpha"), join(place, "alpha"), "junction");
    const entries = () =>
      ["via", ".claude/skills/alpha"].map((path) => readlinkSync(join(folder, path)));
    const was = entries();
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("found")).toBeUndefined();
    expect(entries()).toEqual(was);
    expect(readdirSync(elsewhere)).toEqual(["skills"]);
    expect(readFileSync(join(elsewhere, "skills", "alpha", "SKILL.md"), "utf8")).toBe(
      "# not found's\n",
    );
    // Its person takes the junction on the way out: then it is taken in, as it is.
    rmdirSync(join(folder, "via"));
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("found")).toMatchObject({ status: "ready" });
  });

  it("at start moves only the folder it checked when the one at a removed bot's id is replaced before its move", async () => {
    const real: { move?: EffectHandler | undefined } = {};
    let replace = () => {};
    const e = await engine({ "bot.move": async (effect) => (replace(), real.move?.(effect)) });
    real.move = botEffectHandlers(e.record, e.root)["bot.move"];
    await e.ready();
    addSkillFile(e.root, "notes", ["skills", "alpha", "SKILL.md"], bytes("# the first alpha\n"));
    expect(await linkBotSkills(e.root, "notes")).toEqual([]);
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const removed = e.removed();
    // Put back with no links, so the check queues its move to a new id.
    const copy = join(e.root, "notes");
    cpSync(join(removed, "skills"), join(copy, "skills"), { recursive: true });
    for (const file of ["bot.json", "AGENTS.md", "SOUL.md"]) {
      if (existsSync(join(removed, file))) cpSync(join(removed, file), join(copy, file));
    }
    writeFileSync(join(copy, "skills", "alpha", "SKILL.md"), "# the copy's alpha\n");
    // Before the move runs, another folder takes its path: one with the engine's links to it.
    const checked = join(e.root, ".checked");
    const link = join(copy, ".claude", "skills", "alpha");
    let was: (string | bigint)[] = [];
    const asWas = (path: string) => [readlinkSync(path), lstatSync(path, { bigint: true }).ino];
    replace = () => {
      renameSync(copy, checked);
      copyKeepingLinks(removed, copy);
      writeFileSync(join(copy, "skills", "alpha", "SKILL.md"), "# the replacement's alpha\n");
      was = asWas(link);
    };
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("notes-2")).toMatchObject({ status: "failed" });
    // Neither folder was moved or written.
    expect(asWas(link)).toEqual(was);
    expect(readFileSync(join(copy, "skills", "alpha", "SKILL.md"), "utf8")).toBe(
      "# the replacement's alpha\n",
    );
    expect(readFileSync(join(copy, "bot.json"), "utf8")).toBe(
      readFileSync(join(removed, "bot.json"), "utf8"),
    );
    expect(readFileSync(join(checked, "skills", "alpha", "SKILL.md"), "utf8")).toBe(
      "# the copy's alpha\n",
    );
    expect(existsSync(join(e.root, "notes-2"))).toBe(false);
    renameSync(copy, join(e.root, ".put-aside"));
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(
      readFileSync(join(e.root, "notes", ".claude", "skills", "alpha", "SKILL.md"), "utf8"),
    ).toBe("# the first alpha\n");
  });
});
