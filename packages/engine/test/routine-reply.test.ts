// What a bot is told when a routine runs: in every run not to stop for a question, and in one the
// person made a note asking for a reply that leads with what needs them, kept as the bot wrote it.
// Each check runs on a bot of each agent kind, every kind's agent a scripted one of its own.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { type From } from "../src/turns/speaker.ts";
import { createTurnRunner, Live, type CheckIn, type ListedRun } from "../src/index.ts";
import { NOTE_OPEN, ROUTINE_REPLY_NOTE, routineRunNote } from "../src/situation.ts";
import { checkInText } from "../src/tools/record.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";

const T0 = Date.UTC(2026, 11, 7, 9, 0);
const HOUR = 60 * 60_000;
const done: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

/** A record whose bot `ada` runs on `kind`; each kind has a scripted agent of its own. */
function engine(kind: "codex" | "claude", reply: ScriptStep[] = done) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('ada', 'Ada', 'null', ?, 'full', 0, 'ready')`,
  ).run(kind);
  db.close();
  const turns = [reply, done, done, done];
  const agents = { codex: new ScriptedAgent({ turns }), claude: new ScriptedAgent({ turns }) };
  const clock = { now: () => T0, after: () => () => {}, timeZone: "UTC" };
  const runner = createTurnRunner({
    record,
    agents: new Map(Object.entries(agents)),
    resolveBot: async () => ({ folder: "/bots/ada", agent: kind, instructions: "" }),
    live: new Live(),
    clock,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  let commands = 0;
  const command = (
    kind: string,
    payload: Record<string, unknown>,
    id = `person-${++commands}`,
    from: From | undefined = undefined,
  ) => {
    const result = record.commit({ id, kind, payload, at: T0, ...(from && { from }) });
    expect(result.receipt.error).toBeNull();
    return result;
  };
  const made = (result: ReturnType<typeof command>) =>
    (result.events.find((event) => event.kind === "checkin.created")?.payload.checkIn as CheckIn)
      .id;
  /** A routine the person makes, plain unless `more` makes it a brief. */
  const routine = (more: Record<string, unknown> = {}, from?: From) =>
    made(
      command(
        "checkin.create",
        {
          botId: "ada",
          name: "Morning",
          text: "Plan the day.",
          schedule: { kind: "every", ms: HOUR, anchor: T0 + HOUR },
          ...more,
        },
        undefined,
        from,
      ),
    );
  /** Runs the routine now; resolves once its turn has ended. */
  const run = async (checkInId: string) => {
    command("checkin.run", { checkInId });
    await worker.drain();
    return String(record.view((state) => state.lastSentRun(checkInId))?.taskId);
  };
  return {
    path,
    record,
    command,
    made,
    routine,
    run,
    drain: () => worker.drain(),
    agent: agents[kind],
    other: agents[kind === "codex" ? "claude" : "codex"],
  };
}

describe.each(["codex", "claude"] as const)("a routine's run on %s", (kind) => {
  it("#3733: a routine the person made gives its words as they are, with the note ahead of them", async () => {
    const e = engine(kind);
    const taskId = await e.run(e.routine());
    expect(e.other.started).toEqual([]);
    expect(e.agent.started).toHaveLength(1);
    const [given] = e.agent.started;
    expect(given?.text).toBe("Plan the day.");
    expect(given?.context?.endsWith(ROUTINE_REPLY_NOTE)).toBe(true);
    // The note is the bot's alone: never in the chat, as the routine's words or anything else.
    const messages = e.record.snapshot(taskId).messages;
    expect(messages.map((message) => [message.role, message.text])).toEqual([
      ["person", "Plan the day."],
      ["bot", "Done."],
    ]);
    expect(JSON.stringify(messages)).not.toContain(NOTE_OPEN);
  });

  it("#3733: a routine the person imported and turned on is theirs too", async () => {
    const e = engine(kind);
    const id = e.made(
      e.command(
        "checkin.create",
        {
          botId: "ada",
          name: "Morning",
          text: "Plan the day.",
          schedule: { kind: "every", ms: HOUR, anchor: T0 + HOUR },
          source: "jobs.json:morning",
        },
        "effect:import:1:schedule:morning",
      ),
    );
    e.command("checkin.enable", { checkInId: id });
    await e.run(id);
    expect(e.agent.started[0]?.text).toBe("Plan the day.");
    expect(e.agent.started[0]?.context).toContain(ROUTINE_REPLY_NOTE);
  });

  it("#3733: an ordinary message is given no note, and a check-in the bot scheduled for itself not that one", async () => {
    const e = engine(kind);
    const task = e.command("task.create", { botId: "ada", title: "Plan" });
    const taskId = String(task.events[0]?.taskId);
    e.command("message.send", { taskId, text: "What's on today?" });
    await e.drain();
    const own = e.made(
      e.command("checkin.schedule", {
        botId: "ada",
        taskId,
        text: "Look again.",
        schedule: { kind: "every", ms: HOUR },
        target: "one-task",
      }),
    );
    await e.run(own);
    expect(e.agent.started.map((turn) => turn.text)).toEqual([
      "What's on today?",
      checkInText("Look again.", "Look again."),
    ]);
    const [ordinary, checkIn] = e.agent.started.map((turn) => turn.context ?? "");
    expect(ordinary).not.toContain(NOTE_OPEN);
    // #5347: only that it isn't to stop for a question.
    expect(checkIn).toBe(routineRunNote("check-in"));
  });

  it("#3733: a brief routine is handed its material, never the note", async () => {
    const e = engine(kind);
    const brief = { purpose: "brief", reads: [{ kind: "overnight" }] };
    await e.run(e.routine({ ...brief, deliver: { chat: true, phone: false } }));
    const context = e.agent.started[0]?.context ?? "";
    expect(context).toContain("<brief-material>");
    expect(context).not.toContain(ROUTINE_REPLY_NOTE);
  });

  it("#5347: every run of a routine is told, for that run alone, to finish what it can instead of stopping to ask", async () => {
    const e = engine(kind);
    const id = e.routine({ target: "one-task" });
    const taskId = await e.run(id);
    // The person's own message after it, in the same chat, is given nothing of it.
    e.command("message.send", { taskId, text: "Which one did you mean?" });
    await e.drain();
    await e.run(id);
    const brief = { purpose: "brief", reads: [{ kind: "overnight" }] };
    await e.run(e.routine({ ...brief, deliver: { chat: true, phone: false } }));
    const [run, person, next, briefRun] = e.agent.started.map((turn) => turn.context ?? "");
    const said = (what: string) =>
      `\nThis is only about the message below, a ${what}'s run.\nNobody may be there to answer, so don't stop to ask a question. Finish what you can, then say what's missing and what you need to know. A step that needs approval still asks.\n`;
    for (const context of [run, next]) expect(context!.split(said("routine"))).toHaveLength(2);
    expect(briefRun!.split(said("brief"))).toHaveLength(2);
    expect(routineRunNote("check-in")).toContain(said("check-in"));
    expect(person).not.toContain("Nobody may be there");
  });

  it("#8840: a run that starts long after it was due is told when that was", async () => {
    const e = engine(kind);
    /** A reminder asked for on Sunday, whose time `before` now comes while the computer sleeps. */
    const reminder = async (before: number) => {
      const slot = T0 - before;
      const payload = {
        ...{ botId: "ada", name: "Pills", text: "Tell me to take my pills now." },
        schedule: { kind: "once", at: slot },
      };
      const { events } = e.record.commit({
        ...{ id: `reminder-${before}`, kind: "checkin.create", payload },
        at: T0 - 24 * HOUR,
      });
      const { id } = events[0]!.payload.checkIn as CheckIn;
      e.command("checkin.fire", { checkInId: id, slot });
      await e.drain();
      return id;
    };
    const id = await reminder(3 * HOUR);
    await reminder(14 * HOUR);
    await reminder(60_000);
    // Started by hand, it is due as it starts.
    await e.run(id);
    const [morning, evening, onTime, byHand] = e.agent.started.map((turn) => turn.context ?? "");
    expect(morning).toContain("\nThis run was due today at 6:00 AM and starts only now. ");
    expect(evening).toContain("\nThis run was due yesterday at 7:00 PM and starts only now. ");
    expect(onTime).toContain("a routine's run.");
    for (const context of [onTime, byHand]) expect(context).not.toContain("was due");
  });

  it("#3733: a reply that comes as one paragraph is kept whole, in the chat and the run's preview", async () => {
    const paragraph =
      "I'm checking your calendar first. Then: move the dentist to Friday, since Thursday is full.";
    const pieces = ["I'm checking your calendar first.", paragraph.slice(33)];
    const e = engine(kind, [{ type: "say", pieces }]);
    const id = e.routine();
    const taskId = await e.run(id);
    const replies = e.record.snapshot(taskId).messages.filter((message) => message.role === "bot");
    // One message, as written, and the answer: never a progress note, whatever its first words.
    expect(replies.map(({ text, progress }) => ({ text, progress }))).toEqual([
      { text: paragraph, progress: undefined },
    ]);
    const read = e.record.readers()["checkin.runs"]?.({ checkInId: id });
    const runs = (read as { value: { runs: ListedRun[] } }).value.runs;
    expect(runs.map((each) => each.turn?.reply)).toEqual([paragraph]);
  });
});

