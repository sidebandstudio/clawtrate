// Cancel while the way to a computer is still opening, on a PC, where each dial is an `ssh` of its
// own, and on a Mac, where one `ssh` holds the way: a real host and a real engine in this process,
// over a made-up transport. No `ssh` runs.
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type AddressInfo, connect, createServer } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { tempDir } from "../../../../test/temp-dir.ts";
import { answering, chat, engineBox, heldWaits, until } from "./engine-box.ts";
import { added, pc } from "./stream-pc.ts";

type Made = Awaited<ReturnType<typeof pc>>;

/** A door before an engine: what dials it waits there until `open`, and only one still there is led on. */
async function door(port: () => number) {
  const opened = Promise.withResolvers<void>();
  const seen = { waiting: 0, left: 0, ledOn: 0 };
  const server = createServer((local) => {
    seen.waiting++;
    const said: Buffer[] = [];
    // Read meanwhile, or its end wouldn't be noticed.
    const hears = (data: Buffer) => void said.push(data);
    local.on("data", hears).on("error", () => {});
    local.once("close", () => seen.left++);
    void opened.promise.then(() => {
      if (local.destroyed) return;
      seen.ledOn++;
      const engine = connect(port(), "127.0.0.1");
      engine.on("error", () => {}).once("close", () => local.destroy());
      local.once("close", () => engine.destroy());
      local.off("data", hears);
      engine.write(Buffer.concat(said));
      local.pipe(engine).pipe(local);
    });
  });
  onTestFinished(() => void server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { seen, open: opened.resolve, port: (server.address() as AddressInfo).port };
}

/** Whether the computer's engine still takes `code`: one that was used it doesn't. */
async function takes({ box }: Made, code: string) {
  const other = createEngineClient({
    pair: { code, name: "Tablet" },
    onPaired() {},
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => other.stop());
  void other.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
  const status = await until(
    other.store,
    ({ connection }) => connection.status !== "connecting" && connection.status,
  );
  return status === "connected";
}

/** That computer again, once its engine ended this one's sign-in there. */
async function ended(streams: boolean) {
  const made = await added({ streams });
  const { id } = (await made.box.devices())[0]!;
  await made.box.owner.call("device.revoke", { deviceId: id });
  await made.shows((state) => state.connection.machine?.kept?.revoked === true);
  return made;
}

const systems = [
  ["a PC", true],
  ["a Mac", false],
] as const;

/** Each way in: the app before it, its press, and what stops it. `code`: its link's own. */
type Way = { made: Made; code?: string; press(): unknown; cancel(): unknown };
const ways: Record<string, (streams: boolean) => Promise<Way>> = {
  "a new computer": async (streams: boolean) => {
    const made = await pc({ streams });
    const stop = new AbortController();
    return {
      made,
      press: () => made.runtime.addStaying("box", stop.signal),
      cancel: () => stop.abort(),
    };
  },
  "Connect again": async (streams: boolean) => {
    const made = await ended(streams);
    const { runtime } = made;
    return {
      made,
      press: () => runtime.connectAgain(),
      cancel: () => runtime.cancelConnectAgain(),
    };
  },
  "Connect again by its link": async (streams: boolean) => {
    const made = await ended(streams);
    const { box, runtime } = made;
    const { code } = (await box.owner.call("device.code.create", { host: null })) as {
      code: string;
    };
    const link = engineLink(`127.0.0.1:${box.engine.port}`, code, undefined, box.owner.engineKey!);
    const homeId = runtime.client.state.botHomeId!;
    return {
      made,
      code,
      press: () => runtime.connect(link, "window-one", homeId),
      cancel: () => runtime.cancelConnectAgain(),
    };
  },
  // It has no Cancel: a quit stops it.
  "Install again": async (streams: boolean) => {
    const made = await ended(streams);
    return {
      made,
      press: () => made.runtime.add("box"),
      cancel: () => void made.runtime.close(),
    };
  },
};

it.each(
  Object.entries(ways).flatMap(([way, start]) =>
    systems.map(([system, streams]) => [way, system, streams, start] as const),
  ),
)(
  "#5687: %s stopped on %s while the way there opens sends that computer no code",
  async (_, _system, streams, start) => {
    const { made, code, press, cancel } = await start(streams);
    const { box, fake, run } = made;
    const way = await door(() => box.engine.port);
    fake.say.leadsTo = way.port;
    const closed = fake.calls.filter((call) => call === "close").length;
    const over = run(press);
    await vi.waitFor(() => expect(way.seen.waiting).toBe(1));
    cancel();
    expect((await over).status).toBe("stopped");
    await new Promise((resolve) => setTimeout(resolve, 100));
    // It gets through all the same.
    way.open();
    await vi.waitFor(() => expect(way.seen.left).toBe(1), 5_000);
    await vi.waitFor(() =>
      expect(fake.calls.filter((call) => call === "close").length).toBeGreaterThan(closed),
    );
    expect(way.seen).toEqual({ waiting: 1, left: 1, ledOn: 0 });
    expect(await box.devices()).toEqual([]);
    expect(await takes(made, code ?? fake.codes.at(-1)!)).toBe(true);
  },
);

it.each(systems)(
  "#5687: Connect again stopped on %s while the way there opens doesn't sign in either, and what waits to be sent arrives once, on a later try",
  async (_, streams) => {
    const { box, fake, runtime, shows, connected, run } = await added({ streams });
    const { send, received } = await chat(runtime, box.owner);
    const way = await door(() => box.engine.port);
    // It goes just as the way there drops, so its answer never comes.
    const sent = send("Water the roses");
    await new Promise((resolve) => setImmediate(resolve));
    fake.say.down = true;
    await fake.drop();
    await shows((state) => state.connection.status === "reconnecting");
    // Its `ssh` takes a moment to end.
    const gone = Promise.withResolvers<void>();
    onTestFinished(() => gone.resolve());
    const { forward } = fake.transport;
    fake.transport.forward = async (...call) => {
      fake.transport.forward = forward;
      const held = await forward(...call);
      if (held.state !== "forwarded") return held;
      return { ...held, close: () => gone.promise.then(held.close) };
    };
    Object.assign(fake.say, { down: false, leadsTo: way.port });
    const over = run(() => runtime.connectAgain());
    await vi.waitFor(() => expect(way.seen.waiting).toBe(1));
    runtime.cancelConnectAgain();
    await new Promise((resolve) => setTimeout(resolve, 100));
    way.open();
    await vi.waitFor(() => expect(way.seen.left).toBe(1));
    expect(way.seen.ledOn).toBe(0);
    delete fake.say.leadsTo;
    gone.resolve();
    expect((await over).status).toBe("stopped");
    await connected();
    await sent;
    expect(await received("Water the roses")).toBe(1);
    expect(await box.devices()).toHaveLength(1);
  },
);

it("#5687: an earlier engine that asks to hear the code once more after a Cancel isn't told it again", async () => {
  const heard: string[] = [];
  const answers = Promise.withResolvers<void>();
  const earlier = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  onTestFinished(() => void earlier.close());
  await once(earlier, "listening");
  earlier.on("connection", (socket) =>
    socket.on("message", (data) => {
      heard.push(String(data));
      void answers.promise.then(() =>
        socket.send(JSON.stringify({ t: "refused", reason: "malformed" })),
      );
    }),
  );
  const { port: leadsTo } = earlier.address() as AddressInfo;
  const { runtime, run, fake } = await pc({ leadsTo, key: undefined });
  const stop = new AbortController();
  const over = run(() => runtime.addStaying("box", stop.signal));
  await vi.waitFor(() => expect(heard).toHaveLength(1));
  stop.abort();
  expect((await over).status).toBe("stopped");
  answers.resolve();
  await vi.waitFor(() => expect(fake.calls.at(-1)).toBe("close"), 5_000);
  expect(heard).toEqual([expect.stringContaining(fake.codes[0]!)]);
});

it.each(systems)(
  "#5687: a second dial still opening on %s as Cancel comes isn't told the code, though the first was",
  async (_, streams) => {
    const heard: string[] = [];
    const opens = Promise.withResolvers<void>();
    let asked = 0;
    let gone = false;
    const earlier = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      verifyClient: ({ req }, done) => {
        if (++asked === 1) return done(true);
        req.socket.once("close", () => (gone = true));
        void opens.promise.then(() => done(true));
      },
    });
    onTestFinished(() => void earlier.close());
    await once(earlier, "listening");
    earlier.on("connection", (socket) =>
      socket.on("message", (data) => {
        // Asks to hear the code once more, on a connection of its own.
        if (heard.push(String(data)) === 1)
          socket.send(JSON.stringify({ t: "refused", reason: "malformed" }));
      }),
    );
    const { port: leadsTo } = earlier.address() as AddressInfo;
    const { runtime, run, fake } = await pc({ streams, leadsTo, key: undefined });
    // The way there takes a moment to close, so it isn't what ends the dial.
    const closes = Promise.withResolvers<void>();
    onTestFinished(() => closes.resolve());
    const { forward } = fake.transport;
    fake.transport.forward = async (...call) => {
      const held = await forward(...call);
      if (held.state !== "forwarded") return held;
      return { ...held, close: () => closes.promise.then(held.close) };
    };
    const stop = new AbortController();
    const over = run(() => runtime.addStaying("box", stop.signal));
    await vi.waitFor(() => expect(asked).toBe(2));
    stop.abort();
    expect((await over).status).toBe("stopped");
    opens.resolve();
    await vi.waitFor(() => expect(gone || heard.length > 1).toBe(true));
    expect(heard).toHaveLength(1);
  },
);

