// A message on its way as the connection drops, whose sign-in that computer's engine then ends, or a
// link takes the place of: what is said of it once the app got a new one. A real host and a real
// engine in this process, over a made-up transport. No `ssh` runs.
import { unansweredSend } from "@clawtrate/core";
import { BACK, createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import { readdirSync, rmSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";

import * as sockets from "../../src/host/machine-socket.ts";
import { chat, type engineBox, heldWaits, type Say, until } from "./engine-box.ts";
import { added } from "./stream-pc.ts";

/** The wire to an engine: what of it is `lost`, and `cut` ends all on it. */
async function wire(port: () => number) {
  const open = new Set<Socket>();
  const is = {
    port: 0,
    lost: null as "words" | "answer" | null,
    cut: () => open.forEach((socket) => socket.destroy()),
  };
  const server = createServer((app) => {
    const engine = connect(port(), "127.0.0.1");
    for (const [from, to, loses] of [
      [app, engine, "words"],
      [engine, app, "answer"],
    ] as const) {
      open.add(from);
      from.on("data", (data) => {
        if (is.lost !== loses) to.write(data);
      });
      from.on("error", () => {});
      from.once("close", () => {
        open.delete(from);
        to.destroy();
      });
    }
  });
  onTestFinished(() => {
    is.cut();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  is.port = (server.address() as AddressInfo).port;
  return is;
}

type Frame = {
  t: string;
  id?: string;
  kind?: string;
  taskId?: string;
  payload?: Record<string, unknown>;
};
/**
 * What the app writes to that computer's engine from now on, once it showed its key. `stops` takes
 * a frame in place of its going there.
 */
function writes() {
  const is = { frames: [] as string[], stops: (_frame: Frame, _socket: WebSocket) => false };
  const { send } = WebSocket.prototype;
  const spy = vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (
    this: WebSocket,
    ...given
  ) {
    // The app's own, once the engine showed its key there; the box's owner dials it by its port.
    if (this.url === "ws://engine/ws" && typeof given[0] === "string") {
      is.frames.push(given[0]);
      if (is.stops(JSON.parse(given[0]) as Frame, this)) return;
    }
    return send.apply(this, given);
  });
  onTestFinished(() => spy.mockRestore());
  const of = (kind: string) =>
    is.frames.map((each) => JSON.parse(each) as Frame).filter((each) => each.kind === kind);
  return Object.assign(is, { of });
}

/** "Water the roses", sent to a bot there as the wire loses it or its answer, and then the wire. */
async function sent(
  streams: boolean,
  lost: "words" | "answer",
  boxed?: Parameters<typeof engineBox>[0],
  say: Say = {},
) {
  const made = await added({ streams, ...say }, { boxed });
  const { box, fake, runtime, shows, connected } = made;
  const to = await wire(() => box.engine.port);
  const app = writes();
  fake.say.leadsTo = to.port;
  await fake.drop();
  await shows((state) => state.connection.status !== "connected");
  await connected();
  const { send, received } = await chat(runtime, box.owner);
  to.lost = lost;
  const outcome = send("Water the roses").then(
    () => "sent",
    (error: Error) => (unansweredSend(error) ? "in the chat" : error.message),
  );
  if (lost === "answer") await received("Water the roses");
  else await new Promise((resolve) => setTimeout(resolve, 100));
  return { ...made, to, app, outcome };
}

/** How often that computer's engine holds "Water the roses", once a later message came there. */
async function copies({ box, runtime }: Awaited<ReturnType<typeof sent>>) {
  // Opened again: a new sign-in there opens no chat by itself.
  const { send, received } = await chat(runtime, box.owner);
  await send("And the beans");
  expect(await received("And the beans")).toBe(1);
  return Object.values(box.owner.state.transcripts)
    .flatMap(({ items }) => items)
    .filter(({ role, blocks }) => role === "user" && JSON.stringify(blocks).includes("Water the"))
    .length;
}

const systems = [
  ["a PC", true],
  ["a Mac", false],
] as const;
const cases = [
  ["that never came is given back as one that didn't", "words", BACK.lost, 0],
  ["whose answer was lost stays in the chat once, not given back", "answer", "in the chat", 1],
] as const;

it.each(cases.flatMap((each) => systems.map((system) => [...each, ...system] as const)))(
  "#5762: after an ended sign-in and Connect again, a message %s",
  async (_, lost, said, held, _system, streams) => {
    const made = await sent(streams, lost);
    const { box, runtime, run, shows, connected, to, outcome } = made;
    const [device] = await box.devices();
    await box.owner.call("device.revoke", { deviceId: device!.id });
    to.lost = null;
    to.cut();
    // The app hears of it by itself, before the press.
    await shows((state) => state.connection.machine?.kept?.revoked === true);
    expect((await run(() => runtime.connectAgain())).status).toBe("done");
    await connected();
    expect(await outcome).toBe(said);
    expect(await copies(made)).toBe(held);
  },
);

it.each(cases)(
  "#5762: where Connect again is what finds the sign-in ended, a message %s",
  async (_, lost, said, held) => {
    const made = await sent(true, lost);
    const { box, fake, runtime, run, shows, connected, to, outcome } = made;
    fake.say.down = true;
    to.cut();
    await shows((state) => state.connection.status === "reconnecting");
    const [device] = await box.devices();
    await box.owner.call("device.revoke", { deviceId: device!.id });
    expect(runtime.client.state.connection.machine?.kept?.revoked).not.toBe(true);
    fake.say.down = false;
    to.lost = null;
    expect((await run(() => runtime.connectAgain())).status).toBe("done");
    await connected();
    expect(await outcome).toBe(said);
    expect(await copies(made)).toBe(held);
  },
);

it("#5762: a computer's link takes the ended sign-in's place, and a message that never came is given back as one that didn't", async () => {
  const made = await sent(true, "words");
  const { box, runtime, shows, connected, to, outcome } = made;
  const [device] = await box.devices();
  await box.owner.call("device.revoke", { deviceId: device!.id });
  to.lost = null;
  to.cut();
  await shows((state) => state.connection.machine?.kept?.revoked === true);
  const { code } = (await box.owner.call("device.code.create", { host: null })) as { code: string };
  const link = engineLink(`127.0.0.1:${box.engine.port}`, code, undefined, box.owner.engineKey!);
  await runtime.connect(link, "window-one", runtime.client.state.botHomeId!);
  await connected();
  expect(await outcome).toBe(BACK.lost);
  expect(await copies(made)).toBe(0);
});

it("#5762: where the new sign-in may not see the chat, a message that came is given back as one that may have", async () => {
  const { box, runtime, run, shows, to, outcome } = await sent(true, "answer", { people: true });
  const [device] = await box.devices();
  await box.owner.call("device.revoke", { deviceId: device!.id });
  // Once Sam is there, a device whose code names nobody is shown nothing until the owner says whose
  // it is.
  const invite = { name: "Sam", role: "member" };
  const { code } = (await box.owner.call("person.invite", invite)) as { code: string };
  const sam = createEngineClient({
    pair: { code, name: "Sam's phone" },
    onPaired() {},
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => sam.stop());
  void sam.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
  await until(sam.store, (state) => state.connection.status === "connected");
  to.lost = null;
  to.cut();
  await shows((state) => state.connection.machine?.kept?.revoked === true);
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  expect(await outcome).toBe(BACK.unsure);
  expect(runtime.client.state.bots).toEqual([]);
});

/** What pastes a link that computer's engine made now on its page. */
async function pastes({ box, runtime }: Awaited<ReturnType<typeof sent>>) {
  const { code } = (await box.owner.call("device.code.create", { host: null })) as { code: string };
  const link = engineLink(`127.0.0.1:${box.engine.port}`, code, undefined, box.owner.engineKey!);
  return () => runtime.connect(link, "window-one", runtime.client.state.botHomeId!);
}
/** A message sent as the connection goes, whose sign-in there still holds, and a link to paste. */
async function linked(lost: "words" | "answer", say?: Say) {
  const made = await sent(true, lost, undefined, say);
  // The app's own tries wait: the link is what gets in.
  const waits = heldWaits(20, 40, 80, 4_000);
  made.to.cut();
  await made.shows((state) => state.connection.status === "reconnecting");
  made.to.lost = null;
  return { ...made, waits, paste: await pastes(made) };
}

it.each(cases)(
  "#5762: where a computer's link takes the place of a sign-in that still holds, a message %s",
  async (_, lost, said, held) => {
    const made = await linked(lost);
    const { app, connected, outcome, paste } = made;
    expect(await paste()).toEqual({ kind: "connected" });
    await connected();
    expect(await outcome).toBe(said);
    // Closed there first: what the connection before still carried can't come after that.
    const [{ id, payload }, ...more] = app.of("message.send") as [Frame, ...Frame[]];
    expect(more).toEqual([]);
    expect(app.of("message.settle").map((each) => each.payload)).toEqual([
      { taskId: payload!.taskId, commandId: id },
    ]);
    expect(await copies(made)).toBe(held);
  },
);

it("#5762: where the engine doesn't say what became of a message, its link connects all the same, and the message is given back in seconds as one that may have come", async () => {
  const { app, connected, outcome, paste, waits } = await linked("words");
  app.stops = ({ kind }) => kind === "message.settle";
  expect(await paste()).toEqual({ kind: "connected" });
  await connected();
  await vi.waitFor(() => expect(app.of("message.settle")).toHaveLength(1));
  waits.pass(4_000);
  expect(await outcome).toBe(BACK.unsure);
  expect(app.of("message.send")).toHaveLength(1);
});

it("#5762: where the connection by a link goes before the engine says what became of a message, it is given back at once as one that may have come", async () => {
  const { app, outcome, paste } = await linked("words");
  app.stops = ({ kind }, socket) => {
    if (kind !== "message.settle") return false;
    socket.terminate();
    return true;
  };
  expect(await paste()).toEqual({ kind: "connected" });
  // The four seconds never pass here.
  expect(await outcome).toBe(BACK.unsure);
  expect(app.of("message.settle")).toHaveLength(1);
  expect(app.of("message.send")).toHaveLength(1);
});

it("#5762: where a link takes an ended sign-in's place and the engine doesn't send the chat, a message is given back in seconds as one that may have come", async () => {
  const made = await sent(true, "words");
  const { box, shows, connected, to, app, outcome } = made;
  const [device] = await box.devices();
  await box.owner.call("device.revoke", { deviceId: device!.id });
  to.lost = null;
  to.cut();
  await shows((state) => state.connection.machine?.kept?.revoked === true);
  const paste = await pastes(made);
  const waits = heldWaits(4_000);
  const { taskId } = app.of("message.send")[0]!.payload!;
  let asked = 0;
  app.stops = (frame) => {
    if (frame.t !== "follow" || frame.taskId !== taskId) return false;
    asked += 1;
    return true;
  };
  expect(await paste()).toEqual({ kind: "connected" });
  await connected();
  await vi.waitFor(() => expect(asked).toBeGreaterThan(0));
  waits.pass(4_000);
  expect(await outcome).toBe(BACK.unsure);
  expect(app.of("message.send")).toHaveLength(1);
});

it("#5762: an engine whose key was never kept isn't asked about a message, which is given back as one that may have come", async () => {
  // It has no page to show its key at until the link is pasted, so the app keeps none.
  const { throughStream } = sockets;
  const hidden = vi.spyOn(sockets, "throughStream");
  hidden.mockImplementation((dial, url, limit, opened) =>
    throughStream(dial, url.endsWith("/key") ? `${url}-none` : url, limit, opened),
  );
  onTestFinished(() => hidden.mockRestore());
  const { app, connected, kept, outcome, paste } = await linked("answer", { key: undefined });
  expect(await kept()).not.toHaveProperty("key");
  hidden.mockRestore();
  expect(await paste()).toEqual({ kind: "connected" });
  await connected();
  expect(await outcome).toBe(BACK.unsure);
  // Only what goes to the engine that showed its key is seen here.
  expect(app.frames).not.toEqual([]);
  expect(app.frames.join("\n")).not.toContain("message-send:");
});

it.each([
  ["", "", "never came", "words", false, false],
  ["", "", "came", "answer", false, false],
  ["", " with the same key", "came", "answer", false, true],
  ["ends the sign-in and then ", "", "never came", "words", true, false],
  ["ends the sign-in and then ", "", "came", "answer", true, false],
  ["ends the sign-in and then ", " with the same key", "came", "answer", true, true],
] as const)(
  "#5762: once the engine there %sis replaced by a new one%s, a message that %s is given back as one that may have come, and the new one is told nothing of it",
  async (_, _key, _came, lost, endedFirst, sameKey) => {
    const { box, fake, runtime, run, shows, to, app, outcome } = await sent(true, lost);
    if (endedFirst) {
      const [device] = await box.devices();
      await box.owner.call("device.revoke", { deviceId: device!.id });
      to.lost = null;
      to.cut();
      await shows((state) => state.connection.machine?.kept?.revoked === true);
    }
    fake.say.down = true;
    to.cut();
    if (!endedFirst) await shows((state) => state.connection.status === "reconnecting");
    const had = box.owner.engineKey!;
    const { engineId } = box.engine;
    await box.restart(() => {
      for (const name of readdirSync(box.home))
        if (!sameKey || name !== "lan") rmSync(join(box.home, name), { recursive: true });
    });
    await until(
      box.owner.store,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayId === box.engine.engineId,
    );
    expect(box.engine.engineId).not.toBe(engineId);
    expect(box.owner.engineKey === had).toBe(sameKey);
    Object.assign(fake.say, { down: false, key: box.owner.engineKey! });
    to.lost = null;
    const { id, payload } = app.of("message.send")[0]!;
    const before = app.frames.length;
    expect((await run(() => runtime.connectAgain())).status).toBe("done");
    expect(await outcome).toBe(BACK.unsure);
    const told = app.frames.slice(before).join("\n");
    expect(told).not.toBe("");
    for (const its of [id!, String(payload!.taskId), "Water the roses"])
      expect(told).not.toContain(its);
  },
);

it("#5762: where the engine shows another key by then, it isn't asked about a message, which is given back as one that may have come", async () => {
  const { box, fake, runtime, run, shows, connected, to, app, outcome } = await sent(
    true,
    "answer",
  );
  fake.say.down = true;
  to.cut();
  await shows((state) => state.connection.status === "reconnecting");
  const had = box.owner.engineKey!;
  const { engineId } = box.engine;
  // Its key is lost there, and it makes another.
  await box.restart(() => rmSync(join(box.home, "lan"), { recursive: true }));
  await until(box.owner.store, (state) => state.connection.status === "connected");
  const { key } = (await box.owner.call("key.renew", {})) as { key: string };
  expect(key).not.toBe(had);
  expect(box.engine.engineId).toBe(engineId);
  Object.assign(fake.say, { down: false, key });
  to.lost = null;
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  await connected();
  expect(await outcome).toBe(BACK.unsure);
  expect(app.of("message.settle")).toEqual([]);
  expect(app.of("message.send")).toHaveLength(1);
});
