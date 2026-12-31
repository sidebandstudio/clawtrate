// A connection that died and still looks open (#5870): the client asks the engine at once (`askNow`,
// and with each message), and with no answer opens a second connection beside the first. Only an
// engine that answers there, while the first stays silent, says that the first is gone. On a real
// engine; what is dead, stuck or refused is made so on this side. Every name is made up.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { AttachmentStore, validateAttachmentMeta } from "@clawtrate/core";
import { WebSocket } from "ws";
import { describe, expect, it, onTestFinished } from "vitest";
import { ASK_MS, BESIDE_MS, createEngineSession, RETRY_FIRST_MS, SILENT_MS } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

type Frame = Record<string, unknown>;
const isPing = (frame: Frame) => frame.t === "ping";
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const status = (me: Peer) => me.client.state.connection.status;

async function peerOn(address: string, more: Parameters<typeof peer>[1] = {}) {
  const me = await peer(address, { liveness: true, beside: true, ...more });
  await connected(me.client);
  await settle();
  return me;
}

/** The connection in use goes dead and stays open: what is sent on it, and to it, never arrives. */
function die(me: Peer) {
  const { socket, sent } = me.sockets.at(-1)!;
  socket.pause();
  // Its close would never be read, and the engine waits for that as it ends.
  onTestFinished(() => socket.terminate());
  socket.send = ((data: string) => void sent.push(JSON.parse(data) as Frame)) as never;
}

/** An address beside the engine's where a connection is taken and never answered, as by a stuck one. */
async function stuck(address: string) {
  const { hostname } = new URL(address);
  const taken = new Set<Socket>();
  const server = createServer((socket) => void taken.add(socket.on("error", () => {})));
  onTestFinished(() => {
    for (const socket of taken) socket.destroy();
    server.close();
  });
  server.listen(0, hostname);
  await once(server, "listening");
  return { address: `ws://${hostname}:${(server.address() as AddressInfo).port}/ws` };
}

const opened = (me: Peer, at: number) =>
  expect.poll(() => me.sockets[at]?.socket.readyState, { interval: 5 }).toBe(WebSocket.OPEN);

/** The client's clock moved by `total`, in steps short enough that no look of the watch is late. */
async function pass(me: Peer, total: number) {
  for (let gone = 0; gone < total; gone += 5_000) {
    me.clock.advance(Math.min(5_000, total - gone));
    await settle();
  }
}

