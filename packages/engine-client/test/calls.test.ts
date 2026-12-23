// A call through the session, against a real engine in this process with a scripted agent (#3340):
// each of the five commands sends the engine's own command and nothing else, and what it did comes
// back into the task's state, also for a second viewer and after the connection comes back. An
// engine whose welcome doesn't say it takes calls is sent no start. No speech is heard or made.
import type { Socket } from "node:net";
import { callSubjectFloor, callSettleIdOf, isCallStartId } from "@clawtrate/engine/wire";
import type { ClawtrateState } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const REPLY = "Two meetings today, at ten and at three.";

/** A bot's open task "Plan", on an engine whose agent says `REPLY` to each turn. */
async function setUp(options: Parameters<typeof peer>[1] = {}) {
  const say = [{ type: "say" as const, pieces: [REPLY] }];
  const { address, clock } = await engine([say, say, say, say]);
  const me = await peer(address, options);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return { me, key, address, clock };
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

describe("#3340: an engine whose welcome doesn't say it takes calls", () => {
  /** As an engine from before calls sends them: no `calls` in its welcome or its snapshots. */
  const older = (frame: Record<string, unknown>) => {
    if (frame.t === "welcome" || frame.t === "task.snapshot") delete frame.calls;
  };

  it("#3340: answers a start and spoken words NotAvailable, sends it nothing, and the task holds no calls", async () => {
    const { me, key } = await setUp({ reshape: older });
    expect(me.client.state.connection.calls).toBe(false);
    const before = me.sockets.flatMap((socket) => socket.sent).length;

    const refused = await Promise.allSettled([
      me.apply({ type: "startCall", key }),
      me.apply({ type: "sendSpoken", key, callId: "call-1", text: "Hello" }),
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

  it("#4658: once calls are off, hangs up the call that was on, keeps and rates it, and starts no other", async () => {
    let off = false;
    const { me, key, address } = await setUp({
      reconnect: false,
      reshape(frame) {
        if (off && frame.t === "welcome") delete frame.calls;
      },
    });
    const { callId } = await me.apply({ type: "startCall", key });
    me.client.suspend();
    off = true;
    await me.client.connect({ url: address });
    await until(me.client, (state) => callOf(state, key, callId)?.ended === "hung-up");
    expect(me.client.state.connection.calls).toBe(false);
    await me.apply({ type: "callFeedback", key, callId, feedback: "good" });
    await until(me.client, (state) => callOf(state, key, callId)?.feedback === "good");
    await expect(me.apply({ type: "startCall", key })).rejects.toBeInstanceOf(NotAvailable);
    expect(commands(me).filter(({ kind }) => kind === "call.start")).toHaveLength(1);
  });
});

for (const { route, initial, dispose, events, saw } of [
  { route: "short event catch-up", events: true, dispose: true },
  { route: "first snapshot with the viewer kept", initial: true, dispose: false },
  { route: "first snapshot with the viewer gone", initial: true, dispose: true },
  { route: "long catch-up after seeing the start", saw: true, dispose: true },
  { route: "long catch-up without seeing the start", dispose: true },
]) {
  it(`#3535: a lost start answer releases exactly its call after a ${route}`, async () => {
    const frames: string[] = [];
    const { me, key, address } = await setUp({
      reconnect: false,
      reshape(frame) {
        if (frame.t === "task.snapshot" || frame.t === "task.events") frames.push(frame.t);
      },
    });
    const watch = await peer(address);
    await watch.apply({ type: "openSession", key });
    await until(watch.client, (state) => transcript(state, key)?.status === "ready");
    me.hold.when = ({ t }) =>
      t === "result" ||
      (!saw && t === "task.events") ||
      (initial === true && t === "task.snapshot");
    if (initial) {
      await me.apply({ type: "closeSession", key });
      await me.apply({ type: "openSession", key });
      expect(transcript(me.client.state, key)?.status).toBe("loading");
    }
    const starting = me.apply({ type: "startCall", key });
    const live = await until(watch.client, (state) => transcript(state, key)?.calls?.[0]);
    expect(live.ended).toBeNull();
    if (saw) await until(me.client, (state) => callOf(state, key, live.id));
    me.client.suspend();
    await expect(starting).rejects.toThrow();
    if (dispose) me.session.dispose();
    expect(commands(me).some((c) => c.kind === "call.end")).toBe(false);
    // Beyond the engine's 128-event catch-up limit, even a loaded task gets a snapshot.
    if (!initial && !events) {
      for (let i = 0; i < 129; i++)
        await watch.client.command("task.rename", { taskId: key, title: `Plan ${i}` });
    }
    me.hold.when = null;
    frames.length = 0;
    await me.client.connect({ url: address });
    await until(
      me.client,
      (state) =>
        state.connection.status === "connected" &&
        (dispose ? !transcript(state, key) : transcript(state, key)?.status === "ready"),
    );
    expect(frames[0]).toBe(events ? "task.events" : "task.snapshot");
    await expect.poll(() => callOf(watch.client.state, key, live.id)?.ended).toBe("hung-up");
    expect(commands(me).filter((c) => c.kind === "call.end")).toEqual([
      { kind: "call.end", payload: { callId: live.id } },
    ]);
    const sent = me.sockets.flatMap((socket) => socket.sent);
    const starts = sent.filter((frame) => frame.kind === "call.start");
    expect(starts).toHaveLength(1);
    expect(
      sent.filter((frame) => frame.kind === "call.settle").map((frame) => frame.payload),
    ).toEqual(events ? [] : [{ commandId: starts[0]!.id }]);
    const taskId = initial
      ? (
          await watch.client.command("task.create", {
            botId: watch.client.state.bots[0]!.id,
            title: "Tomorrow",
          })
        ).made[0]!
      : key;
    expect(
      (await watch.client.command("call.start", { taskId, speech: "local" })).made,
    ).toHaveLength(1);
  }, 15_000);
}

it("#3535: disposing a viewer with a refused start cannot end the other viewer's call", async () => {
  const { me, key, address } = await setUp();
  const { callId } = await me.apply({ type: "startCall", key });
  const other = await peer(address);
  await other.apply({ type: "openSession", key });
  await until(other.client, (state) => callOf(state, key, callId));
  await expect(other.apply({ type: "startCall", key })).rejects.toThrow();
  other.session.dispose();
  expect(commands(other).some((c) => c.kind === "call.end")).toBe(false);
  expect(callOf(me.client.state, key, callId)?.ended).toBeNull();
});

for (const older of [false, true]) {
  it(`#3535: a lost refusal beside another viewer's call leaves it alone when the engine ${older ? "does not know settle" : "answers the settle"}`, async () => {
    const { me, key, address } = await setUp();
    const { callId } = await me.apply({ type: "startCall", key });
    const other = await peer(address, {
      reconnect: false,
      reshape(frame) {
        if (older && frame.t === "result" && String(frame.id).startsWith("call-settle:"))
          Object.assign(frame, { ok: false, reason: "unknown command" });
      },
    });
    await other.apply({ type: "openSession", key });
    await until(other.client, (state) => callOf(state, key, callId));
    const answer = Promise.withResolvers<void>();
    other.hold.when = ({ t }) => t === "result";
    other.hold.onHeld = answer.resolve;
    const start = other.apply({ type: "startCall", key });
    await answer.promise;
    expect(other.hold.frames[0]!.frame.ok).toBe(false);
    other.client.suspend();
    await expect(start).rejects.toThrow();
    other.session.dispose();
    other.hold.when = null;
    await other.client.connect({ url: address });
    await until(
      other.client,
      (state) => state.connection.status === "connected" && !transcript(state, key),
    );
    expect(commands(other).map(({ kind }) => kind)).toEqual(["call.start", "call.settle"]);
    expect(callOf(me.client.state, key, callId)?.ended).toBeNull();
  });
}

it("#3535: reattaching to another engine sends it nothing about the old call", async () => {
  const { me, key } = await setUp({ reconnect: false });
  const other = await engine([]);
  await me.apply({ type: "startCall", key });
  me.client.suspend();
  await me.client.connect({ url: other.address });
  await until(me.client, (state) => state.connection.status === "connected");
  me.session.dispose();
  expect(me.sockets.at(-1)!.sent.filter((frame) => frame.t === "command")).toEqual([]);
});

it("#3535: a closed task releases its delayed start without granting the page access again", async () => {
  const { me, key, address } = await setUp();
  const other = await peer(address);
  await other.apply({ type: "openSession", key });
  const answer = Promise.withResolvers<void>();
  me.hold.when = (frame) => frame.t === "result";
  me.hold.onHeld = answer.resolve;
  const start = me.apply({ type: "startCall", key });
  await answer.promise;
  await me.apply({ type: "closeSession", key });
  me.hold.when = null;
  for (const held of me.hold.frames.splice(0)) held.deliver();
  const { callId } = await start;
  await expect(me.apply({ type: "endCall", key, callId })).rejects.toThrow(
    "That task isn't open in this view.",
  );
  await until(other.client, (state) => callOf(state, key, callId)?.ended === "hung-up");
  expect(commands(me).filter((c) => c.kind === "call.end")).toHaveLength(1);
});

it("#3535: a start which never arrives releases its follow, listener and viewer once settled", async () => {
  let block = true;
  const { me, key, address } = await setUp({
    reconnect: false,
    withhold: (frame) => block && frame.kind === "call.start",
  });
  const subscribe = me.client.store.subscribe;
  const stopped = vi.fn();
  vi.spyOn(me.client.store, "subscribe").mockImplementationOnce((listener) => {
    const stop = subscribe(listener);
    return () => {
      stop();
      stopped();
    };
  });
  const start = me.apply({ type: "startCall", key });
  await expect.poll(() => commands(me).at(-1)?.kind).toBe("call.start");
  me.client.suspend();
  await expect(start).rejects.toThrow();
  await me.apply({ type: "closeSession", key });
  expect(stopped).not.toHaveBeenCalled();
  block = false;
  await me.client.connect({ url: address });
  await until(
    me.client,
    (state) => state.connection.status === "connected" && !transcript(state, key),
  );
  expect(stopped).toHaveBeenCalledOnce();
  expect(
    me.sockets
      .at(-1)!
      .sent.filter((frame) => frame.t === "command")
      .map((frame) => frame.kind),
  ).toEqual(["call.settle"]);
  await me.apply({ type: "openSession", key });
  expect(await me.apply({ type: "startCall", key })).toHaveProperty("callId");
});

it("#3535: losing a settle answer retries just that settle before releasing the accepted call", async () => {
  const { me, key, address } = await setUp({ reconnect: false });
  const watch = await peer(address);
  await watch.apply({ type: "openSession", key });
  await me.apply({ type: "closeSession", key });
  me.hold.when = ({ t }) => t === "task.snapshot" || t === "task.events" || t === "result";
  await me.apply({ type: "openSession", key });
  const start = me.apply({ type: "startCall", key });
  const live = await until(watch.client, (state) => transcript(state, key)?.calls?.[0]);
  me.client.suspend();
  await expect(start).rejects.toThrow();
  me.session.dispose();
  const held = Promise.withResolvers<void>();
  me.hold.when = ({ t }) => t === "result";
  me.hold.onHeld = held.resolve;
  await me.client.connect({ url: address });
  await held.promise;
  expect(me.client.state.transcripts[key]).toBeDefined();
  me.client.suspend();
  me.hold.when = null;
  await me.client.connect({ url: address });
  await until(
    me.client,
    (state) => state.connection.status === "connected" && !transcript(state, key),
  );
  await until(watch.client, (state) => callOf(state, key, live.id)?.ended === "hung-up");
  const sent = me.sockets.flatMap((socket) => socket.sent);
  const starts = sent.filter((frame) => frame.kind === "call.start");
  expect(starts).toHaveLength(1);
  const commandId = String(starts[0]!.id);
  expect(isCallStartId(commandId)).toBe(true);
  const settle = { id: callSettleIdOf(commandId), payload: { commandId } };
  expect(sent.filter((frame) => frame.kind === "call.settle")).toMatchObject([settle, settle]);
  expect(sent.filter((frame) => frame.kind === "call.end")).toHaveLength(1);
});

for (const drop of ["suspend", "silence"]) {
  for (const dispose of [false, true]) {
    it(`#3535: a buffered start cannot land after ${drop} with the viewer ${dispose ? "gone" : "open"}`, async () => {
      const { me, key, address, clock } = await setUp({ reconnect: true, liveness: true });
      const other = (
        await me.client.command("task.create", {
          botId: me.client.state.bots[0]!.id,
          title: "Tomorrow",
        })
      ).made[0]!;
      // Hold the original TCP writes, including the close behind the start, until the
      // replacement connection has caught up. The app never sends the start twice.
      const first = me.sockets[0]!;
      const tcp = (first.socket as unknown as { _socket: Socket })._socket;
      tcp.cork();
      try {
        const pending = me.apply({ type: "startCall", key });
        await expect.poll(() => first.sent.at(-1)?.kind).toBe("call.start");
        const commandId = first.sent.at(-1)!.id;
        if (drop === "suspend") me.client.suspend();
        else for (let ms = 0; ms < 45_000; ms += 1000) me.clock.advance(1000);
        await expect(pending).rejects.toThrow();
        if (dispose) me.session.dispose();
        if (drop === "suspend") await me.client.connect({ url: address });
        else me.clock.advance(RETRY_FIRST_MS);
        await until(
          me.client,
          (state) =>
            state.connection.status === "connected" &&
            (dispose
              ? !transcript(state, key)
              : transcript(state, key)?.status === "ready" && !transcript(state, key)?.behind),
        );
        // A round trip behind the catch-up reaches the engine before the old socket drains.
        await me.client.read("checkins.list", {});
        tcp.uncork();
        await first.closed;
        clock.advance(31_000);
        const next = await me.client.command("call.start", { taskId: other, speech: "local" });
        expect(next.made).toHaveLength(1);
        expect(commands(me).filter((c) => c.kind === "call.settle")).toEqual([
          { kind: "call.settle", payload: { commandId } },
        ]);
        expect(commands(me).some((c) => c.kind === "call.end")).toBe(false);
      } finally {
        tcp.uncork();
      }
    });
  }
}
