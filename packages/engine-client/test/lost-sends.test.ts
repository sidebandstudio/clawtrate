// A message whose answer a lost connection cut off: it waits in its task, goes again by itself under
// its own id once its task was read on the next connection, or comes back to the composer with why.
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  newSendId,
  refusedFiles,
  takenBackSend,
  unansweredSend,
  unsureSend,
  validateAttachmentMeta,
} from "@clawtrate/core";
import {
  ENGINE_PROTOCOL,
  FAULT_UNKNOWN,
  MAX_TASK_FILE_BYTES,
  messageSettleIdOf,
  TOO_MUCH_WAITING,
} from "@clawtrate/engine/wire";
import { EngineClosingError, EngineRecord } from "@clawtrate/engine";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { BACK, SENDS_ITSELF_MS } from "../src/client.ts";
import { fileStopped, readWhole } from "../src/commands/files.ts";
import { createEngineSession, NOT_CONNECTED, RETRY_FIRST_MS, RETRY_MAX_MS } from "../src/index.ts";
import { bot, engine, peer, SECRET, until, type Peer } from "./engine.ts";

type Frame = Record<string, unknown>;
const HELLO: ScriptStep[] = [{ type: "say", pieces: ["Hello."] }];
const isSend = (frame: Frame) => frame.kind === "message.send";

/** A task whose first turn has finished, and a line that can be made dead: open, but nothing gets through. */
async function idle(options: Parameters<typeof peer>[1] = {}, home?: string) {
  const line = { dead: false };
  const server = await engine([HELLO, [], [], [], []], home === undefined ? {} : { home });
  const me = await peer(server.address, {
    ...options,
    withhold: (frame) => line.dead || options.withhold?.(frame) === true,
  });
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  return { me, key, server, botId, line };
}

const send = (me: Peer, key: string, text: string) =>
  me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });

/** Pressed, and its command out on the socket in use. */
const press = async (me: Peer, key: string, text: string) => {
  const sending = send(me, key, text);
  sending.catch(() => {});
  const out = () =>
    sends(me)
      .at(-1)!
      .some((frame) => (frame.payload as Frame).text === text);
  await expect.poll(out, { interval: 5 }).toBe(true);
  return { ended: endOf(sending) };
};

/** What a send ends with: its error, or null when it went. */
const endOf = (sending: Promise<unknown>) =>
  sending.then(
    () => null,
    (error: unknown) => error as Error,
  );

const said = (me: Peer, key: string) =>
  me.client.state.transcripts[key]?.items.flatMap((item) =>
    item.role === "user" && item.blocks[0]?.kind === "text" ? [item.blocks[0].text] : [],
  );
const rows = (me: Peer, key: string) => me.client.state.transcripts[key]!.outbox;

/** The host's store of a person's files, a session of its own with it, and one file in it. */
const withFile = async (me: Peer, key: string, room = 1024) => {
  const store = new (class extends AttachmentStore {
    override check(meta: { fileName: unknown; mimeType: unknown }) {
      return validateAttachmentMeta(meta.fileName, meta.mimeType);
    }
  })({ newId: randomUUID, maxTotalBytes: room });
  const session = createEngineSession(me.client, { attachments: store });
  await session.apply({ type: "openSession", key });
  const { id } = store.add({ fileName: "a.txt", mimeType: "text/plain" }, 2, () =>
    Buffer.from("hi").toString("base64"),
  );
  return { store, session, id };
};

const drop = async (me: Peer) => {
  me.sockets.at(-1)!.socket.terminate();
  await until(me.client, (state) => state.connection.status === "reconnecting");
};
/** The next dial, however long its wait, and its welcome. */
const back = async (me: Peer) => {
  me.clock.advance(RETRY_MAX_MS);
  await until(me.client, (state) => state.connection.status === "connected");
};
const sends = (me: Peer) => me.sockets.map(({ sent }) => sent.filter(isSend));

/** What a lost connection still carried reaches the engine after all: its answer to `frame`. */
async function letThrough(address: string, frame: Frame): Promise<Frame> {
  const socket = new WebSocket(address);
  onTestFinished(() => socket.terminate());
  await once(socket, "open");
  const answers = on(socket, "message");
  socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET }));
  socket.send(JSON.stringify(frame));
  for await (const [data] of answers) {
    const answer = JSON.parse(String(data)) as Frame;
    if (answer.t === "result" && answer.id === frame.id) return answer;
  }
  throw new Error("The engine never answered.");
}

/** The settles that went, on every connection. */
const settles = (me: Peer) =>
  me.sockets.flatMap(({ sent }) => sent.filter((frame) => frame.kind === "message.settle"));

