// Sending a message again on the engine, against a real engine in this process with its scripted
// agent: a turn that failed is tried again with the same words, link and file, the file by its id;
// a message whose turn never started is sent again and its copy that never ran removed. Closing its
// card removes nothing.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AttachmentStore,
  CHANGED_WHILE_CHOOSING,
  initialState,
  parseBridgeCommand,
  SENT_AGAIN,
  newSendId,
  sendAgainId,
  sendAgainPrefix,
  validateAttachmentMeta,
  type BridgeSession,
} from "@clawtrate/core";
import { UnansweredError, type LateAnswer, type ScriptStep } from "@clawtrate/agents";
import type { AgentRequest, Turn, WorkItem } from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { routineWords } from "../../ui/src/message-words.ts";
import { readWhole } from "../src/commands/files.ts";
import { NOT_TO_RETRY } from "../src/commands/retry.ts";
import { OutcomeUnknownError } from "../src/errors.ts";
import { runOf as foldedRun } from "../src/fold/runs.ts";
import { accountIdOf, createEngineSession, DEFAULT_MODEL } from "../src/index.ts";
import { canRepeat, EngineRefusal } from "../src/requests.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";
import { otherComputer, SIGNED_IN } from "./other-computer.ts";

const NOTES = Buffer.from("Water the beds on Tuesday.\n");

/** The host's store, as the desktop app's attach handler keeps a person's files. */
class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 16 * 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

