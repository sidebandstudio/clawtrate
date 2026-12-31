// Unlinking a sent thread link, and taking a queued message back, through the session, against a
// real engine in this process.
import { randomUUID } from "node:crypto";
import type { ScriptStep } from "@clawtrate/agents";
import {
  ACTIVE_RUN_MESSAGE,
  AttachmentStore,
  CHANGED_WHILE_CHOOSING,
  unsureSend,
  validateAttachmentMeta,
  withThreadLinks,
  type BridgeSession,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { createEngineSession, NOT_CONNECTED, NotAvailable, RETRY_MAX_MS } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/** A task's first turn waits here until `release`; the turns after it finish at once. */
function held() {
  let release = () => {};
  const until = new Promise<void>((resolve) => (release = resolve));
  const turns: ScriptStep[][] = [[{ type: "pause", ms: 1 }], [], [], []];
  return { turns, clock: { sleep: () => until }, release };
}

/** A bot's open task "Plan", a task "Bed" to link, and a session whose host keeps `store`. */
async function setUp(waits = false, options: Parameters<typeof peer>[1] = {}) {
  const turns = held();
  const done = [[{ type: "say" as const, pieces: ["Read it."] }], [], []];
  const { address } = await engine(waits ? turns.turns : done, {
    ...(waits ? { agent: { clock: turns.clock } } : {}),
  });
  const me = await peer(address, options);
  const botId = await bot(me);
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
  await session.apply({ type: "openSession", key });
  const bed = (await session.apply({ type: "newTask", botId, label: "Bed" })).key;
  await until(me.client, (state) => (state.tasksByBot[botId]?.length ?? 0) > 2);
  return { address, me, session, store, key, bed, release: turns.release };
}

const send = (
  session: BridgeSession,
  key: string,
  text: string,
  linkKeys: string[] = [],
  attachmentIds: string[] = [],
) => session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds, linkKeys });

const sent = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);

const message = (me: Peer, key: string, id: string) =>
  me.client.record(key)?.messages.find((each) => each.id === id);

/** The message's chip as the transcript draws it. */
const chip = (me: Peer, key: string, id: string) =>
  me.client.state.transcripts[key]?.items.find((item) => item.id === id)?.links?.[0];

