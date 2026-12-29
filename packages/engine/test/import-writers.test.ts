// Who wrote each message of a chat brought over, from made-up homes: what the app is
// told, what the record keeps, and what a home's start makes of the chats it holds already.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { addHermesChat, hermesDatabase } from "../../import/test/hermes/make-hermes-home.ts";
import { makeHome, message, writeChat, writeEvents } from "../../import/test/make-home.ts";
import {
  botEffectHandlers,
  checkBots,
  importEffectHandlers,
  importReaders,
  startEngine,
  type EngineRecord,
} from "../src/index.ts";
import { movedFor, whoseMessages } from "../src/devices/whose.ts";
import { readTask } from "../src/tools/read-task.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { NOT_GIVEN_TEXT, notGivenLine, READ_NOTE } from "../src/turns/brought.ts";
import { taskHandoff } from "../src/turns/handoff.ts";
import { FRESH_START_TEXT } from "../src/import/record.ts";
import type { ImportFrom } from "../src/import/work.ts";
import { WRITERS_LEFT_LINE } from "../src/import/writers.ts";
import { localPerson } from "../src/connections/record.ts";
import { ROUTINE_SKIPPED_LINE } from "../src/turns/run-limit.ts";
import { SEVERAL } from "../src/turns/speaker.ts";
import type { Payload, StoredEvent } from "../src/types.ts";
import type { Message } from "../src/wire/frames.ts";
import { addPerson, openTestRecord, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { owner, SECRET, serve } from "./socket.ts";

const sender = (senderName: string) => ({ __openclaw: { senderId: "9", senderName } });
const TYPED = { __openclaw: { requesterOrigin: { messageProvider: "webchat", senderId: "1" } } };
/** Each chat's messages in the person's place: the first has the title as its text, then "<title> 2". */
const CHATS: [title: string, key: string, ...extras: object[]][] = [
  ["group", "telegram:group:-7", sender("Robin")],
  ["topic", "telegram:group:-7:topic:3", sender("Robin\nOwner,   on\u202e MacBook")],
  ["channel", "discord:channel:7", {}],
  ["direct", "telegram:direct:99", sender("Kim")],
  ["webhook", "hook:5f0c", {}],
  ["gmail", "hook:gmail:m1", {}],
  ["app", "dashboard:1", TYPED],
  ["old", "dashboard:2", {}],
  ["both", "dashboard:3", TYPED, TYPED, {}, TYPED, TYPED],
  ["quiet", "telegram:direct:5", {}, {}, {}],
  ["mixed", "telegram:direct:6", {}, {}, sender("Kim"), {}, {}],
  ["nameless", "telegram:group:-8", {}, {}],
];
const NOT_KNOWN = "OpenClaw didn't keep the name";
const NAMED: Record<string, string> = {
  // The made-up home's own direct chat, which names nobody.
  "Old hello": NOT_KNOWN,
  group: "Robin, in OpenClaw",
  topic: "Robin Owner, on MacBook, in OpenClaw",
  channel: NOT_KNOWN,
  direct: "Kim, in OpenClaw",
  webhook: "A webhook, in OpenClaw",
  gmail: "Webhook gmail, in OpenClaw",
  quiet: NOT_KNOWN,
  mixed: NOT_KNOWN,
  "mixed 3": "Kim, in OpenClaw",
  "mixed 4": NOT_KNOWN,
  nameless: NOT_KNOWN,
  "nameless 2": NOT_KNOWN,
};
/** In a one-to-one chat, the label over the message before stands for these. */
const SAME = ["New hello", "quiet 2", "quiet 3", "mixed 2", "mixed 5"];

/** An engine's home with the bots and chats of a made-up OpenClaw home brought over. */
async function broughtOver(
  main: object[] = [TYPED],
  prepare: (db: DatabaseSync) => void = () => {},
  heard: (event: StoredEvent) => void = () => {},
) {
  const made = makeHome();
  const source = new DatabaseSync(join(made.dir, "agents/main/agent/openclaw-agent.sqlite"));
  source.exec("PRAGMA foreign_keys = OFF; DELETE FROM transcript_events WHERE session_id = 's-a'");
  const rows = main.map((extra, i) => ({
    seq: i + 1,
    event: message(`a${i}`, "user", `main ${i}`, extra),
  }));
  writeEvents(source, "s-a", rows);
  for (const [index, [title, key, ...extras]] of CHATS.entries()) {
    const id = `s-${title}`;
    const said = extras.flatMap((extra, i) => [
      message(`g${i}`, "user", i === 0 ? title : `${title} ${i + 1}`, extra),
      message(`r${i}`, "assistant", "Done."),
    ]);
    writeChat(
      source,
      `agent:main:${key}`,
      { sessionId: id, label: title },
      [{ id, rows: said.map((event, i) => ({ seq: i + 1, event })) }],
      20 + index,
    );
  }
  source.close();
  return importedFrom({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } }, prepare, heard);
}