const FAIL: ScriptStep[] = [
  { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
];
const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

/**
 * A task whose first message, carrying a file and a link to another task, gets the first turn of
 * `turns`; `start: false` makes the agent's program not start for it.
 */
async function sent(turns: ScriptStep[][], start = true, older = false) {
  const started = await engine(turns, { remoteTurns: true, look: SIGNED_IN });
  const { address, agent } = started;
  if (!start) {
    const open = agent.openSession.bind(agent);
    let refuse = true;
    agent.openSession = (input) => {
      if (!refuse) return open(input);
      refuse = false;
      return Promise.reject(new Error("The program didn't start."));
    };
  }
  const me = await peer(address, {
    reshape(frame) {
      if (older && frame.t === "welcome") {
        delete frame.sendsAsRun;
        delete frame.retryTargets;
      }
    },
  });
  const botId = await bot(me);
  const store = new HostStore();
  const session: BridgeSession = createEngineSession(me.client, { attachments: store });
  const other = (await session.apply({ type: "newTask", botId, label: "Bed notes" })).key;
  const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
  await session.apply({ type: "openSession", key });
  const file = store.add({ fileName: "notes.txt", mimeType: "text/plain" }, NOTES.byteLength, () =>
    NOTES.toString("base64"),
  ).id;
  const { messageId } = await session.apply({
    type: "sendMessage",
    key,
    text: "Look at these",
    mode: "auto",
    attachmentIds: [file],
    linkKeys: [other],
  });
  const turn = await until(me.client, () => {
    const found = me.client.record(key)?.turns.find((each) => each.messageId === messageId);
    return found?.status === "failed" && found;
  });
  return { started, me, session, botId, key, other, messageId, turn };
}

const frames = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
const persons = (me: Peer, key: string) =>
  me.client.record(key)?.messages.filter((message) => message.role === "person") ?? [];
const answered = (me: Peer, key: string) =>
  until(me.client, () =>
    me.client.record(key)?.messages.some((each) => each.role === "bot" && each.text === "Done."),
  );

/** The run of the message `messageId`, as its card reads it. */
const runOf = (me: Peer, key: string, messageId: string) =>
  me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
/** The app opened anew, or another device: a client of its own, with the chat open. */
async function opened(address: string, key: string, messageId: string): Promise<Peer> {
  const me = await peer(address);
  await me.apply({ type: "openSession", key });
  await until(me.client, () => runOf(me, key, messageId)?.state === "failed");
  return me;
}

describe("Try again on a turn that failed, on the engine", () => {
  it("sends one new message with the same words, link and file bytes, and its turn answers", async () => {
    const { me, session, key, other, messageId } = await sent([FAIL, ANSWER]);
    const [held] = persons(me, key)[0]!.files;
    const { messageId: again } = await session.apply({ type: "sendAgain", key, messageId });
    expect(again).not.toBe(messageId);
    // The file goes by the id the engine holds it under: one send, and nothing put again.
    expect(frames(me, "message.send")).toHaveLength(2);
    expect(frames(me, "message.send").at(-1)!.payload).toMatchObject({ files: [held!.id] });
    expect(frames(me, "file.put.begin")).toHaveLength(1);
    const copy = await until(me.client, () => persons(me, key).find((each) => each.id === again));
    expect(copy.text).toBe("Look at these");
    expect(copy.links.map((link) => link.taskId)).toEqual([other]);
    expect(copy.files.map((file) => file.name)).toEqual(["notes.txt"]);
    const bytes = await readWhole(me.client, key, copy.files[0]!.id, copy.files[0]!.size);
    expect(Buffer.from(bytes!)).toEqual(NOTES);
    await answered(me, key);
  });

  it("sends once when the same Try again is pressed twice", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const [first, second] = await Promise.all([
      session.apply({ type: "sendAgain", key, messageId }),
      session.apply({ type: "sendAgain", key, messageId }),
    ]);
    expect(second).toEqual(first);
    const third = await session.apply({ type: "sendAgain", key, messageId });
    expect(third).toEqual(first);
    expect(frames(me, "message.send")).toHaveLength(2);
  });

  it("never sends again a Try again whose send may have gone out", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const command = me.client.command.bind(me.client);
    let cut = true;
    // The copy reaches the engine; its answer is lost.
    me.client.command = (kind, payload, outgoing) => {
      const going = command(kind, payload, outgoing);
      if (kind !== "message.send" || !cut) return going;
      cut = false;
      return going.then(() => Promise.reject(new OutcomeUnknownError()));
    };
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow();
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow();
    expect(frames(me, "message.send")).toHaveLength(2);
    await until(me.client, () => persons(me, key).length === 2);
  });

  it("#6093: sends once also when the chat is read again or the connection drops in between, and no longer offers it", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const run = () =>
      me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    expect(run()!.sentAgain).toBeUndefined();
    const first = await session.apply({ type: "sendAgain", key, messageId });
    await until(me.client, () => run()?.sentAgain);
    await answered(me, key);
    await session.apply({ type: "closeSession", key });
    await session.apply({ type: "openSession", key });
    await until(me.client, () => run()?.sentAgain);
    expect(await session.apply({ type: "sendAgain", key, messageId })).toEqual(first);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status !== "connected");
    me.clock.advance(60_000);
    await until(me.client, (state) => state.connection.status === "connected" && run()?.sentAgain);
    expect(await session.apply({ type: "sendAgain", key, messageId })).toEqual(first);
    expect(frames(me, "message.send")).toHaveLength(2);
  });

  it("#6093: a message whose copy the person took back can be sent again", async () => {
    const HOLD: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
    const { me, session, key, messageId } = await sent([FAIL, HOLD, ANSWER]);
    const run = () =>
      me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    await me.client.command("message.send", { taskId: key, text: "Wait" });
    await until(me.client, () =>
      me.client.record(key)?.turns.some((turn) => turn.status === "running"),
    );
    const { messageId: copy } = await session.apply({ type: "sendAgain", key, messageId });
    await until(
      me.client,
      () => run()?.sentAgain && persons(me, key).some(({ id }) => id === copy),
    );
    await me.client.command("queued.cancel", { messageId: copy });
    await until(me.client, () => run()?.sentAgain === undefined);
    const { messageId: next } = await session.apply({ type: "sendAgain", key, messageId });
    expect(next).not.toBe(copy);
    await until(me.client, () => run()?.sentAgain);
  });

  it("#6093: isn't sent a second time when the bot's program refuses the first late, and its card no longer offers it", async () => {
    const HOLD: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
    const started = await engine([HOLD], { agent: { capabilities: { canSteer: true } } });
    const { agent, address } = started;
    const later = Promise.withResolvers<LateAnswer | undefined>();
    const steers: string[] = [];
    const open = agent.openSession.bind(agent);
    agent.openSession = async (input) => {
      const session = await open(input);
      const steer = session.steerTurn.bind(session);
      session.steerTurn = (given) => {
        steers.push(given.text);
        return steers.length === 1
          ? Promise.reject(new UnansweredError("It did not answer in time.", later.promise))
          : steer(given);
      };
      return session;
    };
    const me = await peer(address);
    const { session } = me;
    const { key } = await session.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await session.apply({ type: "openSession", key });
    const send = (text: string) =>
      session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await send("Go on");
    await until(me.client, () =>
      me.client.record(key)?.turns.some((turn) => turn.status === "running" && turn.canSteer),
    );
    const { messageId } = await send("And the beds");
    const run = () =>
      me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    const unsaid = await until(me.client, () => run()?.state === "failed" && run());
    expect(unsaid.error?.message).toContain("hasn't said whether");
    await session.apply({ type: "sendAgain", key, messageId });
    await until(me.client, () => run()?.sentAgain);
    await vi.waitFor(() => expect(steers).toHaveLength(2));

    later.resolve({ took: false, why: "no active turn to steer" });
    const refused = await until(
      me.client,
      () =>
        me.client.record(key)?.turns.every(({ id }) => id !== unsaid.id) &&
        run()?.state === "failed" &&
        run(),
    );
    expect(refused).toMatchObject({
      sentAgain: true,
      error: { message: "no active turn to steer" },
    });
    // As another view's card might send it, and as its own would: that takes the refused one away.
    const { messageId: copy } = await session.apply({ type: "sendAgain", key, messageId });
    await session.apply({ type: "retryNotRun", key, runId: refused.id, stamp: stamp(me.client) });
    expect(frames(me, "message.send")).toHaveLength(3);
    expect(steers).toHaveLength(2);
    await until(me.client, () => persons(me, key).length === 2);
    expect(persons(me, key).map(({ text }) => text)).toEqual(["Go on", "And the beds"]);
    expect(persons(me, key)[1]!.id).toBe(copy);
  });

  it("leaves out a link the person took back", async () => {
    const { me, session, key, other, messageId } = await sent([FAIL, ANSWER]);
    await me.client.command("message.unlink", { messageId, taskId: other });
    // The record as the engine serves it when the task opens again.
    await session.apply({ type: "closeSession", key });
    await session.apply({ type: "openSession", key });
    await until(me.client, () => persons(me, key)[0]?.links[0]?.state === "unlinked");
    const { messageId: again } = await session.apply({ type: "sendAgain", key, messageId });
    const copy = await until(me.client, () => persons(me, key).find((each) => each.id === again));
    expect(copy.links).toEqual([]);
    expect(frames(me, "message.send").at(-1)!.payload).not.toHaveProperty("links");
  });

  it("says the engine's words for a file it no longer holds, and sends nothing", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const command = me.client.command.bind(me.client);
    // The file named is one the engine doesn't hold in the task.
    me.client.command = (kind, payload, outgoing) =>
      command(
        kind,
        kind === "message.send" ? { ...payload, files: [randomUUID()] } : payload,
        outgoing,
      );
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow(
      "That file is not in this task.",
    );
    expect(persons(me, key)).toHaveLength(1);
    expect(frames(me, "file.put.begin")).toHaveLength(1);
  });

  it("#6310: isn't offered again after the app is opened anew, and a press by hand sends nothing", async () => {
    const { started, me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const first = await session.apply({ type: "sendAgain", key, messageId });
    await answered(me, key);
    me.client.stop();

    const next = await opened(started.address, key, messageId);
    expect(runOf(next, key, messageId)!.sentAgain).toBe(true);
    expect(await next.apply({ type: "sendAgain", key, messageId })).toEqual(first);
    expect(frames(next, "message.send")).toHaveLength(0);
    expect(persons(next, key).map(({ id }) => id)).toEqual([messageId, first.messageId]);
  });

  it("#6310: pressed on two devices at the same time, it goes once and neither offers it again", async () => {
    const { started, me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const other = await opened(started.address, key, messageId);
    expect(runOf(other, key, messageId)!.sentAgain).toBeUndefined();
    const [here, there] = await Promise.all(
      [session, other].map((each) => each.apply({ type: "sendAgain", key, messageId })),
    );
    expect(there).toEqual(here);
    // Both sent it, neither knowing of the other: the engine took one.
    expect(frames(me, "message.send")).toHaveLength(2);
    expect(frames(other, "message.send")).toHaveLength(1);
    for (const each of [me, other]) {
      await until(each.client, () => runOf(each, key, messageId)?.sentAgain);
      expect(persons(each, key)).toHaveLength(2);
      // The copy can come before its turn starts, and until then it waits in the outbox.
      await answered(each, key);
      expect(each.client.state.transcripts[key]!.outbox).toEqual([]);
    }
  });

  it.each(["queued.cancel", "queued.take-back"])(
    "#6310: goes out again after its copy was taken away with %s, also from an app opened anew",
    async (kind) => {
      const HOLD: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
      const { started, me, session, key, messageId } = await sent([FAIL, HOLD, ANSWER]);
      await me.client.command("message.send", { taskId: key, text: "Wait" });
      await until(me.client, () =>
        me.client.record(key)?.turns.some((turn) => turn.status === "running"),
      );
      const takenAway = async (copy: string) => {
        await me.client.command(kind, { messageId: copy });
        await until(me.client, () => runOf(me, key, messageId)?.sentAgain === undefined);
      };
      const under = (each: Peer, id: string) =>
        until(each.client, () => persons(each, key).find((message) => message.id === id));
      const first = (await session.apply({ type: "sendAgain", key, messageId })).messageId;
      expect((await under(me, first)).commandId).toBe(sendAgainId(messageId, 1));
      await takenAway(first);
      const second = (await session.apply({ type: "sendAgain", key, messageId })).messageId;
      expect((await under(me, second)).commandId).toBe(sendAgainId(messageId, 2));
      await takenAway(second);

      const next = await opened(started.address, key, messageId);
      expect(runOf(next, key, messageId)!.sentAgain).toBeUndefined();
      const third = (await next.apply({ type: "sendAgain", key, messageId })).messageId;
      expect((await under(next, third)).commandId).toBe(sendAgainId(messageId, 3));
      await until(next.client, () => runOf(next, key, messageId)?.sentAgain);
    },
  );

  it.each([false, true])(
    "#6310: goes out after the engine refused every press before it (app opened anew: %s)",
    async (anew) => {
      const { started, me, session, key, messageId } = await sent([FAIL, ANSWER]);
      const command = me.client.command.bind(me.client);
      me.client.command = (kind, payload, outgoing) =>
        command(
          kind,
          kind === "message.send" ? { ...payload, files: [randomUUID()] } : payload,
          outgoing,
        );
      for (let press = 0; press < 2; press += 1)
        await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow(
          "That file is not in this task.",
        );
      expect(runOf(me, key, messageId)!.sentAgain).toBeUndefined();
      me.client.command = command;
      const next = anew ? await opened(started.address, key, messageId) : me;
      const { messageId: again } = await (anew ? next : session).apply({
        ...{ type: "sendAgain", key, messageId },
      });
      await until(next.client, () => runOf(next, key, messageId)?.sentAgain);
      expect(persons(next, key).map(({ id }) => id)).toEqual([messageId, again]);
      expect(persons(next, key)[1]!.commandId).toContain(sendAgainPrefix(messageId));
    },
  );

  /** Refused by the engine, a press tries each counted id, then one of its own: none is left. */
  async function refusedOften(
    { me, session }: Awaited<ReturnType<typeof sent>>,
    press: Parameters<BridgeSession["apply"]>[0],
  ) {
    const command = me.client.command.bind(me.client);
    me.client.command = (kind, payload, outgoing) =>
      command(
        kind,
        kind === "message.send" ? { ...payload, files: [randomUUID()] } : payload,
        outgoing,
      );
    await expect(session.apply(press)).rejects.toThrow("That file is not in this task.");
    me.client.command = command;
  }

  it("#7148: pressed on two devices after the engine refused it often, it goes once, and both have that copy", async () => {
    const s = await sent([FAIL, ANSWER]);
    const { started, me, session, key, messageId } = s;
    const press = { type: "sendAgain", key, messageId } as const;
    await refusedOften(s, press);
    const other = await opened(started.address, key, messageId);
    const [here, there] = await Promise.all([session.apply(press), other.apply(press)]);
    expect(there).toEqual(here);
    for (const each of [me, other]) {
      await answered(each, key);
      expect(persons(each, key).map(({ id }) => id)).toEqual([messageId, here.messageId]);
      expect(each.client.state.transcripts[key]!.outbox).toEqual([]);
      expect(runOf(each, key, messageId)!.sentAgain).toBe(true);
    }
  });

  it.each([false, true])(
    "#7148: a message whose run never started, sent again from two devices, is one row, and neither press fails (refused often before: %s)",
    async (often) => {
      const s = await sent([ANSWER], false);
      const { started, me, session, key, messageId, turn } = s;
      const press = (each: Peer) => {
        const command = { type: "retryNotRun", key, runId: turn.id } as const;
        return { ...command, stamp: stamp(each.client) };
      };
      if (often) await refusedOften(s, press(me));
      const other = await opened(started.address, key, messageId);
      await Promise.all([session.apply(press(me)), other.apply(press(other))]);
      for (const each of [me, other]) {
        await answered(each, key);
        expect(persons(each, key).map(({ text }) => text)).toEqual(["Look at these"]);
        expect(each.client.state.transcripts[key]!.outbox).toEqual([]);
      }
    },
  );

  it("#7148: the engine gives back the copy an older app sent, and takes another only once that one is taken back", async () => {
    const HOLD: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
    const { me, key, messageId } = await sent([FAIL, HOLD, ANSWER]);
    const { client } = me;
    await client.command("message.send", { taskId: key, text: "Wait" });
    await until(client, () => client.record(key)?.turns.some((turn) => turn.status === "running"));
    const again = { taskId: key, text: "Look at these" };
    // An older app names nothing: its command's id alone says what it repeats.
    const old = (await client.commandOnce("message.send", again, sendAgainId(messageId))).made[0]!;
    const named = { ...again, again: messageId };
    expect((await client.command("message.send", named)).made).toEqual([old]);
    await client.command("queued.take-back", { messageId: old });
    const next = (await client.command("message.send", named)).made[0]!;
    expect(next).not.toBe(old);
    expect((await client.command("message.send", named)).made).toEqual([next]);
    await until(client, () => persons(me, key).some((each) => each.id === next));
    expect(persons(me, key).filter((each) => each.text === "Look at these")).toHaveLength(2);
  });

  it("#6310: a copy that fails too is offered again itself, and the first one isn't", async () => {
    const { started, me, session, key, messageId } = await sent([FAIL, FAIL, ANSWER]);
    const copy = (await session.apply({ type: "sendAgain", key, messageId })).messageId;
    await until(me.client, () => runOf(me, key, copy)?.state === "failed");
    me.client.stop();
    const next = await opened(started.address, key, copy);
    expect(runOf(next, key, messageId)!.sentAgain).toBe(true);
    expect(runOf(next, key, copy)!.sentAgain).toBeUndefined();
    const { messageId: last } = await next.apply({ type: "sendAgain", key, messageId: copy });
    await until(next.client, () => runOf(next, key, copy)?.sentAgain);
    expect(persons(next, key).map(({ id }) => id)).toEqual([messageId, copy, last]);
    await answered(next, key);
  });
});

