// Apps on the wire (`server.ts`): who is sent them, what a refused write is answered with, a page
// kept as an app from its own file, a source compiled as it is read, and what clears old ones.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  APP_BOT_MOVING,
  APP_GONE,
  APP_NO_PAGE,
  APP_WRITE_LARGE,
  PAGE_TYPE,
} from "../src/apps/apps.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { HAS_APPS, MOVED_LIMITS, MOVE_LOST, moveOut, ownBots } from "../src/move.ts";
import { createFileStore, taskFileReader } from "../src/tools/files.ts";
import { createUploads } from "../src/tools/uploads.ts";
import { MAX_APP_OPS, MAX_APP_WRITE_BYTES } from "../src/wire/frames.ts";
import { commandScope, readScope } from "../src/wire/scopes.ts";
import { appSetUp, JSX, type AppSetUp } from "./app-record.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { connect, manualClock, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

/** Asks and gives the answer, with every frame before it left out. */
async function ask(peer: Peer, frame: Frame): Promise<Frame> {
  const id = randomUUID();
  peer.send({ ...frame, id });
  for (;;) {
    const given = await peer.next();
    if (given.id === id) return given;
  }
}
const command = (peer: Peer, kind: string, payload: Frame) =>
  ask(peer, { t: "command", kind, payload });
const read = (peer: Peer, kind: string, payload: Frame) => ask(peer, { t: "read", kind, payload });
async function nextOf(peer: Peer, t: string): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === t) return frame;
  }
}

async function served(before: (s: AppSetUp) => void = () => {}) {
  const s = await appSetUp();
  before(s);
  const files = createFileStore(tempDir("app-files-"));
  const readers = { "task.file": taskFileReader(s.record(), files) };
  const { port } = await serve(s.record(), { readers });
  /** A page of Pip's in its chat, with its bytes in the store. */
  const page = (text: string, name = "Budget.html") => {
    const hash = files.hold(Buffer.from(text));
    const payload = { taskId: s.taskId, name, type: PAGE_TYPE, size: Buffer.byteLength(text) };
    const { events } = s.record().commit({
      ...{ id: randomUUID(), kind: "file.send", payload: { ...payload, hash, caption: "" } },
      at: ++s.clock.now,
    });
    return (events[0]!.payload.file as { id: string }).id;
  };
  return { ...s, port, page };
}

