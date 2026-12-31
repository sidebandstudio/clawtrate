// An answer to a question whose run has ended: it starts a run of its own, and the bot is told when
// it asked. The clock is the test's, and the engine's time zone is set.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live } from "../src/index.ts";
import { lateAnswerNote, NOTE_OPEN } from "../src/situation.ts";
import { testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const ZONE = "America/New_York";
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** 6:10 PM there. */
const ASKED = Date.UTC(2026, 11, 23, 23, 10);
const ASK: ScriptStep = {
  type: "ask",
  id: "q1",
  kind: "question",
  prompt: "Buy the ticket?",
  options: [{ id: "yes", label: "Yes" }],
};
const SAY: ScriptStep = { type: "say", pieces: ["Done."] };

const note = (when: string): string =>
  `The message below answers a question you asked ${when}, in an earlier run.`;

function engine(turns: ScriptStep[][]) {
  const record = testRecord(undefined, { newId: randomUUID });
  const clock = Object.assign(manualClock(), { timeZone: ZONE });
  clock.jump(ASKED);
  const agent = new ScriptedAgent({ turns, capabilities: { canSteer: true } });
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    resolveBot: async () => ({ folder: "/bots/pip", agent: "scripted", instructions: "" }),
    live: new Live(),
    clock,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  let commands = 0;
  const command = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: `person-${++commands}`, kind, payload, at: clock.now() });
    expect(result.receipt.error).toBeNull();
    return result;
  };
  const taskId = String(
    command("task.create", { botId: "bot-1", title: "Trip" }).events[0]?.taskId,
  );
  /** The next event of `kind`. */
  const next = (kind: string) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const stop = record.subscribe((event) => {
        if (event.kind !== kind) return;
        stop();
        resolve(event.payload);
      });
    });
  /** Resolves with the run that asked, once its question is open. */
  const asks = async (): Promise<string> => {
    const open = next("request.changed");
    command("message.send", { taskId, text: "Find me a ticket." });
    return String((await open).turnId);
  };
  const answer = (turnId: string) =>
    command("request.answer", { turnId, requestId: "q1", answer: { optionId: "yes" } });
  /** Presses Tell it now on the answer, which waits for a run of its own. */
  const tellNow = () => {
    const waits = record.snapshot(taskId).messages.find((message) => message.answers);
    command("queued.send-now", { messageId: waits?.id });
  };
  return { record, clock, agent, worker, command, taskId, next, asks, answer, tellNow };
}

it("#5353: a bot given an answer once its run has ended is told when it asked, and the chat isn't", async () => {
  const e = engine([[ASK], [SAY], [SAY]]);
  const turnId = await e.asks();
  e.command("turn.stop", { turnId });
  await e.worker.drain();
  e.clock.jump(20 * HOUR);
  e.answer(turnId);
  await e.worker.drain();
  e.command("message.send", { taskId: e.taskId, text: "Thanks." });
  await e.worker.drain();

  const [first, late, next] = e.agent.started;
  const text = 'Answer to "Buy the ticket?": Yes';
  expect(late).toMatchObject({ text });
  expect(late?.context).toContain(note("yesterday at 6:10 PM"));
  for (const other of [first, next]) expect(other?.context ?? "").not.toContain("earlier run");
  const { messages } = e.record.snapshot(e.taskId);
  expect(messages.find((message) => message.answers)?.text).toBe(text);
  expect(JSON.stringify(messages)).not.toContain("earlier run");
});

it("#5353: the time is told as the run starts, not as the answer was given", async () => {
  const e = engine([[ASK], [SAY]]);
  const turnId = await e.asks();
  e.command("turn.stop", { turnId });
  await e.worker.drain();
  e.answer(turnId);
  // Its run waits, as one does for a free place, a computer or a plan's reset.
  e.clock.jump(3 * DAY);
  await e.worker.drain();
  expect(e.agent.started[1]?.context).toContain(note("on December 23 at 6:10 PM"));
});

it("#5353: a bot still waiting for the answer is told nothing of an earlier run", async () => {
  const e = engine([[ASK, SAY]]);
  const turnId = await e.asks();
  e.clock.jump(20 * HOUR);
  e.answer(turnId);
  await e.worker.drain();
  expect(e.agent.started).toHaveLength(1);
  expect(e.agent.started[0]?.context ?? "").not.toContain("earlier run");
});