describe("Send again on a run stopped before its bot had the message", () => {
  /** What a run waits for while a test holds it. */
  const PAUSED: ScriptStep[] = [{ type: "pause", ms: 1 }, ...ANSWER];

  /**
   * A message with a file and a link, stopped while the chat's first run still goes; `ends` lets
   * that one end. `given`: what the bot's program was given so far of the message.
   */
  async function stoppedEarly() {
    const held = Promise.withResolvers<void>();
    const { address, agent } = await engine([PAUSED, ANSWER, ANSWER], {
      agent: { clock: { sleep: () => held.promise } },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const store = new HostStore();
    const session = createEngineSession(me.client, { attachments: store });
    const other = (await session.apply({ type: "newTask", botId, label: "Bed notes" })).key;
    const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
    await session.apply({ type: "openSession", key });
    const first = await session.apply({
      ...{ type: "sendMessage", key, text: "Water the ferns", mode: "auto", attachmentIds: [] },
    });
    await until(me.client, () => agent.started.length === 1);
    const meta = { fileName: "notes.txt", mimeType: "text/plain" };
    const file = store.add(meta, NOTES.byteLength, () => NOTES.toString("base64")).id;
    const { messageId } = await session.apply({
      ...{ type: "sendMessage", key, text: "Look at these", mode: "queue", attachmentIds: [file] },
      linkKeys: [other],
    });
    const waits = await until(me.client, () => runOf(me, key, messageId));
    await session.apply({ type: "stopRun", key, runId: waits.id });
    await until(me.client, () => runOf(me, key, messageId)?.state === "stopped");
    const given = () => agent.started.filter(({ text }) => text.includes("Look at these"));
    const ends = () => held.resolve();
    return { address, me, session, key, other, first: first.messageId, messageId, given, ends };
  }
  /** Another device with the chat open, once it knows how that run ended. */
  async function device(address: string, key: string, messageId: string) {
    const it = await peer(address);
    await it.apply({ type: "openSession", key });
    await until(it.client, () => runOf(it, key, messageId)?.state === "stopped");
    return it;
  }

  it("#8692: is told apart from one the bot had, as it happens and read anew", async () => {
    const { address, me, session, key, first, messageId, given } = await stoppedEarly();
    const running = runOf(me, key, first)!;
    await session.apply({ type: "stopRun", key, runId: running.id });
    await until(me.client, () => runOf(me, key, first)?.state === "stopped");
    for (const each of [me, await device(address, key, messageId)]) {
      expect(runOf(each, key, messageId)).toMatchObject({ state: "stopped", notGiven: true });
      expect(runOf(each, key, first)).toMatchObject({ state: "stopped" });
      expect(runOf(each, key, first)).not.toHaveProperty("notGiven");
    }
    expect(given()).toEqual([]);
  });

  it("#8692: sends its words, file and link once, and isn't offered on the old run again", async () => {
    const { me, session, key, other, messageId, given, ends } = await stoppedEarly();
    const [held] = persons(me, key).at(-1)!.files;
    const { messageId: again } = await session.apply({ type: "sendAgain", key, messageId });
    expect(again).not.toBe(messageId);
    expect(frames(me, "file.put.begin")).toHaveLength(1);
    expect(frames(me, "message.send").at(-1)!.payload).toMatchObject({ files: [held!.id] });
    const copy = await until(me.client, () => persons(me, key).find(({ id }) => id === again));
    expect(copy).toMatchObject({ text: "Look at these", files: [{ name: "notes.txt" }] });
    expect(copy.links.map((link) => link.taskId)).toEqual([other]);
    await until(me.client, () => runOf(me, key, messageId)?.sentAgain);
    expect(await session.apply({ type: "sendAgain", key, messageId })).toEqual({
      messageId: again,
    });
    ends();
    await until(me.client, () => runOf(me, key, again)?.state === "completed");
    expect(given()).toHaveLength(1);
    expect(persons(me, key)).toHaveLength(3);
    expect(runOf(me, key, messageId)).toMatchObject({ notGiven: true, sentAgain: true });
  });

  it("#8692: pressed on two devices at the same time, it goes once and neither offers it again", async () => {
    const { address, me, session, key, messageId, given, ends } = await stoppedEarly();
    const there = await device(address, key, messageId);
    const press = { type: "sendAgain", key, messageId } as const;
    const [mine, theirs] = await Promise.all([session.apply(press), there.apply(press)]);
    expect(theirs).toEqual(mine);
    expect(frames(there, "message.send")).toHaveLength(1);
    ends();
    for (const each of [me, there]) {
      await until(each.client, () => runOf(each, key, mine.messageId)?.state === "completed");
      expect(runOf(each, key, messageId)?.sentAgain).toBe(true);
      expect(persons(each, key)).toHaveLength(3);
    }
    expect(given()).toHaveLength(1);
  });

  it.each([
    ["the turn limit stopped", { stopReason: "limit" }],
    ["a restart stopped", { failureKind: "engine-restarted" }],
    ["a restart didn't carry on", { recovery: { generation: 1, outcome: "not-resumed", at: 1 } }],
    ["failed", { status: "failed" }],
  ] as const)("#8692: one %s says so in its own words", async (_, more) => {
    const { me, key, messageId } = await stoppedEarly();
    const turn = me.client.record(key)!.turns.find((each) => each.messageId === messageId)!;
    expect(foldedRun(turn, [], [], null)).toHaveProperty("notGiven", true);
    expect(foldedRun({ ...turn, ...more }, [], [], null)).not.toHaveProperty("notGiven");
  });

  it("#8692: one whose engine doesn't say whether the bot had it is never said not to have", async () => {
    const { me, key, messageId } = await stoppedEarly();
    const turn = me.client.record(key)!.turns.find((each) => each.messageId === messageId)!;
    const { handed, ...silent } = turn;
    expect(handed).toBe(false);
    expect(foldedRun(silent as Turn, [], [], null)).not.toHaveProperty("notGiven");
  });

  it("#8692: one with a step or a card is never said not to have reached the bot", async () => {
    const { me, key, messageId } = await stoppedEarly();
    const turn = me.client.record(key)!.turns.find((each) => each.messageId === messageId)!;
    const of = { turnId: turn.id, taskId: key };
    const step: WorkItem = {
      ...{ id: "i1", ...of, title: "ls", detail: null, ordinal: 1 },
      kind: "command",
      status: "completed",
    };
    const card: AgentRequest = {
      ...{ id: "q1", ...of, prompt: "Which bed?", options: [], answer: null, createdAt: 1 },
      kind: "question",
      status: "skipped",
    };
    expect(foldedRun(turn, [], [], null)).toHaveProperty("notGiven", true);
    expect(foldedRun(turn, [step], [], null)).not.toHaveProperty("notGiven");
    expect(foldedRun(turn, [], [card], null)).not.toHaveProperty("notGiven");
  });

  it("#8692: one stopped early once more is offered itself, and the first one isn't", async () => {
    const { me, session, key, messageId, given, ends } = await stoppedEarly();
    const copy = (await session.apply({ type: "sendAgain", key, messageId })).messageId;
    const waits = await until(me.client, () => runOf(me, key, copy));
    await session.apply({ type: "stopRun", key, runId: waits.id });
    await until(me.client, () => runOf(me, key, copy)?.notGiven);
    expect(runOf(me, key, copy)).not.toHaveProperty("sentAgain");
    expect(runOf(me, key, messageId)?.sentAgain).toBe(true);
    const last = (await session.apply({ type: "sendAgain", key, messageId: copy })).messageId;
    ends();
    await until(me.client, () => runOf(me, key, last)?.state === "completed");
    expect(given()).toHaveLength(1);
  });
});

describe("Try again on a run given several messages", () => {
  /**
   * A chat whose first run was given "One", "Two" and "Three", and failed; its engine `older`, or as
   * one with a team marks the messages in `refused`, which would be refused at a plan's reset.
   */
  async function several(older = false, refused?: readonly string[]) {
    const held = Promise.withResolvers<void>();
    const { address, agent } = await engine([[{ type: "pause", ms: 1 }, ...FAIL], ANSWER], {
      agent: { clock: { sleep: () => held.promise }, capabilities: { canSteer: true } },
    });
    const me = await peer(address, {
      reshape(frame) {
        if (older && frame.t === "welcome") delete frame.sendsRunAgain;
        for (const list of [frame.events, frame.messages])
          for (const each of refused && Array.isArray(list) ? list : []) {
            const payload = each.payload ?? each;
            if (payload.role !== "person") continue;
            payload.from = { owner: true, you: true };
            if (refused!.includes(payload.text)) payload.notAtReset = true;
          }
      },
    });
    const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    const { messageId } = await send("One");
    await until(me.client, () => me.client.record(key)?.turns[0]?.canSteer);
    await send("Two");
    await send("Three");
    await vi.waitFor(() => expect(agent.steered).toEqual(["Two", "Three"]));
    held.resolve();
    await until(me.client, () => runOf(me, key, messageId)?.state === "failed");
    // What the chat shows of a message as it goes.
    const shown = vi.spyOn(me.client, "sending");
    return { address, agent, me, key, messageId, shown };
  }
  const ALL = "One\n\nTwo\n\nThree";

  it("#6185: says how many it sends, and sends them as one, in order, with one run", async () => {
    const { agent, me, key, messageId, shown } = await several();
    expect(runOf(me, key, messageId)).toMatchObject({ sendsAgain: 3 });
    const { messageId: copy } = await me.apply({ type: "sendAgain", key, messageId });
    await answered(me, key);
    expect(shown.mock.calls.at(-1)![1]).toMatchObject({ text: ALL });
    expect(persons(me, key).map(({ text }) => text)).toEqual(["One", "Two", "Three", ALL]);
    expect(persons(me, key).at(-1)!.id).toBe(copy);
    expect(agent.started.map((turn) => turn.text)).toEqual(["One", ALL]);
    expect(agent.steered).toHaveLength(2);
    expect(runOf(me, key, messageId)).toMatchObject({ sentAgain: true });
    expect(runOf(me, key, messageId)).not.toHaveProperty("sendsAgain");
  });

  it("#6185: pressed on two devices at once it makes one run, and neither offers it again", async () => {
    const { address, agent, me, key, messageId } = await several();
    const other = await opened(address, key, messageId);
    expect(runOf(other, key, messageId)!.sendsAgain).toBe(3);
    const press = (on: Peer) => on.apply({ type: "sendAgain", key, messageId });
    const [mine, theirs] = await Promise.all([press(me), press(other)]);
    expect(theirs).toEqual(mine);
    for (const each of [me, other]) {
      await until(each.client, () => runOf(each, key, messageId)?.sentAgain);
      expect(persons(each, key).map(({ text }) => text)).toEqual(["One", "Two", "Three", ALL]);
    }
    await answered(me, key);
    expect(agent.started).toHaveLength(2);
    // A device that opens the chat later knows it too.
    const later = await opened(address, key, messageId);
    expect(runOf(later, key, messageId)!.sentAgain).toBe(true);
    expect(await press(later)).toEqual(mine);
  });

  it.each([
    ["the first", ["One"], undefined, "One"],
    ["one said into it", ["Two"], 2, "One\n\nThree"],
    ["none", [], 3, ALL],
  ])(
    "#8812: the chat keeps the engine's mark on %s, and counts and shows only what is sent",
    async (_, refused, count, words) => {
      const { me, key, messageId, shown } = await several(false, refused);
      const items = me.client.state.transcripts[key]!.items.filter(({ role }) => role === "user");
      expect(items.map(({ notAtReset }) => notAtReset)).toEqual(
        ["One", "Two", "Three"].map((text) => refused.includes(text) || undefined),
      );
      expect(runOf(me, key, messageId)!.sendsAgain).toBe(count);
      await me.apply({ type: "sendAgain", key, messageId });
      expect(shown.mock.calls.at(-1)![1]).toMatchObject({ text: words });
    },
  );

  it("#6185: an older engine gets what it always got, and the chat shows the first message alone as it goes", async () => {
    const { me, key, messageId, shown } = await several(true);
    expect(me.client.state.connection.sendsRunAgain).toBe(false);
    await me.apply({ type: "sendAgain", key, messageId });
    expect(shown.mock.calls.at(-1)![1]).toMatchObject({ text: "One", attachments: [] });
    expect(frames(me, "message.send").at(-1)!.payload).toEqual({
      ...{ taskId: key, text: "One", again: messageId },
    });
  });

  it("#6185: gives the bot the files of each message, more than one is sent with, and again when that fails too", async () => {
    const held = Promise.withResolvers<void>();
    const { address, agent } = await engine([[{ type: "pause", ms: 1 }, ...FAIL], FAIL, ANSWER], {
      agent: { clock: { sleep: () => held.promise }, capabilities: { canSteer: true } },
    });
    const me = await peer(address);
    const store = new HostStore();
    const session = createEngineSession(me.client, { attachments: store });
    const { key } = await session.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await session.apply({ type: "openSession", key });
    const names = (text: string) => [1, 2, 3, 4, 5, 6].map((n) => `${text}${n}.txt`);
    const send = (text: string) => {
      const attachmentIds = names(text).map(
        (name) =>
          store.add({ fileName: name, mimeType: "text/plain" }, name.length, () =>
            Buffer.from(name).toString("base64"),
          ).id,
      );
      return session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds });
    };
    const { messageId } = await send("One");
    await until(me.client, () => me.client.record(key)?.turns[0]?.canSteer);
    await send("Two");
    await vi.waitFor(() => expect(agent.steered).toHaveLength(1));
    held.resolve();
    const failed = (n: number) =>
      until(me.client, () => me.client.record(key)?.turns[n]?.status === "failed");
    await failed(0);
    const { messageId: copy } = await session.apply({ type: "sendAgain", key, messageId });
    await failed(1);
    await session.apply({ type: "sendAgain", key, messageId: copy });
    await answered(me, key);
    const all = ["One", "Two"].flatMap(names);
    expect(agent.started).toHaveLength(3);
    for (const turn of agent.started.slice(1)) {
      expect(turn.files?.map(({ name }) => name)).toEqual(all);
      expect(turn.files?.map(({ path }) => readFileSync(path, "utf8"))).toEqual(all);
    }
    const item = me.client.state.transcripts[key]!.items.find((each) => each.messageId === copy)!;
    expect(item.attachments?.map(({ fileName }) => fileName)).toEqual(all);
  });
});

