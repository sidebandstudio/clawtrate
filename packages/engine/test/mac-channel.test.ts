import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, connect, type Socket } from "node:net";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { FRAME_MS, macTime, type ComputerHost, type ComputerResult } from "../src/computer.ts";
import { acceptComputer } from "../src/mac/accept.ts";
import type { Driver } from "../src/mac/driver.ts";
import { macComputer } from "../src/mac/host.ts";
import { linkedComputer } from "../src/mac/linked.ts";
import { viaMacSession } from "./mac-session.ts";

const failed = { status: "failed" };
const signal = new AbortController().signal;
const shot = { action: "screenshot" } as const;
const key = { action: "key" as const, key: "enter", modifiers: [] };
const picture = { status: "picture" as const, png: "private", width: 600, height: 400 };
const actor = () => ({ kind: "bot" as const, name: "Ada", stop: vi.fn() });
const show = { op: "show", actor: { kind: "bot", name: "Ada" } };
const call = { op: "bot", id: 1, action: shot };

it("#3348: the app's private stream opens only for activity and never resumes a stopped session", async () => {
  const path =
    process.platform === "win32"
      ? "//./pipe/ct-" + randomUUID()
      : join(tempDir("ct-", "/tmp"), "session");
  const listener = createServer();
  const streams: Socket[] = [];
  onTestFinished(() => {
    listener.close();
    for (const socket of streams) socket.destroy();
  });
  listener.listen(path);
  await once(listener, "listening");
  const probe = vi.fn(async () => ({ status: "ready" as const }));
  const open = vi.fn(() => {
    const socket = connect(path);
    streams.push(socket);
    return socket;
  });
  const engine = linkedComputer(probe, open);
  expect(await engine.perform({ action: "check" }, signal)).toEqual({ status: "ready" });
  expect(probe).toHaveBeenCalledOnce();
  expect(await engine.preview!(false)).toEqual(failed);
  expect(await engine.perform(key, signal)).toEqual(failed);
  expect(open).not.toHaveBeenCalled();
  for (const cause of ["local Stop", "engine closed", "app closed"]) {
    const incoming = once(listener, "connection");
    const active = actor();
    engine.activity!(active);
    const pending = engine.perform(shot, signal);
    const [socket] = (await incoming) as [Socket];
    streams.push(socket);
    const ended = Promise.withResolvers<void>();
    const close = vi.fn();
    const menu = vi.fn<NonNullable<ComputerHost["activity"]>>();
    const large = { ...picture, png: "a".repeat(400000) };
    const perform = vi.fn(async () => large);
    const preview = vi.fn(async () => ({ status: "frame" as const, jpeg: "preview" }));
    // Until the app says it has the transferred descriptor, the socket stays silent.
    expect(socket.read()).toBeNull();
    acceptComputer(socket, () => ({ perform, close, preview }), menu, ended.resolve);
    expect(await pending).toEqual(large);
    expect(await Promise.all([engine.preview!(true), engine.preview!(true)])).toEqual([
      { status: "frame", jpeg: "preview" },
      { status: "frame", jpeg: "preview" },
    ]);
    expect(preview).toHaveBeenCalledOnce();
    if (cause === "local Stop") menu.mock.lastCall![0]!.stop();
    if (cause === "engine closed") engine.activity!(null);
    if (cause === "app closed") socket.destroy();
    await ended.promise;
    expect(menu.mock.lastCall).toEqual([null]);
    expect(close).toHaveBeenCalledOnce();
    if (cause === "engine closed") expect(active.stop).not.toHaveBeenCalled();
    else await vi.waitFor(() => expect(active.stop).toHaveBeenCalledOnce());
    engine.activity!(active);
    expect(await engine.perform(key, signal)).toEqual(failed);
    expect(perform).toHaveBeenCalledOnce();
  }
  expect(open).toHaveBeenCalledTimes(3);
});

