// How long a yes to the engine's Mac lasts when one person uses the engine (#6463): one run, the
// task, or always, and how the task's is taken back. A whole engine with its owner and a paired
// device on their own sockets. The agent and the Mac are stand-ins in memory.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ComputerHost } from "../src/computer.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { withArchivedTasks } from "../src/tasks/state.ts";
import { RULED_OUT } from "../src/tools/computer.ts";
import { connect, manualClock, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

const PICTURE = { status: "picture", width: 160, height: 90, png: "AAAA" } as const;
const SAW = "Screenshot, 160 by 90 pixels.";
const STOPPED = "Computer use stopped.";
const CHOICES = [
  { id: "allow_run", label: "Allow for this run" },
  { id: "allow_once", label: "Allow for this task" },
  { id: "always_allow", label: "Always allow" },
];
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

/** The settled tasks of Ada's that still have access, as `peer` is told; undefined where it isn't. */
const settledOf = (shell: { bots: Frame[] }): unknown[] | undefined =>
  (shell.bots.find((bot) => bot.name === "Ada")!.settledMac as Frame[] | undefined)?.map(
    ({ id }) => id,
  );

/** The Mac as the app's own engine reaches it, and as a standalone engine finds the app on it. */
const MACS = {
  local: (): ComputerHost => ({ perform: vi.fn(async () => PICTURE), close: vi.fn() }),
  paired: (): ComputerHost => ({
    installation: { inspect: async () => "ready" },
    perform: vi.fn(async () => PICTURE),
    close: vi.fn(),
  }),
};
type From = keyof typeof MACS;

/** An engine on which Ada and Bo take two screenshots a run. `from`: whose app answers. */
async function studio(from: From, home = join(tempDir("engine-run-"), "home"), people = false) {
  const computerHost = MACS[from]();
  /** Set, a run waits for it between its two pictures. */
  const held: { until?: Promise<void> } = {};
  const shot = (id: string) => ({
    ...{ type: "tool" as const, id, tool: "computer" },
    ...{ input: { action: "screenshot" }, tell: true },
  });
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([
      [
        "codex",
        new ScriptedAgent({
          turns: Array.from({ length: 6 }, (_, n) => [
            ...[shot(`one-${n}`), { type: "pause" as const, ms: 1 }, shot(`two-${n}`)],
          ]),
          clock: { sleep: async () => held.until },
        }),
      ],
    ]),
    env: {},
    clock: manualClock(),
    computer: { host: "studio", os: "macOS", arch: "arm64" },
    control: { platform: "darwin" },
    people,
    computerHost,
  });
  let closed: Promise<void> | undefined;
  const close = () => (closed ??= engine.close());
  onTestFinished(close);
  const me = await owner(engine.port);
  const shell = async (peer = me) => {
    peer.send({ t: "follow", stream: "shell" });
    const frame = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return frame as Frame & { bots: Frame[]; tasks: Frame[] };
  };
  const bots: Record<string, string> = {};
  for (const name of ["Ada", "Bo"]) {
    const there = (await shell()).bots.find((bot) => bot.name === name);
    bots[name] = there
      ? String(there.id)
      : await made(me, "bot.create", { name, job: "", agent: "codex" });
  }
  await vi.waitFor(async () =>
    expect((await shell()).bots.map((bot) => bot.status)).toEqual(["ready", "ready"]),
  );
  const { value } = await send(me, "call", "device.code.create", {});
  const desk = await connect(engine.port);
  const { code } = value as { code: string };
  desk.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Desk" } });
  const welcome = await desk.next();
  /** The app that answers: the owner's own on this Mac, or the paired one. */
  const app = from === "local" ? me : desk;
  const task = (bot = "Ada") => made(me, "task.create", { botId: bots[bot], title: "Note" });
  const record = async (taskId: string) => {
    me.send({ t: "follow", stream: "task", taskId });
    const frame = await until(me, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    me.send({ t: "unfollow", stream: "task", taskId });
    return frame as Frame & { requests: Frame[]; turns: Frame[]; messages: Frame[] };
  };
  const ask = (taskId: string) => made(me, "message.send", { taskId, text: "Look at the Mac" });
  /** The task's `count`th card, once it waits. */
  const card = (taskId: string, count: number) =>
    vi.waitFor(async () => {
      const { requests } = await record(taskId);
      expect(requests).toHaveLength(count);
      expect(requests.at(-1)).toMatchObject({ status: "open", action: { computer: "consent" } });
      return requests.at(-1)!;
    });
  const answer = (request: Frame, optionId: string, peer = app) =>
    send(peer, "command", "request.answer", {
      ...{ turnId: request.turnId, requestId: request.id },
      answer: { optionId },
    });
  /** What the task's last run said once it ended, with how many cards the task has had. */
  const ended = (taskId: string, runs: number) =>
    vi.waitFor(async () => {
      const { turns, messages, requests } = await record(taskId);
      expect(turns).toHaveLength(runs);
      expect(turns.at(-1)!.status).not.toMatch(/running|queued/u);
      const said = messages.filter((each) => each.role === "bot").at(-1)?.text;
      return { said, cards: requests.length };
    });
  /** The tasks whose own yes stands, as the app that answers is told. */
  const allowed = async (peer = app) =>
    (await shell(peer)).tasks.filter((each) => each.mayUseMac).map((each) => each.id);
  const canUse = async (bot = "Ada") =>
    (await shell()).bots.find((each) => each.name === bot)!.canUseMac;
  const end = (taskId: unknown, peer = app) => send(peer, "call", "computer.task.end", { taskId });
  const pictures = () =>
    vi.mocked(computerHost.perform).mock.calls.filter(([{ action }]) => action === "screenshot")
      .length;
  /** From now on a run waits after its first picture, until what this gives is called. */
  const hold = () => {
    let go!: () => void;
    held.until = new Promise((resolve) => (go = resolve));
    return () => go();
  };
  return {
    ...{ me, desk, app, welcome, bots, home, close, pictures, hold },
    ...{ computerHost, port: engine.port },
    ...{ task, record, ask, card, answer, ended, allowed, canUse, end, shell },
  };
}