describe("#7395: a retry on the plan and computer shown", () => {
  const retryOn = { subscription: "codex", worksOn: null };
  it.each(["sendAgain", "retryNotRun"] as const)(
    "#7395: %s runs only on the plan and computer it names, and a refusal keeps the message and its file",
    async (type) => {
      const start = type === "sendAgain";
      const s = await sent([...(start ? [FAIL] : []), ANSWER], start);
      const there = await otherComputer(s.started, s.me);
      const of = start ? { messageId: s.messageId } : { runId: s.turn.id };
      const press = parseBridgeCommand({ type, key: s.key, ...of, retryOn });
      await there.move(s.botId);
      await expect(s.session.apply(press)).rejects.toThrow(/changed/);
      const tries = frames(s.me, "message.send").slice(1);
      expect(tries.length).toBeGreaterThan(0);
      for (const { payload } of tries) expect(payload).toMatchObject({ retryOn });
      expect(persons(s.me, s.key).map(({ id }) => id)).toEqual([s.messageId]);
      expect(frames(s.me, "message.delete")).toEqual([]);
      expect(there.agent.started).toEqual([]);
      await there.back(s.botId, "codex");
      await s.session.apply(press);
      await answered(s.me, s.key);
      expect(persons(s.me, s.key)).toHaveLength(start ? 2 : 1);
      expect(there.agent.started).toEqual([]);
    },
  );

  it("#7395: Send again for a first request runs only on the plan and computer it names", async () => {
    const s = await sent([FAIL, ANSWER]);
    const there = await otherComputer(s.started, s.me);
    const press = parseBridgeCommand({
      type: "sendSetupMessage",
      key: s.key,
      id: newSendId(),
      text: "Read my note",
      stamp: stamp(s.me.client),
      again: true,
      retryOn,
    });
    await there.move(s.botId);
    await expect(s.session.apply(press)).rejects.toThrow(/changed/);
    expect(frames(s.me, "message.send").at(-1)?.payload).toMatchObject({ retryOn });
    expect(persons(s.me, s.key).map(({ id }) => id)).toEqual([s.messageId]);
    expect(there.agent.started).toEqual([]);
  });

  it("#7395: an engine that doesn't check where a retry runs is sent none", async () => {
    const s = await sent([FAIL, ANSWER], true, true);
    await expect(
      s.session.apply({ type: "sendAgain", key: s.key, messageId: s.messageId, retryOn }),
    ).rejects.toThrow("Update the engine");
    expect(frames(s.me, "message.send")).toHaveLength(1);
    const command = { frame: { kind: "message.send", payload: { retryOn } } } as Parameters<
      typeof canRepeat
    >[0];
    expect(canRepeat(command, initialState.connection)).toBe(false);
    expect(canRepeat(command, { ...initialState.connection, retryTargets: true })).toBe(true);
  });
});

