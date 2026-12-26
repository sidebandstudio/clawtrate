// Cancel while the way to a computer is still opening, on a PC, where each dial is an `ssh` of its
// own, and on a Mac, where one `ssh` holds the way: a real host and a real engine in this process,
// over a made-up transport. No `ssh` runs.
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import { copyFile, mkdir, readdir, readFile, rename, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { type AddressInfo, connect, createServer } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { tempDir } from "../../../../test/temp-dir.ts";
import { cancelledDevices } from "../../src/host/cancelled-devices.ts";
import * as sockets from "../../src/host/machine-socket.ts";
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
function crossCancel(yes: () => Promise<void>, withholdClose = false) {
  const { close } = WebSocket.prototype;
  const says = vi.fn(yes);
  const closes = vi.spyOn(WebSocket.prototype, "close").mockImplementation(function (
    this: WebSocket,
    ...given
  ) {
    if (this.url !== "ws://engine/ws" || says.mock.calls.length > 0)
      return close.apply(this, given);
    if (withholdClose) return void says();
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

function protectedStore() {
  const dir = tempDir("cancelled-");
  const sealed = new Map<string, string>();
  return {
    dir,
    sealed,
    path: join(dir, "machine"),
    box: {
      available: async () => true,
      encrypt: async (text: string) => {
        const id = String(sealed.size);
        sealed.set(id, text);
        return Buffer.from(id);
      },
      decrypt: async (data: Uint8Array) => sealed.get(Buffer.from(data).toString())!,
    },
  };
}

const savedRemoval = (dir: string) =>
  vi.waitFor(async () =>
    expect(await readdir(dir)).toEqual([expect.stringMatching(/^machine\.cancelled-[^.]+$/)]),
  );

/** Cancel crosses a yes and the way back drops or takes too long. */
async function leftBehind(store: ReturnType<typeof protectedStore>, slow = false) {
  const first = await pc({ pair: "door" }, { store, boxed: waiting });
  const { box, runtime, fake } = first;
  const tablet = await answering(box.owner, box.engine.port);
  const before = await box.devices();
  runtime.add("box");
  await first.shows(() => runtime.setup.join !== null);
  const waits = slow ? heldWaits(2_000) : null;
  const says = crossCancel(() => {
    if (slow) fake.say.signInMs = 10_000;
    else fake.say.down = true;
    return tablet.says(true);
  });
  runtime.setup.cancel();
  await vi.waitFor(() => expect(fake.dials).toHaveLength(2));
  waits?.pass(2_000);
  await vi.waitFor(() => expect(fake.calls.at(-1)).toBe("close"));
  expect(says.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
  expect(await first.kept()).toBeNull();
  const device = (await box.devices()).find(({ name }) => name === "Study PC")!;
  expect(device).toBeDefined();
  fake.say.down = false;
  delete fake.say.pair;
  delete fake.say.signInMs;
  return { ...first, before, device };
}

it.each([
  ["a slow sign-in", "after restart"],
  ["a lost connection", "in the same run"],
  ["a lost connection", "after manual removal"],
  ["a slow sign-in", "without secure storage"],
] as const)(
  "#6058: after %s the next Add clears only the cancelled device %s",
  async (why, when) => {
    const store = protectedStore();
    const { dir, sealed } = store;
    const available = when !== "without secure storage";
    store.box.available = async () => available;
    const first = await leftBehind(store, why === "a slow sign-in");
    const { box, runtime, before, device: cancelled } = first;
    if (available) await savedRemoval(dir);
    const files = await readdir(dir);
    expect(files).toHaveLength(available ? 1 : 0);
    if (available) {
      const opaque = await readFile(join(dir, files[0]!), "utf8");
      expect(opaque).toBe("0");
      expect(sealed.get(opaque)).toContain(cancelled.id);
    }
    store.box.available = async () => true;
    let later: Made = first;
    if (when === "after restart" || when === "after manual removal") {
      await runtime.close();
      if (when === "after manual removal")
        await box.owner.call("device.revoke", { deviceId: cancelled.id });
      later = await pc({}, { remote: box, store });
    }
    expect(later.runtime.client.state.connection.machine?.kept ?? null).toBeNull();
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

it("#6058: removal waits for Tailscale approval beyond 35 seconds on the next Add", async () => {
  const { box, runtime, run, fake, waiting, device } = await leftBehind(protectedStore());
  const approval = Promise.withResolvers<"approved">();
  fake.say.check = {
    link: "https://login.tailscale.com/a/0example1",
    at: "dial",
    answered: approval.promise,
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const adding = run(() => runtime.add("box"));
    await waiting();
    await vi.advanceTimersByTimeAsync(36_000);
    expect(fake.dials[2]!.destroyed).toBe(false);
    approval.resolve("approved");
    expect((await adding).status).toBe("done");
    expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
  } finally {
    approval.resolve("approved");
    vi.useRealTimers();
  }
});

it("#6058: a stalled protected write holds neither the cancelled forward nor a quit past its limit", async () => {
  const store = protectedStore();
  const gate = Promise.withResolvers<void>();
  const encrypt = store.box.encrypt;
  store.box.encrypt = async (text) => {
    await gate.promise;
    return encrypt(text);
  };
  try {
    const { runtime, fake } = await leftBehind(store);
    expect(fake.dials.every((stream) => stream.destroyed)).toBe(true);
    const waits = heldWaits(2_500);
    const closed = vi.fn();
    void runtime.close().then(closed);
    waits.pass(2_500);
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  } finally {
    gate.resolve();
  }
  await savedRemoval(store.dir);
});

it.each(["Cancel", "Quit"])(
  "#6058: %s during a stalled protected read closes the forward and never sends a sign-in",
  async (how) => {
    const store = protectedStore();
    const { runtime, fake, run } = await leftBehind(store);
    await savedRemoval(store.dir);
    const gate = Promise.withResolvers<void>();
    const decrypt = store.box.decrypt;
    const reading = Promise.withResolvers<void>();
    store.box.decrypt = async (data) => {
      reading.resolve();
      await gate.promise;
      return decrypt(data);
    };
    try {
      const stop = new AbortController();
      const adding = run(() => runtime.addStaying("box", stop.signal));
      await reading.promise;
      const ended = vi.fn();
      if (how === "Cancel") {
        stop.abort();
        void adding.then(ended);
      } else void runtime.close().then(ended);
      await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
      expect(fake.calls.at(-1)).toBe("close");
    } finally {
      gate.resolve();
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.dials).toHaveLength(2);
    expect(await readdir(store.dir)).toHaveLength(1);
  },
);

it("#6058: a second Add can stop while the first removal is pending and a quit still saves it", async () => {
  const store = protectedStore();
  const first = await pc({ pair: "door" }, { store, boxed: waiting });
  const { box, runtime, fake } = first;
  const tablet = await answering(box.owner, box.engine.port);
  runtime.add("box");
  await first.shows(() => runtime.setup.join !== null);
  const waits = heldWaits(2_000, 2_500);
  crossCancel(() => {
    fake.say.signInMs = 10_000;
    return tablet.says(true);
  });
  runtime.setup.cancel();
  await vi.waitFor(() => expect(fake.dials).toHaveLength(2));
  const device = (await box.devices()).find(({ name }) => name === "Study PC")!;
  const stop = new AbortController();
  const adding = first.run(() => runtime.addStaying("box", stop.signal));
  await vi.waitFor(() => expect(fake.calls.filter((step) => step === "forward")).toHaveLength(2));
  stop.abort();
  expect((await adding).status).toBe("stopped");
  expect(fake.dials).toHaveLength(2);
  expect(fake.dials[1]!.destroyed).toBe(false);
  const quit = runtime.close();
  waits.pass(2_500);
  await quit;
  expect(fake.dials[1]!.destroyed).toBe(true);
  const later = await pc({}, { remote: box, store });
  expect((await later.run(() => later.runtime.add("box"))).status).toBe("done");
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
});

/** Drop just the removal, leaving the next connection alone. */
function dropRemoval(onWelcome?: () => void, keepOpen = false) {
  const lost = vi.fn();
  const { send } = WebSocket.prototype;
  const sends = vi.spyOn(WebSocket.prototype, "send").mockImplementation(function (
    this: WebSocket,
    ...given
  ) {
    if (this.url === "ws://engine/ws" && typeof given[0] === "string") {
      const frame = JSON.parse(given[0]) as { t: string; kind?: string };
      if (frame.t === "follow") onWelcome?.();
      if (frame.kind === "device.revoke") {
        lost();
        if (!keepOpen) this.close();
        return;
      }
    }
    return send.apply(this, given);
  });
  onTestFinished(() => sends.mockRestore());
  return { lost, restore: () => sends.mockRestore() };
}

it("#6058: Cancel just as the yes arrives remembers a removal lost on the original socket", async () => {
  const store = protectedStore();
  const { box, runtime, fake, run, shows } = await pc({ pair: "door" }, { store, boxed: waiting });
  const tablet = await answering(box.owner, box.engine.port);
  const stop = new AbortController();
  const dropped = dropRemoval(() => stop.abort());
  const adding = run(() => runtime.addStaying("box", stop.signal));
  await shows(() => runtime.setup.join !== null);
  await tablet.says(true);
  expect((await adding).status).toBe("stopped");
  await vi.waitFor(() => expect(dropped.lost).toHaveBeenCalledOnce());
  expect(fake.dials).toHaveLength(1);
  dropped.restore();
  const device = (await box.devices()).find(({ name }) => name === "Study PC")!;
  delete fake.say.pair;
  expect((await run(() => runtime.add("box"))).status).toBe("done");
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
});

it("#6058: only the cancelling app shows a pending removal until this engine confirms it is gone", async () => {
  const store = protectedStore();
  const { runtime, box, device } = await leftBehind(store);
  await savedRemoval(store.dir);
  const unlisted = [{ computer: "box" }];
  await vi.waitFor(() => expect(runtime.client.state.pendingRemovals).toEqual(unlisted));
  const another = await pc({}, { remote: box });
  expect(another.runtime.client.state.pendingRemovals).toBeUndefined();
  await runtime.close();
  const next = await pc({}, { remote: box, store });
  await vi.waitFor(() => expect(next.runtime.client.state.pendingRemovals).toEqual(unlisted));
  await box.owner.call("device.revoke", { deviceId: device.id });
  expect((await next.run(() => next.runtime.add("box"))).status).toBe("done");
  expect(next.runtime.client.state.pendingRemovals).toBeUndefined();
});

it("#6058: a failed retry still lets Add finish and saves the removal when storage returns", async () => {
  const store = protectedStore();
  store.box.available = async () => false;
  const { runtime, box, run, device } = await leftBehind(store);
  expect(await readdir(store.dir)).toEqual([]);
  store.box.available = async () => true;
  const dropped = dropRemoval();
  expect((await run(() => runtime.add("box"))).status).toBe("done");
  expect(dropped.lost).toHaveBeenCalledOnce();
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(true);
  const listed = runtime.client.state.botHomes!.find((home) => home.kind === "ssh")!;
  expect(runtime.client.state.pendingRemovals).toEqual([{ homeId: listed.id }]);
  dropped.restore();
  await runtime.close();
  expect(await readdir(store.dir)).toHaveLength(2);
  const later = await pc({}, { remote: box, store });
  await later.connected();
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
  await later.runtime.written();
  expect(later.runtime.client.state.pendingRemovals).toBeUndefined();
  expect(await readdir(store.dir)).toEqual(["machine"]);
});

it("#6058: a failed rename leaves no partial removal and the next write seals it", async () => {
  const { dir, path, box } = protectedStore();
  const pending = cancelledDevices(path, box);
  const entry = { engineId: "engine", key: "key", deviceId: "device", token: "stand-in" };
  reserve(pending).remember(entry);
  await pending.flush();
  const name = (await readdir(dir))[0]!;
  const file = join(dir, name);
  await unlink(file);
  await mkdir(file);
  reserve(pending).remember(entry);
  await pending.flush();
  expect(await readdir(dir)).toEqual([name]);
  await rmdir(file);
  await pending.flush();
  expect(await box.decrypt(await readFile(file))).toBe(JSON.stringify(entry));
});

it("#6058: a late yes is sealed before quit stops waiting for the socket to close", async () => {
  const store = protectedStore();
  const { box, runtime, fake, shows } = await pc({ pair: "door" }, { store, boxed: waiting });
  const tablet = await answering(box.owner, box.engine.port);
  runtime.add("box");
  await shows(() => runtime.setup.join !== null);
  const waits = heldWaits(2_000, 2_500);
  crossCancel(() => tablet.says(true), true);
  runtime.setup.cancel();
  const quit = runtime.close();
  try {
    await savedRemoval(store.dir);
    expect(fake.dials).toHaveLength(1);
    expect(fake.dials[0]!.destroyed).toBe(false);
  } finally {
    waits.pass(2_500);
    await quit;
  }
  expect(fake.dials[0]!.destroyed).toBe(true);
  const device = (await box.devices()).find(({ name }) => name === "Study PC")!;
  expect(device).toBeDefined();
  const later = await pc({}, { remote: box, store });
  expect(await later.kept()).toBeNull();
  expect((await later.run(() => later.runtime.add("box"))).status).toBe("done");
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
  expect(await readdir(store.dir)).toEqual(["machine"]);
});

it("#6058: a quit just before rename leaves a sealed removal to finish and no other file is used", async () => {
  const store = protectedStore();
  const { box, runtime, device } = await leftBehind(store);
  await runtime.close();
  const name = (await readdir(store.dir))[0]!;
  const file = join(store.dir, name);
  const other = name + ".backup";
  await copyFile(file, join(store.dir, other));
  await rename(file, file + ".1ec14dd6-e8c5-4fc7-a12c-e7942d7bce44");
  const later = await pc({}, { remote: box, store });
  expect((await later.run(() => later.runtime.add("box"))).status).toBe("done");
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
  expect((await readdir(store.dir)).sort()).toEqual(["machine", other]);
});

type Pending = ReturnType<typeof cancelledDevices>;

function reserve(pending: Pending, computer = "Study") {
  const slot = pending.reserve(computer);
  if ("waiting" in slot) throw new Error("No room for a removal.");
  return slot;
}

async function unsaved(count: number) {
  const store = protectedStore();
  store.box.available = async () => false;
  const cancelled = cancelledDevices(store.path, store.box);
  for (let i = 0; i < count; i++) {
    reserve(cancelled).remember({
      engineId: `other-${i}`,
      deviceId: `device-${i}`,
      key: "key",
      token: "stand-in",
    });
  }
  await cancelled.flush();
  return { ...store, cancelled };
}

it("#6058: a full list keeps every unsaved device and retries removal before pairing again", async () => {
  const store = await unsaved(99);
  const { runtime, run, fake, box, device } = await leftBehind(store);
  const dropped = dropRemoval();
  const before = (await box.devices()).map(({ id }) => id).sort();
  const stopped = await run(() => runtime.add("box"));
  expect(dropped.lost).toHaveBeenCalledOnce();
  expect(stopped.status).toBe("stopped");
  expect(stopped.results.connect).toEqual({ state: "removals-full", waiting: "Study" });
  expect((await box.devices()).map(({ id }) => id).sort()).toEqual(before);
  expect(fake.dials).toHaveLength(3);
  expect(store.cancelled.full).toBe(true);
  dropped.restore();
  expect((await run(() => runtime.add("box"))).status).toBe("done");
  expect((await box.devices()).some(({ id }) => id === device.id)).toBe(false);
  // Both the removal and the new connection have given their slot back.
  expect(store.cancelled.full).toBe(false);
  reserve(store.cancelled);
  expect(store.cancelled.full).toBe(true);
});

it("#6058: a full list retries saving other computers before refusing a new pairing", async () => {
  const store = await unsaved(100);
  const { runtime, run, fake, box } = await pc({}, { store });
  expect((await run(() => runtime.add("box"))).status).toBe("stopped");
  expect(fake.dials).toEqual([]);
  expect(await box.devices()).toEqual([]);
  store.box.available = async () => true;
  expect((await run(() => runtime.add("box"))).status).toBe("done");
  expect((await readdir(store.dir)).filter((name) => name.includes(".cancelled-"))).toHaveLength(
    100,
  );
  expect(store.cancelled.full).toBe(false);
});

it("#6058: a full list lets a saved computer connect and reconnect without a new device", async () => {
  const store = await unsaved(99);
  const { runtime, run, fake, box, connected } = await added({}, { store });
  reserve(store.cancelled).remember({
    engineId: "another",
    deviceId: "last",
    key: "key",
    token: "stand-in",
  });
  expect(store.cancelled.full).toBe(true);
  const before = (await box.devices()).map(({ id }) => id).sort();
  expect((await run(() => runtime.connectAgain())).status).toBe("done");
  const opened = fake.dials.length;
  await fake.drop();
  await vi.waitFor(() => expect(fake.dials.length).toBeGreaterThan(opened));
  await connected();
  expect((await box.devices()).map(({ id }) => id).sort()).toEqual(before);
  expect(store.cancelled.full).toBe(true);
});

it("#6058: a pairing reserves the last slot before a yes and returns it when nobody says yes", async () => {
  const store = await unsaved(99);
  const { runtime, shows, fake, box } = await pc({ pair: "door" }, { store, boxed: waiting });
  const tablet = await answering(box.owner, box.engine.port);
  runtime.add("box");
  await shows(() => runtime.setup.join !== null);
  expect(store.cancelled.reserve("Another")).toEqual({ waiting: "Study" });
  await tablet.says(false);
  await vi.waitFor(() => expect(fake.calls.at(-1)).toBe("close"));
  expect(store.cancelled.full).toBe(false);
  expect((await box.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
});

it("#6058: a full list names a waiting computer and leaves a pasted SSH code unused", async () => {
  const store = await unsaved(100);
  const made = await pc({}, { store });
  const { runtime, run, fake, box } = made;
  expect((await run(() => runtime.add("box"))).status).toBe("stopped");
  const { code } = (await box.owner.call("device.code.create", { host: null })) as { code: string };
  const address = new URL(box.owner.state.connection.gatewayUrl!).host;
  const link = engineLink(address, code, undefined, box.owner.engineKey!);
  expect(await runtime.connect(link, "window-one")).toEqual({
    kind: "failed",
    name: "box",
    reason:
      "Clawtrate can't add a computer right now. It still has to remove devices from connections you cancelled, and it can't save that list on this computer. Connect to Study again so Clawtrate can finish removing them, then try again.",
  });
  expect(fake.dials).toEqual([]);
  expect(await box.devices()).toEqual([]);
  expect(await takes(made, code)).toBe(true);
});

it("#6058: a pasted link whose dial throws gives back the last slot and closes the forward", async () => {
  const store = await unsaved(99);
  const made = await pc({ stopped: true }, { store });
  const { runtime, run, fake, box } = made;
  expect((await run(() => runtime.add("box"))).status).toBe("stopped");
  delete fake.say.stopped;
  const { code } = (await box.owner.call("device.code.create", { host: null })) as { code: string };
  const address = new URL(box.owner.state.connection.gatewayUrl!).host;
  const link = engineLink(address, code, undefined, box.owner.engineKey!);
  // Fail during socket construction, before a client can hear a close.
  const dial = vi.spyOn(sockets, "throughStream").mockImplementationOnce(() => {
    throw new Error("Cannot open stream");
  });
  onTestFinished(() => dial.mockRestore());
  expect(await runtime.connect(link, "window-one")).toEqual({ kind: "not-reached" });
  expect(dial).toHaveBeenCalledOnce();
  expect(store.cancelled.full).toBe(false);
  expect(fake.calls.filter((call) => call === "close")).toHaveLength(1);
  expect(await runtime.connect(link, "window-one")).toEqual({ kind: "connected" });
});

it.each(["confirmed", "lost"])(
  "#6058: after the list write fails and the forward rejects close, a %s removal decides what stays",
  async (outcome) => {
    const store = await unsaved(99);
    const { runtime, run, fake, box } = await pc({}, { store });
    store.box.available = async () => true;
    vi.spyOn(store.box, "encrypt").mockRejectedValueOnce(new Error("Cannot save the list"));
    const forward = fake.transport.forward;
    const close = vi.fn(async () => {
      throw new Error("Close failed");
    });
    vi.spyOn(fake.transport, "forward").mockImplementationOnce(async (...args) => {
      const result = await forward(...args);
      if (result.state !== "forwarded") throw new Error("No forward");
      return {
        ...result,
        close: async () => {
          await result.close();
          await close();
        },
      };
    });
    const dropped = outcome === "lost" ? dropRemoval() : null;
    expect((await run(() => runtime.add("box"))).status).toBe("stopped");
    expect(close).toHaveBeenCalledOnce();
    if (dropped) expect(dropped.lost).toHaveBeenCalledOnce();
    store.box.available = async () => false;
    await store.cancelled.flush();
    expect(store.cancelled.full).toBe(false);
    expect(await readdir(store.dir)).toHaveLength(dropped ? 1 : 0);
    expect(await box.devices()).toHaveLength(dropped ? 1 : 0);
  },
);

it("#6058: a failed list write saves the device before a revoke can take the rest of quit", async () => {
  const store = protectedStore();
  const { runtime, box } = await pc({}, { store });
  vi.spyOn(store.box, "encrypt").mockRejectedValueOnce(new Error("Cannot save the list"));
  const waits = heldWaits(2_000, 2_500);
  const removing = dropRemoval(undefined, true);
  runtime.add("box");
  await vi.waitFor(() => expect(removing.lost).toHaveBeenCalledOnce());
  const quit = runtime.close();
  try {
    await savedRemoval(store.dir);
  } finally {
    waits.pass(2_500);
    await quit;
    removing.restore();
  }
  const [device] = await box.devices();
  expect(device).toBeDefined();
  const later = await pc({}, { remote: box, store });
  expect((await later.run(() => later.runtime.add("box"))).status).toBe("done");
  expect((await box.devices()).some(({ id }) => id === device!.id)).toBe(false);
  expect(await readdir(store.dir)).toEqual(["machine"]);
});

/** All 100 saves are still waiting, even though their devices have been removed. */
function holdWrites(pending: Pending, store: ReturnType<typeof protectedStore>) {
  const first = Promise.withResolvers<boolean>();
  const rest = Promise.withResolvers<boolean>();
  store.box.available = () => rest.promise;
  vi.spyOn(store.box, "available").mockImplementationOnce(() => first.promise);
  for (let i = 0; i < 100; i++) {
    const old = { engineId: "engine", key: "key", deviceId: String(i), token: "stand-in" };
    reserve(pending).remember(old);
    pending.forget(old);
  }
  store.box.available = vi.fn(async () => true);
  return { first, rest };
}

it("#6058: quit saves the next removal as soon as one of 100 older writes finishes", async () => {
  const store = protectedStore();
  const pending = cancelledDevices(store.path, store.box);
  const { first, rest } = holdWrites(pending, store);
  const entry = { engineId: "engine", key: "key", deviceId: "last", token: "stand-in" };
  reserve(pending).remember(entry);
  const flushed = pending.flush();
  first.resolve(true);
  try {
    await savedRemoval(store.dir);
  } finally {
    rest.resolve(true);
    await flushed;
  }
  const files = await readdir(store.dir);
  expect(files).toHaveLength(1);
  expect(await store.box.decrypt(await readFile(join(store.dir, files[0]!)))).toBe(
    JSON.stringify(entry),
  );
});

it("#6058: two flushes wait for room after a sealed deletion leaves 100 writes running", async () => {
  const store = protectedStore();
  const pending = cancelledDevices(store.path, store.box);
  const sealed = { engineId: "engine", key: "key", deviceId: "sealed", token: "stand-in" };
  reserve(pending).remember(sealed);
  await pending.flush();
  await savedRemoval(store.dir);

  const { first, rest } = holdWrites(pending, store);
  const next = { ...sealed, deviceId: "next" };
  reserve(pending).remember(next);
  const removed = pending.forget(sealed);
  const flushed = Promise.all([pending.flush(), pending.flush()]);
  try {
    // Both passes wake for the deletion. Neither can start another write yet.
    await removed;
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.box.available).not.toHaveBeenCalled();
    expect(await readdir(store.dir)).toEqual([]);
    first.resolve(false);
    await savedRemoval(store.dir);
    expect(store.box.available).toHaveBeenCalledOnce();
  } finally {
    first.resolve(false);
    rest.resolve(false);
    await flushed;
  }
  const files = await readdir(store.dir);
  expect(files).toHaveLength(1);
  expect(await store.box.decrypt(await readFile(join(store.dir, files[0]!)))).toBe(
    JSON.stringify(next),
  );
});