describe.each(["local", "paired"] as const)(
  "#6463: %s Mac access when one person decides",
  (from) => {
    it(`#6463: a yes for one run lets that ${from} run use the Mac and nothing after it`, async () => {
      const s = await studio(from);
      const taskId = await s.task();
      await s.ask(taskId);
      const first = await s.card(taskId, 1);
      expect(first.options).toEqual(CHOICES);
      expect(await s.answer(first, "allow_run")).toMatchObject({ ok: true });
      // Both pictures of that run came on the one yes.
      expect(await s.ended(taskId, 1)).toEqual({ said: SAW, cards: 1 });
      expect(s.pictures()).toBe(2);
      expect((await s.record(taskId)).requests).toMatchObject([
        { status: "answered", answer: { optionId: "allow_run" } },
      ]);
      // Nothing is kept: not for the task, and not for the bot.
      expect(await s.allowed()).toEqual([]);
      expect(await s.canUse()).toBe(false);
      // The second request in the same task asks again.
      await s.ask(taskId);
      const second = await s.card(taskId, 2);
      await s.answer(second, "allow_run");
      expect(await s.ended(taskId, 2)).toEqual({ said: SAW, cards: 2 });
    });

    it(`#6463: a yes for the task on the ${from} Mac covers its later runs, and no other task or bot`, async () => {
      const s = await studio(from);
      const [one, other, bos] = [await s.task(), await s.task(), await s.task("Bo")];
      await s.ask(one);
      await s.answer(await s.card(one, 1), "allow_once");
      await s.ended(one, 1);
      expect(await s.allowed()).toEqual([one]);
      expect(await s.canUse()).toBe(false);
      await s.ask(one);
      expect(await s.ended(one, 2)).toEqual({ said: SAW, cards: 1 });
      for (const taskId of [other, bos]) {
        await s.ask(taskId);
        await s.answer(await s.card(taskId, 1), "allow_run");
        expect(await s.ended(taskId, 1)).toEqual({ said: SAW, cards: 1 });
      }
      expect(await s.allowed()).toEqual([one]);
    });

    it(`#6608: a settled task's access to the ${from} Mac is told to who may end it, and only that one ends`, async () => {
      const s = await studio(from);
      const [one, other, plain] = [await s.task(), await s.task(), await s.task()];
      for (const taskId of [one, other]) {
        await s.ask(taskId);
        await s.answer(await s.card(taskId, 1), "allow_once");
        await s.ended(taskId, 1);
      }
      for (const taskId of [one, other, plain])
        expect(await send(s.me, "command", "task.archive", { taskId })).toMatchObject({ ok: true });
      const settled = async () => settledOf(await s.shell(s.app));
      expect((await settled())!.sort()).toEqual([one, other].sort());
      expect(await s.allowed()).toEqual([]);
      const pictures = s.pictures();
      expect(await s.end(one)).toMatchObject({ ok: true });
      expect(await settled()).toEqual([other]);
      expect((await s.shell()).tasks.some(({ id }) => id === one)).toBe(false);
      expect(await send(s.me, "command", "task.restore", { taskId: one })).toMatchObject({
        ok: true,
      });
      await s.ask(one);
      await s.card(one, 2);
      expect(s.pictures()).toBe(pictures);
      expect(await settled()).toEqual([other]);
    });

    it(`#6463: ending one task's access to the ${from} Mac leaves the others as they are and gives none`, async () => {
      const s = await studio(from);
      const [one, other] = [await s.task(), await s.task()];
      for (const taskId of [one, other]) {
        await s.ask(taskId);
        await s.answer(await s.card(taskId, 1), "allow_once");
        await s.ended(taskId, 1);
      }
      expect((await s.allowed()).sort()).toEqual([one, other].sort());
      expect(await s.end(one)).toMatchObject({ ok: true });
      expect(await s.allowed()).toEqual([other]);
      expect([await s.canUse(), await s.canUse("Bo")]).toEqual([false, false]);
      await s.ask(other);
      expect(await s.ended(other, 2)).toEqual({ said: SAW, cards: 1 });
      await s.ask(one);
      await s.answer(await s.card(one, 2), "allow_run");
      await s.ended(one, 2);
      // Ended again it is still none, and a task that isn't there is refused.
      expect(await s.end(one)).toMatchObject({ ok: true });
      for (const none of ["nowhere", undefined])
        expect(await s.end(none)).toMatchObject({ ok: false });
      expect(await s.allowed()).toEqual([other]);
    });

    it(`#6463: ending a task's access stops its run on the ${from} Mac at once, and no other task's`, async () => {
      const s = await studio(from);
      const [one, other] = [await s.task(), await s.task()];
      await s.ask(other);
      await s.answer(await s.card(other, 1), "allow_once");
      await s.ended(other, 1);
      const go = s.hold();
      await s.ask(one);
      await s.answer(await s.card(one, 1), "allow_once");
      await vi.waitFor(() => expect(s.pictures()).toBe(3));
      // The other task's goes, and this run keeps its own.
      expect(await s.end(other)).toMatchObject({ ok: true });
      expect(await s.allowed()).toEqual([one]);
      expect(await s.end(one)).toMatchObject({ ok: true });
      go();
      expect((await s.ended(one, 1)).said).toContain(STOPPED);
      expect(s.pictures()).toBe(3);
    });

    it(`#6463: after the engine opens again the ${from} app finds the task's yes and never the run's`, async () => {
      const s = await studio(from);
      const [run, kept] = [await s.task(), await s.task()];
      for (const [taskId, option] of [
        [run, "allow_run"],
        [kept, "allow_once"],
      ] as const) {
        await s.ask(taskId);
        await s.answer(await s.card(taskId, 1), option);
        await s.ended(taskId, 1);
      }
      await s.close();
      const again = await studio(from, s.home);
      expect(await again.allowed()).toEqual([kept]);
      await again.ask(kept);
      expect(await again.ended(kept, 2)).toEqual({ said: SAW, cards: 1 });
      await again.ask(run);
      expect((await again.card(run, 2)).options).toEqual(CHOICES);
      await again.answer(await again.card(run, 2), "decline", again.me);
    });

    it(`#6463: an older app's yes on the ${from} Mac is still for the task its button named`, async () => {
      const s = await studio(from);
      const taskId = await s.task();
      await s.ask(taskId);
      const card = await s.card(taskId, 1);
      // An app from before knows these two options, by these ids, and sends one of them.
      expect((card.options as Frame[]).filter(({ id }) => id !== "allow_run")).toEqual([
        { id: "allow_once", label: "Allow for this task" },
        { id: "always_allow", label: "Always allow" },
      ]);
      await s.answer(card, "allow_once");
      await s.ended(taskId, 1);
      expect(await s.allowed()).toEqual([taskId]);
    });
  },
);

