// The routines whose last runs their person never opened (#5463). Each change is committed as the
// person, the runner or the server commits it, against the engine's record alone.
import { randomUUID } from "node:crypto";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { botChanged } from "../src/checkins/index.ts";
import { UNREAD_FOR, UNREAD_RUNS } from "../src/checkins/unread.ts";
import type { Payload } from "../src/types.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { recordPath, testRecord } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 9, 1, 9);
const schedule = { kind: "every", ms: DAY, anchor: T0 };

type Item = { kind: string; title: string; [field: string]: unknown };
type Run = { at?: number; says?: string; status?: string; items?: Item[]; unread?: boolean };

function engine() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const time = { now: T0 };
  const done = (kind: string, payload: Payload, id: string = randomUUID()) => {
    const result = record.commit({ id, kind, payload, at: time.now });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const routine = (given: Payload = {}) =>
    done("checkin.create", {
      ...{ botId: "bot-1", name: "Morning", text: "Plan the day.", target: "new-task", schedule },
      ...given,
    }).receipt.made[0]!;
  /** What a turn says and does last, its answer left unread; its chat goes on without anyone there. */
  const says = (turnId: string, taskId: string, text = "Done.") => {
    done("turn.message", { turnId, messageId: randomUUID(), text, whole: true });
    done("task.mark", { taskId, unread: true }, REPORT_ID_PREFIX + randomUUID());
  };
  /** The person writes in the chat and leaves, and then the bot answers. */
  const reply = (taskId: string) => {
    done("message.send", { taskId, text: "Thanks, move the 3pm." });
    const [turn] = record.view((state) => state.activeTurns(taskId));
    done("turn.begin", { turnId: turn!.id, subscriptionId: "codex", canSteer: false });
    says(turn!.id, taskId);
    done("turn.end", { turnId: turn!.id, status: "finished" });
  };
  /** A run at `at` that asks, is answered or skipped, and says its last words with nobody there. */
  const asked = (checkInId: string, at: number, press: "answer" | "skip", kind: string) => {
    time.now = at;
    const sent = done("checkin.run", { checkInId }).events.find((e) => e.kind === "message.sent")!;
    const taskId = sent.taskId!;
    const turnId = record.view((state) => state.turnOfMessage(String(sent.payload.messageId)))!.id;
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
    const requestId = randomUUID();
    const options = ["allow_once", "decline"].map((id) => ({ id, label: id }));
    done("turn.request", { turnId, requestId, kind, prompt: "Which?", options, status: "open" });
    const answer = { optionId: "allow_once" };
    done(`request.${press}`, { turnId, requestId, ...(press === "answer" && { answer }) });
    says(turnId, taskId);
    done("turn.end", { turnId, status: "finished" });
    return taskId;
  };
  /** A run at `at`, ended, its answer left unread as the server leaves one nobody had open; its chat. */
  const ran = (checkInId: string, run: Run = {}) => {
    const {
      at,
      says = "Three things today.",
      status = "finished",
      items = [],
      unread = true,
    } = run;
    if (at !== undefined) time.now = at;
    const { events } = done("checkin.run", { checkInId });
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    const taskId = sent.taskId!;
    const turnId = record.view((state) => state.turnOfMessage(String(sent.payload.messageId)))!.id;
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
    for (const item of items)
      done("turn.item", { turnId, itemId: randomUUID(), status: "completed", ...item });
    if (says !== "") {
      done("turn.message", { turnId, messageId: randomUUID(), text: says, whole: true });
      if (unread) done("task.mark", { taskId, unread: true }, REPORT_ID_PREFIX + randomUUID());
    }
    done("turn.end", {
      turnId,
      status,
      ...(status === "failed" && { failure: { kind: "other", message: "It broke." } }),
    });
    return taskId;
  };
  /** `count` runs, the first at `from` and then one `every`. */
  const runs = (checkInId: string, count: number, from: number, every: number, run?: Run) =>
    Array.from({ length: count }, (_, n) => ran(checkInId, { ...run, at: from + n * every }));
  /** How many runs each routine the read names at `now` was left with. */
  const unread = (now: number) => {
    const answer = record.readers()["checkins.unread"]!({ now });
    if (!("value" in answer)) throw new Error(answer.refused);
    const { routines } = answer.value as { routines: { checkInId: string; runs: number }[] };
    return Object.fromEntries(routines.map((each) => [each.checkInId, each.runs]));
  };
  return { path, record, time, done, routine, ran, runs, reply, says, asked, unread };
}
type Engine = ReturnType<typeof engine>;