it("#3617: the owner's routine in a chat it keeps is told at its next run that the owner's accounts are left out, once someone else wrote there", async () => {
  const e = engine("codex");
  const mine: From = { allowed: "owner", owner: true };
  const db = new DatabaseSync(e.path);
  onTestFinished(() => db.close());
  const id = e.routine({ target: "one-task" }, mine);
  const taskId = await e.run(id);
  const person = e.record.view((state) => state.ownerPerson());
  db.prepare(
    `INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
       connected_at, revision, reported)
     VALUES ('desk', 'google', 'desk@example.com', ?, 'connected', '[]', 0, 1, 1)`,
  ).run(person);
  db.exec(`INSERT INTO connection_grants (connection_id, bot_id, capability, mode, since)
           VALUES ('desk', 'ada', 'calendar-read', 'allow', 9999)`);
  addPerson(db);
  addPerson(db, "kit", "manager");
  const note =
    "This chat can't use the owner's connected accounts any more, because kit wrote in it.";
  await e.run(id);
  e.command("message.send", { taskId, text: "Hello" }, undefined, {
    allowed: "manage",
    owner: false,
    person: "kit",
  });
  await e.drain();
  await e.run(id);
  const told = e.agent.started.map(({ context }) => context?.includes(note) === true);
  expect(told).toEqual([false, false, false, true]);
});
