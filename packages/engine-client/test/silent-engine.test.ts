// An engine that stops answering on a connection that stays open (#2576), for the clients that stay
// connected, on the Mac and the iPhone (`liveness`), on a real engine whose frames to the client
// are held: the engine still takes what the client sends, and nothing it sends back arrives. The
// client asks with a ping after `PING_AFTER_MS` of silence and every as long again, and lets the
// socket go after `SILENT_MS` with no frame. A command or call that went is then never sent again,
// under any id; a socket that closed still sends it again once under its own id, as ever. A
// person's message is looked for in its task after either (`lost-sends.test.ts`). An ordinary read
// may go once more to the same engine; a one-shot read never; another engine is sent nothing meant
// for the old one. A dial after the first welcome is bounded the same way. Every name is made up.
import { once } from "node:events";
import { connect, createServer, type AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  ASKED_MS,
  createEngineClient,
  OutcomeUnknownError,
  RETRY_MAX_MS,
  PING_AFTER_MS,
  QUIET_MS,
  RETRY_FIRST_MS,
  SILENT_MS,
  STALL_MS,
  type EngineSocket,
} from "../src/index.ts";
import { bot, connected, engine, manualClock, peer, SECRET, until, type Peer } from "./engine.ts";

/** A turn of the event loop and then some: what was sent on a real socket has gone. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/**
 * Resolves with the first frame `pick` finds held from the engine, among those held at index
 * `from` or later (those held since a test noted `me.hold.frames.length`).
 */
async function heldFrame(
  me: Peer,
  pick: (frame: Record<string, unknown>) => boolean,
  from = 0,
): Promise<Peer["hold"]["frames"][number]> {
  for (let i = 0; i < 500; i++) {
    const held = me.hold.frames.slice(from).find(({ frame }) => pick(frame));
    if (held !== undefined) return held;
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
const isCreate = (frame: Record<string, unknown>) => frame.kind === "task.create";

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
    // Each pong is held until it has come, then handed to the client before the clock moves on:
    // the client hears it when it arrives, not when the engine sent it.
    me.hold.when = (frame) => frame.t === "pong";
    const rounds = Math.ceil((3 * SILENT_MS) / PING_AFTER_MS);
    for (let round = 1; round <= rounds; round++) {
      me.clock.advance(PING_AFTER_MS);
      expect(sentBy(me, isPing)[0]).toHaveLength(round);
      const pong = await heldFrame(me, (frame) => frame.t === "pong");
      me.hold.frames.splice(me.hold.frames.indexOf(pong), 1);
      pong.deliver();
    }
    expect(me.client.state.connection.status).toBe("connected");
    expect(me.sockets).toHaveLength(1);
  });

  it("after this process slept (its timer fired late), is asked afresh and given its time again", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const me = await peer(address, { liveness: true });
    await connected(me.client);
    await settle();
    // Everything from the engine held from here: nothing arrives but what is handed over below.
    freeze(me);
    // Ten minutes at once, as over a sleep: a ping, and no drop.
    me.clock.advance(10 * 60_000);
    expect(me.client.state.connection.status).toBe("connected");
    expect(sentBy(me, isPing)[0]).toHaveLength(1);
    // Its pong, and only that, is handed over: answered then, at 600 s.
    const pong = await heldFrame(me, (frame) => frame.t === "pong");
    me.hold.frames.splice(me.hold.frames.indexOf(pong), 1);
    pong.deliver();
    // Silent from then on: the full 45 s from that pong, and only then let go.
    await pass(me, SILENT_MS - 5_000);
    expect(me.client.state.connection.status).toBe("connected");
    expect(sentBy(me, isPing)[0]).toHaveLength(5);
    await pass(me, 5_000);
    expect(me.client.state.connection.status).toBe("reconnecting");
  });

  it("is never watched without `liveness`: a client joining with a code is as before", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }]]);
    const owner = await peer(address);
    await connected(owner.client);
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
    const me = await peer(address, { pair: { code, name: "Pad" } });
    await connected(me.client);
    freeze(me);
    await pass(me, 3 * SILENT_MS);
    expect(me.client.state.connection.status).toBe("connected");
    expect(sentBy(me, isPing).flat()).toEqual([]);
  });
});