it("#6463: Always allow still covers every task of that bot, and ending one task's access leaves it", async () => {
  const s = await studio("local");
  const [one, other] = [await s.task(), await s.task()];
  await s.ask(one);
  await s.answer(await s.card(one, 1), "always_allow");
  await s.ended(one, 1);
  expect(await s.canUse()).toBe(true);
  expect(await s.end(one)).toMatchObject({ ok: true });
  expect([await s.canUse(), await s.canUse("Bo")]).toEqual([true, false]);
  await s.ask(other);
  expect(await s.ended(other, 1)).toEqual({ said: SAW, cards: 0 });
});

it("#6463: a View only bot's yes for one run is to looking, and more control in that run asks again", async () => {
  const s = await studio("local");
  expect(
    await send(s.me, "call", "computer.level", { botId: s.bots.Ada, level: "view" }),
  ).toMatchObject({ ok: true });
  const go = s.hold();
  const taskId = await s.task();
  await s.ask(taskId);
  const card = await s.card(taskId, 1);
  expect(card).toMatchObject({ action: { macLevel: "view" }, options: CHOICES });
  await s.answer(card, "allow_run");
  await vi.waitFor(() => expect(s.pictures()).toBe(1));
  await send(s.me, "call", "computer.level", { botId: s.bots.Ada, level: "control" });
  go();
  const next = await s.card(taskId, 2);
  expect(next.action).not.toHaveProperty("macLevel");
  expect(next.options).toEqual(CHOICES);
  await s.answer(next, "allow_run");
  await s.ended(taskId, 1);
  expect(await s.allowed()).toEqual([]);
});

