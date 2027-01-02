// A machine reached from a Windows PC, where each dial is an `ssh` of its own: a real engine in this
// process, dialled by a stream each time, over a made-up transport. No `ssh` runs.
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import * as sockets from "../../src/host/machine-socket.ts";
import { machineTransport } from "../../src/main/machines/transport.ts";
import { engineWithKey } from "../key-engine.ts";
import { type boxTransport, chat, hostKey, until } from "./engine-box.ts";
import { fakes } from "./fake-programs.ts";
import { added, pc } from "./stream-pc.ts";

const PAGE = "https://login.tailscale.com/a/0example1";
const count = (fake: ReturnType<typeof boxTransport>, call: string) =>
  fake.calls.filter((each) => each === call).length;

it("#2195: a computer is added from a Windows PC with one code, made once the way there is open, and its key kept", async () => {
  const { box, fake, kept } = await added();
  expect(fake.calls.slice(-3)).toEqual(["status", "forward", "pair"]);
  expect(fake.codes).toHaveLength(1);
  expect((await box.devices()).map(({ name }) => name)).toEqual(["Study PC"]);
  expect(await kept()).toMatchObject({ name: "box", key: box.owner.engineKey });
});

it("#9544: a Windows PC works with an older engine that runs and has no key, and installs nothing over it", async () => {
  // As in showingNoKey, the engine has no /key page.
  const { throughStream } = sockets;
  const hidden = vi.spyOn(sockets, "throughStream");
  hidden.mockImplementation((dial, url, limit, opened) =>
    throughStream(dial, url.endsWith("/key") ? `${url}-none` : url, limit, opened),
  );
  onTestFinished(() => hidden.mockRestore());
  const there = { version: "0.2.195", running: true };
  const { fake, runtime } = await added({ there, key: undefined });
  expect(fake.calls).not.toContain("install");
  expect(runtime.client.state.connection.status).toBe("connected");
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

it.each([
  ["a connection drops", "words"],
  ["a connection drops", "answer"],
  ["the engine there restarts", "words"],
  ["the engine there restarts", "answer"],
  ["the engine there moves to another port", "words"],
  ["the engine there moves to another port", "answer"],
] as const)(
  "#2195: a message sent just as %s gets there once, with its %s lost",
  async (when, lost) => {
    const { box, fake, runtime, connected, shows } = await added();
    const { send, received } = await chat(runtime, box.owner);
    const stream = fake.dials.at(-1)!;
    if (lost === "words") stream.write = () => true;
    else stream.removeAllListeners("data").resume();
    const sent = send("Water the roses");
    if (lost === "answer") await received("Water the roses");
    const away = shows((state) => state.connection.status !== "connected");
    await (when === "a connection drops"
      ? fake.drop()
      : box.restart(undefined, when === "the engine there moves to another port"));
    await away;
    await connected();
    await sent;
    expect(await received("Water the roses")).toBe(1);
  },
);

it("#2195: a message without an answer is kept over tries that fail, and gets there once", async () => {
  const { box, fake, runtime, connected } = await added();
  const { send, received } = await chat(runtime, box.owner);
  fake.dials.at(-1)!.write = () => true;
  const sent = send("Water the roses");
  // The way there opens, and nothing answers in it.
  fake.say.leadsTo = 1;
  const forwards = count(fake, "forward");
  await fake.drop();
  await vi.waitFor(() => expect(count(fake, "forward")).toBeGreaterThan(forwards + 2));
  delete fake.say.leadsTo;
  await connected();
  await sent;
  expect(await received("Water the roses")).toBe(1);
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
  // As in showingNoKey, the engine has no /key page when the app looks after connecting.
  const { throughStream } = sockets;
  const hidden = vi.spyOn(sockets, "throughStream");
  hidden.mockImplementation((dial, url, limit, opened) =>
    throughStream(dial, url.endsWith("/key") ? `${url}-none` : url, limit, opened),
  );
  onTestFinished(() => hidden.mockRestore());
  const { box, fake, runtime, shows, kept } = await added({ key: undefined });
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
  expect(await kept()).not.toHaveProperty("key");
  hidden.mockRestore();
  Object.assign(fake.say, { down: false, key: box.owner.engineKey!, leadsTo });
  await runtime.remove();
  // Removal had to ask over SSH for the key again.
  expect(fake.codes).toHaveLength(2);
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

it("#2195: a code that ran out before an earlier engine asks to hear it once more isn't sent again", async () => {
  const heard: string[] = [];
  const earlier = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  onTestFinished(() => void earlier.close());
  await once(earlier, "listening");
  let dialled = 0;
  earlier.on("connection", (socket) => {
    dialled++;
    socket.on("message", (data) => {
      heard.push(String(data));
      vi.setSystemTime(Date.now() + 4.6 * 60_000);
      socket.send(JSON.stringify({ t: "refused", reason: "malformed" }));
    });
  });
  const { port: leadsTo } = earlier.address() as AddressInfo;
  const { runtime, run, fake } = await pc({ leadsTo, key: undefined });
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  expect((await run(() => runtime.add("box"))).status).toBe("stopped");
  expect(dialled).toBe(2);
  expect(heard).toEqual([expect.stringContaining(fake.codes[0]!)]);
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

it("#2195: a link opens the computer connected only for its own engine's key, not for one its name leads to since", async () => {
  const { box, fake, runtime } = await added();
  const other = await engineWithKey();
  const linkFor = (key: string) =>
    engineLink(`127.0.0.1:${box.engine.port}`, "ABCDEFGHJKLMNPQRSTUV", undefined, key);
  fake.say.leadsTo = other.port;
  const dialled = fake.dials.length;
  expect(await runtime.connect(linkFor(other.key), "window-one")).toEqual({ kind: "not-reached" });
  expect(await runtime.connect(linkFor(box.owner.engineKey!), "window-one")).toEqual({
    kind: "connected",
  });
  // Each would sign in on its own, by a check nobody is shown.
  expect(fake.dials).toHaveLength(dialled);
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

/** The computer in use, its engine started again without its key: it has none to show. */
async function lostKey() {
  const made = await added();
  const { box, shows } = made;
  const had = box.owner.engineKey!;
  await box.restart(() => rmSync(join(box.home, "lan"), { recursive: true, force: true }));
  const noKey = () =>
    shows(
      ({ connection: { wait } }) => wait?.gaveUp?.why === "key" && wait.gaveUp.found === "none",
    );
  await noKey();
  await until(box.owner.store, (state) => state.connection.status === "connected");
  delete made.fake.say.key;
  return { ...made, had, noKey };
}

it("#7445: a computer that lost its key has a new one made over SSH, and is connected again by it", async () => {
  const { box, fake, runtime, connected, kept, had } = await lostKey();
  await vi.waitFor(() => expect(fake.calls.at(-1)).toBe("close"));
  const before = fake.calls.length;
  expect(await runtime.makeKey(undefined, "window-one")).toEqual({ state: "done" });
  await connected();
  // The lost connection already closed. The new one is still carrying this session.
  expect(fake.calls.slice(before)).toEqual(["new-key", "status", "forward", "pair"]);
  expect(fake.dials.at(-1)?.destroyed).toBe(false);
  const { key } = fake.say;
  expect(key).not.toBe(had);
  await vi.waitFor(async () => expect(await kept()).toMatchObject({ name: "box", key }));
  // Its sign-in for the lost key is over there.
  await vi.waitFor(async () => expect(await box.devices()).toHaveLength(1));
});

it.each(["before", "after"])(
  "#7445: another installation %s renewal never takes over the kept computer",
  async (when) => {
    const { box, fake, runtime, kept, had } = await lostKey();
    const other = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
    const codes = fake.codes.length;
    if (when === "before") fake.say.engineId = other;
    else {
      const run = fake.transport.run;
      fake.transport.run = async (...args) => {
        const answer = await run(...args);
        if (fake.calls.at(-1) === "new-key") fake.say.engineId = other;
        return answer;
      };
    }
    expect(await runtime.makeKey()).toEqual({ state: "other-installation" });
    expect(fake.say.key !== undefined).toBe(when === "after");
    expect(fake.codes).toHaveLength(codes);
    expect(await kept()).toMatchObject({ engineId: box.engine.engineId, key: had });
    expect(await box.devices()).toHaveLength(1);
  },
);

it("#7445: an unanswered key check or a replacement leaves the live connection alone", async () => {
  const { fake, runtime, box } = await added();
  const devices = await box.devices();
  const codes = fake.codes.length;
  fake.say.down = true;
  expect(await runtime.makeKey()).toEqual({ state: "key-unconfirmed" });
  fake.say.down = false;
  fake.say.engineId = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
  expect(await runtime.makeKey()).toEqual({ state: "other-installation" });
  expect(runtime.client.state.connection.status).toBe("connected");
  expect(fake.codes).toHaveLength(codes);
  expect(await box.devices()).toEqual(devices);
});

it("#7445: a new key whose answer got lost is found by the same press, and by the next after a stop midway", async () => {
  const cut = await lostKey();
  cut.fake.say.newKey = "cut";
  expect(await cut.runtime.makeKey()).toEqual({ state: "done" });
  await cut.connected();

  const { fake, runtime, connected, shows, run } = await lostKey();
  fake.say.newKey = "held";
  const making = runtime.makeKey();
  await vi.waitFor(() => expect(fake.say.key).toBeDefined());
  runtime.cancelConnectAgain();
  expect(await making).toEqual({ state: "stopped" });
  expect(runtime.client.state.connection.machine?.list?.[0]?.failed).toBeUndefined();
  // It shows a key this app doesn't know, so only a press signs in there.
  await shows(
    ({ connection: { wait } }) => wait?.gaveUp?.why === "key" && wait.gaveUp.found === "other",
  );
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  await connected();
  expect(count(fake, "new-key")).toBe(1);
});

it("#7445: a computer that can't make a new key says so to the press, and stays as it was", async () => {
  const { box, fake, runtime, noKey, kept, had } = await lostKey();
  fake.say.newKey = "refused";
  expect(await runtime.makeKey()).toEqual({ state: "no-new-key" });
  await noKey();
  expect(runtime.client.state.connection.machine?.list?.[0]?.failed).toBeUndefined();
  expect(await kept()).toMatchObject({ name: "box", key: had });
  expect(await box.devices()).toHaveLength(1);
  expect(await runtime.makeKey("home-gone")).toEqual({ state: "not-found" });
});

it.each<[string, (fake: ReturnType<typeof boxTransport>) => void, object]>([
  [
    "is off",
    ({ say }) => (say.down = "ssh: connect to host box.example port 22: Connection refused\n"),
    { state: "unreachable" },
  ],
  [
    "doesn't let this one sign in",
    ({ say }) => (say.down = "Permission denied (publickey).\n"),
    { state: "sign-in-failed" },
  ],
  [
    "shows another SSH key than the one known",
    ({ say, kept }) => {
      kept.push(hostKey("one").line);
      say.shows = "two";
    },
    { state: "ssh-failed", hostKey: true },
  ],
])(
  "#7445: a computer that %s makes no new key, and its page says why, as after Connect again",
  async (_when, stops, why) => {
    const { fake, runtime, kept, had } = await lostKey();
    const codes = fake.codes.length;
    stops(fake);
    expect(await runtime.makeKey()).toMatchObject(why);
    expect(runtime.client.state.connection.machine?.list?.[0]?.failed).toMatchObject(why);
    // Nothing got there: no key was made, and no code was given.
    expect(fake.say.key).toBeUndefined();
    expect(fake.codes).toHaveLength(codes);
    expect(await kept()).toMatchObject({ name: "box", key: had });
  },
);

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
