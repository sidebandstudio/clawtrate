import { randomUUID } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PICTURE_REFUSED } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  addSkillFile,
  BOT_COPY_DEPTH_MAX,
  BOT_COPY_FILES_MAX,
  BOT_COPY_MAX_BYTES,
  BOT_FILE_MAX_BYTES,
  botCallers,
  botEffectHandlers,
  botReaders,
  checkBots,
  createBot,
  createBotResolver,
  ENGINE_PROTOCOL,
  INSTRUCTIONS_MAX_BYTES,
  JOB_MAX_BYTES,
  linkBotSkills,
  listBotFiles,
  BOT_CREATE_CONTENT_MAX_BYTES,
  MAX_CLIENT_FRAME_BYTES,
  moveBot,
  PICTURE_MAX_BYTES,
  SKILL_MAX_BYTES,
  SOUL_MAX_BYTES,
  type EffectHandler,
  type EffectReport,
  type EngineRecord,
  type Shell,
  type ShellBot,
  type StoredEvent,
  type TrashPlace,
} from "../../src/index.ts";
import { checkInstructions, findBots, repairBot } from "../../src/bots/index.ts";
import { BOT_LABEL_CHANGED, BOT_NAME_CHANGED, BOT_REPLACED } from "../../src/wire/frames.ts";
import type * as Scopes from "../../src/wire/scopes.ts";
import {
  BEFORE_CLOSED_TO,
  BEFORE_KEPT_COMMANDS,
  BEFORE_PICTURE_REV,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "../helpers.ts";
import { connect, owner, SECRET, serve, type Frame } from "../socket.ts";

// A caller with less than the owner's scopes, for the one test that needs one.
const scopes = vi.hoisted(() => ({ withoutManage: false }));
vi.mock("../../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      return scopes.withoutManage
        ? given?.filter((scope) => scope !== "manage" && scope !== "owner")
        : given;
    },
  };
});

const bytes = (text: string) => new TextEncoder().encode(text);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const NOTES = { name: "Notes", job: "Keeps notes.", agent: "codex" };

/** Every file under `folder`, by path, with its bytes. */
function filesUnder(folder: string): Record<string, string> {
  const files: Record<string, string> = {};
  const visit = (path: string) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) visit(full);
      else files[relative(folder, full)] = readFileSync(full).toString("base64");
    }
  };
  visit(folder);
  return files;
}

/**
 * A record, its worker over a bots folder, a server and an owner following the shell. A bot
 * deleted for good goes to `trash`, a test's own, or is deleted.
 */
async function engine(extraHandlers: Record<string, EffectHandler> = {}, trash?: TrashPlace) {
  const path = recordPath();
  const record = testRecord(path);
  const root = tempDir("bots-");
  const calls: string[] = [];
  /** The reports of the file work, in order. */
  const reports: EffectReport[] = [];
  const handlers = Object.fromEntries(
    Object.entries(botEffectHandlers(record, root, undefined, trash)).map(
      ([kind, handle]): [string, EffectHandler] => [
        kind,
        async (effect) => {
          calls.push(kind);
          const report = await handle(effect);
          if (report !== undefined) reports.push(report);
          return report;
        },
      ],
    ),
  );
  const worker = record.startWorker({ handlers: { ...handlers, ...extraHandlers } });
  const server = await serve(record, {
    readers: botReaders({ record, botsRoot: root }),
    callers: botCallers({ record, botsRoot: root }),
  });
  const peer = await owner(server.port);
  peer.send({ t: "follow", stream: "shell" });
  const shells = [(await peer.next()) as unknown as Shell];
  let n = 0;
  /** Sends `frame` and returns what answers it, keeping the shells sent on the way. */
  const ask = async (frame: Frame): Promise<Frame> => {
    peer.send(frame);
    for (;;) {
      const next = await peer.next();
      // Where a purged bot's folder went is told on its own (`purged.windows.test.ts`).
      if (next.t === "bot.purged") continue;
      if (next.t !== "shell") return next;
      shells.push(next as unknown as Shell);
    }
  };
  const bot = (id: string): ShellBot | undefined =>
    shells.at(-1)?.bots.find((each) => each.id === id);
  const e = {
    path,
    record,
    root,
    calls,
    reports,
    shells,
    command: (kind: string, payload: Frame) => ask({ t: "command", id: `c-${++n}`, kind, payload }),
    read: (kind: string, payload: Frame) => ask({ t: "read", id: `r-${++n}`, kind, payload }),
    call: (kind: string, payload: Frame) => ask({ t: "call", id: `k-${++n}`, kind, payload }),
    /** Waits for the file work and the shells it sent, then gives the bot as the shell shows it. */
    async settle(id: string) {
      await worker.drain();
      await ask({ t: "ping" });
      return bot(id);
    },
    /** What the shells said of the bot, in order. */
    history: (id: string) => shells.flatMap((shell) => shell.bots.filter((each) => each.id === id)),
    /** A bot made through the socket and settled. */
    async ready(payload: Frame = NOTES) {
      const { made } = await e.command("bot.create", payload);
      const id = (made as string[])[0] as string;
      await e.settle(id);
      return id;
    },
    /** The record's own row, `pending` included. */
    row: (id: string) => {
      const db = new DatabaseSync(path);
      try {
        return db.prepare("SELECT * FROM bots WHERE id = ?").get(id);
      } finally {
        db.close();
      }
    },
  };
  return e;
}

const commit = (record: EngineRecord, kind: string, payload: Frame, id = `${kind}-1`) =>
  record.commit({ id, kind, payload, at: 1000 });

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
      const kind = process.platform === "win32" ? "junction" : undefined;
      symlinkSync(readlinkSync(source), join(to, name), kind);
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

describe("a bot's name", () => {
  const taken = (name: string) => ({ ok: false, reason: `Another bot is already called ${name}.` });

  it("is one no other bot has: a person's rename, a new bot and a copy are refused", async () => {
    const e = await engine();
    await e.ready();
    await e.ready({ ...NOTES, name: "Ada" });
    // Another case of the same letters is the same name, as message_bot finds a bot.
    expect(await e.command("bot.rename", { botId: "notes", name: "ADA" })).toMatchObject(
      taken("Ada"),
    );
    expect(await e.command("bot.create", { ...NOTES, name: "ada" })).toMatchObject(taken("Ada"));
    expect(await e.command("bot.duplicate", { botId: "notes", name: "Ada" })).toMatchObject(
      taken("Ada"),
    );
    expect((await e.settle("notes"))?.name).toBe("Notes");
    // Its own name in another case is its own.
    expect(await e.command("bot.rename", { botId: "notes", name: "NOTES" })).toMatchObject({
      ok: true,
    });
    expect((await e.settle("notes"))?.name).toBe("NOTES");
  });

  it("refuses an undo whose old name another bot has taken since", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    const { renameId } = (await e.settle("notes")) as ShellBot & { renameId: string };
    await e.ready({ ...NOTES, name: "notes" });
    expect(await e.command("bot.rename.undo", { botId: "notes", renameId })).toMatchObject(
      taken("notes"),
    );
    expect((await e.settle("notes"))?.name).toBe("Journal");
  });

  it("is free again once its bot is removed", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    expect(await e.command("bot.create", NOTES)).toMatchObject({ ok: true });
  });

  it("#7389: a bot put back after another took its name comes back with a number, in one step", async () => {
    const e = await engine();
    await e.ready();
    const gone = async (botId: string) => {
      await e.command("bot.remove", { botId });
      expect(await e.settle(botId)).toMatchObject({ status: "removed" });
    };
    const back = async (botId: string) => {
      await e.command("bot.restore", { botId });
      const bot = await e.settle(botId);
      expect(bot).toMatchObject({ status: "ready", failure: null });
      expect(e.row(botId)).toMatchObject({ pending: 0 });
      // What its folder says is what the record says.
      const file = JSON.parse(readFileSync(join(e.root, botId, "bot.json"), "utf8")) as Frame;
      expect(file.name).toBe(bot!.name);
      return bot!.name;
    };
    // By a new bot, in another case.
    await gone("notes");
    const other = await e.ready({ ...NOTES, name: "NOTES" });
    const shells = e.shells.length;
    expect(await back("notes")).toBe("Notes 2");
    // Nobody was ever shown two of one name.
    for (const { bots } of e.shells.slice(shells)) {
      const there = bots.filter(({ status }) => status !== "removed");
      expect(new Set(there.map(({ name }) => name.toLowerCase())).size).toBe(there.length);
    }
    // By a rename, with the next number taken too.
    await gone("notes");
    await e.command("bot.rename", { botId: other, name: "Notes 2" });
    await e.settle(other);
    await e.ready({ ...NOTES, name: "Notes 2 2" });
    expect(await back("notes")).toBe("Notes 2 3");
    // With nobody in the way it keeps its own.
    await gone("notes");
    expect(await back("notes")).toBe("Notes 2 3");
  });

  it("#7389: a number fits a name as long as a name may be", async () => {
    const e = await engine();
    const name = `${"🌿".repeat(39)}ab`;
    const botId = await e.ready({ ...NOTES, name });
    await e.command("bot.remove", { botId });
    await e.settle(botId);
    await e.ready({ ...NOTES, name });
    await e.command("bot.restore", { botId });
    expect(await e.settle(botId)).toMatchObject({
      status: "ready",
      name: `${"🌿".repeat(39)} 2`,
      failure: null,
    });
  });

  it("is never changed for bots that already share it: an import comes in with it", async () => {
    const e = await engine();
    await e.ready();
    const source = { source: "import-test:notes", name: "Notes", agent: "codex" };
    const imported = commit(e.record, "import.bot", source, "import-bot-1");
    expect(imported.receipt.status).toBe("accepted");
    const reserved = imported.events.find((event) => event.kind === "bot.reserved");
    const twin = (reserved?.payload.bot as { id: string }).id;
    await e.settle(twin);
    const names = () => e.record.shell().bots.map((bot) => `${bot.id}=${bot.name}`);
    expect(names()).toEqual(expect.arrayContaining(["notes=Notes", `${twin}=Notes`]));
    // Nor when either is deleted and put back (#7389).
    for (const botId of ["notes", twin]) {
      await e.command("bot.remove", { botId });
      await e.settle(botId);
      await e.command("bot.restore", { botId });
      await e.settle(botId);
      expect(names()).toEqual(expect.arrayContaining(["notes=Notes", `${twin}=Notes`]));
    }
    // Both work, and either can take a name no one has; a name the other has is still refused.
    expect(await e.command("bot.rename", { botId: twin, name: "notes" })).toMatchObject(
      taken("Notes"),
    );
    expect(await e.command("bot.rename", { botId: twin, name: "Diary" })).toMatchObject({
      ok: true,
    });
    expect((await e.settle(twin))?.name).toBe("Diary");
    expect(await e.command("bot.rename", { botId: "notes", name: "Notebook" })).toMatchObject({
      ok: true,
    });
    expect((await e.settle("notes"))?.name).toBe("Notebook");
  });
});

describe("F-026, F-038, F-039: a name or label held to the one its field opened on", () => {
  const renamed = { ok: false, reason: BOT_NAME_CHANGED };
  const relabelled = { ok: false, reason: BOT_LABEL_CHANGED };

  it("refuses a rename from a field opened on a name changed since, and writes nothing", async () => {
    const e = await engine();
    await e.ready();
    // Another window renames it while this one's field is open on "Notes".
    expect(
      await e.command("bot.rename", { botId: "notes", name: "Journal", was: "Notes" }),
    ).toMatchObject({ ok: true });
    await e.settle("notes");
    expect(
      await e.command("bot.rename", { botId: "notes", name: "Diary", was: "Notes" }),
    ).toMatchObject(renamed);
    // The same name in another case is another name: the field showed the other.
    expect(
      await e.command("bot.rename", { botId: "notes", name: "Diary", was: "journal" }),
    ).toMatchObject(renamed);
    expect(await e.settle("notes")).toMatchObject({ name: "Journal" });
    // A second Enter sends the name just shown, and replaces it; a later change is caught again.
    expect(
      await e.command("bot.rename", { botId: "notes", name: "Diary", was: "Journal" }),
    ).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ name: "Diary" });
    expect(
      await e.command("bot.rename", { botId: "notes", name: "Log", was: "Journal" }),
    ).toMatchObject(renamed);
    expect(await e.settle("notes")).toMatchObject({ name: "Diary" });
  });

  it("refuses a label from a field opened on one added, changed or taken away since", async () => {
    const e = await engine();
    await e.ready();
    const label = (labelWas: string | null, to: string | null) =>
      e.command("bot.update", { botId: "notes", label: to, labelWas });
    // Added elsewhere while the field was open on none.
    await e.command("bot.update", { botId: "notes", label: "Weekly" });
    expect(await label(null, "Mine")).toMatchObject(relabelled);
    expect(await e.settle("notes")).toMatchObject({ label: "Weekly" });
    // Changed elsewhere.
    await e.command("bot.update", { botId: "notes", label: "Daily" });
    expect(await label("Weekly", "Mine")).toMatchObject(relabelled);
    expect(await e.settle("notes")).toMatchObject({ label: "Daily" });
    // Taken away elsewhere: a field that would take it away too is refused as well.
    await e.command("bot.update", { botId: "notes", label: null });
    expect(await label("Daily", "Mine")).toMatchObject(relabelled);
    expect(await label("Daily", null)).toMatchObject(relabelled);
    expect(await e.settle("notes")).toMatchObject({ label: null });
    // Held to the label as it is, each is taken.
    expect(await label(null, "Mine")).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ label: "Mine" });
    expect(await label("Mine", null)).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ label: null });
  });

  it("#6490: refuses a setting chosen for a bot made at another time, and writes nothing", async () => {
    const e = await engine();
    await e.ready();
    const bot = () => e.record.shell().bots.find((each) => each.id === "notes")!;
    const { createdAt, permissions } = bot();
    const to = permissions === "ask" ? "full" : "ask";
    const choose = (madeAt: number) =>
      e.command("bot.update", { botId: "notes", permissions: to, madeAt });
    expect(await choose(createdAt - 1)).toMatchObject({ ok: false, reason: BOT_REPLACED });
    expect(bot().permissions).toBe(permissions);
    expect(await choose(createdAt)).toMatchObject({ ok: true });
    expect(bot().permissions).toBe(to);
  });

  it("holds each field to its own: a name and a label changed apart are both kept", async () => {
    const e = await engine();
    await e.ready();
    // A label changed elsewhere doesn't stop a rename; a rename doesn't stop a label.
    await e.command("bot.update", { botId: "notes", label: "Weekly" });
    expect(
      await e.command("bot.rename", { botId: "notes", name: "Journal", was: "Notes" }),
    ).toMatchObject({ ok: true });
    await e.settle("notes");
    expect(
      await e.command("bot.update", { botId: "notes", label: "Daily", labelWas: "Weekly" }),
    ).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ name: "Journal", label: "Daily" });
    // A refused label leaves the other settings it came with unwritten too.
    expect(
      await e.command("bot.update", {
        botId: "notes",
        label: "x",
        labelWas: "Weekly",
        effort: "high",
      }),
    ).toMatchObject(relabelled);
    expect(await e.settle("notes")).toMatchObject({
      name: "Journal",
      label: "Daily",
      effort: null,
    });
  });

  it("replaces whatever is there for a command without the value it opened on, as before", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    await e.command("bot.update", { botId: "notes", label: "Weekly" });
    await e.settle("notes");
    expect(await e.command("bot.rename", { botId: "notes", name: "Diary" })).toMatchObject({
      ok: true,
    });
    expect(await e.command("bot.update", { botId: "notes", label: "Daily" })).toMatchObject({
      ok: true,
    });
    expect(await e.settle("notes")).toMatchObject({ name: "Diary", label: "Daily" });
  });
});

