// An engine that stops answering on a connection that stays open (#2576), for the local owner's
// client (`liveness`), on a real engine whose frames to the client are held: the engine still takes
// what the client sends, and nothing it sends back arrives. The client asks with a ping after
// `PING_AFTER_MS` of silence and every as long again, and lets the socket go after `SILENT_MS` with
// no frame. A command or call that went is then never sent again, under any id; a socket that
// closed still sends it again once under its own id, as ever. An ordinary read may go once more to
// the same engine; a one-shot read never; another engine is sent nothing meant for the old one.
// A dial after the first welcome is bounded the same way. Every name is made up.
import { WebSocket } from "ws";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createEngineClient,
  OutcomeUnknownError,
  RETRY_MAX_MS,
  PING_AFTER_MS,
  RETRY_FIRST_MS,
  SILENT_MS,
  type EngineSocket,
} from "../src/index.ts";
import { bot, connected, engine, manualClock, peer, SECRET, until, type Peer } from "./engine.ts";

/** A turn of the event loop and then some: what was sent on a real socket has gone. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Resolves once a frame `pick` finds is held from the engine. */
async function heldFrame(me: Peer, pick: (frame: Record<string, unknown>) => boolean) {
  for (let i = 0; i < 500; i++) {
    if (me.hold.frames.some(({ frame }) => pick(frame))) return;
    await settle();
  }
  throw new Error("No such frame was held.");
}

/** The client's clock moved by `total`, in steps short enough that no timer of its fires late. */
async function pass(me: Peer, total: number) {
  for (let gone = 0; gone < total; gone += 5_000) {
    me.clock.advance(Math.min(5_000, total - gone));
    await settle();
  }
}

/** The frames `match` finds that each socket sent, by socket. */
const sentBy = (me: Peer, match: (frame: Record<string, unknown>) => boolean) =>
  me.sockets.map(({ sent }) => sent.filter(match));

/** A `message.send` of `text`. */
const sends = (text: string) => (frame: Record<string, unknown>) =>
  frame.kind === "message.send" && (frame.payload as { text?: unknown }).text === text;
const isPing = (frame: Record<string, unknown>) => frame.t === "ping";
const isRead = (frame: Record<string, unknown>) =>
  frame.t === "read" && frame.kind === "bot.commands";

/** A task of a new bot named `name`, with its first turn ended, and the engine's frames flowing. */
async function taskOf(me: Peer, name = "Ada") {
  const botId = await bot(me, name);
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: null });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  return { botId, key };
}

/** The engine's frames to the client held from now: it takes what it is sent, and answers nothing. */
const freeze = (me: Peer) => {
  me.hold.when = () => true;
};
/** The engine answers again; what it answered meanwhile arrives where it was sent, late. */
const thaw = (me: Peer) => {
  me.hold.when = null;
  for (const { deliver } of me.hold.frames.splice(0)) deliver();
};

const send = (me: Peer, key: string, text: string) =>
  me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });

/** The messages of the task saying `text`, as the client holds them. */
const saying = (me: Peer, key: string, text: string) =>
  (me.client.state.transcripts[key]?.items ?? []).filter(
    (item) => item.blocks[0]?.kind === "text" && item.blocks[0].text === text,
  );