describe("a message whose connection is lost before its answer", () => {
  it("#5864: sent into a connection that is open but dead, it stays in the chat and goes by itself on the next", async () => {
    const { me, key, line } = await idle({ liveness: true });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await until(me.client, (state) => state.transcripts[key]!.outbox.length === 1);
    while (me.client.state.connection.status === "connected") {
      me.clock.advance(5_000);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(rows(me, key)).toMatchObject([{ text: "Next", onItsWay: true, carried: "waiting" }]);
    line.dead = false;
    await back(me);
    expect(await ended).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Next"]);
    const [first, again] = sends(me);
    expect(again).toEqual(first!.slice(-1));
  });

  it("#5864: goes by itself however often the connection ends, always the same command, and is one message", async () => {
    let lost = true;
    const { me, key } = await idle({
      withhold: (frame) => lost && isSend(frame) && (frame.payload as Frame).text === "Next",
    });
    const { ended } = await press(me, key, "Next");
    for (let times = 1; times <= 3; times++) {
      await drop(me);
      await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
      lost = times < 3;
      await back(me);
      await expect.poll(() => sends(me).at(-1)!.length, { interval: 5 }).toBe(1);
    }
    expect(await ended).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Next"]);
    expect(
      new Set(
        sends(me)
          .flat()
          .map((frame) => JSON.stringify(frame)),
      ).size,
    ).toBe(2);
  });

  it("#5864: the engine took it and restarted before its answer came: it is in the chat once, and isn't sent again", async () => {
    const { me, key, server } = await idle();
    me.hold.when = (frame) => frame.t === "result" || frame.t === "task.events";
    const { ended } = await press(me, key, "Next");
    await expect.poll(() => me.hold.frames.some(({ frame }) => frame.t === "result")).toBe(true);
    me.hold.frames = [];
    await server.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.hold.when = null;
    me.routeTo(await engine([[], []], { home: server.home }));
    await back(me);
    expect(await ended).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Next"]);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#5864: an engine that can't say which command sent a message is sent nothing again, and the words come back", async () => {
    const { me, key, line } = await idle({
      reshape: (frame) => {
        for (const message of (frame.messages ?? []) as Frame[]) delete message.commandId;
      },
    });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    // Read whole, so what it holds says that it names no commands.
    me.client.reload(key);
    await back(me);
    const error = await ended;
    expect(error?.message).toBe(BACK.unsure);
    expect(unsureSend(error)).toBe(true);
    expect(unansweredSend(error)).toBe(false);
    expect(rows(me, key)).toEqual([]);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#5864: older than ten minutes by the clock on the wall, a sleep too, it is never sent by itself and comes back", async () => {
    const { me, key, line } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    me.clock.step(SENDS_ITSELF_MS);
    await back(me);
    const error = await ended;
    expect(error?.message).toBe(BACK.old);
    expect(unsureSend(error)).toBe(false);
    expect(rows(me, key)).toEqual([]);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#7505: a message already waiting offline before sleep stops promising to send after waking offline", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await server.close();
    await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
    me.clock.step(60 * 60_000);
    // The first check after sleep gives a returning connection one last chance to answer.
    me.clock.advance(5_000);
    me.clock.advance(29_999);
    expect(rows(me, key)).toHaveLength(1);
    me.clock.advance(1);
    await expect.poll(() => rows(me, key)).toHaveLength(0);
    const error = await ended;
    expect(error?.message).toBe(BACK.unsure);
    expect(unsureSend(error)).toBe(true);
    expect(
      sends(me)
        .flat()
        .filter((frame) => (frame.payload as Frame).text === "Next"),
    ).toHaveLength(1);
  });

  it("#5864: with no connection for ten minutes it comes back, and says that it may have arrived", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await server.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
    me.clock.advance(SENDS_ITSELF_MS - 1);
    expect(rows(me, key)).toMatchObject([{ text: "Next", carried: "waiting" }]);
    me.clock.advance(1);
    const error = await ended;
    expect(error?.message).toBe(BACK.unsure);
    expect(unsureSend(error)).toBe(true);
    expect(rows(me, key)).toEqual([]);
  });

  it("#5864: while its chat is still being read it says that it goes again, and comes back when its ten minutes end", async () => {
    const { me, key, line } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    me.hold.when = (frame) => frame.t === "task.events" || frame.t === "task.snapshot";
    await back(me);
    expect(rows(me, key)).toMatchObject([{ text: "Next", carried: "again" }]);
    expect(sends(me)[1]).toEqual([]);
    me.clock.advance(SENDS_ITSELF_MS);
    expect((await ended)?.message).toBe(BACK.unsure);
    expect(rows(me, key)).toEqual([]);
  });

  it("#5864: never goes behind something newer of the person's: it comes back", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    const phone = await peer(server.address);
    await until(phone.client, (state) => state.connection.status === "connected");
    await phone.apply({ type: "openSession", key });
    await until(phone.client, (state) => state.transcripts[key]?.status === "ready");
    await send(phone, key, "Newer");
    line.dead = false;
    await back(me);
    expect((await ended)?.message).toBe(BACK.newer);
    expect(said(me, key)).toEqual(["Hi", "Newer"]);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#5864: once words are back in the box what was sent before can't arrive any more, and sent again they are one message", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const pressed = [await press(me, key, "Next"), await press(me, key, "And then")];
    await drop(me);
    const phone = await peer(server.address);
    await until(phone.client, (state) => state.connection.status === "connected");
    await phone.apply({ type: "openSession", key });
    await until(phone.client, (state) => state.transcripts[key]?.status === "ready");
    await send(phone, key, "Newer");
    line.dead = false;
    await back(me);
    const errors = await Promise.all(pressed.map(({ ended }) => ended));
    expect(errors.map((error) => error?.message)).toEqual([BACK.newer, BACK.lost]);
    const held = sends(me)[0]!.slice(-2);
    expect(settles(me).map((frame) => frame.id)).toEqual(
      held.map((frame) => messageSettleIdOf(String(frame.id))),
    );
    for (const frame of held)
      expect(await letThrough(server.address, frame)).toMatchObject({ ok: false });
    await send(me, key, "Next");
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Newer", "Next"]);
  });

  it("#5864: older than ten minutes, what was sent can't arrive any more either", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    me.clock.step(SENDS_ITSELF_MS);
    await back(me);
    expect((await ended)?.message).toBe(BACK.old);
    const [frame] = sends(me)[0]!.slice(-1);
    expect(await letThrough(server.address, frame!)).toMatchObject({ ok: false });
    expect(said(me, key)).toEqual(["Hi"]);
  });

  it("#5864: one that arrived after its chat was read is in the chat, and isn't given back", async () => {
    let unread = false;
    const { me, key, line, server } = await idle({
      // The chat as it was read before the message came.
      reshape: (frame) => {
        if (unread && frame.t === "task.events") frame.events = [];
      },
    });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    expect(await letThrough(server.address, sends(me)[0]!.at(-1)!)).toMatchObject({ ok: true });
    line.dead = false;
    unread = true;
    me.clock.step(SENDS_ITSELF_MS);
    await back(me);
    expect(await ended).toBeNull();
    expect(settles(me)).toHaveLength(1);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#5864: in a chat read only in part it is still known whether the message is there", async () => {
    for (const arrives of [false, true]) {
      let inPart = false;
      const { me, key, line, server } = await idle({
        reshape: (frame) => {
          if (inPart && frame.t === "task.snapshot")
            Object.assign(frame, { messages: [], earlier: true });
        },
      });
      line.dead = true;
      const { ended } = await press(me, key, "Next");
      await drop(me);
      const held = sends(me)[0]!.at(-1)!;
      if (arrives) expect(await letThrough(server.address, held)).toMatchObject({ ok: true });
      line.dead = false;
      inPart = true;
      me.client.reload(key);
      await back(me);
      expect((await ended)?.message).toBe(arrives ? undefined : BACK.lost);
      // Also one that stands further up than is read here has no row of its own any more.
      expect(rows(me, key)).toEqual([]);
      expect(sends(me)[1]).toEqual([]);
      expect(await letThrough(server.address, held)).toMatchObject({ ok: arrives });
    }
  });

  it("#5864: when the connection ends again before that is known, it is asked again on the next", async () => {
    let lost = true;
    const { me, key, line } = await idle({
      withhold: (frame) => lost && frame.kind === "message.settle",
    });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    me.clock.step(SENDS_ITSELF_MS);
    await back(me);
    await expect.poll(() => settles(me).length, { interval: 5 }).toBe(1);
    await drop(me);
    lost = false;
    // Its last look is on: the next dial comes well within it.
    me.clock.advance(RETRY_FIRST_MS);
    expect((await ended)?.message).toBe(BACK.old);
    const [first, again] = settles(me);
    expect(again).toEqual(first);
  });

  it("#5864: older than ten minutes it is looked for half a minute and no more, however often the connection ends", async () => {
    const { me, key, line } = await idle({ withhold: (frame) => frame.kind === "message.settle" });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    me.clock.step(SENDS_ITSELF_MS);
    await drop(me);
    line.dead = false;
    let left = 30_000;
    for (const asked of [1, 2, 3]) {
      me.clock.advance(RETRY_FIRST_MS);
      left -= RETRY_FIRST_MS;
      await expect.poll(() => settles(me).length, { interval: 5 }).toBe(asked);
      await drop(me);
    }
    expect(rows(me, key)).toHaveLength(1);
    me.clock.advance(left);
    expect((await ended)?.message).toBe(BACK.unsure);
    expect(rows(me, key)).toEqual([]);
  });

  it("#5864: an engine that can't close what was sent, or an older id, comes back as one that may have arrived", async () => {
    for (const older of ["engine", "id"]) {
      const { me, key, line } = await idle({
        rewrite: (frame) => {
          if (older === "engine" && frame.kind === "message.settle") frame.kind = "message.unknown";
        },
      });
      line.dead = true;
      const sending = me.apply({
        ...{ type: "sendMessage", key, text: "Next", mode: "auto", attachmentIds: [] },
        ...(older === "id" && { sendId: randomUUID() }),
      });
      const ended = endOf(sending);
      await expect.poll(() => sends(me)[0]!.length, { interval: 5 }).toBe(2);
      await drop(me);
      line.dead = false;
      me.clock.step(SENDS_ITSELF_MS);
      await back(me);
      const error = await ended;
      expect(error?.message, older).toBe(BACK.unsure);
      expect(unsureSend(error), older).toBe(true);
      expect(sends(me)[1]).toEqual([]);
    }
  });

  it("#5864: several go in the order they were pressed, one pressed while they go again behind them", async () => {
    const { me, key, line } = await idle();
    line.dead = true;
    const first = [await press(me, key, "One"), await press(me, key, "Two")];
    await drop(me);
    line.dead = false;
    const reads = (frame: Frame) => frame.t === "task.events" || frame.t === "task.snapshot";
    me.hold.when = reads;
    await back(me);
    const last = send(me, key, "Three");
    await until(me.client, () => rows(me, key).length === 3);
    expect(rows(me, key).map(({ text, carried }) => [text, carried])).toEqual([
      ["One", "again"],
      ["Two", "waiting"],
      ["Three", "again"],
    ]);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    expect(await Promise.all([...first.map(({ ended }) => ended), endOf(last)])).toEqual([
      null,
      null,
      null,
    ]);
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "One", "Two", "Three"]);
  });

  it("#5864: when the first comes back, those behind it come back too", async () => {
    const { me, key, line } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "One");
    await drop(me);
    line.dead = false;
    me.clock.step(SENDS_ITSELF_MS);
    me.hold.when = (frame) => frame.t === "task.events";
    await back(me);
    const behind = endOf(send(me, key, "Two"));
    await until(me.client, () => rows(me, key).length === 2);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    const errors = await Promise.all([ended, behind]);
    expect(errors.map((error) => error?.message)).toEqual([BACK.old, BACK.lost]);
    expect(rows(me, key)).toEqual([]);
    expect(said(me, key)).toEqual(["Hi"]);
  });

  it("#5864: pressed with no connection, a message is refused at once and never kept to go later", async () => {
    const { me, key, line } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "One");
    await drop(me);
    expect((await endOf(send(me, key, "Two")))?.message).toBe(NOT_CONNECTED);
    line.dead = false;
    await back(me);
    expect(await ended).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "One"]);
  });

  it("#5864: a message never overtakes one whose files are still going up", async () => {
    const { me, key } = await idle();
    const { session, id } = await withFile(me, key);
    me.hold.when = (frame) => frame.t === "answer";
    const first = session.apply({
      ...{ type: "sendMessage", key, text: "One", mode: "auto" },
      attachmentIds: [id],
    });
    const puts = () => me.sockets[0]!.sent.some(({ kind }) => String(kind).startsWith("file.put"));
    await expect.poll(puts, { interval: 5 }).toBe(true);
    const second = send(me, key, "Two");
    await until(me.client, () => rows(me, key).length === 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sends(me)[0]!.map((frame) => (frame.payload as Frame).text)).toEqual(["Hi"]);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    await Promise.all([first, second]);
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "One", "Two"]);
  });

  it("#5864: one that can't be written on a connection that still seems up is tried now and then, not over and over", async () => {
    let tries = 0;
    let broken = false;
    const { me, key, line } = await idle({
      rewrite: (frame) => {
        if (!broken || !isSend(frame)) return;
        tries += 1;
        throw new Error("The socket is closing.");
      },
    });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    broken = true;
    await back(me);
    await expect.poll(() => tries, { interval: 5 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(tries).toBe(1);
    me.clock.advance(RETRY_FIRST_MS);
    await expect.poll(() => tries, { interval: 5 }).toBe(2);
    broken = false;
    me.clock.advance(RETRY_FIRST_MS);
    expect(await ended).toBeNull();
  });

  it("#5864: handed to another bot, it is found in the chat it was sent from and handed over once", async () => {
    const { me, key } = await idle();
    const other = await bot(me, "Bea");
    me.hold.when = (frame) => frame.t === "result" || frame.t === "task.events";
    const handing = me.apply({
      ...{ type: "sendMessage", key, text: "For Bea", mode: "auto", attachmentIds: [] },
      handTo: other,
    });
    await expect.poll(() => me.hold.frames.some(({ frame }) => frame.t === "result")).toBe(true);
    me.hold.frames = [];
    await drop(me);
    me.hold.when = null;
    await back(me);
    const { messageId } = await handing;
    await until(me.client, () => rows(me, key).length === 0);
    expect(me.client.record(key)!.messages.map(({ id }) => id)).toContain(messageId);
    expect(me.sockets[1]!.sent.some((frame) => frame.kind === "task.handTo")).toBe(false);
    expect(me.client.state.tasksByBot[other]!.filter(({ isMain }) => !isMain)).toHaveLength(1);
  });

  it("#5864: Try again whose answer can't be known is pressed once more and still sends once", async () => {
    let lost = false;
    const { me, key } = await idle({ withhold: (frame) => lost && isSend(frame) });
    const messageId = me.client.record(key)!.messages[0]!.id;
    lost = true;
    const again = () => endOf(me.apply({ type: "sendAgain", key, messageId }));
    const first = again();
    await expect.poll(() => sends(me)[0]!.length, { interval: 5 }).toBe(2);
    await drop(me);
    await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
    me.routeTo({ address: "ws://127.0.0.1:9/ws" });
    me.clock.advance(SENDS_ITSELF_MS);
    expect((await first)?.message).toBe(BACK.unsure);
    expect((await again())?.message).toBe(BACK.unsure);
    expect(sends(me).flat()).toHaveLength(2);
  });

  it("#5864: while it waits the person takes it back, and it never goes", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    const held = sends(me)[0]!.at(-1)!;
    await drop(me);
    await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    // Nobody can say now whether it arrived.
    expect(unsureSend(await ended)).toBe(true);
    expect(rows(me, key)).toEqual([]);
    line.dead = false;
    await back(me);
    await send(me, key, "After");
    expect(sends(me)[1]!.map((frame) => (frame.payload as Frame).text)).toEqual(["After"]);
    // Its id was closed on the new connection, ahead of anything sent there.
    expect(settles(me)).toHaveLength(1);
    expect(await letThrough(server.address, held)).toMatchObject({ ok: false });
    expect(said(me, key)).toEqual(["Hi", "After"]);
  });

  it("#5864: taken back on its way, its words are back once it can't arrive beside them", async () => {
    const { me, key, server } = await idle({
      withhold: (frame) => isSend(frame) && (frame.payload as Frame).text === "Next",
    });
    const { ended } = await press(me, key, "Next");
    const [row] = rows(me, key);
    for (const _press of ["first", "second"])
      await me.apply({ type: "cancelQueued", key, messageId: row!.id });
    const error = await ended;
    expect([error?.message, takenBackSend(error)]).toEqual([BACK.taken, true]);
    expect(rows(me, key)).toEqual([]);
    expect(settles(me)).toHaveLength(1);
    expect(await letThrough(server.address, sends(me)[0]!.at(-1)!)).toMatchObject({ ok: false });
    expect(said(me, key)).toEqual(["Hi"]);
  });

  it("#5864: taken back when the engine has it already, it is in the chat and nothing is given back", async () => {
    const { me, key } = await idle();
    // Neither its answer nor the chat has said so yet.
    me.hold.when = (frame) =>
      frame.t === "task.events" ||
      (frame.t === "result" && String(frame.id).startsWith("message-send:"));
    const { ended } = await press(me, key, "Next");
    await expect.poll(() => me.hold.frames.some(({ frame }) => frame.t === "result")).toBe(true);
    await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    expect(unansweredSend(await ended)).toBe(true);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    await until(me.client, () => said(me, key)!.length === 2);
    expect([said(me, key), rows(me, key)]).toEqual([["Hi", "Next"], []]);
  });

  it("#5864: taken back while the engine doesn't answer, its words are back after five seconds as one that may have arrived", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    const held = sends(me)[0]!.at(-1)!;
    await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    // Its words are on the screen all the while, and its row says what is going on.
    expect(rows(me, key)).toMatchObject([{ text: "Next", takingBack: true }]);
    me.clock.advance(5_000);
    const error = await ended;
    expect([error?.message, unsureSend(error)]).toEqual([BACK.unsure, true]);
    expect(rows(me, key)).toEqual([]);
    await drop(me);
    line.dead = false;
    await back(me);
    await expect.poll(() => settles(me).length, { interval: 5 }).toBe(2);
    expect(await letThrough(server.address, held)).toMatchObject({ ok: false });
    expect(said(me, key)).toEqual(["Hi"]);
  });

  it.each(["doesn't know how to close an id", "refuses to"])(
    "#5864: taken back on an engine that %s, it may have arrived, and is never said to be taken back",
    async (how) => {
      const { me, key } = await idle({
        withhold: (frame) => isSend(frame) && (frame.payload as Frame).text === "Next",
        rewrite: (frame) => {
          if (how !== "refuses to" && frame.kind === "message.settle")
            frame.kind = "message.unknown";
        },
        reshape: (frame) => {
          if (how === "refuses to" && String(frame.id).startsWith("message-settle:"))
            Object.assign(frame, { ok: false, reason: "Not now." });
        },
      });
      const { ended } = await press(me, key, "Next");
      await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
      const error = await ended;
      expect([error?.message, unsureSend(error), takenBackSend(error)]).toEqual([
        ...[BACK.unsure, true, false],
      ]);
      expect(rows(me, key)).toEqual([]);
      // By its id, as the older engine reads its kind as another.
      const asked = me.sockets.flatMap(({ sent }) => sent).map(({ id }) => String(id));
      expect(asked.filter((id) => id.startsWith("message-settle:"))).toHaveLength(1);
    },
  );

  it("#5864: taken back as the connection ends, its words are back at once as one that may have arrived", async () => {
    const { me, key, line } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    expect(rows(me, key)[0]).not.toHaveProperty("takingBack");
    await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    expect(rows(me, key)).toMatchObject([{ takingBack: true }]);
    await drop(me);
    expect((await ended)?.message).toBe(BACK.unsure);
    expect(rows(me, key)).toEqual([]);
  });

  it("#5864: one taken back holds back none behind it, also when nobody can say whether it arrived", async () => {
    const { me, key, line } = await idle({
      withhold: (frame) => frame.kind === "message.settle",
    });
    line.dead = true;
    const { ended } = await press(me, key, "One");
    await drop(me);
    line.dead = false;
    me.hold.when = (frame) => frame.t === "task.events" || frame.t === "task.snapshot";
    await back(me);
    const behind = endOf(send(me, key, "Two"));
    await until(me.client, () => rows(me, key).length === 2);
    await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    me.clock.advance(5_000);
    expect((await ended)?.message).toBe(BACK.unsure);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    expect(await behind).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Two"]);
  });

  it("#5864: goes only to the engine it was written for", async () => {
    const { me, key, line, server } = await idle();
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await server.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    line.dead = false;
    me.routeTo(await engine([]));
    await back(me);
    // It may have been taken there, and that engine can't be asked any more.
    expect(unsureSend(await ended)).toBe(true);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#5864: its chat or its bot deleted meanwhile, it says which and goes nowhere", async () => {
    for (const whole of [false, true]) {
      const { me, key, line, server, botId } = await idle();
      line.dead = true;
      const { ended } = await press(me, key, "Next");
      await drop(me);
      const other = await peer(server.address);
      await until(other.client, (state) => state.connection.status === "connected");
      if (whole) {
        await other.client.command("bot.remove", { botId });
        await other.client.command("bot.purge", { botId });
      } else await other.client.command("task.delete", { taskId: key });
      line.dead = false;
      await back(me);
      expect((await ended)?.message).toBe(whole ? BACK.botGone : BACK.chatGone);
      expect(sends(me)[1]).toEqual([]);
    }
  });

  it("#5864: refused when it goes again, it is given back only once its chat says the first wasn't taken", async () => {
    let refuse = false;
    let lost = false;
    const { me, key } = await idle({
      reshape: (frame) => {
        if (refuse && frame.t === "result") Object.assign(frame, { ok: false, reason: "Not now." });
      },
      withhold: (frame) => isSend(frame) && lost,
    });
    lost = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    lost = false;
    refuse = true;
    await back(me);
    expect(await ended).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Next"]);
  });

  it("#5864: refused when it goes again, what went first can't arrive any more once the words are back", async () => {
    let refuse = false;
    const { me, key, line, server } = await idle({
      // The engine refuses this before it keeps anything under the id, as it does by a rule of the
      // moment: it says nothing of what went first.
      rewrite: (frame) => {
        if (refuse && isSend(frame)) frame.kind = "message.unknown";
      },
    });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    const held = sends(me)[0]!.at(-1)!;
    line.dead = false;
    refuse = true;
    await back(me);
    expect((await ended)?.message).toBe("reserved id");
    expect(rows(me, key)).toEqual([]);
    refuse = false;
    expect(await letThrough(server.address, held)).toMatchObject({ ok: false });
    expect(said(me, key)).toEqual(["Hi"]);
  });

  it("#5864: refused when it goes again, on an engine that can't close what went first, it may have arrived", async () => {
    let refuse = false;
    const { me, key, line } = await idle({
      rewrite: (frame) => {
        if (refuse && (isSend(frame) || frame.kind === "message.settle"))
          frame.kind = "message.unknown";
      },
    });
    line.dead = true;
    const { ended } = await press(me, key, "Next");
    await drop(me);
    line.dead = false;
    refuse = true;
    await back(me);
    expect(unsureSend(await ended)).toBe(true);
  });

  it("#5864: with files, goes again with the same files, uploaded once", async () => {
    const { me, key, line } = await idle();
    const { store, session, id } = await withFile(me, key);
    me.cut.after = (frame) => {
      if (!isSend(frame)) return false;
      line.dead = false;
      return true;
    };
    const sending = session.apply({
      type: "sendMessage",
      key,
      text: "Next",
      mode: "auto",
      attachmentIds: [id],
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await back(me);
    expect(await endOf(sending)).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    const files = me.client.record(key)!.messages.map((message) => message.files.length);
    expect(files.filter((count) => count > 0)).toEqual([1]);
    expect(store.available()).toBe(1024);
  });

  it("#5864: a new chat made with its first message goes again, and is one chat", async () => {
    const { me, key, botId, line } = await idle();
    const chats = me.client.state.tasksByBot[botId]!.length;
    line.dead = true;
    const making = me.apply({
      type: "createTask",
      botId,
      text: "First",
      label: null,
      linkKeys: [key],
    });
    await expect
      .poll(() => me.sockets[0]!.sent.filter((frame) => frame.kind === "task.create").length)
      .toBe(2);
    await drop(me);
    line.dead = false;
    await back(me);
    const made = await making;
    await until(me.client, () => said(me, made.key)?.length === 1);
    expect(me.client.state.tasksByBot[botId]).toHaveLength(chats + 1);
    expect(me.sockets[1]!.sent.filter((frame) => frame.kind === "task.create")).toHaveLength(1);
  });
});

