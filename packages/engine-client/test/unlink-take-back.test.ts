// Unlinking a sent thread link, and taking a queued message back, through the session, against a
// real engine in this process.
import { randomUUID } from "node:crypto";
import type { ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  CHANGED_WHILE_CHOOSING,
  unsureSend,
  validateAttachmentMeta,
  withThreadLinks,
  type BridgeSession,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { createEngineSession, NOT_CONNECTED, RETRY_MAX_MS } from "../src/index.ts";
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
    expect(message(me, key, messageId)?.text).toBe("Then this");
  });
});

const TAKE = "queued.take-back";

/**
 * A message waits behind a running turn, and Edit is pressed on it under `editId`: with its command
 * lost on the way to the engine, or the engine's answer lost on the way back, until `found`.
 */
async function edited(lost: "command" | "answer") {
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
  const ended = session.apply({ type: "takeBackMessage", key, messageId, editId }).then(
    () => null,
    (error: unknown) => error,
  );
  await expect.poll(() => sent(me, TAKE).length).toBe(1);
  if (lost === "answer") await until(me.client, () => !message(me, key, messageId));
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