describe("what waits, by the kind of drop", () => {
  it("side by side: a message the engine took before its socket closed or went silent is in the chat once, and not sent again", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
      [{ type: "say", pieces: ["Three."] }],
      [{ type: "say", pieces: ["Four."] }],
    ]);

    // A socket that closes after the message went.
    const closed = await peer(address, { liveness: true });
    const one = await taskOf(closed);
    closed.cut.after = sends("Second");
    const sentClosed = send(closed, one.key, "Second");
    await until(closed.client, (state) => state.connection.status === "reconnecting");
    closed.clock.advance(RETRY_FIRST_MS);
    await sentClosed;
    expect(sentBy(closed, sends("Second")).map((frames) => frames.length)).toEqual([1, 0]);
    expect(saying(closed, one.key, "Second")).toHaveLength(1);

    // The engine takes the message, then nothing it says arrives: let go as silent.
    const silent = await peer(address, { liveness: true });
    const two = await taskOf(silent, "Bea");
    freeze(silent);
    const sentSilent = send(silent, two.key, "Third");
    await heldFrame(silent, (frame) => frame.t === "result");
    await pass(silent, SILENT_MS);
    expect(silent.client.state.connection.status).toBe("reconnecting");
    // The engine answers again; its late answer on the old socket changes nothing.
    thaw(silent);
    silent.clock.advance(RETRY_FIRST_MS);
    await connected(silent.client);
    await sentSilent;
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
      // Everything from the engine held; the command's own result is handed over, and the shell
      // that would reach it never is.
      me.hold.when = () => true;
      const committed = me.client.command("task.create", { botId, title: "Kept" });
      const created = (id: unknown) =>
        sentBy(me, isCreate)
          .flat()
          .some((frame) => frame.id === id);
      const result = await heldFrame(me, (frame) => frame.t === "result" && created(frame.id));
      await heldFrame(me, (frame) => frame.t === "shell");
      me.hold.frames.splice(me.hold.frames.indexOf(result), 1);
      result.deliver();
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
      expect(made).toEqual(result.frame.made);
      // One task.create in all, on the socket it went on: no later socket sent it again.
      expect(sentBy(me, isCreate).map((frames) => frames.length)).toEqual([
        1,
        ...me.sockets.slice(1).map(() => 0),
      ]);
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
    me.routeTo(await engine([]));
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    expect(me.sockets.at(-1)!.requested).toBe(old.address);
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
    const sending = send(me, key, "Second");
    await heldFrame(me, (frame) => frame.t === "result");
    await pass(me, SILENT_MS);
    expect(me.client.state.connection.status).toBe("reconnecting");
    // Each re-dial opens, says hello, and is never welcomed: it is let go after 45 s.
    for (const [dial, wait] of [
      [1, RETRY_FIRST_MS],
      [2, 2 * RETRY_FIRST_MS],
    ] as const) {
      const from = me.hold.frames.length;
      me.clock.advance(wait);
      expect(me.sockets).toHaveLength(dial + 1);
      await heldFrame(me, (frame) => frame.t === "welcome", from);
      await pass(me, SILENT_MS - 5_000);
      expect(me.sockets).toHaveLength(dial + 1);
      expect(me.client.state.connection.status).not.toBe("connected");
      await pass(me, 5_000);
      expect(me.client.state.connection.status).toBe("reconnecting");
    }
    // It answers again: the third re-dial is welcomed.
    thaw(me);
    me.clock.advance(4 * RETRY_FIRST_MS);
    await connected(me.client);
    await sending;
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
    const sent: Record<string, unknown>[] = [];
    const client = createEngineClient({
      credential: SECRET,
      clock,
      liveness: true,
      open(url) {
        // A socket that opens, says hello to the engine, and that nothing is ever heard from.
        const socket = new WebSocket(url);
        socket.on("error", () => {});
        sockets.push(socket);
        const shown = {
          get readyState() {
            return socket.readyState;
          },
          send(data: string) {
            sent.push(JSON.parse(data) as Record<string, unknown>);
            socket.send(data);
          },
          close: () => socket.terminate(),
          onopen: null as (() => void) | null,
          onmessage: null,
          onclose: null,
          onerror: null,
        };
        socket.on("open", () => shown.onopen?.());
        return shown as unknown as EngineSocket;
      },
    });
    onTestFinished(() => client.stop());
    await client.connect({ url: address });
    for (let i = 0; i < 500 && sent.length === 0; i++) await settle();
    expect(sent.map((frame) => frame.t)).toEqual(["hello"]);
    expect(sockets[0]!.readyState).toBe(WebSocket.OPEN);
    // 5 s at a time, so no look of a watch, were there one, would come late enough to be a stall.
    for (let gone = 0; gone < 3 * SILENT_MS; gone += 5_000) clock.advance(5_000);
    expect(client.state.connection.status).toBe("connecting");
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.readyState).toBe(WebSocket.OPEN);
    expect(sent.map((frame) => frame.t)).toEqual(["hello"]);
  });
});