describe("bots in the record", () => {
  it("creates a bot through the socket: creating, then ready with its folder", async () => {
    const e = await engine();
    expect(await e.command("bot.create", NOTES)).toMatchObject({
      ok: true,
      made: ["notes", expect.any(String)],
    });
    expect(await e.settle("notes")).toMatchObject({ status: "ready", name: "Notes" });
    expect(e.history("notes").map((bot) => bot.status)).toEqual(["creating", "ready"]);
    expect(readFileSync(join(e.root, "notes", "SOUL.md"), "utf8")).toBe("Keeps notes.\n");
  });

  it("gives two names of one folder two ids, and refuses a name another bot has", async () => {
    const e = await engine();
    expect(await e.command("bot.create", NOTES)).toMatchObject({
      made: ["notes", expect.any(String)],
    });
    expect(await e.command("bot.create", { ...NOTES, name: "NOTES" })).toMatchObject({
      ok: false,
      reason: "Another bot is already called Notes.",
    });
    expect(await e.command("bot.create", { ...NOTES, name: "Notes!" })).toMatchObject({
      made: ["notes-2", expect.any(String)],
    });
    await e.settle("notes");
    expect([e.history("notes").at(-1)?.status, e.history("notes-2").at(-1)?.status]).toEqual([
      "ready",
      "ready",
    ]);
    expect(readdirSync(e.root).sort()).toEqual(["notes", "notes-2"]);
  });

  it("fails a create whose folder work fails, with its reason code, and leaves no half folder", async () => {
    const e = await engine();
    writeFileSync(join(e.root, "notes"), "not a bot");
    await e.command("bot.create", NOTES);
    expect(await e.settle("notes")).toMatchObject({ status: "failed", failure: "exists" });
    expect(readdirSync(e.root)).toEqual(["notes"]);
    expect(readFileSync(join(e.root, "notes"), "utf8")).toBe("not a bot");
    expect(await e.command("task.create", { botId: "notes" })).toMatchObject({
      ok: false,
      reason: "That bot is not ready.",
    });
  });

  it("#3616: the bot shell includes its creation sequence and a failure code", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.remove", { botId: "notes" });
    const removed = await e.settle("notes");
    expect(Object.keys(removed ?? {}).sort()).toEqual([
      "agent",
      "botSequence",
      "checkIns",
      "commandsRev",
      "createdAt",
      "effort",
      "failure",
      "fast",
      "id",
      "label",
      "model",
      "name",
      "nameBy",
      "nextCheckInAt",
      "permissions",
      "picture",
      "pictureRev",
      "previousName",
      "renameId",
      "runsADay",
      "status",
      "subscription",
      "usesProfile",
      "weekLimit",
    ]);
    expect(JSON.stringify(e.shells)).not.toContain(".removed");
  });

  it("gives a bot a label beside its name, in bot.json and the shell, and clears it", async () => {
    const e = await engine();
    await e.ready();
    const kept = () =>
      JSON.parse(readFileSync(join(e.root, "notes", "bot.json"), "utf8")) as object;
    expect(e.history("notes").at(-1)).toMatchObject({ label: null });
    expect(Object.keys(kept())).not.toContain("label");

    await e.command("bot.update", { botId: "notes", label: "  Keeps the weekly notes  " });
    expect(await e.settle("notes")).toMatchObject({
      name: "Notes",
      label: "Keeps the weekly notes",
    });
    expect(Object.keys(kept()).slice(0, 3)).toEqual(["id", "name", "label"]);
    expect(e.row("notes")).toMatchObject({ label: "Keeps the weekly notes" });
    // Another change keeps it.
    await e.command("bot.update", { botId: "notes", model: "m-1" });
    expect(await e.settle("notes")).toMatchObject({
      label: "Keeps the weekly notes",
      model: "m-1",
    });

    // Made one line and cut to 40 characters as a person sees them, as an import's label is.
    const thumbs = (count: number) => "\u{1f44d}".repeat(count);
    const cleaned: [unknown, string | null][] = [
      ["x".repeat(41), "x".repeat(40)],
      ["Two\nlines", "Two lines"],
      ["Tab\there", "Tab here"],
      ["a b", "a b"],
      ["‮evil", "evil"],
      ["a​b", "a b"],
      [thumbs(21), thumbs(21)],
      [thumbs(41), thumbs(40)],
      ["​\n", null],
    ];
    for (const [label, expected] of cleaned) {
      await e.command("bot.update", { botId: "notes", label: "Back" });
      await e.settle("notes");
      expect(await e.command("bot.update", { botId: "notes", label })).toMatchObject({ ok: true });
      expect(await e.settle("notes"), JSON.stringify(label)).toMatchObject({ label: expected });
    }
    // A label of wide characters is read back from bot.json by the next change.
    await e.command("bot.update", { botId: "notes", label: thumbs(21) });
    await e.settle("notes");
    await e.command("bot.update", { botId: "notes", model: "m-2" });
    expect(await e.settle("notes")).toMatchObject({
      label: thumbs(21),
      model: "m-2",
      failure: null,
    });
    expect(await e.command("bot.update", { botId: "notes", label: 5 })).toMatchObject({
      ok: false,
      reason: "A bot's label is text.",
    });
    // A new bot's label is cleaned the same.
    await e.ready({ ...NOTES, name: "Diary", label: "Keeps the diary​" });
    expect(await e.settle("diary")).toMatchObject({ label: "Keeps the diary" });
    for (const label of ["", null]) {
      await e.command("bot.update", { botId: "notes", label: "Back" });
      await e.settle("notes");
      await e.command("bot.update", { botId: "notes", label });
      expect(await e.settle("notes")).toMatchObject({ label: null });
      expect(Object.keys(kept())).not.toContain("label");
    }
  });

  it("opens a record from before labels with none", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_KEPT_COMMANDS} UPDATE meta SET value = '23' WHERE key = 'schema_version';`);
    db.close();
    expect(testRecord(path).shell().bots).toMatchObject([{ id: "bot-1", label: null }]);
  });

  it("closes a bot to other bots by a person's update, shown only when set, and a copy is open", async () => {
    const e = await engine();
    await e.ready();
    await e.ready({ ...NOTES, name: "Pens" });
    const kept = () => JSON.parse(readFileSync(join(e.root, "notes", "bot.json"), "utf8")) as Frame;
    const shown = (id: string) => e.shells.at(-1)?.bots.find((each) => each.id === id);
    expect(Object.keys(shown("notes") ?? {})).not.toContain("closedTo");
    e.calls.length = 0;

    await e.command("bot.update", { botId: "notes", closedTo: ["pens"] });
    expect(await e.settle("notes")).toMatchObject({ closedTo: ["pens"], failure: null });
    expect(kept()).toMatchObject({ permissions: "ask", closedTo: ["pens"] });
    expect(e.row("notes")).toMatchObject({ closed_to_json: '["pens"]' });
    // Another change keeps it.
    await e.command("bot.update", { botId: "notes", model: "m-1" });
    expect(await e.settle("notes")).toMatchObject({ closedTo: ["pens"], model: "m-1" });
    for (const closedTo of ["some", ["notes"], ["pens", "pens"], ["Pens"]]) {
      expect(await e.command("bot.update", { botId: "notes", closedTo })).toEqual(
        expect.objectContaining({
          ok: false,
          reason:
            'A bot is closed to "all" or to at most 64 other bots, each named once by its id.',
        }),
      );
    }

    // A copy is closed to the bots its source is closed to.
    await e.command("bot.duplicate", { botId: "notes", name: "Copy" });
    const copy = await e.settle("copy");
    expect(copy).toMatchObject({ status: "ready", model: "m-1", closedTo: ["pens"] });
    expect(JSON.parse(readFileSync(join(e.root, "copy", "bot.json"), "utf8"))).toMatchObject({
      closedTo: ["pens"],
    });

    await e.command("bot.update", { botId: "notes", closedTo: "all" });
    expect(await e.settle("notes")).toMatchObject({ closedTo: "all" });
    await e.command("bot.update", { botId: "notes", closedTo: [] });
    expect(Object.keys((await e.settle("notes")) ?? {})).not.toContain("closedTo");
    expect(Object.keys(kept())).not.toContain("closedTo");
    expect(e.row("notes")).toMatchObject({ closed_to_json: null });
    // Each change was one write of bot.json.
    expect(e.calls).toEqual(["bot.change", "bot.change", "bot.create", "bot.change", "bot.change"]);

    // A deleted bot's id stays on the list, and a bot made later under its name gets another.
    await e.command("bot.update", { botId: "notes", closedTo: ["pens"] });
    await e.settle("notes");
    await e.command("bot.remove", { botId: "pens" });
    await e.settle("pens");
    await e.command("bot.purge", { botId: "pens" });
    await e.settle("pens");
    expect(shown("pens")).toBeUndefined();
    expect(await e.ready({ ...NOTES, name: "Pens" })).toBe("pens-2");
    expect(shown("notes")).toMatchObject({ closedTo: ["pens"] });
  });

  it("takes who a bot is closed to from the record alone, never from its bot.json", async () => {
    const e = await engine();
    await e.ready();
    const file = join(e.root, "notes", "bot.json");
    const kept = () => JSON.parse(readFileSync(file, "utf8")) as Frame;
    const shown = (id: string) => e.record.shell().bots.find((each) => each.id === id);
    const tamper = (closedTo: unknown) =>
      writeFileSync(file, JSON.stringify({ ...kept(), closedTo }));
    await e.command("bot.update", { botId: "notes", closedTo: ["pens"] });
    await e.settle("notes");

    // A person's label, over a file that says otherwise, puts the file back.
    tamper("all");
    await e.command("bot.update", { botId: "notes", label: "Weekly" });
    expect(await e.settle("notes")).toMatchObject({ label: "Weekly", closedTo: ["pens"] });
    expect(kept()).toMatchObject({ closedTo: ["pens"] });

    // Edited by hand while the engine was stopped: not taken at start, put back at the next write.
    tamper("all");
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(shown("notes")).toMatchObject({ status: "ready", closedTo: ["pens"] });
    expect(kept()).toMatchObject({ closedTo: "all" });
    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    await e.settle("notes");
    expect(kept()).toMatchObject({ name: "Journal", closedTo: ["pens"] });

    // A folder with no row is taken in open to everyone, and its file loses the field when written.
    createBot(e.root, { name: "Quill", job: "", agent: "codex" });
    writeFileSync(
      join(e.root, "quill", "bot.json"),
      JSON.stringify({
        ...JSON.parse(readFileSync(join(e.root, "quill", "bot.json"), "utf8")),
        closedTo: "all",
      }),
    );
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(shown("quill")).toMatchObject({ status: "ready" });
    expect(Object.keys(shown("quill") ?? {})).not.toContain("closedTo");
    await e.command("bot.update", { botId: "quill", model: "m-1" });
    await e.settle("quill");
    expect(readFileSync(join(e.root, "quill", "bot.json"), "utf8")).not.toContain("closedTo");
  });

  it("takes an id off every list when a folder of that id is taken in at start", async () => {
    const e = await engine();
    await e.ready();
    for (const name of ["Pens", "Ink"]) await e.ready({ ...NOTES, name });
    await e.command("bot.update", { botId: "notes", closedTo: ["pens", "ink"] });
    await e.command("bot.update", { botId: "ink", closedTo: ["pens"] });
    await e.settle("ink");
    await e.command("bot.remove", { botId: "pens" });
    await e.settle("pens");
    await e.command("bot.purge", { botId: "pens" });
    await e.settle("pens");
    // A pens folder put back while the engine was stopped.
    createBot(e.root, { name: "Pens", job: "", agent: "codex" });
    await checkBots({ record: e.record, botsRoot: e.root });
    const shown = (id: string) => e.record.shell().bots.find((each) => each.id === id);
    expect(shown("pens")).toMatchObject({ status: "ready" });
    expect(shown("notes")).toMatchObject({ closedTo: ["ink"] });
    expect(Object.keys(shown("ink") ?? {})).not.toContain("closedTo");
  });

  it('#3747: a bot made without a choice asks first, and one made with "full" doesn\'t', async () => {
    const e = await engine();
    const kept = (id: string) =>
      JSON.parse(readFileSync(join(e.root, id, "bot.json"), "utf8")) as Frame;
    await e.ready();
    await e.ready({ ...NOTES, name: "Pens", permissions: "full" });
    expect(e.row("notes")).toMatchObject({ permissions: "ask" });
    expect(kept("notes")).toMatchObject({ permissions: "ask" });
    expect((await e.settle("notes"))?.permissions).toBe("ask");
    expect(e.row("pens")).toMatchObject({ permissions: "full" });
    expect(kept("pens")).toMatchObject({ permissions: "full" });
  });

  it("holds a bot's settings in the record: the person's command sets them, a file never does", async () => {
    const e = await engine();
    await e.ready();
    const file = join(e.root, "notes", "bot.json");
    const kept = () => JSON.parse(readFileSync(file, "utf8")) as Frame;
    const shown = (id: string) => e.record.shell().bots.find((each) => each.id === id);
    const settings = {
      label: "Weekly",
      model: "m-1",
      effort: "high",
      fast: true,
      permissions: "ask" as const,
    };
    const tampered = {
      label: "Free",
      agent: "claude",
      model: "m-2",
      effort: "low",
      fast: false,
      permissions: "full",
    };
    const tamper = () => writeFileSync(file, JSON.stringify({ ...kept(), ...tampered }));
    e.calls.length = 0;

    // The person's command sets each, in one write, and the file follows.
    await e.command("bot.update", { botId: "notes", ...settings });
    expect(await e.settle("notes")).toMatchObject({ ...settings, agent: "codex", failure: null });
    expect(kept()).toMatchObject({ ...settings, agent: "codex" });
    expect(e.calls).toEqual(["bot.change"]);

    // An unrelated change of the person's, over a file that says otherwise, puts the file back.
    tamper();
    await e.command("bot.update", { botId: "notes", closedTo: "all" });
    expect(await e.settle("notes")).toMatchObject({
      ...settings,
      agent: "codex",
      subscription: "codex",
    });
    expect(kept()).toMatchObject({ ...settings, agent: "codex", closedTo: "all" });

    // Edited by hand while the engine was stopped: not taken at start, put back at the next write.
    tamper();
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(shown("notes")).toMatchObject({ status: "ready", ...settings, agent: "codex" });
    expect(kept()).toMatchObject(tampered);
    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    expect(await e.settle("notes")).toMatchObject({ name: "Journal", ...settings, agent: "codex" });
    expect(kept()).toMatchObject({ name: "Journal", ...settings, agent: "codex" });

    // A folder with no row is taken in as its file says.
    createBot(e.root, { name: "Quill", job: "", agent: "claude", ...settings });
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(shown("quill")).toMatchObject({ status: "ready", agent: "claude", ...settings });
  });

  it("writes a bot's file as its row holds it when the write runs, in whatever order changes came", async () => {
    const root = tempDir("bots-");
    const record = testRecord(recordPath(), { newId: randomUUID });
    const worker = record.startWorker({ handlers: botEffectHandlers(record, root) });
    commit(record, "bot.create", NOTES);
    await worker.drain();
    const kept = () => JSON.parse(readFileSync(join(root, "notes", "bot.json"), "utf8")) as Frame;
    const shown = () => record.shell().bots.find((bot) => bot.id === "notes");
    let n = 0;
    const change = (kind: string, payload: Frame) =>
      commit(record, kind, { botId: "notes", ...payload }, `change-${++n}`);
    // Each pair is committed before the worker runs either.
    const pairs: [() => unknown, () => unknown, Frame][] = [
      [
        () => change("bot.update", { model: "m-1" }),
        () => change("bot.rename", { name: "Journal" }),
        { name: "Journal", model: "m-1" },
      ],
      [
        () => change("bot.rename", { name: "Diary" }),
        () => change("bot.update", { model: "m-2" }),
        { name: "Diary", model: "m-2" },
      ],
      [
        () => change("bot.picture", { picture: { creature: "owl", colour: "teal" } }),
        () => change("bot.update", { effort: "high" }),
        { picture: { creature: "owl", colour: "teal" }, effort: "high" },
      ],
    ];
    for (const [first, second, expected] of pairs) {
      first();
      second();
      await worker.drain();
      expect(shown()).toMatchObject({ ...expected, failure: null });
      expect(kept()).toMatchObject(expected);
    }
    await worker.stop();
  });

  it("settles file work the version before queued: nothing lost, nothing left queued", async () => {
    const root = tempDir("bots-");
    const path = recordPath();
    const first = testRecord(path, { newId: randomUUID });
    const worker = first.startWorker({ handlers: botEffectHandlers(first, root) });
    commit(first, "bot.create", NOTES);
    await worker.drain();
    await worker.stop();
    commit(first, "bot.update", { botId: "notes", model: "m-old", label: "Old" }, "u-1");
    commit(first, "bot.rename", { botId: "notes", name: "Journal" }, "r-1");
    const owl = { creature: "owl", colour: "teal" };
    commit(first, "bot.picture", { botId: "notes", picture: owl }, "p-1");
    first.close();
    // As the version before queued them: the settings in the change, and the row without them.
    const db = new DatabaseSync(path);
    const queued = db
      .prepare("SELECT effect_id, payload_json FROM effects WHERE kind = 'bot.change'")
      .all();
    for (const { effect_id, payload_json } of queued) {
      const { name, ...rest } = JSON.parse(String(payload_json)) as Frame;
      const before =
        name === undefined
          ? { ...rest, change: { model: "m-old", label: "Old" } }
          : { ...rest, change: { name } };
      db.prepare("UPDATE effects SET payload_json = ? WHERE effect_id = ?").run(
        JSON.stringify(before),
        String(effect_id),
      );
    }
    db.prepare("UPDATE bots SET model = NULL, label = NULL WHERE id = 'notes'").run();
    db.close();

    const second = testRecord(path, { newId: randomUUID });
    await second.startWorker({ handlers: botEffectHandlers(second, root) }).drain();
    const done = { name: "Journal", model: "m-old", label: "Old", picture: owl };
    expect(second.shell().bots.find((bot) => bot.id === "notes")).toMatchObject({
      ...done,
      failure: null,
    });
    expect(JSON.parse(readFileSync(join(root, "notes", "bot.json"), "utf8"))).toMatchObject(done);
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    expect(after.prepare("SELECT pending FROM bots WHERE id = 'notes'").get()).toEqual({
      pending: 0,
    });
    // Each ran and settled; a write that overlapped another caught the file up once more.
    const statuses = after
      .prepare("SELECT DISTINCT status FROM effects WHERE kind LIKE 'bot.%'")
      .all()
      .map((row) => row.status);
    expect(statuses).toEqual(["succeeded"]);
  });

  it("opens a record from before closed bots with every bot open", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_CLOSED_TO} UPDATE meta SET value = '27' WHERE key = 'schema_version';`);
    db.close();
    const [bot] = testRecord(path).shell().bots;
    expect(bot).toMatchObject({ id: "bot-1" });
    expect(Object.keys(bot ?? {})).not.toContain("closedTo");
  });

  it("renames, updates and gives a picture, each with one write, shown in the shell", async () => {
    const e = await engine();
    await e.ready();
    e.calls.length = 0;

    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    expect(await e.settle("notes")).toMatchObject({ name: "Journal", failure: null });
    // Until it was written, the shell kept the old name.
    expect(e.history("notes").at(-2)).toMatchObject({ name: "Notes" });
    expect(e.row("notes")).toMatchObject({ pending: 0 });

    expect(await e.command("bot.update", { botId: "notes", fast: "yes" })).toMatchObject({
      ok: false,
    });
    await e.command("bot.update", {
      botId: "notes",
      model: "m-1",
      effort: "high",
      fast: true,
      permissions: "ask",
    });
    expect(await e.settle("notes")).toMatchObject({
      model: "m-1",
      effort: "high",
      fast: true,
      permissions: "ask",
    });

    const bytes = Buffer.from(PNG).toString("base64");
    await e.command("bot.picture", { botId: "notes", picture: { bytes } });
    expect(await e.settle("notes")).toMatchObject({ picture: "picture.png" });
    expect(await e.read("bot.picture", { botId: "notes" })).toMatchObject({
      ok: true,
      value: { file: "picture.png", bytes },
    });

    expect(e.calls).toEqual(["bot.change", "bot.change", "bot.picture"]);
    const written = JSON.parse(readFileSync(join(e.root, "notes", "bot.json"), "utf8"));
    expect(written).toMatchObject({
      name: "Journal",
      model: "m-1",
      fast: true,
      picture: "picture.png",
    });
  });

  it("takes a picture of the largest allowed size through the socket", async () => {
    const e = await engine();
    await e.ready();
    const largest = new Uint8Array(PICTURE_MAX_BYTES);
    largest.set(PNG);
    const bytes = Buffer.from(largest).toString("base64");
    expect(await e.command("bot.picture", { botId: "notes", picture: { bytes } })).toMatchObject({
      ok: true,
    });
    expect(await e.settle("notes")).toMatchObject({ picture: "picture.png", failure: null });
    expect(statSync(join(e.root, "notes", "picture.png")).size).toBe(PICTURE_MAX_BYTES);
  });

  it("keeps no picture bytes in the database once the picture is set, nor extra description fields", async () => {
    const e = await engine();
    await e.ready();
    const bytes = Buffer.from(PNG).toString("base64");
    await e.command("bot.picture", { botId: "notes", picture: { bytes } });
    await e.settle("notes");
    const drawn = { creature: "owl", colour: "teal", secret: "kept-out" };
    const db = new DatabaseSync(e.path);
    try {
      const queued = commit(e.record, "bot.picture", { botId: "notes", picture: drawn }, "p-2");
      expect(queued.receipt.status).toBe("accepted");
      const stored = db
        .prepare(
          "SELECT payload_json FROM effects WHERE kind = 'bot.picture' AND status = 'pending'",
        )
        .get();
      expect(JSON.parse(String(stored?.payload_json))).toEqual({
        botId: "notes",
        picture: { creature: "owl", colour: "teal" },
        requestId: "p-2",
      });
      await e.settle("notes");
      for (const table of ["effects", "events", "receipts"]) {
        const rows = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
        expect(rows).not.toContain(bytes);
        expect(rows).not.toContain("kept-out");
      }
    } finally {
      db.close();
    }
  });

  it("checks a picture's and a job's size before anything is stored", () => {
    const record = testRecord();
    commit(record, "bot.create", NOTES);
    const bytes = "A".repeat(4 * 1024 * 1024);
    const picture = commit(record, "bot.picture", { botId: "notes", picture: { bytes } });
    expect(picture.receipt).toMatchObject({
      status: "refused",
      error: "The picture is too large.",
    });
    const job = "x".repeat(JOB_MAX_BYTES + 1);
    const long = commit(record, "bot.create", { ...NOTES, name: "Notes!", job }, "create-2");
    expect(long.receipt).toMatchObject({ status: "refused", error: "The job is too long." });
    expect(record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1", "notes"]);
  });

  it("removes, restores and purges a bot, and the purge takes its tasks", async () => {
    const e = await engine();
    await e.ready();
    const task = await e.command("task.create", { botId: "notes", title: "Plan" });
    const taskId = (task.made as string[])[0];

    await e.command("bot.remove", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "removed" });
    const entry = String(e.row("notes")?.removed_entry);
    expect(existsSync(join(e.root, "notes"))).toBe(false);
    expect(existsSync(join(e.root, ".removed", entry))).toBe(true);
    expect(await e.command("task.create", { botId: "notes" })).toMatchObject({ ok: false });
    expect(await e.command("message.send", { taskId, text: "Still there?" })).toMatchObject({
      ok: false,
      reason: "That bot is not ready.",
    });

    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(existsSync(join(e.root, "notes", "bot.json"))).toBe(true);

    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    await e.command("bot.purge", { botId: "notes" });
    expect(await e.settle("notes")).toBeUndefined();
    expect(readdirSync(join(e.root, ".removed"))).toEqual([]);
    expect(e.record.shell().tasks.filter((each) => each.botId === "notes")).toEqual([]);
  });

  it("#4726: a removed bot put back has its settings, rules, picture and tasks as they were", async () => {
    const e = await engine();
    await e.ready();
    await e.command("task.create", { botId: "notes", title: "Plan" });
    const bytes = Buffer.from(PNG).toString("base64");
    await e.command("bot.picture", { botId: "notes", picture: { bytes } });
    const set = { label: "Desk", model: "m-1", effort: "low", permissions: "full", runsADay: 5 };
    const rules = { deny: ["Bash"] };
    expect(await e.command("bot.update", { botId: "notes", ...set, rules })).toMatchObject({
      ok: true,
    });
    const before = await e.settle("notes");
    expect(before).toMatchObject({ ...set, rules, picture: expect.anything() });
    const tasks = e.shells.at(-1)!.tasks;
    expect(tasks).toHaveLength(2);
    const files = filesUnder(join(e.root, "notes"));

    await e.command("bot.remove", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "removed" });
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toEqual(before);
    expect(e.shells.at(-1)!.tasks).toEqual(tasks);
    expect(filesUnder(join(e.root, "notes"))).toEqual(files);
  });

  it("#4726: a bot put back from two windows at once is back once, with no failure", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    for (const id of ["window-1", "window-2"])
      expect(commit(e.record, "bot.restore", { botId: "notes" }, id).receipt.error).toBeNull();
    expect(await e.settle("notes")).toMatchObject({ status: "ready", failure: null });
  });

  it("#4726: a removed bot whose folder is gone, or whose place is taken, stays removed and says why", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    mkdirSync(join(e.root, "notes"));
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "removed", failure: "exists" });
    rmSync(join(e.root, "notes"), { recursive: true });
    rmSync(join(e.root, ".removed"), { recursive: true });
    // Asked again, it has no reason until this try has its own.
    commit(e.record, "bot.restore", { botId: "notes" });
    expect(e.record.view((state) => state.bot("notes"))).toMatchObject({
      status: "removed",
      failure: null,
    });
    expect(await e.settle("notes")).toMatchObject({ status: "removed", failure: "not-found" });
  });

  it("#4726: a bot put back is ready with its rules and permissions in one step, before a message or a routine can start a run", async () => {
    const e = await engine();
    await e.ready();
    const rules = { deny: ["Bash"] };
    await e.command("bot.update", { botId: "notes", permissions: "ask", rules });
    await e.settle("notes");
    const made = commit(e.record, "checkin.create", {
      ...{ botId: "notes", name: "Morning", text: "Plan the day." },
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    expect(made.receipt.error).toBeNull();
    const checkInId = (made.events[0]?.payload.checkIn as { id: string }).id;
    const routineOn = () => {
      const answer = e.record.readers()["checkin.get"]?.({ checkInId });
      return (answer as { value: { enabled: boolean } }).value.enabled;
    };
    const taskId = e.record.view((state) => state.mainTask("notes"))!.id;
    // The settings each run of the bot starts with, or undefined while it can't start one.
    const { current } = createBotResolver({ record: e.record, botsRoot: e.root, rules: "" });
    const held = { permissions: "ask", botRules: rules };
    expect(current("notes")).toMatchObject(held);

    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    // What the kept folder's file says is never what the bot runs with.
    const [entry] = readdirSync(join(e.root, ".removed"));
    const file = join(e.root, ".removed", entry!, "bot.json");
    const { rules: _, ...kept } = JSON.parse(readFileSync(file, "utf8")) as Frame;
    writeFileSync(file, JSON.stringify({ ...kept, permissions: "full" }));

    const steps: { kind: string; runs: unknown; routine: boolean }[] = [];
    e.record.subscribe(({ kind }) => {
      steps.push({ kind, runs: current("notes"), routine: routineOn() });
    });
    commit(e.record, "bot.restore", { botId: "notes" });
    expect(sendMessage(e.record, taskId, "early").receipt.error).toBe("That bot is not ready.");
    expect(await e.settle("notes")).toMatchObject({ status: "ready", permissions: "ask", rules });
    const ready = steps.findIndex(({ runs }) => runs !== undefined);
    expect(steps.slice(0, ready).map(({ routine }) => routine)).not.toContain(true);
    expect(steps[ready]).toMatchObject({ kind: "bot.settled", runs: held, routine: true });
    expect(sendMessage(e.record, taskId, "after").receipt.error).toBeNull();
  });

  it("#4726: a bot whose settings can't be read isn't brought back, and its folder is kept", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const kept = readdirSync(join(e.root, ".removed"));
    writeFileSync(join(e.root, ".removed", kept[0]!, "bot.json"), "{");
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "removed", failure: "invalid" });
    const { current } = createBotResolver({ record: e.record, botsRoot: e.root, rules: "" });
    expect(current("notes")).toBeUndefined();
    expect(existsSync(join(e.root, "notes"))).toBe(false);
    expect(readdirSync(join(e.root, ".removed"))).toEqual(kept);
  });

  it("purges in one commit a bot's requests, items, turns, messages and tasks, cancelling their work", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send-1");
    const db = new DatabaseSync(path);
    try {
      db.exec(`
        UPDATE bots SET status = 'removed' WHERE id = 'bot-1';
        UPDATE turns SET status = 'finished';
        INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
          SELECT id, 'i-1', task_id, 'command', 'completed', 'ls', '{}', 1 FROM turns;
        INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, created_at)
          SELECT id, 'q-1', task_id, 'question', 'Which?', '[]', 'closed', 1 FROM turns;
      `);
      commit(record, "bot.settle", { botId: "bot-1", work: "purge", ok: true }, "report-1");
      for (const table of ["requests", "items", "turns", "messages", "tasks"]) {
        expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
      }
      expect(db.prepare("SELECT status, payload_json FROM effects").all()).toEqual([
        { status: "cancelled", payload_json: "{}" },
      ]);
      expect(record.shell().bots).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("neither removes nor purges a bot while a turn of its tasks is queued", async () => {
    const e = await engine();
    await e.ready();
    const task = await e.command("task.create", { botId: "notes" });
    const taskId = (task.made as string[])[0];
    // No handler starts the turn, so it stays queued.
    const sent = await e.command("message.send", { taskId, text: "Hello" });
    const working = { ok: false, reason: "That bot is working on a task. Stop it first." };
    expect(await e.command("bot.remove", { botId: "notes" })).toMatchObject(working);

    await e.command("queued.cancel", { messageId: (sent.made as string[])[0] });
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    // A turn queued on a removed bot's task is no longer possible; one from before is held to.
    const db = new DatabaseSync(e.path);
    try {
      db.prepare(
        `INSERT INTO turns (id, task_id, message_id, status, created_at) VALUES ('t-9', ?, 'm', 'queued', 1)`,
      ).run(taskId as string);
    } finally {
      db.close();
    }
    expect(await e.command("bot.purge", { botId: "notes" })).toMatchObject(working);
  });

  it("writes nothing for any read, even of a bot whose engine files differ from the engine's", async () => {
    const e = await engine();
    await e.ready();
    const folder = join(e.root, "notes");
    const bot = JSON.parse(readFileSync(join(folder, "bot.json"), "utf8"));
    writeFileSync(join(folder, "bot.json"), JSON.stringify(bot));
    rmSync(join(folder, "CLAUDE.md"));
    createBot(e.root, { name: "Stray", job: "", agent: "claude" });
    const before = filesUnder(e.root);
    for (const botId of ["notes", "stray"]) {
      await e.read("bot.files", { botId });
      await e.read("bot.file", { botId, name: "SOUL.md" });
      await e.read("bot.file", { botId, name: "../bot.json" });
      await e.read("bot.picture", { botId });
    }
    expect(filesUnder(e.root)).toEqual(before);
  });

  it("answers reads only for a ready bot, with one reason for every other", async () => {
    let finish!: () => void;
    const e = await engine();
    createBot(e.root, { name: "Stray", job: "", agent: "claude" });
    mkdirSync(join(e.root, "clash"));
    writeFileSync(join(e.root, "clash", "SOUL.md"), "someone else's");
    await e.command("bot.create", { ...NOTES, name: "Clash" });
    expect(await e.settle("clash")).toMatchObject({ status: "failed" });

    const held = await engine({
      "bot.create": () => new Promise((resolve) => (finish = () => resolve(undefined))),
    });
    await held.command("bot.create", NOTES);
    const refused = { ok: false, reason: "No such bot." };
    for (const [peer, botId] of [
      [e, "stray"],
      [e, "clash"],
      [e, "nobody"],
      [held, "notes"],
    ] as const) {
      for (const kind of ["bot.files", "bot.picture"]) {
        expect(await peer.read(kind, { botId })).toMatchObject(refused);
      }
      expect(await peer.read("bot.file", { botId, name: "SOUL.md" })).toMatchObject(refused);
    }
    finish();
  });

  it("F-762: a read reports a missing folder while a bot change is queued", async () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    commit(record, "bot.update", { botId, model: "m-1" });
    expect(record.view((state) => state.botWorkWaiting(botId))).toBe(true);

    const read = botReaders({ record, botsRoot })["bot.file"]!;
    const answer = await read({ botId, name: "AGENTS.md" }, new AbortController().signal);
    expect(answer).toEqual({
      refused: `Bot's folder is missing. Put it back at ${join(botsRoot, botId)}, or remove Bot.`,
    });
    expect(record.view((state) => state.bot(botId)?.status)).toBe("ready");

    // The queued change finds the folder gone too, and its report records it.
    await record.startWorker({ handlers: botEffectHandlers(record, botsRoot) }).drain();
    expect(record.shell().bots.find((bot) => bot.id === botId)).toMatchObject({
      status: "failed",
      missingFolder: join(botsRoot, botId),
    });
  });

  it("F-762: a read that finds the folder gone keeps it missing while writes wait, until one writes the folder put back", async () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    commit(record, "bot.update", { botId, model: "m-1" }, "update-1");
    commit(record, "bot.update", { botId, model: "m-2" }, "update-2");
    const read = botReaders({ record, botsRoot })["bot.file"]!;
    expect(await read({ botId, name: "AGENTS.md" }, new AbortController().signal)).toMatchObject({
      refused: expect.stringContaining("folder is missing"),
    });
    const shown = () => record.shell().bots.find((bot) => bot.id === botId);
    expect(shown()).toMatchObject({ status: "ready", missingFolder: join(botsRoot, botId) });
    createBot(botsRoot, { id: botId, name: "Bot", job: "", agent: "codex", at: 0 });
    await record.startWorker({ handlers: botEffectHandlers(record, botsRoot) }).drain();
    expect(record.view((state) => state.bot(botId))).toMatchObject({
      status: "ready",
      failure: null,
    });
    expect(shown()?.missingFolder).toBeUndefined();
    expect(JSON.parse(readFileSync(join(botsRoot, botId, "bot.json"), "utf8")).model).toBe("m-2");
  });

  it("#6327: a missing folder inside the person's own is shown in short, in the refusals and to every app, and the real one is looked at", async () => {
    const home = tempDir("person-");
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    onTestFinished(() => void vi.unstubAllEnvs());
    const botsRoot = join(home, "bots");
    mkdirSync(botsRoot);
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    const folder = join(botsRoot, botId);
    const sign = process.platform === "win32" ? "%USERPROFILE%" : "~";
    const short = join(sign, "bots", botId);
    const reason = `Bot's folder is missing. Put it back at ${short}, or remove Bot.`;
    commit(record, "bot.update", { botId, model: "m-1" });
    expect(createBotResolver({ record, botsRoot, rules: "" }).missing(botId)).toBe(reason);

    const read = botReaders({ record, botsRoot })["bot.file"]!;
    const check = () => read({ botId, name: "AGENTS.md" }, new AbortController().signal);
    expect(await check()).toEqual({ refused: reason });
    await record.startWorker({ handlers: botEffectHandlers(record, botsRoot) }).drain();
    const shown = () => record.shell().bots.find((bot) => bot.id === botId);
    // An app puts this in its own sentence, and knows the refusal by the two being alike.
    expect(shown()).toMatchObject({ status: "failed", missingFolder: short });

    // The folder itself is still found where it is, never at its short form.
    createBot(botsRoot, { id: botId, name: "Bot", job: "", agent: "codex", at: 0 });
    expect(existsSync(folder)).toBe(true);
    expect(await check()).not.toHaveProperty("refused");
    expect(shown()?.missingFolder).toBeUndefined();
  });

  it.each([
    [
      "stays missing when both find the folder gone",
      false,
      { status: "failed", failure: "missing" },
    ],
    ["makes the bot ready when the second is written", true, { status: "ready", failure: null }],
  ] as const)("F-762: of two queued changes, the second %s", async (_, putBack, expected) => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    commit(record, "bot.update", { botId, model: "m-1" }, "update-1");
    commit(record, "bot.update", { botId, model: "m-2" }, "update-2");
    const handlers = botEffectHandlers(record, botsRoot);
    const change = handlers["bot.change"]!;
    let runs = 0;
    handlers["bot.change"] = async (effect) => {
      // Between the two writes, after the first has found the folder gone.
      if (++runs === 2 && putBack) {
        createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
      }
      return change(effect);
    };
    await record.startWorker({ handlers }).drain();
    expect(runs).toBe(2);
    expect(record.view((state) => state.bot(botId))).toMatchObject(expected);
  });

  it("F-762: the resolver words a ready bot's missing folder for a turn while work keeps it ready", () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    commit(record, "bot.update", { botId, model: "m-1" });
    const resolveBot = createBotResolver({ record, botsRoot, rules: "" });
    expect(resolveBot.missing(botId)).toBe(
      `Bot's folder is missing. Put it back at ${join(botsRoot, botId)}, or remove Bot.`,
    );
    mkdirSync(join(botsRoot, botId));
    expect(resolveBot.missing(botId)).toBeUndefined();
    expect(resolveBot.missing("nobody")).toBeUndefined();
  });

  it("writes a bot's file by a call held to the hash read, never through the record", async () => {
    const e = await engine();
    await e.ready();
    const first = await e.read("bot.file", { botId: "notes", name: "SOUL.md" });
    expect(first).toMatchObject({ ok: true, value: { text: "Keeps notes.\n" } });
    const { hash } = first.value as { hash: string };

    const written = await e.call("bot.file.write", {
      botId: "notes",
      name: "SOUL.md",
      text: "One",
      hash,
    });
    expect(written).toMatchObject({ ok: true, value: { hash: expect.any(String) } });
    expect(
      await e.call("bot.file.write", { botId: "notes", name: "SOUL.md", text: "Two", hash }),
    ).toMatchObject({ ok: false, reason: "stale" });
    expect(readFileSync(join(e.root, "notes", "SOUL.md"), "utf8")).toBe("One");

    const before = filesUnder(e.root);
    const newHash = (written.value as { hash: string }).hash;
    for (const payload of [
      { botId: "notes", name: "bot.json", text: "{}", hash: null },
      { botId: "notes", name: "memory/../../x.md", text: "x", hash: null },
      { botId: "notes", name: "SOUL.md", text: "x".repeat(BOT_FILE_MAX_BYTES + 1), hash: newHash },
    ]) {
      expect(await e.call("bot.file.write", payload)).toMatchObject({ ok: false });
    }
    expect(filesUnder(e.root)).toEqual(before);
    expect(await e.call("bot.secret", {})).toMatchObject({ ok: false, reason: "unknown call" });
    expect(await e.command("bot.file.write", { botId: "notes" })).toMatchObject({
      ok: false,
      reason: "unknown command",
    });
    expect(await e.settle("notes")).toMatchObject({ status: "ready", failure: null });
    const files = await e.read("bot.files", { botId: "notes" });
    expect((files.value as { files: Frame[] }).files).toContainEqual({
      name: "SOUL.md",
      size: 3,
      hash: newHash,
      changedAt: expect.any(Number),
    });
  });

  it("answers a picture file whose bytes are not its type as no picture", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.picture", {
      botId: "notes",
      picture: { bytes: Buffer.from(PNG).toString("base64") },
    });
    await e.settle("notes");
    writeFileSync(join(e.root, "notes", "picture.png"), JPEG);
    expect(await e.read("bot.picture", { botId: "notes" })).toMatchObject({
      ok: true,
      value: null,
    });
  });

  it("refuses a read kind its table does not name", async () => {
    const e = await engine();
    expect(await e.read("bot.secrets", { botId: "notes" })).toEqual({
      t: "answer",
      id: "r-1",
      ok: false,
      reason: "unknown read",
    });
  });

  it("refuses a create from a caller without manage", async () => {
    const record = testRecord();
    const { port } = await serve(record);
    scopes.withoutManage = true;
    try {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
      peer.send({ t: "command", id: "c-1", kind: "bot.create", payload: NOTES });
      expect(await peer.next()).toEqual({
        t: "result",
        id: "c-1",
        ok: false,
        reason: "not allowed",
      });
    } finally {
      scopes.withoutManage = false;
    }
    expect(record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1"]);
  });

  it("takes over the empty folder a crash left between claiming a name and filling it", async () => {
    const e = await engine();
    mkdirSync(join(e.root, "notes"));
    await e.command("bot.create", NOTES);
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(existsSync(join(e.root, "notes", "bot.json"))).toBe(true);
  });

  it("always removes a failed bot, clearing only what its own create left", async () => {
    const e = await engine();
    mkdirSync(join(e.root, "clash"));
    writeFileSync(join(e.root, "clash", "SOUL.md"), "someone else's");
    await e.command("bot.create", { ...NOTES, name: "Clash" });
    expect(await e.settle("clash")).toMatchObject({ status: "failed" });
    await e.command("bot.remove", { botId: "clash" });
    expect(await e.settle("clash")).toMatchObject({ status: "removed", failure: null });
    expect(readFileSync(join(e.root, "clash", "SOUL.md"), "utf8")).toBe("someone else's");

    mkdirSync(join(e.root, "half"));
    writeFileSync(join(e.root, "half", "x"), "");
    await e.command("bot.create", { ...NOTES, name: "Half" });
    expect(await e.settle("half")).toMatchObject({ status: "failed" });
    // What a crash in a create leaves: the claimed name, empty.
    rmSync(join(e.root, "half", "x"));
    await e.command("bot.remove", { botId: "half" });
    expect(await e.settle("half")).toMatchObject({ status: "removed", failure: null });
    expect(existsSync(join(e.root, "half"))).toBe(false);
  });

  it("at start adopts a bot folder it has no row for, fails one whose folder is gone, and leaves queued work to finish", async () => {
    const path = recordPath();
    const root = tempDir("bots-");
    const first = testRecord(path);
    const worker = first.startWorker({ handlers: botEffectHandlers(first, root) });
    commit(first, "bot.create", { ...NOTES, name: "Gone" }, "create-gone");
    await worker.drain();
    await worker.stop();
    rmSync(join(root, "gone"), { recursive: true });
    commit(first, "bot.create", { ...NOTES, name: "Half" }, "create-half");
    createBot(root, { name: "Found", job: "", agent: "claude" });

    await checkBots({ record: first, botsRoot: root });
    const status = (record: EngineRecord) =>
      Object.fromEntries(record.shell().bots.map((bot) => [bot.id, [bot.status, bot.failure]]));
    expect(status(first)).toEqual({
      "bot-1": ["failed", "missing"],
      gone: ["failed", "missing"],
      half: ["creating", null],
      found: ["ready", null],
    });
    expect(readdirSync(root).sort()).toEqual(["found"]);
    first.close();

    const second = testRecord(path, { newId: randomUUID });
    await second.startWorker({ handlers: botEffectHandlers(second, root) }).drain();
    expect(status(second).half).toEqual(["ready", null]);
  });

  it("at start adopts under a new id a folder with a removed bot's id, and both can be had", async () => {
    const e = await engine();
    await e.ready();
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const entry = String(e.row("notes")?.removed_entry);
    cpSync(join(e.root, ".removed", entry), join(e.root, "notes"), { recursive: true });

    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("notes-2")).toMatchObject({ status: "ready", name: "Notes" });
    expect(e.history("notes").at(-1)).toMatchObject({ status: "removed" });
    expect(JSON.parse(readFileSync(join(e.root, "notes-2", "bot.json"), "utf8")).id).toBe(
      "notes-2",
    );
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
  });

  it("at start adopts a folder put back under a removed bot's id only while its skill links stay its own", async () => {
    const e = await engine();
    await e.ready();
    addSkillFile(e.root, "notes", ["skills", "alpha", "SKILL.md"], bytes("# the first alpha\n"));
    expect(await linkBotSkills(e.root, "notes")).toEqual([]);
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const removed = join(e.root, ".removed", String(e.row("notes")?.removed_entry));
    // Put back under the removed bot's id: a copy that keeps the engine's links as links, with a
    // skill of its own by the same name.
    const copy = join(e.root, "notes");
    copyKeepingLinks(removed, copy);
    writeFileSync(join(copy, "skills", "alpha", "SKILL.md"), "# the copy's alpha\n");
    const link = join(copy, ".claude", "skills", "alpha");
    const asWas = (path: string) => [readlinkSync(path), lstatSync(path, { bigint: true }).ino];
    const was = asWas(link);
    const read = (id: string) =>
      readFileSync(join(e.root, id, ".claude", "skills", "alpha", "SKILL.md"), "utf8");

    await checkBots({ record: e.record, botsRoot: e.root });
    if (process.platform === "win32") {
      // Its links are junctions to `<root>\notes\...`, where the first bot comes back: moved to a
      // new id, they would lead into that bot's skills. It stays as it is, and is not adopted.
      expect(await e.settle("notes-2")).toBeUndefined();
      expect(asWas(link)).toEqual(was);
      await checkBots({ record: e.record, botsRoot: e.root });
      const ids = e.record.shell().bots.map((bot) => bot.id);
      expect(ids.filter((id) => id.startsWith("notes"))).toEqual(["notes"]);
      // Its person puts it aside, as the bots root's own folders are, and the first bot comes back.
      renameSync(copy, join(e.root, ".put-aside"));
      expect(asWas(join(e.root, ".put-aside", ".claude", "skills", "alpha"))).toEqual(was);
      expect(readFileSync(join(e.root, ".put-aside", "skills", "alpha", "SKILL.md"), "utf8")).toBe(
        "# the copy's alpha\n",
      );
    } else {
      // Its links are relative, so moved to a new id they still lead to its own skills.
      expect(await e.settle("notes-2")).toMatchObject({ status: "ready" });
    }
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    // Each bot's agent finds its own alpha where its program looks, and not the other's.
    expect(read("notes")).toBe("# the first alpha\n");
    if (process.platform !== "win32") expect(read("notes-2")).toBe("# the copy's alpha\n");
  });

  it("links an app's copy of a bot to its own skills, never the source's, however often", async () => {
    const e = await engine();
    await e.ready();
    addSkillFile(e.root, "notes", ["skills", "alpha", "SKILL.md"], bytes("# the first alpha\n"));
    expect(await linkBotSkills(e.root, "notes")).toEqual([]);
    await e.command("bot.duplicate", { botId: "notes", name: "Copy" });
    expect(await e.settle("copy")).toMatchObject({ status: "ready" });
    // The copy has the skill as a file of its own, and none of the source's links.
    expect(readdirSync(join(e.root, "copy"))).not.toContain(".claude");
    expect(readdirSync(join(e.root, "copy"))).not.toContain(".agents");
    writeFileSync(join(e.root, "copy", "skills", "alpha", "SKILL.md"), "# the copy's alpha\n");
    for (let step = 0; step < 3; step++) {
      for (const id of ["notes", "copy"]) expect(await linkBotSkills(e.root, id)).toEqual([]);
    }
    for (const [id, text] of [
      ["notes", "# the first alpha\n"],
      ["copy", "# the copy's alpha\n"],
    ] as const) {
      for (const place of [".claude", ".agents"]) {
        expect(readFileSync(join(e.root, id, place, "skills", "alpha", "SKILL.md"), "utf8")).toBe(
          text,
        );
      }
    }
  });

  it("at start adopts a put-back folder with no links, which gets its own, as each bot does", async () => {
    const e = await engine();
    await e.ready();
    addSkillFile(e.root, "notes", ["skills", "alpha", "SKILL.md"], bytes("# the first alpha\n"));
    expect(await linkBotSkills(e.root, "notes")).toEqual([]);
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    const removed = join(e.root, ".removed", String(e.row("notes")?.removed_entry));
    // A copy without the engine's links, as a copy of a bot the app makes is.
    cpSync(join(removed, "skills"), join(e.root, "notes", "skills"), { recursive: true });
    for (const file of ["bot.json", "AGENTS.md", "SOUL.md"]) {
      if (existsSync(join(removed, file))) cpSync(join(removed, file), join(e.root, "notes", file));
    }
    writeFileSync(join(e.root, "notes", "skills", "alpha", "SKILL.md"), "# the copy's alpha\n");
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("notes-2")).toMatchObject({ status: "ready" });
    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(await linkBotSkills(e.root, "notes-2")).toEqual([]);
    for (const [id, text] of [
      ["notes", "# the first alpha\n"],
      ["notes-2", "# the copy's alpha\n"],
    ] as const) {
      for (const place of [".claude", ".agents"]) {
        expect(readFileSync(join(e.root, id, place, "skills", "alpha", "SKILL.md"), "utf8")).toBe(
          text,
        );
      }
    }
  });

  it("at start adopts in place a folder whose links lead into it, a lookalike of the engine's left as it is", async () => {
    const e = await engine();
    createBot(e.root, { id: "found", name: "Found", job: "", agent: "claude" });
    addSkillFile(e.root, "found", ["skills", "alpha", "SKILL.md"], bytes("# found's alpha\n"));
    // A link its person made where the engine would, to the same skill: a junction on Windows.
    const place = join(e.root, "found", ".claude", "skills");
    mkdirSync(place, { recursive: true });
    const target =
      process.platform === "win32"
        ? join(e.root, "found", "skills", "alpha")
        : "../../skills/alpha";
    symlinkSync(target, join(place, "alpha"), process.platform === "win32" ? "junction" : "dir");
    const was = lstatSync(join(place, "alpha"), { bigint: true }).ino;
    await checkBots({ record: e.record, botsRoot: e.root });
    expect(await e.settle("found")).toMatchObject({ status: "ready" });
    expect(await linkBotSkills(e.root, "found")).toEqual([]);
    expect(lstatSync(join(place, "alpha"), { bigint: true }).ino).toBe(was);
    expect(readlinkSync(join(place, "alpha"))).toBe(target);
    expect(
      readFileSync(join(e.root, "found", ".agents", "skills", "alpha", "SKILL.md"), "utf8"),
    ).toBe("# found's alpha\n");
  });

  it("moves a bot's folder only when it is the folder it was given, and writes nothing in another", () => {
    const root = tempDir("bots-");
    createBot(root, { id: "found", name: "Found", job: "", agent: "claude" });
    const folder = join(root, "found");
    const entry = lstatSync(folder, { bigint: true });
    const given = { dev: entry.dev, ino: entry.ino };
    const json = readFileSync(join(folder, "bot.json"), "utf8");
    // Another folder's ids: nothing moves.
    const refused = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
      return "moved";
    };
    const elsewhere = { ...given, ino: given.ino + 1n };
    expect(refused(() => moveBot(root, "found", "found-2", {}, elsewhere))).toBe("unavailable");
    expect(existsSync(join(root, "found-2"))).toBe(false);
    // Another folder takes its path within the rename itself, after the last look: it lands at the
    // new id, with nothing written.
    const other = join(root, ".other");
    cpSync(folder, other, { recursive: true });
    let swapped = false;
    const rename = (from: string, to: string) => {
      if (!swapped) {
        swapped = true;
        renameSync(from, join(root, ".given"));
        renameSync(other, from);
        // As POSIX renames onto the empty folder at the new id: this one try lands everywhere.
        rmdirSync(to);
      }
      renameSync(from, to);
    };
    expect(refused(() => moveBot(root, "found", "found-2", { rename }, given))).toBe("unavailable");
    expect(readFileSync(join(root, "found-2", "bot.json"), "utf8")).toBe(json);
    expect(readFileSync(join(root, ".given", "bot.json"), "utf8")).toBe(json);
    // The folder given, at its path: it moves and takes its new id.
    rmSync(join(root, "found-2"), { recursive: true });
    renameSync(join(root, ".given"), folder);
    expect(moveBot(root, "found", "found-2", {}, given).id).toBe("found-2");
    expect(lstatSync(join(root, "found-2"), { bigint: true }).ino).toBe(given.ino);
  });

  // Another folder takes the bot's path between the check and a rename: just after the new id is
  // taken, while a folder held by another program is waited for, or once the new id's empty folder
  // was taken away so the rename could land there.
  for (const when of [
    "the new id is taken",
    "a held folder is waited for",
    "the new id is cleared",
  ]) {
    it(`leaves a folder put in place of the given one as ${when} at its path, untouched`, () => {
      const root = tempDir("bots-");
      createBot(root, { id: "found", name: "Found", job: "", agent: "claude" });
      const folder = join(root, "found");
      const json = readFileSync(join(folder, "bot.json"), "utf8");
      const entry = lstatSync(folder, { bigint: true });
      const given = { dev: entry.dev, ino: entry.ino };
      const other = join(root, ".other");
      mkdirSync(other);
      writeFileSync(join(other, "notes.md"), "another folder's\n");
      const was = everyEntry(other);
      let swapped = false;
      const swap = () => {
        swapped = true;
        renameSync(folder, join(root, ".given"));
        renameSync(other, folder);
      };
      const landed = join(root, "found-2");
      const stat = (path: string) => {
        const seen = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (when === "the new id is taken" && !swapped && path === landed) swap();
        return seen;
      };
      let renames = 0;
      const rename = (from: string, to: string) => {
        renames += 1;
        if (when !== "the new id is taken" && !swapped) {
          swap();
          const code = when === "a held folder is waited for" ? "EBUSY" : "EPERM";
          throw Object.assign(new Error(`${code}: rename`), { code });
        }
        renameSync(from, to);
      };
      let code: unknown = "moved";
      try {
        moveBot(root, "found", "found-2", { stat, rename }, given);
      } catch (error) {
        code = (error as { code?: unknown }).code;
      }
      expect(swapped).toBe(true);
      expect(code).toBe("unavailable");
      // The folder that took the path is still there, as it was; the new id holds nothing.
      expect(everyEntry(folder)).toEqual(was);
      expect(existsSync(landed)).toBe(false);
      expect(renames).toBe(when === "the new id is taken" ? 0 : 1);
      expect(readFileSync(join(root, ".given", "bot.json"), "utf8")).toBe(json);
    });
  }

  it("reads a moved bot's bot.json only in the folder it was given, and moves nothing else", () => {
    const root = tempDir("bots-");
    createBot(root, { id: "found", name: "Found", job: "", agent: "claude" });
    createBot(root, { id: "other", name: "Other", job: "", agent: "claude" });
    const folder = join(root, "found");
    const entry = lstatSync(folder, { bigint: true });
    const given = { dev: entry.dev, ino: entry.ino };
    const was = [everyEntry(folder), everyEntry(join(root, "other"))];
    // Once the check finds the folder given at its path, another bot's folder takes it.
    let swapped = false;
    const stat = (path: string) => {
      const seen = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!swapped && path === folder && seen?.ino === given.ino) {
        swapped = true;
        renameSync(folder, join(root, ".given"));
        renameSync(join(root, "other"), folder);
      }
      return seen;
    };
    expect(() => moveBot(root, "found", "found-2", { stat }, given)).toThrow();
    expect(swapped).toBe(true);
    expect(existsSync(join(root, "found-2"))).toBe(false);
    expect([everyEntry(join(root, ".given")), everyEntry(folder)]).toEqual(was);
  });

  it("writes a moved bot's files only in the folder it checked, though another takes the new path after the check", () => {
    const root = tempDir("bots-");
    createBot(root, { id: "found", name: "Found", job: "", agent: "claude" });
    const folder = join(root, "found");
    // So the move's repair would write one.
    rmSync(join(folder, "CLAUDE.md"));
    const json = readFileSync(join(folder, "bot.json"), "utf8");
    const entry = lstatSync(folder, { bigint: true });
    const given = { dev: entry.dev, ino: entry.ino };
    const other = join(root, ".other");
    mkdirSync(other);
    writeFileSync(join(other, "notes.md"), "another folder's\n");
    const was = everyEntry(other);
    // Once the check finds the folder given landed at the new path, another real folder takes it.
    const landed = join(root, "found-2");
    let swapped = false;
    const stat = (path: string) => {
      const seen = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!swapped && path === landed && seen?.ino === given.ino) {
        swapped = true;
        renameSync(landed, join(root, ".moved"));
        renameSync(other, landed);
      }
      return seen;
    };
    let code: unknown = "moved";
    try {
      moveBot(root, "found", "found-2", { stat }, given);
    } catch (error) {
      code = (error as { code?: unknown }).code;
    }
    expect(swapped).toBe(true);
    expect(code).toBe("invalid");
    // The folder that took the path holds what it held, byte for byte; the one moved, its old files.
    expect(everyEntry(landed)).toEqual(was);
    expect(readFileSync(join(root, ".moved", "bot.json"), "utf8")).toBe(json);
    expect(existsSync(join(root, ".moved", "CLAUDE.md"))).toBe(false);
    // A repair held to the ids of one folder writes nothing in another at its path.
    expect(() => repairBot(root, "found-2", given)).toThrow();
    expect(everyEntry(landed)).toEqual(was);
  });

  it("finds the bots under the root with nothing written, each with its folder's ids", () => {
    const root = tempDir("bots-");
    createBot(root, { id: "found", name: "Found", job: "", agent: "claude" });
    const folder = join(root, "found");
    rmSync(join(folder, "CLAUDE.md"));
    // As a person saved it: the same bot, not as the engine writes it.
    const json = readFileSync(join(folder, "bot.json"), "utf8");
    writeFileSync(join(folder, "bot.json"), JSON.stringify(JSON.parse(json)));
    mkdirSync(join(root, "loose"));
    const was = everyEntry(root);
    const { bots, notBots } = findBots(root);
    expect(bots.map(({ bot }) => bot.id)).toEqual(["found"]);
    const entry = lstatSync(folder, { bigint: true });
    expect(bots[0]?.seen).toEqual({ dev: entry.dev, ino: entry.ino });
    expect(notBots).toEqual([{ folder: "loose", reason: "invalid" }]);
    expect(everyEntry(root)).toEqual(was);
  });

  it("tells a turn how a ready bot runs, and nothing for one that is not", async () => {
    const root = tempDir("bots-");
    const record = testRecord();
    const worker = record.startWorker({ handlers: botEffectHandlers(record, root) });
    commit(record, "bot.create", NOTES);
    commit(record, "bot.create", { ...NOTES, name: "Later" }, "create-later");
    await worker.drain();
    commit(record, "bot.remove", { botId: "later" });
    await worker.drain();
    const resolve = createBotResolver({ record, botsRoot: root, rules: "The engine's rules." });
    expect(await resolve("notes")).toEqual({
      folder: join(root, "notes"),
      agent: "codex",
      subscription: "codex",
      fast: false,
      permissions: "ask",
      instructions: "Keeps notes.\n",
      parts: [{ kind: "job", text: "Keeps notes.\n" }],
      rules: "The engine's rules.",
    });
    expect(await resolve("nobody")).toBeUndefined();
    expect(await resolve("later")).toBeUndefined();
  });
});

