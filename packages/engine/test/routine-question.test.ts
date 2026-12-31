// A routine whose run asks a question nobody answers (#5349): the next run that comes due ends the
// one that waits, and its question stays open. A whole engine with the scripted agent, whose tool
// calls go over the engine's own endpoint, on a clock the test moves.
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_LANES, startEngine, type StartEngineOptions } from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NEXT_RUN =
  "Nobody answered before this routine's next run, which is starting now. Don't wait or ask " +
  "again. Finish what you can, then say what's missing and what you need to know.";
const LEFT_OPEN = `${NEXT_RUN} The question stays open; its answer will come as a new message.`;
const ask = (question: string): ScriptStep => ({
  type: "tool",
  id: question,
  tool: "ask_question",
  input: { question },
  tell: true,
});
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
/** Works on until it is stopped. */
const works: ScriptStep = { type: "pause", ms: 1 };
const scripted = (turns: ScriptStep[][], sleep = () => new Promise<void>(() => {})) =>
  new ScriptedAgent({ turns, clock: { sleep } });

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** An engine whose bot has an hourly routine; `sessions` are each session's turns, in order. */
async function hourly(
  sessions: ScriptStep[][][],
  target: "new-task" | "one-task" = "new-task",
  options: Partial<StartEngineOptions> = {},
  /** What each session's pauses wait for; without one, they never end. */
  sleeps: (() => Promise<void>)[] = [],
) {
  const clock = manualClock();
  clock.jump(Date.UTC(2026, 11, 21, 9, 0));
  let agents = sessions.map((turns, at) => scripted(turns, sleeps[at]));
  let opened = 0;
  const adapter = {
    kind: "scripted",
    capabilities: () => agents[0]!.capabilities(),
    openSession: (input) => agents[opened++]!.openSession(input),
  } as AgentAdapter;
  const home = join(tempDir("asks-"), "home");
  const start = () =>
    startEngine({
      ...{ home, ownerSecret: SECRET, agents: new Map([["codex", adapter]]), env: {}, clock },
      ...options,
    });
  let engine = await start();
  onTestFinished(() => engine.close());
  let peer = await owner(engine.port);
  /** Starts the engine again on the same home, with these sessions from then on. */
  const restart = async (next: ScriptStep[][][]) => {
    await engine.close();
    agents = next.map((turns) => scripted(turns));
    opened = 0;
    engine = await start();
    peer = await owner(engine.port);
  };
  let ids = 0;
  const send = async (t: "command" | "read", kind: string, payload: Frame) => {
    const id = `c-${++ids}`;
    peer.send({ t, id, kind, payload });
    const result = await until(peer, (frame) => frame.id === id);
    expect(result).toMatchObject({ ok: true });
    return result;
  };
  const command = (kind: string, payload: Frame) => send("command", kind, payload);
  peer.send({ t: "follow", stream: "shell" });
  const made = (await command("bot.create", { name: "Ada", job: "Plans.", agent: "codex" })).made;
  const botId = (made as string[])[0]!;
  const ready = (bot: Frame) => bot.id === botId && bot.status === "ready";
  await until(peer, (frame) => frame.t === "shell" && (frame.bots as Frame[]).some(ready));
  peer.send({ t: "unfollow", stream: "shell" });
  await command("checkin.create", {
    ...{ botId, name: "Notes", text: "Sort the notes.", target },
    schedule: { kind: "every", ms: HOUR, anchor: clock.now() + HOUR },
  });
  const listed = await send("read", "checkins.list", {});
  const checkInId = (listed.value as { checkIns: { id: string }[] }).checkIns[0]!.id;
  /** The routine's runs, oldest first, each with its task as it is now. */
  const runs = async () => {
    const { value } = await send("read", "checkin.runs", { checkInId });
    const rows = (value as { runs: Frame[] }).runs.toReversed();
    const seen: (Frame & { chat?: Frame })[] = [];
    for (const row of rows) {
      const { taskId } = row;
      if (typeof taskId !== "string") {
        seen.push(row);
        continue;
      }
      peer.send({ t: "follow", stream: "task", taskId });
      const chat = await until(peer, (each) => each.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      seen.push({ ...row, chat });
    }
    return seen;
  };
  /** The chat's row in the list. */
  const row = async (taskId: unknown) => {
    peer.send({ t: "follow", stream: "shell" });
    const { tasks } = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return (tasks as Frame[]).find((each) => each.id === taskId);
  };
  type Run = Awaited<ReturnType<typeof runs>>[number];
  /** The run's own words from the bot, its state and its questions and approvals. */
  const told = (run: Run) => ({
    status: run.status,
    turn: (run.turn as Frame | null)?.state,
    said: (run.chat!.messages as Frame[])
      .filter((each) => each.role === "bot" && each.turnId === run.turnId)
      .map((each) => each.text),
    asked: (run.chat!.requests as Frame[])
      .filter((each) => each.turnId === run.turnId)
      .map((each) => each.status),
  });
  const shows = (expected: unknown[]) =>
    vi.waitFor(async () => expect((await runs()).map(told)).toEqual(expected), { timeout: 5000 });
  const answer = async (run: Run, given: Frame) => {
    const request = (run.chat!.requests as Frame[]).find((each) => each.status === "open")!;
    await command("request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer: given,
    });
  };
  return { clock, botId, checkInId, command, runs, told, row, shows, answer, agents, restart };
}

