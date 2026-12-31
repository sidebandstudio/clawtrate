// A computer reached over SSH whose connection died and still looks open (#5870): the app asks its
// engine, and with no answer looks over an SSH connection of its own, as the forward in use may be
// what died. A real host and a real engine in this process, over a made-up transport. No `ssh` runs.
import { botMainConversation } from "@clawtrate/core";
import { ASK_MS, BESIDE_MS, PING_AFTER_MS, SILENT_MS } from "@clawtrate/engine-client";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";

import { throughSocket } from "../../src/host/machine-socket.ts";
import { chat, heldWaits, showingNoKey } from "./engine-box.ts";
import { added } from "./stream-pc.ts";

/** The wire to an engine: `die` keeps what is open on it open and carries nothing more there. */
async function wire(host: string, port: () => number) {
  const open = new Set<Socket>();
  /** Of those, the engine's own ends: what it sends. */
  const answers = new Set<Socket>();
  /** Set while the engine is stuck: what is sent waits, on every connection. */
  let stuck = false;
  const server = createServer((app) => {
    const engine = connect(port(), host);
    answers.add(engine);
    engine.once("close", () => answers.delete(engine));
    for (const [from, to] of [
      [app, engine],
      [engine, app],
    ] as const) {
      open.add(from);
      from.on("error", () => {}).on("data", (data) => void to.write(data));
      from.once("close", () => {
        open.delete(from);
        to.destroy();
      });
      if (stuck) from.pause();
    }
  });
  onTestFinished(() => {
    for (const socket of open) socket.destroy();
    server.close();
  });
  server.listen(0, host);
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    die: () => open.forEach((socket) => socket.pause()),
    stick() {
      stuck = true;
      open.forEach((socket) => socket.pause());
    },
    /** What the engine sends waits, and comes only a byte at a time, one at each `trickle`. */
    slow: () => answers.forEach((socket) => socket.pause()),
    trickle: () => answers.forEach((socket) => void socket.read(1)),
    free() {
      stuck = false;
      open.forEach((socket) => socket.resume());
    },
  };
}

/** The app on a computer over SSH, by a wire of the test's, and the waits of a question. */
async function onWire(streams: boolean) {
  const made = await added({ streams });
  const { box, fake, runtime, shows, connected } = made;
  const line = await wire(
    new URL(box.owner.state.connection.gatewayUrl!).hostname,
    () => box.engine.port,
  );
  fake.say.leadsTo = line.port;
  await fake.drop();
  await shows((state) => state.connection.status !== "connected");
  await connected();
  const talk = await chat(runtime, box.owner);
  await talk.send("Good morning");
  await talk.received("Good morning");
  const count = (call: string) => fake.calls.filter((each) => each === call).length;
  /** How many forwards are held now. */
  const held = () => count("forward") - count("close");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  // The question that message asked is answered.
  await settle();
  const waits = heldWaits(ASK_MS, BESIDE_MS);
  const ask = () => [...runtime.homeClients().values()].forEach((client) => client.askNow());
  return { ...made, ...talk, line, count, held, waits, ask, settle };
}
const status = ({ runtime }: Awaited<ReturnType<typeof onWire>>) =>
  runtime.client.state.connection.status;

it.each([
  ["a Mac", false],
  ["a PC", true],
] as const)(
  "#5870: from %s, a dead SSH connection is replaced once the engine answers over a new one, and the old one ends",
  async (_, streams) => {
    const on = await onWire(streams);
    const [device] = await on.box.devices();
    on.line.die();
    on.ask();
    await on.settle();
    expect(status(on)).toBe("connected");
    on.waits.pass(ASK_MS);
    await on.settle();
    on.waits.pass(BESIDE_MS);
    await on.shows((state) => state.connection.status === "reconnecting");
    await on.connected();
    // By itself, with the sign-in it had, and with nothing left of what it asked by.
    await expect.poll(on.held).toBe(1);
    expect(await on.box.devices()).toMatchObject([{ id: device!.id }]);
  },
);