describe("#6507: a message sent again only as its failed run ran", () => {
  const CHANGED = /^This bot's setup changed since that run, so it wasn't tried again\./;
  const again = async (s: Awaited<ReturnType<typeof sent>>, type: "sendAgain" | "retryNotRun") => {
    const of = type === "sendAgain" ? { messageId: s.messageId } : { runId: s.turn.id };
    const command = parseBridgeCommand({ ...{ type, key: s.key, asRun: s.turn.id }, ...of });
    await s.session.apply(command);
  };

  it.each([
    ["sendAgain", true],
    ["retryNotRun", false],
  ] as const)(
    "#6507: %s says which run in every try, is refused whole once the bot has moved, and goes once when it is back",
    async (type, start) => {
      const s = await sent([...(start ? [FAIL] : []), ANSWER, ANSWER], start);
      expect(s.me.client.state.connection.sendsAsRun).toBe(true);
      const there = await otherComputer(s.started, s.me);
      await there.move(s.botId);
      await expect(again(s, type)).rejects.toThrow(CHANGED);
      const tries = frames(s.me, "message.send").slice(1);
      expect(tries.length).toBeGreaterThan(1);
      for (const { payload } of tries) expect(payload).toMatchObject({ asRun: s.turn.id });
      // The first one stays, never removed for a copy that didn't go.
      expect(frames(s.me, "message.delete")).toEqual([]);
      expect(persons(s.me, s.key).map(({ id }) => id)).toEqual([s.messageId]);
      expect(s.me.client.record(s.key)!.turns).toHaveLength(1);

      await there.back(s.botId, "codex");
      await Promise.all([again(s, type), again(s, type)]);
      await answered(s.me, s.key);
      expect(persons(s.me, s.key)).toHaveLength(start ? 2 : 1);
      expect(s.started.agent.started).toHaveLength(start ? 2 : 1);
      expect(there.agent.started).toEqual([]);
    },
  );

  it.each([
    ["sendAgain", true],
    ["retryNotRun", false],
  ] as const)(
    "#6507: %s asked to hold to its run sends nothing to an engine that would ignore that",
    async (type, start) => {
      const s = await sent([...(start ? [FAIL] : []), ANSWER], start, true);
      expect(s.me.client.state.connection.sendsAsRun).toBe(false);
      await expect(again(s, type)).rejects.toThrow("Update the engine to try this again.");
      expect(frames(s.me, "message.send")).toHaveLength(1);
      expect(frames(s.me, "message.delete")).toEqual([]);
      expect(s.me.client.state.transcripts[s.key]!.outbox).toEqual([]);
    },
  );

  it("#6507: one whose answer was lost isn't repeated to an older engine after a reconnect", () => {
    const { connection } = initialState;
    const of = (payload: object) =>
      ({ frame: { kind: "message.send", payload } }) as Parameters<typeof canRepeat>[0];
    expect(canRepeat(of({ asRun: "r1" }), { ...connection, sendsAsRun: true })).toBe(true);
    expect(canRepeat(of({ asRun: "r1" }), connection)).toBe(false);
    const quotes = [{ messageId: "m1" }];
    expect(canRepeat(of({ asRun: "r1", quotes }), { ...connection, replyQuotes: true })).toBe(
      false,
    );
    expect(canRepeat(of({}), connection)).toBe(true);
  });
});