/** What an app that opens the chat later is told of the message sent as `sendId`. */
const find = async (me: Peer, key: string, sendId: string) =>
  (await me.apply({ type: "findSent", key, sendId })).found;
const sendAs = (me: Peer, key: string, text: string, sendId: string) =>
  me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [], sendId });

describe("a message whose files the app's own pause cut off", () => {
  /** A message with a file, paused with a piece of it on its way; `message` pauses with its command there instead. */
  async function cutOff(at: "file.put.piece" | "message.send" = "file.put.piece") {
    let held = true;
    const made = await idle({
      withhold: (frame) => held && at === "file.put.piece" && frame.kind === at,
    });
    const { me, key } = made;
    const { session, id } = await withFile(me, key);
    if (at === "message.send") me.hold.when = (frame) => frame.t === "result";
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    const ended = endOf(session.apply({ ...command, attachmentIds: [id] }));
    const out = () =>
      at === "message.send"
        ? me.hold.frames.length > 0
        : me.sockets.at(-1)!.sent.some(({ kind }) => kind === at);
    await expect.poll(out, { interval: 5 }).toBe(true);
    held = false;
    me.hold.when = null;
    me.hold.frames = [];
    me.client.pause();
    return { ...made, session, ended };
  }
  const comesBack = async (me: Peer) => {
    me.client.retry();
    await until(me.client, (state) => state.connection.status === "connected");
  };
  const wentWithFile = async (me: Peer, key: string) => {
    await until(me.client, () => rows(me, key).length === 0);
    expect(said(me, key)).toEqual(["Hi", "Next"]);
    const files = me.client.record(key)!.messages.flatMap((message) => message.files);
    expect(files).toMatchObject([{ name: "a.txt", size: 2 }]);
    const whole = await readWhole(me.client, key, files[0]!.id, 2);
    expect(Buffer.from(whole!).toString()).toBe("hi");
  };

  it("#8487: goes by itself when the app is opened again, once, with its file whole", async () => {
    const { me, key, ended } = await cutOff();
    await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
    await comesBack(me);
    expect(await ended).toBeNull();
    await wentWithFile(me, key);
    expect(sends(me)[1]).toHaveLength(1);
  });

  it("#8487: goes too when the app is left and opened in one moment, as iOS stops its timers", async () => {
    const { me, key, ended } = await cutOff();
    await comesBack(me);
    expect(await ended).toBeNull();
    await wentWithFile(me, key);
  });

  it("#8487: goes when the engine started again meanwhile, and isn't sent twice when the engine had taken it", async () => {
    const { me, key, server, ended } = await cutOff();
    await server.close();
    me.routeTo(await engine([[], []], { home: server.home }));
    await comesBack(me);
    expect(await ended).toBeNull();
    await wentWithFile(me, key);

    const taken = await cutOff("message.send");
    await comesBack(taken.me);
    expect(await taken.ended).toBeNull();
    await wentWithFile(taken.me, taken.key);
    expect(sends(taken.me)[1]).toEqual([]);
  });

  it("#8487: taken back while the app was away, it never goes", async () => {
    const { me, key, session, ended } = await cutOff();
    await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
    await session.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    const error = await ended;
    expect([error?.message, takenBackSend(error)]).toEqual([BACK.taken, true]);
    await comesBack(me);
    expect(said(me, key)).toEqual(["Hi"]);
    expect(sends(me)[1]).toEqual([]);
  });

  it("#8487: comes back behind a newer message, after ten minutes away, and on another engine", async () => {
    const newer = await cutOff();
    const phone = await peer(newer.server.address);
    await until(phone.client, (state) => state.connection.status === "connected");
    await phone.apply({ type: "openSession", key: newer.key });
    await send(phone, newer.key, "Newer");
    await comesBack(newer.me);
    expect((await newer.ended)?.message).toBe(BACK.newer);
    expect(said(newer.me, newer.key)).toEqual(["Hi", "Newer"]);

    const late = await cutOff();
    await until(late.me.client, () => rows(late.me, late.key)[0]?.carried === "waiting");
    late.me.clock.advance(SENDS_ITSELF_MS);
    const error = await late.ended;
    expect([error?.message, unsureSend(error)]).toEqual([BACK.old, false]);
    await comesBack(late.me);
    expect(said(late.me, late.key)).toEqual(["Hi"]);

    const moved = await cutOff();
    const other = await engine([[]]);
    moved.me.routeTo(other);
    moved.me.client.retry();
    expect(await moved.ended).toBeInstanceOf(Error);
    expect(sends(moved.me)[1] ?? []).toEqual([]);
  });

  it("#8487: comes back at once when its engine is left while it waits, and nothing goes later", async () => {
    for (const leave of ["stop", "disconnect"] as const) {
      const { me, key, ended } = await cutOff();
      await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
      await me.client[leave]();
      const error = await ended;
      expect([leave, error?.message, unsureSend(error)]).toEqual([leave, BACK.lost, false]);
    }
  });

  it("#8487: a connection that only dropped still gives the message back", async () => {
    const { me, key } = await idle({ withhold: (frame) => frame.kind === "file.put.piece" });
    const { session, id } = await withFile(me, key);
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    const ended = endOf(session.apply({ ...command, attachmentIds: [id] }));
    const out = () => me.sockets[0]!.sent.some(({ kind }) => kind === "file.put.piece");
    await expect.poll(out, { interval: 5 }).toBe(true);
    await drop(me);
    expect((await ended)?.message).toBe(fileStopped("a.txt"));
  });
});

