// A bot's first use of a Mac that isn't ready, on a whole engine with its owner and a paired device
// on their own sockets. The Mac is a stand-in in memory: no screen, permission or app is touched.
import { join } from "node:path";
import { duplexPair, type Duplex } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ComputerHost, ComputerResult } from "../src/computer.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { acceptComputer } from "../src/mac/accept.ts";
import { linkedComputer } from "../src/mac/linked.ts";
import { computerWords, macBlockedPrompt } from "../src/tools/computer-words.ts";
import { connect, manualClock, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

type Inspect = NonNullable<ComputerHost["installation"]>["inspect"];
type State = Awaited<ReturnType<Inspect>>;

const PICTURE = { status: "picture", width: 160, height: 90, png: "AAAA" } as const;
let ids = 0;

async function send(peer: Peer, t: "call" | "command", kind: string, payload: Frame) {
  const id = `sent-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (each) => (each.t === "answer" || each.t === "result") && each.id === id);
}

async function made(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const frame = await send(peer, "command", kind, payload);
  expect(frame, String(frame.reason)).toMatchObject({ ok: true });
  return (frame.made as string[])[0]!;
}

/**
 * Ada on an engine called studio, whose every turn makes the calls of `inputs`, by default one
 * screenshot, and says what it was told.
 */
async function studio(
  computerHost: ComputerHost,
  always = false,
  inputs: readonly Frame[] = [{ action: "screenshot" }],
) {
  const engine = await startEngine({
    home: join(tempDir("engine-check-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([
      [
        "codex",
        new ScriptedAgent({
          turns: Array.from({ length: 4 }, (_, n) =>
            inputs.map((input, at) => ({
              ...{ type: "tool" as const, id: `call-${n}-${at}`, tool: "computer" },
              ...{ input, tell: true },
            })),
          ),
        }),
      ],
    ]),
    env: {},
    clock: manualClock(),
    computer: { host: "studio", os: "macOS", arch: "arm64" },
    control: { platform: "darwin" },
    computerHost,
  });
  onTestFinished(() => engine.close());
  const me = await owner(engine.port);
  const botId = await made(me, "bot.create", { name: "Ada", job: "", agent: "codex" });
  me.send({ t: "follow", stream: "shell" });
  await until(
    me,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  if (always)
    expect(await send(me, "call", "computer.set", { botId, on: true })).toMatchObject({ ok: true });
  const { value } = await send(me, "call", "device.code.create", {});
  const join_ = async (hello: Frame) => {
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...hello });
    return { peer, welcome: await peer.next() };
  };
  const { code } = value as { code: string };
  const { peer: desk, welcome } = await join_({ pair: { code, name: "Desk" } });
  const taskId = await made(me, "task.create", { botId, title: "Note" });
  const record = async (of = taskId) => {
    me.send({ t: "follow", stream: "task", taskId: of });
    return until(me, (frame) => frame.t === "task.snapshot" && frame.taskId === of);
  };
  const requests = async (of = taskId) => (await record(of)).requests as Frame[];
  // Following the task gives us the snapshot and every change after it, even on a slow machine.
  const changed = (of: string, kind: string) =>
    until(
      me,
      (frame) =>
        frame.t === "task.events" &&
        frame.taskId === of &&
        (frame.events as Frame[]).some((event) => event.kind === kind),
    );
  /** The request that waits, once `count` were made. */
  const waiting = async (count: number, of = taskId) => {
    let all = await requests(of);
    while (all.length < count) {
      await changed(of, "request.changed");
      all = await requests(of);
    }
    expect(all).toHaveLength(count);
    expect(all.at(-1)).toMatchObject({ status: "open" });
    return all.at(-1)!;
  };
  const press = (peer: Peer, request: Frame, answer: Frame) =>
    send(peer, "command", "request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer,
    });
  /** What the bot said once its turn ended. */
  const said = async (of = taskId) => {
    let snapshot = await record(of);
    if ((snapshot.turns as Frame[]).some((turn) => turn.status === "running")) {
      await changed(of, "turn.ended");
      snapshot = await record(of);
    }
    expect((snapshot.turns as Frame[]).some((turn) => turn.status === "running")).toBe(false);
    return (snapshot.messages as Frame[]).filter((each) => each.role === "bot").at(-1)?.text;
  };
  const shellTask = async (of = taskId) => {
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    const { tasks } = await until(peer, (frame) => frame.t === "shell");
    return (tasks as Frame[]).find(({ id }) => id === of)!;
  };
  return {
    shellTask,
    ...{ me, desk, welcome, join: join_, botId, taskId, record, requests, waiting, press, said },
    begin: (of = taskId) =>
      made(me, "message.send", { taskId: of, text: "Write a note in TextEdit" }),
    another: () => made(me, "task.create", { botId, title: "List" }),
    /** Someone takes control of the Mac or gives it back, on a connection of their own. */
    control: async (take: boolean) =>
      send(await owner(engine.port), "call", "computer.control", { take }),
    /** What a device that connects now is told of the task's use of the Mac. */
    row: async (of = taskId) => {
      const { usesMac, macPaused, macWaits } = await shellTask(of);
      return { usesMac, macPaused, macWaits };
    },
  };
}

it.each([false, true])(
  "#8694: an unanswered Mac check with saved access %s tells the bot to try again and creates no approval to notify about",
  async (always) => {
    const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status: "check-timeout" }));
    const s = await studio({ perform, close: vi.fn() }, always);
    await s.begin();
    expect(await s.said()).toBe("This Mac didn't answer in time. Try again.");
    expect(perform.mock.calls.map(([call]) => call.action)).toEqual([
      always ? "screenshot" : "check",
    ]);
    expect(await s.requests()).toEqual([]);
    expect(await s.shellTask()).not.toHaveProperty("asking");
  },
);

it("#8694: a timeout while checking an earlier denial dismisses the old request and never repeats the screenshot", async () => {
  const answer = Promise.withResolvers<ComputerResult>();
  const perform = vi
    .fn<ComputerHost["perform"]>()
    .mockResolvedValueOnce({ status: "recording" })
    .mockImplementation(() => answer.promise);
  const s = await studio({ perform, close: vi.fn() }, true);
  await s.begin();
  const card = await s.waiting(1);
  expect(card.action).toMatchObject({ computer: "recording" });
  answer.resolve({ status: "check-timeout" });
  expect(await s.said()).toBe("This Mac didn't answer in time. Try again.");
  expect(perform.mock.calls.map(([call]) => call.action)).toEqual([
    "screenshot",
    ...Array<string>(6).fill("check"),
  ]);
  expect(await s.requests()).toMatchObject([{ id: card.id, status: "closed" }]);
  expect(await s.shellTask()).not.toHaveProperty("asking");
});

it("#7040: a Mac that stays silent after a press closes the card too, and an answer in between starts the count again", async () => {
  const answer = Promise.withResolvers<ComputerResult>();
  let looks = 0;
  const perform = vi.fn<ComputerHost["perform"]>(async () => {
    looks += 1;
    if (looks === 6) return answer.promise;
    return { status: looks === 1 ? "recording" : "check-timeout" };
  });
  const s = await studio({ perform, close: vi.fn() }, true);
  await s.begin();
  const { id: requestId, turnId } = await s.waiting(1);
  await vi.waitFor(() => expect(perform).toHaveBeenCalledTimes(6), 8000);
  expect(await send(s.me, "call", "computer.settings", { turnId, requestId })).toMatchObject({
    ok: true,
  });
  answer.resolve({ status: "recording" });
  expect(await s.said()).toBe("This Mac didn't answer in time. Try again.");
  // Four silent looks, the answer, then the press, tried each time, until six more were silent.
  expect(perform.mock.calls.map(([call]) => call.action)).toEqual([
    "screenshot",
    ...Array<string>(5).fill("check"),
    ...Array<string>(6).fill("settings"),
  ]);
  expect(await s.requests()).toMatchObject([{ id: requestId, status: "closed" }]);
}, 20_000);

it.each([
  ["goes on once the Mac answers", 2, undefined],
  ["ends once the Mac stays silent", Infinity, "This Mac didn't answer in time. Try again."],
] as const)(
  "#7040: right after a permission is turned on, a run %s",
  async (_what, slow, ends) => {
    const calls: string[] = [];
    let looks = 0;
    const perform = vi.fn<ComputerHost["perform"]>(async ({ action }) => {
      calls.push(action);
      if (calls.length === 1) return { status: "recording" };
      if (calls.length === 2) return { status: "ready" };
      if (++looks <= slow) return { status: "check-timeout" };
      return action === "screenshot" ? PICTURE : { status: "ready" };
    });
    const s = await studio({ perform, close: vi.fn() }, true);
    await s.begin();
    const said = await s.said();
    if (ends) expect(said).toBe(ends);
    else expect(said).not.toContain("didn't answer in time");
    expect(calls).toEqual(
      ends
        ? ["screenshot", "check", "screenshot", ...Array<string>(5).fill("check")]
        : ["screenshot", "check", "screenshot", "check", "check", "screenshot"],
    );
    expect(await s.requests()).toMatchObject([{ status: "answered" }]);
  },
  20_000,
);

const AGAIN = { optionId: "check_again" };
const ALLOW = { optionId: "allow_once" };
const NOT_NOW = { optionId: "decline" };

it.each([
  ["absent", "absent"],
  ["old", "old"],
  ["copies", "copies"],
  ["outside", "outside"],
  ["locked", "locked"],
  ["display", "display"],
  ["failed", "unknown"],
] as const)(
  "#6456: a standalone Mac found %s waits in the task, a paired press looks once, and access is still asked for",
  async (found, macBlocked) => {
    let state: State = found;
    const inspect = vi.fn<Inspect>(async () => state);
    const perform = vi.fn<ComputerHost["perform"]>(async () => PICTURE);
    const s = await studio({ installation: { inspect }, perform, close: vi.fn() });
    expect(s.welcome).toMatchObject({ macComputer: true, computer: { host: "studio" } });
    await s.begin();
    const first = await s.waiting(1);
    expect(first).toMatchObject({
      kind: "approval",
      action: { kind: "access", macBlocked },
      prompt: macBlockedPrompt(macBlocked, "studio"),
    });
    expect(first.action).not.toHaveProperty("computer");
    // Nothing looks by itself, not even once the Mac would be ready.
    state = "ready";
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(inspect).toHaveBeenCalledOnce();

    expect(await s.press(s.desk, first, AGAIN)).toMatchObject({ ok: true });
    const consent = await s.waiting(2);
    expect(consent.action).toMatchObject({ computer: "consent", macAccess: "checking" });
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(perform).not.toHaveBeenCalled();
    const { task } = (await s.record()) as { task: Frame };
    expect(task.mayUseMac).not.toBe(true);
    expect(await s.press(s.desk, consent, ALLOW)).toMatchObject({ ok: true });
    expect(await s.said()).toBe("Screenshot, 160 by 90 pixels.");
    expect(((await s.record()).turns as Frame[]).length).toBe(1);
  },
);

it("#6456: each press on a Mac that is still locked is one more look, and Not now says why and ends it", async () => {
  const inspect = vi.fn<Inspect>(async () => "locked");
  const perform = vi.fn<ComputerHost["perform"]>();
  const s = await studio({ installation: { inspect }, perform, close: vi.fn() });
  await s.begin();
  const first = await s.waiting(1);
  // A yes for good, or words, is no press on this card.
  expect(await s.press(s.desk, first, { ...AGAIN, always: true })).toMatchObject({ ok: false });
  expect(await s.press(s.desk, first, { optionId: "always_allow" })).toMatchObject({ ok: false });
  expect(await s.press(s.desk, first, AGAIN)).toMatchObject({ ok: true });
  // The same press sent again, as from a second device, looks no second time.
  expect(await s.press(s.me, first, AGAIN)).toMatchObject({ ok: false });
  const second = await s.waiting(2);
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(await s.press(s.me, second, NOT_NOW)).toMatchObject({ ok: true });
  expect(await s.said()).toBe(computerWords("studio").locked);
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(perform).not.toHaveBeenCalled();
});

/** The installed app at the far end of the engine's link: it answers only once `answers`. */
function linkedApp() {
  const app = { answers: false };
  const perform = vi.fn(async (): Promise<ComputerResult> => PICTURE);
  const open = vi.fn((): Duplex => {
    const [socket, peer] = duplexPair();
    if (app.answers) acceptComputer(peer, () => ({ perform, close() {} }), vi.fn(), vi.fn());
    else setImmediate(() => socket.destroy());
    return socket;
  });
  const inspect = vi.fn<Inspect>(async () => "ready");
  const {
    activity,
    prepareCapture,
    perform: act,
    close,
  } = linkedComputer(async () => ({ status: "ready" }), open);
  const host: ComputerHost = {
    ...{ perform: act, close },
    ...(activity && { activity }),
    ...(prepareCapture && { prepareCapture }),
    installation: { inspect },
  };
  return { app, host, open, inspect, perform };
}

it("#6456: an app that never answered is opened again only at the person's press, on the yes it had", async () => {
  const { app, host, open, perform } = linkedApp();
  const s = await studio(host);
  await s.begin();
  expect(await s.press(s.desk, await s.waiting(1), ALLOW)).toMatchObject({ ok: true });
  const stalled = await s.waiting(2);
  expect(stalled.action).toEqual({ kind: "access", macBlocked: "unopened" });
  app.answers = true;
  await new Promise((resolve) => setTimeout(resolve, 900));
  expect(open).toHaveBeenCalledOnce();
  expect(await s.press(s.desk, stalled, AGAIN)).toMatchObject({ ok: true });
  expect(await s.said()).toBe("Screenshot, 160 by 90 pixels.");
  expect(open).toHaveBeenCalledTimes(2);
  expect(perform).toHaveBeenCalledOnce();
  expect(await s.requests()).toHaveLength(2);
});

it.each(["Not now", "Stop", "access turned off"] as const)(
  "#6456: after %s an app that never answered isn't opened again",
  async (how) => {
    const { app, host, open, perform } = linkedApp();
    const s = await studio(host, true);
    await s.begin();
    const stalled = await s.waiting(1);
    app.answers = true;
    if (how === "Not now") await s.press(s.desk, stalled, NOT_NOW);
    if (how === "Stop") await send(s.desk, "command", "turn.stop", { turnId: stalled.turnId });
    if (how === "access turned off")
      await send(s.desk, "call", "computer.set", { botId: s.botId, on: false });
    await s.said();
    expect(await s.press(s.desk, stalled, AGAIN)).toMatchObject({ ok: false });
    expect((await s.requests()).map((each) => each.status)).not.toContain("open");
    expect(open).toHaveBeenCalledOnce();
    expect(perform).not.toHaveBeenCalled();
  },
);

it.each(["Stop", "access turned off"] as const)(
  "#6456: %s while a bot waits for a locked Mac ends the wait, and a late press looks at nothing",
  async (how) => {
    const inspect = vi.fn<Inspect>(async () => "locked");
    const perform = vi.fn<ComputerHost["perform"]>();
    const s = await studio({ installation: { inspect }, perform, close: vi.fn() }, true);
    await s.begin();
    const first = await s.waiting(1);
    if (how === "Stop") await send(s.me, "command", "turn.stop", { turnId: first.turnId });
    else await send(s.me, "call", "computer.set", { botId: s.botId, on: false });
    await s.said();
    expect((await s.requests()).map((each) => each.status)).toEqual(["closed"]);
    expect(await s.press(s.desk, first, AGAIN)).toMatchObject({ ok: false });
    expect(inspect).toHaveBeenCalledOnce();
    expect(perform).not.toHaveBeenCalled();
  },
);

it("#6456: a paired device that drops and comes back finds the same card, and nothing looked meanwhile", async () => {
  const inspect = vi.fn<Inspect>(async () => "absent");
  const s = await studio({ installation: { inspect }, perform: vi.fn(), close: vi.fn() });
  await s.begin();
  const first = await s.waiting(1);
  const { token } = s.welcome.device as { token: string };
  s.desk.socket.close();
  const { peer, welcome } = await s.join({ credential: token });
  expect(welcome).toMatchObject({ t: "welcome", macComputer: true });
  peer.send({ t: "follow", stream: "task", taskId: s.taskId });
  const held = await until(peer, (frame) => frame.t === "task.snapshot");
  expect(held.requests).toMatchObject([{ id: first.id, status: "open" }]);
  expect(inspect).toHaveBeenCalledOnce();
  expect(await s.press(peer, first, NOT_NOW)).toMatchObject({ ok: true });
  expect(await s.said()).toBe(computerWords("studio").absent);
  expect(inspect).toHaveBeenCalledOnce();
});

/**
 * A Mac that waits for Screen Recording. Once `granted` it is `block` to the setup frame, or to the
 * first picture after it, until `clear`. `did` is what it was asked, without the looks.
 */
function settingUp(at: "setup" | "screenshot", block: "locked" | "display") {
  const mac = { granted: false, clear: false, did: [] as string[] };
  const seen = (action: string) => {
    mac.did.push(action);
    return !mac.clear && action === at;
  };
  const host: ComputerHost = {
    async perform({ action }) {
      if (!mac.granted) return { status: "recording" };
      if (action === "check") return { status: "ready" };
      if (seen(action)) return { status: block };
      return action === "screenshot" ? PICTURE : { status: "confirmed" };
    },
    prepareCapture: async () => ({ status: seen("setup") ? block : "ready" }),
    close: vi.fn(),
  };
  return { mac, host };
}

const SETUPS = [
  ["setup", "locked"],
  ["setup", "display"],
  ["screenshot", "locked"],
  ["screenshot", "display"],
] as const;

it.each(SETUPS)(
  "#6609: once Screen Recording is allowed, a Mac whose %s finds it %s keeps the request, and only a press goes on",
  async (at, block) => {
    const { mac, host } = settingUp(at, block);
    const s = await studio(host, true);
    await s.begin();
    expect((await s.waiting(1)).action).toMatchObject({ computer: "recording" });
    mac.granted = true;
    const blocked = await s.waiting(2);
    expect(blocked.action).toEqual({ kind: "access", macBlocked: block });
    const before = at === "setup" ? ["setup"] : ["setup", "screenshot"];
    expect(mac.did).toEqual(before);

    // The Mac is ready, and the device comes back. Neither looks again.
    mac.clear = true;
    const { token } = s.welcome.device as { token: string };
    s.desk.socket.close();
    await s.join({ credential: token });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mac.did).toEqual(before);
    expect(await s.press(s.me, blocked, AGAIN)).toMatchObject({ ok: true });
    expect(await s.said()).toBe("Screenshot, 160 by 90 pixels.");
    // A setup frame that never came is still taken before the picture.
    expect(mac.did).toEqual([...before, ...(at === "setup" ? ["setup"] : []), "screenshot"]);
    expect(((await s.record()).turns as Frame[]).length).toBe(1);
    expect(await s.requests()).toHaveLength(2);
  },
);

it.each(SETUPS)(
  "#6609: Stop after the %s found a Mac %s ends the request, and a late press looks at nothing",
  async (at, block) => {
    const { mac, host } = settingUp(at, block);
    const s = await studio(host, true);
    await s.begin();
    await s.waiting(1);
    mac.granted = true;
    const blocked = await s.waiting(2);
    const before = [...mac.did];
    mac.clear = true;
    await send(s.desk, "command", "turn.stop", { turnId: blocked.turnId });
    await s.said();
    expect(await s.press(s.me, blocked, AGAIN)).toMatchObject({ ok: false });
    expect((await s.requests()).map((each) => each.status)).not.toContain("open");
    expect(mac.did).toEqual(before);
  },
);

it("#6609: a Mac that locks during a later setup, after the bot typed, ends the request and repeats nothing", async () => {
  const { mac, host } = settingUp("setup", "locked");
  mac.granted = true;
  const perform = vi.fn<ComputerHost["perform"]>(async (action, signal) => {
    const result = await host.perform(action, signal);
    // macOS takes Screen Recording back once the first text is in.
    if (action.action === "type") mac.granted = false;
    return result;
  });
  const s = await studio({ ...host, perform }, true, [
    { action: "screenshot" },
    { action: "type", text: "Buy milk" },
    { action: "key", keys: "enter" },
  ]);
  await s.begin();
  expect((await s.waiting(1)).action).toMatchObject({ computer: "recording" });
  mac.granted = true;
  expect(await s.said()).toBe(computerWords("studio").locked);
  expect(await s.requests()).toHaveLength(1);
  expect(mac.did).toEqual(["screenshot", "type", "setup"]);
});

const SAW = "Screenshot, 160 by 90 pixels.";

/** A Mac that is locked until told otherwise, as its app or its first picture says. */
function lockedMac(says: "app" | "picture") {
  const mac = { locked: true };
  const perform = vi.fn<ComputerHost["perform"]>(async ({ action }) => {
    if (action === "check") return { status: "ready" };
    if (mac.locked) return { status: "locked" };
    return action === "screenshot" ? PICTURE : { status: "confirmed" };
  });
  const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
  const host: ComputerHost = {
    ...{ perform, activity, close: vi.fn() },
    ...(says === "app" && {
      installation: { inspect: async () => (mac.locked ? "locked" : "ready") },
    }),
  };
  const did = (action: string) => perform.mock.calls.filter(([each]) => each.action === action);
  return { mac, host, perform, activity, did };
}

it.each(["app", "picture"] as const)(
  "#6630: while a task waits for a Mac its %s found locked, another one uses it, and a press then goes on",
  async (says) => {
    const { mac, host, did } = lockedMac(says);
    const s = await studio(host, true);
    const other = await s.another();
    await s.begin();
    const first = await s.waiting(1);
    mac.locked = false;
    const before = did("screenshot").length;
    await s.begin(other);
    expect(await s.said(other)).toBe(SAW);
    expect(await s.requests(other)).toEqual([]);
    // The first task's request is as it was, and nothing looked for it.
    expect(await s.requests()).toMatchObject([{ id: first.id, status: "open" }]);
    expect(did("screenshot")).toHaveLength(before + 1);
    expect(await s.press(s.me, first, AGAIN)).toMatchObject({ ok: true });
    expect(await s.said()).toBe(SAW);
    expect(did("screenshot")).toHaveLength(before + 2);
  },
);

/** The press a waiting card offers, by the words on it. */
const lookAgain = (request: Frame) => ({
  optionId: (request.options as Frame[]).find(({ label }) => label === "Check again")!.id,
});

/**
 * Ada's first task waits for a Mac that was `found` so, and since then her other one has it: its
 * picture is on its way until `finish`. With `asks`, each was allowed the Mac for its task alone.
 */
async function busyMac(found: "app" | "picture" | "unopened", asks = false) {
  const { mac, host, perform, activity, did } = lockedMac(found === "app" ? "app" : "picture");
  const s = await studio(host, !asks);
  const other = await s.another();
  const allow = { optionId: "allow_once" };
  if (found === "unopened") perform.mockResolvedValueOnce({ status: "unopened" });
  await s.begin();
  if (asks) await s.press(s.me, await s.waiting(1), allow);
  const first = await s.waiting(asks ? 2 : 1);
  mac.locked = false;
  const before = did("screenshot").length;
  const picture = Promise.withResolvers<ComputerResult>();
  const hold = () => perform.mockImplementationOnce(() => picture.promise);
  // With a card the Mac is looked at once before it, so the picture is held after that.
  if (!asks) hold();
  await s.begin(other);
  if (asks) {
    const consent = await s.waiting(1, other);
    hold();
    await s.press(s.me, consent, allow);
  }
  await vi.waitFor(() => expect(did("screenshot")).toHaveLength(before + 1));
  const asked = perform.mock.calls.length;
  return {
    ...{ s, first, did },
    /** The other task keeps the Mac, and nothing more was asked of it. */
    untouched() {
      expect(perform).toHaveBeenCalledTimes(asked);
      expect(perform.mock.lastCall![1].aborted).toBe(false);
      expect(activity.mock.lastCall![0]).toMatchObject({ kind: "bot", name: "Ada" });
    },
    async finish() {
      picture.resolve(PICTURE);
      expect(await s.said(other)).toBe(SAW);
    },
  };
}

const IN_USE = { ok: false, reason: computerWords("studio").inUse };
const CLOSED = { ok: false, reason: "That question is no longer open." };

it.each(["picture", "unopened"] as const)(
  "#6630: a press while another task has the Mac is refused, and the same request waits for a later one (%s)",
  async (found) => {
    const { s, first, did, untouched, finish } = await busyMac(found);
    const pictures = did("screenshot").length;
    // Twice: the request waits however often it is pressed.
    for (const _ of [1, 2])
      expect(await s.press(s.me, first, lookAgain(first))).toMatchObject(IN_USE);
    // Who may not press isn't told of another task.
    expect(await s.press(s.desk, first, lookAgain(first))).toMatchObject({
      ok: false,
      reason: "not allowed",
    });
    expect(await s.requests()).toMatchObject([{ id: first.id, status: "open" }]);
    untouched();

    // The Mac being free again is no press.
    await finish();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await s.requests()).toMatchObject([{ id: first.id, status: "open" }]);
    expect(did("screenshot")).toHaveLength(pictures);
    expect(await s.press(s.me, first, lookAgain(first))).toMatchObject({ ok: true });
    expect(await s.said()).toBe(SAW);
    expect(did("screenshot")).toHaveLength(pictures + 1);
    const { turns, requests } = await s.record();
    expect(turns).toHaveLength(1);
    expect(requests).toMatchObject([{ id: first.id, status: "answered" }]);
  },
);

it.each(["Stop", "Not now", "access ended"] as const)(
  "#6630: after a press refused because another task has the Mac, %s ends the request and leaves that task alone",
  async (how) => {
    const { s, first, did, untouched, finish } = await busyMac("picture", how === "access ended");
    const pictures = did("screenshot").length;
    expect(await s.press(s.me, first, lookAgain(first))).toMatchObject(IN_USE);
    if (how === "Stop") await send(s.me, "command", "turn.stop", { turnId: first.turnId });
    if (how === "Not now") expect(await s.press(s.me, first, NOT_NOW)).toMatchObject({ ok: true });
    if (how === "access ended")
      expect(await send(s.me, "call", "computer.task.end", { taskId: s.taskId })).toMatchObject({
        ok: true,
      });
    const told = await s.said();
    if (how === "Not now") expect(told).toBe(computerWords("studio").locked);
    // A late press hears that the request is over, not that the Mac is in use.
    expect(await s.press(s.me, first, lookAgain(first))).toMatchObject(CLOSED);
    expect((await s.requests()).map((each) => each.status)).not.toContain("open");
    untouched();
    await finish();
    expect(did("screenshot")).toHaveLength(pictures);
  },
);

it("#6630: a device that drops after its press was refused finds the same request, and only a new press looks", async () => {
  const { s, first, did, untouched, finish } = await busyMac("app");
  const pictures = did("screenshot").length;
  expect(await s.press(s.desk, first, lookAgain(first))).toMatchObject(IN_USE);
  const { token } = s.welcome.device as { token: string };
  s.desk.socket.close();
  untouched();
  await finish();
  const { peer } = await s.join({ credential: token });
  peer.send({ t: "follow", stream: "task", taskId: s.taskId });
  const held = await until(peer, (frame) => frame.t === "task.snapshot");
  expect(held.requests).toMatchObject([{ id: first.id, status: "open" }]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(did("screenshot")).toHaveLength(pictures);
  expect(await s.press(peer, first, lookAgain(first))).toMatchObject({ ok: true });
  expect(await s.said()).toBe(SAW);
  expect(did("screenshot")).toHaveLength(pictures + 1);
});

it("#6630: a click planned on a picture from before another task had the Mac is never sent", async () => {
  const { mac, host, perform, did } = lockedMac("picture");
  mac.locked = false;
  const click = { action: "click", x: 8, y: 8 };
  const s = await studio(host, true, [{ action: "screenshot" }, click]);
  const other = await s.another();
  // The screenshot changes the level while waiting() reads task snapshots on this same socket.
  const level = (to: string) => s.me.call("computer.level", { botId: s.botId, level: to });
  await level("view");
  // Its level goes up as it looks, so the click asks again, and finds the Mac locked.
  perform.mockImplementationOnce(async () => {
    await level("control");
    return PICTURE;
  });
  perform.mockImplementationOnce(async () => ({ status: "locked" }));
  await s.begin();
  const blocked = await s.waiting(1);
  expect(blocked.action).toEqual({ kind: "access", macBlocked: "locked" });
  await send(s.me, "call", "computer.set", { botId: s.botId, on: true });
  await s.begin(other);
  await s.said(other);
  expect(did("click")).toHaveLength(1);
  expect(await s.press(s.me, blocked, AGAIN)).toMatchObject({ ok: true });
  expect(await s.said()).toBe("Take a fresh screenshot before continuing.");
  expect(did("click")).toHaveLength(1);
});

it("#6630: after Not now the rest of that run stays off the Mac, though another task used it since", async () => {
  const { host, did } = lockedMac("picture");
  const s = await studio(host, true, [{ action: "screenshot" }, { action: "screenshot" }]);
  await s.begin();
  expect(await s.press(s.me, await s.waiting(1), NOT_NOW)).toMatchObject({ ok: true });
  expect(await s.said()).toBe("Computer use stopped.");
  expect(await s.requests()).toHaveLength(1);
  expect(did("screenshot")).toHaveLength(1);
});

const preview = async () => ({ status: "frame", jpeg: "example" }) as const;
const OFF_THE_MAC = { usesMac: undefined, macPaused: undefined, macWaits: undefined };
const PAUSED = { usesMac: true, macPaused: true, macWaits: true };

it("#6630: a task that takes the Mac back while someone has control is paused, and looks only once control is back", async () => {
  const { mac, host, did } = lockedMac("picture");
  const s = await studio({ ...host, preview }, true);
  await s.begin();
  const first = await s.waiting(1);
  mac.locked = false;
  expect(await s.control(true)).toMatchObject({ value: true });
  // It waits for a person at its request, not for control.
  expect(await s.row()).toEqual(OFF_THE_MAC);
  const pictures = did("screenshot").length;
  expect(await s.press(s.me, first, lookAgain(first))).toMatchObject({ ok: true });
  await vi.waitFor(async () => expect(await s.row()).toEqual(PAUSED));
  expect(did("screenshot")).toHaveLength(pictures);
  await s.control(false);
  expect(await s.said()).toBe(SAW);
  expect(did("screenshot")).toHaveLength(pictures + 1);
  expect(await s.row()).toEqual(OFF_THE_MAC);
});

it.each(["Stop", "access turned off"] as const)(
  "#6630: %s once a task has the Mac back and is paused ends it with no picture, and control stays taken",
  async (how) => {
    const { mac, host, did } = lockedMac("picture");
    const s = await studio({ ...host, preview }, true);
    const other = await s.another();
    await s.begin();
    const first = await s.waiting(1);
    mac.locked = false;
    await s.control(true);
    await s.press(s.me, first, lookAgain(first));
    await vi.waitFor(async () => expect(await s.row()).toEqual(PAUSED));
    const pictures = did("screenshot").length;
    const access = (on: boolean) => send(s.me, "call", "computer.set", { botId: s.botId, on });
    if (how === "Stop") await send(s.me, "command", "turn.stop", { turnId: first.turnId });
    else await access(false);
    await s.said();
    expect(await s.row()).toEqual(OFF_THE_MAC);
    if (how === "access turned off") await access(true);
    // Whoever is next waits for the same control.
    await s.begin(other);
    await vi.waitFor(async () => expect(await s.row(other)).toEqual(PAUSED));
    expect(did("screenshot")).toHaveLength(pictures);
    await s.control(false);
    expect(await s.said(other)).toBe(SAW);
    expect(did("screenshot")).toHaveLength(pictures + 1);
  },
);

it.each(["Stop", "Not now"] as const)(
  "#6630: %s in a waiting task leaves Take control to wait until another task's typing has ended",
  async (how) => {
    const { mac, host, perform, did } = lockedMac("picture");
    const s = await studio({ ...host, preview }, true, [
      { action: "screenshot" },
      { action: "type", text: "Some words" },
    ]);
    const other = await s.another();
    await s.begin();
    const first = await s.waiting(1);
    mac.locked = false;
    const act = perform.getMockImplementation()!;
    const stopped = Promise.withResolvers<ComputerResult>();
    perform.mockImplementation((action, signal) => {
      if (action.action === "check") return stopped.promise;
      if (action.action !== "type") return act(action, signal);
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve({ status: "failed" }), { once: true }),
      );
    });
    await s.begin(other);
    await vi.waitFor(() => expect(did("type")).toHaveLength(1));
    const closed = vi.mocked(host.close).mock.calls.length;
    let answer: Frame | undefined;
    const taking = s.control(true).then((frame) => (answer = frame));
    await vi.waitFor(() => expect(did("check")).toHaveLength(1));
    // The typing was told to end and the Mac hasn't said so. The waiting task changes none of it.
    expect(await s.press(s.me, first, lookAgain(first))).toMatchObject(IN_USE);
    if (how === "Stop") await send(s.me, "command", "turn.stop", { turnId: first.turnId });
    else expect(await s.press(s.me, first, NOT_NOW)).toMatchObject({ ok: true });
    await s.said();
    expect(host.close).toHaveBeenCalledTimes(closed);
    expect(perform.mock.lastCall![1].aborted).toBe(false);
    expect(answer).toBeUndefined();
    expect((await s.row(other)).macPaused).toBeUndefined();
    stopped.resolve({ status: "ready" });
    expect(await taking).toMatchObject({ value: true });
    expect(await s.row(other)).toEqual(PAUSED);
    expect(await s.row()).toEqual(OFF_THE_MAC);
    await s.control(false);
    expect(await s.said(other)).toContain("Control returned.");
    expect(did("type")).toHaveLength(1);
  },
);

it("#6630: Stop from a viewer of the waiting task ends its request", async () => {
  const { host, activity } = lockedMac("picture");
  const s = await studio({ ...host, preview }, true);
  await s.begin();
  const first = await s.waiting(1);
  await send(s.me, "call", "computer.view", { taskId: s.taskId, view: "own", full: false });
  expect(activity.mock.lastCall![0]).toMatchObject({ kind: "watching" });
  activity.mock.lastCall![0]!.stop();
  expect(await s.said()).toBe("Computer use stopped.");
  expect(await s.press(s.me, first, AGAIN)).toMatchObject({ ok: false });
  expect((await s.requests()).map((each) => each.status)).toEqual(["closed"]);
});

it("#6456: a routine's run on a locked Mac is told so at once and leaves no card waiting", async () => {
  const inspect = vi.fn<Inspect>(async () => "locked");
  const s = await studio({ installation: { inspect }, perform: vi.fn(), close: vi.fn() });
  const checkInId = await made(s.me, "checkin.create", {
    ...{ botId: s.botId, name: "Morning", text: "Look at the Mac", target: "one-task" },
    schedule: { kind: "every", ms: 86_400_000, anchor: 0 },
  });
  expect(await send(s.me, "command", "checkin.run", { checkInId })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(inspect).toHaveBeenCalledOnce());
  const taskId = await vi.waitFor(async () => {
    s.me.send({ t: "read", id: `runs-${++ids}`, kind: "checkin.runs", payload: { checkInId } });
    const read = await until(s.me, (frame) => frame.id === `runs-${ids}`);
    const ran = (read.value as { runs: Frame[] }).runs[0]!;
    expect(ran.turn).toMatchObject({ state: "done" });
    return ran.taskId as string;
  });
  const record = await s.record(taskId);
  expect((record.messages as Frame[]).at(-1)?.text).toBe(computerWords("studio").locked);
  expect(record.requests).toEqual([]);
});

it("#6456: a Mac that is unlocked while the person has control gets nothing from the bot until they give it back", async () => {
  let locked = true;
  const perform = vi.fn<ComputerHost["perform"]>(async ({ action }) =>
    locked ? { status: "locked" } : action === "check" ? { status: "ready" } : PICTURE,
  );
  const preview = vi.fn(async () => ({ status: "frame" as const, jpeg: "example" }));
  const s = await studio({ perform, preview, close: vi.fn() }, true);
  await s.begin();
  const first = await s.waiting(1);
  expect(first.action).toEqual({ kind: "access", macBlocked: "locked" });
  const control = (take: boolean) =>
    send(s.me, "call", "computer.control", { taskId: s.taskId, view: "own", take });
  expect(await control(true)).toMatchObject({ value: true });
  locked = false;
  perform.mockClear();
  expect(await s.press(s.me, first, AGAIN)).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(perform).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(perform.mock.calls.map(([{ action }]) => action)).toEqual(["check"]);
  await control(false);
  expect(await s.said()).toBe("Screenshot, 160 by 90 pixels.");
  expect(perform.mock.calls.map(([{ action }]) => action)).toEqual(["check", "screenshot"]);
});

it("#6631: a check is offered as no yes, so an app that doesn't know it can't show Allow or say Allowed", async () => {
  const inspect = vi.fn<Inspect>(async () => "copies");
  const perform = vi.fn<ComputerHost["perform"]>();
  const s = await studio({ installation: { inspect }, perform, close: vi.fn() });
  await s.begin();
  const first = await s.waiting(1);
  // An app draws an approval it doesn't know with these labels once an option is no yes it knows.
  expect(first.options).toEqual([
    { id: "check_again", label: "Check again" },
    { id: "decline", label: "Not now" },
  ]);
  expect(await s.press(s.desk, first, ALLOW)).toMatchObject({ ok: false });
  expect(await s.press(s.desk, first, AGAIN)).toMatchObject({ ok: true });
  const second = await s.waiting(2);
  expect(second.action).toEqual({ kind: "access", macBlocked: "copies" });
  const { task, requests } = (await s.record()) as { task: Frame; requests: Frame[] };
  expect(requests[0]).toMatchObject({ status: "answered", answer: AGAIN });
  expect(task.mayUseMac).not.toBe(true);
  s.me.send({ t: "follow", stream: "shell" });
  const shell = await until(s.me, (frame) => frame.t === "shell");
  expect((shell.bots as Frame[]).find((bot) => bot.id === s.botId)).toMatchObject({
    canUseMac: false,
  });
  expect(await s.press(s.desk, second, NOT_NOW)).toMatchObject({ ok: true });
  expect(await s.said()).toBe(computerWords("studio").copies);
  expect(perform).not.toHaveBeenCalled();
});

it.each([
  ["locked", "studio is locked. Unlock it, then check again."],
  ["display", "studio has no available display. Wake or connect it, then check again."],
  [
    "absent",
    "Clawtrate isn't installed on studio. Put it in Applications there and open it once, then check again.",
  ],
  ["old", "Clawtrate on studio is too old for this. Update it there, then check again."],
  [
    "copies",
    "There is more than one copy of Clawtrate on studio. Keep only the one in Applications there, then check again.",
  ],
  [
    "outside",
    "Clawtrate isn't in the Applications folder on studio. Move it there and open it, then check again.",
  ],
  ["unopened", "Clawtrate didn't open on studio. Open it there once, then check again."],
  ["unknown", "Clawtrate couldn't check studio. The check gave no reason, so check again."],
] as const)(
  "#6631: on a Mac found %s an app without the card says what to do, that checking allows nothing, and what can follow",
  (block, does) => {
    expect(macBlockedPrompt(block, "studio")).toBe(
      `${does} Checking ${block === "unopened" ? "opens Clawtrate once more" : "only looks"} and allows nothing. If the bot still needs your OK, it asks separately.`,
    );
  },
);

it("#6456: the card's words name the computer, or the bot's when it has no name", () => {
  expect(macBlockedPrompt("locked")).toMatch(/^The bot's computer is locked\. /u);
  expect(macBlockedPrompt("unopened")).toMatch(/^Clawtrate didn't open on the bot's computer\. /u);
});
