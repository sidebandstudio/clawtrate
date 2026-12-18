// A call through the session, against a real engine in this process with a scripted agent (#3340):
// each of the five commands sends the engine's own command and nothing else, and what it did comes
// back into the task's state, also for a second viewer and after the connection comes back. An
// engine whose welcome doesn't say it keeps calls is sent nothing of one. No speech is heard or made.
import { callSubjectFloor } from "@clawtrate/engine/wire";
import type { ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const REPLY = "Two meetings today, at ten and at three.";

/** A bot's open task "Plan", on an engine whose agent says `REPLY` to each turn. */
async function setUp(options: Parameters<typeof peer>[1] = {}) {
  const say = [{ type: "say" as const, pieces: [REPLY] }];
  const { address } = await engine([say, say, say, say]);
  const me = await peer(address, options);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return { me, key, address };
}

const transcript = (state: ClawtrateState, key: string) => state.transcripts[key];
const callOf = (state: ClawtrateState, key: string, id: string) =>
  transcript(state, key)?.calls?.find((each) => each.id === id);

/** The commands this client sent the engine, in order. */
const commands = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command")
    .map((frame) => ({ kind: frame.kind, payload: frame.payload }));

describe("#3340: a call through the session on an engine that keeps calls", () => {
  it("#3340: starts, is said in, keeps what was heard, ends and is rated, each by the engine's own command", async () => {
    const { me, key } = await setUp();
    expect(me.client.state.connection.calls).toBe(true);
    const before = commands(me).length;

    const { callId } = await me.apply({ type: "startCall", key, voice: "Ava", pace: 1.25 });
    const on = await until(me.client, (state) => callOf(state, key, callId));
    expect(on).toMatchObject({ ended: null, voice: "Ava", pace: 1.25, speech: "local" });

    const { messageId } = await me.apply({
      type: "sendSpoken",
      key,
      callId,
      text: "What's on today?",
    });
    const reply = await until(me.client, (state) =>
      transcript(state, key)?.items.find(
        (each) => each.role === "assistant" && each.callId === callId,
      ),
    );
    const said = transcript(me.client.state, key)!.items.find((each) => each.id === messageId);
    expect(said).toMatchObject({ role: "user", callId });
    // Until it is named, a call is called by its first words, worked out where it is shown.
    expect(callOf(me.client.state, key, callId)?.subject).toBeNull();
    expect(callSubjectFloor("What's on today?")).toBe("What's on today?");

    await me.apply({ type: "heard", key, callId, messageId: reply.messageId!, upTo: 9 });
    await until(me.client, (state) =>
      transcript(state, key)?.items.find((each) => each.id === reply.id && each.heardUpTo === 9),
    );

    await me.apply({ type: "endCall", key, callId, incomplete: true });
    const ended = await until(me.client, (state) => {
      const call = callOf(state, key, callId);
      return call?.ended === "hung-up" && call;
    });
    expect(ended.incomplete).toBe(true);

    await me.apply({ type: "callFeedback", key, callId, feedback: "good" });
    await until(me.client, (state) => callOf(state, key, callId)?.feedback === "good");
    await me.apply({ type: "callFeedback", key, callId, feedback: null });
    await until(me.client, (state) => callOf(state, key, callId)?.feedback === null);

    const sent = commands(me).slice(before);
    expect(sent.map((each) => each.kind)).toEqual([
      "call.start",
      "message.send",
      "call.heard",
      "call.end",
      "call.feedback",
      "call.feedback",
    ]);
    expect(sent.map((each) => each.payload)).toEqual([
      { taskId: key, speech: "local", voice: "Ava", pace: 1.25 },
      { taskId: key, text: "What's on today?", call: { id: callId } },
      { callId, messageId: reply.messageId, upTo: 9 },
      { callId, incomplete: true },
      { callId, feedback: "good" },
      { callId, feedback: null },
    ]);
  });

  it("#3340: shows a spoken message in its call while it goes, and the engine's own after", async () => {
    const { me, key } = await setUp();
    const { callId } = await me.apply({ type: "startCall", key });
    me.hold.when = (frame) => frame.t === "result";
    const sending = me.apply({ type: "sendSpoken", key, callId, text: "Still there?" });
    const row = await until(me.client, (state) =>
      transcript(state, key)?.outbox.find((each) => each.text === "Still there?"),
    );
    expect(row).toMatchObject({ callId, onItsWay: true });
    me.hold.when = null;
    for (const held of me.hold.frames.splice(0)) held.deliver();
    const { messageId } = await sending;
    const item = await until(me.client, (state) =>
      transcript(state, key)?.items.find((each) => each.id === messageId),
    );
    expect(item.callId).toBe(callId);
  });

  it("#3340: holds the task's calls for a second viewer from its snapshot, and after the connection comes back", async () => {
    const { me, key, address } = await setUp();
    const { callId } = await me.apply({ type: "startCall", key });
    await me.apply({ type: "sendSpoken", key, callId, text: "Hello" });
    await until(me.client, (state) =>
      transcript(state, key)?.items.some((each) => each.role === "assistant" && each.callId),
    );

    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    const seen = await until(other.client, (state) => {
      const shown = transcript(state, key);
      return shown?.calls?.length === 1 && shown;
    });
    expect(seen.calls?.[0]).toMatchObject({ id: callId, ended: null });
    expect(seen.items.filter((each) => each.callId === callId).map((each) => each.role)).toEqual([
      "user",
      "assistant",
    ]);

    // The connection drops; the call is ended from the other viewer meanwhile.
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await other.apply({ type: "endCall", key, callId });
    me.clock.advance(RETRY_FIRST_MS);
    const back = await until(me.client, (state) => {
      const call = callOf(state, key, callId);
      return state.connection.status === "connected" && call?.ended === "hung-up" && call;
    });
    expect(back.id).toBe(callId);
    expect(
      transcript(me.client.state, key)!.items.filter((each) => each.callId === callId),
    ).toHaveLength(2);
  });
});

describe("#3340: an engine whose welcome doesn't say it keeps calls", () => {
  /** As an engine from before calls sends them: no `calls` in its welcome or its snapshots. */
  const older = (frame: Record<string, unknown>) => {
    if (frame.t === "welcome" || frame.t === "task.snapshot") delete frame.calls;
  };

  it("#3340: answers each call command NotAvailable, sends it nothing, and the task holds no calls", async () => {
    const { me, key } = await setUp({ reshape: older });
    expect(me.client.state.connection.calls).toBe(false);
    const before = me.sockets.flatMap((socket) => socket.sent).length;

    const refused = await Promise.allSettled([
      me.apply({ type: "startCall", key }),
      me.apply({ type: "endCall", key, callId: "call-1" }),
      me.apply({ type: "sendSpoken", key, callId: "call-1", text: "Hello" }),
      me.apply({ type: "heard", key, callId: "call-1", messageId: "m", upTo: 1 }),
      me.apply({ type: "callFeedback", key, callId: "call-1", feedback: "bad" }),
    ]);

    for (const each of refused) {
      expect(each.status).toBe("rejected");
      expect((each as PromiseRejectedResult).reason).toBeInstanceOf(NotAvailable);
    }
    expect(me.sockets.flatMap((socket) => socket.sent).slice(before)).toEqual([]);
    const shown = transcript(me.client.state, key)!;
    expect(shown.calls).toBeUndefined();
    expect(shown.outbox).toEqual([]);
  });
});