describe("a file that goes again in a chat that is almost full", () => {
  const NO_ROOM = "This chat can't take more files. Send it in a new task.";
  const MAX_WAITING = 512 * 1024 * 1024;
  type Step = "begin" | "piece" | "end";
  type Limit = "chat" | "waiting";

  /**
   * A chat with room for one more file of two bytes, or two such files, and no more: in the chat
   * itself, or among all the files that wait to be sent.
   */
  async function almostFull(limit: Limit, options: Parameters<typeof idle>[0] = {}, room = 2) {
    const made = await idle(options);
    const { me, key, server } = made;
    const { uploadId } = (await me.client.call("file.put.begin", {
      ...{ taskId: key, name: "full.zip", size: 1 },
    })) as { uploadId: string };
    await me.client.call("file.put.piece", { uploadId, offset: 0, bytes: "YQ==" });
    const put = (await me.client.call("file.put.end", { uploadId })) as { fileId: string };
    // A draft's file is its chat's, and doesn't wait to be sent.
    if (limit === "chat") await me.client.call("file.keep", { taskId: key, fileIds: [put.fileId] });
    await server.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const record = () => new DatabaseSync(join(server.home, "record.sqlite"));
    const db = record();
    const size = (limit === "chat" ? MAX_TASK_FILE_BYTES : MAX_WAITING) - room;
    db.prepare("UPDATE files SET size = ? WHERE id = ?").run(size, put.fileId);
    db.close();
    const running = await engine([[], [], []], { home: server.home });
    me.routeTo(running);
    await back(me);
    await until(me.client, (state) => state.transcripts[key]?.status === "ready");
    /** Once the engine has closed: its files but the big one, each with whether a message has it. */
    const kept = async () => {
      for (const { socket } of me.sockets) socket.terminate();
      await running.close();
      const db = record();
      const rows = db
        .prepare("SELECT name, message_id IS NOT NULL AS sent FROM files WHERE id <> ?")
        .all(put.fileId);
      db.close();
      return rows.map((row) => [row.name, row.sent === 1]);
    };
    const held = await withFile(me, key);
    const pressed = (attachmentIds = [held.id]) =>
      endOf(
        held.session.apply({ type: "sendMessage", key, text: "Next", mode: "auto", attachmentIds }),
      );
    return { ...made, ...held, running, kept, pressed };
  }

  /** The kinds of calls for files on the connection in use, each lost one marked. */
  const calls = (me: Peer, at = -1) =>
    me.sockets
      .at(at)!
      .sent.filter(({ kind }) => String(kind).startsWith("file."))
      .map(({ kind, payload }) => `${String(kind)}${(payload as Frame).lost ? " lost" : ""}`);

  /** Resolves once the engine has answered what went before. */
  const answered = ({ client }: Peer) =>
    client.read("task.file", { taskId: "none", fileId: "none", offset: 0 }).catch(() => {});

  /** A file of two bytes put in the chat and not sent: its id. */
  const putIn = async (me: Peer, key: string) => {
    const begun = await me.client.call("file.put.begin", { taskId: key, name: "x.txt", size: 2 });
    const { uploadId } = begun as { uploadId: string };
    await me.client.call("file.put.piece", { uploadId, offset: 0, bytes: "YWE=" });
    const put = await me.client.call("file.put.end", { uploadId });
    return (put as { fileId: string }).fileId;
  };

  /** Connects to another engine, and `back` to the first one: what each was asked about files. */
  const elsewhere = async (me: Peer) => {
    const { requested: url } = me.sockets.at(-1)!;
    const first = me.client.state.connection.gatewayId;
    const other = await engine([]);
    const to = async (address: string, engineId: string | null) => {
      await me.client.connect({ url: address });
      await until(
        me.client,
        ({ connection }) => connection.status === "connected" && connection.gatewayId === engineId,
      );
    };
    await to(other.address, other.engineId);
    const there = me.sockets.length - 1;
    return { asked: () => calls(me, there), back: () => to(url, first) };
  };

  /** The places for listeners the store still has. */
  const places = ({ client: { store } }: Peer) => {
    const taken: (() => void)[] = [];
    try {
      for (;;) taken.push(store.subscribe(() => {}));
    } catch {
      return { count: taken.length, free: () => taken.forEach((stop) => stop()) };
    }
  };
  const freePlaces = (me: Peer) => {
    const { count, free } = places(me);
    free();
    return count;
  };

  /** The engine doesn't hear that this connection has ended; `end` ends it for the app. */
  const unheard = (me: Peer) => {
    const { socket } = me.sockets.at(-1)!;
    const closed = socket.onclose!;
    socket.close = () => {};
    onTestFinished(() => socket.terminate());
    return { end: () => closed({} as never) };
  };

  /** Nothing is written through to the disk until `go`. */
  async function slowDisk() {
    const file = await open(process.execPath);
    const handle = Object.getPrototypeOf(file) as { sync(): Promise<void> };
    await file.close();
    let go = () => {};
    const slow = new Promise<void>((resolve) => (go = resolve));
    const { sync } = handle;
    const waits = vi.spyOn(handle, "sync").mockImplementation(async function (this: unknown) {
      await slow;
      return sync.call(this);
    });
    onTestFinished(() => {
      go();
      waits.mockRestore();
    });
    return { go, begun: () => waits.mock.calls.length > 0 };
  }

  /** Presses Send, and stops with the file's `step` on its way and no answer to it. */
  async function lostAt(step: Step, limit: Limit) {
    const lost = { on: false };
    const made = await almostFull(limit, {
      withhold: (frame) => lost.on && step === "piece" && frame.kind === "file.put.piece",
    });
    const { me } = made;
    const disk = step === "end" ? await slowDisk() : undefined;
    lost.on = true;
    if (step === "begin")
      me.hold.when = (frame) => (frame.value as Frame | undefined)?.uploadId !== undefined;
    const ended = made.pressed();
    if (step === "begin") await expect.poll(() => me.hold.frames.length).toBe(1);
    else if (step === "end") await expect.poll(disk!.begun).toBe(true);
    else await expect.poll(() => calls(me)).toContain("file.put.piece");
    const held = me.hold.frames;
    me.hold.when = null;
    me.hold.frames = [];
    lost.on = false;
    return { ...made, disk, held, ended, connection: unheard(me) };
  }

  const cases = (["begin", "piece", "end"] as const).flatMap((step) =>
    (["chat", "waiting"] as const).map((limit) => ({ step, limit })),
  );

  it.each(cases)(
    "#8761: goes by itself when the app is opened again, before the engine heard of the lost file.put.$step (room in: $limit)",
    async ({ step, limit }) => {
      const { me, key, disk, ended, kept } = await lostAt(step, limit);
      me.client.pause();
      me.client.retry();
      await until(me.client, (state) => state.connection.status === "connected");
      if (disk !== undefined) {
        await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
        await until(me.client, () => rows(me, key)[0]?.carried === "again");
        await new Promise((resolve) => setTimeout(resolve, 50));
        // It still counts, so the file waits for it.
        expect(calls(me)).toEqual(["file.put.end lost"]);
        disk.go();
      }
      expect(await ended).toBeNull();
      await until(me.client, () => rows(me, key).length === 0);
      expect(said(me, key)).toEqual(["Hi", "Next"]);
      expect(await kept()).toEqual([["a.txt", true]]);
    },
  );

  it.each(cases)(
    "#8761: goes when Send is pressed right after a drop the engine hasn't heard of, at file.put.$step (room in: $limit)",
    async ({ step, limit }) => {
      const { me, key, disk, ended, pressed, connection, kept } = await lostAt(step, limit);
      connection.end();
      expect((await ended)?.message).toBe(fileStopped("a.txt"));
      await back(me);
      const again = pressed();
      if (disk !== undefined) {
        await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
        disk.go();
      }
      expect(await again).toBeNull();
      await until(me.client, () => rows(me, key).length === 0);
      expect(said(me, key)).toEqual(["Hi", "Next"]);
      expect(await kept()).toEqual([["a.txt", true]]);
    },
  );

  it("#8761: the files of a message that were up before the drop don't count beside themselves either", async () => {
    let pieces = 0;
    const { me, key, store, id, pressed, kept } = await almostFull(
      "chat",
      { withhold: (frame) => frame.kind === "file.put.piece" && ++pieces === 3 },
      4,
    );
    const second = store.add({ fileName: "b.txt", mimeType: "text/plain" }, 2, () => "aGk=");
    const ended = pressed([id, second.id]);
    // The first piece was the big file's own.
    await expect.poll(() => pieces).toBe(3);
    unheard(me).end();
    expect((await ended)?.message).toBe(fileStopped("b.txt"));
    await back(me);
    expect(await pressed([id, second.id])).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect((await kept()).toSorted()).toEqual([
      ["a.txt", true],
      ["b.txt", true],
    ]);
  });

  it("#8761: a file that really doesn't fit is still refused in the same words", async () => {
    for (const limit of ["chat", "waiting"] as const) {
      const { me, key, pressed } = await almostFull(limit, {}, 1);
      expect((await pressed())?.message).toBe(limit === "chat" ? NO_ROOM : TOO_MUCH_WAITING);
      expect(said(me, key)).toEqual(["Hi"]);
    }
  });

  it("#8761: taken back while it waits for its first try to go, it comes back at once and nothing more goes up", async () => {
    const { me, key, disk, ended, session, pressed, connection, kept } = await lostAt(
      "end",
      "chat",
    );
    connection.end();
    await ended;
    await back(me);
    const again = pressed();
    await until(me.client, () => rows(me, key).length === 1);
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
    await session.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    expect(takenBackSend(await again)).toBe(true);
    disk!.go();
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost", "file.drop"]);
    // Answered after the drop, so an upload that followed it would be out by now.
    await me.client.read("task.file", { taskId: key, fileId: "none", offset: 0 }).catch(() => {});
    expect(calls(me)).toEqual(["file.put.end lost", "file.drop"]);
    expect(await kept()).toEqual([]);
  });

  it("#8761: an engine from before gives the upload an id of its own, and the file goes up under that", async () => {
    const { me, key } = await idle({
      rewrite: ({ kind, payload }) => {
        if (kind === "file.put.begin") delete (payload as Frame).uploadId;
      },
    });
    const { session, id } = await withFile(me, key);
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    expect(await endOf(session.apply({ ...command, attachmentIds: [id] }))).toBeNull();
  });

  it("#8761: a routine's file waits for it too", async () => {
    const { me, key, disk, ended, store, session, connection } = await lostAt("end", "chat");
    connection.end();
    await ended;
    await back(me);
    const { id } = store.add({ fileName: "b.txt", mimeType: "text/plain" }, 2, () => "aGk=");
    const { gatewayId, target } = me.client.state.connection;
    const command = { type: "addRoutineFile", key, attachmentId: id } as const;
    const added = session.apply({ ...command, stamp: { gatewayId, target } });
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
    disk!.go();
    expect(await added).toMatchObject({ name: "b.txt", size: 2 });
  });

  it("#8761: adding a routine's file ends when its client is stopped while it waits", async () => {
    const { me, key, ended, store, session, connection } = await lostAt("end", "chat");
    connection.end();
    await ended;
    await back(me);
    const { id } = store.add({ fileName: "b.txt", mimeType: "text/plain" }, 2, () => "aGk=");
    const { gatewayId, target } = me.client.state.connection;
    const command = { type: "addRoutineFile", key, attachmentId: id } as const;
    let why: string | undefined;
    void endOf(session.apply({ ...command, stamp: { gatewayId, target } })).then(
      (error) => (why = error?.message),
    );
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
    me.client.stop();
    await expect.poll(() => why).toBe(NOT_CONNECTED);
    // The host lets its copy go, as after any end.
    expect(store.missing([id])).toEqual([id]);
  });

  it("#8761: when what lets go of the first try can't be written, it is tried again for the next file", async () => {
    let tries = 0;
    let broken = false;
    let held = true;
    const { me, key, pressed, kept } = await almostFull("chat", {
      withhold: ({ kind, payload }) =>
        held && kind === "file.put.piece" && (payload as Frame).bytes === "aGk=",
      rewrite: ({ payload }) => {
        if (!broken || (payload as Frame | undefined)?.lost !== true) return;
        tries += 1;
        // It ends by itself, so that trying without a pause is a number here and no hang.
        broken = tries < 50;
        throw new Error("The socket is closing.");
      },
    });
    const ended = pressed();
    await expect.poll(() => calls(me)).toContain("file.put.piece");
    unheard(me).end();
    await ended;
    held = false;
    broken = true;
    await back(me);
    await expect.poll(() => tries).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Once for each change of the state at most, never over and over.
    expect(tries).toBeLessThan(20);
    broken = false;
    expect(await pressed()).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(await kept()).toEqual([["a.txt", true]]);
  });

  it("#8761: what a drop cut off is let go of too when the engine was left and is back", async () => {
    const { me, ended, server } = await lostAt("piece", "waiting");
    const address = me.sockets.at(-1)!.requested;
    await me.client.disconnect();
    await ended;
    await me.client.connect({ url: address });
    await until(me.client, (state) => state.connection.gatewayId === server.engineId);
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
  });

  it("#8761: a file removed while there is no connection is removed once it is back", async () => {
    const { me, key } = await idle();
    const fileId = await putIn(me, key);
    const { session } = await withFile(me, key);
    await drop(me);
    await session.apply({ type: "releaseAttachments", attachmentIds: [fileId] });
    await back(me);
    await expect.poll(() => calls(me)).toEqual(["file.drop"]);
    await expect(me.client.read("task.file", { taskId: key, fileId, offset: 0 })).rejects.toThrow(
      "That file is not in the task.",
    );
  });

  it.each(["the engine is left", "another computer is chosen"])(
    "#8761: when %s while a message's files go up, those already there are removed once it is back",
    async (how) => {
      let pieces = 0;
      const { me, store, id, pressed, kept } = await almostFull(
        "chat",
        { withhold: (frame) => frame.kind === "file.put.piece" && ++pieces === 3 },
        4,
      );
      const second = store.add({ fileName: "b.txt", mimeType: "text/plain" }, 2, () => "aGk=");
      const ended = pressed([id, second.id]);
      await expect.poll(() => pieces).toBe(3);
      if (how === "the engine is left") {
        const { requested: url } = me.sockets.at(-1)!;
        me.client.disconnect();
        await ended;
        await me.client.connect({ url });
      } else {
        const { asked, back: again } = await elsewhere(me);
        await ended;
        expect(asked()).toEqual([]);
        await again();
      }
      await expect.poll(() => calls(me).toSorted()).toEqual(["file.drop", "file.put.end lost"]);
      await answered(me);
      expect(await kept()).toEqual([]);
    },
  );

  /** A message the engine refuses, from a composer that keeps files with its draft. */
  const refusedDraft = async (options: Parameters<typeof idle>[0] = {}) => {
    const made = await almostFull("chat", {
      ...options,
      rewrite: ({ kind, payload }) => {
        const message = payload as Frame;
        if (kind === "message.send" && message.text === "Next") message.replyTo = "no-such-message";
      },
    });
    const { key, id, session } = made;
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    const ended = endOf(session.apply({ ...command, attachmentIds: [id], engineFiles: [] }));
    return { ...made, ended };
  };

  it("#8761: a refused message's files are removed from their own engine when it was left before it kept them", async () => {
    let keeps = 0;
    // The first is the big file's own.
    const { me, ended, kept } = await refusedDraft({
      withhold: ({ kind }) => kind === "file.keep" && ++keeps === 2,
    });
    await expect.poll(() => keeps).toBe(2);
    const { asked, back: again } = await elsewhere(me);
    await ended;
    expect(asked()).toEqual([]);
    await again();
    await expect.poll(() => calls(me)).toEqual(["file.drop"]);
    await answered(me);
    expect(await kept()).toEqual([]);
  });

  it("#8761: a draft's file removed on another engine is removed from its own once that is back", async () => {
    const { me, ended, session, kept } = await refusedDraft();
    const attachmentIds = refusedFiles(await ended)!.kept.map(({ file }) => file.id);
    expect(attachmentIds).toHaveLength(1);
    const { asked, back: again } = await elsewhere(me);
    await session.apply({ type: "releaseAttachments", attachmentIds });
    await answered(me);
    expect(asked()).toEqual([]);
    await again();
    await expect.poll(() => calls(me)).toEqual(["file.drop"]);
    await answered(me);
    expect(await kept()).toEqual([]);
  });

  /** The engine fails at removing a file while `on`, as its record would with `error`. */
  const failing = (error: Error) => {
    const fault = { on: true };
    const { commit } = EngineRecord.prototype;
    const spy = vi.spyOn(EngineRecord.prototype, "commit").mockImplementation(function (
      this: EngineRecord,
      command,
    ) {
      if (fault.on && command.kind === "file.drop") throw error;
      return commit.call(this, command);
    });
    onTestFinished(() => spy.mockRestore());
    return fault;
  };
  const FULL = Object.assign(new Error("database or disk is full"), { errcode: 13 });
  it.each([
    ["fails at", new Error("disk I/O error")],
    ["has no room for", FULL],
    ["closes before", new EngineClosingError()],
  ])("#8761: a removal the engine %s is tried again before the next file", async (_how, error) => {
    const { me, key, session, pressed } = await almostFull("chat");
    const fileId = await putIn(me, key);
    const fault = failing(error);
    await session.apply({ type: "releaseAttachments", attachmentIds: [fileId] });
    await expect.poll(() => calls(me).at(-1)).toBe("file.drop");
    // It still takes its room, and the engine says so.
    expect((await pressed())?.message).toBe(NO_ROOM);
    fault.on = false;
    expect(await pressed()).toBeNull();
  });

  it("#8761: a removal the engine always fails at stops no file that fits", async () => {
    const { me, key, session, pressed, store } = await almostFull("chat", {}, 6);
    const fileId = await putIn(me, key);
    failing(new Error("disk I/O error"));
    await session.apply({ type: "releaseAttachments", attachmentIds: [fileId] });
    expect(await pressed()).toBeNull();
    const { id } = store.add({ fileName: "b.txt", mimeType: "text/plain" }, 2, () => "aGk=");
    const { gatewayId, target } = me.client.state.connection;
    const command = { type: "addRoutineFile", key, attachmentId: id } as const;
    expect(await session.apply({ ...command, stamp: { gatewayId, target } })).toMatchObject({
      name: "b.txt",
    });
  });

  it("#8761: a file the engine says is gone is asked about once", async () => {
    const { me, session, pressed } = await almostFull("chat");
    await session.apply({ type: "releaseAttachments", attachmentIds: ["gone"] });
    expect(await pressed()).toBeNull();
    await drop(me);
    await back(me);
    const all = me.sockets.flatMap(({ sent }) => sent);
    expect(all.filter(({ kind }) => kind === "file.drop")).toHaveLength(1);
  });

  it("#8761: many files removed while there is no connection take one listener, and all go once it is back", async () => {
    const { me, key } = await idle();
    const fileId = await putIn(me, key);
    const { session } = await withFile(me, key);
    await drop(me);
    const before = freePlaces(me);
    const attachmentIds = [...Array.from({ length: 40 }, (_, at) => `gone-${at}`), fileId];
    await session.apply({ type: "releaseAttachments", attachmentIds });
    await expect.poll(() => freePlaces(me)).toBe(before - 1);
    await back(me);
    await expect.poll(() => calls(me)).toEqual(attachmentIds.map(() => "file.drop"));
    await expect.poll(() => freePlaces(me)).toBe(before);
  });

  it("#8761: a client that is stopped keeps no listener for what is left to remove", async () => {
    const { me, key } = await idle();
    const { session } = await withFile(me, key);
    await drop(me);
    const before = freePlaces(me);
    const remove = () => session.apply({ type: "releaseAttachments", attachmentIds: ["x"] });
    await remove();
    expect(freePlaces(me)).toBe(before - 1);
    me.client.stop();
    await expect.poll(() => freePlaces(me)).toBe(before);
    await remove();
    expect(freePlaces(me)).toBe(before);
  });

  it("#8761: with no place for a listener, what is left goes before the next file", async () => {
    const { me, key, session, pressed } = await almostFull("chat");
    const fileId = await putIn(me, key);
    await drop(me);
    const { free } = places(me);
    await session.apply({ type: "releaseAttachments", attachmentIds: [fileId] });
    free();
    await back(me);
    expect(await pressed()).toBeNull();
  });

  /**
   * A message with a file that waits behind the bot's work in a chat open on two devices, its answer
   * still on the way to the first. `takeBack` takes it back to a draft on the second.
   */
  async function waitsUnanswered(
    holds = (frame: Frame, sendId: string) => frame.t === "task.events" || frame.id === sendId,
  ) {
    const asks: ScriptStep = { type: "ask", id: "q", kind: "question", prompt: "Which bed?" };
    const server = await engine([HELLO, [asks], [], []]);
    const me = await peer(server.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    await send(me, key, "Work");
    await until(me.client, (state) => state.transcripts[key]?.runs.length === 2);
    const { session, id } = await withFile(me, key);
    const phone = await peer(server.address);
    await until(phone.client, (state) => state.connection.status === "connected");
    await phone.apply({ type: "openSession", key });
    await until(phone.client, (state) => state.transcripts[key]?.status === "ready");
    const sendId = newSendId();
    const went = () => me.sockets.at(-1)!.sent.some((frame) => frame.id === sendId);
    me.hold.when = (frame) => went() && holds(frame, sendId);
    const command = { type: "sendMessage", key, text: "Later", mode: "queue", sendId } as const;
    const ended = endOf(session.apply({ ...command, attachmentIds: [id] }));
    const there = () => phone.client.record(key)?.messages.find(({ text }) => text === "Later");
    await expect.poll(() => there()?.files.length).toBe(1);
    await expect.poll(() => me.hold.frames.length).toBeGreaterThan(0);
    const { id: messageId, files } = there()!;
    return {
      ...{ server, me, phone, key, session, id, ended },
      takeBack: () => phone.apply({ type: "takeBackMessage", key, messageId }),
      /** Whether the draft on the second device still has its file. */
      draftHasIt: async () => {
        await answered(me);
        const read = { taskId: key, fileId: files[0]!.id, offset: 0 };
        return phone.client.read("task.file", read).then(
          () => true,
          () => false,
        );
      },
    };
  }
  type Waits = Awaited<ReturnType<typeof waitsUnanswered>>;
  const opened = async ({ me }: Waits) => {
    me.hold.when = null;
    me.client.retry();
    await until(me.client, (state) => state.connection.status === "connected");
  };
  const answersNow = ({ me }: Waits) => {
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
  };
  const rowOf = ({ me, key }: Waits) => rows(me, key).find(({ text }) => text === "Later")!.id;

  /** How the first device loses the message, and its file is taken back on the second meanwhile. */
  const forms: Record<string, (waits: Waits) => Promise<void>> = {
    "another computer is chosen": async (waits) => {
      const { back: again } = await elsewhere(waits.me);
      await waits.ended;
      await waits.takeBack();
      waits.me.hold.when = null;
      await again();
    },
    "the engine is left": async ({ me, ended, takeBack }) => {
      const { requested: url } = me.sockets.at(-1)!;
      me.client.disconnect();
      await ended;
      await takeBack();
      me.hold.when = null;
      await me.client.connect({ url });
      await until(me.client, (state) => state.connection.status === "connected");
    },
    "its ten minutes end in the background": async (waits) => {
      waits.me.client.pause();
      waits.me.clock.advance(SENDS_ITSELF_MS);
      await waits.ended;
      await waits.takeBack();
      await opened(waits);
    },
    "the app is opened after ten minutes in which its timers stood still": async (waits) => {
      waits.me.client.pause();
      waits.me.clock.step(SENDS_ITSELF_MS);
      await waits.takeBack();
      await opened(waits);
    },
    "it is taken back here too, with no connection": async (waits) => {
      const { me, key, session, ended, takeBack } = waits;
      await drop(me);
      await session.apply({ type: "cancelQueued", key, messageId: rowOf(waits) });
      await ended;
      await takeBack();
      me.hold.when = null;
      await back(me);
    },
    "it is taken back here too, and the engine can't say what became of it": async (waits) => {
      const { me, key, session, takeBack } = waits;
      await takeBack();
      await session.apply({ type: "cancelQueued", key, messageId: rowOf(waits) });
      await expect.poll(() => me.sockets.at(-1)!.sent.at(-1)?.kind).toBe("message.settle");
    },
    "the connection is lost": async ({ me, takeBack }) => {
      await drop(me);
      await takeBack();
      me.hold.when = null;
      await back(me);
    },
    "the engine starts again": async ({ me, phone, server, takeBack }) => {
      await takeBack();
      await server.close();
      await until(me.client, (state) => state.connection.status === "reconnecting");
      await until(phone.client, (state) => state.connection.status === "reconnecting");
      const again = await engine([[]], { home: server.home });
      for (const each of [me, phone]) {
        each.routeTo(again);
        each.hold.when = null;
        await back(each);
      }
    },
  };
  it.each(Object.keys(forms))(
    "#8761: a message that may have arrived, taken back on another device, keeps its file there when %s",
    async (how) => {
      const waits = await waitsUnanswered();
      await forms[how]!(waits);
      await waits.ended;
      expect(await waits.draftHasIt()).toBe(true);
    },
  );

  it("#8761: so it does when the answer came, and the engine is left before the chat shows it", async () => {
    const waits = await waitsUnanswered(({ t }) => t !== "result" && t !== "answer");
    await answered(waits.me);
    await forms["the engine is left"]!(waits);
    expect(unsureSend(await waits.ended)).toBe(true);
    expect(await waits.draftHasIt()).toBe(true);
  });

  it("#8761: so it does when the engine fails after it took the message, and can't say so", async () => {
    const { commit } = EngineRecord.prototype;
    const spy = vi.spyOn(EngineRecord.prototype, "commit").mockImplementation(function (
      this: EngineRecord,
      command,
    ) {
      const done = commit.call(this, command);
      if (command.kind === "message.send" && command.payload.text === "Later")
        throw new Error("disk I/O error");
      return done;
    });
    onTestFinished(() => spy.mockRestore());
    const waits = await waitsUnanswered();
    await waits.takeBack();
    answersNow(waits);
    expect((await waits.ended)?.message).toBe(FAULT_UNKNOWN);
    expect(await waits.draftHasIt()).toBe(true);
  });

  it("#8761: so it does when the first device lets its copy go while the answer is on its way", async () => {
    const waits = await waitsUnanswered();
    const { me, session, id, takeBack } = waits;
    await drop(me);
    await session.apply({ type: "releaseAttachments", attachmentIds: [id] });
    await takeBack();
    me.hold.when = null;
    await back(me);
    await waits.ended;
    expect(await waits.draftHasIt()).toBe(true);
  });

  it("#8761: if it didn't arrive after all, its file takes room for an hour", async () => {
    let lost = true;
    const { me, running, pressed } = await almostFull("chat", {
      withhold: (frame) => lost && isSend(frame) && (frame.payload as Frame).text === "Next",
    });
    const ended = pressed();
    await expect.poll(() => sends(me).at(-1)!.length).toBe(1);
    me.client.pause();
    me.clock.advance(SENDS_ITSELF_MS);
    expect(unsureSend(await ended)).toBe(true);
    lost = false;
    me.client.retry();
    await until(me.client, (state) => state.connection.status === "connected");
    expect((await pressed())?.message).toBe(NO_ROOM);
    running.clock.advance(61 * 60_000);
    expect(await pressed()).toBeNull();
  });

  it("#8761: a draft's file that was sent before the engine was known is removed once it is", async () => {
    const { me, key } = await idle();
    const id = await putIn(me, key);
    await me.client.call("file.keep", { taskId: key, fileIds: [id] });
    const { session } = await withFile(me, key);
    const { requested: url } = me.sockets.at(-1)!;
    me.client.disconnect();
    const file = { id, fileName: "x.txt", mimeType: "text/plain", sizeBytes: 2 };
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    const ended = endOf(session.apply({ ...command, attachmentIds: [id], engineFiles: [file] }));
    expect((await ended)?.message).toBe(NOT_CONNECTED);
    await me.client.connect({ url });
    await until(me.client, (state) => state.connection.status === "connected");
    await session.apply({ type: "releaseAttachments", attachmentIds: [id] });
    await expect.poll(() => calls(me)).toEqual(["file.drop"]);
  });

  it("#8761: when the connection ends while it waits, it comes back at once, and its first try goes on the next", async () => {
    const { me, key, disk, ended, pressed, connection, kept } = await lostAt("end", "chat");
    connection.end();
    await ended;
    await back(me);
    let why: string | undefined;
    void pressed().then((error) => (why = error?.message));
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost"]);
    await drop(me);
    await expect.poll(() => why).toBe(NOT_CONNECTED);
    disk!.go();
    await back(me);
    await expect.poll(() => calls(me)).toEqual(["file.put.end lost", "file.drop"]);
    expect(said(me, key)).toEqual(["Hi"]);
    expect(await kept()).toEqual([]);
  });

  const takeBack = async (me: Peer, key: string) =>
    me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
  const isPiece = (frame: Frame) => frame.kind === "file.put.piece";

  it.each(cases)(
    "#8854: taken back at its file's file.put.$step, the same file fits again at once (room in: $limit)",
    async ({ step, limit }) => {
      const { me, key, disk, held, ended, pressed, kept } = await lostAt(step, limit);
      const before = calls(me).length;
      await takeBack(me, key);
      expect(takenBackSend(await ended)).toBe(true);
      // Pressed before the engine has answered anything of the first.
      const again = pressed();
      if (step !== "piece") {
        await answered(me);
        // It still counts, so the file waits for it.
        expect(calls(me).slice(before)).toEqual(step === "begin" ? [] : ["file.put.end lost"]);
      }
      for (const { deliver } of held) deliver();
      disk?.go();
      expect(await again).toBeNull();
      await until(me.client, () => rows(me, key).length === 0);
      expect(calls(me)[before]).toBe("file.put.end lost");
      expect(said(me, key)).toEqual(["Hi", "Next"]);
      expect(await kept()).toEqual([["a.txt", true]]);
    },
  );

  it("#8854: nothing more of a file goes up once its message was taken back", async () => {
    const { me, key } = await idle();
    const { store, session } = await withFile(me, key, 200_000);
    const { id } = store.add({ fileName: "big.txt", mimeType: "text/plain" }, 150_000, () =>
      Buffer.alloc(150_000, "a").toString("base64"),
    );
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    me.hold.when = (frame) => (frame.value as Frame | undefined)?.received !== undefined;
    const ended = endOf(session.apply({ ...command, attachmentIds: [id] }));
    await expect.poll(() => me.hold.frames.length).toBe(1);
    await takeBack(me, key);
    expect(takenBackSend(await ended)).toBe(true);
    const upTo = ["file.put.begin", "file.put.piece", "file.put.end lost"];
    // At the press, not once its piece is answered.
    expect(calls(me)).toEqual(upTo);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames) deliver();
    await answered(me);
    await answered(me);
    expect(calls(me)).toEqual(upTo);
    expect(await endOf(session.apply({ ...command, attachmentIds: [id] }))).toBeNull();
  });

  it("#8854: taken back again and again, its file is never one too many going up", async () => {
    let lost = true;
    const { me, key, pressed, kept } = await almostFull("chat", {
      withhold: (frame) => lost && isPiece(frame) && (frame.payload as Frame).bytes === "aGk=",
    });
    const pieces = () => calls(me).filter((kind) => kind === "file.put.piece").length;
    for (let time = 1; time <= 5; time++) {
      const ended = pressed();
      await expect.poll(pieces).toBe(time);
      await takeBack(me, key);
      expect(takenBackSend(await ended)).toBe(true);
    }
    lost = false;
    expect(await pressed()).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(await kept()).toEqual([["a.txt", true]]);
  });

  /** Two files that just fit: the first is up, and a piece of the second is on its way. */
  async function secondOnItsWay() {
    let pieces = 0;
    const made = await almostFull(
      "chat",
      { withhold: (frame) => isPiece(frame) && ++pieces === 3 },
      4,
    );
    const second = made.store.add({ fileName: "b.txt", mimeType: "text/plain" }, 2, () => "aGk=");
    const both = () => made.pressed([made.id, second.id]);
    const ended = both();
    await expect.poll(() => pieces).toBe(3);
    return { ...made, both, ended };
  }

  it("#8854: taken back with one file up and one on its way, neither is left", async () => {
    const { me, key, ended, kept } = await secondOnItsWay();
    await takeBack(me, key);
    expect(takenBackSend(await ended)).toBe(true);
    await expect.poll(() => calls(me).slice(-2)).toEqual(["file.put.end lost", "file.drop"]);
    await answered(me);
    expect(await kept()).toEqual([]);
  });

  it("#8854: both files of a message taken back fit again at once", async () => {
    const { me, key, ended, both, kept } = await secondOnItsWay();
    await takeBack(me, key);
    expect(takenBackSend(await ended)).toBe(true);
    expect(await both()).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect((await kept()).toSorted()).toEqual([
      ["a.txt", true],
      ["b.txt", true],
    ]);
  });

  it.each(["begin", "piece"] as const)(
    "#8854: an engine from before uploads could be given up lets go of one taken back at file.put.%s too",
    async (step) => {
      let lost = step === "piece";
      const { me, key, pressed, kept } = await almostFull("chat", {
        withhold: (frame) => lost && isPiece(frame) && (frame.payload as Frame).bytes === "aGk=",
        rewrite: ({ kind, payload }) => {
          if (kind === "file.put.begin") delete (payload as Frame).uploadId;
          if (kind === "file.put.end") delete (payload as Frame).lost;
        },
      });
      if (step === "begin")
        me.hold.when = (frame) => (frame.value as Frame | undefined)?.uploadId !== undefined;
      const ended = pressed();
      if (step === "begin") await expect.poll(() => me.hold.frames.length).toBe(1);
      else await expect.poll(() => calls(me)).toContain("file.put.piece");
      lost = false;
      await takeBack(me, key);
      expect(takenBackSend(await ended)).toBe(true);
      const again = pressed();
      me.hold.when = null;
      for (const { deliver } of me.hold.frames) deliver();
      expect(await again).toBeNull();
      await until(me.client, () => rows(me, key).length === 0);
      expect(await kept()).toEqual([["a.txt", true]]);
    },
  );

  it("#8854: a message the engine took just before Take back was pressed keeps its file", async () => {
    const { me, key, pressed, kept } = await almostFull("chat");
    // The engine has it, and nothing it says of it has come yet.
    let went = false;
    me.hold.when = () => (went ||= sends(me).at(-1)!.length > 0);
    const ended = pressed();
    await expect.poll(() => me.hold.frames.some(({ frame }) => frame.t === "result")).toBe(true);
    await takeBack(me, key);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames) deliver();
    expect(takenBackSend(await ended)).toBe(false);
    await until(me.client, () => rows(me, key).length === 0);
    await answered(me);
    expect(said(me, key)).toEqual(["Hi", "Next"]);
    expect(calls(me)).toEqual(["file.put.begin", "file.put.piece", "file.put.end"]);
    expect(await kept()).toEqual([["a.txt", true]]);
  });

  it("#8854: taken back just before its whole file is answered, the message never goes and leaves no file", async () => {
    const { me, key, pressed, kept } = await almostFull("chat");
    me.hold.when = (frame) => (frame.value as Frame | undefined)?.fileId !== undefined;
    const ended = pressed();
    await expect.poll(() => me.hold.frames.length).toBe(1);
    await takeBack(me, key);
    me.hold.when = null;
    for (const { deliver } of me.hold.frames) deliver();
    expect(takenBackSend(await ended)).toBe(true);
    await expect.poll(() => calls(me).slice(-2)).toEqual(["file.put.end lost", "file.drop"]);
    await answered(me);
    expect(sends(me).at(-1)).toEqual([]);
    expect(said(me, key)).toEqual(["Hi"]);
    expect(await kept()).toEqual([]);
  });

  it("#8854: what couldn't be given up before the connection ended is given up on the next", async () => {
    const { me, key, ended, pressed, connection, kept } = await lostAt("piece", "chat");
    me.hold.when = () => true;
    await takeBack(me, key);
    expect(takenBackSend(await ended)).toBe(true);
    const waits = pressed();
    connection.end();
    // Its engine answers no more: the next one doesn't wait for that.
    expect((await waits)?.message).toBe(NOT_CONNECTED);
    me.hold.when = null;
    await back(me);
    expect(await pressed()).toBeNull();
    await until(me.client, () => rows(me, key).length === 0);
    expect(await kept()).toEqual([["a.txt", true]]);
  });

  it.each(["stop", "disconnect", "pause"] as const)(
    "#8854: taken back in the middle of its file, then the app's %s: it has ended and nothing waits",
    async (leave) => {
      for (const step of ["begin", "piece"] as const) {
        const { me, key, ended, pressed } = await lostAt(step, "chat");
        await takeBack(me, key);
        const again = pressed();
        await me.client[leave]();
        expect(takenBackSend(await ended)).toBe(true);
        if (leave !== "pause") {
          expect((await again)?.message).toBe(NOT_CONNECTED);
          continue;
        }
        // The second wasn't taken back: it goes by itself once the app is opened again.
        me.client.retry();
        expect(await again).toBeNull();
        await until(me.client, () => rows(me, key).length === 0);
        expect(said(me, key)).toEqual(["Hi", "Next"]);
      }
    },
  );
});

