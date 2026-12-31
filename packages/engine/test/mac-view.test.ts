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
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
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
    controller: () => ({ perform, close, released: () => true }),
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
  const calls = view.callers(
    record,
    () => true,
    undefined,
    () => record.view((state) => state.runningTurn(taskId)?.id),
  );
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

const releaseRefusal = {
  refused: "The Mac couldn't confirm that the keys and mouse buttons were released.",
};

async function dragging(route: "direct" | "linked", reports = true) {
  const s = setup(route);
  const next = new AbortController();
  const down = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const up = Promise.withResolvers<boolean>();
  const released = vi.fn(() => {
    closing.resolve();
    return up.promise;
  });
  const controller = vi.fn(() => ({
    perform: s.perform,
    close: s.close,
    ...(reports && { released }),
  }));
  s.host.controller = controller;
  const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
  s.host.activity = activity;
  const frame = await s.take();
  await s.read(true, next.signal);
  s.perform.mockImplementationOnce(async (_, signal) => {
    down.resolve();
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { status: "failed" };
  });
  const drag = s.input(frame, { action: "drag", x: 0, y: 0, to_x: 0.5, to_y: 0.5 });
  await down.promise;
  return { ...s, next, drag, controller, closing: closing.promise, up, released, activity };
}

for (const route of ["direct", "linked"] as const) {
  it(`#7298: a second device waits for the ${route} drag to release before binding or acting`, async () => {
    const s = await dragging(route);
    const pause = s.view.held()!;
    const taking = s.set(true, s.next.signal);
    await s.closing;
    expect(await s.drag).toEqual(denied);
    expect(s.controller).toHaveBeenCalledOnce();
    expect(s.view.held()).toBe(pause);
    const waiting = await s.read(true, s.next.signal);
    expect(waiting).toMatchObject({ occupied: true });
    expect(waiting.frameId).toBeUndefined();
    expect(await s.input(waiting.frameId, click, s.next.signal)).toEqual(denied);
    s.up.resolve(true);
    expect(await taking).toEqual({ value: true });
    expect(s.controller).toHaveBeenCalledTimes(2);
    expect(s.released).toHaveBeenCalledOnce();
    expect(pause.aborted).toBe(false);
    const fresh = await s.read(true, s.next.signal);
    expect(await s.input(fresh.frameId, click, s.next.signal)).toEqual({ value: true });
  });

  it(`#7298: a ${route} controller without a release report cannot pass on a drag`, async () => {
    const s = await dragging(route, false);
    expect(await s.set(true, s.next.signal)).toEqual(releaseRefusal);
    expect(await s.drag).toEqual(denied);
    expect(s.controller).toHaveBeenCalledOnce();
  });

  it(`#7298: an unconfirmed ${route} drag release stops the session and refuses the other device`, async () => {
    const s = await dragging(route);
    const taking = s.set(true, s.next.signal);
    await s.closing;
    s.up.resolve(false);
    expect(await taking).toEqual(releaseRefusal);
    expect(await s.drag).toEqual(denied);
    expect(s.view.held()).toBeUndefined();
    expect(await s.read(true, s.next.signal)).toMatchObject({ control: false, status: "failed" });
    expect(s.controller).toHaveBeenCalledOnce();
  });
}

it.each(["late", "missing"])(
  "#7298: a %s release cannot grant control after the deadline",
  async (when) => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const s = await dragging("direct");
    const taking = s.set(true, s.next.signal);
    await s.closing;
    vi.advanceTimersByTime(3000);
    expect(await taking).toEqual(releaseRefusal);
    if (when === "late") s.up.resolve(true);
    expect(await s.drag).toEqual(denied);
    expect(s.controller).toHaveBeenCalledOnce();
    expect(s.view.held()).toBeUndefined();
    expect(await s.set(true, s.next.signal)).toEqual(denied);
  },
);

it("#7298: a release past the deadline is refused even before the timeout callback runs", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const s = await dragging("direct");
  const taking = s.set(true, s.next.signal);
  await s.closing;
  vi.advanceTimersByTime(3001);
  s.up.resolve(true);
  expect(await taking).toEqual(releaseRefusal);
  expect(await s.drag).toEqual(denied);
  expect(s.controller).toHaveBeenCalledOnce();
});

it("#7298: losing the installed app during release refuses the handoff even if the helper answers later", async () => {
  const s = await dragging("linked");
  const taking = s.set(true, s.next.signal);
  await s.closing;
  s.activity.mock.lastCall![0]!.stop();
  expect(await taking).toEqual(releaseRefusal);
  s.up.resolve(true);
  expect(await s.drag).toEqual(denied);
  expect(s.controller).toHaveBeenCalledOnce();
  expect(s.view.held()).toBeUndefined();
});

it.each(["handback", "disconnect", "takeover"])(
  "#7298: after %s a third device cannot bypass the first drag's release",
  async (how) => {
    const s = await dragging("direct");
    const third = new AbortController();
    await s.read(true, third.signal);
    const pause = s.view.held()!;
    const first =
      how === "handback"
        ? s.set(false)
        : how === "takeover"
          ? s.set(true, s.next.signal)
          : undefined;
    if (how === "disconnect") s.peer.abort();
    await s.closing;
    const taking = s.set(true, third.signal);
    s.next.abort();
    expect(await s.drag).toEqual(denied);
    expect(pause.aborted).toBe(false);
    expect(s.controller).toHaveBeenCalledOnce();
    s.up.resolve(true);
    if (first) expect(await first).toEqual(how === "handback" ? { value: false } : denied);
    expect(await taking).toEqual({ value: true });
    expect(s.controller).toHaveBeenCalledTimes(2);
    expect(s.released).toHaveBeenCalledOnce();
    expect(s.view.held()).toBe(pause);
  },
);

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