describe("an engine that stops answering on an open connection", () => {
  it("is asked with a ping after 10 s of silence and every 10 s, and let go at 45 s, at once", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    await connected(me.client);
    // No ping before the welcome.
    expect(sentBy(me, isPing).flat()).toEqual([]);
    freeze(me);
    await pass(me, PING_AFTER_MS - 5_000);
    expect(sentBy(me, isPing)[0]).toHaveLength(0);
    await pass(me, 5_000);
    expect(sentBy(me, isPing)[0]).toHaveLength(1);
    await pass(me, 3 * PING_AFTER_MS);
    expect(sentBy(me, isPing)[0]).toHaveLength(4);
    expect(me.client.state.connection.status).toBe("connected");
    // 45 s since the last frame: the socket is let go now, without waiting for its close.
    me.clock.advance(SILENT_MS - 4 * PING_AFTER_MS);
    expect(me.client.state.connection.status).toBe("reconnecting");
    expect(me.sockets).toHaveLength(1);
  });

  it("is not let go while it answers: any frame counts, a ping's answer too", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    await connected(me.client);
    await pass(me, 3 * SILENT_MS);
    expect(me.client.state.connection.status).toBe("connected");
    expect(sentBy(me, isPing)[0]!.length).toBeGreaterThan(0);
    expect(me.sockets).toHaveLength(1);
  });

  it("after this process slept (its timer fired late), is asked afresh and given its time again", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    await connected(me.client);
    freeze(me);
    // Ten minutes at once, as over a sleep: a ping, and no drop.
    me.clock.advance(10 * 60_000);
    await settle();
    expect(me.client.state.connection.status).toBe("connected");
    expect(sentBy(me, isPing)[0]).toHaveLength(1);
    // Answered then: it stays.
    thaw(me);
    await pass(me, SILENT_MS);
    expect(me.client.state.connection.status).toBe("connected");
    // Silent from then on: the full 45 s, and only then let go.
    freeze(me);
    await pass(me, SILENT_MS - 5_000);
    expect(me.client.state.connection.status).toBe("connected");
    await pass(me, 5_000);
    expect(me.client.state.connection.status).toBe("reconnecting");
  });

  it("is never watched without `liveness`: a phone's or a paired device's client is as before", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address);
    await connected(me.client);
    freeze(me);
    await pass(me, 3 * SILENT_MS);
    expect(me.client.state.connection.status).toBe("connected");
    expect(sentBy(me, isPing).flat()).toEqual([]);
  });
});

