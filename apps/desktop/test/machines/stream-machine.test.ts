// A machine reached from a Windows PC, where each dial is an `ssh` of its own: a real engine in this
// process, dialled by a stream each time, over a made-up transport. No `ssh` runs.
import type { SecretBox } from "@clawtrate/core/node";
import type { ClawtrateState } from "@clawtrate/core";
import { createEngineClient, type EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import { rmSync } from "node:fs";
import type { Transport } from "@clawtrate/machines";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import { sealedMachineStore, withMachines } from "../../src/host/machines.ts";
import { withOtherComputer } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { machineTransport } from "../../src/main/machines/transport.ts";
import { engineWithKey } from "../key-engine.ts";
import { agents, boxTransport, engineBox, PKG, seedBox, until, type Say } from "./engine-box.ts";
import { fakes } from "./fake-programs.ts";

const PAGE = "https://login.tailscale.com/a/0example1";
const plainBox: SecretBox = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8"),
  decrypt: async (data) => Buffer.from(data).toString("utf8"),
};

/** The app on a Windows PC, and a computer with one bot, Ada, that it can reach. */
async function pc(
  say: Say = {},
  more: { joinWaitMs?: number; forward?: Transport["forward"] } = {},
) {
  const box = await engineBox();
  await seedBox(box.owner);
  const fake = boxTransport(box, { streams: true, key: box.owner.engineKey!, ...say });
  const path = join(tempDir("kept-"), "machine");
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("pc-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => local.stop());
  const runtime = await withMachines({
    computers: await withOtherComputer({
      local,
      store: { load: async () => null, save: async () => true },
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
      deviceName: "Study PC",
    }),
    transport: { ...fake.transport, ...(more.forward && { forward: more.forward }) },
    store: sealedMachineStore(path, plainBox),
    pkg: PKG,
    deviceName: "Study PC",
    revokeWaitMs: 2_000,
    retryFirstMs: 20,
    quietRetryMs: 50,
    ...(more.joinWaitMs !== undefined && { joinWaitMs: more.joinWaitMs }),
  });
  onTestFinished(() => runtime.close());
  const shows = <T>(pick: (state: ClawtrateState) => T | undefined | false) =>
    until(runtime.client.store, pick);
  return {
    box,
    fake,
    runtime,
    shows,
    kept: () => sealedMachineStore(path, plainBox).load(),
    /** Presses, and how that run ends. */
    async run(press: () => unknown) {
      const before = runtime.client.state.connection.machine?.run;
      press();
      return shows(({ connection: { machine } }) => {
        const run = machine?.run;
        return run != null && run !== before && run.status !== "running" && run;
      });
    },
    connected: () =>
      shows(
        (state) =>
          state.connection.status === "connected" &&
          state.connection.machine?.kept?.current === true &&
          state.bots.some((bot) => bot.name === "Ada"),
      ),
    waiting: () => shows((state) => state.connection.machine?.check?.state === "waiting"),
  };
}
/** The same, with that computer added and in use. */
async function added(say?: Say, more?: Parameters<typeof pc>[1]) {
  const made = await pc(say, more);
  expect((await made.run(() => made.runtime.add("box"))).status).toBe("done");
  await made.connected();
  return made;
}
const count = (fake: ReturnType<typeof boxTransport>, call: string) =>
  fake.calls.filter((each) => each === call).length;

it("#2195: a computer is added from a Windows PC with one code, made once the way there is open, and its key kept", async () => {
  const { box, fake, kept } = await added();
  expect(fake.calls.slice(-3)).toEqual(["status", "forward", "pair"]);
  expect(fake.codes).toHaveLength(1);
  expect((await box.devices()).map(({ name }) => name)).toEqual(["Study PC"]);
  expect(await kept()).toMatchObject({ name: "box", key: box.owner.engineKey });
});

it("#2195: the app's own transport carries an Add and a new connection, by a stand-in `ssh -W` for each", async () => {
  const program = fakes(undefined, true);
  const { box, fake, connected } = await added(undefined, {
    forward: machineTransport({ env: program.env(), home: program.home, platform: "win32" })
      .forward,
  });
  // One asks whether the engine is there, and one brings the code.
  const dialled = () => program.calls().filter(({ args }) => args.includes("-W")).length;
  expect(dialled()).toBe(2);
  expect(fake.codes).toHaveLength(1);
  await box.restart();
  await vi.waitFor(() => expect(dialled()).toBeGreaterThanOrEqual(4));
  await connected();
  expect(fake.codes).toHaveLength(1);
  expect(await box.devices()).toHaveLength(1);
});

it("#2195: it connects again by itself, with no code, once a connection drops and once the engine there restarts", async () => {
  const { box, fake, connected, shows } = await added();
  for (const goes of [() => fake.drop(), () => box.restart()]) {
    const forwards = count(fake, "forward");
    const away = shows((state) => state.connection.status !== "connected");
    await goes();
    await away;
    await connected();
    expect(count(fake, "forward")).toBeGreaterThan(forwards);
  }
  expect(fake.codes).toHaveLength(1);
  expect(await box.devices()).toHaveLength(1);
});

it("#2195: Connect again makes a code only once the engine there says that sign-in is over", async () => {
  const { box, fake, runtime, run, connected, shows } = await added();
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  expect(fake.codes).toHaveLength(1);
  await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
  await shows((state) => state.connection.machine?.kept?.revoked === true);
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  await connected();
  expect(fake.codes).toHaveLength(2);
  expect(await box.devices()).toHaveLength(1);
});

it("#2195: a dial that Tailscale's check holds shows its page and waits past a dial's own time, and that very dial goes on", async () => {
  const answered = Promise.withResolvers<"approved" | "expired">();
  const check = { link: PAGE, answered: answered.promise, at: "dial" };
  const { fake, runtime, run, waiting, connected } = await pc({ check }, { joinWaitMs: 1_000 });
  const ended = run(() => runtime.add("box"));
  await waiting();
  expect(runtime.checkLink()).toBe(PAGE);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(runtime.checkLink()).toBe(PAGE);
  expect(fake.dials).toHaveLength(1);
  answered.resolve("approved");
  expect((await ended).status).toBe("done");
  expect(runtime.checkLink()).toBeNull();
  await connected();
  expect(fake.dials).toHaveLength(1);
});

it("#2195: a sign-in longer than the join's own wait, with nothing shown of it, still gets in, by a code and by the session kept", async () => {
  const { fake, runtime, run, connected } = await pc({ signInMs: 900 }, { joinWaitMs: 500 });
  expect((await run(() => runtime.add("box"))).status).toBe("done");
  await connected();
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  await connected();
  expect(fake.codes).toHaveLength(1);
});

it("#2195: once a stream opened, an engine that says nothing has the join's own wait and no more", async () => {
  const silent = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  onTestFinished(() => void silent.close());
  await once(silent, "listening");
  const { port: leadsTo } = silent.address() as AddressInfo;
  const { runtime, run } = await pc({ leadsTo, key: undefined }, { joinWaitMs: 500 });
  const start = Date.now();
  expect((await run(() => runtime.add("box"))).status).toBe("stopped");
  expect(Date.now() - start).toBeLessThan(5_000);
});

it("#2195: a removal of a computer with no key kept checks the key said over SSH before it signs in there", async () => {
  const { box, fake, runtime, shows, kept } = await added({ key: undefined });
  expect(await kept()).not.toHaveProperty("key");
  const asked: (string | undefined)[] = [];
  const other = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  other.on("connection", (socket, request) => {
    asked.push(request.url);
    socket.terminate();
  });
  onTestFinished(() => void other.close());
  await once(other, "listening");
  const { port: leadsTo } = other.address() as AddressInfo;
  fake.say.down = true;
  await fake.drop();
  await shows((state) => state.connection.status !== "connected");
  Object.assign(fake.say, { down: false, key: box.owner.engineKey!, leadsTo });
  await runtime.remove();
  // The page an engine shows its key at, and never the one a sign-in goes to.
  expect(asked).toEqual(["/key"]);
});

it("#2195: a code that a check held near its five minutes is never sent, and the next press sends a new one", async () => {
  const answered = Promise.withResolvers<"approved" | "expired">();
  const check = { link: PAGE, answered: answered.promise, at: "dial" };
  const { box, fake, runtime, run, waiting, connected } = await pc({ check });
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const ended = run(() => runtime.add("box"));
  await waiting();
  vi.setSystemTime(Date.now() + 4.6 * 60_000);
  answered.resolve("approved");
  expect((await ended).status).toBe("stopped");
  expect(await box.devices()).toEqual([]);
  // Its engine still takes that code: nobody used it.
  const other = createEngineClient({
    pair: { code: fake.codes[0]!, name: "Tablet" },
    onPaired() {},
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => other.stop());
  void other.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
  await until(other.store, (state) => state.connection.status === "connected");

  delete fake.say.check;
  expect((await run(() => runtime.add("box"))).status).toBe("done");
  await connected();
  expect(fake.codes).toHaveLength(2);
});

it("#2195: a check on a dial left unanswered ends the try, and is said to have ended", async () => {
  const answered = Promise.withResolvers<"approved" | "expired">();
  const check = { link: PAGE, answered: answered.promise, at: "dial" };
  const { box, runtime, run, waiting } = await pc({ check });
  const ended = run(() => runtime.add("box"));
  await waiting();
  answered.resolve("expired");
  expect((await ended).status).toBe("stopped");
  expect(runtime.client.state.connection.machine?.check?.state).toBe("ended");
  expect(await box.devices()).toEqual([]);
});

it("#2195: a quit while a check holds a dial ends that dial", async () => {
  const check = { link: PAGE, answered: new Promise<never>(() => {}), at: "dial" };
  const { fake, runtime, waiting } = await pc({ check });
  runtime.add("box");
  await waiting();
  await runtime.close();
  expect(fake.dials.map((stream) => stream.destroyed)).toEqual([true]);
  expect(fake.calls.at(-1)).toBe("close");
});

it("#2195: an engine that doesn't show the key said over SSH, or the one kept, is told nothing over a stream", async () => {
  const stranger = await engineWithKey();
  const first = await pc({ leadsTo: stranger.port });
  const run = await first.run(() => first.runtime.add("box"));
  expect(run.results.connect).toEqual({ state: "key", found: "other" });
  expect(await first.kept()).toBeNull();

  const { fake, runtime, box, shows, connected, run: press } = await added();
  fake.say.leadsTo = stranger.port;
  await fake.drop();
  await shows((state) => state.connection.wait?.gaveUp?.why === "key");
  // A press has the key said again: the same one, so no code goes to whoever answers.
  const again = await press(() => runtime.connectAgain());
  expect(again.results.connect).toEqual({ state: "key", found: "other" });
  expect(stranger.heard).toEqual([]);
  delete fake.say.leadsTo;
  await connected();
  expect(await box.devices()).toHaveLength(1);
});

it("#2195: Connect again signs in anew, over streams too, on an engine whose key said over SSH is a new one", async () => {
  const { box, fake, runtime, run, connected, kept, shows } = await added();
  // Its key is lost there, and it makes another.
  const lost = async () => rmSync(join(box.home, "lan"), { recursive: true, force: true });
  await box.restart(lost());
  await shows((state) => state.connection.wait?.gaveUp?.why === "key");
  await until(box.owner.store, (state) => state.connection.status === "connected");
  const { key } = (await box.owner.call("key.renew", {})) as { key: string };
  fake.say.key = key;
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  await connected();
  expect(fake.codes).toHaveLength(2);
  await vi.waitFor(async () => expect(await kept()).toMatchObject({ name: "box", key }));
});

it("#2195: its engine's update checks the key over a stream first, and a removal ends this PC's sign-in there", async () => {
  const { box, fake, runtime } = await added();
  fake.calls.length = 0;
  fake.say.update = Promise.resolve({ refused: "busy" });
  runtime.updateEngine(runtime.client.state.botHomeId!, true);
  await until(runtime.client.store, ({ engineUpdate }) => engineUpdate?.phase === "failed");
  expect(fake.calls).toEqual(["status", "forward", "close", "update"]);
  expect(runtime.client.state.engineUpdate).toMatchObject({ reason: "busy", ssh: "ran" });

  expect(await runtime.remove()).toMatchObject({ state: "removed" });
  expect(fake.devicesAtRemoval).toEqual([[]]);
  expect(await box.devices()).toEqual([]);
  expect(fake.codes).toHaveLength(1);
});