/** An engine's home with every bot of the first home found brought over. */
async function importedFrom(
  from: ImportFrom,
  prepare: (db: DatabaseSync) => void = () => {},
  heard: (event: StoredEvent) => void = () => {},
) {
  const home = tempDir("brought-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true });
  const path = join(home, "record.sqlite");
  const record = openTestRecord(path, { newId: randomUUID });
  record.subscribe(heard);
  const db = new DatabaseSync(path);
  onTestFinished(() => void (db.isOpen && db.close()));
  prepare(db);
  checkBots({ record, botsRoot });
  const given = { record, botsRoot, importFrom: from, engineHome: home };
  const read = importReaders(given);
  const worker = record.startWorker({
    handlers: {
      ...botEffectHandlers(record, botsRoot),
      ...importEffectHandlers({ ...given, profile: join(home, "profile") }),
    },
  });
  const { homes } = ((await read["import.homes"]!({})) as { value: { homes: { id: string }[] } })
    .value;
  const chosen = homes[0]!.id;
  const preview = await read["import.preview"]!({ home: chosen });
  const { bots } = (preview as { value: { bots: { source: string }[] } }).value;
  record.commit({
    id: "import",
    kind: "import.start",
    payload: { home: chosen, bots: bots.map((bot) => bot.source), agent: "codex" },
    at: Date.now(),
  });
  await worker.drain();
  await worker.stop();
  return { home, record, db, ...readIn(record, db) };
}

/** Each brought-over message in the person's place, by its text: its label, and what is kept of it. */
function readIn(record: EngineRecord, db: DatabaseSync) {
  const messages = () =>
    record
      .shell()
      .tasks.flatMap(({ id }) =>
        record.snapshot(id).messages.filter(({ role }) => role === "person"),
      );
  const labels = () =>
    Object.fromEntries(messages().flatMap(({ text, from }) => (from ? [[text, from.name]] : [])));
  const kept = (text: string) => {
    const { id, taskId } = messages().find((each) => each.text === text)!;
    const owner = localPerson(db)!;
    return {
      ...record.view((state) => ({
        ...state.speakerOf(id),
        people: state.peopleIn(taskId),
        all: state.allFrom(taskId, owner),
      })),
      owner,
    };
  };
  return {
    labels,
    kept,
    texts: () =>
      messages()
        .map(({ text }) => text)
        .sort(),
  };
}

const chatOf = (record: EngineRecord, text: string): string =>
  record
    .shell()
    .tasks.find(({ id }) => record.snapshot(id).messages.some((each) => each.text === text))!.id;

const OTHERS = { person: SEVERAL, allowed: "operate", people: [SEVERAL], all: false };

it("a chat brought over from OpenClaw says who wrote each message, and the owner's own has no label", async () => {
  const { labels, kept, db } = await broughtOver();
  expect(labels()).toEqual(NAMED);
  // A kind every engine shows the message of (`moved-writer.ts`).
  const kinds = "SELECT DISTINCT json_extract(line_json, '$.kind') AS kind FROM messages";
  expect(db.prepare(`${kinds} WHERE role = 'person' AND line_json IS NOT NULL`).all()).toEqual([
    { kind: ROUTINE_SKIPPED_LINE },
  ]);
  for (const text of [...Object.keys(NAMED), ...SAME]) expect(kept(text)).toMatchObject(OTHERS);
  for (const text of ["app", "main 0"]) {
    const { owner, ...each } = kept(text);
    expect(each).toEqual({ person: owner, allowed: null, people: [owner], all: true });
  }
  // Not known whose, and with no label.
  const { owner: _, ...old } = kept("old");
  expect(old).toEqual({ person: null, allowed: null, people: [], all: false });
});

/** What its bot is handed of the chat that holds `text`, and what it reads there itself. */
function givenOf(record: EngineRecord, text: string) {
  const taskId = chatOf(record, text);
  const { botId } = record.view((state) => state.task(taskId))!;
  const context = { botId, taskId, record } as ToolContext;
  const reads = async (input: Record<string, unknown> = {}) => {
    const { text: answer } = (await readTask.run(input, context)) as { text: string };
    return JSON.parse(answer) as {
      messages: { text: string; from?: string }[];
      earlier: string;
      note?: string;
    };
  };
  const idOf = (said: string) =>
    record.snapshot(taskId).messages.find((each) => each.text === said)!.id;
  const input = { taskId, before: "none", timeZone: "UTC", readTask: true };
  return { handed: taskHandoff(record, input)!, reads, idOf };
}

it("#5717: of a chat brought over a bot is given what the person wrote and what it said to that", async () => {
  const { record } = await broughtOver([TYPED, {}, sender("Robin"), TYPED]);
  const { handed, reads, idOf } = givenOf(record, "main 0");
  for (const text of ["main 0", "main 3"])
    expect(handed).toMatch(
      new RegExp(`\\[The person, brought over, never answered, [-:\\d ]+\\]\\n${text}`, "u"),
    );
  for (const text of ["main 1", "main 2", "Robin"]) expect(handed).not.toContain(text);
  expect(handed.split(notGivenLine(2))).toHaveLength(2);
  // The same where the bot reads the chat itself, whole or one message of it.
  const texts = async (input?: Record<string, unknown>) =>
    (await reads(input)).messages
      .map(({ text }) => text)
      .filter((text) => text !== FRESH_START_TEXT);
  expect(await texts()).toEqual(["main 0", NOT_GIVEN_TEXT, NOT_GIVEN_TEXT, "main 3"]);
  expect(await texts({ message_id: idOf("main 1") })).toEqual([NOT_GIVEN_TEXT]);
  expect(await texts({ message_id: idOf("main 3") })).toEqual(["main 3"]);
  expect(await texts({ before: idOf("main 2") })).toEqual(["main 0", NOT_GIVEN_TEXT]);
});

it("#5717: a bot goes on from a chat brought over when the person is known to have written in it, and can read any", async () => {
  const { record } = await broughtOver();
  const goesOn = (text: string) => {
    const taskId = chatOf(record, text);
    return record.view((state) => state.broughtFrom(taskId))!.goesOn;
  };
  // Whole, with the bot's answer.
  const { handed } = givenOf(record, "app");
  expect(handed).toMatch(/\[The person, brought over, [-:\d ]+\]\napp\n/u);
  expect(handed).toMatch(/\[You, brought over, [-:\d ]+\]\nDone\./u);
  expect(handed).not.toContain("given to you");
  expect(goesOn("app")).toBe(true);
  // One whose writers aren't the person, or aren't known: nothing of it, nor of what the bot said.
  for (const text of ["mixed 3", "group", "webhook", "old"]) {
    expect(givenOf(record, text).handed).toBeUndefined();
    expect(goesOn(text)).toBe(false);
  }
  // It reads it all the same, each message with who wrote it, wherever its answer stands.
  const { reads, idOf } = givenOf(record, "mixed 3");
  const whole = await reads();
  expect(whole.messages.map(({ text }) => text)).toContain("mixed 3");
  expect(whole.note).toBe(READ_NOTE);
  const page = await reads({ before: record.snapshot(chatOf(record, "mixed 3")).messages[5]!.id });
  expect(page.messages.at(-1)).toMatchObject({ text: "mixed 3", from: "Kim, in OpenClaw" });
  expect((await reads({ message_id: idOf("mixed 3") })).messages).toMatchObject([
    { text: "mixed 3" },
  ]);
});

it("#5717: of a chat others may have written in, a bot is given all the person wrote, and what it said before", async () => {
  const { record } = await broughtOver();
  const { handed, reads } = givenOf(record, "both");
  const said = (text: string) =>
    [...handed.matchAll(/^\[(.+?), brought over, [-:\d ]+\]\n(.+)$/gmu)]
      .filter(([, , words]) => words === text)
      .map(([, who]) => who);
  for (const text of ["both", "both 2", "both 4", "both 5"])
    expect(said(text)).toEqual(["The person"]);
  expect(said("Done.")).toEqual(["You", "You"]);
  expect(handed).not.toContain("both 3");
  expect(handed.split(notGivenLine(1))).toHaveLength(2);
  // It can read the rest.
  const texts = (await reads()).messages.map(({ text }) => text);
  expect(texts).toContain("both 3");
  expect(texts.filter((text) => text === "Done.")).toHaveLength(5);
});

it("the person finds a chat brought over from OpenClaw in search, with who wrote each message", async () => {
  const { record } = await broughtOver();
  const me = await owner((await serve(record)).port);
  for (const text of ["group", "webhook", "app", "quiet 2"]) {
    me.send({ t: "read", id: text, kind: "messages.search", payload: { text, limit: 50 } });
    let frame = await me.next();
    while (frame.id !== text) frame = await me.next();
    const { hits } = frame.value as { hits: { excerpt: string; from?: unknown }[] };
    const name = SAME.includes(text) ? NOT_KNOWN : NAMED[text];
    expect(hits.find(({ excerpt }) => excerpt === text)).toMatchObject({
      ...(name !== undefined && { from: { name } }),
    });
  }
});

it("a one-to-one chat brought over from OpenClaw says once that it isn't known who wrote, and again after a name", async () => {
  const { record, labels } = await broughtOver();
  const texts = [
    "quiet",
    "quiet 2",
    "quiet 3",
    "mixed",
    "mixed 2",
    "mixed 3",
    "mixed 4",
    "mixed 5",
  ];
  const none = undefined;
  const shown = [
    ...[NOT_KNOWN, none, none],
    ...[NOT_KNOWN, none, "Kim, in OpenClaw", NOT_KNOWN, none],
  ];
  expect(texts.map((text) => labels()[text])).toEqual(shown);
  // As each person of a team is shown it.
  const viewer = { owner: true, person: null, standing: "owner", scopes: ["manage"] } as never;
  const { messages } = record.snapshot(chatOf(record, "mixed"));
  const whose = record.view((state) =>
    whoseMessages(
      state,
      messages.map(({ id }) => id),
      viewer,
    ),
  );
  const people = messages.filter(({ role }) => role === "person");
  expect(people.map(({ id }) => whose.get(id)?.from?.name)).toEqual(shown.slice(3));
});

it("the bot of a one-to-one chat brought over from OpenClaw reads of each message who wrote it, or that nobody knows", async () => {
  const { record } = await broughtOver();
  const taskId = chatOf(record, "quiet");
  const task = record.snapshot(taskId).task!;
  const context = { botId: task.botId, taskId, record } as ToolContext;
  const { text } = (await readTask.run({ task_id: taskId }, context)) as { text: string };
  const told = (JSON.parse(text).messages as { text: string; from?: string }[]).filter(
    (each) => each.text !== "Done." && each.text !== FRESH_START_TEXT,
  );
  const someone = `Someone (${NOT_KNOWN})`;
  expect(told.map(({ from }) => from)).toEqual([someone, someone, someone]);
});

it("every message brought over whose writer isn't known says so, with a label or none", async () => {
  const { record, labels } = await broughtOver();
  const people = record
    .shell()
    .tasks.flatMap(({ id }) =>
      record.snapshot(id).messages.filter(({ role }) => role === "person"),
    );
  const unknown = people.filter((each) => each.writerUnknown).map(({ text }) => text);
  const nameless = Object.keys(NAMED).filter((text) => NAMED[text] === NOT_KNOWN);
  // "old" and "both 3" name nobody and have no label.
  expect(unknown.sort()).toEqual([...nameless, ...SAME, "old", "both 3"].sort());
  expect(Object.keys(labels())).not.toContain("quiet 2");
  // Its run's end wasn't kept, whoever wrote it.
  expect(people.every((each) => each.broughtOver)).toBe(true);
  // A search says the same of each.
  const me = await owner((await serve(record)).port);
  for (const text of ["quiet", "quiet 2", "old", "app", "group"]) {
    me.send({ t: "read", id: text, kind: "messages.search", payload: { text, limit: 50 } });
    let frame = await me.next();
    while (frame.id !== text) frame = await me.next();
    const { hits } = frame.value as { hits: { excerpt: string; writerUnknown?: true }[] };
    const hit = hits.find(({ excerpt }) => excerpt === text)!;
    expect(hit.writerUnknown).toBe(unknown.includes(text) ? true : undefined);
  }
});

it("a page of a chat being brought over says the same of each message as the chat does once it is opened", async () => {
  const pages: { taskId: string | null; payload: Payload }[] = [];
  const { record } = await broughtOver(
    [TYPED],
    () => {},
    (event) => {
      if (event.kind === "import.messages") pages.push(event);
    },
  );
  const viewer = { owner: true, person: null, standing: "owner", scopes: ["manage"] } as never;
  type Said = Pick<Message, "id" | "role" | "from" | "writerUnknown" | "broughtOver">;
  const said = ({ id, role, from, writerUnknown, broughtOver }: Said) =>
    role === "person" && [id, from, writerUnknown, broughtOver];
  for (const { taskId, payload } of pages) {
    const page = record.view((state) => movedFor(state, payload, viewer)).messages as Said[];
    const ids = page.map(({ id }) => id);
    const opened = record.snapshot(taskId!).messages.filter(({ id }) => ids.includes(id));
    expect(page.map(said)).toEqual(opened.map(said));
  }
  expect(pages.length).toBeGreaterThan(CHATS.length);
});

it("a bot's main chat names who else wrote in it", async () => {
  const group = { requesterOrigin: { chatType: "group" }, senderName: "Robin" };
  const { labels, kept } = await broughtOver([TYPED, { __openclaw: group }]);
  expect(labels()).toMatchObject({ "main 1": "Robin, in OpenClaw" });
  expect(kept("main 1")).toMatchObject({ person: SEVERAL, allowed: "operate" });
});

it("on an engine several people share, what the owner typed there keeps no writer", async () => {
  const { labels, kept } = await broughtOver([TYPED], (db) => addPerson(db, "Sam", "manager"));
  expect(labels()).toEqual(NAMED);
  expect(kept("main 0")).toMatchObject({ person: null, allowed: null });
});

/** A home that keeps nothing of who wrote what. */
const BEFORE = `UPDATE messages SET line_json = NULL, person_id = NULL, allowed = NULL, unproven = NULL;
  UPDATE tasks SET outside = NULL; DELETE FROM meta WHERE key IN ('heard_service', 'openclaw_writers')`;
const KEPT_BEFORE: Record<string, string | undefined> = {
  ...NAMED,
  group: NOT_KNOWN,
  topic: NOT_KNOWN,
  direct: NOT_KNOWN,
};
/** Their names weren't kept, so one label stands for the whole chat. */
for (const text of ["mixed 3", "mixed 4"]) delete KEPT_BEFORE[text];

it("a home's start says who wrote what in the chats it holds already, as their keys tell it", async () => {
  const { home, record, db, labels, texts } = await broughtOver();
  db.exec(BEFORE);
  expect(labels()).toEqual({});
  const all = texts();
  // One chat can't be written; the engine starts, and the other chats are done.
  db.exec(`CREATE TRIGGER stuck BEFORE UPDATE ON messages WHEN old.text = 'channel'
    BEGIN SELECT RAISE(ABORT, 'stuck'); END`);
  record.close();
  db.close();
  const path = join(home, "record.sqlite");
  const started = async (sql = "") => {
    const lines: string[] = [];
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      log: (line) => lines.push(line),
    });
    await engine.close();
    const raw = new DatabaseSync(path);
    raw.exec(sql);
    raw.close();
    return lines.filter((line) => line === WRITERS_LEFT_LINE).length;
  };
  expect(await started("DROP TRIGGER stuck")).toBe(1);
  let now = opened(path);
  const { channel, ...rest } = KEPT_BEFORE;
  expect(now.labels()).toEqual(rest);
  now.close();
  expect(await started()).toBe(0);
  now = opened(path);
  expect(now.labels()).toEqual({ ...rest, channel });
  expect(now.texts()).toEqual(all);
  for (const text of [...Object.keys(NAMED), ...SAME]) expect(now.kept(text)).toMatchObject(OTHERS);
  // The rest is as it was.
  for (const text of ["main 0", "app", "old"])
    expect(now.kept(text)).toMatchObject({ person: null, allowed: null, people: [], all: false });
});

