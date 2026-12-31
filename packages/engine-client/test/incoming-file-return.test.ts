// A file that came with another bot's message, opened as its task is returned to: the read is asked
// for before the task's snapshot is here, and the message may be older than the snapshot's page.
// Against a real engine in this process, whose snapshot the test holds back or shortens, so what
// comes first is the test's to say and never a clock's.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CHANGED_WHILE_CHOOSING, fromBase64, NOT_OPEN_IN_VIEW } from "@clawtrate/core";
import { FILE_GONE } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { handedForSave } from "../src/commands/handed.ts";
import { createEngineSession } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

type Incoming = { key: string; artifactId: string; bytes: Buffer };

/** Ada sends June one plan.txt for each of `texts`, each with a message, and so a task, of its own. */
async function received(...texts: string[]) {
  const started = await engine([
    texts.map((_, n) => ({
      type: "tool" as const,
      id: `send-${n}`,
      tool: "message_bot",
      input: { bot: "June", message: "Plant these.", files: [`${n}/plan.txt`] },
    })),
  ]);
  const me = await peer(started.address);
  const ada = await bot(me, "Ada", undefined, "full");
  await bot(me, "June");
  for (const [n, text] of texts.entries()) {
    const path = join(started.home, "bots", ada, `${n}/plan.txt`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const { key } = await me.apply({ type: "createTask", botId: ada, text: "Go", label: null });
  await me.apply({ type: "openSession", key });
  const cards = await until(me.client, (state) => {
    const sent = (state.transcripts[key]?.runs ?? [])
      .flatMap((run) => run.steps)
      .flatMap(({ messaged }) => messaged ?? []);
    return (
      sent.length === texts.length && sent.every((card) => card.files?.[0]?.artifactId) && sent
    );
  });
  await me.apply({ type: "closeSession", key });
  const files = cards.map(({ taskId, files: [file] = [] }, n): Incoming => {
    expect(file!.name).toBe("plan.txt");
    return { key: taskId!, artifactId: file!.artifactId!, bytes: Buffer.from(texts[n]!) };
  });
  return { ...started, me, files };
}

/** A copy of an engine's home, once it stopped: every id of the first, under an engine id of its own. */
function secondHome(home: string) {
  const copy = join(tempDir("engine-copy-"), "home");
  cpSync(home, copy, { recursive: true });
  const db = new DatabaseSync(join(copy, "record.sqlite"));
  db.prepare("UPDATE meta SET value = ? WHERE key = 'engine_id'").run(
    "0f0e0d0c-0b0a-4908-8706-050403020100",
  );
  db.close();
  return copy;
}

const open = (me: Peer, { key }: Incoming) => me.apply({ type: "openSession", key });
const close = (me: Peer, { key }: Incoming) => me.apply({ type: "closeSession", key });
const read = (me: Peer, { key, artifactId }: Incoming, at = stamp(me.client)) =>
  me.apply({ type: "readChatFile", key, artifactId, stamp: at });

/** Holds the task's snapshots back; `held` waits for the next one to be here. */
function holdSnapshots(me: Peer, { key }: Incoming) {
  me.hold.when = (frame) => frame.t === "task.snapshot" && frame.taskId === key;
  return {
    held: () =>
      new Promise<void>((resolve) => {
        if (me.hold.frames.length > 0) return resolve();
        me.hold.onHeld = resolve;
      }),
    deliver() {
      me.hold.when = null;
      for (const { deliver } of me.hold.frames.splice(0)) deliver();
    },
  };
}

/** What was asked of the engine for a file's bytes or a task's handed files, in order. */
const asked = (me: Peer) =>
  me.sockets
    .flatMap(({ sent }) => sent)
    .filter(({ kind }) => kind === "task.file" || kind === "task.handed")
    .map(({ kind }) => kind);

/** Every answer the engine owes has come: it answers in order, and this one is asked last. */
const answered = (me: Peer) => me.client.read("checkins.unread", {});

async function opens(me: Peer, file: Incoming, reading = read(me, file)) {
  const found = await reading;
  if (found.status !== "content") throw new Error(JSON.stringify(found));
  expect(Buffer.from(fromBase64(found.transfer.data)!)).toEqual(file.bytes);
}

describe("#6465: an incoming file opened as its task is returned to", () => {
  it("#6465: opens and saves once a late snapshot shows it, from one read", async () => {
    const { me, files } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    await open(me, file);
    await opens(me, file);
    await close(me, file);
    const before = asked(me).length;

    const snapshot = holdSnapshots(me, file);
    await open(me, file);
    let settled = false;
    const reading = read(me, file).finally(() => (settled = true));
    await snapshot.held();
    await answered(me);
    expect(me.client.record(file.key)).toBeUndefined();
    expect([settled, asked(me).slice(before)]).toEqual([false, []]);

    snapshot.deliver();
    await opens(me, file, reading);
    expect(asked(me).slice(before)).toEqual(["task.file"]);
    const saved: Uint8Array[] = [];
    const save = handedForSave(me.client, stamp(me.client), file.key, file.artifactId);
    for await (const piece of save.pieces()) saved.push(piece);
    expect(Buffer.concat(saved)).toEqual(file.bytes);
  });

  it("#6465: left before the snapshot, reads nothing then or later, and a return reads it once", async () => {
    const { me, files } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    // Another window has the task open, so its snapshot still comes after this one leaves.
    const other = createEngineSession(me.client);
    const snapshot = holdSnapshots(me, file);
    await other.apply({ type: "openSession", key: file.key });
    await open(me, file);
    const left = expect(read(me, file)).rejects.toThrow(NOT_OPEN_IN_VIEW);
    await snapshot.held();
    await close(me, file);
    snapshot.deliver();
    await left;
    await answered(me);
    expect(asked(me)).toEqual([]);

    await open(me, file);
    await opens(me, file);
    expect(asked(me)).toEqual(["task.file"]);
  });

  it("#6465: a window that goes while its task is loading ends the read, and nothing is asked", async () => {
    const { me, files } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    const snapshot = holdSnapshots(me, file);
    await open(me, file);
    const gone = expect(read(me, file)).rejects.toThrow("disconnected");
    await snapshot.held();
    me.session.dispose();
    await gone;
    snapshot.deliver();
    await answered(me);
    expect(asked(me)).toEqual([]);
  });

  it("#6465: files of one name in two tasks each open as their own, whichever snapshot is late", async () => {
    const { me, files } = await received("Cedar\n", "Amber\n");
    const [cedar, amber] = files as [Incoming, Incoming];
    expect(cedar.key).not.toBe(amber.key);
    const snapshot = holdSnapshots(me, cedar);
    await open(me, cedar);
    const first = read(me, cedar);
    await snapshot.held();
    await open(me, amber);
    await opens(me, amber);
    // Neither task gives the other's file.
    expect(await read(me, { ...amber, artifactId: cedar.artifactId })).toMatchObject({
      status: "failed",
    });
    snapshot.deliver();
    await opens(me, cedar, first);
    expect(asked(me)).toEqual(["task.file", "task.handed", "task.file"]);
  });

  it("#6465: a machine with the same task and file ids never answers for the one the file was opened on", async () => {
    const { files, home, close: stop } = await received("Cedar\n");
    const [file] = files as [Incoming];
    await stop();
    const copy = secondHome(home);
    const one = await engine([], { home });
    const two = await engine([], { home: copy });
    const mine = await peer(one.address);
    await until(mine.client, (state) => state.connection.gatewayId !== null);
    const first = stamp(mine.client);
    const snapshot = holdSnapshots(mine, file);
    await open(mine, file);
    const refused = expect(read(mine, file)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await snapshot.held();
    void mine.client.connect({ url: two.address });
    await refused;
    mine.hold.when = null;
    await until(
      mine.client,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayId !== first.gatewayId,
    );
    await until(mine.client, () => mine.client.record(file.key));
    // The first machine's late snapshot is no news to the second.
    snapshot.deliver();
    await answered(mine);
    await expect(read(mine, file, first)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(asked(mine)).toEqual([]);
    // Opened again there, it is that machine's own.
    await opens(mine, file);
  });

  it("#6465: a file the task doesn't have still fails, after one look and no more", async () => {
    const { me, files } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    const snapshot = holdSnapshots(me, file);
    await open(me, file);
    const reading = read(me, { ...file, artifactId: "f-0" });
    await snapshot.held();
    snapshot.deliver();
    expect(await reading).toEqual({ status: "failed", message: "The file didn't load." });
    // More of the task's news sets off nothing.
    me.client.reload(file.key);
    await until(me.client, () => me.client.record(file.key));
    await answered(me);
    expect(asked(me)).toEqual(["task.handed"]);
  });

  it("#6465: a file whose bytes are gone says so after a late snapshot, asked for once", async () => {
    const { me, files, home } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    rmSync(join(home, "files"), { recursive: true });
    const snapshot = holdSnapshots(me, file);
    await open(me, file);
    const reading = read(me, file);
    await snapshot.held();
    snapshot.deliver();
    expect(await reading).toEqual({ status: "failed", message: FILE_GONE, gone: true });
    await answered(me);
    expect(asked(me)).toEqual(["task.file"]);
  });
});

/**
 * A client whose tasks, once `page.moved` is set, open without the messages that brought files, as
 * when newer ones have filled the page the engine sends.
 */
async function pagedPeer(address: string) {
  const page = { moved: false };
  const me = await peer(address, {
    reshape(frame) {
      if (!page.moved || frame.t !== "task.snapshot") return;
      const messages = frame.messages as { files: unknown[] }[];
      Object.assign(frame, {
        messages: messages.filter(({ files }) => files.length === 0),
        earlier: true,
      });
    },
  });
  await connected(me.client);
  return { me, page };
}

const save = (me: Peer, { key, artifactId }: Incoming) =>
  handedForSave(me.client, stamp(me.client), key, artifactId);
const older = (me: Peer) =>
  me.sockets.flatMap(({ sent }) => sent).filter(({ kind }) => kind === "task.history");

describe("#6465: an incoming file on a message older than the page its task opens with", () => {
  it("#6465: opened before, it opens and saves on return from one read, with no older page asked for", async () => {
    const { address, files } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    const { me, page } = await pagedPeer(address);
    await open(me, file);
    await opens(me, file);
    await close(me, file);
    const before = asked(me).length;

    page.moved = true;
    await open(me, file);
    await opens(me, file);
    expect(me.client.record(file.key)).toMatchObject({ earlier: true });
    expect(me.client.record(file.key)!.messages.flatMap((message) => message.files)).toEqual([]);
    expect([asked(me).slice(before), older(me)]).toEqual([["task.file"], []]);
    const saved: Uint8Array[] = [];
    for await (const piece of save(me, file).pieces()) saved.push(piece);
    expect(Buffer.concat(saved)).toEqual(file.bytes);

    await close(me, file);
    expect(() => save(me, file)).toThrow("The file didn't load.");
  });

  it("#6465: files of one name in two tasks each open as their own, and neither task gives the other's", async () => {
    const { address, files } = await received("Cedar\n", "Amber\n");
    const [cedar, amber] = files as [Incoming, Incoming];
    const { me, page } = await pagedPeer(address);
    for (const file of [cedar, amber]) {
      await open(me, file);
      await opens(me, file);
      await close(me, file);
    }
    page.moved = true;
    for (const file of [amber, cedar]) {
      await open(me, file);
      await opens(me, file);
    }
    const before = asked(me).length;
    expect(await read(me, { ...amber, artifactId: cedar.artifactId })).toMatchObject({
      status: "failed",
    });
    expect(await read(me, { ...cedar, artifactId: amber.artifactId })).toMatchObject({
      status: "failed",
    });
    expect(asked(me).slice(before)).toEqual(["task.handed", "task.handed"]);
  });

  it("#6565: files of one name too large to show, in two tasks, each save whole on return, whichever task's read is answered first", async () => {
    // Each 6 MB, of one size, so only their bytes tell them apart.
    const { address, files } = await received(
      "Cedar\n".repeat(1_048_576),
      "Amber\n".repeat(1_048_576),
    );
    const [cedar, amber] = files as [Incoming, Incoming];
    const { me, page } = await pagedPeer(address);
    for (const file of [cedar, amber]) {
      await open(me, file);
      expect(await read(me, file)).toMatchObject({ status: "too-large" });
      await close(me, file);
    }
    page.moved = true;
    const snapshot = holdSnapshots(me, cedar);
    await open(me, cedar);
    const late = read(me, cedar);
    await snapshot.held();
    await open(me, amber);
    expect(await read(me, amber)).toMatchObject({ status: "too-large" });
    snapshot.deliver();
    expect(await late).toMatchObject({ status: "too-large" });
    // No bytes until a Save, and no older messages.
    expect([asked(me), older(me)]).toEqual([[], []]);

    for (const file of [cedar, amber]) {
      const { name, size, pieces } = save(me, file);
      expect([name, size]).toEqual(["plan.txt", file.bytes.length]);
      const saved: Uint8Array[] = [];
      for await (const piece of pieces()) saved.push(piece);
      expect(Buffer.concat(saved).equals(file.bytes)).toBe(true);
    }
    for (const [task, other] of [
      [cedar, amber],
      [amber, cedar],
    ] as const)
      expect(() => save(me, { ...task, artifactId: other.artifactId })).toThrow(
        "The file didn't load.",
      );
  });

  it("#6565: a file too large to show gives no bytes on return once the engine no longer keeps it, or its task is deleted", async () => {
    const { address, files, home } = await received(
      "Cedar\n".repeat(1_048_576),
      "Amber\n".repeat(1_048_576),
    );
    const [cedar, amber] = files as [Incoming, Incoming];
    const { me, page } = await pagedPeer(address);
    for (const file of [cedar, amber]) {
      await open(me, file);
      expect(await read(me, file)).toMatchObject({ status: "too-large" });
      await close(me, file);
    }
    page.moved = true;
    for (const file of [cedar, amber]) await open(me, file);

    await me.apply({ type: "deleteTask", key: amber.key, stamp: stamp(me.client) });
    await expect((async () => save(me, amber).pieces().next())()).rejects.toThrow();

    const held = save(me, cedar);
    rmSync(join(home, "files"), { recursive: true });
    await expect(held.pieces().next()).rejects.toThrow(FILE_GONE);
  });

  it("#6465: a failed first read leaves no incoming file to reopen or save off the page", async () => {
    const { address, files, home } = await received("Cedar\n");
    const [file] = files as [Incoming];
    const { me, page } = await pagedPeer(address);
    rmSync(join(home, "files"), { recursive: true });
    await open(me, file);
    expect(await read(me, file)).toEqual({ status: "failed", message: FILE_GONE, gone: true });
    await close(me, file);
    page.moved = true;
    await open(me, file);
    expect(await read(me, file)).toEqual({ status: "failed", message: "The file didn't load." });
    expect(() => save(me, file)).toThrow("The file didn't load.");
    expect(asked(me)).toEqual(["task.file", "task.handed"]);
  });

  it("#6465: never opened here, it isn't looked for in the older messages", async () => {
    const { address, files } = await received("Beds: tomatoes.\n");
    const [file] = files as [Incoming];
    const { me, page } = await pagedPeer(address);
    page.moved = true;
    await open(me, file);
    expect(await read(me, file)).toEqual({ status: "failed", message: "The file didn't load." });
    expect([asked(me), older(me)]).toEqual([["task.handed"], []]);
  });

  it("#6465: opened on one machine, it is never read from another with the same task and file ids", async () => {
    const { files, home, close: stop } = await received("Cedar\n");
    const [file] = files as [Incoming];
    await stop();
    const copy = secondHome(home);
    const one = await engine([], { home });
    const two = await engine([], { home: copy });
    const { me, page } = await pagedPeer(one.address);
    await open(me, file);
    await opens(me, file);
    const first = stamp(me.client);
    const before = asked(me).length;

    page.moved = true;
    void me.client.connect({ url: two.address });
    await until(
      me.client,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayId !== first.gatewayId,
    );
    await until(me.client, () => me.client.record(file.key));
    await expect(read(me, file, first)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(await read(me, file)).toMatchObject({ status: "failed" });
    expect(() => save(me, file)).toThrow("The file didn't load.");
    expect(asked(me).slice(before)).toEqual(["task.handed"]);
  });
});