describe("what waits, by the kind of drop", () => {
  it("side by side: a closed socket sends a message.send again under its id; a silent one never, under any id, though the engine took it", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
      [{ type: "say", pieces: ["Three."] }],
      [{ type: "say", pieces: ["Four."] }],
    ]);

    // A socket that closes after the message went: today's drop, unchanged.
    const closed = await peer(address, { liveness: true });
    const one = await taskOf(closed);
    closed.cut.after = sends("Second");
    const sentClosed = send(closed, one.key, "Second");
    await until(closed.client, (state) => state.connection.status === "reconnecting");
    closed.clock.advance(RETRY_FIRST_MS);
    await sentClosed;
    const closedIds = sentBy(closed, sends("Second"))
      .slice(-2)
      .map((frames) => frames.map((frame) => frame.id));
    expect(closedIds[0]).toHaveLength(1);
    expect(closedIds[1]).toEqual(closedIds[0]);

    // The engine takes the message, then nothing it says arrives: let go as silent.
    const silent = await peer(address, { liveness: true });
    const two = await taskOf(silent, "Bea");
    freeze(silent);
    const sentSilent = send(silent, two.key, "Third").catch((error: unknown) => error);
    await heldFrame(silent, (frame) => frame.t === "result");
    await pass(silent, SILENT_MS);
    expect(silent.client.state.connection.status).toBe("reconnecting");
    // Its answer is unknown: it is never given back to be sent again.
    expect(await sentSilent).toBeInstanceOf(OutcomeUnknownError);
    // The engine answers again; its late answer on the old socket changes nothing.
    thaw(silent);
    silent.clock.advance(RETRY_FIRST_MS);
    await connected(silent.client);
    await until(silent.client, () => saying(silent, two.key, "Third").length > 0);
    await settle();
    const silentFrames = sentBy(silent, sends("Third"));
    expect(silentFrames[0]).toHaveLength(1);
    expect(silentFrames.slice(1).flat()).toEqual([]);
    // The record shows the message once, and the client holds it once.
    expect(saying(silent, two.key, "Third")).toHaveLength(1);
  });

  it("an answer that came and waits for the shell keeps its made ids through either drop", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    for (const how of ["closed", "silent"] as const) {
      const me = await peer(address, { liveness: true });
      const botId = await bot(me, how === "closed" ? "Ada" : "Bea");
      // The command's answer comes; the shell that reaches it is held.
      me.hold.when = (frame) => frame.t !== "result";
      const committed = me.client.command("task.create", { botId, title: "Kept" });
      await heldFrame(me, (frame) => frame.t === "shell");
      await settle();
      if (how === "closed") me.sockets.at(-1)!.socket.terminate();
      else {
        freeze(me);
        await pass(me, SILENT_MS);
      }
      await until(me.client, (state) => state.connection.status === "reconnecting");
      me.hold.when = null;
      me.hold.frames.splice(0);
      me.clock.advance(RETRY_FIRST_MS);
      const { made } = await committed;
      expect(made).toHaveLength(1);
      await until(me.client, (state) =>
        state.tasksByBot[botId]?.some((task) => task.key.endsWith(made[0]!)),
      );
    }
  });

  it("an ordinary read that went once goes once more to the same engine; a one-shot read never", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    const botId = await bot(me);
    freeze(me);
    const ordinary = me.client.read("bot.commands", { botId });
    const once = me.client.readNow("bot.commands", { botId })!.catch((error: unknown) => error);
    await settle();
    const [first] = sentBy(me, isRead);
    expect(first).toHaveLength(2);
    await pass(me, SILENT_MS);
    expect(me.client.state.connection.status).toBe("reconnecting");
    expect(await once).toMatchObject({ name: "ReadCutOff" });
    thaw(me);
    me.clock.advance(RETRY_FIRST_MS);
    expect(await ordinary).toBeDefined();
    expect(sentBy(me, isRead)[1]!.map((frame) => frame.id)).toEqual([first![0]!.id]);
  });

  it("another engine at the address is sent no read kept from the silent one", async () => {
    const old = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(old.address, { liveness: true });
    const botId = await bot(me);
    freeze(me);
    const kept = me.client.read("bot.commands", { botId }).catch((error: unknown) => error);
    await settle();
    const [first] = sentBy(me, isRead);
    await pass(me, SILENT_MS);
    expect(me.client.state.connection.status).toBe("reconnecting");
    me.hold.when = null;
    me.hold.frames.splice(0);
    await old.close();
    await engine([], { port: old.port });
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    expect(await kept).toBeInstanceOf(OutcomeUnknownError);
    const later = me.sockets.slice(1).flatMap(({ sent }) => sent);
    expect(later.some((frame) => frame.id === first![0]!.id)).toBe(false);
  });
});