it.each(["true", "look", "install", "service", "tunnel-on", "status", "forward", "pair"])(
  "#5687: an Add stopped at its `%s` asks that computer nothing more",
  async (at) => {
    const held = Promise.withResolvers<void>();
    onTestFinished(() => held.resolve());
    const answered = new Promise<never>(() => {});
    const { box, fake, runtime, run } = await pc(
      at === "forward"
        ? { hold: held.promise }
        : { check: { link: "https://login.tailscale.com/a/0example1", answered, at } },
    );
    const stop = new AbortController();
    const over = run(() => runtime.addStaying("box", stop.signal));
    await vi.waitFor(() => expect(fake.calls.at(-1)).toBe(at));
    const calls = [...fake.calls];
    stop.abort();
    held.resolve();
    expect((await over).status).toBe("stopped");
    await runtime.close();
    expect(fake.calls.filter((call) => call !== "close")).toEqual(calls);
    expect(fake.codes).toEqual([]);
    expect(await box.devices()).toEqual([]);
  },
);

const waiting = {
  waitForYes: "always",
  administratorCommand: "sudo ~/.local/bin/clawtrate-engine pair",
  control: { platform: process.platform },
} as const;

/** Give the yes before the app's own close gets there. */
function crossCancel(yes: () => Promise<void>) {
  const { close } = WebSocket.prototype;
  const says = vi.fn(yes);
  const closes = vi.spyOn(WebSocket.prototype, "close").mockImplementation(function (
    this: WebSocket,
    ...given
  ) {
    if (this.url !== "ws://engine/ws" || says.mock.calls.length > 0)
      return close.apply(this, given);
    void says().finally(() => close.apply(this, given));
  });
  onTestFinished(() => closes.mockRestore());
  return says;
}