/** What the bot said in the first run's chat. */
const firstSaid = (runs: { chat?: Frame }[]) =>
  (runs[0]!.chat!.messages as Frame[])
    .filter((each) => each.role === "bot")
    .map((each) => each.text);

const waiting = { status: "sent", turn: "running", said: [], asked: ["open"] };
const done = { status: "sent", turn: "done", said: ["Sorted."], asked: [] };

it("#5349: the next run ends one that waits for an answer, and a later answer starts a new run", async () => {
  const e = await hourly([
    [[ask("Which notes?"), say("I need to know which notes.")], [say("Took the blue ones.")]],
    [[say("Sorted.")]],
  ]);
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  e.clock.advance(HOUR);
  const ended = {
    ...{ status: "sent", turn: "done", asked: ["open"] },
    said: [LEFT_OPEN, "I need to know which notes."],
  };
  await e.shows([ended, done]);
  await e.answer((await e.runs())[0]!, { text: "The blue ones." });
  await vi.waitFor(async () => {
    const { chat } = (await e.runs())[0]!;
    expect((chat!.messages as Frame[]).map((each) => each.text).slice(-2)).toEqual([
      'Answer to "Which notes?": The blue ones.',
      "Took the blue ones.",
    ]);
  });
  expect(e.agents[0]!.started.map(({ context }) => context?.includes("in an earlier run"))).toEqual(
    [false, true],
  );
});

it("#5349: when the next run asks again, the older question closes, also where its runs share one chat", async () => {
  for (const target of ["new-task", "one-task"] as const) {
    const turn = (n: number) => [ask(`Question ${n}?`), say("Done.")];
    const turns = [turn(1), turn(2), turn(3)];
    const sessions = target === "one-task" ? [turns] : turns.map((each) => [each]);
    const e = await hourly(sessions, target);
    const closed = {
      ...{ status: "sent", turn: "done", asked: ["closed"] },
      said: [LEFT_OPEN, "Done."],
    };
    e.clock.advance(HOUR);
    await e.shows([waiting]);
    e.clock.advance(HOUR);
    await e.shows([closed, waiting]);
    e.clock.advance(HOUR);
    await e.shows([closed, closed, waiting]);
  }
});

