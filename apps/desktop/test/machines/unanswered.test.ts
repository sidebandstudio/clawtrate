// A message on its way as the connection drops, whose sign-in that computer's engine then ends: what
// is said of it once Connect again got a new one. A real host and a real engine in this process, over
// a made-up transport. No `ssh` runs.
import { unansweredSend } from "@clawtrate/core";
import { BACK, createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";

import { chat, type engineBox, seedBox, until } from "./engine-box.ts";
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

/** "Water the roses", sent to a bot there as the wire loses it or its answer, and then the wire. */
async function sent(
  streams: boolean,
  lost: "words" | "answer",
  boxed?: Parameters<typeof engineBox>[0],
) {
  const made = await added({ streams }, { boxed });
  const { box, fake, runtime, shows, connected } = made;
  const to = await wire(() => box.engine.port);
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
  return { ...made, to, outcome };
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

it.each(cases)(
  "#5762: where a computer's link takes the place of a sign-in that still holds, a message %s",
  async (_, lost, said, held) => {
    const made = await sent(true, lost);
    const { box, fake, runtime, shows, connected, to, outcome } = made;
    const [before] = await box.devices();
    fake.say.down = true;
    to.cut();
    await shows((state) => state.connection.status === "reconnecting");
    const { code } = (await box.owner.call("device.code.create", { host: null })) as {
      code: string;
    };
    const link = engineLink(`127.0.0.1:${box.engine.port}`, code, undefined, box.owner.engineKey!);
    Object.assign(fake.say, { down: false });
    to.lost = null;
    await runtime.connect(link, "window-one", runtime.client.state.botHomeId!);
    await connected();
    expect(await outcome).toBe(said);
    expect(await copies(made)).toBe(held);
    const [device, ...others] = await box.devices();
    expect(others).toEqual([]);
    expect(device!.id).not.toBe(before!.id);
  },
);

const ends = [
  ["", false],
  ["ends the sign-in and then ", true],
] as const;
it.each(
  ends.flatMap(([how, endedFirst]) =>
    (["words", "answer"] as const).map(
      (lost) => [how, lost === "words" ? "never came" : "came", lost, endedFirst] as const,
    ),
  ),
)(
  "#5762: once the engine there %sis replaced by a new one, a message to it that %s is given back as one that may have come, and the new one gets nothing of it",
  async (_, _came, lost, endedFirst) => {
    const { box, fake, runtime, run, shows, connected, to, outcome } = await sent(true, lost);
    const was = box.engine.engineId;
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
    await box.restart(() => rmSync(box.home, { recursive: true, force: true }));
    await until(
      box.owner.store,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayId === box.engine.engineId,
    );
    Object.assign(fake.say, { down: false, key: box.owner.engineKey! });
    to.lost = null;
    // As the windows are told: with the engine it was, once none of the app's computers is that one.
    const told = shows((state) => state.newEngine && state);
    expect((await run(() => runtime.connectAgain())).status).toBe("done");
    expect(await outcome).toBe(BACK.unsure);
    const { newEngine, connection, botHomes } = await told;
    expect(newEngine).toEqual({ id: expect.any(String), name: "box", was });
    expect([connection.gatewayId, ...(botHomes ?? []).map((home) => home.gatewayId)]).not.toContain(
      was,
    );
    await seedBox(box.owner);
    await connected();
    const { send, received } = await chat(runtime, box.owner);
    await send("And the beans");
    expect(await received("And the beans")).toBe(1);
    expect(JSON.stringify(box.owner.state.transcripts)).not.toContain("Water the roses");
  },
);