describe("#5276: a message sent again when the plan resets", () => {
  const HOUR = 3_600_000;
  /** A chat whose last message answers an earlier one and stopped on a limit that resets in an hour. */
  async function stopped() {
    const resetsAt = new Date(1_000_000 + HOUR).toISOString();
    const failure = { kind: "usage_limit" as const, message: "Used up.", resetsAt };
    const out: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const e = await engine([ANSWER, out, ANSWER, ANSWER]);
    const me = await peer(e.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string, more = {}) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [], ...more });
    await send("Which beds?");
    await answered(me, key);
    const answer = me.client.record(key)!.messages.find((each) => each.role === "bot")!;
    await send("Water these", { replyToId: answer.id });
    const runs = () => me.client.state.transcripts[key]!.runs;
    const runId = (await until(me.client, () => runs().find((run) => run.state === "failed"))).id;
    return {
      ...e,
      me,
      botId,
      key,
      answer,
      send,
      runId,
      run: () => runs().find((r) => r.id === runId)!,
    };
  }

  it("#5276: waits, goes at the reset with the reply it was, and says so on the first", async () => {
    const { address, clock, me, key, runId, run, answer } = await stopped();
    expect(me.client.state.connection.sendsAtReset).toBe(true);
    const at = clock.now() + HOUR;
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    expect(run().atReset).toEqual({ at, state: "waiting" });
    expect(persons(me, key)).toHaveLength(2);
    clock.advance(HOUR);
    await until(me.client, () => run().atReset?.state === "sent" && persons(me, key).length === 3);
    expect(persons(me, key).at(-1)).toMatchObject({
      text: "Water these",
      replyTo: { messageId: answer.id },
    });
    // Read anew, as after the app was closed, it says the same.
    const again = await peer(address);
    await again.apply({ type: "openSession", key });
    const read = await until(again.client, () =>
      again.client.state.transcripts[key]?.runs.find((each) => each.id === runId),
    );
    expect(read.atReset).toEqual({ at, state: "sent" });
  });

  it("#9546: after the reset, an earlier stopped message goes again alone, and once, pressed on two devices", async () => {
    const resetsAt = new Date(1_000_000 + HOUR).toISOString();
    const failure = { kind: "usage_limit" as const, message: "Used up.", resetsAt };
    const out: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    // An hour on, its program starts anew, and with it this list: what it answers then is set below.
    const turns = [out, out];
    const { address, clock } = await engine(turns);
    const [me, other] = [await peer(address), await peer(address)];
    const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    for (const each of [me, other]) await each.apply({ type: "openSession", key });
    const failed = (of: typeof me) =>
      of.client.state.transcripts[key]?.runs.filter((run) => run.state === "failed").length;
    for (const [n, text] of ["Water the beds", "Then the pots"].entries()) {
      await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
      for (const each of [me, other]) await until(each.client, () => failed(each) === n + 1);
    }
    turns.fill(ANSWER);
    clock.advance(HOUR);
    const messageId = persons(me, key)[0]!.id;
    await Promise.all([me, other].map((each) => each.apply({ type: "sendAgain", key, messageId })));
    await answered(me, key);
    expect(persons(me, key).map(({ text }) => text)).toEqual([
      "Water the beds",
      "Then the pots",
      "Water the beds",
    ]);
  });

  it("#7387: goes late once the computer is awake again, once, and says when on every device", async () => {
    const { address, clock, me, key, runId, run } = await stopped();
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    const at = clock.now() + HOUR;
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    const there = () =>
      other.client.state.transcripts[key]?.runs.find((each) => each.id === runId)?.atReset;
    // Both devices have the scheduled message before sleep. Advancing the engine's
    // clock during the second device's handshake would expire its hello deadline.
    await until(other.client, () => there()?.state === "waiting");
    // Asleep for eight hours: the next time anything runs, the reset is long past.
    clock.advance(8 * HOUR);
    const sent = { at, state: "sent", triedAt: clock.now() };
    await until(me.client, () => run().atReset?.state === "sent" && persons(me, key).length === 3);
    expect(run().atReset).toEqual(sent);
    // The retry and the message it queued arrive in separate frames.
    await until(other.client, () => there()?.state === "sent" && persons(other, key).length >= 3);
    expect(there()).toEqual(sent);
    expect(persons(other, key)).toHaveLength(3);
    const again = await peer(address);
    await again.apply({ type: "openSession", key });
    const read = await until(again.client, () =>
      again.client.state.transcripts[key]?.runs.find((each) => each.id === runId),
    );
    expect(read.atReset).toEqual(sent);
    expect(persons(again, key)).toHaveLength(3);
  });

  it("#5276: Cancel and a message of the person's end the wait, and it can be asked for again", async () => {
    const { clock, me, key, runId, run, send } = await stopped();
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    await me.apply({ type: "sendAtReset", key, runId, cancel: true });
    await until(me.client, () => run().atReset === undefined);
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    await send("Never mind");
    await until(me.client, () => run().atReset === undefined);
    await until(me.client, () => persons(me, key).length === 3);
    clock.advance(HOUR);
    // Sent after that time, it would stand behind one that went at it.
    await send("Later");
    await until(me.client, () => persons(me, key).at(-1)!.text === "Later");
    expect(
      persons(me, key)
        .map(({ text }) => text)
        .slice(-2),
    ).toEqual(["Never mind", "Later"]);
    expect(persons(me, key)).toHaveLength(4);
  });

  it("#7448: a move to another plan ends the wait, says so, and nothing goes at the reset", async () => {
    const { clock, me, key, botId, runId, run, send } = await stopped();
    const { made } = await me.client.command("subscription.add", {
      ...{ agent: "codex", name: "Work" },
      home: realpathSync(tempDir("engine-client-codex-")),
    });
    const account = accountIdOf({ agent: "codex", id: made[0]! });
    await until(me.client, (state) => state.accounts.accounts.some(({ id }) => id === account));
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    // As the card's Move to sends it.
    await me.apply({
      ...{ type: "changeBotAccount", botId, account, provider: "codex", model: DEFAULT_MODEL },
      ...{ effort: null, stamp: stamp(me.client) },
    });
    await until(me.client, () => run().atReset?.state === "moved");
    clock.advance(HOUR);
    await send("Later");
    await until(me.client, () => persons(me, key).at(-1)!.text === "Later");
    const said = persons(me, key).map(({ text }) => text);
    expect(said).toEqual(["Which beds?", "Water these", "Later"]);
  });

  it("#5276: Try again keeps what the message was a reply to", async () => {
    const { me, key, answer } = await stopped();
    const messageId = persons(me, key).at(-1)!.id;
    await me.apply({ type: "sendAgain", key, messageId });
    await until(me.client, () => persons(me, key).length === 3);
    expect(persons(me, key).at(-1)).toMatchObject({ replyTo: { messageId: answer.id } });
  });
});