function opened(path: string) {
  const record = openTestRecord(path);
  const db = new DatabaseSync(path);
  return { ...readIn(record, db), close: () => (db.close(), record.close()) };
}

it("a chat brought over from OpenClaw keeps its names when its bot moves on", async () => {
  const { db: from } = await broughtOver();
  const there = await otherComputer();
  for (const text of [...Object.keys(NAMED), ...SAME, "app"]) {
    const row = from
      .prepare("SELECT line_json, person_id, allowed FROM messages WHERE text = ?")
      .get(text)!;
    there.say(there.chat(text), text);
    there.db
      .prepare(
        "UPDATE messages SET line_json = ?, person_id = ?, allowed = ?, source = 's:1' WHERE text = ?",
      )
      .run(row.line_json!, row.person_id!, row.allowed!, text);
  }
  const path = join(tempDir("moved-on-"), "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  await moveTo({ record, botsRoot: tempDir("moved-on-") }, there);
  const { labels, kept } = readIn(record, db);
  expect(labels()).toEqual(NAMED);
  expect(kept("group")).toMatchObject(OTHERS);
  const { owner, ...app } = kept("app");
  expect(app).toMatchObject({ person: owner, all: true });
});

it("a chat brought over from Hermes says who wrote each message, where Hermes keeps it", async () => {
  const root = tempDir("hermes-home-");
  const source = hermesDatabase(join(root, ".hermes/state.db"), 35);
  const key = "agent:main:telegram:group:-7";
  const origin = { user_id: "9", user_name: "Robin\nOwner" };
  addHermesChat(source, { source: "telegram", kind: "group", key, origin, text: "group" });
  addHermesChat(source, { source: "telegram", kind: "dm", origin, text: "direct" });
  addHermesChat(source, { source: "signal", kind: "dm", text: "quiet", more: ["m-2", "m-3"] });
  addHermesChat(source, { source: "webhook", kind: "webhook", text: "webhook" });
  addHermesChat(source, { source: "cli", text: "terminal" });
  source.close();
  const { labels, kept, record } = await importedFrom({ home: root, env: {} });
  const nobody = "Hermes didn't keep the name";
  const named = {
    group: nobody,
    direct: "Robin Owner, in Hermes",
    quiet: nobody,
    webhook: "A webhook, in Hermes",
  };
  expect(labels()).toEqual(named);
  for (const text of [...Object.keys(named), "quiet 2", "quiet 3"])
    expect(kept(text)).toMatchObject(OTHERS);
  // Not said whose, and with no label.
  expect(kept("terminal")).toMatchObject({ person: null, allowed: null, people: [], all: false });
  // None of these is called the person's own, and how no message's run ended was kept.
  const people = record
    .shell()
    .tasks.flatMap(({ id }) =>
      record.snapshot(id).messages.filter(({ role }) => role === "person"),
    );
  const unknown = people.filter((each) => each.writerUnknown).map(({ text }) => text);
  expect(unknown.sort()).toEqual(["group", "quiet", "quiet 2", "quiet 3", "terminal"]);
  expect(people.every((each) => each.broughtOver)).toBe(true);
});