describe("a connection that died and still looks open", () => {
  it("#5870: is asked at once, and made again about 5 seconds later when the engine answers beside it", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    die(me);
    me.client.askNow();
    expect(me.sockets[0]!.sent.filter(isPing)).toHaveLength(1);
    me.clock.advance(ASK_MS - 1);
    expect(me.sockets).toHaveLength(1);
    me.clock.advance(1);
    await opened(me, 1);
    await settle();
    expect(status(me)).toBe("connected");
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("reconnecting");
    // The second one said nothing, signed in to nothing, and is closed.
    await me.sockets[1]!.closed;
    expect(me.sockets[1]!.sent).toEqual([]);
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    expect(me.sockets).toHaveLength(3);
  });

  it("#5870: after a wake it is made again as soon as the engine answers beside it, ahead of the wake's own 10 seconds", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    die(me);
    me.client.afterWake();
    me.client.askNow();
    me.clock.advance(ASK_MS);
    await opened(me, 1);
    await settle();
    expect(status(me)).toBe("connected");
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("reconnecting");
  });

  it("#5870: asked by a wake, a new network and a Send at once, it is asked once", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    die(me);
    for (let times = 0; times < 3; times++) me.client.askNow();
    expect(me.sockets[0]!.sent.filter(isPing)).toHaveLength(1);
    me.clock.advance(ASK_MS);
    await settle();
    expect(me.sockets).toHaveLength(2);
  });

  it("#5870: when the network changes again while the second connection gets nowhere, it is dialled anew", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    die(me);
    me.routeTo(await stuck(address));
    me.client.askNow();
    me.clock.advance(ASK_MS);
    expect(me.sockets).toHaveLength(2);
    me.routeTo({ address });
    me.client.askNow();
    await me.sockets[1]!.closed;
    me.clock.advance(ASK_MS);
    await opened(me, 2);
    await settle();
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("reconnecting");
  });

  it("#5870: a message pressed on it is in the chat once, a few seconds later", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Hello."] }], []]);
    const me = await peerOn(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    // The turn's last frames are in.
    await settle();
    die(me);
    const sending = me.apply({
      type: "sendMessage",
      key,
      text: "Next",
      mode: "auto",
      attachmentIds: [],
    });
    const sends = () =>
      me.sockets.map(({ sent }) =>
        sent.filter(
          (frame) =>
            frame.kind === "message.send" && (frame.payload as { text: string }).text === "Next",
        ),
      );
    await expect.poll(() => sends()[0]!.length, { interval: 5 }).toBe(1);
    me.clock.advance(ASK_MS);
    await opened(me, 1);
    await settle();
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await sending;
    await until(me.client, (state) => state.transcripts[key]!.outbox.length === 0);
    const said = me.client.state.transcripts[key]!.items.flatMap((item) =>
      item.role === "user" && item.blocks[0]?.kind === "text" ? [item.blocks[0].text] : [],
    );
    expect(said).toEqual(["Hi", "Next"]);
    const [first, beside, again] = sends();
    expect(beside).toEqual([]);
    expect(again).toEqual(first);
  });

  it("#5870: with no network nothing is said to be gone sooner, and nothing more is dialled", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    die(me);
    const { hostname } = new URL(address);
    const closed = createServer().listen(0, hostname);
    await once(closed, "listening");
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    me.routeTo({ address: `ws://${hostname}:${port}/ws` });
    me.client.askNow();
    await pass(me, ASK_MS);
    await me.sockets[1]!.closed;
    await pass(me, SILENT_MS - ASK_MS - 5_000);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(2);
    // As long after its last frame as ever.
    await pass(me, 5_000);
    expect(status(me)).toBe("reconnecting");
  });
});

describe("an engine that is there", () => {
  it("#5870: answers, and no second connection is opened", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    me.hold.when = (frame) => frame.t === "pong";
    me.client.askNow();
    await expect.poll(() => me.hold.frames.length, { interval: 5 }).toBe(1);
    me.hold.when = null;
    me.hold.frames[0]!.deliver();
    me.clock.advance(ASK_MS);
    await settle();
    expect(me.sockets).toHaveLength(1);
    expect(status(me)).toBe("connected");
  });

  it("#5870: once it has answered, what it sends later opens nothing, and it can be asked again", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    const answered = async () => {
      me.hold.when = (frame) => frame.t === "pong";
      me.client.askNow();
      await expect.poll(() => me.hold.frames.length, { interval: 5 }).toBe(1);
      me.hold.when = null;
      me.hold.frames.pop()!.deliver();
    };
    await answered();
    await me.client.read("devices.list", {});
    me.clock.advance(ASK_MS);
    await settle();
    expect(me.sockets).toHaveLength(1);
    await answered();
    expect(me.sockets[0]!.sent.filter(isPing)).toHaveLength(2);
  });

  it("#5870: when it is busy it answers on neither connection, and once it answers the first is kept", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    const { socket } = me.sockets[0]!;
    socket.pause();
    me.routeTo(await stuck(address));
    me.client.askNow();
    await pass(me, 4 * ASK_MS);
    expect(me.sockets).toHaveLength(2);
    expect(status(me)).toBe("connected");
    socket.resume();
    await me.sockets[1]!.closed;
    await pass(me, 2 * ASK_MS);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(2);
  });

  it("#5870: when it was busy and both connections answer at the same time, the first is kept", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    const { socket } = me.sockets[0]!;
    socket.pause();
    me.client.askNow();
    me.clock.advance(ASK_MS);
    await opened(me, 1);
    await settle();
    socket.resume();
    await me.sockets[1]!.closed;
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("connected");
  });

  it("#5870: while it sends something else first, it has its time again", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    me.hold.when = (frame) => frame.t === "pong";
    me.client.askNow();
    me.clock.advance(ASK_MS - 1);
    // What the engine was asked for before the question comes ahead of its answer.
    await me.client.read("devices.list", {});
    me.clock.advance(ASK_MS - 1);
    expect(me.sockets).toHaveLength(1);
    me.clock.advance(1);
    expect(me.sockets).toHaveLength(2);
  });
});