describe("dials after the first welcome", () => {
  it("two silent re-dials, then recovery: one socket in use, and the message sent before them once", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
    ]);
    const me = await peer(address, { liveness: true });
    const { key } = await taskOf(me);
    freeze(me);
    const sending = send(me, key, "Second").catch((error: unknown) => error);
    await heldFrame(me, (frame) => frame.t === "result");
    await pass(me, SILENT_MS);
    expect(me.client.state.connection.status).toBe("reconnecting");
    // Each re-dial opens, says hello, and is never welcomed: it is let go after 45 s.
    for (const [dial, wait] of [
      [1, RETRY_FIRST_MS],
      [2, 2 * RETRY_FIRST_MS],
    ] as const) {
      me.clock.advance(wait);
      await heldFrame(me, (frame) => frame.t === "welcome" && me.sockets.length === dial + 1);
      await pass(me, SILENT_MS - 5_000);
      expect(me.sockets).toHaveLength(dial + 1);
      expect(me.client.state.connection.status).not.toBe("connected");
      await pass(me, 5_000);
      expect(me.client.state.connection.status).toBe("reconnecting");
    }
    expect(await sending).toBeInstanceOf(OutcomeUnknownError);
    // It answers again: the third re-dial is welcomed.
    thaw(me);
    me.clock.advance(4 * RETRY_FIRST_MS);
    await connected(me.client);
    await until(me.client, () => saying(me, key, "Second").length > 0);
    expect(me.sockets).toHaveLength(4);
    // No ping before a welcome; the message went once, on the socket it was sent on.
    expect(sentBy(me, isPing).slice(1, 3).flat()).toEqual([]);
    expect(sentBy(me, sends("Second")).map((frames) => frames.length)).toEqual([1, 0, 0, 0]);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("the first dial, before any welcome, waits as before: start-up is unchanged", async () => {
    const { address } = await engine([]);
    const clock = manualClock();
    const sockets: WebSocket[] = [];
    const client = createEngineClient({
      credential: SECRET,
      clock,
      liveness: true,
      open(url) {
        // A socket that opens and that nothing is ever heard from.
        const socket = new WebSocket(url);
        socket.on("error", () => {});
        sockets.push(socket);
        return {
          get readyState() {
            return socket.readyState;
          },
          send() {},
          close: () => socket.terminate(),
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
        } as unknown as EngineSocket;
      },
    });
    onTestFinished(() => client.stop());
    await client.connect({ url: address });
    clock.advance(3 * SILENT_MS);
    expect(client.state.connection.status).toBe("connecting");
    expect(sockets).toHaveLength(1);
  });
});

