import { expect, it, onTestFinished, vi } from "vitest";
import {
  FRAME_MS,
  type ComputerHost,
  type ComputerPreview,
  type ComputerSession,
  type ComputerResult,
} from "../src/computer.ts";
import { computerActivity } from "../src/tools/computer-activity.ts";
import { computerView } from "../src/tools/computer-view.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { viaMacSession } from "./mac-session.ts";

const caller = { deviceId: "manager", host: "desk" };
const denied = { refused: expect.any(String) };
const click = { action: "click", x: 0.3, y: 0.9 };

function setup(route: "direct" | "linked" = "direct") {
  const record = testRecord();
  const taskId = taskIdOf(createTask(record));
  const peer = new AbortController();
  const place = { taskId, view: "window" };
  const perform = vi.fn<ComputerSession["perform"]>(async (a) =>
    a.action === "screenshot"
      ? { status: "picture", png: "private", width: 800, height: 600 }
      : { status: "confirmed" },
  );
  const preview = vi.fn<NonNullable<ComputerHost["preview"]>>(async () => ({
    status: "frame",
    jpeg: "live",
  }));
  const close = vi.fn();
  const host: ComputerHost = {
    perform: vi.fn(),
    close: vi.fn(),
    controller: () => ({ perform, close }),
    preview,
  };
  const pause = vi.fn<() => Promise<ComputerResult> | undefined>();
  const target = route === "linked" ? viaMacSession(host) : host;
  const activity = computerActivity(target, () => view.stop());
  const view = computerView(target, pause, activity);
  onTestFinished(() => {
    view.release();
    activity?.clear();
  });
  const calls = view.callers(record, () => true);
  const read = async (full = true, socket = peer.signal) => {
    const result = await calls["computer.view"]({ ...place, full }, socket, caller);
    if ("refused" in result) throw new Error(result.refused);
    return result.value as {
      control: boolean;
      occupied?: boolean;
      frameId?: string;
      validForMs?: number;
    };
  };
  const set = (take: boolean, socket = peer.signal) =>
    calls["computer.control"]({ ...place, take }, socket, caller);
  const take = async () => {
    expect((await read()).frameId).toBeUndefined();
    expect(await set(true)).toEqual({ value: true });
    const frame = await read();
    expect(frame).toMatchObject({ control: true, frameId: expect.any(String) });
    return frame.frameId;
  };
  const input = (frameId: unknown, data: unknown = click, socket = peer.signal) =>
    calls["computer.input"]({ ...place, frameId, input: data }, socket, caller);
  return {
    peer,
    place,
    record,
    view,
    calls,
    host,
    perform,
    preview,
    close,
    pause,
    read,
    set,
    take,
    input,
  };
}