it("#5349: a run that gave way asks nothing more, and holds up no later run", async () => {
  const e = await hourly([
    [[ask("Which notes?"), ask("Which day?"), say("Done.")]],
    [[say("Sorted.")]],
    [[say("Sorted.")]],
  ]);
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  e.clock.advance(HOUR);
  const ended = {
    ...{ status: "sent", turn: "done", asked: ["open"] },
    said: [LEFT_OPEN, NEXT_RUN, "Done."],
  };
  await e.shows([ended, done]);
  e.clock.advance(HOUR);
  await e.shows([ended, done, done]);
});

it("#5349: an answer just before the next run is due stays with its run, and one just after starts a new one", async () => {
  const turns = [[ask("Which notes?"), say("Done.")], [say("Took them.")]];
  const before = await hourly([turns, [[say("Sorted.")]]]);
  before.clock.advance(HOUR);
  await before.shows([waiting]);
  before.clock.advance(HOUR - MINUTE);
  await before.answer((await before.runs())[0]!, { text: "Blue." });
  before.clock.advance(MINUTE);
  await vi.waitFor(async () =>
    expect(firstSaid(await before.runs())).toEqual(["The person answered: Blue.", "Done."]),
  );

  const after = await hourly([turns, [[say("Sorted.")]]]);
  after.clock.advance(HOUR);
  await after.shows([waiting]);
  const [run] = await after.runs();
  after.clock.advance(HOUR);
  await after.answer(run!, { text: "Blue." });
  await vi.waitFor(async () =>
    expect(firstSaid(await after.runs())).toEqual([LEFT_OPEN, "Done.", "Took them."]),
  );
});

const APPROVES: ScriptStep = { type: "ask", id: "run", kind: "approval", prompt: "Run make?" };
const MAC: Partial<StartEngineOptions> = {
  control: { platform: "darwin" },
  computerHost: {
    perform: async ({ action }) =>
      action === "screenshot"
        ? { status: "picture", width: 100, height: 100, png: "screen" }
        : { status: "ready" },
    close: () => {},
  },
};

it("#5349: a run that waits for an approval stays, and the next one is skipped", async () => {
  const e = await hourly([[[APPROVES, say("Made it.")]]]);
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  e.clock.advance(HOUR);
  const rows = await e.runs();
  expect(rows.map((each) => [each.status, each.reason])).toEqual([
    ["sent", null],
    ["skipped-busy", "the last run is waiting for you."],
  ]);
  expect(rows[0]!.turn).toMatchObject({ state: "running", waiting: true });
});

it("#5349: a run whose agent's program asks by itself, or that works beside its question, stays", async () => {
  const own: ScriptStep = { type: "ask", id: "own", kind: "question", prompt: "Which notes?" };
  const make = { type: "work", id: "make", kind: "command", title: "make" } as const;
  const beside: ScriptStep[] = [{ ...make, status: "running" }, ask("Which notes?")];
  for (const script of [[own], beside]) {
    // The time a run works counts toward its limit, which would stop it before the next one.
    const e = await hourly([[script]]);
    await e.command("settings.set", { turnLimitMinutes: 300 });
    e.clock.advance(HOUR);
    await e.shows([waiting]);
    e.clock.advance(HOUR);
    const rows = await e.runs();
    expect(rows.map((each) => [each.status, each.reason])).toEqual([
      ["sent", null],
      ["skipped-busy", "the last run is waiting for you."],
    ]);
    expect(rows[0]!.turn).toMatchObject({ state: "running", waiting: true });
  }
});

it("#5349: a run waits on where the next one couldn't run for its bot's daily limit", async () => {
  const e = await hourly([[[ask("Which notes?"), say("Done.")]]]);
  await e.command("bot.update", { botId: e.botId, runsADay: 1 });
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  e.clock.advance(HOUR);
  const rows = await e.runs();
  expect(rows.map((each) => [each.status, each.reason])).toEqual([
    ["sent", null],
    ["skipped-busy", "the last run is waiting for you."],
  ]);
  await e.answer(rows[0]!, { text: "Blue." });
  await vi.waitFor(async () =>
    expect(firstSaid(await e.runs())).toEqual(["The person answered: Blue.", "Done."]),
  );
});