it.each(["copies", "outside", "absent"] as const)(
  "#4270: the app never sends the engine's own answer %s, and the session stays open",
  async (status) => {
    const [socket, peer] = duplexPair();
    const engine = linkedComputer(vi.fn(), () => socket);
    const active = actor();
    onTestFinished(() => engine.activity!(null));
    engine.activity!(active);
    const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status }));
    acceptComputer(peer, () => ({ perform, close: vi.fn() }), vi.fn(), vi.fn());
    expect(await engine.perform(shot, signal)).toEqual(failed);
    perform.mockResolvedValue(picture);
    expect(await engine.perform(shot, signal)).toEqual(picture);
    expect(active.stop).not.toHaveBeenCalled();
  },
);

it("#3348: an unanswered or canceled invitation cannot deliver input when an app arrives late", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  for (const reason of ["timeout", "gone", "aborted"]) {
    const [socket, peer] = duplexPair();
    const ready = vi.fn();
    peer.on("data", ready);
    const open = vi.fn(() => socket);
    const engine = linkedComputer(vi.fn(), open);
    const active = actor();
    engine.activity!(active);
    const pending = engine.perform(key, signal);
    if (reason === "timeout") vi.advanceTimersByTime(15000);
    if (reason === "gone") socket.destroy();
    if (reason === "aborted") engine.activity!(null);
    // Only an app that never answered didn't open. Ending the run says nothing about it.
    expect(await pending).toEqual(reason === "aborted" ? failed : { status: "unopened" });
    expect(socket.destroyed).toBe(true);
    expect(active.stop).toHaveBeenCalledTimes(reason === "aborted" ? 0 : 1);
    engine.activity!(active);
    expect(await engine.perform(shot, signal)).toEqual(failed);
    expect(open).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    peer.destroy();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["old app", "duplicate greeting", "unknown request", "driver text"])(
  "#3348: an invalid app reply (%s) ends the session with a plain failure",
  async (fault) => {
    const [socket, peer] = duplexPair();
    const open = vi.fn(() => socket);
    const engine = linkedComputer(vi.fn(), open);
    const active = actor();
    engine.activity!(active);
    const pending = engine.perform(shot, signal);
    peer.resume();
    const reply =
      fault === "driver text"
        ? { id: 1, result: { status: "failed", error: "private detail" } }
        : fault === "unknown request"
          ? { id: 2, result: picture }
          : { version: 1 };
    if (fault === "old app") peer.write('{"version":0}\n');
    else peer.write('{"version":1}\n' + JSON.stringify(reply) + "\n");
    expect(await pending).toEqual(failed);
    expect(active.stop).toHaveBeenCalledOnce();
    expect(socket.destroyed).toBe(true);
    engine.activity!(active);
    expect(open).toHaveBeenCalledOnce();
    peer.destroy();
  },
);

it("#3348: losing the Stop menu on the first action cancels it before dispatch", async () => {
  const perform = vi.fn();
  const close = vi.fn();
  const engine = viaMacSession({ perform, close, activity: (current) => current?.stop() });
  const active = actor();
  engine.activity!(active);
  expect(await engine.perform(key, signal)).toEqual(failed);
  expect(active.stop).toHaveBeenCalledOnce();
  expect(perform).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("#3348: the linked Mac cancels setup, drops a private late reply and accepts the new bot", async () => {
  const start = Promise.withResolvers<AbortSignal>();
  const done = Promise.withResolvers<{ status: "ready" }>();
  const engine = viaMacSession({
    perform: async () => picture,
    close: vi.fn(),
    prepareCapture(signal) {
      start.resolve(signal);
      return done.promise;
    },
  });
  const active = actor();
  engine.activity!(active);
  const revoke = new AbortController();
  const pending = engine.prepareCapture!(revoke.signal);
  const preparing = await start.promise;
  revoke.abort();
  expect(await pending).toEqual({ status: "capture-failed" });
  await vi.waitFor(() => expect(preparing.aborted).toBe(true));
  done.resolve({ status: "ready" });
  engine.activity!(actor());
  expect(await engine.perform(shot, signal)).toEqual(picture);
  expect(active.stop).not.toHaveBeenCalled();
  engine.activity!(null);
});

it("#3348: input expires in transit and during the last Mac checks before dispatch", async () => {
  let now = macTime();
  const clock = vi.spyOn(process.hrtime, "bigint").mockImplementation(() => BigInt(now) * 1000000n);
  onTestFinished(() => clock.mockRestore());
  const driver = vi.fn<Driver["call"]>(async (name) => {
    const size = { screen_width: 600, screen_height: 400, scale_factor: 1 };
    if (name === "get_desktop_state")
      return { details: { ...size, screenshot_width: 600, screenshot_height: 400 }, png: "bound" };
    if (name === "get_screen_size") {
      now += FRAME_MS;
      return { details: { width: 600, height: 400, scale_factor: 1 } };
    }
    throw new Error("A late key reached the driver.");
  });
  const engine = viaMacSession({
    perform: vi.fn(),
    close: vi.fn(),
    controller: () =>
      macComputer(
        async () => "ready",
        async () => true,
        async () => ({ call: driver, close: vi.fn() }),
        undefined,
        true,
      ),
  });
  const active = actor();
  engine.activity!(active);
  const session = engine.controller!();
  expect(await session.perform(shot, signal)).toEqual({ ...picture, png: "" });
  engine.activity!({ kind: "controlling", name: undefined, stop: active.stop });
  for (const until of [undefined, now - 1, now + FRAME_MS + 1]) {
    expect(await session.perform(key, signal, until)).toEqual(failed);
  }
  expect(driver).toHaveBeenCalledOnce();
  expect(await session.perform(key, signal, now + FRAME_MS)).toEqual({ status: "stale" });
  expect(driver.mock.calls.map(([name]) => name)).toEqual(["get_desktop_state", "get_screen_size"]);
  engine.activity!(null);
});

it("#6835: after a stop the Mac answers only once the driver it closed is gone", async () => {
  const gone = Promise.withResolvers<void>();
  const typing = Promise.withResolvers<void>();
  const call: Driver["call"] = async (name, _, stop) => {
    if (name === "get_desktop_state") {
      const size = { screen_width: 600, screen_height: 400, scale_factor: 1 };
      return { details: { ...size, screenshot_width: 600, screenshot_height: 400 }, png: "p" };
    }
    typing.resolve();
    return new Promise((_, reject) => stop.addEventListener("abort", () => reject(stop.reason)));
  };
  const host = macComputer(
    async () => "ready",
    async () => true,
    async () => ({ call, close: vi.fn(), gone: gone.promise }),
  );
  await host.perform(shot, signal);
  const stop = new AbortController();
  const text = host.perform({ action: "type", text: "Hello" }, stop.signal);
  await typing.promise;
  stop.abort();
  expect(await text).toMatchObject({ status: "failed", typed: { count: 0, unsure: true } });
  const answered = vi.fn();
  const check = host.perform({ action: "check" }, signal).then(answered);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(answered).not.toHaveBeenCalled();
  gone.resolve();
  await check;
  expect(answered).toHaveBeenCalledWith({ status: "ready" });
});

it.each([
  ["lets Take control go on", undefined, "ready"],
  ["refuses it if the release isn't confirmed", "unconfirmed", "failed"],
] as const)(
  "#7298: a stop while the Mac is still being asked waits for that action's end, then %s",
  async (_, release, status) => {
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    let slow = false;
    const call = vi.fn<Driver["call"]>(async () => {
      const size = { screen_width: 600, screen_height: 400, scale_factor: 1 };
      return { details: { ...size, screenshot_width: 600, screenshot_height: 400 }, png: "p" };
    });
    const host = macComputer(
      async () => {
        if (slow) {
          slow = false;
          asked.resolve();
          await answer.promise;
        }
        return "ready";
      },
      async () => true,
      async () => ({ call, close: vi.fn(), gone: Promise.resolve(release) }),
    );
    await host.perform(shot, signal);
    slow = true;
    const stop = new AbortController();
    const pressing = host.perform(key, stop.signal);
    await asked.promise;
    stop.abort();
    const answered = vi.fn();
    const check = host.perform({ action: "check" }, signal).then(answered);
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Its driver is gone by now.
    expect(answered).not.toHaveBeenCalled();
    answer.resolve();
    expect(await pressing).toEqual(failed);
    await check;
    expect(answered).toHaveBeenCalledWith({ status });
    expect(call.mock.calls.map(([name]) => name)).toEqual(["get_desktop_state"]);
  },
);

it("#7298: an older app never gets a release request or confirms another controller's release", async () => {
  const [socket, peer] = duplexPair();
  const engine = linkedComputer(vi.fn(), () => socket);
  const active = actor();
  let requests = "";
  peer.on("data", (part: Buffer) => {
    requests += part.toString();
    const bind = requests.split("\n").find((line) => line.includes('"op":"bind"'));
    if (!bind || requests.includes('"op":"close"')) return;
    const { id } = JSON.parse(bind) as { id: number };
    peer.write(JSON.stringify({ id, result: picture }) + "\n");
  });
  engine.activity!(active);
  peer.write('{"version":1}\n');
  const lease = engine.controller!();
  expect(await lease.perform(shot, signal)).toEqual(picture);
  lease.close();
  expect(await lease.released!()).toBe(false);
  await vi.waitFor(() => expect(requests).toContain('"target":"control"'));
  expect(requests).not.toContain('"op":"release"');
  expect(active.stop).not.toHaveBeenCalled();
  engine.activity!(null);
  peer.destroy();
});

it("#3348: a handoff cancels the previous driver before binding the next one", async () => {
  const held = Promise.withResolvers<ComputerResult>();
  const started = Promise.withResolvers<AbortSignal>();
  const first = vi.fn<ComputerHost["perform"]>(async (input, signal) => {
    if (input.action === "screenshot") return picture;
    started.resolve(signal);
    return held.promise;
  });
  const second = vi.fn<ComputerHost["perform"]>(async (input) =>
    input.action === "screenshot" ? picture : { status: "confirmed" },
  );
  const closed = vi.fn();
  const controller = vi
    .fn()
    .mockReturnValueOnce({ perform: first, close: closed })
    .mockReturnValueOnce({ perform: second, close: vi.fn() });
  const engine = viaMacSession({ controller, perform: vi.fn(), close: vi.fn() });
  const active = actor();
  engine.activity!(active);
  const a = engine.controller!();
  await a.perform(shot, signal);
  engine.activity!({ kind: "controlling", name: "A", stop: active.stop });
  const pending = a.perform(key, signal, macTime() + FRAME_MS);
  const input = await started.promise;
  const b = engine.controller!();
  expect(await pending).toEqual(failed);
  expect(await b.perform(shot, signal)).toMatchObject({ status: "picture" });
  expect(input.aborted).toBe(true);
  expect(closed).toHaveBeenCalledOnce();
  held.resolve({ status: "confirmed" });
  a.close();
  engine.activity!({ kind: "controlling", name: "B", stop: active.stop });
  expect(await a.perform(key, signal, macTime() + FRAME_MS)).toEqual(failed);
  expect(await b.perform(key, signal, macTime() + FRAME_MS)).toEqual({ status: "confirmed" });
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(2);
  engine.activity!(null);
});

it("#3348: a failed control picture leaves no driver for a later key", async () => {
  const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status: "locked" }));
  const close = vi.fn();
  const engine = viaMacSession({
    perform: vi.fn(),
    close: vi.fn(),
    controller: () => ({ perform, close }),
  });
  const active = actor();
  engine.activity!(active);
  const lease = engine.controller!();
  expect(await lease.perform(shot, signal)).toEqual({ status: "locked" });
  expect(close).toHaveBeenCalledOnce();
  engine.activity!({ kind: "controlling", name: "Desk", stop: active.stop });
  expect(await lease.perform(key, signal, macTime() + FRAME_MS)).toEqual(failed);
  expect(perform).toHaveBeenCalledOnce();
  engine.activity!(null);
});