describe("a connection that is slow, not dead", () => {
  /** Two chats of a new bot, their first turns ended. */
  async function chats(me: Peer) {
    const botId = await bot(me);
    const keys: string[] = [];
    for (const text of ["Hi", "Hello"]) {
      const { key } = await me.apply({ type: "createTask", botId, text, label: null });
      await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      keys.push(key);
    }
    await settle();
    return keys as [string, string];
  }
  const TURNS = Array.from({ length: 4 }, () => [{ type: "say" as const, pieces: ["Yes."] }]);
  /** A message with a file of `bytes`, sent in the chat: its first piece is on its way after this. */
  async function upload(me: Peer, key: string, bytes: number) {
    const store = new (class extends AttachmentStore {
      override check(meta: { fileName: unknown; mimeType: unknown }) {
        return validateAttachmentMeta(meta.fileName, meta.mimeType);
      }
    })({ newId: randomUUID, maxTotalBytes: 2 * bytes });
    const session = createEngineSession(me.client, { attachments: store });
    await session.apply({ type: "openSession", key });
    const { id } = store.add({ fileName: "plan.txt", mimeType: "text/plain" }, bytes, () =>
      Buffer.alloc(bytes, "a").toString("base64"),
    );
    // Its answers wait from the first piece on.
    me.hold.when = () => pieces(me).length > 0;
    const sent = session.apply({
      type: "sendMessage",
      key,
      text: "Here is the plan",
      mode: "auto",
      attachmentIds: [id],
    });
    sent.catch(() => {});
    await expect.poll(() => pieces(me).length, { interval: 5 }).toBe(1);
    // Not the promise itself: it would be waited for.
    return { sent };
  }
  const pieces = (me: Peer) =>
    me.sockets.flatMap(({ sent }) => sent.filter((frame) => frame.kind === "file.put.piece"));
  const send = (me: Peer, key: string, text: string) => {
    const sending = me.apply({
      type: "sendMessage",
      key,
      text,
      mode: "auto",
      attachmentIds: [],
    });
    sending.catch(() => {});
    return sending;
  };
  const texts = (me: Peer, key: string) =>
    me.client.state.transcripts[key]!.items.flatMap((item) =>
      item.role === "user" && item.blocks[0]?.kind === "text" ? [item.blocks[0].text] : [],
    );

  it.each([
    ["the first piece of a file", 100_000],
    ["a short piece of a file", 3_000],
  ])(
    "#5870: while %s has no answer it is kept, and the file and a message sent meanwhile arrive once",
    async (_piece, bytes) => {
      const { address } = await engine(TURNS);
      const me = await peerOn(address);
      const [first, second] = await chats(me);
      const { sent: uploading } = await upload(me, first, bytes);
      const sending = send(me, second, "Water the roses");
      // Well past both waits, and short of the 45 seconds.
      await pass(me, SILENT_MS - 10_000);
      expect(status(me)).toBe("connected");
      expect(me.sockets).toHaveLength(1);
      me.hold.when = null;
      for (const { deliver } of me.hold.frames.splice(0)) deliver();
      await Promise.all([uploading, sending]);
      await until(me.client, () => texts(me, first).length === 2 && texts(me, second).length === 2);
      expect(texts(me, first)).toEqual(["Hi", "Here is the plan"]);
      expect(texts(me, second)).toEqual(["Hello", "Water the roses"]);
      // Each piece went once, however many the file takes.
      const offsets = pieces(me).map(({ payload }) => (payload as { offset: number }).offset);
      expect(offsets).toEqual([...new Set(offsets)]);
      expect(me.sockets).toHaveLength(1);
    },
  );

  it.each([
    ["a short piece of a file", "file.put.piece", 3_000],
    ["a long message", "test.long", 20_000],
  ])(
    "#5870: %s sent after the second connection opened keeps the first too",
    async (_what, kind, chars) => {
      const { address } = await engine([]);
      const me = await peerOn(address);
      die(me);
      me.client.askNow();
      me.clock.advance(ASK_MS);
      await opened(me, 1);
      await settle();
      me.client.call(kind, { bytes: "a".repeat(chars) }).catch(() => {});
      me.clock.advance(BESIDE_MS);
      expect(status(me)).toBe("connected");
      await me.sockets[1]!.closed;
    },
  );

  it("#5870: one that died during an upload is still let go 45 seconds after the engine's last frame", async () => {
    const { address } = await engine(TURNS);
    const me = await peerOn(address);
    const [first, second] = await chats(me);
    const { sent: uploading } = await upload(me, first, 100_000);
    void send(me, second, "Water the roses");
    await pass(me, SILENT_MS - 5_000);
    expect(status(me)).toBe("connected");
    await pass(me, 5_000);
    expect(status(me)).toBe("reconnecting");
    await expect(uploading).rejects.toThrow("stopped part way");
  });

  /** A client of an engine from before the pieces: it reads nothing of what it doesn't know. */
  const older = {
    rewrite(frame: Frame) {
      if (frame.kind === "connection.understands") delete (frame.payload as { parts?: true }).parts;
    },
  };

  it("#5870: while a chat comes whole from an older engine it is kept", async () => {
    const { address } = await engine(TURNS);
    const [first] = await chats(await peerOn(address));
    const me = await peerOn(address, older);
    me.hold.when = () => true;
    await me.apply({ type: "openSession", key: first });
    me.client.askNow();
    await pass(me, SILENT_MS - 10_000);
    expect(status(me)).toBe("connected");
    expect(me.sockets).toHaveLength(1);
  });

  it("#5870: a chat of an older engine has all the time it takes while it keeps coming in", async () => {
    const { address } = await engine(TURNS);
    const [first] = await chats(await peerOn(address));
    const me = await peerOn(address, older);
    me.hold.when = () => true;
    await me.apply({ type: "openSession", key: first });
    for (let gone = 0; gone < 3 * SILENT_MS; gone += 5_000) {
      me.arrived.bytes += 1_000;
      await pass(me, 5_000);
    }
    expect(status(me)).toBe("connected");
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    await until(me.client, (state) => state.transcripts[first]?.status === "ready");
    expect(me.sockets).toHaveLength(1);
  });

  it("#5870: while anything still comes in on it, it is kept", async () => {
    const { address } = await engine([]);
    const me = await peerOn(address);
    die(me);
    me.client.askNow();
    for (let times = 0; times < 3; times++) {
      me.arrived.bytes += 1_000;
      me.clock.advance(ASK_MS);
      expect(me.sockets).toHaveLength(1);
    }
    me.clock.advance(ASK_MS);
    await opened(me, 1);
    await settle();
    // The rest of what was on its way comes only now.
    me.arrived.bytes += 1_000;
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("connected");
    await me.sockets[1]!.closed;
  });

  it("#5870: a dead connection to an older engine is still noticed by a small message, in seconds", async () => {
    const { address } = await engine(TURNS);
    const me = await peerOn(address, older);
    const [first] = await chats(me);
    die(me);
    void send(me, first, "Water the roses");
    await settle();
    me.clock.advance(ASK_MS);
    await opened(me, 1);
    await settle();
    me.clock.advance(BESIDE_MS);
    expect(status(me)).toBe("reconnecting");
  });
});

it("#5870: a client whose host opens no second connection asks nothing ahead of its time", async () => {
  const { address } = await engine([]);
  const me = await peerOn(address, { beside: false });
  me.client.askNow();
  expect(me.sockets[0]!.sent.filter(isPing)).toEqual([]);
});

it("#5870: a client that is stopped closes the second connection too", async () => {
  const { address } = await engine([]);
  const me = await peerOn(address);
  die(me);
  me.routeTo(await stuck(address));
  me.client.askNow();
  me.clock.advance(ASK_MS);
  expect(me.sockets).toHaveLength(2);
  me.client.stop();
  await me.sockets[1]!.closed;
});