/** A routine with 16 daily runs nobody opened, the last on day 15. */
function daily(e: Engine, run?: Run) {
  const id = e.routine();
  return { id, chats: e.runs(id, 16, T0, DAY, run) };
}

it("#7500: reopening Routines reuses unchanged runs until a write on either connection, even across the reminder date", () => {
  const e = engine();
  const id = e.routine();
  const chats = e.runs(id, 16, T0 + DAY, 12 * HOUR);
  const due = T0 + DAY + UNREAD_FOR;
  let visits = 0;
  const { iterate } = StatementSync.prototype;
  onTestFinished(() => {
    StatementSync.prototype.iterate = iterate;
  });
  StatementSync.prototype.iterate = function* (
    this: StatementSync,
    ...args: unknown[]
  ): ReturnType<typeof iterate> {
    const rows = Reflect.apply(iterate, this, args) as ReturnType<typeof iterate>;
    for (const row of rows) {
      if (this.sourceSQL.includes("FROM check_in_runs AS runs")) visits++;
      yield row;
    }
  };

  expect(e.unread(due - 1)).toEqual({});
  expect(visits).toBe(16);
  expect(e.unread(due)).toEqual({ [id]: 16 });
  expect(e.unread(due + DAY)).toEqual({ [id]: 16 });
  expect(visits).toBe(16);

  e.time.now = due + DAY;
  e.done("task.mark", { taskId: chats[2]!, unread: false });
  const again = e.time.now + UNREAD_FOR;
  expect(e.unread(again - 1)).toEqual({});
  expect(visits).toBe(16);
  expect(e.unread(again)).toEqual({ [id]: 13 });
  expect(visits).toBe(30);

  const other = new DatabaseSync(e.path);
  onTestFinished(() => other.close());
  other.prepare("UPDATE tasks SET unread = 0 WHERE id = ?").run(chats[4]!);
  expect(e.unread(again)).toEqual({ [id]: 11 });
  expect(visits).toBe(42);
});

it("#5463: a routine is named from 5 unopened runs over 14 days on, both, with how many runs those are", () => {
  expect([UNREAD_RUNS, UNREAD_FOR]).toEqual([5, 14 * DAY]);
  const e = engine();
  const [few, many, exact] = [e.routine(), e.routine(), e.routine()];
  e.runs(exact, 5, T0, 3 * DAY);
  expect(e.unread(T0 + 14 * DAY - 1)).toEqual({});
  expect(e.unread(T0 + 14 * DAY)).toEqual({ [exact]: 5 });
  // Four in 30 days, and 200 in 13 days.
  const later = T0 + 40 * DAY;
  e.runs(few, 4, later, 10 * DAY);
  e.runs(many, 200, later + 17 * DAY, (13 * DAY) / 200);
  expect(e.unread(later + 30 * DAY)).toEqual({ [exact]: 5 });
  expect(e.unread(later + 31 * DAY)).toEqual({ [exact]: 5, [many]: 200 });
});

it("#5463: one run opened, written in, settled, deleted or marked unread by hand ends the row, and its days count anew from then", () => {
  const acts: ((e: Engine, taskId: string) => unknown)[] = [
    (e, taskId) => e.done("task.mark", { taskId, unread: false }),
    (e, taskId) => e.done("message.send", { taskId, text: "Thanks." }),
    (e, taskId) => e.done("task.archive", { taskId }),
    (e, taskId) => {
      e.done("task.mark", { taskId, unread: false });
      e.done("task.mark", { taskId, unread: true });
    },
  ];
  for (const act of acts) {
    const e = engine();
    const { id, chats } = daily(e);
    const now = T0 + 20 * DAY;
    expect(e.unread(now)).toEqual({ [id]: 16 });
    // The third, opened today: the 13 after it are older than 14 days soon, but not unopened so long.
    e.time.now = now;
    act(e, chats[2]!);
    expect(e.unread(now + 14 * DAY - 1), String(act)).toEqual({});
    expect(e.unread(now + 14 * DAY), String(act)).toEqual({ [id]: 13 });
  }
  const e = engine();
  const { id, chats } = daily(e);
  e.done("task.delete", { taskId: chats[13]! });
  expect(e.unread(T0 + 60 * DAY)).toEqual({});
  e.runs(id, 3, T0 + 60 * DAY, DAY);
  expect(e.unread(T0 + 62 * DAY)).toEqual({ [id]: 5 });
});