describe("unlinking a sent thread on the engine", () => {
  it("turns the chip to no longer linked from the engine's record, once", async () => {
    const { me, session, key, bed } = await setUp();
    const { messageId } = await send(session, key, "Look at this", [bed]);
    await until(me.client, () => chip(me, key, messageId)?.state === "open");

    const unlink = { type: "unlinkThread", key, messageId, taskId: bed } as const;
    await session.apply({ ...unlink, stamp: stamp(me.client) });
    await until(me.client, () => chip(me, key, messageId)?.state === "unlinked");
    const link = message(me, key, messageId)!.links[0]!;
    expect(link).toMatchObject({ taskId: bed, state: "unlinked" });

    // A second press writes nothing: the record is as it was.
    const sequence = me.client.record(key)!.sequence;
    await session.apply({ ...unlink, stamp: stamp(me.client) });
    expect(me.client.record(key)!.sequence).toBe(sequence);
    expect(message(me, key, messageId)!.links[0]).toEqual(link);
  });

  it("sends nothing when the chip was drawn on another connection", async () => {
    const { me, session, key, bed } = await setUp();
    const { messageId } = await send(session, key, "Look at this", [bed]);
    const stale = { ...stamp(me.client), target: stamp(me.client).target - 1 };
    await expect(
      session.apply({ type: "unlinkThread", key, messageId, taskId: bed, stamp: stale }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(sent(me, "message.unlink")).toEqual([]);
  });

  it("is refused in the engine's words while the message waits, and the chip stays", async () => {
    const { me, session, key, bed } = await setUp(true);
    await send(session, key, "First");
    const { messageId } = await send(session, key, "Then this", [bed]);
    // Waiting, it is on the shelf: its link is the record's.
    await until(me.client, () => message(me, key, messageId)?.links[0]?.state === "open");
    await expect(
      session.apply({
        type: "unlinkThread",
        key,
        messageId,
        taskId: bed,
        stamp: stamp(me.client),
      }),
    ).rejects.toThrow("That message is still waiting.");
    expect(message(me, key, messageId)!.links[0]).toMatchObject({ state: "open" });
  });
});

describe("taking a queued message back on the engine", () => {
  it("#5883: the rail takes a closed chat's files and links back just once", async () => {
    const { me, session, store, key, bed, release } = await setUp(true);
    await send(session, key, "First");
    const file = store.add({ fileName: "seeds.txt", mimeType: "text/plain" }, 5, () =>
      Buffer.from("seeds").toString("base64"),
    ).id;
    const { messageId } = await send(session, key, "Then this", [bed], [file]);
    const queued = await until(me.client, () => message(me, key, messageId));
    await session.apply({ type: "closeSession", key });
    const settling = stamp(me.client);
    const read = () => session.apply({ type: "waitingToSettle", key, stamp: settling });
    expect(await read()).toEqual({ count: 1, last: messageId });
    const edit = { type: "takeBackMessage", key, messageId, settling } as const;
    await expect(session.apply({ ...edit, key: bed })).rejects.toThrow("not waiting");
    const looked = await session.apply({ ...edit, look: true });
    expect(looked).toMatchObject({ text: "Then this", links: [bed], at: queued.createdAt });
    // #6804: the id it was sent under, with the chat closed too.
    expect(queued.commandId).toMatch(/^message-send:/);
    expect(looked).toMatchObject({ sendId: queued.commandId });
    expect(sent(me, "queued.take-back")).toHaveLength(0);
    expect(await session.apply(edit)).toMatchObject({
      text: "Then this",
      attachments: [{ id: queued.files[0]!.id, fileName: "seeds.txt" }],
      links: [bed],
    });
    // A second window answering the same question gets no copy.
    await expect(session.apply(edit)).rejects.toThrow("not waiting");
    expect(sent(me, "queued.take-back")).toHaveLength(1);
    expect(await read()).toEqual({ count: 0, last: null });
    expect(session.openTasks().has(key)).toBe(false);
    release();
  });

  it("#6804: an engine that doesn't say what sent a waiting message is read by the open chat, else nothing is said", async () => {
    const { me, session, store, key, release } = await setUp(true);
    await send(session, key, "First");
    const file = store.add({ fileName: "seeds.txt", mimeType: "text/plain" }, 5, () =>
      Buffer.from("seeds").toString("base64"),
    ).id;
    const { messageId } = await send(session, key, "Then this", [], [file]);
    const queued = await until(me.client, () => message(me, key, messageId));
    const read = me.client.read.bind(me.client);
    me.client.read = async (kind, payload) => {
      const answer = await read(kind, payload);
      if (kind === "task.waiting")
        delete (answer as { message?: { commandId?: unknown } }).message?.commandId;
      return answer;
    };
    const settling = stamp(me.client);
    const look = () =>
      session.apply({ type: "takeBackMessage", key, messageId, settling, look: true });
    expect((await look()).sendId).toBe(queued.commandId);
    const record = me.client.record.bind(me.client);
    me.client.record = () => undefined;
    expect(await look()).not.toHaveProperty("sendId");
    me.client.record = record;
    release();
  });

  it("gives its words, its files under the same ids and its links, and leaves the queue", async () => {
    const { me, session, store, key, bed } = await setUp(true);
    await send(session, key, "First");
    const file = store.add({ fileName: "seeds.txt", mimeType: "text/plain" }, 5, () =>
      Buffer.from("seeds").toString("base64"),
    ).id;
    // As the composer sends it: the chip's link after the words.
    const chips = await session.apply({ type: "linkTasks", keys: [bed] });
    const text = withThreadLinks("Then this", chips);
    const { messageId } = await send(session, key, text, [bed], [file]);
    const queued = await until(me.client, () => message(me, key, messageId));
    const fileId = queued.files[0]!.id;
    // Its row shows its words, not the link its chip added after them.
    const row = () =>
      me.client.state.transcripts[key]?.outbox.find((each) => each.id === messageId);
    expect(row()?.text).toBe("Then this");

    // Looked at first (#5884), it stays where it is.
    const look = await session.apply({ type: "takeBackMessage", key, messageId, look: true });
    expect(row()?.text).toBe("Then this");
    expect(sent(me, "queued.take-back")).toEqual([]);
    const back = await session.apply({ type: "takeBackMessage", key, messageId });
    expect(back).toEqual(look);
    expect(back).toEqual({
      text: "Then this",
      attachments: [{ id: fileId, fileName: "seeds.txt", mimeType: "text/plain", sizeBytes: 5 }],
      links: [bed],
      sendId: queued.commandId,
    });
    await until(me.client, () => message(me, key, messageId) === undefined);
    expect(me.client.state.transcripts[key]?.outbox.map((each) => each.id)).not.toContain(
      messageId,
    );

    // Sent again from the composer, the file goes under its id, put once.
    const puts = sent(me, "file.put.begin").length;
    const again = await send(session, key, text, back.links, [fileId]);
    expect(sent(me, "file.put.begin")).toHaveLength(puts);
    const resent = await until(me.client, () => message(me, key, again.messageId));
    expect(resent.files.map((each) => each.id)).toEqual([fileId]);
  });

  it("keeps a link pasted into the words, which links nothing, on the row and taken back", async () => {
    const { me, session, key, bed } = await setUp(true);
    await send(session, key, "First");
    const chips = await session.apply({ type: "linkTasks", keys: [bed] });
    // The link written as a chip's, but sent with no chip: the message links nothing.
    const text = withThreadLinks("See this", chips);
    const { messageId } = await send(session, key, text);
    await until(me.client, () => message(me, key, messageId));
    const row = me.client.state.transcripts[key]?.outbox.find((each) => each.id === messageId);
    expect(row?.text).toBe(text);
    const back = await session.apply({ type: "takeBackMessage", key, messageId });
    expect(back).toMatchObject({ text, links: [] });
  });

  it("is refused once its turn has started, and gives nothing back", async () => {
    const { me, session, key, release } = await setUp(true);
    await send(session, key, "First");
    const { messageId } = await send(session, key, "Then this");
    await until(me.client, () => message(me, key, messageId));
    release();
    await until(me.client, (state) =>
      state.transcripts[key]?.runs.every((run) => run.state === "completed"),
    );
    await expect(session.apply({ type: "takeBackMessage", key, messageId })).rejects.toThrow(
      "That message is not waiting.",
    );
    await expect(
      session.apply({ type: "takeBackMessage", key, messageId, settling: stamp(me.client) }),
    ).rejects.toThrow("That message is not waiting.");
    expect(message(me, key, messageId)?.text).toBe("Then this");
  });
});

const TAKE = "queued.take-back";

/**
 * A message waits behind a running turn, and Edit is pressed on it under `editId`: with its command
 * lost on the way to the engine, or the engine's answer lost on the way back, until `found`. With
 * `rail`, Stop and settle takes it out in its place, with the chat closed.
 */
async function edited(lost: "command" | "answer", rail = false) {
  const editId = randomUUID();
  let losing = true;
  const at = await setUp(true, {
    withhold: (frame) => losing && lost === "command" && frame.kind === TAKE,
    drop: (frame) => losing && lost === "answer" && frame.t === "result" && frame.id === editId,
  });
  const { me, session, key } = at;
  await send(session, key, "First");
  const { messageId } = await send(session, key, "Then this");
  await until(me.client, () => message(me, key, messageId));
  if (rail) await session.apply({ type: "closeSession", key });
  const how = rail && { settling: stamp(me.client) };
  const ended = session.apply({ type: "takeBackMessage", key, messageId, editId, ...how }).then(
    () => null,
    (error: unknown) => error,
  );
  await expect.poll(() => sent(me, TAKE).length).toBe(1);
  if (lost === "answer" && !rail) await until(me.client, () => !message(me, key, messageId));
  /** Asked from a window that has the chat open. */
  const find = (from: Pick<Peer, "apply">) =>
    from.apply({ type: "findSent", key, sendId: editId, edit: messageId });
  return {
    ...{ ...at, messageId, editId, ended },
    /** The connection ends, and is there again. */
    async cut() {
      me.sockets.at(-1)!.socket.terminate();
      await until(me.client, (state) => state.connection.status === "reconnecting");
    },
    async back() {
      losing = false;
      me.clock.advance(RETRY_MAX_MS);
      await until(me.client, (state) => state.connection.status === "connected");
    },
    find,
    /** The app ends, and is started again with the chat open. */
    async restart() {
      me.client.stop();
      const later = await peer(at.address);
      await later.apply({ type: "openSession", key });
      await until(later.client, (state) => state.transcripts[key]?.status === "ready");
      return later;
    },
    /** What the app that ended still had on its way reaches the engine after all. */
    late: (from: Peer) =>
      from.client.commandOnce(TAKE, { messageId, replyQuotes: true }, editId).then(
        () => null,
        (error: unknown) => (error as Error).message,
      ),
  };
}

describe("an Edit whose answer is lost", () => {
  it("#5884: the message the engine took out is found by its id on the next connection, taken out once", async () => {
    const { me, session, key, messageId, editId, ended, cut, back, find } = await edited("answer");
    await cut();
    expect(unsureSend(await ended)).toBe(true);
    await expect(find(session)).rejects.toThrow(NOT_CONNECTED);
    await back();
    expect(await find(session)).toEqual({ found: "taken-back", reason: "" });
    expect(message(me, key, messageId)).toBeUndefined();
    expect(sent(me, TAKE).map(({ id }) => id)).toEqual([editId, editId]);
  });

  it("#5884: an app started again finds it too", async () => {
    const { ended, key, messageId, restart, find } = await edited("answer");
    const later = await restart();
    expect(unsureSend(await ended)).toBe(true);
    expect(message(later, key, messageId)).toBeUndefined();
    expect(await find(later)).toEqual({ found: "taken-back", reason: "" });
  });

  it("#5884: one whose Edit never arrived is taken out when it is asked for, and not again by a late Edit", async () => {
    const { key, messageId, restart, find, late } = await edited("command");
    const later = await restart();
    expect(message(later, key, messageId)?.text).toBe("Then this");
    expect(await find(later)).toEqual({ found: "taken-back", reason: "" });
    await until(later.client, () => !message(later, key, messageId));
    const { sequence } = later.client.record(key)!;
    expect(await late(later)).toBeNull();
    expect(later.client.record(key)!.sequence).toBe(sequence);
  });

  it("#5884: one that started running meanwhile stays in the chat, also when the Edit arrives late", async () => {
    const { key, messageId, release, restart, find, late } = await edited("command");
    const later = await restart();
    release();
    await until(later.client, (state) =>
      state.transcripts[key]?.runs.every((run) => run.state === "completed"),
    );
    expect(await find(later)).toEqual({ found: "sent" });
    expect(await late(later)).toBe("That message is not waiting.");
    expect(message(later, key, messageId)?.text).toBe("Then this");
  });
});

it("#5883: a message Stop and settle takes out is found by its id once its chat is open, with the answer lost", async () => {
  const at = await edited("answer", true);
  const { me, session, key, messageId, editId, ended, cut, back, find } = at;
  await cut();
  expect(unsureSend(await ended)).toBe(true);
  await back();
  await session.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  expect(await find(session)).toEqual({ found: "taken-back", reason: "" });
  await until(me.client, () => !message(me, key, messageId));
  expect(sent(me, TAKE).map(({ id }) => id)).toEqual([editId, editId]);
});

it("#5883: an app that settles without asking about waiting messages is told of them, in a chat that works", async () => {
  const { me, session, key, release } = await setUp(true);
  await send(session, key, "First");
  const { messageId } = await send(session, key, "Then this");
  await until(me.client, () => message(me, key, messageId));
  await expect(
    session.apply({ type: "archiveTask", key, stop: true, stamp: stamp(me.client) }),
  ).rejects.toThrow("You have a message waiting in this chat. Edit or cancel it first.");
  expect(message(me, key, messageId)).toMatchObject({ text: "Then this" });
  release();
});

it("#5883: an older engine can settle a known running chat only while no words wait", async () => {
  const { me, session, key, bed, release } = await setUp(true);
  await send(session, key, "First");
  await until(me.client, () =>
    me.client.record(key)?.turns.some((turn) => turn.status === "running"),
  );
  const read = me.client.read.bind(me.client);
  me.client.read = (kind, payload) =>
    kind === "task.waiting" ? Promise.reject(new NotAvailable()) : read(kind, payload);
  const waiting = (task: string) =>
    session.apply({ type: "waitingToSettle", key: task, stamp: stamp(me.client) });
  expect(await waiting(key)).toEqual({ count: 0, last: null, older: true });
  await expect(waiting(bed)).rejects.toThrow(ACTIVE_RUN_MESSAGE);
  const { messageId } = await send(session, key, "Then this");
  await until(me.client, () => message(me, key, messageId));
  await expect(waiting(key)).rejects.toThrow(ACTIVE_RUN_MESSAGE);
  const record = me.client.record(key)!;
  const queued = record.messages.find((each) => each.id === messageId)!;
  for (const from of [{ fromBot: "other" }, { checkInId: "routine" }]) {
    me.client.record = () => ({ ...record, messages: [{ ...queued, ...from }] });
    expect(await waiting(key)).toEqual({ count: 0, last: null, older: true });
  }
  // The task snapshot includes queued turns even for a message beyond the loaded page.
  me.client.record = () => ({ ...record, earlier: true, messages: [] });
  await expect(waiting(key)).rejects.toThrow(ACTIVE_RUN_MESSAGE);
  expect(sent(me, "queued.take-back")).toHaveLength(0);
  expect(sent(me, "task.archive")).toHaveLength(0);
  release();
});