it("#9527: after a restart cut a run off, nothing starts by itself, and the message that goes on asks again for what was allowed for that run alone", async () => {
  const s = await studio("local");
  const go = s.hold();
  const taskId = await s.task();
  await s.ask(taskId);
  await s.answer(await s.card(taskId, 1), "allow_run");
  await vi.waitFor(() => expect(s.pictures()).toBe(1));
  await s.close();
  go();
  const next = await studio("local", s.home);
  // Only an app that reads it is told what a restart did.
  await send(next.me, "call", "connection.understands", { recovery: true });
  expect(await next.ended(taskId, 1)).toMatchObject({ cards: 1 });
  expect((await next.record(taskId)).turns).toMatchObject([
    { status: "stopped", failureKind: "engine-restarted", recovery: { outcome: "unknown" } },
  ]);
  expect(next.pictures()).toBe(0);
  // Two devices press Continue. Both send the one id the run has for it, so the engine takes one
  // message.
  const id = "message-send:3f1c9a0b7d2e4c5a8b6d0e1f2a3b4c5d";
  const text = "Go on where you left off. Check what is already done first.";
  const pressed = [next.me, next.desk].map(async (peer) => {
    peer.send({ t: "command", id, kind: "message.send", payload: { taskId, text } });
    return until(peer, (each) => each.t === "result" && each.id === id);
  });
  const [mine, desks] = await Promise.all(pressed);
  expect(mine).toMatchObject({ ok: true, made: [expect.any(String), expect.any(String)] });
  expect(desks).toMatchObject({ ok: true, made: mine!.made });
  const card = await next.card(taskId, 2);
  expect(card.options).toEqual(CHOICES);
  expect(next.pictures()).toBe(0);
  await next.answer(card, "allow_run");
  await next.ended(taskId, 2);
  const { messages } = await next.record(taskId);
  expect(messages.filter((each) => each.text === text)).toHaveLength(1);
});