it("#5463: a run its person wrote in was opened, though the bot answered after they left", () => {
  const e = engine();
  const now = T0 + 40 * DAY;
  // Each of them.
  const every = e.routine();
  for (let n = 0; n < 16; n += 1) e.reply(e.ran(every, { at: T0 + n * DAY }));
  expect(e.unread(now)).toEqual({});
  // The newest alone.
  const { chats } = daily(e);
  e.reply(chats[15]!);
  expect(e.unread(now)).toEqual({});
});

it("#5463: the days count from when its person wrote there, not from the bot's answer", () => {
  const e = engine();
  const { id, chats } = daily(e);
  const now = T0 + 20 * DAY;
  e.time.now = now;
  e.done("message.send", { taskId: chats[2]!, text: "Thanks." });
  const [turn] = e.record.view((state) => state.activeTurns(chats[2]!));
  e.time.now = now + DAY;
  e.done("turn.begin", { turnId: turn!.id, subscriptionId: "codex", canSteer: false });
  e.says(turn!.id, chats[2]!);
  expect(e.unread(now + 14 * DAY - 1)).toEqual({});
  expect(e.unread(now + 14 * DAY)).toEqual({ [id]: 13 });
});

it("#5463: a run whose question or approval its person answered or skipped was opened, though its last words came after", () => {
  for (const kind of ["question", "approval"])
    for (const press of ["answer", "skip"] as const) {
      const e = engine();
      const id = e.routine();
      for (let n = 0; n < 16; n += 1) e.asked(id, T0 + n * DAY, press, kind);
      expect(e.unread(T0 + 40 * DAY), `${kind} ${press}`).toEqual({});
    }
});

it("#5463: a run that failed with nothing to read, and was tried again there in words, ends the row", () => {
  const e = engine();
  const id = e.routine();
  e.runs(id, 8, T0, DAY);
  const failed = e.ran(id, { at: T0 + 8 * DAY, status: "failed", says: "" });
  e.runs(id, 7, T0 + 9 * DAY, DAY);
  const now = T0 + 16 * DAY;
  expect(e.unread(now)).toEqual({ [id]: 15 });
  e.time.now = now;
  e.reply(failed);
  expect(e.unread(now)).toEqual({});
  e.done("task.mark", { taskId: failed, unread: false });
  expect(e.unread(now)).toEqual({});
  expect(e.unread(now + 14 * DAY)).toEqual({ [id]: 7 });
});

it("#5463: runs settled together were read, so the count starts after them", () => {
  const e = engine();
  const { id, chats } = daily(e, { unread: false });
  e.time.now = T0 + 60 * DAY;
  e.done("tasks.archive", { taskIds: chats });
  expect(e.unread(T0 + 90 * DAY)).toEqual({});
  e.runs(id, 5, T0 + 60 * DAY, DAY);
  expect(e.unread(T0 + 74 * DAY - 1)).toEqual({});
  expect(e.unread(T0 + 74 * DAY)).toEqual({ [id]: 5 });
});

it("#5463: a run that failed, was stopped, said nothing or is under way counts neither way", () => {
  const e = engine();
  const id = e.routine();
  e.runs(id, 2, T0, DAY);
  const others = [{ status: "failed", says: "" }, { status: "failed" }, { status: "stopped" }];
  for (const run of [...others, { says: "" }, { says: "  \n" }]) e.ran(id, run);
  e.runs(id, 2, T0 + 14 * DAY, DAY);
  expect(e.unread(T0 + 30 * DAY)).toEqual({});
  e.ran(id);
  e.done("checkin.run", { checkInId: id });
  expect(e.unread(T0 + 30 * DAY)).toEqual({ [id]: 5 });
});

