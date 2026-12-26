// A bot that moves to another computer keeps its notes: what its home keeps of them, from the lists
// that computer sends. The computer is a folder here; no agent runs.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, type DiskNames, listBotFiles } from "../src/bots/index.ts";
import type * as Files from "../src/bots/index.ts";
import {
  listNotes,
  movedWithNotes,
  type Note,
  noteKeeper,
  notesIn,
  notesOf,
  readNote,
} from "../src/bots/notes.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { BOT_NOTES_MIGRATION, migrateTo } from "../src/schema.ts";

import { openTestRecord } from "./helpers.ts";

const STUDIO = "studio";

/** Whether the home's disk is full. */
let isFull = false;
vi.mock("../src/bots/index.ts", async (original) => {
  const files = await original<typeof Files>();
  const writeBotFile: typeof files.writeBotFile = (...given) => {
    if (isFull) throw new Error("no space left on device");
    return files.writeBotFile(...given);
  };
  return { ...files, writeBotFile };
});

/** Ada at home, with a folder of hers on another computer, and what a run there does to both. */
function setUp(first: Record<string, string> = {}, disk?: DiskNames) {
  const root = tempDir("notes-home-");
  const botsRoot = join(root, "bots");
  mkdirSync(botsRoot);
  const path = join(root, "record.sqlite");
  const record = openTestRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    db.close();
    record.close();
  });
  const { id } = createBot(botsRoot, { name: "Ada", job: "", agent: "codex" });
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES (?, 'Ada', 'null', 'codex', 'full', 0, 'ready')`,
  ).run(id);
  const folders = { home: join(botsRoot, id), there: join(root, "there") };
  mkdirSync(folders.there);
  const put = (where: keyof typeof folders, name: string, text: string) => {
    const at = join(folders[where], name);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  };
  for (const [name, text] of Object.entries(first)) {
    put("home", name, text);
    put("there", name, text);
  }
  let clock = 1000;
  let sent = 0;
  const there = {
    known: true,
    runs: true,
    connected: true,
    reported: true,
    ready: ["codex", "claude"],
  };
  const send = (worksOn: string | null, subscription = "codex") => {
    const payload = { botId: id, worksOn, subscription, there };
    const { receipt } = record.commit({
      ...{ id: `send-${++sent}`, kind: "bot.relocate", payload, at: clock },
    });
    expect(receipt).toMatchObject({ status: "accepted" });
  };
  const { take } = noteKeeper({
    ...{ record, botsRoot, now: () => clock },
    ...(disk && { disk }),
  });
  const asked: string[] = [];
  type Look = Partial<Parameters<typeof take>[0]> & { said?: unknown };
  /** The list after a run, as that computer sends it, and the notes it is asked for. */
  const look = (given: Look = {}) =>
    take({
      ...{ botId: id, machineId: STUDIO, whole: true },
      linked: () => true,
      list: async () => ("said" in given ? given.said : listNotes(folders.there)),
      read: async (name) => {
        asked.push(name);
        return readNote(folders.there, name)!;
      },
      ...given,
    });
  /** The home knows what she has there. */
  const open = async () => movedWithNotes(record, botsRoot, id, clock);
  const home = () =>
    Object.fromEntries(
      notesIn(folders.home).map(({ name }) => [
        name,
        readFileSync(join(folders.home, name), "utf8"),
      ]),
    );
  /** What was set aside at home. */
  const aside = () => {
    const at = join(folders.home, "memory/.earlier");
    if (!existsSync(at)) return {};
    const files = readdirSync(at, { recursive: true, withFileTypes: true });
    const named = files.flatMap((file) =>
      file.isFile() ? [join(file.parentPath, file.name)] : [],
    );
    return Object.fromEntries(
      named.map((file) => [file.slice(at.length + 1), readFileSync(file, "utf8")]),
    );
  };
  return {
    ...{ record, db, botsRoot, id, folders, put, send, look, open, home, aside, asked },
    at: (time: number) => void (clock = time),
    taken: () => record.noteRows().of(id),
    remove: (name: string) => rmSync(join(folders.there, name)),
  };
}
type Ada = ReturnType<typeof setUp>;

/** Ada sent to the computer with the notes she has in both places, and opened there. */
async function sentThere(first: Record<string, string>, disk?: DiskNames): Promise<Ada> {
  const ada = setUp(first, disk);
  ada.send(STUDIO);
  await ada.open();
  expect(ada.asked).toEqual([]);
  return ada;
}

const PLAN = "memory/plan.md";
const TRIP = "memory/trips/Caf\u00e9 tour.md";

describe("#2531: a bot that moves to another computer keeps its notes", () => {
  it("#2531: after a run its home has each note that changed or is new there, and asks for no other", async () => {
    const ada = await sentThere({ [PLAN]: "One.", "memory/still.md": "Still." });
    ada.put("there", PLAN, "Two.");
    ada.put("there", TRIP, "Rome.");
    ada.at(2000);
    await ada.look();
    expect(ada.asked).toEqual([PLAN, TRIP]);
    expect(ada.home()).toEqual({ [PLAN]: "Two.", "memory/still.md": "Still.", [TRIP]: "Rome." });
    expect(ada.taken()).toMatchObject({ at: 2000 });
    expect([...ada.taken()!.notes!.values()].map((note) => note!.at)).toEqual([2000, 2000, 2000]);

    ada.at(3000);
    await ada.look();
    expect(ada.asked).toHaveLength(2);
    expect(ada.taken()).toMatchObject({ at: 3000 });
  });

  it("#2531: a note deleted there is set aside at home after a run that ended whole, and after no other", async () => {
    const ada = await sentThere({ [PLAN]: "One.", [TRIP]: "Rome." });
    ada.remove(PLAN);
    await ada.look({ whole: false });
    expect(ada.home()).toEqual({ [PLAN]: "One.", [TRIP]: "Rome." });
    ada.db.exec(
      `INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
       VALUES ('t', '${ada.id}', 'T', 'active', 0, 0, 0);
       INSERT INTO turns (id, task_id, message_id, status, created_at) VALUES ('r', 't', 'm', 'running', 0)`,
    );
    await ada.look();
    expect(ada.home()).toHaveProperty([PLAN]);
    ada.db.exec("DELETE FROM turns");
    await ada.look();
    expect(ada.home()).toEqual({ [TRIP]: "Rome." });
    expect(ada.aside()).toEqual({ "plan.md": "One." });
  });

  it("#2531: a note renamed there stays at home under its old name until the new one came", async () => {
    const ada = await sentThere({ [PLAN]: "One.", "memory/still.md": "Still." });
    const there = (name: string) => join(ada.folders.there, "memory", name);
    renameSync(there("plan.md"), there("plans.md"));
    const read = async () => {
      expect(ada.home()).toHaveProperty([PLAN]);
      throw new Error("no answer");
    };
    await ada.look({ read });
    expect(ada.home()).toEqual({ [PLAN]: "One.", "memory/still.md": "Still." });
    await ada.look();
    expect(ada.home()).toEqual({ "memory/plans.md": "One.", "memory/still.md": "Still." });
    expect(ada.aside()).toEqual({ "plan.md": "One." });
  });

  it("#2531: nothing goes at home while a link is among the notes there, or none is left there", async () => {
    const ada = await sentThere({ [PLAN]: "One.", [TRIP]: "Rome." });
    const trips = join(ada.folders.there, "memory/trips");
    renameSync(trips, join(ada.folders.there, "elsewhere"));
    symlinkSync(join(ada.folders.there, "elsewhere"), trips);
    ada.put("there", PLAN, "Two.");
    ada.at(2000);
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Two.", [TRIP]: "Rome." });
    expect(ada.taken()).toMatchObject({ at: 1000 });
    rmSync(join(ada.folders.there, "memory"), { recursive: true });
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Two.", [TRIP]: "Rome." });
    expect(ada.taken()).toMatchObject({ at: 1000 });
    ada.put("there", PLAN, "Two.");
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Two." });
    expect(ada.taken()).toMatchObject({ at: 2000 });
  });

  it("#2531: a list that isn't whole changes nothing at home", async () => {
    const ada = await sentThere({ [PLAN]: "One.", [TRIP]: "Rome." });
    ada.put("there", PLAN, "Two.");
    const list = listNotes(ada.folders.there);
    const note = list.notes[0]!;
    const before = ada.taken();
    for (const said of [undefined, null, {}, "notes", [note], { notes: note }])
      await ada.look({ said });
    for (const notes of [
      [note, null],
      [note, note],
      [{ ...note, name: "SOUL.md" }],
      [{ ...note, name: "memory/../SOUL.md" }],
      [{ ...note, name: "memory/tasks/one.md" }],
      [{ ...note, name: "memory/Tasks/one.md" }],
      [{ ...note, name: "skills/tide/SKILL.md" }],
      [{ ...note, hash: "one" }],
      [{ ...note, size: -1 }],
      [{ ...note, size: 2 ** 31 }],
      Array.from({ length: 5001 }, (_, n) => ({ ...note, name: `memory/${n}.md` })),
    ])
      await ada.look({ said: { notes, all: true } });
    expect(ada.home()).toEqual({ [PLAN]: "One.", [TRIP]: "Rome." });
    expect(ada.taken()).toEqual(before);
    expect(ada.asked).toEqual([]);
    expect(notesOf(list)).toEqual(list);
  });

  it("#2531: notes are taken only on the link the run was on, of a bot that works there and has arrived", async () => {
    const ada = await sentThere({ [PLAN]: "One." });
    ada.put("there", PLAN, "Two.");
    await ada.look({ linked: () => false });
    await ada.look({ machineId: "office" });
    ada.db.exec("UPDATE bots SET source = 'machine:studio:ada:0', arrived = 0");
    expect(ada.record.view((state) => state.bot(ada.id)!.arriving)).toBe(true);
    await ada.look();
    ada.db.exec("UPDATE bots SET source = NULL");
    expect(ada.asked).toEqual([]);

    // The link goes, or the bot comes home, while a note is on its way.
    let up = true;
    const read = async () => {
      up = false;
      return Buffer.from("Two.");
    };
    await ada.look({ linked: () => up, read });
    await ada.look({
      read: async () => {
        ada.send(null);
        return Buffer.from("Two.");
      },
    });
    expect(ada.home()).toEqual({ [PLAN]: "One." });
    expect(ada.taken()).toBeUndefined();
  });

  it("#2531: what comes once the bot was moved away is dropped, also when it is back there", async () => {
    const ada = await sentThere({ [PLAN]: "One." });
    ada.put("there", PLAN, "Two.");
    const awayAndBack = () => {
      ada.at(5000);
      ada.send(null);
      ada.put("home", PLAN, "At home.");
      ada.send(STUDIO);
    };
    const nothing = { at: 5000, notes: null };
    await ada.look({
      read: async () => {
        awayAndBack();
        return Buffer.from("Two.");
      },
    });
    expect(ada.home()).toEqual({ [PLAN]: "At home." });
    expect(ada.taken()).toEqual(nothing);
    ada.at(6000);
    await ada.open();
    await ada.look({
      list: async () => {
        const said = listNotes(ada.folders.there);
        ada.send(null);
        ada.send(STUDIO);
        return said;
      },
    });
    expect(ada.taken()).toEqual({ at: 6000, notes: null });
  });

  it("#2531: a note that didn't come whole stays as it was, and comes after the next run", async () => {
    const ada = await sentThere({ [PLAN]: "One.", [TRIP]: "Rome." });
    ada.put("there", PLAN, "Two.");
    ada.put("there", TRIP, "Oslo.");
    ada.at(2000);
    const read = async (name: string) => {
      if (name === PLAN) return Buffer.from("Tw");
      throw new Error("no answer");
    };
    await ada.look({ read });
    expect(ada.home()).toEqual({ [PLAN]: "One.", [TRIP]: "Rome." });
    expect(ada.taken()!.notes!.get(PLAN)!.at).toBe(1000);
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Two.", [TRIP]: "Oslo." });
    expect(ada.taken()!.notes!.get(PLAN)!.at).toBe(2000);
  });

  it("#2531: a copy that isn't as it was last taken is set aside at home, and the one there comes", async () => {
    const ada = await sentThere({ [PLAN]: "One.", [TRIP]: "Rome." });
    ada.put("home", TRIP, "Oslo.");
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "One.", [TRIP]: "Rome." });
    expect(ada.aside()).toEqual({ "trips/Caf\u00e9 tour.md": "Oslo." });
    ada.put("there", PLAN, "Two.");
    ada.put("home", TRIP, "Bern.");
    ada.put("there", TRIP, "Lima.");
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Two.", [TRIP]: "Lima." });
    const kept = { "trips/Caf\u00e9 tour.md": "Oslo.", "trips/Caf\u00e9 tour (2).md": "Bern." };
    expect(ada.aside()).toEqual(kept);

    // Changed here and gone there, it is the home's own.
    ada.put("home", PLAN, "Mine.");
    ada.remove(PLAN);
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Mine.", [TRIP]: "Lima." });
    expect(ada.aside()).toEqual(kept);
  });

  it("#2531: a home whose disk is full keeps its own note until the one there is written", async () => {
    const ada = await sentThere({ [PLAN]: "One." });
    ada.put("home", PLAN, "Mine.");
    ada.put("there", PLAN, "Two.");
    ada.at(2000);
    isFull = true;
    await ada.look().finally(() => (isFull = false));
    expect(ada.home()).toEqual({ [PLAN]: "Mine." });
    expect(ada.aside()).toEqual({});
    expect(ada.taken()).toMatchObject({ at: 1000 });
    // Nor is it replaced where it can't be set aside.
    writeFileSync(join(ada.folders.home, "memory/.earlier"), "");
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Mine." });
    rmSync(join(ada.folders.home, "memory/.earlier"));
    await ada.look();
    expect(ada.home()).toEqual({ [PLAN]: "Two." });
    expect(ada.aside()).toEqual({ "plan.md": "Mine." });
    expect(ada.taken()).toMatchObject({ at: 2000 });
  });

  it.each<[string, (ada: Ada) => Parameters<Ada["look"]>[0] | void]>([
    ["is too large", (ada) => ada.put("there", PLAN, "x".repeat(1024 * 1024 + 1))],
    ["gets no answer", () => ({ read: () => Promise.reject(new Error("no answer")) })],
    ["changes on its way", () => ({ read: async () => Buffer.from("Three.") })],
    [
      "has a name the home can't hold",
      (ada) => {
        const { notes, all } = listNotes(ada.folders.there);
        const [, ...others] = notes;
        return { said: { notes: [{ ...notes[0], name: "memory/a\u0001b.md" }, ...others], all } };
      },
    ],
    [
      "is a folder at home",
      (ada) => {
        rmSync(join(ada.folders.home, PLAN));
        mkdirSync(join(ada.folders.home, PLAN));
      },
    ],
  ])(
    "#2531: when a note there %s the others come home, and it is known to be missing",
    async (_, how) => {
      const ada = await sentThere({ [PLAN]: "One.", [TRIP]: "Rome.", "memory/z.md": "Z." });
      ada.put("there", PLAN, "Two.");
      ada.put("there", TRIP, "Oslo.");
      ada.remove("memory/z.md");
      ada.at(2000);
      const more = how(ada) ?? {};
      const read = async (name: string) =>
        name === TRIP || !more.read ? readNote(ada.folders.there, name)! : more.read(name);
      await ada.look({ ...more, read });
      expect(ada.home()).toMatchObject({ [TRIP]: "Oslo.", "memory/z.md": "Z." });
      expect(ada.home()[PLAN]).not.toBe("Two.");
      expect(ada.taken()).toMatchObject({ at: 1000 });
    },
  );

  it("#2531: sent to the same computer again, a bot's older notes there never replace what it has at home", async () => {
    const ada = await sentThere({ [PLAN]: "One." });
    ada.send(null);
    expect(ada.taken()).toBeUndefined();
    ada.put("home", PLAN, "Two.");
    ada.send(STUDIO);
    // A run from before ends there.
    await ada.look();
    expect(ada.taken()).toMatchObject({ notes: null });
    expect(ada.home()).toEqual({ [PLAN]: "Two." });
    expect(ada.asked).toEqual([]);
  });

  it("#2531: of a bot that worked there before its notes were taken they come home, and the home's own are set aside", async () => {
    const ada = setUp({ [PLAN]: "Old.", [TRIP]: "Rome." });
    ada.put("home", "memory/own.md", "Mine.");
    ada.put("there", PLAN, "Newer there.");
    ada.send(STUDIO);
    ada.record.noteRows().keep(ada.id, { at: null, notes: new Map() });
    ada.at(2000);
    await ada.look();
    const now = { [PLAN]: "Newer there.", [TRIP]: "Rome.", "memory/own.md": "Mine." };
    expect(ada.home()).toEqual(now);
    expect(ada.aside()).toEqual({ "plan.md": "Old." });
    expect(ada.asked).toEqual([PLAN]);
    expect(ada.taken()).toMatchObject({ at: 2000 });
  });

  it("#2531: another sign-in on the same computer keeps what was taken, and a computer removed leaves the notes at home", async () => {
    const ada = await sentThere({ [PLAN]: "One." });
    const before = ada.taken();
    ada.at(2000);
    ada.send(STUDIO, "claude");
    ada.record.commit({
      ...{ id: "gone", kind: "machine.gone", payload: { machineId: "office" }, at: 5000 },
    });
    expect(ada.taken()).toEqual(before);
    ada.record.commit({
      ...{ id: "gone-2", kind: "machine.gone", payload: { machineId: STUDIO }, at: 5000 },
    });
    expect(ada.taken()).toBeUndefined();
    expect(ada.home()).toEqual({ [PLAN]: "One." });
  });

  it("#2531: two names that are one on the home's disk are one note there, and the other is known to be missing", async () => {
    const one: DiskNames = { takesNames: true, tellsCaseApart: false, tellsAccentsApart: false };
    const ada = await sentThere({ "memory/Plan.md": "One.", "memory/still.md": "Still." }, one);
    ada.remove("memory/Plan.md");
    ada.put("there", PLAN, "Two.");
    ada.at(2000);
    await ada.look();
    expect(ada.home()).toEqual({ "memory/Plan.md": "Two.", "memory/still.md": "Still." });
    expect(ada.aside()).toEqual({});
    expect(ada.taken()).toMatchObject({ at: 2000 });

    const { notes } = listNotes(ada.folders.there);
    const other = { name: "memory/Plan.md", size: 6, hash: "0".repeat(64) };
    ada.at(3000);
    await ada.look({
      said: { notes: [...notes, other], all: true },
      read: async () => Buffer.of(),
    });
    expect(ada.home()).toEqual({ "memory/Plan.md": "Two.", "memory/still.md": "Still." });
    expect(ada.taken()).toMatchObject({ at: 2000 });
  });

  it("#2531: only notes are listed: no task's own, nothing hidden, nothing through a link, and one that can't be read without its hash", () => {
    const ada = setUp({ [PLAN]: "One.", [TRIP]: "Rome." });
    for (const name of ["tasks/one.md", ".draft.md", ".trash/x.md", "list.txt"])
      ada.put("there", `memory/${name}`, "No.");
    ada.put("there", "memory/large.md", "x".repeat(1024 * 1024 + 1));
    ada.put("there", "outside.md", "No.");
    symlinkSync(join(ada.folders.there, "outside.md"), join(ada.folders.there, "memory/link.md"));
    const listed = notesIn(ada.folders.there);
    expect(listed.map(({ name }: Note) => name)).toEqual(["memory/large.md", PLAN, TRIP]);
    expect(listed[0]).toMatchObject({ hash: null });
    for (const name of ["SOUL.md", "memory/tasks/one.md", "memory/../outside.md"])
      expect(() => readNote(ada.folders.there, name)).toThrow("not a note");
    // The link, and a name no note can have, may each be one more.
    const all = () => listNotes(ada.folders.there).all;
    expect(all()).toBe(false);
    rmSync(join(ada.folders.there, "memory/link.md"));
    expect(all()).toBe(true);
    ada.put("there", `memory/${"n".repeat(220)}.md`, "Long.");
    expect(all()).toBe(false);
    rmSync(ada.folders.there, { recursive: true });
    expect(() => notesIn(ada.folders.there)).toThrow("no such bot");
  });

  it("#2531: while the bot works there its notes aren't written at home, and each says when it was copied", async () => {
    const ada = await sentThere({ [PLAN]: "One." });
    const { record, botsRoot, id } = ada;
    let computer: string | undefined = "Studio";
    const machineName = (machineId: string) => (machineId === STUDIO ? computer : undefined);
    const callers = botCallers({ record, botsRoot, machineName });
    const write = (name: string) =>
      callers["bot.file.write"]!({ botId: id, name, text: "No.", hash: null });
    // Ada has the first there, and can change it when asked.
    const onStudio = "Ada works on Studio, so its notes change only there.";
    const ask = "You can ask Ada to change this one.";
    expect(await write(PLAN)).toEqual({ refused: `${onStudio} ${ask}` });
    expect(await write("memory/new.md")).toEqual({ refused: onStudio });
    computer = undefined;
    expect(await write(PLAN)).toEqual({
      refused: `Ada works on another computer, so its notes change only there. ${ask}`,
    });
    expect(ada.home()).toEqual({ [PLAN]: "One." });
    const files = async () => {
      const { value } = (await botReaders({ record, botsRoot })["bot.files"]!(
        { botId: id },
        new AbortController().signal,
      )) as {
        value: { files: { name: string; copiedAt?: number }[] };
      };
      return value.files.map(({ name, copiedAt }) => [name, copiedAt]);
    };
    expect(await files()).toContainEqual([PLAN, 1000]);
    expect(await files()).toContainEqual(["SOUL.md", undefined]);
    ada.send(null);
    expect(await files()).toContainEqual([PLAN, undefined]);
    expect(await write("memory/new.md")).toMatchObject({ value: {} });
    expect(listBotFiles(botsRoot, id).map(({ name }) => name)).toContain("memory/new.md");
    expect(existsSync(join(ada.folders.home, "memory/new.md"))).toBe(true);
  });

  it("#2531: a record from before knows of a bot that works elsewhere that nothing was taken", () => {
    const path = join(tempDir("notes-before-"), "record.sqlite");
    const db = new DatabaseSync(path);
    migrateTo(db, BOT_NOTES_MIGRATION - 1);
    db.exec(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, works_on)
       VALUES ('a', 'A', 'null', 'codex', 'full', 0, 'ready', NULL),
              ('b', 'B', 'null', 'codex', 'full', 0, 'ready', 'studio')`,
    );
    db.close();
    const record = openTestRecord(path);
    onTestFinished(() => record.close());
    expect(record.noteRows().of("a")).toBeUndefined();
    // It has worked there: what it has there counts.
    expect(record.noteRows().of("b")).toEqual({ at: null, notes: new Map() });
  });
});