describe("what became of a message sent before", () => {
  it("#5864: the engine says whether a chat has it, also to an app that started since", async () => {
    const { me, key, server } = await idle();
    const id = newSendId();
    await sendAs(me, key, "Next", id);
    const later = await peer(server.address);
    await later.apply({ type: "openSession", key });
    await until(later.client, (state) => state.transcripts[key]?.status === "ready");
    expect(await find(later, key, id)).toBe("sent");
    expect(await find(later, key, newSendId())).toBe("not-sent");
  });

  it("#5864: what an app that ended still had on its way can't arrive once it is said not to have been sent", async () => {
    const { me, key, server, line } = await idle();
    line.dead = true;
    await press(me, key, "Next");
    const [held] = sends(me)[0]!.slice(-1);
    me.client.stop();
    const later = await peer(server.address);
    await later.apply({ type: "openSession", key });
    await until(later.client, (state) => state.transcripts[key]?.status === "ready");
    expect(await find(later, key, String(held!.id))).toBe("not-sent");
    expect(await letThrough(server.address, held!)).toMatchObject({ ok: false });
    expect(said(later, key)).toEqual(["Hi"]);
    await sendAs(later, key, "Next", newSendId());
    await until(later.client, () => rows(later, key).length === 0);
    expect(said(later, key)).toEqual(["Hi", "Next"]);
  });

  for (const older of [false, true])
    it(`#6638: a first request nobody could say of goes again under its own id, once, and a press that didn't go proves nothing (${older ? "an engine that can't close it" : "this engine"})`, async () => {
      const { me, key, line, server } = await idle({
        rewrite: (frame) => {
          if (older && frame.kind === "message.settle") frame.kind = "message.unknown";
        },
      });
      const id = newSendId();
      const stamp = {
        gatewayId: me.client.state.connection.gatewayId,
        target: me.client.state.connection.target,
      };
      const ask = { type: "sendSetupMessage", key, text: "Next", stamp, id } as const;
      line.dead = true;
      const ended = endOf(me.apply(ask));
      await expect.poll(() => sends(me)[0]!.at(-1)?.id, { interval: 5 }).toBe(id);
      const [lost] = sends(me)[0]!.slice(-1);
      // The engine takes it, and its answer never comes.
      expect(await letThrough(server.address, lost!)).toMatchObject({ ok: true });
      await drop(me);
      me.clock.step(SENDS_ITSELF_MS);
      me.clock.advance(SENDS_ITSELF_MS);
      expect(unsureSend(await ended)).toBe(true);
      // With no connection the press goes nowhere: what became of the first isn't known by that.
      expect(await endOf(me.apply({ ...ask, again: true }))).toMatchObject({
        message: NOT_CONNECTED,
      });
      expect((await me.apply({ type: "findSent", key, sendId: id })).found).toBe("unsure");
      line.dead = false;
      await back(me);
      await me.apply({ ...ask, again: true });
      await until(me.client, () => said(me, key)?.includes("Next") === true);
      expect(said(me, key)).toEqual(["Hi", "Next"]);
      expect(sends(me).map((all) => all.at(-1)?.id)).toEqual([id, id]);
      expect(await find(me, key, id)).toBe("sent");
    });

  it.each(["sent", "not-sent"] as const)(
    "#6470: offline Take back preserves the file and another device settles the original id as %s",
    async (found) => {
      const sendId = newSendId();
      const { me, key, server } = await idle({
        withhold: (frame) => found === "not-sent" && frame.id === sendId,
      });
      const { store, session, id } = await withFile(me, key);
      me.hold.when = (frame) => frame.t === "task.events" || frame.id === sendId;
      const ended = endOf(
        session.apply({
          type: "sendMessage",
          key,
          text: "Next",
          mode: "auto",
          attachmentIds: [id],
          sendId,
        }),
      );
      await expect.poll(() => sends(me)[0]!.at(-1)?.id).toBe(sendId);
      if (found === "sent")
        await expect.poll(() => me.hold.frames.some(({ frame }) => frame.id === sendId)).toBe(true);
      await drop(me);
      await until(me.client, () => rows(me, key)[0]?.carried === "waiting");
      await session.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
      expect(unsureSend(await ended)).toBe(true);
      expect(await find(me, key, sendId)).toBe("unsure");
      expect(store.get([id])[0]!.content).toBe(Buffer.from("hi").toString("base64"));
      const later = await peer(server.address);
      await later.apply({ type: "openSession", key });
      await until(later.client, (state) => state.transcripts[key]?.status === "ready");
      expect(await find(later, key, sendId)).toBe(found);
      const messages = later.client.record(key)!.messages.filter((m) => m.commandId === sendId);
      expect(messages).toHaveLength(found === "sent" ? 1 : 0);
      if (found === "sent") {
        const file = messages[0]!.files[0]!;
        expect(await readWhole(later.client, key, file.id, file.size)).toEqual(
          new Uint8Array([104, 105]),
        );
      } else {
        expect(await letThrough(server.address, sends(me)[0]!.at(-1)!)).toMatchObject({
          ok: false,
        });
      }
      me.hold.when = null;
      me.hold.frames = [];
      await back(me);
      // The reconnect itself closes ids taken back while offline. Let that question finish first.
      await expect.poll(() => find(me, key, sendId)).toBe(found);
      expect(sends(me)[1]).toEqual([]);
    },
  );

  it("#5864: one with files goes under the id it was given", async () => {
    const { me, key } = await idle();
    const { session, id } = await withFile(me, key);
    const sendId = newSendId();
    const command = { type: "sendMessage", key, text: "Next", mode: "auto" } as const;
    await session.apply({ ...command, attachmentIds: [id], sendId });
    expect(sends(me).flat().at(-1)).toMatchObject({ id: sendId });
    expect(await find(me, key, sendId)).toBe("sent");
  });

  it("#5864: under an id the engine can't close, it is sent where the chat has it, and open where not", async () => {
    const { me, key } = await idle();
    await sendAs(me, key, "Next", "older-1");
    expect(await find(me, key, "older-1")).toBe("sent");
    expect(await find(me, key, "older-2")).toBe("unsure");
  });

  it("#5864: an engine that can say neither leaves it open", async () => {
    const { me, key } = await idle({
      rewrite: (frame) => {
        if (frame.kind === "message.settle") frame.kind = "message.unknown";
      },
      reshape: (frame) => {
        for (const message of (frame.messages ?? []) as Frame[]) delete message.commandId;
      },
    });
    expect(await find(me, key, newSendId())).toBe("unsure");
  });

  it("#5864: a page that was loaded again is told why one sent before that came back", async () => {
    const { me, key } = await idle({
      withhold: (frame) => isSend(frame) && (frame.payload as Frame).text === "Next",
    });
    const id = newSendId();
    const ended = endOf(sendAs(me, key, "Next", id));
    await expect.poll(() => rows(me, key).length).toBe(1);
    const found = me.apply({ type: "findSent", key, sendId: id });
    await me.apply({ type: "cancelQueued", key, messageId: rows(me, key)[0]!.id });
    expect(await found).toEqual({ found: "taken-back", reason: BACK.taken });
    expect(takenBackSend(await ended)).toBe(true);
    // Also with no connection.
    await drop(me);
    const refused = newSendId();
    expect(await endOf(sendAs(me, key, "Then", refused))).toMatchObject({ message: NOT_CONNECTED });
    const answer = await me.apply({ type: "findSent", key, sendId: refused });
    expect(answer).toEqual({ found: "not-sent", reason: NOT_CONNECTED });
  });

  it.each([
    ["settle", "not-sent"],
    ["chat", "unsure"],
  ])(
    "#5864: when the engine leaves the question of a message's %s open for half a minute, it can be asked again",
    async (what, then) => {
      let asked: number | null = null;
      const { me, key } = await idle({
        rewrite: (frame) => {
          if (what === "chat" && frame.kind === "message.settle") frame.kind = "message.unknown";
        },
        withhold: (frame) => {
          const asks = what === "chat" ? frame.t === "follow" : frame.kind === "message.settle";
          if (asked === null || !asks) return false;
          asked += 1;
          return true;
        },
      });
      const id = newSendId();
      asked = 0;
      const found = endOf(find(me, key, id));
      await expect.poll(() => asked, { interval: 5 }).toBeGreaterThan(0);
      me.clock.advance(30_000);
      expect(await found).toBeInstanceOf(Error);
      asked = null;
      expect(await find(me, key, id)).toBe(then);
    },
  );

  it("#5864: one still on its way here is waited for", async () => {
    let lost = true;
    const { me, key } = await idle({
      withhold: (frame) => lost && isSend(frame) && (frame.payload as Frame).text === "Next",
    });
    const id = newSendId();
    const sending = sendAs(me, key, "Next", id);
    await expect.poll(() => rows(me, key).length).toBe(1);
    const found = find(me, key, id);
    await drop(me);
    lost = false;
    await back(me);
    await sending;
    expect(await found).toBe("sent");
  });
});