it("#5463: a routine that did something in one of those runs is left out, and reading or remembering isn't doing", () => {
  const memory = (path: string) => ({ path, kind: "changed" });
  const quiet: Item[] = [
    { kind: "thinking", title: "Thinking" },
    { kind: "search", title: "tide tables" },
    { kind: "tool_call", title: "Read" },
    { kind: "tool_call", title: "WebFetch" },
    { kind: "tool_call", title: "clawtrate: read_task", engineTool: "read_task" },
    { kind: "tool_call", title: "clawtrate: remember", engineTool: "remember" },
    { kind: "command", title: "cat notes.md", onlyReads: true },
    { kind: "file_change", title: "MEMORY.md", changes: [memory("MEMORY.md")] },
    { kind: "file_change", title: "a.md", changes: [memory("memory/a.md"), memory("USER.md")] },
  ];
  const e = engine();
  const { id: reader } = daily(e, { items: quiet });
  const now = T0 + 40 * DAY;
  expect(e.unread(now)).toEqual({ [reader]: 16 });
  const outside = { ...memory("MEMORY.md"), outside: true };
  for (const item of [
    { kind: "file_change", title: "plan.md", changes: [memory("memory/a.md"), memory("plan.md")] },
    { kind: "file_change", title: "MEMORY.md", changes: [outside] },
    { kind: "file_change", title: "AGENTS.md", changes: [memory("AGENTS.md")] },
    { kind: "file_change", title: "File change" },
    // What these did can't be told.
    { kind: "command", title: "make" },
    { kind: "tool_call", title: "mail: send" },
    { kind: "tool_call", title: "Agent" },
    { kind: "tool_call", title: "clawtrate: message_bot", engineTool: "message_bot" },
  ] satisfies Item[]) {
    const said = JSON.stringify(item);
    const doer = e.routine();
    e.runs(doer, 6, T0, DAY);
    e.ran(doer, { items: [...quiet, item] });
    const chats = e.runs(doer, 9, T0 + 7 * DAY, DAY);
    expect(e.unread(now), said).toEqual({ [reader]: 16 });
    // Opened since, what it did before is no longer in the row.
    e.time.now = T0 + 17 * DAY;
    e.done("task.mark", { taskId: chats[0]!, unread: false });
    expect(e.unread(now), said).toEqual({ [reader]: 16, [doer]: 8 });
    e.done("checkin.remove", { checkInId: doer });
  }
});

it("#5463: one that is off, deleted or keeps one chat is left out", () => {
  const e = engine();
  const [off, gone, kept] = [e.routine(), e.routine(), e.routine({ target: "one-task" })];
  for (const id of [off, gone, kept]) e.runs(id, 5, T0, DAY);
  const now = T0 + 20 * DAY;
  expect(e.unread(now)).toEqual({ [off]: 5, [gone]: 5 });
  e.done("checkin.disable", { checkInId: off });
  e.done("checkin.remove", { checkInId: gone });
  expect(e.unread(now)).toEqual({});
});

it("#5463: Keep, turning it on again and a change of what or when it runs each take 5 more runs and 14 more days, and then the whole row is named", () => {
  for (const [starts, ...steps] of [
    [true, ["checkin.keep", {}]],
    [true, ["checkin.disable", {}], ["checkin.enable", {}]],
    [true, ["checkin.update", { text: "Plan the week." }]],
    [true, ["checkin.update", { schedule: { ...schedule, ms: 2 * DAY } }]],
    [false, ["checkin.update", { name: "Early" }]],
  ] as [boolean, ...[string, Payload][]][]) {
    const e = engine();
    const { id } = daily(e);
    const press = T0 + 16 * DAY;
    e.time.now = press;
    const said = JSON.stringify(steps);
    const named = (runs: number) => ({ [id]: runs });
    expect(e.unread(press)).toEqual(named(16));
    for (const [kind, given] of steps) e.done(kind, { checkInId: id, ...given });
    expect(e.unread(press), said).toEqual(starts ? {} : named(16));
    e.runs(id, 4, press + HOUR, DAY);
    expect(e.unread(press + 30 * DAY), said).toEqual(starts ? {} : named(20));
    e.ran(id);
    expect(e.unread(press + 14 * DAY - 1), said).toEqual(starts ? {} : named(21));
    expect(e.unread(press + 14 * DAY), said).toEqual(named(21));
  }
});