it("#5349: a run that has used the Mac waits for its answer, and the next one is skipped", async () => {
  const look: ScriptStep = {
    ...{ type: "tool", id: "look", tool: "computer" },
    input: { action: "screenshot" },
  };
  const e = await hourly([[[look, ask("Buy it for $20?"), say("Bought it.")]]], "new-task", MAC);
  e.clock.advance(HOUR);
  await vi.waitFor(async () => expect((await e.runs())[0]!.chat!.requests).toHaveLength(1));
  await e.answer((await e.runs())[0]!, { optionId: "allow_once" });
  await vi.waitFor(async () => expect((await e.runs())[0]!.chat!.requests).toHaveLength(2));
  e.clock.advance(HOUR);
  const rows = await e.runs();
  expect(rows.map((each) => [each.status, each.reason])).toEqual([
    ["sent", null],
    ["skipped-busy", "the last run is waiting for you."],
  ]);
  // Its answer goes on in the same run.
  await e.answer(rows[0]!, { text: "Yes." });
  await vi.waitFor(async () =>
    expect(firstSaid(await e.runs())).toEqual(["The person answered: Yes.", "Bought it."]),
  );
});

it("#5349: Run now pressed while a run waits leaves it waiting, and says so", async () => {
  const e = await hourly([[[ask("Which notes?"), say("Done.")]]]);
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  e.clock.advance(MINUTE);
  await e.command("checkin.run", { checkInId: e.checkInId });
  const rows = await e.runs();
  expect(rows.map((each) => [each.status, each.reason])).toEqual([
    ["sent", null],
    ["skipped-busy", "the last run is waiting for you."],
  ]);
  expect((rows[0]!.turn as Frame).state).toBe("running");
});

it("#5349: in one chat, the row says how each later run ended while the question waits", async () => {
  const failed: ScriptStep = {
    ...{ type: "end", outcome: "failed" },
    failure: { kind: "other", message: "No." },
  };
  // Its agent's session closes in the quiet hour before each later run.
  const sorted = [say("Sorted.")];
  const first = [[ask("Which notes?"), say("Done.")], sorted];
  const e = await hourly([first, [[failed]], [sorted]], "one-task");
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  for (const status of ["finished", "failed", "finished"]) {
    e.clock.advance(HOUR);
    await vi.waitFor(async () => {
      const { turnId, taskId } = (await e.runs()).at(-1)!;
      expect(await e.row(taskId)).toMatchObject({
        ...{ status: "waiting", waitingFor: "question" },
        lastRun: { turnId, status },
      });
    });
  }
});

it("#5349: a restart after a run gave way ends it, keeps its question and runs the next one", async () => {
  // It gave way, and works on as the engine stops.
  const e = await hourly([[[ask("Which notes?"), works]]], "one-task");
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  e.clock.advance(HOUR);
  const gaveWay = { ...waiting, said: [LEFT_OPEN] };
  const queued = { status: "sent", turn: "running", said: [], asked: [] };
  await e.shows([gaveWay, queued]);
  await e.restart([[[say("Sorted.")]], [[say("Sorted.")]]]);
  await e.shows([{ ...gaveWay, turn: "stopped" }, done]);
  e.clock.advance(HOUR);
  await e.shows([{ ...gaveWay, turn: "stopped" }, done, done]);
});

it("#5349: with every place for runs taken, a run still gives way, and the next one starts as one frees", async () => {
  const others = Array.from({ length: MAX_LANES }, () => [[works]]);
  const e = await hourly([[[ask("Which notes?"), say("Done.")]], ...others, [[say("Sorted.")]]]);
  await e.command("settings.set", { turnLimitMinutes: 300 });
  e.clock.advance(HOUR);
  await e.shows([waiting]);
  const chats: string[] = [];
  const turns: unknown[] = [];
  for (const _ of others) {
    const { made } = await e.command("task.create", { botId: e.botId });
    chats.push((made as string[])[0]!);
    const sent = await e.command("message.send", { taskId: chats.at(-1), text: "Work." });
    turns.push((sent.made as string[]).at(-1));
  }
  await vi.waitFor(async () => {
    for (const chat of chats) expect(await e.row(chat)).toMatchObject({ status: "running" });
  });
  e.clock.advance(HOUR);
  const ended = { status: "sent", turn: "done", said: [LEFT_OPEN, "Done."], asked: ["open"] };
  await e.shows([ended, { ...done, turn: "running", said: [] }]);
  await e.command("turn.stop", { turnId: turns[0] });
  await e.shows([ended, done]);
});

