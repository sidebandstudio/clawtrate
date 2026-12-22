// A message shows in its task the moment it is sent, before the engine answers: a row on its way,
// which the engine's own message replaces, found by the command that sent it or by the id its
// answer made, never by its words or when it came.
import { randomUUID } from "node:crypto";
import type { ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  isTerminal,
  newTaskMade,
  unansweredSend,
  validateAttachmentMeta,
  withThreadLinks,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { visibleItems } from "../../../apps/desktop/src/host/saved-view.ts";
import { sendingLineFor } from "../../ui/src/live.ts";
import {
  createEngineSession,
  EngineRefusal,
  NOT_CONNECTED,
  OutcomeUnknownError,
  RETRY_FIRST_MS,
} from "../src/index.ts";
import { arrivedSend } from "../src/client.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

/** The host's store of a person's files, as the desktop app keeps them. */
class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/** Not given back: in the chat, or on its way there, by its error's own field. */
const keptBy = async (sending: Promise<unknown>) => {
  const error = await sending.then(
    () => null,
    (failed: unknown) => failed,
  );
  expect(error).toBeInstanceOf(OutcomeUnknownError);
  expect(unansweredSend(error)).toBe(true);
  return error;
};

/** A send held until its answer, with its command out once. */
async function sentOnce(me: Peer, key: string, text: string) {
  holdAnswers(me);
  const sending = sendText(me, key, text);
  sending.catch(() => {});
  await until(me.client, (state) => going(state.transcripts[key]).length === 1);
  await answerHeld(me);
  me.hold.frames = [];
  return { sending };
}

/** Given back to the composer: a definite failure, never a lost answer. */
async function givenBack(sending: Promise<unknown>) {
  const error = await sending.then(
    () => null,
    (failed: unknown) => failed,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(OutcomeUnknownError);
  expect(unansweredSend(error)).toBe(false);
  expect((error as Error).message).toBe(NOT_CONNECTED);
}

/** The rows on their way in the task's outbox. */
const going = (transcript: Transcript | undefined) =>
  transcript?.outbox.filter((message) => message.status === "sending") ?? [];

/** The person's messages in the chat with these words. */
const said = (transcript: Transcript | undefined, text: string) =>
  transcript?.items.filter(
    (item) =>
      item.role === "user" && item.blocks[0]?.kind === "text" && item.blocks[0].text === text,
  ) ?? [];

/** Every copy of these words a person can see in the task: in the chat, or in its outbox. */
const copies = (me: Peer, key: string, text: string) => {
  const transcript = me.client.state.transcripts[key];
  const rows = transcript?.outbox.filter((message) => message.text === text) ?? [];
  return said(transcript, text).length + rows.length;
};

/** The engine's answers to commands and its task events wait until let through. */
const holdAnswers = (me: Peer) => {
  me.hold.when = (frame) => frame.t === "result" || frame.t === "task.events";
};

/** The held frames of one kind, let through in the order they came. */
const deliver = (me: Peer, t: string) => {
  const these = me.hold.frames.filter((each) => each.frame.t === t);
  me.hold.frames = me.hold.frames.filter((each) => each.frame.t !== t);
  for (const each of these) each.deliver();
};

/**
 * Resolves once `done` holds, looked at again each time a frame is held: on the frame coming,
 * however late, and never on a clock.
 */
const heldUntil = (me: Peer, done: () => boolean) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (!done()) return;
      delete me.hold.onHeld;
      resolve();
    };
    me.hold.onHeld = check;
    check();
  });

/** The engine's answer to a command has come to this client, held. */
const answerHeld = async (me: Peer, count = 1) => {
  const answers = () => me.hold.frames.filter((each) => each.frame.t === "result");
  await heldUntil(me, () => answers().length >= count);
  expect(answers()).toHaveLength(count);
};

const sendText = (me: Peer, key: string, text: string) =>
  me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });

/** Once nothing is on its way, the person's messages with these words. */
const settled = (me: Peer, key: string, text: string, count = 1) =>
  until(me.client, (state: ClawtrateState) => {
    const transcript = state.transcripts[key];
    const rows = said(transcript, text);
    return going(transcript).length === 0 && rows.length === count && rows;
  });