it("#6463: the welcome says that one task's access can be ended, to an app that may change it", async () => {
  expect((await studio("paired")).welcome).toMatchObject({
    macComputer: true,
    macTaskAccess: true,
  });
});

/** The id of the option a card offers under `label`. */
const offered = (card: Frame, label: string) =>
  String((card.options as Frame[]).find((each) => each.label === label)!.id);

it("#6630: a rule set while an app that didn't open waits refuses the press, and the run may go on once it is gone", async () => {
  const s = await studio("local");
  const botId = s.bots.Ada;
  await send(s.me, "call", "computer.set", { botId, on: true });
  vi.mocked(s.computerHost.perform).mockResolvedValueOnce({ status: "unopened" });
  const go = s.hold();
  const taskId = await s.task();
  await s.ask(taskId);
  const card = await vi.waitFor(async () => {
    const [request] = (await s.record(taskId)).requests;
    expect(request).toMatchObject({ status: "open", action: { macBlocked: "unopened" } });
    return request!;
  });
  const rules = (deny: string[] | null) =>
    send(s.me, "command", "bot.update", { botId, rules: deny && { deny } });
  expect(await rules(["mcp__clawtrate__computer"])).toMatchObject({ ok: true });
  expect(await s.answer(card, offered(card, "Check again"))).toMatchObject({ ok: true });
  await vi.waitFor(async () =>
    expect((await s.record(taskId)).messages.at(-1)?.text).toBe(RULED_OUT),
  );
  expect(s.pictures()).toBe(1);
  // The same run, after its rules allow the Mac again.
  expect(await rules(null)).toMatchObject({ ok: true });
  go();
  expect(await s.ended(taskId, 1)).toEqual({ said: SAW, cards: 1 });
  expect(s.pictures()).toBe(2);
});

it("#6630: a run that was refused its press still leaves the Mac to another task that has it since", async () => {
  const s = await studio("local");
  for (const botId of Object.values(s.bots))
    await send(s.me, "call", "computer.set", { botId, on: true });
  const perform = vi.mocked(s.computerHost.perform);
  perform.mockResolvedValueOnce({ status: "unopened" });
  const go = s.hold();
  const [one, other] = [await s.task(), await s.task("Bo")];
  await s.ask(one);
  const card = await vi.waitFor(async () => {
    const [request] = (await s.record(one)).requests;
    expect(request).toMatchObject({ status: "open", action: { macBlocked: "unopened" } });
    return request!;
  });
  const rules = (deny: string[] | null) =>
    send(s.me, "command", "bot.update", { botId: s.bots.Ada, rules: deny && { deny } });
  await rules(["mcp__clawtrate__computer"]);
  await s.answer(card, offered(card, "Check again"));
  await vi.waitFor(async () => expect((await s.record(one)).messages.at(-1)?.text).toBe(RULED_OUT));
  await rules(null);
  const picture = Promise.withResolvers<typeof PICTURE>();
  perform.mockImplementationOnce(() => picture.promise);
  await s.ask(other);
  await vi.waitFor(() => expect(s.pictures()).toBe(2));
  // The first run's next call needs no press, so only the check as it takes the Mac can hold it.
  go();
  expect((await s.ended(one, 1)).said).toBe("Bo is using studio. Stop Bo first.");
  expect(s.pictures()).toBe(2);
  expect(perform.mock.lastCall![1].aborted).toBe(false);
  picture.resolve(PICTURE);
  expect(await s.ended(other, 1)).toEqual({ said: SAW, cards: 0 });
});