it("#5353: an answer told now to a later run says when it asked", async () => {
  const e = engine([[ASK], [{ type: "heed", saying: "Heard: " }]]);
  const turnId = await e.asks();
  e.command("turn.stop", { turnId });
  await e.worker.drain();
  e.clock.jump(20 * HOUR);
  const began = e.next("turn.began");
  e.command("message.send", { taskId: e.taskId, text: "What's the weather?" });
  await began;
  e.answer(turnId);
  e.tellNow();
  await e.worker.drain();

  expect(e.agent.started).toHaveLength(2);
  expect(e.agent.steered).toEqual([
    `${lateAnswerNote(ASKED, e.clock.now(), ZONE)}\n\nAnswer to "Buy the ticket?": Yes`,
  ]);
  expect(e.agent.steered[0]).toContain(note("yesterday at 6:10 PM"));
  const sent = e.record.snapshot(e.taskId).messages.filter(({ role }) => role === "person");
  expect(JSON.stringify(sent)).not.toContain("earlier run");
});

it("#5353: an answer told now to the run that asked says nothing of an earlier run", async () => {
  const e = engine([[ASK]]);
  // The program stops waiting before the answer reaches it, so the answer waits as a message.
  const open = e.agent.openSession.bind(e.agent);
  e.agent.openSession = async (input) => {
    const session = await open(input);
    session.respond = () => Promise.reject(new Error("Not waiting."));
    return session;
  };
  const turnId = await e.asks();
  const queued = e.next("turn.queued");
  e.answer(turnId);
  await queued;
  const handed = e.next("message.handed");
  e.tellNow();
  await handed;
  e.command("turn.stop", { turnId });
  await e.worker.drain();
  expect(e.agent.steered).toEqual(['Answer to "Buy the ticket?": Yes']);
});

it.each([
  ["ends", true, ["Find me a ticket.", "Thanks."]],
  ["goes on", false, ["Find me a ticket.", 'Answer to "Buy the ticket?": Yes', "Thanks."]],
])(
  "#6447: an answer for a waiting run that its program no longer takes, where the run %s",
  async (_, stops, texts) => {
    const e = engine([[ASK], [SAY], [SAY]]);
    let turnId = "";
    const open = e.agent.openSession.bind(e.agent);
    e.agent.openSession = async (input) => {
      const session = await open(input);
      session.respond = () => {
        if (stops) e.command("turn.stop", { turnId });
        return Promise.reject(new Error("Not waiting."));
      };
      return session;
    };
    turnId = await e.asks();
    const forwarded = e.next(stops ? "turn.cancelled" : "turn.queued");
    const answer = { optionId: "yes" };
    e.command("request.answer", { turnId, requestId: "q1", answer, liveOnly: true });
    await forwarded;
    if (!stops) e.command("turn.stop", { turnId });
    await e.worker.drain();
    e.command("message.send", { taskId: e.taskId, text: "Thanks." });
    await e.worker.drain();

    expect(e.agent.started.map(({ text }) => text)).toEqual(texts);
    const { messages } = e.record.snapshot(e.taskId);
    expect(messages.filter((message) => message.answers)).toHaveLength(1);
    const lines = messages.filter(({ text }) => text.includes("The run ended before"));
    expect(lines).toHaveLength(stops ? 1 : 0);
    // The bot has the answer once, with the next message where no run of its own took it.
    const given = e.agent.started.filter(({ context }) => context?.includes("Buy the ticket?"));
    if (stops) expect(given.map(({ text }) => text)).toEqual(["Thanks."]);
  },
);

it.each([
  ["the same day", ASKED + HOUR, "today at 6:10 PM"],
  ["past midnight there", ASKED + 6 * HOUR, "yesterday at 6:10 PM"],
  ["two days later", ASKED + 2 * DAY, "on December 23 at 6:10 PM"],
  ["the next year", ASKED + 10 * DAY, "on December 23, 2026 at 6:10 PM"],
])("#5353: says when it asked, read %s", (_, now, when) => {
  expect(lateAnswerNote(ASKED, now, ZONE).split("\n")).toEqual([
    NOTE_OPEN,
    note(when),
    expect.any(String),
  ]);
});

it("#5353: a day the clocks change on is still yesterday", () => {
  // 11:30 PM on March 7 and 11:45 PM on March 8, 2026, a day of 23 hours.
  const asked = Date.UTC(2026, 2, 8, 4, 30);
  expect(lateAnswerNote(asked, Date.UTC(2026, 2, 9, 3, 45), ZONE)).toContain(
    note("yesterday at 11:30 PM"),
  );
});