/** A running turn of the view's task, and its Stop and end as the engine's tools hear of them. */
function running({ record, place, view }: ReturnType<typeof setup>) {
  const { taskId } = place;
  sendMessage(record, taskId, `send-${record.snapshot(taskId).turns.length}`);
  const turnId = record.snapshot(taskId).turns.at(-1)!.id;
  const commit = (kind: string, more = {}) => {
    record.commit({ id: `${kind}-${turnId}`, kind, payload: { turnId, ...more }, at: 3000 });
    if (kind !== "turn.begin") view.end(taskId, turnId);
  };
  commit("turn.begin");
  return {
    turnId,
    stop: () => commit("turn.stop"),
    end: () => commit("turn.end", { status: "finished" }),
  };
}

it("#7267: the tab and chat get the verified turn only when it owns the picture throughout capture", async () => {
  const s = setup();
  expect(await s.read()).not.toHaveProperty("turnId");
  const first = running(s);
  expect(await s.read(false)).toMatchObject({ turnId: first.turnId });
  const gate = Promise.withResolvers<ComputerPreview>();
  s.preview.mockReturnValueOnce(gate.promise);
  const late = s.read();
  first.end();
  const next = running(s);
  Object.assign(s.place, { turnId: next.turnId });
  const joined = s.read();
  gate.resolve({ status: "frame", jpeg: "previous run" });
  expect(await late).not.toHaveProperty("turnId");
  expect(await joined).toMatchObject({ status: "failed" });
  expect(await s.set(true)).toEqual(denied);
  expect(await s.read()).toMatchObject({ turnId: next.turnId });
});

it("#7267: an old local chat cannot pause the Mac after another run has taken it", async () => {
  const s = setup();
  const first = running(s);
  first.end();
  running(s);
  expect(
    await s.calls["computer.control"](
      { ...s.place, turnId: first.turnId, take: true },
      s.peer.signal,
    ),
  ).toEqual(denied);
  expect(s.pause).not.toHaveBeenCalled();
});

it.each(["stop", "end"] as const)(
  "#7267: control taken from the chat goes at its run's %s, with every picture and key after it",
  async (how) => {
    const s = setup();
    const run = running(s);
    Object.assign(s.place, { turnId: run.turnId });
    const frameId = await s.take();
    // A picture is on its way, and a key waits to be sent.
    const gate = Promise.withResolvers<ComputerPreview>();
    s.preview.mockReturnValueOnce(gate.promise);
    const late = s.read();
    run[how]();
    expect(s.view.held()).toBeUndefined();
    expect(s.close).toHaveBeenCalledTimes(1);
    expect(await s.input(frameId)).toEqual(denied);
    gate.resolve({ status: "frame", jpeg: "after the end" });
    const over = { status: "failed", control: false, working: false };
    expect(await late).toEqual(over);
    const asked = s.preview.mock.calls.length;
    expect(await s.read()).toEqual(over);
    expect(await s.set(true)).toEqual(denied);
    // The Mac isn't even looked at, and a later run of the same chat isn't this view's.
    if (how === "end") running(s);
    expect(await s.read(false)).toEqual(over);
    expect(s.preview).toHaveBeenCalledTimes(asked);
  },
);

it("#7267: a view from the chat cannot change or omit its run when taking control or sending input", async () => {
  const s = setup();
  const { turnId } = running(s);
  const plain = { ...s.place };
  Object.assign(s.place, { turnId });
  await s.read();
  expect(
    await s.calls["computer.control"]({ ...plain, take: true }, s.peer.signal, caller),
  ).toEqual(denied);
  const frameId = await s.take();
  expect(
    await s.calls["computer.input"]({ ...plain, input: click, frameId }, s.peer.signal, caller),
  ).toEqual(denied);
  expect(await s.input(frameId)).toEqual({ value: true });
});

it("#7267: stopping while the chat takes control cancels the handoff", async () => {
  const s = setup();
  const run = running(s);
  Object.assign(s.place, { turnId: run.turnId });
  await s.read();
  const pause = Promise.withResolvers<ComputerResult>();
  s.pause.mockReturnValueOnce(pause.promise);
  const taking = s.set(true);
  run.stop();
  pause.resolve({ status: "confirmed" });
  expect(await taking).toEqual(denied);
  expect(s.perform).not.toHaveBeenCalled();
  expect(s.view.held()).toBeUndefined();
});

it("#7267: control taken from the Computer tab goes on after the run", async () => {
  const s = setup();
  const run = running(s);
  await s.take();
  run.stop();
  run.end();
  expect(s.view.paused()).toBe(true);
  expect(await s.input((await s.read()).frameId)).toEqual({ value: true });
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

it("#7267: watching another task cannot end the chat's control of the Mac", async () => {
  const s = setup();
  const { turnId } = running(s);
  Object.assign(s.place, { turnId });
  await s.take();
  const other = taskIdOf(createTask(s.record, "other"));
  const gate = Promise.withResolvers<ComputerPreview>();
  s.preview.mockReturnValueOnce(gate.promise);
  const watching = s.calls["computer.view"](
    { taskId: other, view: "other", full: true },
    new AbortController().signal,
    caller,
  );
  const controlling = s.read();
  gate.resolve({ status: "frame", jpeg: "shared" });
  const tab = await watching;
  expect(tab).toMatchObject({ value: { jpeg: "shared", occupied: true } });
  expect(tab).not.toHaveProperty("value.turnId");
  expect(tab).not.toHaveProperty("value.frameId");
  const frame = await controlling;
  expect(frame).toMatchObject({ turnId, jpeg: "shared", control: true });
  expect(frame.frameId).toEqual(expect.any(String));
  expect(await s.input(frame.frameId)).toEqual({ value: true });
});