describe("#6472: a message to go again at the reset, for a bot at its weekly limit", () => {
  const HOUR = 3_600_000;
  const usage: ScriptStep = {
    type: "usage",
    ...{ of: "turn", count: { tokens: { read: 1500, reread: 0, written: 0 } } },
  };
  /** Ada past `tokens` a week; her message, sent once anyway, stopped on a plan that resets in an hour. */
  async function waiting(tokens: number | null) {
    const resetsAt = new Date(1_000_000 + HOUR).toISOString();
    const failure = { kind: "usage_limit" as const, message: "Used up.", resetsAt };
    const out: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const e = await engine([[...ANSWER, usage], out, ANSWER]);
    const me = await peer(e.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string, more = {}) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [], ...more });
    await send("Count the beds");
    await answered(me, key);
    const limit = (tokens: number | null) =>
      me.apply({
        ...{ type: "setBotWeekLimit", botId, stamp: stamp(me.client) },
        limit: tokens === null ? null : { tokens, pause: true, once: false },
      });
    if (tokens !== null) await limit(tokens);
    await send("Water these", { pastWeekLimit: true });
    const runs = () => me.client.state.transcripts[key]!.runs;
    const runId = (await until(me.client, () => runs().find((run) => run.state === "failed"))).id;
    const run = () => runs().find((each) => each.id === runId)!;
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    const { resetsAt: monday } = await me.apply({
      ...{ type: "readBotWeek", botId, stamp: stamp(me.client) },
    });
    return { ...e, me, key, runId, run, limit, monday, at: e.clock.now() + HOUR };
  }

  it("#6472: says that the limit stopped it and until when, as it happens and read anew, and Send once anyway sends one", async () => {
    const { address, clock, me, key, runId, run, monday, at } = await waiting(1000);
    clock.advance(HOUR);
    await until(me.client, () => run().atReset?.state === "not-sent");
    const stopped = { at, state: "not-sent", week: { tokens: 1000, resetsAt: monday } };
    expect(run().atReset).toEqual(stopped);
    expect(persons(me, key)).toHaveLength(2);
    const again = await peer(address);
    await again.apply({ type: "openSession", key });
    const read = await until(again.client, () =>
      again.client.state.transcripts[key]?.runs.find((each) => each.id === runId),
    );
    expect(read.atReset).toEqual(stopped);

    const messageId = persons(me, key).at(-1)!.id;
    await expect(me.apply({ type: "sendAgain", key, messageId })).rejects.toThrow("this week");
    await me.apply({ type: "sendAgain", key, messageId, pastWeekLimit: true });
    await until(me.client, () => persons(me, key).length === 3);
  });

  it("#6472: with no limit, or one raised in time, it goes at the reset", async () => {
    const [free, raised] = [await waiting(null), await waiting(1000)];
    await raised.limit(5000);
    for (const { clock, me, key, run, at } of [free, raised]) {
      clock.advance(HOUR);
      await until(me.client, () => persons(me, key).length === 3);
      await until(me.client, () => run().atReset?.state === "sent");
      expect(run().atReset).toEqual({ at, state: "sent" });
    }
  });

  it("#6472: an engine that doesn't say why leaves the reason out", async () => {
    const { me, key, runId } = await waiting(1000);
    const turn = me.client.record(key)!.turns.find((each) => each.id === runId)!;
    const cancelled = { ...turn.retry!, state: "cancelled", why: "not-runnable" } as const;
    const read = foldedRun({ ...turn, retry: cancelled }, [], [], null);
    expect(read.atReset).toEqual({ at: cancelled.at, state: "not-sent" });
  });
});

it("#5682: the brief a bot started its own task with is refused, as another bot's message is, and nothing goes", async () => {
  const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
  const record = me.client.record(key)!;
  const [first, ...rest] = record.messages;
  const { botId } = record.task!;
  const startedBy = { botId, taskId: "t1", depth: 1 };
  const theirs = [
    // As the engine stores a brief: in the person's place, with no command of a client's.
    {
      ...record,
      task: { ...record.task!, startedBy },
      messages: [{ ...first!, commandId: null }, ...rest],
    },
    { ...record, messages: [{ ...first!, fromBot: botId }, ...rest] },
  ];
  for (const held of theirs) {
    const reads = vi.spyOn(me.client, "record").mockReturnValue(held);
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow(
      NOT_TO_RETRY,
    );
    reads.mockRestore();
  }
  expect(frames(me, "message.send")).toHaveLength(1);
});

describe("a message whose turn never started, on the engine", () => {
  it("is sent again and its copy that never ran removed: the conversation keeps one row", async () => {
    const { me, session, key, messageId, turn } = await sent([ANSWER], false);
    await session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    await until(
      me.client,
      () => persons(me, key).length === 1 && persons(me, key)[0]!.id !== messageId,
    );
    expect(persons(me, key)[0]!.files.map((file) => file.name)).toEqual(["notes.txt"]);
    await answered(me, key);
  });

  it("never sends again when the removal after its copy didn't go", async () => {
    const { started, me, session, key, messageId, turn } = await sent([ANSWER], false);
    const command = me.client.command.bind(me.client);
    me.client.command = (kind, payload, outgoing) =>
      kind === "message.delete"
        ? Promise.reject(new OutcomeUnknownError())
        : command(kind, payload, outgoing);
    const press = () =>
      session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    // Each says first that the message went (#7254), as nothing else does.
    const said = `${SENT_AGAIN} Clawtrate couldn't confirm that the original was removed.`;
    await expect(press()).rejects.toThrow(said);
    await expect(press()).rejects.toThrow(said);
    expect(frames(me, "message.send")).toHaveLength(2);
    await until(me.client, () => persons(me, key).length === 2);
    expect(persons(me, key).map((each) => each.id)).toContain(messageId);

    // #6310: the app opened anew only tries the removal again.
    const next = await opened(started.address, key, messageId);
    await next.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(next.client) });
    expect(frames(next, "message.send")).toHaveLength(0);
    await until(next.client, () => persons(next, key).length === 1);
    expect(persons(next, key)[0]!.id).not.toBe(messageId);
  });

  it.each(["failed", "It isn't known whether this was done. Check before you try again."])(
    "#7254: the original is still listed after an uncertain removal (%s), so the retry says what went",
    async (reason) => {
      const { me, session, key, messageId, turn } = await sent([ANSWER], false);
      const command = me.client.command.bind(me.client);
      me.client.command = (kind, payload, outgoing) =>
        kind === "message.delete"
          ? Promise.reject(new EngineRefusal(reason))
          : command(kind, payload, outgoing);
      await expect(
        session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) }),
      ).rejects.toThrow(`${SENT_AGAIN} Clawtrate couldn't confirm that the original was removed.`);
      await until(me.client, () => persons(me, key).length === 2);
      expect(persons(me, key).map((each) => each.id)).toContain(messageId);
    },
  );

  it.each([
    ["the answer was lost", new OutcomeUnknownError()],
    ["the engine failed after it", new EngineRefusal("failed")],
    [
      "the engine can't tell",
      new EngineRefusal("It isn't known whether this was done. Check before you try again."),
    ],
  ])("#7254: a removal that was done, though %s, is never said to have failed", async (_, lost) => {
    const { me, session, key, messageId, turn } = await sent([ANSWER], false);
    const command = me.client.command.bind(me.client);
    me.client.command = async (kind, payload, outgoing) => {
      const done = await command(kind, payload, outgoing);
      if (kind === "message.delete") {
        // The record can confirm the removal even when the command's reply is a refusal.
        await until(
          me.client,
          () =>
            persons(me, key).some((each) => each.id !== messageId) &&
            persons(me, key).every((each) => each.id !== messageId),
        );
        throw lost;
      }
      return done;
    };
    const retry = session.apply({
      type: "retryNotRun",
      key,
      runId: turn.id,
      stamp: stamp(me.client),
    });
    if (lost instanceof EngineRefusal) await expect(retry).resolves.toBeUndefined();
    else
      await expect(retry).rejects.toThrow(
        `${SENT_AGAIN} Clawtrate couldn't confirm that the original was removed.`,
      );
    // The original is gone, and its copy alone is there.
    await until(me.client, () => persons(me, key).length === 1);
    expect(persons(me, key)[0]!.id).not.toBe(messageId);
  });

  it("#5899: closing its card keeps the message, its link and its file, also after a restart", async () => {
    const { started, me, session, key, other, messageId, turn } = await sent([ANSWER], false);
    await session.apply({ type: "dismissNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    expect(frames(me, "message.delete")).toHaveLength(0);
    await started.close();

    const { address } = await engine([ANSWER], { home: started.home });
    const next = await peer(address);
    await next.apply({ type: "openSession", key });
    const [kept] = await until(next.client, () => {
      const found = persons(next, key);
      return found.length > 0 && found;
    });
    expect(kept).toMatchObject({ id: messageId, text: "Look at these" });
    expect(kept!.links.map((link) => link.taskId)).toEqual([other]);
    const [file] = kept!.files;
    const bytes = await readWhole(next.client, key, file!.id, file!.size);
    expect(Buffer.from(bytes!)).toEqual(NOTES);
    // Try again still sends it.
    await next.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(next.client) });
    await answered(next, key);
  });

  it("keeps both rows, in the engine's words, when the engine says its program had it", async () => {
    const { me, session, key, turn } = await sent([FAIL, ANSWER]);
    await expect(
      session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) }),
    ).rejects.toThrow(
      `${SENT_AGAIN} The original couldn't be removed. The bot has already read this message.`,
    );
    await until(me.client, () => persons(me, key).length === 2);
    await answered(me, key);
  });

  it("sends nothing for a write held to an earlier engine", async () => {
    const { me, session, key, turn } = await sent([ANSWER], false);
    const earlier = { ...stamp(me.client), gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100" };
    // As the card sends it, through the bridge's check of a command.
    const command = parseBridgeCommand({
      type: "retryNotRun",
      key,
      runId: turn.id,
      stamp: earlier,
    });
    await expect(session.apply(command)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(frames(me, "message.send")).toHaveLength(1);
    expect(frames(me, "message.delete")).toHaveLength(0);
    expect(frames(me, "file.put.begin")).toHaveLength(1);
  });
});