/** Ada's run has the Mac until `go`. `first`: what the first call of another task's run is told. */
async function adaHasIt(people = false) {
  const s = await studio("local", undefined, people);
  for (const botId of Object.values(s.bots))
    await send(s.me, "call", "computer.set", { botId, on: true });
  const go = s.hold();
  const ada = await s.task();
  await s.ask(ada);
  await vi.waitFor(() => expect(s.pictures()).toBe(1));
  const first = async (bot: string, peer = s.me) => {
    const taskId = await made(peer, "task.create", { botId: s.bots[bot], title: "Note" });
    await made(peer, "message.send", { taskId, text: "Look at the Mac" });
    return vi.waitFor(async () => {
      const said = (await s.record(taskId)).messages.find((each) => each.role === "bot");
      expect(said).toBeDefined();
      return said!.text;
    });
  };
  return { s, go, ada, first };
}
const TAKEN = "studio is already in use.";

it("#7300: a bot that can't have the Mac names the bot that has it, and never itself", async () => {
  const { s, go, ada, first } = await adaHasIt();
  expect(await first("Bo")).toBe("Ada is using studio. Stop Ada first.");
  // Another task of Ada's.
  expect(await first("Ada")).toBe(TAKEN);
  expect(s.pictures()).toBe(1);
  go();
  expect((await s.ended(ada, 1)).said).toBe(SAW);
});

it("#7300: with a team only the owner's own words are told which bot has the Mac", async () => {
  const { s, go, ada, first } = await adaHasIt(true);
  const { value } = await send(s.me, "call", "person.invite", { name: "Robin", role: "owner" });
  const robin = await connect(s.port);
  const { code } = value as { code: string };
  robin.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Robin's Mac" } });
  expect(await robin.next()).toMatchObject({ t: "welcome" });
  expect(await first("Bo", robin)).toBe(TAKEN);
  expect(await first("Bo")).toBe("Ada is using studio. Stop Ada first.");
  go();
  await s.ended(ada, 1);
});

it("#7300: a press of Check again while another bot has the Mac is told which one", async () => {
  const s = await studio("local");
  for (const botId of Object.values(s.bots))
    await send(s.me, "call", "computer.set", { botId, on: true });
  const perform = vi.mocked(s.computerHost.perform);
  perform.mockResolvedValueOnce({ status: "unopened" });
  const [one, other] = [await s.task(), await s.task("Bo")];
  await s.ask(one);
  const card = await vi.waitFor(async () => {
    const [request] = (await s.record(one)).requests;
    expect(request).toMatchObject({ status: "open", action: { macBlocked: "unopened" } });
    return request!;
  });
  const picture = Promise.withResolvers<typeof PICTURE>();
  perform.mockImplementationOnce(() => picture.promise);
  await s.ask(other);
  await vi.waitFor(() => expect(s.pictures()).toBe(2));
  expect(await s.answer(card, offered(card, "Check again"))).toMatchObject({
    ok: false,
    reason: "Bo is using studio. Stop Bo first.",
  });
  picture.resolve(PICTURE);
  await s.ended(other, 1);
});

it("#6630: access removed from a task settled while it waited isn't given back by its request, and it asks anew", async () => {
  const s = await studio("local");
  const taskId = await s.task();
  await s.ask(taskId);
  await s.answer(await s.card(taskId, 1), "allow_once");
  await s.ended(taskId, 1);
  vi.mocked(s.computerHost.perform).mockResolvedValueOnce({ status: "unopened" });
  await s.ask(taskId);
  const waits = await vi.waitFor(async () => {
    const request = (await s.record(taskId)).requests[1];
    expect(request).toMatchObject({ status: "open", action: { macBlocked: "unopened" } });
    return request!;
  });
  const pictures = s.pictures();
  expect(await send(s.me, "command", "task.archive", { taskId, stop: true })).toMatchObject({
    ok: true,
  });
  expect(settledOf(await s.shell())).toEqual([taskId]);
  expect(await s.end(taskId)).toMatchObject({ ok: true });
  expect(await s.answer(waits, offered(waits, "Check again"))).toMatchObject({ ok: false });
  expect(settledOf(await s.shell())).toBeUndefined();
  await send(s.me, "command", "task.restore", { taskId });
  expect(await s.allowed()).toEqual([]);
  await s.ask(taskId);
  await s.card(taskId, 3);
  expect(s.pictures()).toBe(pictures);
});