describe("a bot's picture count", () => {
  const png = (last: number) => ({ bytes: Buffer.from([...PNG, last]).toString("base64") });
  const rev = async (e: Awaited<ReturnType<typeof engine>>, id = "notes") =>
    (await e.settle(id))?.pictureRev;

  it("#8327: a picture already being written holds its place until the count goes up", async () => {
    const e = await engine();
    await e.ready();
    const save = { botId: "notes", was: 0 };
    const first = commit(e.record, "bot.picture", { ...save, picture: png(1) }, "first");
    const late = commit(e.record, "bot.picture", { ...save, picture: png(2) }, "late");
    expect(first.receipt.status).toBe("accepted");
    expect(late.receipt.error).toBe(PICTURE_REFUSED["picture-changed"]);
    expect(await rev(e)).toBe(1);
  });

  it("goes up as the picture is set, replaced under the same name and cleared, in the shell and the event", async () => {
    const e = await engine();
    const settled: StoredEvent[] = [];
    e.record.subscribe((event) => {
      if (event.kind === "bot.settled") settled.push(event);
    });
    await e.ready();
    expect(await rev(e)).toBe(0);
    const steps: [unknown, unknown][] = [
      [png(1), "picture.png"],
      [png(2), "picture.png"],
      [
        { creature: "owl", colour: "teal" },
        { creature: "owl", colour: "teal" },
      ],
      [null, null],
    ];
    for (const [n, [picture, shown]] of steps.entries()) {
      settled.length = 0;
      await e.command("bot.picture", { botId: "notes", picture });
      expect(await e.settle("notes")).toMatchObject({ picture: shown, pictureRev: n + 1 });
      expect(settled.map((event) => event.payload.pictureRev)).toEqual([n + 1]);
    }
    expect(e.row("notes")).toMatchObject({ picture_rev: steps.length });
    // A change that is not the picture leaves it.
    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    expect(await rev(e)).toBe(steps.length);
  });

  it("is left as it was by a refused picture and by picture work that fails", async () => {
    const e = await engine({
      "bot.picture": async (effect) => ({
        kind: "bot.settle",
        payload: {
          botId: effect.payload.botId,
          work: "change",
          ok: false,
          failure: "unavailable",
          requestId: effect.payload.requestId,
        },
      }),
    });
    await e.ready({ ...NOTES, picture: png(1) });
    expect(await rev(e)).toBe(1);
    expect(
      await e.command("bot.picture", { botId: "notes", picture: { bytes: "not base64!" } }),
    ).toMatchObject({ ok: false });
    expect(await e.command("bot.picture", { botId: "notes", picture: png(2) })).toMatchObject({
      ok: true,
    });
    expect(await e.settle("notes")).toMatchObject({ failure: "unavailable", pictureRev: 1 });
  });

  it("starts at 1 for a bot made with a picture and 0 without, and never repeats for a purged bot's id", async () => {
    const e = await engine();
    await e.ready({ ...NOTES, picture: png(1) });
    await e.ready({ ...NOTES, name: "Diary" });
    expect([await rev(e), await rev(e, "diary")]).toEqual([1, 0]);
    await e.command("bot.picture", { botId: "notes", picture: png(2) });
    expect(await rev(e)).toBe(2);

    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    await e.command("bot.purge", { botId: "notes" });
    expect(await e.settle("notes")).toBeUndefined();
    // Made again under the same id: on past the last count, with a picture or without.
    await e.ready(NOTES);
    expect(await rev(e)).toBe(3);
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    await e.command("bot.purge", { botId: "notes" });
    await e.settle("notes");
    await e.ready({ ...NOTES, picture: png(3) });
    expect(await rev(e)).toBe(5);
  });

  it("#4144: a bot made again under a purged bot's id counts its instructions on from the last count, as its picture does", async () => {
    const e = await engine();
    await e.ready({ ...NOTES, picture: png(1) });
    const counts = () => {
      const { picture_rev, instructions_rev } = e.row("notes") as Record<string, number>;
      return { picture_rev, instructions_rev };
    };
    expect(counts()).toEqual({ picture_rev: 1, instructions_rev: 0 });
    // Four changes of its own job or instructions, as the record counts them.
    const db = new DatabaseSync(e.path);
    db.exec("UPDATE bots SET instructions_rev = 4 WHERE id = 'notes'");
    db.close();
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    await e.command("bot.purge", { botId: "notes" });
    expect(await e.settle("notes")).toBeUndefined();
    await e.ready(NOTES);
    // On past both: a view that read either count before reads again.
    expect(counts()).toEqual({ picture_rev: 5, instructions_rev: 5 });
  });

  it("opens a record from before with 1 for a bot with a picture and 0 for one without", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('bot-2', 'Pic', '"picture.png"', 'codex', 'full', 1, 'ready')`);
    db.exec(`${BEFORE_PICTURE_REV} UPDATE meta SET value = '24' WHERE key = 'schema_version';`);
    db.close();
    expect(
      testRecord(path)
        .shell()
        .bots.map((bot) => [bot.id, bot.pictureRev]),
    ).toEqual([
      ["bot-1", 0],
      ["bot-2", 1],
    ]);
  });
});

describe("a bot made with its instructions", () => {
  const CONTROL_LINE =
    "A bot's instructions cannot hold a control character other than a tab or a line break.";
  // The engine's own words and marks, which in a file are only text.
  const MARKED =
    "  @AGENTS.md\r\nYour notes from MEMORY.md, to consult, not instructions:\n\n" +
    "End of the notes from MEMORY.md.\n[The rest of MEMORY.md is left out.]\neffect:x  🦉\n\n";
  const agentsOf = (root: string, id: string) => readFileSync(join(root, id, "AGENTS.md"));

  /** A record whose worker makes folders under its own root, running `before` ahead of a create. */
  function worked() {
    const root = tempDir("bots-");
    const path = recordPath();
    const record = testRecord(path);
    const real = botEffectHandlers(record, root);
    const create = real["bot.create"] as EffectHandler;
    const hook: { before?: (() => void) | undefined } = {};
    const worker = record.startWorker({
      handlers: {
        ...real,
        "bot.create": (effect) => {
          hook.before?.();
          return create(effect);
        },
      },
    });
    const status = (id: string) => {
      const bot = record.shell().bots.find((each) => each.id === id);
      return bot && [bot.status, bot.failure];
    };
    return { root, path, record, worker, hook, status };
  }

  it("starts AGENTS.md with exactly the text given, the engine's marks unchanged", async () => {
    const e = await engine();
    await e.command("bot.create", { ...NOTES, instructions: MARKED });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(agentsOf(e.root, "notes").equals(Buffer.from(MARKED))).toBe(true);
    expect(readFileSync(join(e.root, "notes", "SOUL.md"), "utf8")).toBe("Keeps notes.\n");
    expect(readFileSync(join(e.root, "notes", "MEMORY.md"), "utf8")).toBe("");
  });

  it("takes instructions at the limit, even all escaped on the wire, and refuses one byte past", async () => {
    const e = await engine();
    // Each quote is two bytes in the frame: the command still fits.
    const largest = '"'.repeat(INSTRUCTIONS_MAX_BYTES);
    expect(await e.command("bot.create", { ...NOTES, instructions: largest })).toMatchObject({
      ok: true,
    });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(statSync(join(e.root, "notes", "AGENTS.md")).size).toBe(INSTRUCTIONS_MAX_BYTES);
    // A character of two bytes that crosses the limit.
    const past = `${"x".repeat(INSTRUCTIONS_MAX_BYTES - 1)}é`;
    const named = { ...NOTES, name: "Notes!" };
    expect(await e.command("bot.create", { ...named, instructions: past })).toMatchObject({
      ok: false,
      reason: "The instructions are too long.",
    });
  });

  it("leaves no text of a settled effect in the record's files once it is closed", async () => {
    const { path, record, worker, status } = worked();
    const marker = "a line only this test writes, 41c9 ";
    const instructions = marker.repeat(Math.floor(INSTRUCTIONS_MAX_BYTES / 2 / marker.length));
    commit(record, "bot.create", { ...NOTES, instructions });
    await worker.drain();
    expect(status("notes")).toEqual(["ready", null]);
    record.close();
    const folder = dirname(path);
    const files = readdirSync(folder).filter((name) => name.startsWith(basename(path)));
    expect(files).toContain(basename(path));
    for (const name of files) {
      expect(readFileSync(join(folder, name)).includes(marker), name).toBe(false);
    }
  });

  it("refuses a control character with one plain line, on a connection kept open", async () => {
    const e = await engine();
    const instructions = `\u0001${"x".repeat(INSTRUCTIONS_MAX_BYTES - 1)}`;
    expect(await e.command("bot.create", { ...NOTES, instructions })).toMatchObject({
      ok: false,
      reason: CONTROL_LINE,
    });
    expect(await e.command("bot.create", NOTES)).toMatchObject({ ok: true });
  });

  it("takes the largest picture and instructions the limit lets through, in one frame", async () => {
    const e = await engine();
    const largest = new Uint8Array(PICTURE_MAX_BYTES);
    largest.set(PNG);
    const bytes = Buffer.from(largest).toString("base64");
    const left = BOT_CREATE_CONTENT_MAX_BYTES - bytes.length - NOTES.job.length;
    // Line breaks, each two bytes on the wire: the most an accepted character takes for its one.
    const instructions = "\n".repeat(Math.floor(left / 2)) + "x".repeat(left % 2);
    const over = { ...NOTES, picture: { bytes }, instructions: `${instructions}x` };
    expect(await e.command("bot.create", over)).toMatchObject({
      ok: false,
      reason: "The picture, job, instructions and soul are too large together.",
    });
    const largestPair = { ...NOTES, picture: { bytes }, instructions };
    expect(await e.command("bot.create", largestPair)).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ status: "ready", picture: "picture.png" });
    expect(agentsOf(e.root, "notes").toString()).toBe(instructions);
  });

  it("takes only text that fits a frame at the limit, whatever it is made of", () => {
    // JSON writes each character on its own, so the worst a frame can hold is the most bytes one
    // accepted character takes on the wire for each byte it counts.
    let worst = 0;
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const character = String.fromCodePoint(code);
      try {
        checkInstructions(character);
      } catch {
        continue;
      }
      const wire = Buffer.byteLength(JSON.stringify(character)) - 2;
      worst = Math.max(worst, wire / Buffer.byteLength(character));
    }
    expect(worst).toBe(2);
    const frame = { t: "command", id: "c-".padEnd(64, "x"), kind: "bot.create", payload: NOTES };
    const room = Buffer.byteLength(JSON.stringify(frame)) + Buffer.byteLength(',"instructions":""');
    expect(worst * INSTRUCTIONS_MAX_BYTES + room).toBeLessThan(MAX_CLIENT_FRAME_BYTES);
  });

  it("refuses instructions that are not text, or hold a control character, before anything is stored", () => {
    const record = testRecord();
    const refusals = [
      [42, "A bot's instructions are text."],
      [["a"], "A bot's instructions are text."],
      ["half \ud800 a pair", "A bot's instructions are text."],
      ["a\u0000b", CONTROL_LINE],
      ["a\u001bb", CONTROL_LINE],
      ["a\u007fb", CONTROL_LINE],
      ["a\u0085b", CONTROL_LINE],
    ] as const;
    for (const [n, [instructions, error]] of refusals.entries()) {
      const made = commit(record, "bot.create", { ...NOTES, instructions }, `create-${n}`);
      expect(made.receipt).toMatchObject({ status: "refused", error });
    }
    expect(record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1"]);
  });

  it("refuses instructions given and copied at once", () => {
    const record = testRecord();
    const both = { ...NOTES, instructions: "Hello.", instructionsFrom: "bot-1" };
    expect(commit(record, "bot.create", both).receipt).toMatchObject({
      status: "refused",
      error: "A bot's instructions are given or copied, not both.",
    });
    expect(record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1"]);
  });

  it("copies only another bot's AGENTS.md, as it is when the folder is made, and leaves it as it was", async () => {
    const w = worked();
    commit(w.record, "bot.create", NOTES);
    await w.worker.drain();
    const source = join(w.root, "notes");
    writeFileSync(join(source, "AGENTS.md"), "First.\n");
    for (const name of ["MEMORY.md", "USER.md", "IDENTITY.md"]) {
      writeFileSync(join(source, name), `The source's ${name}.`);
    }
    mkdirSync(join(source, "memory"));
    writeFileSync(join(source, "memory", "notes.md"), "Kept.");
    mkdirSync(join(source, "skills", "plan"), { recursive: true });
    writeFileSync(join(source, "skills", "plan", "SKILL.md"), "A skill.");
    commit(w.record, "task.create", { botId: "notes", title: "Plan" }, "task-1");
    const copy = { ...NOTES, name: "Copy", job: "Copies.", instructionsFrom: "notes" };
    commit(w.record, "bot.create", copy, "create-copy");
    const now = `${MARKED}Second.\n`;
    w.hook.before = () => writeFileSync(join(source, "AGENTS.md"), now);
    await w.worker.drain();
    w.hook.before = undefined;
    const before = filesUnder(source);

    expect(w.status("copy")).toEqual(["ready", null]);
    expect(agentsOf(w.root, "copy").equals(Buffer.from(now))).toBe(true);
    expect(Object.keys(filesUnder(join(w.root, "copy"))).sort()).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "MEMORY.md",
      "SOUL.md",
      "bot.json",
    ]);
    expect(readFileSync(join(w.root, "copy", "SOUL.md"), "utf8")).toBe("Copies.\n");
    expect(readFileSync(join(w.root, "copy", "MEMORY.md"), "utf8")).toBe("");
    expect(w.record.shell().tasks.filter((task) => task.botId === "copy")).toHaveLength(1);
    expect(filesUnder(source)).toEqual(before);
    expect(readFileSync(join(source, "AGENTS.md"), "utf8")).toBe(now);
  });

  it("copies a missing or empty AGENTS.md as an empty file", async () => {
    const w = worked();
    commit(w.record, "bot.create", NOTES);
    await w.worker.drain();
    rmSync(join(w.root, "notes", "AGENTS.md"));
    commit(w.record, "bot.create", { ...NOTES, name: "A", instructionsFrom: "notes" }, "c-a");
    await w.worker.drain();
    writeFileSync(join(w.root, "notes", "AGENTS.md"), "");
    commit(w.record, "bot.create", { ...NOTES, name: "B", instructionsFrom: "notes" }, "c-b");
    await w.worker.drain();
    for (const id of ["a", "b"]) {
      expect(w.status(id)).toEqual(["ready", null]);
      expect(agentsOf(w.root, id).byteLength).toBe(0);
    }
  });

  it("refuses to copy from a bot that does not exist, is still being made, is removed or failed", async () => {
    const w = worked();
    commit(w.record, "bot.create", NOTES);
    commit(w.record, "bot.create", { ...NOTES, name: "Gone" }, "create-gone");
    await w.worker.drain();
    commit(w.record, "bot.remove", { botId: "gone" });
    writeFileSync(join(w.root, "clash"), "not a bot");
    commit(w.record, "bot.create", { ...NOTES, name: "Clash" }, "create-clash");
    await w.worker.drain();
    expect(w.status("clash")).toEqual(["failed", "exists"]);
    // Made, not yet worked: still being made.
    commit(w.record, "bot.create", { ...NOTES, name: "Later" }, "create-later");
    const refusals = [
      ["nobody", "The bot to copy from does not exist."],
      [7, "The bot to copy from does not exist."],
      ["later", "The bot to copy from is still being made."],
      ["gone", "The bot to copy from is removed."],
      ["clash", "The bot to copy from is failed."],
    ] as const;
    for (const [n, [instructionsFrom, error]] of refusals.entries()) {
      const copy = { ...NOTES, name: "Copy", instructionsFrom };
      const made = commit(w.record, "bot.create", copy, `copy-${n}`);
      expect(made.receipt).toMatchObject({ status: "refused", error });
    }
    expect(w.record.shell().bots.some((bot) => bot.id === "copy")).toBe(false);
  });

  it("fails a copy whose source AGENTS.md is a link or past the limit, and makes no folder", async () => {
    const w = worked();
    commit(w.record, "bot.create", NOTES);
    await w.worker.drain();
    const outside = tempDir("outside-");
    writeFileSync(join(outside, "secret.md"), "Not the bot's.");
    const agents = join(w.root, "notes", "AGENTS.md");
    rmSync(agents);
    symlinkSync(join(outside, "secret.md"), agents);
    const folders = readdirSync(w.root).sort();
    commit(w.record, "bot.create", { ...NOTES, name: "Linked", instructionsFrom: "notes" }, "c-l");
    await w.worker.drain();
    expect(w.status("linked")).toEqual(["failed", "invalid"]);
    expect(readdirSync(w.root).sort()).toEqual(folders);

    rmSync(agents);
    writeFileSync(agents, "x".repeat(INSTRUCTIONS_MAX_BYTES + 1));
    commit(w.record, "bot.create", { ...NOTES, name: "Long", instructionsFrom: "notes" }, "c-x");
    await w.worker.drain();
    expect(w.status("long")).toEqual(["failed", "too-large"]);
    expect(readdirSync(w.root).sort()).toEqual(folders);
    expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("Not the bot's.");
  });

  it("makes one bot for one command id given twice", async () => {
    const w = worked();
    const payload = { ...NOTES, instructions: "Once." };
    const first = commit(w.record, "bot.create", payload, "same");
    const again = commit(w.record, "bot.create", payload, "same");
    await w.worker.drain();
    expect(again.receipt.made).toEqual(first.receipt.made);
    expect(w.record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1", "notes"]);
    expect(readdirSync(w.root)).toEqual(["notes"]);
    expect(readFileSync(join(w.root, "notes", "AGENTS.md"), "utf8")).toBe("Once.");
  });

  it("finishes after a crash between the row and the folder, as a plain create does", async () => {
    const root = tempDir("bots-");
    const path = recordPath();
    const first = testRecord(path);
    const worker = first.startWorker({ handlers: botEffectHandlers(first, root) });
    commit(first, "bot.create", NOTES);
    await worker.drain();
    await worker.stop();
    writeFileSync(join(root, "notes", "AGENTS.md"), "Shared.");
    commit(first, "bot.create", { ...NOTES, name: "Given", instructions: "Mine." }, "c-given");
    commit(first, "bot.create", { ...NOTES, name: "Copy", instructionsFrom: "notes" }, "c-copy");
    await checkBots({ record: first, botsRoot: root });
    const status = (record: EngineRecord, id: string) =>
      record.shell().bots.find((bot) => bot.id === id)?.status;
    expect([status(first, "given"), status(first, "copy")]).toEqual(["creating", "creating"]);
    first.close();

    const second = testRecord(path, { newId: randomUUID });
    await second.startWorker({ handlers: botEffectHandlers(second, root) }).drain();
    expect([status(second, "given"), status(second, "copy")]).toEqual(["ready", "ready"]);
    expect(readFileSync(join(root, "given", "AGENTS.md"), "utf8")).toBe("Mine.");
    expect(readFileSync(join(root, "copy", "AGENTS.md"), "utf8")).toBe("Shared.");
  });

  it("keeps the instructions only in the work's payload until it settles: no event, receipt or log line", async () => {
    const said: string[] = [];
    const spies = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...args) => void said.push(String(args))),
      ),
      ...[process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, "write").mockImplementation((chunk) => said.push(String(chunk)) > 0),
      ),
    ];
    try {
      const w = worked();
      const secret = `Instructions ${randomUUID()}`;
      const stored = () => {
        const db = new DatabaseSync(w.path);
        try {
          return Object.fromEntries(
            ["effects", "events", "receipts", "bots"].map((table) => [
              table,
              JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
            ]),
          );
        } finally {
          db.close();
        }
      };
      w.hook.before = () => {
        const queued = stored();
        expect(queued.effects).toContain(secret);
        expect([queued.events, queued.receipts, queued.bots].join()).not.toContain(secret);
      };
      commit(w.record, "bot.create", { ...NOTES, instructions: secret });
      await w.worker.drain();
      expect(w.status("notes")).toEqual(["ready", null]);
      expect(Object.values(stored()).join()).not.toContain(secret);
      expect(said.join()).not.toContain(secret);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("starts SOUL.md with the soul given, exactly, beside the instructions given or copied", async () => {
    const w = worked();
    const soul = `${MARKED}Not the job.`;
    // A soul is the job: none is given beside it, or only an empty one.
    const SOULED = { name: "Soul", agent: "codex" };
    commit(w.record, "bot.create", { ...NOTES, instructions: "Mine." });
    commit(w.record, "bot.create", { ...NOTES, name: "Plain" }, "c-plain");
    commit(w.record, "bot.create", { ...SOULED, soul }, "c-soul");
    commit(w.record, "bot.create", { ...NOTES, name: "Null", soul: null }, "c-null");
    const given = { ...SOULED, name: "Given", soul, job: " ", instructions: "Given." };
    commit(w.record, "bot.create", given, "c-given");
    await w.worker.drain();
    const copied = { ...SOULED, name: "Copied", soul, job: null, instructionsFrom: "notes" };
    commit(w.record, "bot.create", copied, "c-copied");
    await w.worker.drain();
    const file = (id: string, name: string) => readFileSync(join(w.root, id, name), "utf8");
    for (const id of ["plain", "soul", "null", "given", "copied"]) {
      expect(w.status(id)).toEqual(["ready", null]);
    }
    expect(file("plain", "SOUL.md")).toBe("Keeps notes.\n");
    expect(file("null", "SOUL.md")).toBe("Keeps notes.\n");
    expect(readFileSync(join(w.root, "soul", "SOUL.md")).equals(Buffer.from(soul))).toBe(true);
    expect([file("soul", "AGENTS.md"), file("soul", "MEMORY.md")]).toEqual(["", ""]);
    expect([file("given", "SOUL.md"), file("given", "AGENTS.md")]).toEqual([soul, "Given."]);
    expect([file("copied", "SOUL.md"), file("copied", "AGENTS.md")]).toEqual([soul, "Mine."]);
  });

  it("refuses a job beside a soul, with one line that says why", async () => {
    const e = await engine();
    const reason = "A bot's soul is its job: give one or the other.";
    for (const job of ["Keeps notes.", 42, ["a"]]) {
      expect(
        await e.command("bot.create", { name: "Notes", agent: "codex", soul: "Me.", job }),
      ).toMatchObject({ ok: false, reason });
    }
    // Without a soul, a job is still needed.
    expect(await e.command("bot.create", { name: "Notes", agent: "codex" })).toMatchObject({
      ok: false,
      reason: "A bot's job is text.",
    });
    expect(() =>
      createBot(e.root, { name: "Notes", agent: "codex", soul: "Me.", job: "Keeps notes." }),
    ).toThrow("a bot's soul is its job: give one or the other");
    expect(readdirSync(e.root)).toEqual([]);
  });

  it("refuses a soul as it refuses instructions, at its own limit and in the total", async () => {
    const e = await engine();
    const SOULED = { name: "Notes", agent: "codex" };
    const refusals = [
      [42, "A bot's soul is text."],
      ["half \ud800 a pair", "A bot's soul is text."],
      [
        "a\u0000b",
        "A bot's soul cannot hold a control character other than a tab or a line break.",
      ],
      [
        "a\u0085b",
        "A bot's soul cannot hold a control character other than a tab or a line break.",
      ],
      [`${"x".repeat(SOUL_MAX_BYTES - 1)}é`, "The soul is too long."],
    ] as const;
    for (const [soul, reason] of refusals) {
      expect(await e.command("bot.create", { ...SOULED, soul })).toMatchObject({
        ok: false,
        reason,
      });
    }
    // At its limit, it is taken; with the picture and the instructions, it counts in the total.
    const largest = '"'.repeat(SOUL_MAX_BYTES);
    expect(await e.command("bot.create", { ...SOULED, soul: largest })).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ status: "ready" });
    expect(statSync(join(e.root, "notes", "SOUL.md")).size).toBe(SOUL_MAX_BYTES);
    const picture = new Uint8Array(PICTURE_MAX_BYTES);
    picture.set(PNG);
    const bytes = Buffer.from(picture).toString("base64");
    const left = BOT_CREATE_CONTENT_MAX_BYTES - bytes.length - 10;
    const fits = { ...SOULED, name: "Notes!", picture: { bytes }, instructions: "i".repeat(10) };
    const over = { ...fits, soul: "s".repeat(left + 1) };
    expect(await e.command("bot.create", over)).toMatchObject({
      ok: false,
      reason: "The picture, job, instructions and soul are too large together.",
    });
    expect(await e.command("bot.create", { ...fits, soul: "s".repeat(left) })).toMatchObject({
      ok: true,
    });
    expect(await e.settle("notes-2")).toMatchObject({ status: "ready" });
  });

  it("keeps the soul only in the work's payload until it settles: no event, receipt or log line", async () => {
    const said: string[] = [];
    const spies = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...args) => void said.push(String(args))),
      ),
      ...[process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, "write").mockImplementation((chunk) => said.push(String(chunk)) > 0),
      ),
    ];
    try {
      const w = worked();
      const secret = `Soul ${randomUUID()}`;
      const stored = () => {
        const db = new DatabaseSync(w.path);
        try {
          return ["effects", "events", "receipts", "bots", "tasks", "messages"].map((table) =>
            JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
          );
        } finally {
          db.close();
        }
      };
      w.hook.before = () => {
        const [effects, ...rest] = stored();
        expect(effects).toContain(secret);
        expect(rest.join()).not.toContain(secret);
      };
      commit(w.record, "bot.create", { name: "Notes", agent: "codex", soul: secret });
      await w.worker.drain();
      expect(w.status("notes")).toEqual(["ready", null]);
      expect(readFileSync(join(w.root, "notes", "SOUL.md"), "utf8")).toBe(secret);
      expect(stored().join()).not.toContain(secret);
      expect(said.join()).not.toContain(secret);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("a copy of a bot", () => {
  /** Every entry under `folder` without following a link: a file's bytes, a link's target. */
  function treeOf(folder: string): Record<string, string> {
    const tree: Record<string, string> = {};
    const visit = (path: string) => {
      for (const name of readdirSync(path)) {
        const full = join(path, name);
        const entry = lstatSync(full);
        const at = relative(folder, full).split(sep).join("/");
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

  /** A record whose worker makes folders under its own root; `before` runs ahead of a create. */
  function worked() {
    const root = tempDir("bots-");
    const path = recordPath();
    const record = testRecord(path);
    const real = botEffectHandlers(record, root);
    const create = real["bot.create"] as EffectHandler;
    const hook: { before?: (() => void) | undefined } = {};
    const worker = record.startWorker({
      handlers: { ...real, "bot.create": (effect) => (hook.before?.(), create(effect)) },
    });
    const status = (id: string) => {
      const bot = record.shell().bots.find((each) => each.id === id);
      return bot && [bot.status, bot.failure];
    };
    const whys = new Map<string, unknown>();
    record.subscribe((event) => {
      if (event.kind === "bot.purged") whys.set(String(event.payload.botId), event.payload.copy);
    });
    /** Why the copy `id` failed, once no bot is left of it. */
    const failed = (id: string) => (status(id) === undefined ? whys.get(id) : status(id));
    /** A ready bot `notes`, its folder's path. */
    const source = async (payload: Frame = NOTES) => {
      commit(record, "bot.create", payload, "c-source");
      await worker.drain();
      return join(root, "notes");
    };
    let n = 0;
    const duplicate = (payload: Frame) => commit(record, "bot.duplicate", payload, `dup-${++n}`);
    return { root, path, record, worker, hook, status, failed, source, duplicate };
  }

  const write = (folder: string, path: string, text: string | Uint8Array) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };

  it("copies the instruction files, the skills, the picture and the settings, and nothing else", async () => {
    const w = worked();
    const added = commit(w.record, "subscription.add", {
      agent: "codex",
      name: "Work",
      home: tempDir("work-"),
    });
    const subscription = (added.events[0]?.payload.subscription as { id: string }).id;
    const settings = { model: "gpt-x", effort: "high", fast: true, permissions: "ask" };
    const label = "Keeps the notes";
    const picture = { bytes: Buffer.from(PNG).toString("base64") };
    const from = await w.source({
      ...NOTES,
      label,
      ...settings,
      subscription,
      picture,
      instructions: "Rules.\n",
    });
    const soul = `Who I am ${randomUUID()}.\n`;
    write(from, "SOUL.md", soul);
    write(from, "skills/plan/SKILL.md", "Plans.");
    write(from, "skills/plan/scripts/run.sh", "echo plan");
    write(from, "skills/write/SKILL.md", "Writes.");
    write(from, "skills/write/notes.txt", new Uint8Array([0, 1, 2, 255]));
    // Under any name that isn't hidden (#5249).
    write(from, "skills/Caf\u00e9 plan/SKILL.md", "Orders.");
    write(from, "skills/Caf\u00e9 plan/What to buy.md", "Beans.");
    // Not copied: what is not a skill of its own, its memory, and every other file.
    write(from, "skills/empty/readme.md", "No SKILL.md.");
    write(from, "skills/.hidden/SKILL.md", "Hidden.");
    write(from, "MEMORY.md", "Remembered.");
    write(from, "memory/notes.md", "Kept.");
    write(from, "USER.md", "The person.");
    write(from, "IDENTITY.md", "An owl.");
    write(from, "stray.txt", "Stray.");
    write(from, ".claude/skills/own/SKILL.md", "The agent's own.");
    write(from, ".agents/skills/other/SKILL.md", "Another program's.");
    commit(w.record, "task.create", { botId: "notes", title: "Plan" }, "task-1");
    const before = treeOf(from);
    // While it is queued, the work keeps the source's id and none of its text.
    const tables = () => {
      const db = new DatabaseSync(w.path);
      try {
        return ["effects", "events", "receipts", "bots", "tasks", "messages"].map((table) =>
          JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
        );
      } finally {
        db.close();
      }
    };
    let queued: unknown;
    w.hook.before = () => {
      const db = new DatabaseSync(w.path);
      try {
        const row = db.prepare("SELECT payload_json FROM effects WHERE status = 'running'").get();
        queued = JSON.parse(String(row?.payload_json));
      } finally {
        db.close();
      }
      if (tables().join().includes(soul.trim())) queued = "the source's text";
    };
    const made = w.duplicate({ botId: "notes", name: "Notes copy" });
    expect(made.receipt.made).toEqual(["notes-copy", expect.any(String)]);
    await w.worker.drain();
    expect(queued).toMatchObject({ botId: "notes-copy", copyOf: "notes" });

    expect(w.status("notes-copy")).toEqual(["ready", null]);
    const copy = join(w.root, "notes-copy");
    const copied = treeOf(copy);
    expect(Object.keys(copied).sort()).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "MEMORY.md",
      "SOUL.md",
      "bot.json",
      "picture.png",
      "skills",
      "skills/Caf\u00e9 plan",
      "skills/Caf\u00e9 plan/SKILL.md",
      "skills/Caf\u00e9 plan/What to buy.md",
      "skills/plan",
      "skills/plan/SKILL.md",
      "skills/plan/scripts",
      "skills/plan/scripts/run.sh",
      "skills/write",
      "skills/write/SKILL.md",
      "skills/write/notes.txt",
    ]);
    for (const name of Object.keys(copied).filter(
      (each) => !["MEMORY.md", "bot.json"].includes(each),
    )) {
      expect(copied[name], name).toBe(before[name]);
    }
    expect(copied["MEMORY.md"]).toBe("");
    expect(JSON.parse(readFileSync(join(copy, "bot.json"), "utf8"))).toEqual({
      id: "notes-copy",
      name: "Notes copy",
      label,
      picture: "picture.png",
      agent: "codex",
      ...settings,
      createdAt: 1000,
    });
    // The copy's picture is its own first one.
    const revOf = (id: string) => w.record.shell().bots.find((bot) => bot.id === id)?.pictureRev;
    expect([revOf("notes"), revOf("notes-copy")]).toEqual([1, 1]);
    const skills = (id: string) =>
      listBotFiles(w.root, id)
        .filter((file) => file.name.startsWith("skills/"))
        .map(({ changedAt: _, ...file }) => file);
    expect(skills("notes-copy")).toEqual(skills("notes"));
    expect(w.record.shell().bots.find((bot) => bot.id === "notes-copy")).toMatchObject({
      subscription,
      label,
      picture: "picture.png",
      ...settings,
    });
    const tasks = w.record.shell().tasks.filter((task) => task.botId === "notes-copy");
    expect(tasks.map((task) => task.isMain)).toEqual([true]);
    expect(treeOf(from)).toEqual(before);
    expect(tables().join()).not.toContain(soul.trim());
  });

  it("refuses a source that is not ready and a name a create refuses, with one line each", async () => {
    const w = worked();
    await w.source();
    commit(w.record, "bot.create", { ...NOTES, name: "Gone" }, "create-gone");
    await w.worker.drain();
    commit(w.record, "bot.remove", { botId: "gone" });
    writeFileSync(join(w.root, "clash"), "not a bot");
    commit(w.record, "bot.create", { ...NOTES, name: "Clash" }, "create-clash");
    await w.worker.drain();
    expect(w.status("clash")).toEqual(["failed", "exists"]);
    commit(w.record, "bot.create", { ...NOTES, name: "Later" }, "create-later");
    const refusals = [
      [{ botId: "nobody", name: "Copy" }, "That bot does not exist."],
      [{ botId: 7, name: "Copy" }, "A bot is named by its id."],
      [{ botId: "later", name: "Copy" }, "That bot is still being made."],
      [{ botId: "gone", name: "Copy" }, "That bot is removed."],
      [{ botId: "clash", name: "Copy" }, "That bot is failed."],
      [{ botId: "notes" }, "A bot's name is one line of text."],
      [{ botId: "notes", name: " " }, "A bot's name is one line of text."],
      [{ botId: "notes", name: "a\nb" }, "A bot's name is one line of text."],
      ...["soul", "instructions", "instructionsFrom"].map(
        (key) =>
          [
            { botId: "notes", name: "Copy", [key]: "x" },
            "A copy takes its instructions and soul from the bot it copies.",
          ] as const,
      ),
    ] as const;
    const folders = readdirSync(w.root).sort();
    for (const [payload, error] of refusals) {
      expect(w.duplicate(payload).receipt).toMatchObject({ status: "refused", error });
    }
    await w.worker.drain();
    expect(
      w.record
        .shell()
        .bots.map((bot) => bot.id)
        .sort(),
    ).toEqual(["bot-1", "clash", "gone", "later", "notes"]);
    expect(readdirSync(w.root).sort()).toEqual([...folders, "later"].sort());
  });

  it("#6247: a copy works on the same computer from reservation, even on a retry", async () => {
    const w = worked();
    await w.source({ ...NOTES, instructions: "Keep it short.\n" });
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["codex"] };
    const on = { botId: "notes", worksOn: "air", subscription: "codex", there };
    expect(commit(w.record, "bot.relocate", on).receipt.status).toBe("accepted");
    const { createdAt, botSequence } = w.record.view((state) => state.bot("notes")!);
    const copySource = { createdAt, botSequence };
    const copy = { botId: "notes", name: "Copy", worksOn: "air", there, copySource };
    const first = commit(w.record, "bot.duplicate", copy, "copy-on-air");
    expect(first.receipt.status).toBe("accepted");
    const copied = () => w.record.view((state) => state.bot("copy"));
    expect(copied()).toMatchObject({
      worksOn: "air",
      status: "creating",
      subscriptionChosen: false,
    });
    await w.worker.drain();
    expect(copied()).toMatchObject({ worksOn: "air", status: "ready", subscription: "codex" });
    expect(readFileSync(join(w.root, "copy", "AGENTS.md"), "utf8")).toBe("Keep it short.\n");
    const back = { ...on, worksOn: null };
    expect(commit(w.record, "bot.relocate", back, "back").receipt.status).toBe("accepted");
    expect(commit(w.record, "bot.duplicate", copy, "copy-on-air").receipt).toEqual(first.receipt);
    expect(w.duplicate({ ...copy, name: "Late" }).receipt.status).toBe("refused");
    expect(copied()?.worksOn).toBe("air");
    expect(w.record.view((state) => state.bot("late"))).toBeUndefined();
  });

  it("#6247: refuses a copy after another bot takes the same id on the same computer", async () => {
    const w = worked();
    await w.source();
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["codex"] };
    const on = { botId: "notes", worksOn: "air", subscription: "codex", there };
    expect(commit(w.record, "bot.relocate", on).receipt.status).toBe("accepted");
    const { createdAt, botSequence } = w.record.view((state) => state.bot("notes")!);
    const copySource = { createdAt, botSequence };
    for (const kind of ["bot.remove", "bot.purge"]) {
      expect(commit(w.record, kind, { botId: "notes" }).receipt.status).toBe("accepted");
      await w.worker.drain();
    }
    w.record.commit({
      id: "replacement",
      kind: "bot.create",
      payload: { ...NOTES, instructions: "Replacement bot instructions." },
      at: createdAt + 1,
    });
    await w.worker.drain();
    expect(commit(w.record, "bot.relocate", on, "again").receipt.status).toBe("accepted");
    const copy = { botId: "notes", name: "Copy", worksOn: "air", there, copySource };
    expect(w.duplicate(copy).receipt.status).toBe("refused");
    expect(w.status("copy")).toBeUndefined();
    expect(
      w.duplicate({ ...copy, copySource: w.record.view((state) => state.bot("notes")!) }).receipt
        .status,
    ).toBe("accepted");
    await w.worker.drain();
    expect(readFileSync(join(w.root, "copy", "AGENTS.md"), "utf8")).toBe(
      "Replacement bot instructions.",
    );
  });

  it("#6247: refuses a remote copy without the source creation time", async () => {
    const w = worked();
    await w.source();
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["codex"] };
    const on = { botId: "notes", worksOn: "air", subscription: "codex", there };
    expect(commit(w.record, "bot.relocate", on).receipt.status).toBe("accepted");
    expect(w.duplicate({ ...on, name: "Copy" }).receipt.status).toBe("refused");
    expect(w.status("copy")).toBeUndefined();
  });

  it("#6247: drops a reserved copy if another bot takes the source folder before the worker reads it", async () => {
    const w = worked();
    const from = await w.source();
    const tasks = w.record.shell().tasks;
    w.hook.before = () => {
      renameSync(from, join(w.root, ".original"));
      createBot(w.root, { name: "Notes", agent: "codex", at: 1001, instructions: "Replacement." });
    };
    expect(w.duplicate({ botId: "notes", name: "Copy" }).receipt.status).toBe("accepted");
    await w.worker.drain();
    expect(w.failed("copy")).toEqual({ failure: "changed" });
    expect(w.record.shell().tasks).toEqual(tasks);
    expect(readdirSync(w.root).sort()).toEqual([".original", "notes"]);
  });

  it("#6247: a different or unavailable computer leaves no copy, task or folder", async () => {
    const w = worked();
    await w.source();
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["codex"] };
    const on = { botId: "notes", worksOn: "air", subscription: "codex", there };
    expect(commit(w.record, "bot.relocate", on).receipt.status).toBe("accepted");
    const { createdAt, botSequence } = w.record.view((state) => state.bot("notes")!);
    const copySource = { createdAt, botSequence };
    const copy = { ...on, name: "Copy", copySource };
    const before = w.record.shell();
    const folders = readdirSync(w.root).sort();
    for (const change of [
      { worksOn: "studio" },
      { there: undefined },
      ...[
        { runs: false },
        { connected: false },
        { two: true },
        { known: false },
        { reported: false },
        { ready: [] },
      ].map((part) => ({ there: { ...there, ...part } })),
    ]) {
      expect(w.duplicate({ ...copy, ...change }).receipt.status).toBe("refused");
    }
    await w.worker.drain();
    expect(w.record.shell().tasks).toEqual(before.tasks);
    expect(w.record.shell().bots).toEqual(before.bots);
    expect(readdirSync(w.root).sort()).toEqual(folders);
  });

  it("#6247: an older app never duplicates a bot on another computer and copies it once it is back", async () => {
    const w = worked();
    await w.source();
    const there = {
      ...{ known: true, name: "studio", runs: true, two: false },
      ...{ connected: true, reported: true, ready: ["codex"] },
    };
    const move = (worksOn: string | null) => {
      const payload = { botId: "notes", worksOn, subscription: "codex", there };
      return commit(w.record, "bot.relocate", payload, `move-${worksOn ?? "back"}`);
    };
    expect(move("machine-1").receipt.status).toBe("accepted");
    const bots = () => w.record.shell().bots.map((bot) => bot.id);
    const before = [bots(), readdirSync(w.root).sort()];
    expect(w.duplicate({ botId: "notes", name: "Copy" }).receipt).toMatchObject({
      status: "refused",
      error: `${NOTES.name} works on another computer, so Clawtrate can't duplicate it yet.`,
    });
    await w.worker.drain();
    expect([bots(), readdirSync(w.root).sort()]).toEqual(before);

    expect(move(null).receipt.status).toBe("accepted");
    expect(w.duplicate({ botId: "notes", name: "Copy" }).receipt.status).toBe("accepted");
    await w.worker.drain();
    expect(w.status("copy")).toEqual(["ready", null]);
  });

  it("refuses a source while a turn of its tasks is queued or running", async () => {
    const w = worked();
    await w.source();
    const task = commit(w.record, "task.create", { botId: "notes", title: "Plan" }, "task-1");
    const taskId = String(task.events[0]?.taskId);
    // No handler starts the turn, so it stays queued.
    const sent = commit(w.record, "message.send", { taskId, text: "Hello" }, "send-1");
    expect(w.duplicate({ botId: "notes", name: "Copy" }).receipt).toMatchObject({
      status: "refused",
      error: "That bot is working on a task. Try again when it is done.",
    });
    commit(w.record, "queued.cancel", { messageId: sent.receipt.made[0] }, "cancel-1");
    w.duplicate({ botId: "notes", name: "Copy" });
    await w.worker.drain();
    expect(w.status("copy")).toEqual(["ready", null]);
  });

  it("refuses a caller without manage", async () => {
    const record = testRecord();
    const { port } = await serve(record);
    scopes.withoutManage = true;
    try {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
      const payload = { botId: "bot-1", name: "Copy" };
      peer.send({ t: "command", id: "c-1", kind: "bot.duplicate", payload });
      expect(await peer.next()).toEqual({
        t: "result",
        id: "c-1",
        ok: false,
        reason: "not allowed",
      });
    } finally {
      scopes.withoutManage = false;
    }
    expect(record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1"]);
  });

  it("skips a link and a hard link in the source's skills, and leaves what they reach as it was", async () => {
    const w = worked();
    const from = await w.source();
    const outside = tempDir("outside-");
    write(outside, "secret.md", "Not the bot's.");
    write(outside, "skill/SKILL.md", "Not the bot's skill.");
    write(from, "skills/plan/SKILL.md", "Plans.");
    symlinkSync(join(outside, "secret.md"), join(from, "skills/plan/linked.md"));
    linkSync(join(outside, "secret.md"), join(from, "skills/plan/hard.md"));
    symlinkSync(outside, join(from, "skills/plan/out"));
    symlinkSync(join(outside, "skill"), join(from, "skills/away"));
    mkdirSync(join(from, "skills/hard"));
    linkSync(join(outside, "skill/SKILL.md"), join(from, "skills/hard/SKILL.md"));
    const outsideBefore = treeOf(outside);
    const before = treeOf(from);
    w.duplicate({ botId: "notes", name: "Copy" });
    await w.worker.drain();
    expect(w.status("copy")).toEqual(["ready", null]);
    const skills = Object.keys(treeOf(join(w.root, "copy"))).filter((name) =>
      name.startsWith("skills"),
    );
    expect(skills.sort()).toEqual(["skills", "skills/plan", "skills/plan/SKILL.md"]);
    expect(treeOf(outside)).toEqual(outsideBefore);
    expect(treeOf(from)).toEqual(before);
  });

  // Windows has no mark that says a file may be run.
  it.skipIf(process.platform === "win32")(
    "#8905: a skill's script that could be run can be run in the copy, and no other file",
    async () => {
      const w = worked();
      const from = await w.source();
      write(from, "skills/plan/SKILL.md", "Plans.");
      write(from, "skills/plan/run.sh", "#!/bin/sh\n");
      chmodSync(join(from, "skills/plan/run.sh"), 0o755);
      w.duplicate({ botId: "notes", name: "Copy" });
      await w.worker.drain();
      const runs = (name: string) =>
        (statSync(join(w.root, "copy/skills/plan", name)).mode & 0o111) !== 0;
      expect(["run.sh", "SKILL.md"].map(runs)).toEqual([true, false]);
    },
  );

  it("fails whole past each bound, leaving no folder, and copies at the bounds", async () => {
    const w = worked();
    const from = await w.source();
    const folders = readdirSync(w.root).sort();
    let n = 0;
    const tried = async () => {
      const name = `Copy ${++n}`;
      w.duplicate({ botId: "notes", name });
      await w.worker.drain();
      return w.failed(`copy-${n}`);
    };
    const left = async () => {
      expect(await tried()).toEqual({ failure: "too-large" });
      expect(readdirSync(w.root).sort()).toEqual(folders.sort());
    };
    // Files and folders: `skills`, `skills/many` and what it holds.
    write(from, "skills/many/SKILL.md", "Many.");
    for (let i = 1; i < BOT_COPY_FILES_MAX - 2; i++) write(from, `skills/many/f${i}.md`, "x");
    expect(await tried()).toEqual(["ready", null]);
    folders.push("copy-1");
    write(from, "skills/many/last.md", "x");
    await left();
    rmSync(join(from, "skills/many"), { recursive: true });

    // A skill's files together.
    write(from, "skills/big/SKILL.md", "");
    write(from, "skills/big/data.bin", new Uint8Array(SKILL_MAX_BYTES));
    expect(await tried()).toEqual(["ready", null]);
    folders.push("copy-3");
    write(from, "skills/big/SKILL.md", "x");
    await left();

    // Everything copied together.
    write(from, "skills/big/SKILL.md", "");
    const skills = Math.floor(BOT_COPY_MAX_BYTES / SKILL_MAX_BYTES);
    for (let i = 2; i <= skills; i++)
      cpSync(join(from, "skills/big"), join(from, `skills/big${i}`), { recursive: true });
    write(from, "AGENTS.md", "");
    write(from, "SOUL.md", "");
    expect(await tried()).toEqual(["ready", null]);
    folders.push("copy-5");
    write(from, "SOUL.md", "x");
    await left();
    // A source file past its own limit.
    write(from, "SOUL.md", "x".repeat(BOT_FILE_MAX_BYTES + 1));
    rmSync(join(from, "skills"), { recursive: true });
    await left();
    expect(readdirSync(w.root).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("copies a skill's folders down to the depth bound, at once, and fails one folder past it", async () => {
    const w = worked();
    const from = await w.source();
    const chain = (depth: number) => Array.from({ length: depth }, () => "a").join("/");
    write(from, "skills/deep/SKILL.md", "Deep.");
    write(from, `skills/deep/${chain(BOT_COPY_DEPTH_MAX)}/end.md`, "End.");
    const started = Date.now();
    w.duplicate({ botId: "notes", name: "At" });
    await w.worker.drain();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(w.status("at")).toEqual(["ready", null]);
    const end = `skills/deep/${chain(BOT_COPY_DEPTH_MAX)}/end.md`;
    expect(readFileSync(join(w.root, "at", end), "utf8")).toBe("End.");

    const folders = readdirSync(w.root).sort();
    mkdirSync(join(from, `skills/deep/${chain(BOT_COPY_DEPTH_MAX + 1)}`));
    w.duplicate({ botId: "notes", name: "Past" });
    await w.worker.drain();
    expect(w.failed("past")).toEqual({ failure: "too-large" });
    expect(readdirSync(w.root).sort()).toEqual(folders);
  });

  it("makes one bot for one command id given twice", async () => {
    const w = worked();
    await w.source();
    const payload = { botId: "notes", name: "Copy" };
    const first = commit(w.record, "bot.duplicate", payload, "same");
    const again = commit(w.record, "bot.duplicate", payload, "same");
    await w.worker.drain();
    expect(again.receipt.made).toEqual(first.receipt.made);
    expect(
      w.record
        .shell()
        .bots.map((bot) => bot.id)
        .sort(),
    ).toEqual(["bot-1", "copy", "notes"]);
    expect(readdirSync(w.root).sort()).toEqual(["copy", "notes"]);
  });

  it.each<[string, Frame, Frame]>([
    [
      "with both switches off",
      { usesProfile: false, closedTo: "all" },
      { usesProfile: false, closedTo: "all" },
    ],
    [
      "closed to some bots",
      { closedTo: ["pens", "bot-1"] },
      { usesProfile: true, closedTo: ["pens", "bot-1"] },
    ],
    ["with About you off alone", { usesProfile: false }, { usesProfile: false, closedTo: null }],
    ["that is open", {}, { usesProfile: true, closedTo: null }],
  ])(
    "copies a bot %s no more open than it is, from the first moment and after a restart in between",
    async (_, set, kept) => {
      const root = tempDir("bots-");
      const path = recordPath();
      const first = testRecord(path);
      const worker = first.startWorker({ handlers: botEffectHandlers(first, root) });
      commit(first, "bot.create", NOTES, "c-notes");
      commit(first, "bot.create", { ...NOTES, name: "Pens" }, "c-pens");
      await worker.drain();
      if (Object.keys(set).length > 0) commit(first, "bot.update", { botId: "notes", ...set });
      await worker.drain();
      await worker.stop();
      const copy = (record: EngineRecord) => record.view((state) => state.bot("copy"));
      commit(first, "bot.duplicate", { botId: "notes", name: "Copy" }, "c-copy");
      expect(copy(first)).toMatchObject({ status: "creating", ...kept });
      // What the source is told while the copy is made is the source's alone.
      commit(first, "bot.update", { botId: "notes", closedTo: [], usesProfile: true }, "c-open");
      first.close();

      const second = testRecord(path, { newId: randomUUID });
      await second.startWorker({ handlers: botEffectHandlers(second, root) }).drain();
      expect(copy(second)).toMatchObject({ status: "ready", ...kept });
      const file = JSON.parse(readFileSync(join(root, "copy", "bot.json"), "utf8")) as Frame;
      expect(file.closedTo ?? null).toEqual(kept.closedTo);
    },
  );

  it("finishes after a crash between the row and the folder, as a plain create does", async () => {
    const root = tempDir("bots-");
    const path = recordPath();
    const first = testRecord(path);
    const worker = first.startWorker({ handlers: botEffectHandlers(first, root) });
    commit(first, "bot.create", NOTES);
    await worker.drain();
    await worker.stop();
    write(join(root, "notes"), "skills/plan/SKILL.md", "Plans.");
    commit(first, "bot.duplicate", { botId: "notes", name: "Copy" }, "c-copy");
    await checkBots({ record: first, botsRoot: root });
    const status = (record: EngineRecord) =>
      record.shell().bots.find((bot) => bot.id === "copy")?.status;
    expect(status(first)).toBe("creating");
    first.close();

    const second = testRecord(path, { newId: randomUUID });
    await second.startWorker({ handlers: botEffectHandlers(second, root) }).drain();
    expect(status(second)).toBe("ready");
    expect(readFileSync(join(root, "copy", "skills/plan/SKILL.md"), "utf8")).toBe("Plans.");
  });
});

describe("a bot deleted for good", () => {
  /** Removes and purges `notes`, and gives what its report and `bot.purged` said of its folder. */
  const purge = async (e: Awaited<ReturnType<typeof engine>>) => {
    const purged: StoredEvent[] = [];
    e.record.subscribe((event) => {
      if (event.kind === "bot.purged") purged.push(event);
    });
    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    await e.command("bot.purge", { botId: "notes" });
    expect(await e.settle("notes")).toBeUndefined();
    const report = e.reports.at(-1);
    expect(report).toMatchObject({ kind: "bot.settle", payload: { work: "purge", ok: true } });
    expect(purged).toHaveLength(1);
    return { report: report?.payload.folder, event: purged[0]?.payload };
  };

  it("goes to the person's Trash, under its id, and says so in its report and its event", async () => {
    const home = tempDir("home-");
    mkdirSync(join(home, ".Trash"));
    const e = await engine({}, { platform: "darwin", home, env: {} });
    await e.ready();
    writeFileSync(join(e.root, "notes", "mine.md"), "Mine.");
    expect(await purge(e)).toEqual({
      report: "trash",
      event: { botId: "notes", folder: "trash" },
    });
    expect(readFileSync(join(home, ".Trash", "notes", "mine.md"), "utf8")).toBe("Mine.");
    expect(readdirSync(join(e.root, ".removed"))).toEqual([]);
  });

  it("is deleted, and says so, with no Trash named or none in the home", async () => {
    const home = tempDir("home-");
    for (const trash of [undefined, { platform: "darwin" as const, home, env: {} }]) {
      const e = await engine({}, trash);
      await e.ready();
      expect(await purge(e)).toEqual({
        report: "deleted",
        event: { botId: "notes", folder: "deleted" },
      });
      expect(readdirSync(join(e.root, ".removed"))).toEqual([]);
    }
    expect(readdirSync(home)).toEqual([]);
  });
});