it.each(systems)(
  "#6008: a yes that crosses a Cancel on %s after the code's time is over leaves no device there",
  async (_, streams) => {
    const { box, runtime } = await pc({ streams, pair: "door" }, { boxed: waiting });
    const tablet = await answering(box.owner, box.engine.port);
    runtime.add("box");
    await until(box.owner.store, (state) => state.joining?.requests.length === 1);
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(Date.now() + 4.6 * 60_000);
    const says = crossCancel(() => tablet.says(true));
    runtime.setup.cancel();
    // What a quit waits for.
    await runtime.close();
    expect(says.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
    expect((await box.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
  },
);

it.each([
  ["a slow sign-in", "after restart"],
  ["a lost connection", "in the same run"],
  ["a lost connection", "after manual removal"],
  ["a slow sign-in", "without secure storage"],
] as const)(
  "#6058: after %s the next Add clears only the cancelled device %s",
  async (why, when) => {
    let available = when !== "without secure storage";
    const dir = tempDir("cancelled-");
    const sealed = new Map<string, string>();
    const store = {
      path: join(dir, "machine"),
      box: {
        available: async () => available,
        encrypt: async (text: string) => {
          const id = String(sealed.size);
          sealed.set(id, text);
          return Buffer.from(id);
        },
        decrypt: async (data: Uint8Array) => sealed.get(Buffer.from(data).toString())!,
      },
    };
    const first = await pc({ pair: "door" }, { store, boxed: waiting });
    const { box, runtime, fake } = first;
    const tablet = await answering(box.owner, box.engine.port);
    const before = await box.devices();
    runtime.add("box");
    await first.shows(() => runtime.setup.join !== null);
    const waits = heldWaits(2_000);
    const says = crossCancel(() => {
      if (why === "a slow sign-in") fake.say.signInMs = 10_000;
      else fake.say.down = true;
      return tablet.says(true);
    });
    runtime.setup.cancel();
    await vi.waitFor(() => expect(fake.dials).toHaveLength(2));
    waits.pass(2_000);
    await vi.waitFor(() => expect(fake.calls.at(-1)).toBe("close"));
    expect(says.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
    expect(await first.kept()).toBeNull();
    const cancelled = (await box.devices()).find(({ name }) => name === "Study PC")!;
    expect(cancelled).toBeDefined();
    const files = await readdir(dir);
    expect(files).toHaveLength(available ? 1 : 0);
    if (available) {
      const opaque = await readFile(join(dir, files[0]!), "utf8");
      expect(opaque).toBe("0");
      expect(sealed.get(opaque)).toContain(cancelled.id);
    }
    available = true;
    let later = first;
    if (when === "after restart" || when === "after manual removal") {
      await runtime.close();
      if (when === "after manual removal")
        await box.owner.call("device.revoke", { deviceId: cancelled.id });
      later = await pc({}, { remote: box, store });
    }
    later.fake.say.down = false;
    expect(later.runtime.client.state.connection.machine?.kept ?? null).toBeNull();
    delete later.fake.say.pair;
    delete later.fake.say.signInMs;
    const sent = new Map<WebSocket, string[]>();
    const { send } = WebSocket.prototype;
    const sends = vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (
      this: WebSocket,
      ...given
    ) {
      if (this.url === "ws://engine/ws" && typeof given[0] === "string") {
        const frame = JSON.parse(given[0]) as { t: string; kind?: string };
        sent.set(this, [...(sent.get(this) ?? []), frame.kind ?? frame.t]);
      }
      return send.apply(this, given);
    });
    onTestFinished(() => sends.mockRestore());
    if (when === "after restart") {
      // The same address and engine id, but a different key. No sign-in or code goes there.
      const other = await engineBox();
      later.fake.say.leadsTo = other.engine.port;
      expect((await later.run(() => later.runtime.add("box"))).status).toBe("stopped");
      expect(sent.size).toBe(0);
      expect(await readdir(dir)).toEqual(files);
      delete later.fake.say.leadsTo;
    }
    expect((await later.run(() => later.runtime.add("box"))).status).toBe("done");
    const kept = (await later.kept())!;
    expect(kept.device.id).not.toBe(cancelled.id);
    expect((await box.devices()).map(({ id }) => id).sort()).toEqual(
      [...before.map(({ id }) => id), kept.device.id].sort(),
    );
    expect([...sent.values()]).toContainEqual(
      when === "after manual removal" ? ["hello"] : ["hello", "device.revoke"],
    );
    expect(await readdir(dir)).toEqual(["machine"]);
    expect(sealed.get(await readFile(store.path, "utf8"))).not.toContain(cancelled.id);
  },
);