describe("#5870: an engine asked at once whether it is still there", () => {
  /** A paired device's client, on the engine's own computer or on another one. */
  async function paired(where: "here" | "elsewhere", more: Parameters<typeof peer>[1] = {}) {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }], []]);
    const owner = await peer(address);
    await connected(owner.client);
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
    const me = await peer(address, {
      pair: { code, name: "Laptop" },
      liveness: true,
      triesBeside: true,
      here: where === "here",
      ...more,
    });
    await connected(me.client);
    await settle();
    return { me, owner };
  }
  const status = (me: Peer) => me.client.state.connection.status;

  it("#5870: on another computer, a connection that died is let go once a second one opens, and dialled again", async () => {
    const { me, owner } = await paired("elsewhere");
    freeze(me);
    me.client.lookNow();
    expect(sentBy(me, isPing)[0]).toHaveLength(1);
    me.clock.advance(ASKED_MS - 1);
    expect(me.sockets).toHaveLength(1);
    // Asked again meanwhile, it gets no more time.
    me.client.lookNow();
    me.clock.advance(1);
    expect(me.sockets).toHaveLength(2);
    await once(me.sockets[1]!.socket, "open");
    expect(status(me)).toBe("connected");
    // The second one says nothing: it only shows that the engine answers. It closes at once, and is
    // no device there.
    expect(me.sockets[1]!.sent).toEqual([]);
    await me.sockets[1]!.closed;
    expect(await owner.client.read("devices.list", {})).toHaveLength(1);
    me.clock.advance(ASKED_MS);
    expect(status(me)).toBe("reconnecting");
    me.hold.when = null;
    me.hold.frames.length = 0;
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    expect(me.sockets).toHaveLength(3);
  });

  it("#5870: one that answers stays, and has its usual 45 s again", async () => {
    const { me } = await paired("elsewhere");
    freeze(me);
    me.client.lookNow();
    const pong = await heldFrame(me, (frame) => frame.t === "pong");
    me.clock.advance(ASKED_MS - 1);
    pong.deliver();
    await pass(me, SILENT_MS - 5_000);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(1);
    await pass(me, 5_000);
    expect(status(me)).toBe("reconnecting");
  });

  it("#5870: anything it still sends gives it as long again, until its answer", async () => {
    const { me, owner } = await paired("elsewhere");
    freeze(me);
    me.client.lookNow();
    await bot(owner, "Ada");
    const news = await heldFrame(me, (frame) => frame.t !== "pong");
    me.clock.advance(ASKED_MS - 1);
    news.deliver();
    me.clock.advance(ASKED_MS - 1);
    expect(me.sockets).toHaveLength(1);
    me.clock.advance(1);
    expect(me.sockets).toHaveLength(2);
  });

  it("#5870: an answer while the second connection is still opening ends the asking: nothing more is dialled or let go", async () => {
    const { me } = await paired("elsewhere", { closesAtOnce: true });
    // Taken by the system there, and answered by nobody.
    const hole = createServer((from) => void from.on("error", () => {}));
    await new Promise<void>((resolve) => hole.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void hole.close());
    me.routeTo({ address: `ws://127.0.0.1:${(hole.address() as AddressInfo).port}/ws` });
    freeze(me);
    me.client.lookNow();
    const pong = await heldFrame(me, (frame) => frame.t === "pong");
    me.clock.advance(ASKED_MS);
    expect(me.sockets).toHaveLength(2);
    me.clock.advance(1_000);
    me.hold.when = null;
    pong.deliver();
    await pass(me, 20_000);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(2);
  });

  it("#5870: a stall of this computer after the second one opened leaves the first the time to answer", async () => {
    for (const answers of [true, false]) {
      const { me } = await paired("elsewhere");
      freeze(me);
      me.client.lookNow();
      const pong = await heldFrame(me, (frame) => frame.t === "pong");
      me.clock.advance(ASKED_MS);
      await me.sockets[1]!.closed;
      // The timer comes first, and the answer that was here all along is read after it.
      me.clock.advance(ASKED_MS + STALL_MS + 1);
      expect(status(me)).toBe("connected");
      if (answers) pong.deliver();
      me.clock.advance(ASKED_MS);
      expect(status(me)).toBe(answers ? "connected" : "reconnecting");
    }
  });

  it("#5870: on this computer it is only asked", async () => {
    const { me } = await paired("here");
    freeze(me);
    me.client.lookNow();
    expect(sentBy(me, isPing)[0]).toHaveLength(1);
    await pass(me, SILENT_MS - 5_000);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(1);
    await pass(me, 5_000);
    expect(status(me)).toBe("reconnecting");
  });

  it("#5870: a client whose host opens no second connection never does, asked or before a message", async () => {
    const { me } = await paired("elsewhere", { triesBeside: false });
    const { key } = await taskOf(me);
    me.clock.advance(QUIET_MS);
    freeze(me);
    const asked = sentBy(me, isPing)[0]!.length;
    void send(me, key, "Quiet").catch(() => {});
    await settle();
    expect(sentBy(me, isPing)[0]).toHaveLength(asked);
    me.client.lookNow();
    expect(sentBy(me, isPing)[0]).toHaveLength(asked + 1);
    await pass(me, SILENT_MS - QUIET_MS - 5_000);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(1);
    // Let go by the usual 45 s alone, from the last frame, which can have come as the clock moved.
    await pass(me, 5_000 + QUIET_MS);
    expect(status(me)).toBe("reconnecting");
    expect(me.sockets).toHaveLength(1);
  });

  it("#5870: a message asks first once nothing came for 3 s, and never before that", async () => {
    const { me } = await paired("elsewhere");
    const { key } = await taskOf(me);
    me.client.lookNow();
    await settle();
    const asked = sentBy(me, isPing)[0]!.length;
    me.clock.advance(QUIET_MS - 1);
    freeze(me);
    void send(me, key, "Soon").catch(() => {});
    await settle();
    expect(sentBy(me, isPing)[0]).toHaveLength(asked);
    me.clock.advance(1);
    void send(me, key, "Later").catch(() => {});
    await settle();
    expect(sentBy(me, isPing)[0]).toHaveLength(asked + 1);
  });

  it("#5870: Start as a new task asks first too, before the task is made", async () => {
    const { me } = await paired("elsewhere");
    const { botId } = await taskOf(me);
    me.clock.advance(QUIET_MS);
    freeze(me);
    const asked = sentBy(me, isPing)[0]!.length;
    void me.apply({ type: "createTask", botId, text: "Begin", label: null }).catch(() => {});
    await settle();
    const last = me.sockets[0]!.sent.slice(-2);
    expect(sentBy(me, isPing)[0]).toHaveLength(asked + 1);
    expect([isPing(last[0]!), isCreate(last[1]!)]).toEqual([true, true]);
  });

  it("#5870: an engine that is only busy for 12 s is never cut: what was sent goes once, and nothing is read again", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One."] }], [], []]);
    // Its door: while it is busy a dial is taken by the system and answered by nobody, and nothing
    // goes in or out on an open connection, as with an engine that works on one long thing.
    const busy = { now: false, waiting: [] as (() => void)[] };
    const { host, hostname, port } = new URL(address);
    let dials = 0;
    const door = createServer((from) => {
      dials += 1;
      const to = connect(Number(port), hostname);
      const later = (go: () => void) => void (busy.now ? busy.waiting.push(go) : go());
      // The engine takes only what names its own address, which the first piece does.
      from.once("data", (hello) => {
        const named = hello.toString("latin1").replace(/^Host: .*$/im, `Host: ${host}`);
        later(() => to.write(named, "latin1"));
        from.on("data", (data) => later(() => to.write(data)));
      });
      to.on("data", (data) => later(() => from.write(data)));
      from.on("close", () => later(() => to.destroy()));
      to.on("close", () => from.destroy());
      for (const each of [from, to]) each.on("error", () => {});
    });
    await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void door.close());
    const through = new URL(address);
    through.port = String((door.address() as AddressInfo).port);
    const owner = await peer(address);
    await connected(owner.client);
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
    const me = await peer(through.href, {
      pair: { code, name: "Laptop" },
      liveness: true,
      triesBeside: true,
      here: false,
    });
    await connected(me.client);
    const { key } = await taskOf(me);
    const was = dials;
    const states = new Set<string>();
    onTestFinished(me.client.store.subscribe(() => void states.add(status(me))));

    busy.now = true;
    // What it had said before is here.
    await settle();
    await pass(me, QUIET_MS);
    const first = send(me, key, "First thing");
    // Anything but a message is lost for good when its connection is cut.
    const made = me.client.command("bot.create", { name: "Bea", job: "", agent: "codex" });
    await pass(me, 6_000);
    const second = send(me, key, "Second thing");
    await pass(me, 6_000);
    // One more connection waits at its door, and nothing goes back and forth.
    expect(dials - was).toBe(1);
    expect(status(me)).toBe("connected");
    busy.now = false;
    for (const go of busy.waiting.splice(0)) go();

    await Promise.all([first, made, second]);
    await pass(me, 3 * ASKED_MS);
    expect([...states]).toEqual(["connected"]);
    expect(saying(me, key, "First thing")).toHaveLength(1);
    expect(saying(me, key, "Second thing")).toHaveLength(1);
    // On the one connection all along: no hello, list or chat asked for again.
    expect(dials - was).toBe(1);
    expect(me.sockets.at(-1)!.sent).toEqual([]);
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