for (const route of ["direct", "linked"] as const) {
  it.each(["expiry", "input", "handoff", "within deadline"])(
    `#3348: a shared ${route} picture keeps its original deadline and controller across %s`,
    async (scenario) => {
      const { preview, take, read, set, input, peer } = setup(route);
      vi.useFakeTimers({ toFake: ["performance"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const first = await take();
      const viewer = new AbortController().signal;
      await read(true, viewer);
      // Both the direct pipe and the private connection share an outstanding full read.
      const started = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<ComputerPreview>();
      preview.mockImplementation((full) => {
        if (!full) return Promise.resolve({ status: "frame", jpeg: "small" });
        started.resolve();
        return pending.promise;
      });
      const watching = read(true, viewer);
      await started.promise;
      expect(await read(false)).toMatchObject({ jpeg: "small" });
      if (scenario === "expiry") vi.advanceTimersByTime(FRAME_MS + 1);
      if (scenario === "input") expect(await input(first)).toEqual({ value: true });
      if (scenario === "handoff") expect(await set(true, viewer)).toEqual({ value: true });
      if (scenario === "within deadline") vi.advanceTimersByTime(FRAME_MS - 200);
      const owner = scenario === "handoff" ? viewer : peer.signal;
      const joining = read(true, owner);
      pending.resolve({ status: "frame", jpeg: "shared" });
      const picture = await joining;
      expect(await watching).toMatchObject({ jpeg: "shared", control: true });
      expect(picture).toMatchObject({ jpeg: "shared", control: true });
      if (scenario === "within deadline") {
        expect(picture).toMatchObject({ frameId: expect.any(String), validForMs: 200 });
        vi.advanceTimersByTime(201);
      } else {
        expect(picture).not.toHaveProperty("frameId");
      }
      expect(await input(picture.frameId, click, owner)).toEqual(denied);
      preview.mockResolvedValue({ status: "frame", jpeg: "new" });
      const next = await read(true, owner);
      expect(next).toMatchObject({ jpeg: "new", frameId: expect.any(String) });
      expect(await input(next.frameId, click, owner)).toEqual({ value: true });
    },
  );
}

it("#3348: one paired view can act only on its own fresh full picture", async () => {
  const { perform, host, record, read, take, set, calls, place, peer, input } = setup();
  const other = new AbortController();
  expect(await set(true)).toEqual(denied);
  await read(false);
  expect(await set(true)).toEqual(denied);
  const frameId = await take();
  expect(await read(false)).not.toHaveProperty("frameId");
  expect(await set(true, other.signal)).toEqual(denied);
  expect(await read(true, other.signal)).toMatchObject({ occupied: true, control: true });
  expect(await set(false, other.signal)).toEqual(denied);
  expect(await input(frameId, click, other.signal)).toEqual(denied);
  for (const wrong of [{ view: "other" }, { taskId: "gone" }, { frameId: "old" }]) {
    expect(
      await calls["computer.input"](
        { ...place, frameId, input: click, ...wrong },
        peer.signal,
        caller,
      ),
    ).toEqual(denied);
  }
  expect(await calls["computer.input"]({ ...place, frameId, input: click }, peer.signal)).toEqual(
    denied,
  );
  expect(await input(frameId)).toEqual({ value: true });
  expect(perform).toHaveBeenLastCalledWith(
    { action: "click", x: 240, y: 540 },
    expect.any(AbortSignal),
    expect.any(Number),
  );
  expect(await input(frameId)).toEqual(denied);
  expect(
    await input((await read()).frameId, { action: "drag", x: 0, y: 0, to_x: 0.99999, to_y: 0.5 }),
  ).toEqual({ value: true });
  expect(perform).toHaveBeenLastCalledWith(
    { action: "drag", x: 0, y: 0, to: { x: 799, y: 300 } },
    expect.any(AbortSignal),
    expect.any(Number),
  );
  expect(await input((await read()).frameId, { action: "type", text: "private letter" })).toEqual({
    value: true,
  });
  expect(host.perform).not.toHaveBeenCalled();
  expect(JSON.stringify(record.eventsAfter(0))).not.toMatch(/private|live|window/);
  expect(await set(false)).toEqual({ value: false });
  expect(await input(frameId)).toEqual(denied);
});

it("#3348: the newest press wins without resuming the bot or carrying over an old drag", async () => {
  const { view, peer, read, set, take, input, perform } = setup();
  const other = new AbortController();
  const frame = await take();
  const paused = view.held()!;
  expect(await read(true, other.signal)).toMatchObject({ occupied: true });
  const pending = Promise.withResolvers<ComputerResult>();
  perform.mockReturnValueOnce(pending.promise);
  const transfer = set(true, other.signal);
  expect(view.held()).toBe(paused);
  expect(paused.aborted).toBe(false);
  expect(await read()).toMatchObject({ control: true, occupied: true, taken: true });
  expect(await set(false)).toEqual(denied);
  expect(await input(frame, { action: "drag", x: 0, y: 0, to_x: 0.3, to_y: 0.4 })).toEqual(denied);
  pending.resolve({ status: "picture", width: 800, height: 600, png: "bound" });
  expect(await transfer).toEqual({ value: true });
  const second = await read(true, other.signal);
  expect(second).toMatchObject({ control: true, frameId: expect.any(String) });
  expect(second).not.toHaveProperty("taken");
  expect(await input(second.frameId, click, other.signal)).toEqual({ value: true });
  peer.abort();
  expect(view.held()).toBe(paused);
  expect(paused.aborted).toBe(false);
  other.abort();
  expect(paused.aborted).toBe(true);
  expect(view.held()).toBeUndefined();
});

it("#3348: a transfer cancels outstanding input and its late result cannot end the next hold", async () => {
  const { view, read, set, take, input, perform } = setup();
  const second = new AbortController().signal;
  const old = await take();
  const result = Promise.withResolvers<ComputerResult>();
  perform.mockReturnValueOnce(result.promise);
  const pending = input(old);
  const original = perform.mock.calls.at(-1)![1];
  const pause = view.held();
  await read(true, second);
  expect(await set(true, second)).toEqual({ value: true });
  expect(original.aborted).toBe(true);
  result.resolve({ status: "sent" });
  expect(await pending).toEqual(denied);
  expect(view.held()).toBe(pause);
  const lost = await read();
  expect(lost).toMatchObject({ taken: true, occupied: true });
  expect(await set(true)).toEqual({ value: true });
  expect(await input(old)).toEqual(denied);
  expect(await read()).not.toHaveProperty("taken");
  expect(await read(true, second)).toMatchObject({ taken: true, occupied: true });
});

it("#3348: malformed, stale or concurrent input never waits for a later frame", async () => {
  const { perform, take, input, read, view } = setup();
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const first = await take();
  for (const data of [
    { action: "settings" },
    { action: "screenshot" },
    { action: "check" },
    { ...click, x: -1 },
    { ...click, y: 1 },
    { ...click, x: NaN },
    { ...click, command: "other" },
    { action: "key", keys: "anything+x" },
    { action: "type", text: "a".repeat(33) },
    { action: "scroll", x: 0, y: 0, amount: 1000 },
  ]) {
    expect(await input(first, data)).toEqual(denied);
  }
  vi.advanceTimersByTime(1250);
  expect(await input(first)).toEqual(denied);
  expect(perform).toHaveBeenCalledTimes(1);
  const gate = Promise.withResolvers<ComputerResult>();
  perform.mockReturnValueOnce(gate.promise);
  const pending = input((await read()).frameId, { action: "key", keys: "cmd+s" });
  expect(perform).toHaveBeenLastCalledWith(
    { action: "key", key: "s", modifiers: ["cmd"] },
    expect.any(AbortSignal),
    expect.any(Number),
  );
  const next = (await read()).frameId;
  expect(next).toBeUndefined();
  expect(await input(next)).toEqual(denied);
  gate.resolve({ status: "confirmed" });
  expect(await pending).toEqual({ value: true });
  expect(await input(next)).toEqual(denied);
  expect(perform).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(4100);
  expect(view.held()).toBeUndefined();
  expect(await input(next)).toEqual(denied);
});

it.each(["locked", "display", "recording", "failed"] as const)(
  "#3348: %s ends control without a handback press",
  async (status) => {
    const { take, preview, read, view, input, close } = setup();
    const frame = await take();
    preview.mockResolvedValueOnce({ status });
    expect(await read()).toMatchObject({ control: false, status });
    expect(view.held()).toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
    expect(await input(frame)).toEqual(denied);
  },
);

it("#3348: a Mac check failure, view close or lost socket stops input immediately", async () => {
  const { take, perform, input, view, set, peer, close } = setup();
  const first = await take();
  perform.mockResolvedValueOnce({ status: "accessibility" });
  expect(await input(first)).toEqual(denied);
  expect(view.held()).toBeUndefined();
  const second = await take();
  expect(await set(false)).toEqual({ value: false });
  expect(await input(second)).toEqual(denied);
  const third = await take();
  const gate = Promise.withResolvers<ComputerResult>();
  perform.mockReturnValueOnce(gate.promise);
  const pending = input(third);
  const signal = perform.mock.calls.at(-1)![1];
  peer.abort();
  expect(signal.aborted).toBe(true);
  expect(view.held()).toBeUndefined();
  gate.resolve({ status: "confirmed" });
  expect(await pending).toEqual(denied);
  expect(close).toHaveBeenCalledTimes(3);
});

it("#6835: a second device that takes over while the bot still has to stop isn't told that someone has control", async () => {
  const { view, read, set, pause } = setup();
  const second = new AbortController().signal;
  const gate = Promise.withResolvers<ComputerResult>();
  pause.mockReturnValue(gate.promise);
  await read();
  await read(true, second);
  const first = set(true);
  const taking = set(true, second);
  expect(view.held()).toBeDefined();
  expect(view.paused()).toBe(false);
  expect(await read(false)).toMatchObject({ control: false });
  gate.resolve({ status: "failed" });
  expect(await first).toEqual(denied);
  expect(await taking).toEqual({ value: true });
  expect(view.paused()).toBe(true);
  // Passed on from one who has it, it stays paused throughout.
  await read(true);
  const back = set(true);
  expect(view.paused()).toBe(true);
  expect(await back).toEqual({ value: true });
});

it("#3348: leaving during a bot action cancels takeover before the viewer driver starts", async () => {
  const { peer, view, read, set, pause, perform } = setup();
  const gate = Promise.withResolvers<ComputerResult>();
  pause.mockReturnValueOnce(gate.promise);
  await read();
  const taking = set(true);
  expect(view.held()).toBeDefined();
  peer.abort();
  expect(view.held()).toBeUndefined();
  gate.resolve({ status: "sent" });
  expect(await taking).toEqual(denied);
  expect(perform).not.toHaveBeenCalled();
});