describe("the local owner's pings", () => {
  it("never mark a paired device as used", async () => {
    const started = await engine([]);
    const owner = await peer(started.address, { liveness: true });
    await connected(owner.client);
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
    const phone = createEngineClient({
      pair: { code, name: "Phone" },
      onPaired() {},
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    await phone.connect({ url: started.address });
    await connected(phone);
    phone.stop();
    type Listed = { name: string; connected: boolean; lastSeenAt: number }[];
    let before: Listed = [];
    for (let i = 0; i < 100; i++) {
      before = (await owner.client.read("devices.list", {})) as Listed;
      if (before.every((each) => !each.connected)) break;
      await settle();
    }
    expect(before).toMatchObject([{ name: "Phone", connected: false }]);
    // The owner pings for minutes while the engine's time moves past its last-use writes.
    for (let i = 0; i < 12; i++) {
      await pass(owner, PING_AFTER_MS);
      started.clock.advance(60 * 60_000);
    }
    expect(sentBy(owner, isPing)[0]!.length).toBeGreaterThan(0);
    expect(owner.client.state.connection.status).toBe("connected");
    expect(await owner.client.read("devices.list", {})).toEqual(before);
  });
});

/** Whether the client still holds its dial `at` open: it lets a silent one go by closing it. */
const dialOpen = (me: Peer, at: number) => me.sockets[at]!.socket.readyState === WebSocket.OPEN;

/** A frame the engine never sent, put on the socket in use as if it had. */
const inject = (me: Peer, frame: Record<string, unknown>) =>
  me.sockets.at(-1)!.socket.emit("message", Buffer.from(JSON.stringify(frame)), false);

/** Lets the engine's first silence after a welcome end the socket, then dials once: unwelcomed. */
async function unwelcomedDial(me: Peer, dials: number, wait: number) {
  me.hold.when = () => true;
  me.clock.advance(wait);
  await heldFrame(me, (frame) => frame.t === "welcome" && me.sockets.length === dials);
}

describe("silence is counted by the watch, and only a welcome starts the count of frames", () => {
  /** A client let go once to silence, and a warm dial opened, its welcome held. */
  async function warmDial() {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    await connected(me.client);
    freeze(me);
    await pass(me, SILENT_MS);
    expect(me.client.state.connection.status).toBe("reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await heldFrame(me, (frame) => frame.t === "welcome" && me.sockets.length === 2);
    return me;
  }

  it("a pong before the welcome does not count: a warm dial is let go 45 s from the dial", async () => {
    const me = await warmDial();
    // Everything but a pong held: a pong arrives at 40 s, before any welcome.
    me.hold.when = (frame) => frame.t !== "pong";
    await pass(me, 40_000);
    inject(me, { t: "pong" });
    await settle();
    expect(dialOpen(me, 1)).toBe(true);
    await pass(me, 5_000);
    expect(dialOpen(me, 1)).toBe(false);
    // And no ping went before a welcome.
    expect(sentBy(me, isPing)[1]).toEqual([]);
  });

  it("the wall clock stepped back 60 s during a warm dial: let go at 45 s of elapsed time", async () => {
    const me = await warmDial();
    await pass(me, 20_000);
    me.clock.step(-60_000);
    await pass(me, 20_000);
    expect(dialOpen(me, 1)).toBe(true);
    await pass(me, 5_000);
    expect(dialOpen(me, 1)).toBe(false);
  });

  it("the wall clock stepped back 60 s in a welcomed socket's silence: let go at 45 s of silence", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    await connected(me.client);
    freeze(me);
    await pass(me, 20_000);
    me.clock.step(-60_000);
    await pass(me, 20_000);
    expect(me.client.state.connection.status).toBe("connected");
    await pass(me, 5_000);
    expect(me.client.state.connection.status).toBe("reconnecting");
  });
});

describe("the one resend a closed socket leaves a command, across dials never welcomed (#2578)", () => {
  /**
   * A message sent on a socket that then closes; `gaps` dials that are never welcomed, each ended
   * by an early close or by 45 s of silence; then the same engine welcomes the next dial.
   */
  async function across(gaps: ("close" | "silence")[], first: "closed" | "silent" = "closed") {
    const { address } = await engine([
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
    ]);
    const me = await peer(address, { liveness: true });
    const { key } = await taskOf(me);
    let sending: Promise<unknown>;
    if (first === "closed") {
      me.cut.after = sends("Second");
      sending = send(me, key, "Second").catch((error: unknown) => error);
      await until(me.client, (state) => state.connection.status === "reconnecting");
    } else {
      freeze(me);
      sending = send(me, key, "Second").catch((error: unknown) => error);
      await heldFrame(me, (frame) => frame.t === "result");
      await pass(me, SILENT_MS);
      expect(me.client.state.connection.status).toBe("reconnecting");
    }
    for (const [at, gap] of gaps.entries()) {
      await unwelcomedDial(me, at + 2, 4 * RETRY_FIRST_MS * 2 ** at);
      const dial = me.sockets.at(-1)!;
      if (gap === "close") dial.socket.terminate();
      else await pass(me, SILENT_MS);
      await dial.closed;
      await settle();
      me.hold.frames.splice(0);
    }
    // The same engine welcomes the next dial.
    me.hold.when = null;
    me.hold.frames.splice(0);
    me.clock.advance(RETRY_MAX_MS);
    await connected(me.client);
    const answer = await sending;
    await until(me.client, () => saying(me, key, "Second").length > 0);
    await settle();
    const counts = sentBy(me, sends("Second")).map((frames) => frames.length);
    const ids = new Set(sentBy(me, sends("Second")).flatMap((frames) => frames.map((f) => f.id)));
    return { me, key, answer, counts, ids };
  }

  it("an unwelcomed dial that closes early: sent again once under its id, one message (control)", async () => {
    const { counts, ids, answer, me, key } = await across(["close"]);
    expect(counts).toEqual([1, 0, 1]);
    expect(ids.size).toBe(1);
    expect(answer).not.toBeInstanceOf(Error);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("an unwelcomed dial that stays silent 45 s: still sent again once under its id, one message", async () => {
    const { counts, ids, answer, me, key } = await across(["silence"]);
    expect(counts).toEqual([1, 0, 1]);
    expect(ids.size).toBe(1);
    expect(answer).not.toBeInstanceOf(Error);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("two unwelcomed dials, one closing early and one silent: sent again once, one message", async () => {
    const { counts, ids, answer, me, key } = await across(["close", "silence"]);
    expect(counts).toEqual([1, 0, 0, 1]);
    expect(ids.size).toBe(1);
    expect(answer).not.toBeInstanceOf(Error);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("a welcomed socket lost to silence, then an unwelcomed dial: never sent again, unknown", async () => {
    const { counts, answer, me, key } = await across(["silence"], "silent");
    expect(counts).toEqual([1, 0, 0]);
    expect(answer).toBeInstanceOf(OutcomeUnknownError);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });
});

describe("silence by elapsed time: the waits, a stall, and the wall clock", () => {
  /** A fake socket: what the client sent on it, how often it closed it, and a hand to answer with. */
  type Wire = EngineSocket & {
    sent: Record<string, unknown>[];
    closes: number;
    opened(): void;
    give(frame: Record<string, unknown>): void;
    welcome(): void;
  };
  /**
   * A local owner's client, welcomed once on a first socket that then closed, and a second dial
   * open: welcomed (`welcomed`) or not. Time moves only by `pass` (in steps no timer is late by more
   * than 5 s) or `jump` (at once, as over a stall); `wall` steps only the wall clock.
   */
  async function dialled(welcomed: boolean) {
    const clock = manualClock();
    const wires: Wire[] = [];
    const client = createEngineClient({
      credential: SECRET,
      clock,
      reconnect: false,
      liveness: true,
      open() {
        const wire = {
          sent: [] as Record<string, unknown>[],
          closes: 0,
          readyState: 0,
          send(data: string) {
            wire.sent.push(JSON.parse(data) as Record<string, unknown>);
          },
          close() {
            wire.closes += 1;
            wire.readyState = 3;
          },
          onopen: null as unknown,
          onmessage: null as unknown,
          onclose: null as unknown,
          onerror: null as unknown,
          opened() {
            wire.readyState = 1;
            (wire.onopen as () => void)();
          },
          give(frame: Record<string, unknown>) {
            (wire.onmessage as (event: { data: string }) => void)({ data: JSON.stringify(frame) });
          },
          welcome() {
            wire.give({
              t: "welcome",
              engineId: "engine-a",
              startId: "start-a",
              version: "0.0.0",
              protocol: 1,
              scopes: ["owner", "operate", "manage"],
            });
          },
        };
        wires.push(wire as unknown as Wire);
        return wire as unknown as EngineSocket;
      },
    });
    onTestFinished(() => client.stop());
    const dial = async () => {
      await client.connect({ url: "ws://engine.invalid/ws", engineId: "engine-a" });
      const wire = wires.at(-1)!;
      wire.opened();
      return wire;
    };
    (await dial()).welcome();
    (wires[0]!.onclose as () => void)();
    const wire = await dial();
    if (welcomed) wire.welcome();
    const start = clock.elapsed!();
    const pass = (ms: number) => {
      for (let gone = 0; gone < ms; gone += 5_000) clock.advance(Math.min(5_000, ms - gone));
    };
    const pings = () => wire.sent.filter((frame) => frame.t === "ping").length;
    /** Let go exactly at `at` ms after the dial, and nothing after: no close, no ping. */
    const goneAt = (at: number) => {
      const left = at - (clock.elapsed!() - start);
      if (left > 0) {
        pass(left - 1);
        expect(wire.closes).toBe(0);
        pass(1);
      }
      expect(wire.closes).toBe(1);
      expect(client.state.connection.status).toBe("reconnecting");
      const sent = pings();
      pass(90_000);
      expect([wire.closes, pings()]).toEqual([1, sent]);
    };
    return { clock, wire, pass, jump: (ms: number) => clock.advance(ms), pings, goneAt };
  }

  for (const welcomed of [true, false]) {
    const phase = welcomed ? "welcomed and silent" : "a dial never welcomed";
    /** Pings this phase sends: some once welcomed, none ever before. */
    const pinged = (count: number) => (welcomed ? count : 0);

    it(`${phase}: looks 4 s late at 14, 28 and 42 s leave 3 s, and it is let go at 45 s`, async () => {
      const { jump, pings, goneAt } = await dialled(welcomed);
      for (const count of [1, 2, 3]) {
        jump(14_000);
        expect(pings()).toBe(pinged(count));
      }
      goneAt(45_000);
    });

    it(`${phase}: the wall clock stepped forward, back, and back and forth, repeatedly: let go at 45 s`, async () => {
      for (const steps of [[60_000], [-60_000], [60_000, -120_000, 120_000, -120_000]]) {
        const { clock, pass, pings, goneAt } = await dialled(welcomed);
        for (const [at, step] of steps.entries()) {
          clock.step(step);
          pass(PING_AFTER_MS);
          expect(pings()).toBe(pinged(at + 1));
        }
        goneAt(SILENT_MS);
      }
    });

    it(`${phase}: a look due at 10 s that comes at 16 s is no reason to wait longer: let go at 45 s`, async () => {
      const { jump, pings, goneAt } = await dialled(welcomed);
      jump(16_000);
      expect(pings()).toBe(pinged(1));
      goneAt(45_000);
    });

    it(`${phase}: a stall, due at 10 s and coming at 50 s, has until 60 s once, then is let go`, async () => {
      const { jump, pings, goneAt } = await dialled(welcomed);
      jump(50_000);
      expect(pings()).toBe(pinged(1));
      goneAt(60_000);
      expect(pings()).toBe(pinged(1));
    });

    it(`${phase}: a stall answered at 51 s starts a fresh 45 s, to 96 s`, async () => {
      const { wire, jump, pass, goneAt } = await dialled(welcomed);
      jump(50_000);
      pass(1_000);
      // Welcomed, any frame answers; before a welcome, only the welcome does.
      if (welcomed) wire.give({ t: "pong" });
      else wire.welcome();
      goneAt(96_000);
    });

    it(`${phase}: a second stall in the same silence moves nothing: let go when it comes, at 76 s`, async () => {
      const { jump, pings, goneAt } = await dialled(welcomed);
      jump(50_000);
      jump(26_000);
      goneAt(76_000);
      expect(pings()).toBe(pinged(1));
    });

    it(`${phase}: late at 16 s (nothing to extend), then a stall at 40 s: until 50 s, with one more ping`, async () => {
      const { jump, pings, goneAt } = await dialled(welcomed);
      jump(16_000);
      expect(pings()).toBe(pinged(1));
      jump(24_000);
      expect(pings()).toBe(pinged(2));
      goneAt(50_000);
    });

    it(`${phase}: a look exactly 5 s late is no stall (let go at 45 s); one 5.001 s late is (until 55.001 s)`, async () => {
      const exact = await dialled(welcomed);
      exact.pass(30_000);
      exact.jump(15_000);
      exact.goneAt(45_000);
      expect(exact.pings()).toBe(pinged(3));
      const over = await dialled(welcomed);
      over.pass(30_000);
      over.jump(15_001);
      expect(over.pings()).toBe(pinged(4));
      over.goneAt(55_001);
    });

    it(`${phase}: a frame at 44.999 s ${welcomed ? "starts a fresh 45 s" : "counts for nothing before the welcome"}`, async () => {
      const { wire, pass, goneAt } = await dialled(welcomed);
      pass(44_999);
      wire.give({ t: "pong" });
      goneAt(welcomed ? 89_999 : 45_000);
    });

    it(`${phase}: a look due at 45 s coming at 50 s, exactly 5 s late, is let go then`, async () => {
      const { pass, jump, pings, goneAt } = await dialled(welcomed);
      pass(40_000);
      jump(10_000);
      goneAt(50_000);
      expect(pings()).toBe(pinged(4));
    });
  }
});