describe("a message the engine took, across dials never welcomed (#2578)", () => {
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
      const before = me.client.state.connection.retryAt;
      if (gap === "close") dial.socket.terminate();
      else await pass(me, SILENT_MS);
      // The client has scheduled its next dial: the clock may move on.
      await until(me.client, ({ connection }) => {
        const { status, retryAt } = connection;
        return status === "reconnecting" && retryAt !== null && retryAt !== before;
      });
      await dial.closed;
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

  it("an unwelcomed dial that closes early: one message, not sent again", async () => {
    const { counts, ids, answer, me, key } = await across(["close"]);
    expect(counts).toEqual([1, 0, 0]);
    expect(ids.size).toBe(1);
    expect(answer).not.toBeInstanceOf(Error);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("an unwelcomed dial that stays silent 45 s: one message, not sent again", async () => {
    const { counts, ids, answer, me, key } = await across(["silence"]);
    expect(counts).toEqual([1, 0, 0]);
    expect(ids.size).toBe(1);
    expect(answer).not.toBeInstanceOf(Error);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("two unwelcomed dials, one closing early and one silent: one message, not sent again", async () => {
    const { counts, ids, answer, me, key } = await across(["close", "silence"]);
    expect(counts).toEqual([1, 0, 0, 0]);
    expect(ids.size).toBe(1);
    expect(answer).not.toBeInstanceOf(Error);
    expect(saying(me, key, "Second")).toHaveLength(1);
  });

  it("a welcomed socket lost to silence, then an unwelcomed dial: one message, not sent again", async () => {
    const { counts, answer, me, key } = await across(["silence"], "silent");
    expect(counts).toEqual([1, 0, 0]);
    expect(answer).not.toBeInstanceOf(Error);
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
   * than 5 s) or `jump` (at once, as over a stall); `wall` steps only the wall clock. `pauseAt`
   * stalls the process where a look is under way, before it sets its next wait: right after the
   * look reads the clock (`"look"`), or while its ping is being sent (`"ping"`). While `late` is
   * set, a look that comes due waits, as a timer the event loop hasn't reached yet, until `late` is
   * let go: a frame may arrive before it.
   */
  async function dialled(welcomed: boolean) {
    const clock = manualClock();
    const wires: Wire[] = [];
    const paused = { look: 0, ping: 0 };
    const late = { on: false, waiting: [] as (() => void)[] };
    const client = createEngineClient({
      credential: SECRET,
      clock: {
        ...clock,
        after(ms, fn) {
          let cancelled = false;
          const cancel = clock.after(ms, () =>
            late.on ? late.waiting.push(() => cancelled || fn()) : fn(),
          );
          return () => {
            cancelled = true;
            cancel();
          };
        },
        elapsed() {
          const at = clock.elapsed!();
          const ms = paused.look;
          paused.look = 0;
          if (ms > 0) clock.advance(ms);
          return at;
        },
      },
      reconnect: false,
      liveness: true,
      open() {
        const wire = {
          sent: [] as Record<string, unknown>[],
          closes: 0,
          readyState: 0,
          send(data: string) {
            const frame = JSON.parse(data) as Record<string, unknown>;
            wire.sent.push(frame);
            const ms = frame.t === "ping" ? paused.ping : 0;
            paused.ping = 0;
            if (ms > 0) clock.advance(ms);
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
    const pauseAt = (where: "look" | "ping", ms: number) => {
      paused[where] = ms;
    };
    /** The clock moved by `ms` with every look that comes due meanwhile held back. */
    const lateBy = (ms: number) => {
      late.on = true;
      clock.advance(ms);
    };
    /** The looks held back come now, in order. */
    const lookNow = () => {
      late.on = false;
      for (const fn of late.waiting.splice(0)) fn();
    };
    /** The socket closes for real and the same engine welcomes the next dial. */
    const redial = async () => {
      (wire.onclose as () => void)();
      const again = await dial();
      again.welcome();
      return again;
    };
    return {
      clock,
      client,
      wire,
      pass,
      jump: (ms: number) => clock.advance(ms),
      pings,
      goneAt,
      pauseAt,
      lateBy,
      lookNow,
      redial,
    };
  }

  /**
   * Where a stall that starts at a look falls: after the look set its next wait (the wait then
   * comes late), or before, while it reads the clock or sends its ping (the wait is then set late,
   * for a time already gone). All are the same stall, measured from the time the look was due.
   */
  const sides = [
    { side: "after the look set its next wait", at: null },
    { side: "inside the look, before it set its next wait", at: "look" },
    { side: "inside the look's ping, before it set its next wait", at: "ping" },
  ] as const;
  /** Moves the clock `upTo` the look at `upTo` ms, with a stall of `ms` that starts there. */
  const stallAt = (
    dial: Awaited<ReturnType<typeof dialled>>,
    at: (typeof sides)[number]["at"],
    upTo: number,
    ms: number,
  ) => {
    if (at === null) {
      dial.pass(upTo);
      dial.jump(ms);
      return;
    }
    dial.pass(upTo - PING_AFTER_MS);
    dial.pauseAt(at, ms);
    dial.pass(PING_AFTER_MS);
    // The look's wait was set for a time already gone: it comes at the next turn of the clock.
    dial.jump(0);
  };

  for (const welcomed of [true, false]) {
    const phase = welcomed ? "welcomed and silent" : "a dial never welcomed";
    const pinged = (count: number) => (welcomed ? count : 0);
    // A dial never welcomed sends no ping, so it has no stall inside one.
    for (const { side, at } of sides.filter(({ at }) => welcomed || at !== "ping")) {
      it(`${phase}, stalled from the 10 s look to 60 s ${side}: asked at 60 s, let go at 70 s`, async () => {
        const dial = await dialled(welcomed);
        stallAt(dial, at, PING_AFTER_MS, 50_000);
        expect([dial.wire.closes, dial.pings()]).toEqual([0, pinged(2)]);
        dial.goneAt(70_000);
        expect(dial.pings()).toBe(pinged(2));
      });

      it(`${phase}, stalled from the 10 s look to 60 s ${side}: a frame at 61 s gives it until 106 s`, async () => {
        const dial = await dialled(welcomed);
        stallAt(dial, at, PING_AFTER_MS, 50_000);
        dial.pass(1_000);
        // Welcomed, any frame answers; before a welcome, only the welcome does.
        if (welcomed) dial.wire.give({ t: "pong" });
        else dial.wire.welcome();
        dial.goneAt(106_000);
      });

      it(`${phase}, stalled from the 10 s look to 60 s ${side}: a second stall, to 110 s, is let go then`, async () => {
        const dial = await dialled(welcomed);
        stallAt(dial, at, PING_AFTER_MS, 50_000);
        expect(dial.wire.closes).toBe(0);
        dial.jump(50_000);
        dial.goneAt(110_000);
        expect(dial.pings()).toBe(pinged(2));
      });

      it(`${phase}, stalled from the 40 s look ${side}: to 50 s, exactly 5 s past the deadline, let go then; to 50.001 s, until 60.001 s`, async () => {
        const exact = await dialled(welcomed);
        stallAt(exact, at, 40_000, 10_000);
        exact.goneAt(50_000);
        expect(exact.pings()).toBe(pinged(4));
        const over = await dialled(welcomed);
        stallAt(over, at, 40_000, 10_001);
        expect([over.wire.closes, over.pings()]).toEqual([0, pinged(5)]);
        over.goneAt(60_001);
      });
    }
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

  /**
   * A frame that arrives just as a look comes due, after looks on time to 40 s (the next due at the
   * 45 s deadline): when, and whether the socket is kept. Kept or let go, the order of the two
   * never changes it.
   */
  const meetings = [
    { at: 44_999, kept: true, when: "at 44.999 s, before the deadline" },
    { at: 45_000, kept: false, when: "at 45 s, the deadline" },
    { at: 45_001, kept: false, when: "at 45.001 s, past it" },
    { at: 50_000, kept: false, when: "at 50 s, its look exactly 5 s late" },
    { at: 50_001, kept: true, when: "at 50.001 s, its look a stall with time to give" },
    { at: 60_002, kept: false, when: "at 60.002 s, past that one grace, to 60.001 s" },
  ];
  for (const welcomed of [true, false]) {
    const frame = welcomed ? "a pong" : "the dial's welcome";
    for (const { at, kept, when } of meetings)
      for (const first of ["frame", "look"] as const) {
        it(`${welcomed ? "welcomed" : "a dial never welcomed"}: ${frame} ${when}, the ${first} first: ${kept ? "kept" : "let go"}`, async () => {
          const dial = await dialled(welcomed);
          // Once welcomed, a message the engine never answers: its fate shows how the socket ended.
          if (welcomed) void dial.client.command("message.send", {}).catch(() => {});
          dial.pass(40_000);
          // Past the grace: the look due at 45 s comes at 50.001 s, a stall, which has to 60.001 s.
          if (at === 60_002) dial.jump(10_001);
          const gone = at - (at === 60_002 ? 50_001 : 40_000);
          if (first === "frame") dial.lateBy(gone);
          else dial.jump(gone);
          if (welcomed) dial.wire.give({ t: "pong" });
          else dial.wire.welcome();
          dial.lookNow();
          dial.jump(0);
          expect(dial.wire.closes).toBe(kept ? 0 : 1);
          expect(dial.client.state.connection.status).toBe(kept ? "connected" : "reconnecting");
          if (!welcomed) return;
          // The socket then closes for real, and the same engine welcomes the next dial: a message
          // on a socket kept goes again once under its id; one on a socket let go silent, never.
          const again = await dial.redial();
          const sent = [dial.wire, again].map((wire) =>
            wire.sent.filter((each) => each.t === "command").map((each) => each.id),
          );
          expect(sent.map((ids) => ids.length)).toEqual(kept ? [1, 1] : [1, 0]);
          expect(new Set(sent.flat()).size).toBe(1);
        });
      }
  }
});