it("#3348: the Mac drops a repeated request and aborts its outstanding action", async () => {
  const [app, peer] = duplexPair();
  const waiting = Promise.withResolvers<ComputerResult>();
  const perform = vi.fn<ComputerHost["perform"]>(() => waiting.promise);
  const ended = Promise.withResolvers<void>();
  acceptComputer(app, () => ({ perform, close: vi.fn() }), vi.fn(), ended.resolve);
  const packet = JSON.stringify(call) + "\n";
  peer.write(JSON.stringify(show) + "\n" + packet + packet);
  await ended.promise;
  expect(perform).toHaveBeenCalledOnce();
  expect(perform.mock.calls[0]![1].aborted).toBe(true);
  waiting.resolve(picture);
  peer.destroy();
});

it.each([
  ["action before activity", JSON.stringify(call)],
  ["extra command", JSON.stringify({ ...call, launch: "other" })],
  ["malformed", "{"],
  ["unsolicited command", JSON.stringify({ op: "launch" })],
  ["oversize", "x".repeat(32769)],
  [
    "unsafe action",
    JSON.stringify({ ...call, action: { action: "settings", permission: "files" } }),
  ],
])("#3348: the app closes on %s without using a driver", async (name, invalid) => {
  const [app, peer] = duplexPair();
  const perform = vi.fn();
  const ended = Promise.withResolvers<void>();
  acceptComputer(app, () => ({ perform, close: vi.fn() }), vi.fn(), ended.resolve);
  if (name !== "action before activity") peer.write(JSON.stringify(show) + "\n");
  peer.write(invalid + "\n");
  await ended.promise;
  peer.destroy();
  expect(perform).not.toHaveBeenCalled();
  expect(app.destroyed).toBe(true);
});

