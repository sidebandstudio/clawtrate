// A computer reached over SSH whose connection died and still looks open (#5870): the app asks its
// engine, and with no answer looks over an SSH connection of its own, as the forward in use may be
// what died. A real host and a real engine in this process, over a made-up transport. No `ssh` runs.
import { ASK_MS, BESIDE_MS } from "@clawtrate/engine-client";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { expect, it, onTestFinished } from "vitest";

import { chat, heldWaits } from "./engine-box.ts";
import { added } from "./stream-pc.ts";

/** The wire to an engine: `die` keeps what is open on it open and carries nothing more there. */
async function wire(host: string, port: () => number) {
  const open = new Set<Socket>();
  /** Set while the engine is stuck: what is sent waits, on every connection. */
  let stuck = false;
  const server = createServer((app) => {
    const engine = connect(port(), host);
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
