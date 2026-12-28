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
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

type Inspect = NonNullable<ComputerHost["installation"]>["inspect"];
type State = Awaited<ReturnType<Inspect>>;

const PICTURE = { status: "picture", width: 160, height: 90, png: "AAAA" } as const;
let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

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
  const requests = async () => (await record()).requests as Frame[];
  /** The request that waits, once `count` were made. */
  const waiting = (count: number) =>
    vi.waitFor(async () => {
      const all = await requests();
      expect(all).toHaveLength(count);
      expect(all.at(-1)).toMatchObject({ status: "open" });
      return all.at(-1)!;
    });
  const press = (peer: Peer, request: Frame, answer: Frame) =>
    send(peer, "command", "request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer,
    });
  /** What the bot said once its turn ended. */
  const said = () =>
    vi.waitFor(async () => {
      const { turns, messages } = await record();
      expect((turns as Frame[]).some((turn) => turn.status === "running")).toBe(false);
      return (messages as Frame[]).filter((each) => each.role === "bot").at(-1)?.text;
    });
  return {
    ...{ me, desk, welcome, join: join_, botId, taskId, record, requests, waiting, press, said },
    begin: () => made(me, "message.send", { taskId, text: "Write a note in TextEdit" }),
  };
}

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
    const blocked = await vi.waitFor(() => s.waiting(2), { timeout: 4000 });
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
    const blocked = await vi.waitFor(() => s.waiting(2), { timeout: 4000 });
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
  expect(await vi.waitFor(() => s.said(), { timeout: 4000 })).toBe(computerWords("studio").locked);
  expect(await s.requests()).toHaveLength(1);
  expect(mac.did).toEqual(["screenshot", "type", "setup"]);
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