describe("apps on the wire", () => {
  it("#6634: go only to a client that asks for them, and again after each change", async () => {
    const s = await served();
    const appId = s.make();
    const older = await owner(s.port);
    older.send({ t: "follow", stream: "shell" });
    expect(await nextOf(older, "shell")).not.toHaveProperty("apps");

    const peer = await owner(s.port);
    peer.send({ t: "follow", stream: "shell", apps: true });
    expect(await nextOf(peer, "shell")).toMatchObject({ apps: [{ id: appId, changed: 0 }] });
    s.add(appId, "a");
    expect(await nextOf(peer, "shell")).toMatchObject({ apps: [{ id: appId, changed: 1 }] });

    // One that reads only another kind of bot has neither the bot nor its app.
    const other = await owner(s.port, ["claude"]);
    other.send({ t: "follow", stream: "shell", apps: true });
    expect(await nextOf(other, "shell")).toMatchObject({ bots: [], apps: [] });
    expect(await read(other, "app.get", { appId })).toMatchObject({ ok: false, reason: APP_GONE });
  });

  it("#7785: only clients that understand apps without a bot see them, even in Recently deleted", async () => {
    const s = await served();
    const appId = s.make();
    s.ok("app.save", { appId });
    await s.settled("bot.remove", { botId: "pip" });
    const older = await owner(s.port);
    const current = await owner(s.port);
    older.send({ t: "follow", stream: "shell", apps: true });
    current.send({ t: "follow", stream: "shell", apps: true, appsStay: true });
    const kept = [{ id: appId, botId: "", taskId: null }];
    expect(await nextOf(older, "shell")).toMatchObject({ apps: [] });
    expect(await nextOf(current, "shell")).toMatchObject({ apps: kept });
    expect(await read(older, "app.get", { appId })).toMatchObject({ ok: false, reason: APP_GONE });
    expect(await read(current, "app.get", { appId })).toMatchObject({ value: kept[0] });
    s.ok("app.remove", { appId });
    expect(await read(older, "apps.removed", {})).toMatchObject({ value: { apps: [] } });
    expect(await read(current, "apps.removed", {})).toMatchObject({ value: { apps: kept } });
  });

  it("#6634: only followers asking for apps read summaries, without shapes or page values", async () => {
    const s = await served();
    const appId = s.make();
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    onTestFinished(() => prepare.mockRestore());
    const queries = () =>
      prepare.mock.calls.map(([sql]) => sql).filter((sql) => /FROM apps\b/i.test(sql));
    const peer = await owner(s.port);
    peer.send({ t: "follow", stream: "shell" });
    await nextOf(peer, "shell");
    s.task("pip");
    await nextOf(peer, "shell");
    expect(queries()).toEqual([]);
    peer.send({ t: "follow", stream: "shell", apps: true });
    expect(await nextOf(peer, "shell")).toMatchObject({ apps: [{ id: appId }] });
    s.read("apps.removed", {});
    expect(queries()).toHaveLength(2);
    expect(s.record().view((state) => state.pageKept("unused"))).toBe(false);
    expect(queries().at(-1)).toMatch(/^SELECT 1 FROM apps/);
    for (const sql of queries()) expect(sql).not.toMatch(/\*|collections_json|values_json/);
  });

  it("#6634: the welcome says this engine keeps them", async () => {
    const s = await served();
    const peer = await connect(s.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", apps: true });
  });

  it("#6634: a refused write is answered with the entry as it is now, or that it is gone", async () => {
    const s = await served();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    const [phone, mac] = [await owner(s.port), await owner(s.port)];
    const set = (weight: number, was: number) => ({
      appId,
      ops: [{ op: "update", id: "a", set: { weight }, was: { weight: was } }],
    });
    expect(await command(phone, "app.write", set(85, 80))).toMatchObject({ ok: true });
    const refused = await command(mac, "app.write", set(90, 80));
    expect(refused).toMatchObject({
      ...{ ok: false, kind: "app-record-changed", recordId: "a" },
      record: { id: "a", revision: 2, values: { weight: 85 } },
    });
    expect(refused).not.toHaveProperty("taskId");
    await command(phone, "app.write", { appId, ops: [{ op: "remove", id: "a", revision: 2 }] });
    expect(await command(mac, "app.write", set(90, 80))).toMatchObject({
      ...{ ok: false, recordId: "a", record: null },
    });
  });

  it("#6634: write and undo conflicts show entries only to devices that can read them", async () => {
    let credential = "";
    const s = await served(({ db, record }) => {
      addPerson(db, "sam");
      credential = addDevice(record(), db, "sam", ["operate"]);
    });
    const appId = s.make();
    s.add(appId, "a");
    s.ok("app.write", {
      appId,
      ops: [{ op: "update", id: "a", set: { reps: 2 }, was: { reps: null } }],
    });
    const writer = await connect(s.port);
    writer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await writer.next()).toMatchObject({ t: "welcome" });
    for (const peer of [writer, await owner(s.port, ["claude"])]) {
      expect(await read(peer, "app.records", { appId })).toMatchObject({ ok: false });
      expect(await read(peer, "app.activity", { appId })).toMatchObject({ ok: false });
      const ops = [{ op: "remove", id: "a", revision: 1 }];
      for (const result of [
        await command(peer, "app.write", { appId, ops }),
        await command(peer, "app.undo", { appId, change: 1 }),
      ]) {
        expect(result).toMatchObject({ ok: false, kind: "app-record-changed" });
        expect(result).not.toHaveProperty("record");
        expect(result).not.toHaveProperty("recordId");
      }
    }
  });

  it("#6634: a full 3 MiB write fits the socket and one byte more is refused to people and bots", async () => {
    const s = await served();
    const peer = await owner(s.port);
    const fields = Array.from({ length: 8 }, (_, i) => ({
      key: "n" + i,
      label: "Note",
      type: "text",
      default: '"'.repeat(3800),
    }));
    const appId = s.make({ collections: [{ key: "notes", label: "Notes", one: "note", fields }] });
    const ids = Array.from({ length: MAX_APP_OPS }, (_, i) => String(i).padStart(64, "0"));
    s.ok("app.write", {
      appId,
      ops: ids.map((id) => ({ op: "add", collection: "notes", id, values: {} })),
    });
    const was = Object.fromEntries(fields.map((field) => [field.key, field.default]));
    const values = Object.fromEntries(fields.map((field) => [field.key, ""]));
    const ops = ids.map((id) => ({ op: "update", id, set: { ...values, n0: "" }, was }));
    const size = () => Buffer.byteLength(JSON.stringify(ops));
    const each = Math.floor((MAX_APP_WRITE_BYTES - size()) / ops.length);
    for (const op of ops) op.set.n0 = "x".repeat(each);
    const first = ops[0]!.set;
    first.n0 += "x".repeat(MAX_APP_WRITE_BYTES - size());
    first.n0 += "x";
    expect(await command(peer, "app.write", { appId, ops })).toMatchObject({
      ok: false,
      reason: APP_WRITE_LARGE,
    });
    expect(s.send("app.write.bot", { botId: "pip", appId, ops }).error).toBe(APP_WRITE_LARGE);
    first.n0 = first.n0.slice(1);
    expect(size()).toBe(MAX_APP_WRITE_BYTES);
    expect(await command(peer, "app.write", { appId, ops })).toMatchObject({ ok: true });
    expect(s.get(appId).changed).toBe(2 * MAX_APP_OPS);
    const { changes, next } = s.activity(appId);
    expect(changes.length).toBeLessThan(MAX_APP_OPS);
    expect(next).toBe(changes.at(-1)!.change);
    expect(s.activity(appId, { before: next }).changes[0]!.change).toBe(next! - 1);
  });

  it("#6634: no client makes or revises one, or writes as a bot or the engine", async () => {
    const s = await served();
    const peer = await owner(s.port);
    for (const kind of ["app.make", "app.revise", "app.write.bot", "apps.expire"]) {
      expect(commandScope(kind), kind).toBeUndefined();
      expect(await command(peer, kind, {})).toMatchObject({ ok: false, reason: "unknown command" });
    }
    expect(readScope("app.record")).toBeUndefined();
    expect(await read(peer, "app.record", {})).toMatchObject({ ok: false, reason: "unknown read" });
    expect(await read(peer, "apps.removed", {})).toMatchObject({ value: { apps: [] } });
  });

  it("#6634: a device writes entries with operate, and keeps or deletes an app only with manage", async () => {
    let credential = "";
    const s = await served(({ db, record }) => {
      addPerson(db, "sam");
      credential = addDevice(record(), db, "sam", ["read", "operate", "manage"]);
    });
    const appId = s.make();
    const peer = await connect(s.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    const ops = [{ op: "add", id: "a", collection: "sets", values: { exercise: "Row" } }];
    expect(await command(peer, "app.write", { appId, ops })).toMatchObject({ ok: true });
    expect(await command(peer, "app.remove", { appId })).toMatchObject({ ok: false });
    expect(await read(peer, "app.records", { appId })).toMatchObject({
      value: { records: [{ createdBy: { kind: "person", name: "sam", you: true } }] },
    });
    // Theirs, and so the owner is told whose it is.
    expect(await read(await owner(s.port), "app.records", { appId })).toMatchObject({
      value: { records: [{ createdBy: { kind: "person", name: "sam" } }] },
    });
  });

  it("#6634: a page is kept from its own file, whatever source is sent, and its open chat is told", async () => {
    const s = await served();
    const text = `<!doctype html><html><body>${"Rent ".repeat(30_000)}</body></html>`;
    const fileId = s.page(text);
    const other = await owner(s.port);
    other.send({ t: "follow", stream: "task", taskId: s.taskId });
    const { sequence } = await nextOf(other, "task.snapshot");
    const peer = await owner(s.port);
    const save = { taskId: s.taskId, fileId, source: "<p>Mine</p>", values: [["rent", "900"]] };
    const saved = await command(peer, "app.save-page", save);
    expect(saved).toMatchObject({ ok: true });
    const appId = (saved.made as string[])[0]!;
    expect(await read(peer, "app.source", { appId })).toEqual({
      ...{ t: "answer", id: expect.any(String), ok: true },
      value: { n: 1, source: text, collections: [] },
    });
    const linked = { kind: "file.app", taskId: s.taskId, payload: { fileId, app: appId } };
    expect(await other.next()).toMatchObject({ t: "task.events", events: [linked] });
    const away = await owner(s.port);
    away.send({ t: "follow", stream: "task", taskId: s.taskId, after: sequence });
    expect(await away.next()).toMatchObject({ t: "task.events", events: [linked] });
    expect(await command(peer, "app.save-page", { ...save, fileId: "none" })).toMatchObject({
      ...{ ok: false, reason: APP_NO_PAGE },
    });
  });

  it("#6634: a purge or expiry clears a page's app live and on replay", async () => {
    const s = await served();
    const { taskId } = s;
    const fileId = s.page("<p>");
    for (const expire of [false, true]) {
      const appId = s.ok("app.save-page", { taskId, fileId, source: "<p>" });
      s.ok("app.remove", { appId });
      const peer = await owner(s.port);
      peer.send({ t: "follow", stream: "task", taskId });
      const { sequence } = await nextOf(peer, "task.snapshot");
      if (expire) s.ok("apps.expire", { before: s.clock.now });
      else s.ok("app.purge", { appId, removedAt: s.clock.now });
      const cleared = { kind: "file.app", taskId, payload: { fileId, app: null } };
      expect(s.record().eventsAfter(Number(sequence), { taskId })).toMatchObject([cleared]);
      const live = await peer.next();
      expect(live).toMatchObject({ t: "task.events", events: [cleared] });
      peer.send({ t: "follow", stream: "task", taskId, after: sequence });
      expect(await peer.next()).toEqual(live);
      const snapshot = s.record().snapshot(taskId);
      expect(snapshot.messages.at(-1)!.file).not.toHaveProperty("app");
      expect(snapshot.task!.lastSequence).toBe(snapshot.sequence);
    }
  });

  it("#6634: a source is compiled as it is read, and one that can't be says why", async () => {
    const s = await served();
    const appId = s.make();
    const peer = await owner(s.port);
    const { value } = (await read(peer, "app.source", { appId })) as { value: Frame };
    expect(value).toMatchObject({ n: 1, collections: [{ key: "sets" }] });
    expect(value).not.toHaveProperty("kind");
    expect(value.source).toContain("<!doctype html>");
    expect(value.source).not.toContain(JSX);
    expect(await read(peer, "app.source", { appId })).toMatchObject({ value });
    const bad = { botId: "pip", appId, kind: "jsx", source: "export default (", note: "Broken." };
    s.ok("app.version.use", { appId, n: 1 });
    expect(s.send("app.revise", bad).error).toBeNull();
    expect(await read(peer, "app.source", { appId, n: 2 })).toMatchObject({
      ...{ ok: false, reason: expect.stringContaining("Fix the JSX") },
    });
    expect(await read(peer, "app.source", { appId, n: 1 })).toMatchObject({ ok: true });
  });
});

it("#6634: a removed app goes for good after 30 days, and so does an older change, with no command", async () => {
  const s = await appSetUp();
  const clock = manualClock();
  const day = 24 * 60 * 60 * 1000;
  const kept = s.make();
  s.add(kept, "a");
  const removed = s.make();
  s.ok("app.remove", { appId: removed });
  const uploads = createUploads({
    ...{ record: s.record(), files: createFileStore(tempDir("app-files-")), sweep: () => {} },
    ...{ home: tempDir("app-home-"), clock },
  });
  onTestFinished(() => uploads.close());
  clock.advance(29 * day);
  expect(s.read("apps.removed", {})).toMatchObject({ apps: [{ id: removed }] });
  expect(s.activity(kept).changes).toHaveLength(1);
  clock.advance(day + 60_000);
  expect(s.read("apps.removed", {})).toEqual({ apps: [] });
  expect(s.activity(kept).changes).toEqual([]);
  expect(s.records(kept).records).toHaveLength(1);
});

it("#6634: a cleanup that fails is tried again a minute later", async () => {
  const s = await appSetUp();
  const clock = manualClock();
  const removed = s.make();
  s.ok("app.remove", { appId: removed });
  const record = s.record();
  const uploads = createUploads({
    ...{ record, files: createFileStore(tempDir("app-files-")), sweep: () => {} },
    ...{ home: tempDir("app-home-"), clock },
  });
  onTestFinished(() => uploads.close());
  const { commit } = record;
  const tried: string[] = [];
  vi.spyOn(record, "commit").mockImplementation((given) => {
    tried.push(given.kind);
    if (tried.length === 1) throw new Error("database or disk is full");
    return commit.call(record, given);
  });
  clock.advance(30 * 24 * 60 * 60 * 1000 + 60_000);
  expect(s.read("apps.removed", {})).toMatchObject({ apps: [{ id: removed }] });
  clock.advance(60_000);
  expect(tried).toEqual(["apps.expire", "apps.expire"]);
  expect(s.read("apps.removed", {})).toEqual({ apps: [] });
});

it("#6634: a bot moves only after its apps, including pages from chats, are deleted for good", async () => {
  const from = await otherComputer();
  const taskId = from.chat("Lifts");
  const { receipt } = from.commit("app.make", {
    ...{ botId: from.botId, taskId, name: "Lifts", icon: "box" },
    ...{ tint: "blue", kind: "html", source: "<p>" },
  });
  const home = { record: testRecord(recordPath()), botsRoot: tempDir("moved-home-") };
  await expect(moveTo(home, from)).rejects.toThrow(HAS_APPS);
  const drop = () =>
    from.record.commit({
      ...{ id: randomUUID(), kind: "move.dropped", at: 5_000 },
      payload: { botId: from.botId },
    }).receipt.error;
  expect(drop()).toBe(HAS_APPS);
  expect(from.record.view((state) => state.bot(from.botId)?.status)).toBe("ready");
  const move = () => moveTo({ ...home, working: true }, from);
  const remove = async (appId: string) => {
    const removedAt = from.commit("app.remove", { appId }).events[0]!.occurredAt;
    await expect(move()).rejects.toThrow(HAS_APPS);
    expect(drop()).toBe(HAS_APPS);
    from.commit("app.purge", { appId, removedAt });
  };
  await remove(receipt.made[0]!);
  const { events } = from.commit("file.send", {
    taskId,
    name: "Plan.html",
    type: PAGE_TYPE,
    size: 3,
    hash: "a".repeat(64),
  });
  const fileId = (events[0]!.payload.file as { id: string }).id;
  const page = from.commit("app.save-page", { taskId, fileId, source: "<p>" });
  await remove(page.receipt.made[0]!);
  expect((await move()).botId).toBeTruthy();
});

it("#6634: a bot takes no new apps while moving and can make them again after a lost link", async () => {
  const s = await appSetUp();
  const record = s.record();
  const own = ownBots({ record, botsRoot: s.botsRoot, closeBot: async () => {} });
  const page = { taskId: s.taskId, fileId: s.page(), source: "<p>" };
  const app = {
    botId: "pip",
    taskId: s.taskId,
    name: "Lifts",
    icon: "box",
    tint: "blue",
    kind: "html",
    source: "<p>",
  };
  const lost = async () => {
    expect(record.view((state) => state.bot("pip")?.arrivalJoin)).toBe("home/join");
    expect(s.send("app.make", app).error).toBe(APP_BOT_MOVING);
    expect(s.send("app.save-page", page).error).toBe(APP_BOT_MOVING);
    throw new Error(MOVE_LOST);
  };
  await expect(
    moveOut(
      own,
      lost,
      tempDir("moving-"),
      "home/join",
      ["pip"],
      undefined,
      true,
      true,
      MOVED_LIMITS,
    ),
  ).rejects.toThrow(MOVE_LOST);
  expect(record.view((state) => state.bot("pip")?.arrivalJoin)).toBe("home/join");
  s.ok("app.make", app);
  s.ok("app.save-page", page);
});