it("#6608: a settled task's access goes with the bot's switch, a higher level and the task, and a late Remove gives none", async () => {
  const s = await studio("local");
  const settle = async () => {
    const taskId = await s.task();
    await s.ask(taskId);
    await s.answer(await s.card(taskId, 1), "allow_once");
    await s.ended(taskId, 1);
    await send(s.me, "command", "task.archive", { taskId });
    expect(settledOf(await s.shell())).toEqual([taskId]);
    return taskId;
  };
  const botId = s.bots.Ada;
  const switched = await settle();
  await send(s.me, "call", "computer.set", { botId, on: false });
  expect(settledOf(await s.shell())).toBeUndefined();
  // A screen from before that still shows it: Remove changes nothing, and gives nothing back.
  expect(await s.end(switched)).toMatchObject({ ok: true });
  expect(settledOf(await s.shell())).toBeUndefined();

  await send(s.me, "call", "computer.level", { botId, level: "view" });
  await settle();
  await send(s.me, "call", "computer.level", { botId, level: "control" });
  expect(settledOf(await s.shell())).toBeUndefined();

  const deleted = await settle();
  await send(s.me, "command", "task.delete", { taskId: deleted });
  expect(settledOf(await s.shell())).toBeUndefined();
  expect(await s.end(deleted)).toMatchObject({ ok: false });
});

it("#6608: a bot's settled tasks with access come last settled first, one page of them, and an older one follows as one goes", () => {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec(`CREATE TABLE bots (id TEXT, works_on TEXT);
    CREATE TABLE tasks (id TEXT, bot_id TEXT, title TEXT, created_at INTEGER, archived_at INTEGER, can_use_mac INTEGER);
    INSERT INTO bots VALUES ('ada', NULL), ('away', 'machine-1');`);
  const add = db.prepare("INSERT INTO tasks VALUES (?, ?, 'Look', 1, ?, ?)");
  for (let n = 0; n < 60; n += 1) add.run(`t${n}`, "ada", n, 1);
  add.run("open", "ada", null, 1);
  add.run("asks", "ada", 99, 0);
  add.run("elsewhere", "away", 99, 1);
  const read = (computer: boolean) =>
    withArchivedTasks(db, [{ id: "ada" }, { id: "away" }], computer).map(({ settledMac }) =>
      settledMac?.map(({ id }) => id),
    );
  const from = (n: number) => Array.from({ length: 50 }, (_, index) => `t${n - index}`);
  expect(read(true)).toEqual([from(59), undefined]);
  db.exec("UPDATE tasks SET can_use_mac = 0 WHERE id = 't59'");
  expect(read(true)).toEqual([from(58), undefined]);
  expect(read(false)).toEqual([undefined, undefined]);
});

it("#6608: an Owner who becomes a Manager is told of no settled task's access and can't end it", async () => {
  const s = await studio("paired", undefined, true);
  const taskId = await s.task();
  await s.ask(taskId);
  await s.answer(await s.card(taskId, 1), "allow_once", s.me);
  await s.ended(taskId, 1);
  await send(s.me, "command", "task.archive", { taskId });
  const { value } = await send(s.me, "call", "person.invite", { name: "Robin", role: "owner" });
  const { code } = value as { code: string };
  const joins = async (hello: Frame) => {
    const peer = await connect(s.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...hello });
    return { peer, welcome: await peer.next() };
  };
  const robin = await joins({ pair: { code, name: "Robin's Mac" } });
  expect(settledOf(await s.shell(robin.peer))).toEqual([taskId]);
  s.me.send({ t: "read", id: "people", kind: "people.list", payload: {} });
  const { value: list } = await until(s.me, (frame) => frame.id === "people");
  const personId = (list as { people: Frame[] }).people.find(({ name }) => name === "Robin")!.id;
  expect(
    await send(s.me, "command", "person.role.set", { personId, role: "manager" }),
  ).toMatchObject({ ok: true });
  await robin.peer.closed;
  const { token } = robin.welcome.device as { token: string };
  const again = await joins({ credential: token });
  expect(again.welcome).toMatchObject({ t: "welcome" });
  expect(settledOf(await s.shell(again.peer))).toBeUndefined();
  expect(await s.end(taskId, again.peer)).toMatchObject({ ok: false });
  // It stands as it was for who may end it.
  expect(settledOf(await s.shell())).toEqual([taskId]);
  expect(await s.end(taskId, s.me)).toMatchObject({ ok: true });
  expect(settledOf(await s.shell())).toBeUndefined();
});