it("#5870: over SSH, a message pressed on a dead connection arrives once, a few seconds later", async () => {
  const on = await onWire(false);
  on.line.die();
  const sending = on.send("Water the roses");
  await on.settle();
  on.waits.pass(ASK_MS);
  await on.settle();
  on.waits.pass(BESIDE_MS);
  await sending;
  expect(await on.received("Water the roses")).toBe(1);
  await expect.poll(on.held).toBe(1);
});

it("#5870: over SSH, an engine that is only busy keeps its connection, and nothing else stays open", async () => {
  const on = await onWire(false);
  const before = on.count("forward");
  on.line.stick();
  on.ask();
  await on.settle();
  on.waits.pass(ASK_MS);
  await on.settle();
  on.waits.pass(BESIDE_MS);
  expect(status(on)).toBe("connected");
  expect(on.held()).toBe(2);
  on.line.free();
  await expect.poll(on.held).toBe(1);
  expect(status(on)).toBe("connected");
  expect(on.count("forward")).toBe(before + 1);
});

it("#5870: over SSH, a quit while it asks leaves no SSH connection behind", async () => {
  const on = await onWire(false);
  on.line.stick();
  on.ask();
  await on.settle();
  on.waits.pass(ASK_MS);
  await on.settle();
  expect(on.held()).toBe(2);
  on.line.free();
  await on.runtime.close();
  expect(on.held()).toBe(0);
});

it.each([
  ["from before the pieces keeps its connection while a chat takes longer than 45 seconds", true],
  ["that sends pieces is let go after 45 seconds of silence", false],
] as const)("#5870: over SSH, an engine %s", async (_, older) => {
  const made = await added(
    // An engine that shows no key: what the app says to it can be read here.
    { streams: false, key: undefined },
    {
      open: showingNoKey((socketPath, url) => {
        const socket = throughSocket(socketPath, url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          const frame = JSON.parse(data) as { kind?: string; payload?: { parts?: true } };
          // An older engine reads nothing of what it doesn't know.
          if (older && frame.kind === "connection.understands") delete frame.payload!.parts;
          send(JSON.stringify(frame));
        };
        return socket;
      }),
    },
  );
  const { box, fake, runtime, shows, connected } = made;
  const line = await wire(
    new URL(box.owner.state.connection.gatewayUrl!).hostname,
    () => box.engine.port,
  );
  fake.say.leadsTo = line.port;
  // The time that passes is the test's from the next connection on, in whole milliseconds.
  let now = Math.ceil(performance.now());
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  const waits = heldWaits(PING_AFTER_MS, SILENT_MS % PING_AFTER_MS);
  await fake.drop();
  await shows((state) => state.connection.status !== "connected");
  await connected();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const forwards = () => fake.calls.filter((call) => call === "forward").length;
  const before = forwards();
  const { id } = runtime.client.state.bots[0]!;
  const { key } = botMainConversation(id, runtime.client.state.tasksByBot[id] ?? []);
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  if (older) line.slow();
  else line.stick();
  await window.apply({ type: "openSession", key });
  /** Up to a look at the connection, `ms` after the last one. */
  const passes = (ms: number) => {
    now += ms;
    waits.pass(ms);
  };
  if (!older) {
    for (let times = 0; times < 4; times++) passes(PING_AFTER_MS);
    expect(runtime.client.state.connection.status).toBe("connected");
    // The 45 seconds are over, and a look is due now.
    passes(SILENT_MS % PING_AFTER_MS);
    expect(runtime.client.state.connection.status).toBe("reconnecting");
    return line.free();
  }
  // The chat comes whole, and nothing of it shows but the bytes that came in.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  await settle();
  for (let gone = 0; gone < 2 * SILENT_MS; gone += PING_AFTER_MS) {
    line.trickle();
    await settle();
    passes(PING_AFTER_MS);
  }
  expect(runtime.client.state.connection.status).toBe("connected");
  line.free();
  await shows((state) => state.transcripts[key]?.status === "ready");
  expect(forwards()).toBe(before);
});