it("#8016: Stop still disconnects an older engine immediately while typing", async () => {
  const [app, peer] = duplexPair();
  const began = Promise.withResolvers<void>();
  const perform = vi.fn<ComputerHost["perform"]>(() => {
    began.resolve();
    return new Promise<never>(() => {});
  });
  const menu = vi.fn<NonNullable<ComputerHost["activity"]>>();
  const ended = vi.fn();
  acceptComputer(app, () => ({ perform, close: vi.fn() }), menu, ended);
  const type = { op: "bot", id: 3_000_000, action: { action: "type", text: "one" } };
  peer.write(`${JSON.stringify(show)}\n${JSON.stringify(type)}\n`);
  await began.promise;
  menu.mock.lastCall![0]!.stop();
  expect(perform.mock.calls[0]![1].aborted).toBe(true);
  expect(ended).toHaveBeenCalledOnce();
  expect(app.destroyed).toBe(true);
  peer.destroy();
});

it("#7296: the linked Mac says that an app isn't in front or a press may have gone astray, and an engine from before that hears what it knows", async () => {
  const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status: "behind" }));
  const engine = viaMacSession({ perform, close: vi.fn() });
  const active = actor();
  engine.activity!(active);
  expect(await engine.perform(key, signal)).toEqual({ status: "behind" });
  expect(active.stop).not.toHaveBeenCalled();
  engine.activity!(null);
  for (const [id, answer, status] of [
    [2_000_000, "behind", "failed"],
    [2_000_000, "elsewhere", "sent"],
    [3_000_000, "behind", "behind"],
    [3_000_000, "elsewhere", "elsewhere"],
    // Only the app's own engine knows this one.
    [3_000_000, "slow", "failed"],
  ] as const) {
    perform.mockResolvedValue({ status: answer });
    const [app, peer] = duplexPair();
    acceptComputer(app, () => ({ perform, close: vi.fn() }), vi.fn(), vi.fn());
    peer.write(`${JSON.stringify(show)}\n${JSON.stringify({ op: "bot", id, action: key })}\n`);
    let said = "";
    peer.on("data", (part: Buffer) => (said += part.toString()));
    await vi.waitFor(() => expect(said).toContain(`{"id":${id},"result":{"status":"${status}"}}`));
    peer.destroy();
  }
});

it("#4192: the linked Mac says when input would land in Clawtrate, and the session stays open", async () => {
  const perform = vi.fn<ComputerHost["perform"]>(async (input) =>
    input.action === "screenshot" ? picture : { status: "own-window" },
  );
  const engine = viaMacSession({
    perform,
    close: vi.fn(),
    controller: () => ({ perform, close: vi.fn() }),
  });
  const active = actor();
  engine.activity!(active);
  expect(await engine.perform(key, signal)).toEqual({ status: "own-window" });
  expect(await engine.perform(shot, signal)).toEqual(picture);
  const lease = engine.controller!();
  await lease.perform(shot, signal);
  engine.activity!({ kind: "controlling", name: "Desk", stop: active.stop });
  for (let press = 0; press < 2; press++)
    expect(await lease.perform(key, signal, macTime() + FRAME_MS)).toEqual({
      status: "own-window",
    });
  expect(active.stop).not.toHaveBeenCalled();
  engine.activity!(null);
});