/** A task whose first turn has finished, open in a client of its own. */
async function idle(options: Parameters<typeof peer>[1] = {}, turns: ScriptStep[][] = []) {
  const server = await engine([[{ type: "say", pieces: ["Hello."] }], ...turns, [], [], []]);
  const me = await peer(server.address, options);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  return { me, key, server, botId };
}

describe("a message on its way", () => {
  it("F-081: shows at once, a turn of its own with Sending, and never in the kept view", async () => {
    const { me, key } = await idle();
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    const [row] = await until(
      me.client,
      (state) => going(state.transcripts[key]).length === 1 && going(state.transcripts[key]),
    );
    expect(row).toMatchObject({ text: "Next", mode: "new", runId: null, attachments: [] });
    expect(row!.unanswered).toBeUndefined();
    const transcript = me.client.state.transcripts[key]!;
    expect(said(transcript, "Next")).toEqual([]);
    expect(transcript.runs.every((run) => isTerminal(run.state))).toBe(true);
    expect(sendingLineFor(transcript, true)?.phrase).toBe("Sending");
    // The saved view keeps the chat's own messages: never one on its way.
    expect(JSON.stringify(visibleItems(transcript))).not.toContain("Next");

    me.hold.when = null;
    for (const each of me.hold.frames.splice(0)) each.deliver();
    const { messageId } = await sending;
    const rows = await settled(me, key, "Next");
    expect(rows.map((item) => item.id)).toEqual([messageId]);
    expect(JSON.stringify(visibleItems(me.client.state.transcripts[key]!))).toContain("Next");
  });

  it("F-081: is replaced by the engine's message when its event comes before the answer", async () => {
    const { me, key } = await idle();
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    await answerHeld(me);

    // The event names the command: the row goes with no answer yet.
    me.hold.when = (frame) => frame.t === "result";
    deliver(me, "task.events");
    const [one] = await settled(me, key, "Next");
    expect(me.hold.frames.map((each) => each.frame.t)).toEqual(["result"]);

    me.hold.when = null;
    deliver(me, "result");
    const { messageId } = await sending;
    expect(one!.id).toBe(messageId);
    expect(said(me.client.state.transcripts[key], "Next")).toHaveLength(1);
  });

  it("F-081: waits for the engine's message when the answer comes before the event", async () => {
    const { me, key } = await idle();
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    await answerHeld(me);

    me.hold.when = (frame) => frame.t === "task.events";
    deliver(me, "result");
    const { messageId } = await sending;
    // The answer names the message: the row stays until the record holds it.
    expect(going(me.client.state.transcripts[key])).toHaveLength(1);
    expect(said(me.client.state.transcripts[key], "Next")).toEqual([]);

    me.hold.when = null;
    deliver(me, "task.events");
    const rows = await settled(me, key, "Next");
    expect(rows.map((item) => item.id)).toEqual([messageId]);
  });

  it("F-081: across a reconnect whose snapshot holds it, is that message at once, one copy", async () => {
    let snapshot = false;
    const { me, key } = await idle({
      // Read again whole, as the engine may answer a follow after a long drop.
      rewrite: (frame) => {
        if (snapshot && frame.t === "follow" && frame.stream === "task") delete frame.after;
      },
    });
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    await answerHeld(me);
    const sentId = me.sockets.at(-1)!.sent.findLast((frame) => frame.kind === "message.send")!.id;

    // The connection drops before the event or the answer reaches the client.
    me.hold.frames = [];
    me.hold.when = (frame) => frame.t === "result";
    snapshot = true;
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    // The snapshot's message names the command that sent it: one copy, its answer still due.
    await until(me.client, (state) => said(state.transcripts[key], "Next").length === 1);
    await answerHeld(me);
    expect(copies(me, key, "Next")).toBe(1);

    me.hold.when = null;
    deliver(me, "result");
    const { messageId } = await sending;
    const rows = await settled(me, key, "Next");
    expect(rows.map((item) => item.id)).toEqual([messageId]);
    expect(copies(me, key, "Next")).toBe(1);
    const again = me.sockets.at(-1)!.sent;
    expect(
      again.find((frame) => frame.t === "follow" && frame.stream === "task"),
    ).not.toHaveProperty("after");
    // Sent again once, under its own id.
    expect(again.filter((frame) => frame.kind === "message.send").map((frame) => frame.id)).toEqual(
      [sentId],
    );
  });

  it("F-081: read whole after its retry's answer is lost too, is one copy on every connection, sent no third time", async () => {
    let whole = false;
    const { me, key } = await idle({
      rewrite: (frame) => {
        if (whole && frame.t === "follow" && frame.stream === "task") delete frame.after;
      },
    });
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    const lost = sending.then(
      () => null,
      (error: unknown) => error,
    );
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    await answerHeld(me);
    expect(copies(me, key, "Next")).toBe(1);

    // Second connection: the task read whole, and the same id's answer lost again.
    me.hold.frames = [];
    me.hold.when = (frame) => frame.t === "result";
    whole = true;
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => said(state.transcripts[key], "Next").length === 1);
    await answerHeld(me);
    expect(copies(me, key, "Next")).toBe(1);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    const error = await lost;
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(unansweredSend(error)).toBe(true);
    expect(copies(me, key, "Next")).toBe(1);

    // Third connection: read whole again, held, then let through.
    me.hold.when = (frame) => frame.t === "task.snapshot" && frame.taskId === key;
    me.clock.advance(2 * RETRY_FIRST_MS);
    await heldUntil(me, () => me.hold.frames.some((each) => each.frame.t === "task.snapshot"));
    me.hold.when = null;
    deliver(me, "task.snapshot");
    await until(me.client, (state) => state.transcripts[key]?.status === "ready");
    expect(copies(me, key, "Next")).toBe(1);
    expect(going(me.client.state.transcripts[key])).toEqual([]);
    expect(me.sockets).toHaveLength(3);
    expect(me.sockets[2]!.sent.some((frame) => frame.kind === "message.send")).toBe(false);
  });

  it("F-081: the same words sent twice are two rows, each replaced by its own command's message", async () => {
    const { me, key } = await idle();
    holdAnswers(me);
    const first = sendText(me, key, "Same");
    const second = sendText(me, key, "Same");
    const rows = await until(
      me.client,
      (state) => going(state.transcripts[key]).length === 2 && going(state.transcripts[key]),
    );
    expect(rows.map((row) => row.text)).toEqual(["Same", "Same"]);
    expect(rows[0]!.id).not.toBe(rows[1]!.id);
    await answerHeld(me, 2);

    // The first command's event alone: only its row goes.
    me.hold.when = (frame) => frame.t === "result";
    const events = me.hold.frames.filter((each) => each.frame.t === "task.events");
    me.hold.frames = me.hold.frames.filter((each) => !events.includes(each));
    const firstEvents = events.findIndex((each) =>
      (each.frame.events as { kind: string }[]).some((event) => event.kind === "message.sent"),
    );
    for (const each of events.slice(0, firstEvents + 1)) each.deliver();
    const left = await until(
      me.client,
      (state) => going(state.transcripts[key]).length === 1 && going(state.transcripts[key]),
    );
    expect(left.map((row) => row.id)).toEqual([rows[1]!.id]);
    expect(
      me.client.record(key)!.messages.filter((message) => message.text === "Same"),
    ).toHaveLength(1);

    for (const each of events.slice(firstEvents + 1)) each.deliver();
    me.hold.when = null;
    deliver(me, "result");
    const ids = [(await first).messageId, (await second).messageId];
    const both = await settled(me, key, "Same", 2);
    expect(new Set(ids).size).toBe(2);
    expect(both.map((item) => item.id).sort()).toEqual([...ids].sort());
  });

  it("F-081: sent into a running turn goes to it, with no Sending line", async () => {
    let release = () => {};
    const paused = new Promise<void>((resolve) => (release = resolve));
    const { address } = await engine([[{ type: "pause", ms: 1 }], [], []], {
      agent: { clock: { sleep: () => paused }, capabilities: { canSteer: true } },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    const runId = await until(
      me.client,
      (state) => state.transcripts[key]?.runs.find((run) => run.state === "running")?.id,
    );

    holdAnswers(me);
    const sending = sendText(me, key, "More");
    const [row] = await until(
      me.client,
      (state) => going(state.transcripts[key]).length === 1 && going(state.transcripts[key]),
    );
    expect(row).toMatchObject({ mode: "steer", runId });
    expect(sendingLineFor(me.client.state.transcripts[key]!, true)).toBeNull();

    me.hold.when = null;
    for (const each of me.hold.frames.splice(0)) each.deliver();
    const { messageId } = await sending;
    const [steered] = await settled(me, key, "More");
    expect(steered).toMatchObject({ id: messageId, steered: true });
    release();
  });

  it("F-081: refused, goes, and the refusal comes back as the engine's", async () => {
    const { me, key } = await idle();
    await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
    await expect(sendText(me, key, "Too late")).rejects.toBeInstanceOf(EngineRefusal);
    expect(going(me.client.state.transcripts[key])).toEqual([]);
    expect(said(me.client.state.transcripts[key], "Too late")).toEqual([]);
  });

  it("F-081: whose answer is lost stays, is never sent again, and the engine's message replaces it", async () => {
    const { me, key } = await idle();
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    await answerHeld(me);

    // Dropped before the answer, sent again under its id, and dropped again before that answer.
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await keptBy(sending);
    const [row] = going(me.client.state.transcripts[key]);
    expect(row).toMatchObject({ text: "Next", unanswered: true });
    expect(sendingLineFor(me.client.state.transcripts[key]!, true)).toBeNull();

    me.hold.when = null;
    me.clock.advance(2 * RETRY_FIRST_MS);
    const rows = await settled(me, key, "Next");
    expect(rows).toHaveLength(1);
    expect(me.sockets).toHaveLength(3);
    expect(me.sockets[2]!.sent.some((frame) => frame.kind === "message.send")).toBe(false);
  });

  it("F-081: whose answer is lost lets the host's copies of its files go; refused, keeps them for the draft", async () => {
    const { me, key } = await idle();
    const store = new HostStore();
    const session = createEngineSession(me.client, { attachments: store });
    await session.apply({ type: "openSession", key });
    const room = store.available();
    const withPicture = (text: string) => {
      const { id } = store.add({ fileName: "bed.png", mimeType: "image/png" }, PNG.byteLength, () =>
        PNG.toString("base64"),
      );
      return session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [id] });
    };
    // Only the send's own answers wait: its files go up as they would.
    const sends = () =>
      me.sockets.flatMap(({ sent }) => sent).filter((frame) => frame.kind === "message.send");
    me.hold.when = (frame) => frame.t === "result" && sends().some(({ id }) => id === frame.id);
    const sending = withPicture("Next");
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await keptBy(sending);
    expect(store.available()).toBe(room);

    me.hold.when = null;
    me.clock.advance(2 * RETRY_FIRST_MS);
    await settled(me, key, "Next");
    await until(me.client, (state) => state.connection.status === "connected");
    await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
    await expect(withPicture("Too late")).rejects.toBeInstanceOf(EngineRefusal);
    expect(store.available()).toBe(room - PNG.byteLength);
  });

  it("F-081: whose task is closed before its answer is lost stays on its way, never given back, and is one copy when the task opens again", async () => {
    const { me, key } = await idle();
    holdAnswers(me);
    const sending = sendText(me, key, "Next");
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    await answerHeld(me);

    // The task closed while the answer is out, then that answer and its retry's are both lost.
    me.client.unfollow(key);
    expect(me.client.state.transcripts[key]).toBeUndefined();
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await keptBy(sending);

    me.hold.when = null;
    me.clock.advance(2 * RETRY_FIRST_MS);
    me.client.follow(key);
    const rows = await settled(me, key, "Next");
    expect(rows).toHaveLength(1);
    expect(me.sockets).toHaveLength(3);
    expect(me.sockets[2]!.sent.some((frame) => frame.kind === "message.send")).toBe(false);
  });

  it("F-081: sent and unanswered, given back when this client leaves its engine", async () => {
    const { me, key } = await idle();
    const { sending } = await sentOnce(me, key, "Next");
    me.client.disconnect();
    await givenBack(sending);
  });

  /**
   * A send whose answer never came, on a client another session then took the place of: `lost`, it
   * never reached the engine. `reshape` changes what the engine sends that other session.
   */
  async function replacedWhileSending(
    lost: boolean,
    reshape?: (frame: Record<string, unknown>) => void,
  ) {
    const { me, key, server } = await idle({
      withhold: (frame) => lost && JSON.stringify(frame).includes('"Next"'),
    });
    me.hold.when = (frame) => frame.t === "result" || frame.t === "task.events";
    const sending = sendText(me, key, "Next");
    sending.catch(() => {});
    await until(me.client, (state) => going(state.transcripts[key]).length === 1);
    const sent = () =>
      me.sockets.some((socket) =>
        socket.sent.some((frame) => JSON.stringify(frame).includes('"Next"')),
      );
    await expect.poll(sent).toBe(true);
    if (!lost) await answerHeld(me);
    const next = await peer(server.address, reshape === undefined ? {} : { reshape });
    await until(next.client, (state) => state.connection.status === "connected");
    me.client.replacedBy((...asked) => next.client.holds(...asked));
    me.client.stop();
    return { me, key, sending };
  }

  it("#4401: replaced by another session, given back when the engine never got it", async () => {
    const { me, key, sending } = await replacedWhileSending(true);
    await givenBack(sending);
    expect(copies(me, key, "Next")).toBe(0);
  });

  it("#4401: replaced by another session, never given back when the engine holds it", async () => {
    const { sending } = await replacedWhileSending(false);
    expect(arrivedSend(await keptBy(sending))).toBe(true);
  });

  it("#4401: replaced by another session, never given back when an older engine names no commands", async () => {
    const { sending } = await replacedWhileSending(false, (frame) => {
      for (const message of (frame.messages ?? []) as Record<string, unknown>[])
        delete message.commandId;
    });
    expect(arrivedSend(await keptBy(sending))).toBe(false);
  });

  it("#4401: replaced by another session, never given back when the newest messages don't reach back to it", async () => {
    const { sending } = await replacedWhileSending(false, (frame) => {
      if (frame.t === "task.snapshot") Object.assign(frame, { messages: [], earlier: true });
    });
    expect(arrivedSend(await keptBy(sending))).toBe(false);
  });

  it("#4401: replaced by another session that stops before it could look, never given back", async () => {
    const { me, key, server } = await idle();
    const { sending } = await sentOnce(me, key, "Next");
    const next = await peer(server.address);
    await until(next.client, (state) => state.connection.status === "connected");
    next.hold.when = (frame) => frame.t === "task.snapshot";
    me.client.replacedBy((...asked) => next.client.holds(...asked));
    me.client.stop();
    await heldUntil(next, () => next.hold.frames.length > 0);
    next.client.stop();
    expect(arrivedSend(await keptBy(sending))).toBe(false);
  });

  it("F-081: sent and unanswered, given back when this client goes to another engine", async () => {
    const { me, key } = await idle();
    const other = await engine([]);
    const { sending } = await sentOnce(me, key, "Next");
    void me.client.connect({ url: other.address });
    await givenBack(sending);
  });

  it("F-081: sent and unanswered, given back when another engine answers at its address", async () => {
    const { me, key, server } = await idle();
    const { sending } = await sentOnce(me, key, "Next");
    await server.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.routeTo(await engine([]));
    me.hold.when = null;
    me.clock.advance(RETRY_FIRST_MS);
    await givenBack(sending);
    expect(me.sockets.at(-1)!.requested).toBe(server.address);
    expect(going(me.client.state.transcripts[key])).toEqual([]);
  });

  it("F-081 F-282: a new task's first message whose answer is lost stays, as any send does, and says its task was made", async () => {
    const { address } = await engine([[], []]);
    const me = await peer(address);
    const botId = await bot(me);
    // Only the message's answer and the events wait: the task itself is made.
    const sends = () =>
      new Set(
        me.sockets
          .flatMap(({ sent }) => sent)
          .filter((frame) => frame.kind === "message.send")
          .map((frame) => frame.id),
      );
    me.hold.when = (frame) =>
      frame.t === "task.events" || (frame.t === "result" && sends().has(frame.id));
    const creating = me.apply({ type: "createTask", botId, text: "First", label: null });
    creating.catch(() => {});
    const key = await until(me.client, (state) =>
      Object.keys(state.transcripts).find((each) => going(state.transcripts[each]).length === 1),
    );
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    // The engine's answer to the task's own command made it: only the message's answer was lost.
    expect(newTaskMade(await keptBy(creating))).toBe(true);
    expect(going(me.client.state.transcripts[key])).toMatchObject([
      { text: "First", unanswered: true },
    ]);

    me.hold.when = null;
    me.clock.advance(2 * RETRY_FIRST_MS);
    await settled(me, key, "First");
    expect(copies(me, key, "First")).toBe(1);
    expect(me.sockets[2]!.sent.some((frame) => frame.kind === "message.send")).toBe(false);
  });

  it("F-081 F-282: a new task made before its message, whose own answer is lost, sent nothing of it, so it is given back", async () => {
    const { address } = await engine([[]]);
    const me = await peer(address);
    const botId = await bot(me);
    me.hold.when = (frame) => frame.t === "result";
    const creating = me.apply({ type: "createTask", botId, text: "First", label: null });
    creating.catch(() => {});
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await answerHeld(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await givenBack(creating);
    // Its task.create carried no message, and its message was never sent.
    const sent = me.sockets.flatMap(({ sent }) => sent);
    const creates = sent.filter((frame) => frame.kind === "task.create");
    expect(creates.map((frame) => (frame.payload as { text?: string }).text)).toEqual([
      undefined,
      undefined,
    ]);
    expect(sent.some((frame) => frame.kind === "message.send")).toBe(false);
  });

  it("F-081: held while a question waits, in the held place, with no Sending line", async () => {
    const { address } = await engine([
      [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }],
      [],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.transcripts[key]?.questions[0]?.status === "pending");

    holdAnswers(me);
    const sending = sendText(me, key, "More");
    const held = await until(me.client, (state) =>
      state.transcripts[key]?.outbox.find((message) => message.status === "held"),
    );
    expect(held).toMatchObject({ text: "More", onItsWay: true });
    expect(going(me.client.state.transcripts[key])).toEqual([]);
    expect(sendingLineFor(me.client.state.transcripts[key]!, true)).toBeNull();

    me.hold.when = null;
    for (const each of me.hold.frames.splice(0)) each.deliver();
    await sending;
    await until(
      me.client,
      (state) => !state.transcripts[key]!.outbox.some((message) => message.id === held.id),
    );
    expect(
      me.client.record(key)!.messages.filter((message) => message.text === "More"),
    ).toHaveLength(1);
  });

  it("F-081: shows at once in a task whose record hasn't come yet", async () => {
    const { key, server } = await idle();
    const other = await peer(server.address);
    await until(other.client, (state) => state.connection.status === "connected");
    other.hold.when = (frame) => frame.t === "task.snapshot" || frame.t === "result";
    await other.apply({ type: "openSession", key });
    const sending = sendText(other, key, "Next");
    const loading = await until(other.client, (state) => {
      const transcript = state.transcripts[key];
      return going(transcript).length === 1 && transcript;
    });
    expect(loading.status).toBe("loading");
    expect(going(loading)).toMatchObject([{ text: "Next", mode: "new" }]);
    // Read again whole, it stays shown while it loads.
    other.client.reload(key);
    expect(other.client.state.transcripts[key]?.status).toBe("loading");
    expect(going(other.client.state.transcripts[key])).toHaveLength(1);

    other.hold.when = null;
    for (const each of other.hold.frames.splice(0)) each.deliver();
    const { messageId } = await sending;
    const rows = await settled(other, key, "Next");
    expect(rows.map((item) => item.id)).toEqual([messageId]);
  });

  it("F-081: its pictures show from where they are while it goes, a taken-back one's too", async () => {
    let release = () => {};
    const paused = new Promise<void>((resolve) => (release = resolve));
    const { address } = await engine([[{ type: "pause", ms: 1 }], [], [], []], {
      agent: { clock: { sleep: () => paused } },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const store = new HostStore();
    const session = createEngineSession(me.client, { attachments: store });
    const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
    await session.apply({ type: "openSession", key });
    const withFiles = (text: string, attachmentIds: string[]) =>
      session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds });
    const picture = (name: string) =>
      store.add({ fileName: name, mimeType: "image/png" }, PNG.byteLength, () =>
        PNG.toString("base64"),
      ).id;
    const read = (messageKey: string) =>
      session.apply({ type: "readSentPicture", key, messageKey, index: 0 });
    await withFiles("First", []);
    // Queued behind the running turn, then taken back: its file stays on the engine.
    const { messageId: queued } = await withFiles("Later", [picture("bed.png")]);
    await until(me.client, () => me.client.record(key)?.messages.some((m) => m.id === queued));
    const back = await session.apply({ type: "takeBackMessage", key, messageId: queued });

    holdAnswers(me);
    const own = withFiles("Mine", [picture("seeds.png")]);
    const [mine] = await until(me.client, (state) => {
      const rows = going(state.transcripts[key]);
      return rows.length === 1 && rows;
    });
    expect(mine!.attachments).toEqual([
      { fileName: "seeds.png", mimeType: "image/png", sizeBytes: PNG.byteLength },
    ]);
    expect(await read(mine!.id)).toMatchObject({ status: "content", mimeType: "image/png" });

    const again = withFiles("Again", [back.attachments[0]!.id]);
    const taken = await until(me.client, (state) =>
      going(state.transcripts[key]).find((row) => row.text === "Again"),
    );
    expect(taken.attachments).toEqual([
      { fileName: "bed.png", mimeType: "image/png", sizeBytes: PNG.byteLength },
    ]);
    expect(await read(taken.id)).toMatchObject({ status: "content", mimeType: "image/png" });

    me.hold.when = null;
    for (const each of me.hold.frames.splice(0)) each.deliver();
    await Promise.all([own, again]);
    await until(me.client, (state) => going(state.transcripts[key]).length === 0);
    release();
  });
  it("F-282: losing both answers to a new task with a linked task must not hand back a delivered message", async () => {
    const { me, key, botId } = await idle();
    const threads = await me.apply({ type: "linkTasks", keys: [key] });
    expect(threads).toHaveLength(1);
    const command = {
      type: "createTask" as const,
      botId,
      label: null,
      text: withThreadLinks("Check this", threads),
      linkKeys: [key],
    };
    me.hold.when = (frame) => frame.t === "result";
    const creation = me.apply(command).catch((error: unknown) => error);
    await answerHeld(me);
    const first = me.hold.frames[0]!.frame;
    expect(first.ok).toBe(true);
    const firstKey = (first.made as string[])[0]!;
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await answerHeld(me);
    expect(me.hold.frames[0]!.frame.id).toBe(first.id);
    expect(me.hold.frames[0]!.frame.made).toEqual(first.made);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    const error = await creation;
    const wouldRestore = !unansweredSend(error);
    me.hold.when = null;
    me.clock.advance(2 * RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    await me.apply({ type: "openSession", key: firstKey });
    const matching = (task: string) =>
      me.client
        .record(task)
        ?.messages.filter(
          (message) =>
            message.role === "person" &&
            message.text === command.text &&
            message.links[0]?.taskId === key,
        ) ?? [];
    await until(me.client, () => matching(firstKey).length === 1);
    const keys = [firstKey];
    if (wouldRestore) {
      const again = await me.apply(command);
      expect(again.key).not.toBe(firstKey);
      await until(me.client, () => matching(again.key).length === 1);
      keys.push(again.key);
    }
    const copies = keys.reduce((sum, each) => sum + matching(each).length, 0);
    expect(copies).toEqual(1);
    expect(wouldRestore).toBe(false);
    // Whether its task was made is not known: the composer says to look at the bot's tasks.
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(newTaskMade(error)).toBe(false);
    // Sent again only under its own id, never as a second command.
    const creates = me.sockets
      .flatMap(({ sent }) => sent)
      .filter((frame) => frame.kind === "task.create" && frame.id === first.id);
    expect(creates).toHaveLength(2);
    expect(me.sockets[2]!.sent.some((frame) => frame.kind === "task.create")).toBe(false);
  });

  it("F-282: a new task with a linked task, sent and unanswered, is given back when this client leaves its engine", async () => {
    const { me, key, botId } = await idle();
    const threads = await me.apply({ type: "linkTasks", keys: [key] });
    me.hold.when = (frame) => frame.t === "result";
    const text = withThreadLinks("Check this", threads);
    const creating = me.apply({ type: "createTask", botId, label: null, text, linkKeys: [key] });
    creating.catch(() => {});
    await answerHeld(me);
    me.client.disconnect();
    await givenBack(creating);
  });

  // A task made with no message in it is no send: what it ends with is as it was.
  for (const how of ["createTask", "newTask"] as const) {
    it(`F-282: a new task made with no message (${how}) whose answer is lost is no unanswered send`, async () => {
      const { address } = await engine([]);
      const me = await peer(address);
      const botId = await bot(me);
      me.hold.when = (frame) => frame.t === "result";
      const creating =
        how === "newTask"
          ? me.apply({ type: "newTask", botId, label: null })
          : me.apply({ type: "createTask", botId, text: "", label: null });
      creating.catch(() => {});
      await answerHeld(me);
      me.hold.frames = [];
      me.sockets.at(-1)!.socket.terminate();
      await until(me.client, (state) => state.connection.status === "reconnecting");
      me.clock.advance(RETRY_FIRST_MS);
      await answerHeld(me);
      me.hold.frames = [];
      me.sockets.at(-1)!.socket.terminate();
      if (how === "createTask") return givenBack(creating);
      const error = await creating.catch((failed: unknown) => failed);
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      expect(unansweredSend(error)).toBe(false);
    });
  }
  it.each(["event", "snapshot"])(
    "F-282: the first message confirmed by its command ID in a %s is success even if both command replies are lost",
    async (source) => {
      const { address } = await engine([[], []]);
      let snapshot = false;
      const me = await peer(address, {
        rewrite: (frame) => {
          if (snapshot && frame.t === "follow" && frame.stream === "task") delete frame.after;
        },
      });
      const botId = await bot(me);
      const sends = () =>
        me.sockets.flatMap((each) => each.sent).filter((frame) => frame.kind === "message.send");
      // Only the message's answers wait, and for the snapshot, its events until the next connection.
      me.hold.when = (frame) =>
        (frame.t === "result" && sends().some((sent) => sent.id === frame.id)) ||
        (source === "snapshot" && !snapshot && frame.t === "task.events");
      const creation = me.apply({ type: "createTask", botId, text: "First", label: null }).then(
        (task) => ({ task, error: null }),
        (error: unknown) => ({ task: null, error }),
      );
      await answerHeld(me);
      const commandId = sends()[0]!.id;
      const key = (sends()[0]!.payload as { taskId: string }).taskId;
      const confirmed = () =>
        me.client
          .record(key)
          ?.messages.filter(
            (message) => message.commandId === commandId && message.role === "person",
          ) ?? [];
      if (source === "event") await until(me.client, () => confirmed().length === 1);
      else expect(confirmed()).toHaveLength(0);
      me.hold.frames = [];
      snapshot = source === "snapshot";
      me.sockets.at(-1)!.socket.terminate();
      await until(me.client, (state) => state.connection.status === "reconnecting");
      me.clock.advance(RETRY_FIRST_MS);
      await answerHeld(me);
      await until(me.client, () => confirmed().length === 1);
      expect(sends().map((frame) => frame.id)).toEqual([commandId, commandId]);
      expect(going(me.client.state.transcripts[key])).toHaveLength(0);
      me.hold.frames = [];
      me.sockets.at(-1)!.socket.terminate();
      const { task, error } = await creation;
      expect(unansweredSend(error)).toBe(false);
      expect(newTaskMade(error)).toBe(false);
      expect(task?.key).toBe(key);
      expect(error).toBeNull();
    },
  );
});