it.each(["Stop", "settling it"] as const)(
  "#6608: %s while a task asks for the Mac leaves no access behind, and a late yes gives none",
  async (how) => {
    const s = await studio("local");
    const taskId = await s.task();
    await s.ask(taskId);
    const card = await s.card(taskId, 1);
    if (how === "Stop") await send(s.me, "command", "turn.stop", { turnId: card.turnId });
    await vi.waitFor(async () =>
      expect(await send(s.me, "command", "task.archive", { taskId, stop: true })).toMatchObject({
        ok: true,
      }),
    );
    expect(await s.answer(card, "allow_once")).toMatchObject({ ok: false });
    expect(settledOf(await s.shell())).toBeUndefined();
    expect(s.pictures()).toBe(0);
    await send(s.me, "command", "task.restore", { taskId });
    expect(await s.allowed()).toEqual([]);
  },
);

it("#8100: Stop computer use between two actions leaves the Mac to another bot while the run goes on", async () => {
  const s = await studio("local");
  for (const botId of Object.values(s.bots))
    await send(s.me, "call", "computer.set", { botId, on: true });
  const go = s.hold();
  const [ada, bo] = [await s.task(), await s.task("Bo")];
  const said = async (taskId: string) =>
    (await s.record(taskId)).messages.filter((each) => each.role === "bot").at(-1)?.text;
  await s.ask(ada);
  await vi.waitFor(async () => expect(await said(ada)).toBe(SAW));
  expect(await send(s.me, "call", "computer.stop", { taskId: ada })).toMatchObject({ value: true });
  await s.ask(bo);
  await vi.waitFor(async () => expect(await said(bo)).toBe(SAW));
  expect(s.pictures()).toBe(2);
  expect((await s.record(ada)).turns.at(-1)!.status).toBe("running");
  go();
  // The run that was stopped stays so, and takes nothing from the bot that has the Mac now.
  expect((await s.ended(ada, 1)).said).toBe(STOPPED);
  expect((await s.ended(bo, 1)).said).toBe(SAW);
  expect(s.pictures()).toBe(3);
});

it("#8100: Stop computer use during an action leaves the Mac to another bot only once that has ended", async () => {
  const s = await studio("local");
  for (const botId of Object.values(s.bots))
    await send(s.me, "call", "computer.set", { botId, on: true });
  const picture = Promise.withResolvers<typeof PICTURE>();
  vi.mocked(s.computerHost.perform).mockImplementationOnce(() => picture.promise);
  const go = s.hold();
  const [ada, bo] = [await s.task(), await s.task("Bo")];
  const said = async (taskId: string) =>
    (await s.record(taskId)).messages.filter((each) => each.role === "bot").at(-1)?.text;
  await s.ask(ada);
  await vi.waitFor(() => expect(s.pictures()).toBe(1));
  expect(await send(s.me, "call", "computer.stop", { taskId: ada })).toMatchObject({ value: true });
  await s.ask(bo);
  // Bo is told why, and gets no picture.
  await vi.waitFor(async () => expect(await said(bo)).toContain("studio"));
  expect(s.pictures()).toBe(1);
  picture.resolve(PICTURE);
  await vi.waitFor(async () => expect(await said(ada)).toBe(STOPPED));
  go();
  expect((await s.ended(bo, 1)).said).toBe(SAW);
  expect((await s.ended(ada, 1)).said).toBe(STOPPED);
  expect(s.pictures()).toBe(2);
});