it("#5649: a chat opened before that time was kept counts from its last change, and nothing of it is left once the routine is gone for good", () => {
  const e = engine();
  const { id, chats } = daily(e);
  const now = T0 + 20 * DAY;
  e.time.now = now;
  e.done("task.mark", { taskId: chats[2]!, unread: false });
  const db = new DatabaseSync(e.path);
  onTestFinished(() => db.close());
  const kept = () =>
    db.prepare("SELECT value FROM meta WHERE key = ?").get(`routine-opened-at:${id}`)?.value;
  expect(kept()).toBe(String(now));
  db.prepare("DELETE FROM meta WHERE key = ?").run(`routine-opened-at:${id}`);
  expect(e.unread(now + 14 * DAY - 1)).toEqual({});
  expect(e.unread(now + 14 * DAY)).toEqual({ [id]: 13 });
  e.done("task.mark", { taskId: chats[3]!, unread: false });
  expect(kept()).toBe(String(now));
  e.done("checkin.remove", { checkInId: id });
  e.time.now = now + 30 * DAY;
  e.done("checkin.purge", { checkInId: id });
  expect(kept()).toBeUndefined();
  // Its chats stay, and opening one keeps nothing for a routine that is gone.
  e.done("task.mark", { taskId: chats[4]!, unread: false });
  expect(kept()).toBeUndefined();
});

it("#5649: an approval the person allowed for good, answered by itself in later runs, isn't them opening the chat", () => {
  const e = engine();
  const checkInId = e.routine();
  const action = { kind: "command", command: "git status", exact: true };
  const options = ["allow_once", "decline"].map((id) => ({ id, label: id }));
  for (let n = 0; n < 16; n += 1) {
    e.time.now = T0 + n * DAY;
    const { events } = e.done("checkin.run", { checkInId });
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    const taskId = sent.taskId!;
    const turnId = e.record.view((state) =>
      state.turnOfMessage(String(sent.payload.messageId)),
    )!.id;
    e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
    const requestId = randomUUID();
    const card = { kind: "approval", prompt: "git status", options, action, status: "open" };
    const { events: asked } = e.done("turn.request", { turnId, requestId, ...card });
    const itself = asked.find(({ kind }) => kind === "request.answered")?.payload.answer;
    if (n > 0) expect(itself).toEqual({ optionId: "allow_once", standing: true });
    else {
      const answer = { optionId: "allow_once", always: true };
      e.done("request.answer", { turnId, requestId, answer });
    }
    e.says(turnId, taskId);
    e.done("turn.end", { turnId, status: "finished" });
  }
  // The first was answered by hand. The days count from the second, whatever answered itself since.
  expect(e.unread(T0 + 15 * DAY - 1)).toEqual({});
  expect(e.unread(T0 + 15 * DAY)).toEqual({ [checkInId]: 15 });
});

it("#5463: Keep is refused for a routine that is gone, and nothing of it is left once the routine or its bot is gone for good", () => {
  const e = engine();
  const [one, two] = [e.routine(), e.routine()];
  for (const checkInId of [one, two]) e.done("checkin.keep", { checkInId });
  const db = new DatabaseSync(e.path);
  onTestFinished(() => db.close());
  const left = () =>
    db.prepare("SELECT 1 FROM meta WHERE key GLOB 'routine-count-from:*'").all().length;
  expect(left()).toBe(2);
  e.done("checkin.remove", { checkInId: one });
  const again = { id: randomUUID(), kind: "checkin.keep", payload: { checkInId: one } };
  expect(e.record.commit({ ...again, at: T0 + DAY }).receipt.status).toBe("refused");
  e.record.commit({
    ...{ id: randomUUID(), kind: "checkin.purge", payload: { checkInId: one } },
    at: T0 + 30 * DAY,
  });
  expect(left()).toBe(1);
  botChanged(db, "bot-1", "purged", T0);
  expect(left()).toBe(0);
});
