// The iPhone's own client (`engine.ts`) on a real engine whose connection goes dead but stays open,
// as after a network change (#5864): it is let go 45 s after the engine's last frame and dialled
// again, and a message pressed meanwhile goes once more, under its own id, on the next connection.
// In the background the app lets go of the socket itself (`away` in runtime.ts): nothing is asked
// or dialled then, and back in front it dials once. Every name is made up.
import { randomUUID } from "node:crypto";
import { AttachmentStore } from "@clawtrate/core";
import type * as EngineClient from "@clawtrate/engine-client";
import {
  PING_AFTER_MS,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  SILENT_MS,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  engine,
  manualClock,
  SECRET,
  stamp,
  until,
} from "../../../packages/engine-client/test/engine.ts";
import { engineClient } from "../src/engine.ts";

const time = vi.hoisted(() => ({ clock: null as ReturnType<typeof manualClock> | null }));

// The app's client takes no clock: the test's goes in where the app makes it.
vi.mock("@clawtrate/engine-client", async (original) => {
  const real = await original<typeof EngineClient>();
  return {
    ...real,
    createEngineClient: (options: Parameters<typeof real.createEngineClient>[0]) =>
      real.createEngineClient({ ...options, clock: time.clock! }),
  };
});

type Frame = Record<string, unknown>;

/**
 * The iPhone's client connected to an engine, on a line that can go dead: open, with nothing
 * getting through either way.
 */
async function phoneOn(turns: Parameters<typeof engine>[0]) {
  const started = await engine(turns);
  const clock = manualClock();
  time.clock = clock;
  const line = { dead: false };
  /** What the client sent on each socket it opened. */
  const sockets: Frame[][] = [];
  const open = (url: string): EngineSocket => {
    const socket = new WebSocket(url);
    const sent: Frame[] = [];
    sockets.push(sent);
    const shown: EngineSocket = {
      get readyState() {
        return socket.readyState;
      },
      send(data) {
        sent.push(JSON.parse(data) as Frame);
        if (!line.dead) socket.send(data);
      },
      close: () => socket.close(),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    socket.onopen = (event) => shown.onopen?.(event as never);
    socket.onmessage = (event) => {
      if (!line.dead) shown.onmessage?.(event as never);
    };
    socket.onclose = (event) => shown.onclose?.(event as never);
    socket.onerror = (event) => shown.onerror?.(event as never);
    return shown;
  };
  const phone = engineClient(
    open,
    started.address,
    { credential: SECRET },
    new AttachmentStore({ newId: randomUUID }),
  );
  onTestFinished(() => phone.client.stop());
  await phone.client.connect({ url: started.address });
  await until(phone.engine, (state) => state.connection.status === "connected");
  return { ...phone, clock, line, sockets };
}
type Phone = Awaited<ReturnType<typeof phoneOn>>;

/** The client's clock moved by `total`, in steps short enough that no look of the watch is late. */
async function pass(phone: Phone, total: number) {
  for (let gone = 0; gone < total; gone += 5_000) {
    phone.clock.advance(Math.min(5_000, total - gone));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const status = (phone: Phone) => phone.engine.state.connection.status;
const connected = (phone: Phone) =>
  until(phone.engine, (state) => state.connection.status === "connected");
const pings = (phone: Phone) => phone.sockets.flat().filter((frame) => frame.t === "ping").length;
/** The `message.send` frames of `text` the client sent, by socket. */
const sends = (phone: Phone, text: string) =>
  phone.sockets.map((sent) =>
    sent.filter((frame) => frame.kind === "message.send" && (frame.payload as Frame).text === text),
  );

describe("the iPhone on a connection that goes dead but stays open", () => {
  it("#5864: lets it go 45 s after the engine's last frame, dials again, and a message pressed meanwhile goes once more", async () => {
    const phone = await phoneOn([[{ type: "say", pieces: ["Hello."] }], []]);
    const { botId } = await phone.session.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Helps with the garden.",
      stamp: stamp(phone.engine),
    });
    const { key } = await phone.session.apply({
      type: "createTask",
      botId,
      text: "Hi",
      label: null,
    });
    await until(phone.engine, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    const rows = () => phone.engine.state.transcripts[key]!.outbox;

    phone.line.dead = true;
    const ended = phone.session
      .apply({ type: "sendMessage", key, text: "Next", mode: "auto", attachmentIds: [] })
      .then(
        () => null,
        (error: unknown) => error,
      );
    await expect.poll(() => sends(phone, "Next")[0]!.length, { interval: 5 }).toBe(1);
    await pass(phone, SILENT_MS - 5_000);
    expect(status(phone)).toBe("connected");
    expect(pings(phone)).toBe((SILENT_MS - 5_000) / PING_AFTER_MS);
    await pass(phone, 5_000);
    expect(status(phone)).toBe("reconnecting");
    expect(rows()).toMatchObject([{ text: "Next", carried: "waiting" }]);

    phone.line.dead = false;
    phone.clock.advance(RETRY_FIRST_MS);
    await connected(phone);
    expect(await ended).toBeNull();
    await until(phone.engine, () => rows().length === 0);
    const said = phone.engine.state.transcripts[key]!.items.flatMap((item) =>
      item.role === "user" && item.blocks[0]?.kind === "text" ? [item.blocks[0].text] : [],
    );
    expect(said).toEqual(["Hi", "Next"]);
    const [first, again] = sends(phone, "Next");
    expect(again).toEqual(first);
  });

  it.each([
    ["on a connection still held", 2 * PING_AFTER_MS],
    ["once a dead one was let go, its next dial waiting", SILENT_MS],
  ])(
    "#5864: in the background, %s, asks and dials nothing, and back in front dials once",
    async (_, dead) => {
      const phone = await phoneOn([]);
      phone.line.dead = true;
      await pass(phone, dead);
      // Gone to the background, the app lets go of the socket (`away`).
      phone.engine.pause();
      const asked = pings(phone);
      await pass(phone, 3 * SILENT_MS);
      expect(phone.sockets).toHaveLength(1);
      expect(pings(phone)).toBe(asked);
      expect(status(phone)).toBe("disconnected");

      phone.line.dead = false;
      phone.engine.retry();
      await connected(phone);
      await pass(phone, RETRY_MAX_MS);
      expect(phone.sockets).toHaveLength(2);
      expect(status(phone)).toBe("connected");
    },
  );
});