describe("#5961: a message sent again, and the routine that could be made from it", () => {
  const item = (me: Peer, key: string, id: string) =>
    until(me.client, (state) =>
      state.transcripts[key]?.items.find((each) => each.messageId === id),
    );
  const failed = (me: Peer, key: string, id: string) =>
    until(me.client, () =>
      me.client
        .record(key)
        ?.turns.some((each) => each.messageId === id && each.status === "failed"),
    );
  /** A new chat whose first message is these words, on an engine whose turns play `turns`. */
  async function chat(turns: ScriptStep[][], text = "Water the garden") {
    const started = await engine(turns, { look: SIGNED_IN });
    const me = await peer(started.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text, label: null });
    const { id } = await until(me.client, () => persons(me, key)[0]);
    return { ...started, me, key, id };
  }
  /** One where a question of a run that is over was answered: the answer starts a run of its own. */
  async function answeredChat(turns: ScriptStep[][]) {
    const ASK: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
    const made = await chat([ASK, ...turns]);
    const { me, key } = made;
    const question = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
    await me.apply({ type: "stopRun", key, runId: me.client.record(key)!.turns[0]!.id });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "stopped");
    await me.apply({
      ...({ type: "answerQuestion", key, questionId: question.id } as const),
      answers: { answer: ["The north one"] },
    });
    const { id: first } = await until(me.client, () => persons(me, key)[1]);
    await failed(me, key, first);
    expect((await item(me, key, first)).answers).toBeDefined();
    return { ...made, first };
  }
  /** Sent as an app from before it named the message it repeats sends it, under the id `id`. */
  const unnamed = async (me: Peer, key: string, id: string, text: string) => {
    const { made } = await me.client.commandOnce("message.send", { taskId: key, text }, id);
    return made[0]!;
  };

  it("#5961: a copy of an instruction still offers it, also once the first one is removed", async () => {
    const { me, key, id } = await chat([FAIL, ANSWER]);
    const { messageId: again } = await me.apply({ type: "sendAgain", key, messageId: id });
    await answered(me, key);
    expect(routineWords(await item(me, key, again), true)).toBe("Water the garden");

    // One whose run never started goes as its copy is sent.
    const never = await sent([ANSWER], false);
    const { session, turn } = never;
    await session.apply({
      ...({ type: "retryNotRun", key: never.key, runId: turn.id } as const),
      stamp: stamp(never.me.client),
    });
    await answered(never.me, never.key);
    const [copy, ...more] = persons(never.me, never.key);
    expect(more).toEqual([]);
    expect(copy!.id).not.toBe(never.messageId);
    expect((await item(never.me, never.key, copy!.id)).directInstruction).toBe(true);
  });

  it("#5961: a copy of an answer offers none, nor does a copy of that one, on any device, and nothing of it outlives the chat", async () => {
    const { address, home, close, me, key, first } = await answeredChat([FAIL, FAIL, ANSWER]);
    const { messageId: second } = await me.apply({ type: "sendAgain", key, messageId: first });
    await failed(me, key, second);
    const { messageId: third } = await me.apply({ type: "sendAgain", key, messageId: second });
    await answered(me, key);
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    for (const device of [me, other]) {
      for (const id of [first, second, third])
        expect(routineWords(await item(device, key, id), true)).toBeNull();
      const asked = await item(device, key, persons(me, key)[0]!.id);
      expect(routineWords(asked, true)).toBe("Water the garden");
    }
    // Nothing of the copies is left once the chat is deleted.
    await me.client.command("task.delete", { taskId: key });
    me.client.stop();
    other.client.stop();
    await close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    expect(db.prepare("SELECT key FROM meta WHERE key LIKE '%again%'").all()).toEqual([]);
    db.close();
  });

  it.each([
    ["counted", (id: string) => sendAgainId(id, 1)],
    ["its own", (id: string) => sendAgainId(id)],
    ["any message's", () => newSendId()],
  ])(
    "#5961: a copy of an answer sent by an app that names nothing offers none, its id %s",
    async (_, idOf) => {
      const { me, key, first } = await answeredChat([FAIL, FAIL, ANSWER]);
      // An app sends the very words of the message again.
      const { text } = persons(me, key).find((each) => each.id === first)!;
      const second = await unnamed(me, key, idOf(first), text);
      await failed(me, key, second);
      const third = await unnamed(me, key, idOf(second), text);
      await answered(me, key);
      for (const id of [second, third])
        expect(routineWords(await item(me, key, id), true)).toBeNull();
      // Of the instruction before it, it does.
      const plain = await unnamed(me, key, idOf(persons(me, key)[0]!.id), "Water the garden");
      expect(routineWords(await item(me, key, plain), true)).toBe("Water the garden");
    },
  );

  it("#5961: a copy whose first message isn't there to tell offers none", async () => {
    const { me, key } = await chat([ANSWER, ANSWER, ANSWER]);
    await answered(me, key);
    const gone = await unnamed(me, key, sendAgainId("gone", 1), "The north one");
    expect(routineWords(await item(me, key, gone), true)).toBeNull();
    const { made } = await me.client.command("message.send", {
      ...{ taskId: key, text: "The north one", again: "gone" },
    });
    expect(routineWords(await item(me, key, made[0]!), true)).toBeNull();
  });

  it("#5961: a copy of an answer the engine kept nothing more of is told from the whole chat", async () => {
    const { home, close, me, key, first } = await answeredChat([FAIL, ANSWER]);
    const { messageId: second } = await me.apply({ type: "sendAgain", key, messageId: first });
    await answered(me, key);
    me.client.stop();
    await close();
    // As an engine that keeps which message was sent again, and not what that one was.
    const db = new DatabaseSync(join(home, "record.sqlite"));
    expect(db.prepare("DELETE FROM meta WHERE key LIKE 'again-instruction:%'").run().changes).toBe(
      1,
    );
    db.close();
    const { address } = await engine([], { home, look: SIGNED_IN });
    const next = await peer(address);
    await next.apply({ type: "openSession", key });
    expect(routineWords(await item(next, key, second), true)).toBeNull();
  });

  it("#5961: the files of a message are named by their ids, one whose bytes are gone as missing", async () => {
    const { me, session, key, messageId, started } = await sent([FAIL]);
    const asked = {
      ...({ type: "readMessageFiles", key, messageId } as const),
      stamp: stamp(me.client),
    };
    expect(parseBridgeCommand({ ...asked, more: 1 })).toEqual(asked);
    const [held] = persons(me, key)[0]!.files;
    const file = { id: held!.id, name: "notes.txt", type: "text/plain", size: NOTES.length };
    expect(await session.apply(asked)).toEqual([file]);
    await expect(session.apply({ ...asked, messageId: "none" })).rejects.toThrow("no longer");
    rmSync(join(started.home, "files", createHash("sha256").update(NOTES).digest("hex")));
    expect(await session.apply(asked)).toEqual([{ ...file, lost: true }]);
  });
});