/** Asks as its agent's own program does: no later run ends it. */
const own = (prompt: string): ScriptStep => ({ type: "ask", id: prompt, kind: "question", prompt });
const RUN_NOW = "Which day?";
const PLANNED = "Which notes?";

it.each([
  ["ask_question", ask],
  ["its program", own],
] as const)(
  "#6701: a question of a run by hand and one of the planned run beside it both stay, asked with %s in either order",
  async (_, asks) => {
    for (const handFirst of [true, false]) {
      const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const pause: ScriptStep = { type: "pause", ms: 1 };
      const e = await hourly(
        [[[pause, asks(RUN_NOW), say("Done.")]], [[pause, asks(PLANNED), say("Sorted.")]]],
        "new-task",
        {},
        gates.map((gate) => () => gate.promise),
      );
      e.clock.advance(HOUR - MINUTE);
      await e.command("checkin.run", { checkInId: e.checkInId });
      const works = { status: "sent", turn: "running", said: [], asked: [] };
      await e.shows([works]);
      e.clock.advance(MINUTE);
      await e.shows([works, works]);
      const [first, second] = handFirst ? [0, 1] : [1, 0];
      gates[first]!.resolve();
      await e.shows(handFirst ? [waiting, works] : [works, waiting]);
      gates[second]!.resolve();
      await e.shows([waiting, waiting]);
      // Each answer still reaches the run that waits for it.
      const [hand, planned] = await e.runs();
      await e.answer(hand!, { text: "Monday." });
      await e.answer(planned!, { text: "Blue." });
      const answered = { status: "sent", turn: "done", asked: ["answered"] };
      await vi.waitFor(async () => {
        const rows = (await e.runs()).map(e.told);
        expect(rows).toMatchObject([answered, answered]);
        expect(rows.map(({ said }) => said.at(-1))).toEqual(["Done.", "Sorted."]);
      });
    }
  },
);

it("#6701: a run by hand that already waits for its program's answer keeps it as the planned run asks", async () => {
  const e = await hourly([[[own(RUN_NOW), say("Done.")]], [[ask(PLANNED), say("Sorted.")]]]);
  e.clock.advance(HOUR - MINUTE);
  await e.command("checkin.run", { checkInId: e.checkInId });
  await e.shows([waiting]);
  e.clock.advance(MINUTE);
  await e.shows([waiting, waiting]);
  await e.answer((await e.runs())[0]!, { text: "Monday." });
  await e.shows([{ status: "sent", turn: "done", said: ["Done."], asked: ["answered"] }, waiting]);
});

it("#6701: a run by hand that only waits for an answer still gives way, also while it finishes", async () => {
  for (const finishes of [say("Done."), works]) {
    const e = await hourly([[[ask(RUN_NOW), finishes]], [[ask(PLANNED), say("Sorted.")]]]);
    e.clock.advance(HOUR - MINUTE);
    await e.command("checkin.run", { checkInId: e.checkInId });
    await e.shows([waiting]);
    e.clock.advance(MINUTE);
    const ended =
      finishes === works
        ? { turn: "running", said: [LEFT_OPEN] }
        : { turn: "done", said: [LEFT_OPEN, "Done."] };
    // It waits for no answer any more, so its question closes as the planned run asks.
    await e.shows([{ status: "sent", asked: ["closed"], ...ended }, waiting]);
  }
});
