// A routine made in a bot team's chat is run only for the chat it was made for (#6496). These are
// the guards on a run already waiting, going again after a restart or getting ready, on its helpers'
// runs, and on an answer it waits for. What makes a run stale, and its words, are
// `teamRunRefusal`'s. The agents are stand-ins: no program is started.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { teamRunRefusal } from "../src/checkins/team-target.ts";
import { createTurnRunner, Live, type EngineRecord } from "../src/index.ts";
import { scheduleCheckIn } from "../src/tools/schedule-check-in.ts";
import { askId, type ToolContext } from "../src/tools/tool.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, type Frame } from "./socket.ts";

const HOUR = 3_600_000;
const ALLOW = { optionId: "allow_once" };
const DECLINE = { optionId: "decline" };
const member = (botId: string, role: string) => ({ botId, role });

/** A team's chat with a routine its lead, Finch, scheduled there, and an ordinary routine of Finch's. */
function world(path = recordPath(), fresh = false) {
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["finch", "poppy", "river"])
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(id, id);
  const clock = manualClock();
  clock.jump(Date.UTC(2026, 11, 28));
  const { ok, turn } = driven(record, clock);
  const make = (kind: string, payload: Frame) => ok(kind, payload).receipt.made[0]!;
  const members = [member("finch", "Collect"), member("poppy", "Check totals")];
  const teamId = make("botTeam.create", {
    ...{ name: "Invoices", goal: "Review only", route: "open", leadBotId: "finch", members },
  });
  const chat = make("botTeam.chat", { teamId });
  ok("message.send", { taskId: chat, text: "Look at the receipts every hour." });
  ok("turn.begin", { turnId: turn(chat).id, subscriptionId: "codex" });
  const context = {
    ...{ record, botId: "finch", taskId: chat, turnId: turn(chat).id },
    commit: (kind: string, payload: Frame) =>
      record.commit({ id: randomUUID(), kind, payload, at: clock.now() }),
  } as unknown as ToolContext;
  void scheduleCheckIn.run(
    { text: "Check the receipts.", every_minutes: 60, new_task_each_time: fresh },
    context,
  );
  ok("turn.end", { turnId: turn(chat).id, status: "finished" });
  const { id: checkInId } = db.prepare("SELECT id FROM check_ins").get() as { id: string };
  /** The routine's run, waiting in the team's chat. */
  const due = () => {
    ok("checkin.run", { checkInId });
    const queued = turn(chat);
    expect(queued.status).toBe("queued");
    expect(refusal(record, queued.id)).toBeUndefined();
    return queued.id;
  };
  /** The team is changed so that the routine may not go on, in the reason's words for `turnId`. */
  const change = (turnId: string, on = record) => {
    const moved = { leadBotId: "river", members: [member("river", "Compare"), members[0]] };
    const { receipt } = on.commit({
      ...{ id: randomUUID(), kind: "botTeam.update", at: clock.now() },
      payload: { teamId, revision: 1, ...moved },
    });
    expect(receipt.error ?? "").toBe("");
    const why = refusal(on, turnId);
    expect(why).toEqual(expect.stringMatching(/\S/));
    return why!;
  };
  /** The task of a bot the run `turnId` asked, its first run waiting. */
  const asks = (turnId: string, more: Frame = {}) => {
    const startedBy = { botId: "finch", taskId: chat, turnId, tool: "message_bot" };
    const { events } = ok("task.start", { botId: "poppy", text: "Add it up", startedBy, ...more });
    return String(events[0]?.taskId);
  };
  return { path, record, db, clock, ok, make, turn, chat, teamId, checkInId, due, change, asks };
}

const refusal = (record: EngineRecord, turnId: string) =>
  record.view((state) => teamRunRefusal(state, turnId));

/** Commands to `record` that are taken, and a task's last turn. */
function driven(record: EngineRecord, clock: { now(): number }) {
  const send = (kind: string, payload: Frame) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  const ok = (kind: string, payload: Frame) => {
    const result = send(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const turn = (taskId: string) => record.snapshot(taskId).turns.at(-1)!;
  return { send, ok, turn };
}

const kinds = (result: { events: readonly { kind: string }[] }) =>
  result.events.map(({ kind }) => kind);
const failedWith = (failureMessage: string) => ({
  ...{ status: "failed", failureKind: "other", failureMessage },
});
const options = [
  { id: "allow_once", label: "Allow once" },
  { id: "decline", label: "Decline" },
];
/** An open card or question of the running turn `turnId`. */
const card = (turnId: string, kind = "approval") => ({
  ...{ turnId, requestId: "card", kind, prompt: "Send it?", options, status: "open" },
});
/** What an agent does that asks first, then says `said`. */
const asking = (said: string): ScriptStep[] => [
  { type: "ask", id: "card", kind: "approval", prompt: "Send it?", options },
  { type: "say", pieces: [said] },
];

/** A runner over the record, with an agent whose session and start wait for what a test gives. */
function running(
  { record, clock }: { record: EngineRecord; clock: ReturnType<typeof manualClock> },
  turns: ScriptStep[][],
  waits: { resolve?: () => Promise<void>; open?: () => Promise<void>; set?: () => Promise<void> },
  folder = tempDir("team-guards-"),
) {
  const agent = new ScriptedAgent({ turns, clock: { sleep: () => new Promise(() => {}) } });
  const seen = { opened: 0, closed: 0, given: 0, answered: [] as unknown[] };
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      seen.opened += 1;
      await waits.open?.();
      const session = await agent.openSession(input);
      let closed = false;
      return {
        subscribe: (listener) => session.subscribe(listener),
        async startTurn(turn) {
          await waits.set?.();
          // As an adapter does: closed while its program took its settings, it sends nothing.
          if (closed) return;
          seen.given += 1;
          await session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => (seen.answered.push(answer), session.respond(answer)),
        close: () => ((closed = true), (seen.closed += 1), session.close()),
      };
    },
  };
  const runner = createTurnRunner({
    ...{ record, clock, live: new Live(), agents: new Map([["codex", adapter]]) },
    resolveBot: async () => {
      await waits.resolve?.();
      return { folder, agent: "codex", instructions: "" };
    },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...runner.handlers, ...retryEffectHandlers(record) },
    ...{ wakes: runner.wakes, now: clock.now },
  });
  return { seen, runner, worker };
}

/** A wait the test ends, and whether anything came to it. */
function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  const at = { waiting: false, open: resolve, wait: () => ((at.waiting = true), promise) };
  return at;
}

it("#6496: a waiting run of a team chat's routine fails with the reason as it would begin, and what waits behind it runs", () => {
  const e = world();
  const turnId = e.due();
  e.ok("message.send", { taskId: e.chat, text: "And the totals?" });
  const mine = e.turn(e.chat).id;
  const why = e.change(turnId);
  const begun = e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  expect(kinds(begun)).toContain("turn.ended");
  expect(kinds(begun)).not.toContain("turn.began");
  const [run] = e.record.snapshot(e.chat).turns.filter(({ id }) => id === turnId);
  expect(run).toMatchObject({ ...failedWith(why), startedAt: null });
  // Decided once: it never goes again, and it can't be tried again at a reset.
  expect(kinds(e.ok("turn.begin", { turnId, subscriptionId: "codex" }))).toEqual([]);
  expect(e.record.view((state) => state.retryOf(turnId))).toBeUndefined();
  expect(kinds(e.ok("turn.begin", { turnId: mine, subscriptionId: "codex" }))).toContain(
    "turn.began",
  );
});

it("#6496: a team chat's routine left as it was, and an ordinary routine, still run", () => {
  const e = world();
  const schedule = { kind: "every", ms: HOUR, anchor: 0 };
  const plain = e.make("checkin.create", {
    ...{ botId: "finch", name: "Tidy", text: "Tidy up.", schedule, target: "one-task" },
  });
  const turnId = e.due();
  expect(kinds(e.ok("turn.begin", { turnId, subscriptionId: "codex" }))).toContain("turn.began");
  e.ok("turn.end", { turnId, status: "finished" });
  e.change(turnId);
  const sent = e.ok("checkin.run", { checkInId: plain }).events;
  const own = String(sent.find(({ kind }) => kind === "message.sent")!.payload.startsTurn);
  expect(kinds(e.ok("turn.begin", { turnId: own, subscriptionId: "codex" }))).toContain(
    "turn.began",
  );
});

it("#6496: a helper's waiting run fails with the reason too, and its end starts no run in the chat", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  const helper = e.asks(turnId, { replyBack: true });
  e.ok("turn.end", { turnId, status: "finished" });
  const before = e.record.snapshot(e.chat).turns.length;
  const why = e.change(e.turn(helper).id);
  e.ok("turn.begin", { turnId: e.turn(helper).id, subscriptionId: "codex" });
  expect(e.turn(helper)).toMatchObject(failedWith(why));
  expect(e.record.snapshot(e.chat).turns).toHaveLength(before);
});

it("#6496: a helper's answer after the change is kept in the chat and starts no run there", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  const helper = e.asks(turnId, { replyBack: true });
  e.ok("turn.end", { turnId, status: "finished" });
  const { id } = e.turn(helper);
  e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
  e.ok("turn.message", { turnId: id, messageId: "sum", text: "It adds up.", whole: true });
  const before = e.record.snapshot(e.chat).turns.length;
  e.change(id);
  e.ok("turn.end", { turnId: id, status: "finished" });
  const { turns, messages } = e.record.snapshot(e.chat);
  expect(turns).toHaveLength(before);
  expect(messages.at(-1)).toMatchObject({ text: "It adds up.", fromBot: "poppy" });
});

function followUp() {
  const e = world();
  const begin = (turnId: string) => e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  const finish = (turnId: string) => e.ok("turn.end", { turnId, status: "finished" });
  const root = e.due();
  begin(root);
  const startedBy = { botId: "finch", taskId: e.chat, turnId: root, tool: "start_task" };
  const child = e.make("task.start", { botId: "finch", text: "Collect receipts.", startedBy });
  begin(e.turn(child).id);
  finish(e.turn(child).id);
  const write = (turnId: string, n = 1) => {
    const from = { taskId: e.chat, turnId };
    const payload = { botId: "finch", taskId: child, text: "Check the dates.", from };
    const id = askId("message_task", turnId, { taskId: child }, n);
    const result = e.record.commit({ kind: "task.write", payload, id, at: e.clock.now() });
    expect(result.receipt.status).toBe("accepted");
    return e.turn(child);
  };
  const follow = write(root);
  return { ...e, begin, finish, root, child, write, follow };
}

it.each(["kept", "purged and pruned", "unmatched receipt"])(
  "#6496: only proven written messages stay held after a legacy team chat deletion (%s)",
  (history) => {
    const e = followUp();
    const second = e.write(e.root, 2);
    e.finish(e.root);
    e.ok("message.send", { taskId: e.chat, text: "Another question." });
    const personal = e.turn(e.chat).id;
    e.begin(personal);
    const later = e.write(personal);
    e.finish(personal);
    e.ok("botTeam.remove", { teamId: e.teamId });
    e.ok("task.delete", { taskId: e.chat });
    // An older engine removed the sender without keeping the writes.
    e.db.prepare("DELETE FROM meta WHERE key LIKE 'detached-write:%'").run();
    if (history === "purged and pruned") {
      e.ok("checkin.remove", { checkInId: e.checkInId });
      e.clock.advance(HOUR + 1);
      e.ok("checkin.purge", { checkInId: e.checkInId });
      e.clock.advance(48 * HOUR);
      e.record.prune(e.clock.now());
    }
    if (history === "unmatched receipt")
      e.db
        .prepare("UPDATE receipts SET made_json = '[]' WHERE command_id = ?")
        .run(askId("message_task", e.root, { taskId: e.child }, 2));
    expect(e.begin(e.follow.id).events[0]?.kind).toBe("turn.ended");
    const start = e.begin(second.id);
    expect(start.events[0]?.kind).toBe(
      history === "unmatched receipt" ? "turn.began" : "turn.ended",
    );
    if (history === "unmatched receipt") e.finish(second.id);
    expect(e.begin(later.id).events[0]?.kind).toBe("turn.began");
  },
);

it("#6496: deleting the team chat blocks only the routine's written follow-ups", () => {
  const e = followUp();
  const extra = e.write(e.root, 2);
  e.finish(e.root);
  e.ok("message.send", { taskId: e.chat, text: "Check again for me." });
  const personal = e.turn(e.chat).id;
  e.begin(personal);
  const later = e.write(personal);
  e.finish(personal);
  e.ok("botTeam.remove", { teamId: e.teamId });
  e.ok("task.delete", { taskId: e.chat });
  const count = () =>
    e.db.prepare("SELECT key FROM meta WHERE key LIKE 'detached-write:%'").all().length;
  const result = e.begin(e.follow.id);
  expect(result.events[0]?.kind).toBe("turn.ended");
  const failed = e.record.view((state) => state.turn(e.follow.id));
  expect(failed?.status).toBe("failed");
  expect(failed?.failureMessage).toBe(refusal(e.record, e.follow.id));
  expect(count()).toBe(2);
  e.ok("queued.cancel", { messageId: extra.messageId });
  expect(count()).toBe(1);
  e.begin(later.id);
  expect(e.turn(e.child).status).toBe("running");
  e.finish(later.id);
  e.ok("task.delete", { taskId: e.child });
  expect(count()).toBe(0);
});

it.each(["delete", "purge"])(
  "#6496: a helper retry from a written follow-up stays bound when both tasks go away (%s)",
  (kind) => {
    const e = followUp();
    e.finish(e.root);
    e.begin(e.follow.id);
    const startedBy = { botId: "finch", taskId: e.child, turnId: e.follow.id, tool: "message_bot" };
    const helper = e.make("task.start", { botId: "poppy", text: "Check totals.", startedBy });
    e.finish(e.follow.id);
    const turnId = e.turn(helper).id;
    e.begin(turnId);
    const resetsAt = e.clock.now() + HOUR;
    e.ok("turn.end", { turnId, status: "failed", failureKind: "usage-limit", resetsAt });
    e.ok("turn.retry.schedule", { turnId });
    e.clock.advance(HOUR);
    e.ok("turn.retry", { turnId });
    const retry = e.turn(helper);
    expect(retry.retryOf).toBe(turnId);
    e.ok("botTeam.remove", { teamId: e.teamId });
    e.ok("task.delete", { taskId: e.chat });
    if (kind === "delete") e.ok("task.delete", { taskId: e.child });
    else {
      for (const work of ["remove", "purge"]) {
        e.ok("bot." + work, { botId: "finch" });
        e.ok("bot.settle", { botId: "finch", work, ok: true });
      }
    }
    const result = e.begin(retry.id);
    expect(result.events[0]?.kind).toBe("turn.ended");
    expect(e.turn(helper).status).toBe("failed");
    const kept = e.db.prepare("SELECT 1 FROM meta WHERE key LIKE 'detached-write:%'").get();
    expect(kept).toBeUndefined();
  },
);

/** A helper's run that stopped on its plan's limit, whose reset is an hour away. */
function limited(personal = false) {
  const e = world();
  if (personal) e.ok("message.send", { taskId: e.chat, text: "Check this one now." });
  const turnId = personal ? e.turn(e.chat).id : e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  const helper = e.asks(turnId);
  const { id } = e.turn(helper);
  e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
  const resetsAt = e.clock.now() + HOUR;
  e.ok("turn.end", { turnId: id, status: "failed", failureKind: "usage-limit", resetsAt });
  return { ...e, helper, id };
}

it("#6496: no retry of a helper's run is taken, queued or begun after the change", () => {
  const asked = limited();
  const why = asked.change(asked.id);
  const { receipt } = driven(asked.record, asked.clock).send("turn.retry.schedule", {
    turnId: asked.id,
  });
  expect(receipt).toMatchObject({ status: "refused", error: why });

  // Asked for before the change: at its time it is cancelled, and no run is made.
  const timed = limited();
  timed.ok("turn.retry.schedule", { turnId: timed.id });
  timed.change(timed.id);
  timed.clock.jump(timed.clock.now() + HOUR);
  expect(kinds(timed.ok("turn.retry", { turnId: timed.id }))).toEqual(["turn.retry.cancelled"]);
  expect(timed.turn(timed.helper).id).toBe(timed.id);

  // Queued before the change: its own run fails as it would begin.
  const queued = limited();
  queued.ok("turn.retry.schedule", { turnId: queued.id });
  queued.clock.jump(queued.clock.now() + HOUR);
  queued.ok("turn.retry", { turnId: queued.id });
  const retry = queued.turn(queued.helper);
  expect(retry).toMatchObject({ status: "queued", retryOf: queued.id });
  const reason = queued.change(retry.id);
  queued.ok("turn.begin", { turnId: retry.id, subscriptionId: "codex" });
  expect(queued.turn(queued.helper)).toMatchObject({ id: retry.id, ...failedWith(reason) });
});

it("#6496: an approval pending at the change takes no yes, with the reason, and still takes a no", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  e.ok("turn.request", card(turnId));
  const why = e.change(turnId);
  const { send } = driven(e.record, e.clock);
  const ids = { turnId, requestId: "card" };
  const yes = send("request.answer", { ...ids, answer: ALLOW });
  expect(yes.receipt).toMatchObject({ status: "refused", error: why });
  expect(yes.events).toEqual([]);
  expect(e.record.view((state) => state.request(turnId, "card"))?.status).toBe("open");
  expect(kinds(e.ok("request.answer", { ...ids, answer: DECLINE }))).toEqual(["request.answered"]);
});

it("#6496: a question left open by a run starts no run once the chat changed, and can be skipped", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  e.ok("turn.request", card(turnId, "question"));
  e.ok("turn.end", { turnId, status: "finished" });
  const why = e.change(turnId);
  const ids = { turnId, requestId: "card" };
  const answer = driven(e.record, e.clock).send("request.answer", { ...ids, answer: ALLOW });
  expect(answer.receipt).toMatchObject({ status: "refused", error: why });
  expect(e.turn(e.chat).id).toBe(turnId);
  expect(kinds(e.ok("request.skip", ids))).toEqual(["request.skipped"]);
});

it("#6496: an answer taken before the change that its run never got starts no run after it", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  e.ok("turn.request", card(turnId, "question"));
  const ids = { turnId, requestId: "card" };
  e.ok("request.answer", { ...ids, answer: ALLOW });
  e.ok("turn.end", { turnId, status: "finished" });
  e.change(turnId);
  expect(kinds(e.ok("request.forward", ids))).toEqual([]);
  expect(e.turn(e.chat).id).toBe(turnId);
});

it("#6496: a change while the run's bot is read starts no session", async () => {
  const e = world();
  const resolving = gate();
  const turnId = e.due();
  const { seen, worker } = running(e, [[]], { resolve: resolving.wait });
  await vi.waitFor(() => expect(resolving.waiting).toBe(true));
  const why = e.change(turnId);
  resolving.open();
  await worker.drain();
  expect(e.turn(e.chat)).toMatchObject({ id: turnId, ...failedWith(why) });
  expect(seen).toMatchObject({ opened: 0, given: 0 });
});

it("#6496: a change while the run's session opens gives it nothing, and closes that session", async () => {
  const e = world();
  const opening = gate();
  const turnId = e.due();
  const { seen, worker } = running(e, [[]], { open: opening.wait });
  await vi.waitFor(() => expect(opening.waiting).toBe(true));
  const why = e.change(turnId);
  opening.open();
  await worker.drain();
  expect(e.turn(e.chat)).toMatchObject({ id: turnId, ...failedWith(why) });
  await vi.waitFor(() => expect(seen).toMatchObject({ opened: 1, given: 0, closed: 1 }));
  expect(e.record.view((state) => state.turn(turnId))?.handed).toBe(false);
});

it("#6496: a change while the program takes its settings ends the run before its message goes", async () => {
  const e = world();
  const setting = gate();
  const turnId = e.due();
  const { seen, worker } = running(e, [[]], { set: setting.wait });
  await vi.waitFor(() => expect(setting.waiting).toBe(true));
  const why = e.change(turnId);
  expect(e.turn(e.chat)).toMatchObject({ id: turnId, ...failedWith(why) });
  setting.open();
  await worker.drain();
  expect(seen).toMatchObject({ given: 0, closed: 1 });
});

it("#6496: a Stop asked just before the change ends the run as stopped", async () => {
  const e = world();
  const setting = gate();
  const turnId = e.due();
  const { seen, worker } = running(e, [[]], { set: setting.wait });
  await vi.waitFor(() => expect(setting.waiting).toBe(true));
  // The change is found before the Stop has reached the run.
  e.ok("turn.stop", { turnId });
  e.change(turnId);
  expect(e.turn(e.chat)).toMatchObject({ id: turnId, status: "stopped", failureMessage: null });
  setting.open();
  await worker.drain();
  expect(seen.given).toBe(0);
});

it("#6496: a run already given its message goes on after the change", async () => {
  const e = world();
  const turnId = e.due();
  const { seen, worker } = running(e, [asking("Not sent.")], {});
  await vi.waitFor(() => expect(e.record.snapshot(e.chat).requests).toHaveLength(1));
  e.change(turnId);
  expect(e.turn(e.chat).status).toBe("running");
  e.ok("request.answer", { turnId, requestId: "card", answer: DECLINE });
  await worker.drain();
  expect(e.turn(e.chat).status).toBe("finished");
  expect(seen.answered).toMatchObject([{ answer: DECLINE }]);
});

it("#6496: a yes taken just before the change never reaches the program, and its run fails with the reason", async () => {
  const e = world();
  const turnId = e.due();
  const { seen, worker } = running(e, [asking("Sent.")], {});
  await vi.waitFor(() => expect(e.record.snapshot(e.chat).requests).toHaveLength(1));
  e.ok("request.answer", { turnId, requestId: "card", answer: ALLOW });
  const why = e.change(turnId);
  await worker.drain();
  expect(seen).toMatchObject({ answered: [], closed: 1 });
  const { turns, messages, requests } = e.record.snapshot(e.chat);
  expect(turns.at(-1)).toMatchObject({ id: turnId, ...failedWith(why) });
  expect(messages.some(({ text }) => text === "Sent.")).toBe(false);
  expect(requests.at(-1)?.status).not.toBe("open");
});

it("#6496: an email approved just before the change is kept as not sent", async () => {
  const e = world();
  const turnId = e.due();
  const mail = {
    ...{ state: "waiting", digest: "d1", from: "desk@example.com", to: ["ada@example.com"] },
    ...{ cc: [], bcc: [], subject: "Totals", body: "They add up." },
  };
  const ask = {
    ...{ type: "ask", id: "card", kind: "approval", prompt: "Send this email?" },
    options: [
      { id: "send", label: "Send" },
      { id: "decline", label: "Don't send" },
    ],
    action: { kind: "access", mail },
  } as unknown as ScriptStep;
  const { seen, worker } = running(e, [[ask]], {});
  await vi.waitFor(() => expect(e.record.snapshot(e.chat).requests).toHaveLength(1));
  const ids = { turnId, requestId: "card" };
  e.ok("request.answer", { ...ids, answer: { optionId: "send" }, digest: "d1" });
  const state = () => e.record.view((view) => view.request(turnId, "card"))?.action?.mail?.state;
  expect(state()).toBe("sending");
  const why = e.change(turnId);
  await worker.drain();
  expect(state()).toBe("not-sent");
  expect(seen.answered).toEqual([]);
  expect(e.turn(e.chat)).toMatchObject(failedWith(why));
});

it("#6496: a run a restart puts back fails with the reason when the chat changed meanwhile", async () => {
  const e = world();
  const opening = gate();
  const turnId = e.due();
  const first = running(e, [[]], { open: opening.wait });
  await vi.waitFor(() => expect(opening.waiting).toBe(true));
  const closed = first.runner.close();
  opening.open();
  await closed;
  e.record.close();
  const record = testRecord(e.path, { newId: randomUUID });
  expect(record.view((state) => state.turn(turnId))?.status).toBe("running");
  const why = e.change(turnId, record);
  const { seen, worker } = running({ record, clock: e.clock }, [[]], {});
  await worker.drain();
  expect(record.snapshot(e.chat).turns.at(-1)).toMatchObject({ id: turnId, ...failedWith(why) });
  expect([first.seen.given, seen.given, seen.opened]).toEqual([0, 0, 0]);
});

it.each(["answer", "reply"])(
  "#6496: a queued %s for a routine cannot restart its lead in a changed team",
  (kind) => {
    const e = world();
    const turnId = e.due();
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    if (kind === "answer") {
      e.ok("turn.request", card(turnId, "question"));
      e.ok("turn.end", { turnId, status: "finished" });
      e.ok("request.answer", { turnId, requestId: "card", answer: ALLOW });
    } else {
      const helper = e.asks(turnId, { replyBack: true });
      e.ok("turn.end", { turnId, status: "finished" });
      const id = e.turn(helper).id;
      e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
      e.ok("turn.message", { turnId: id, messageId: "sum", text: "It adds up.", whole: true });
      e.ok("turn.end", { turnId: id, status: "finished" });
    }
    const queued = e.turn(e.chat);
    expect(queued.status).toBe("queued");
    const reason = e.change(queued.id);
    e.ok("turn.begin", { turnId: queued.id, subscriptionId: "codex" });
    expect(e.turn(e.chat)).toMatchObject({ id: queued.id, ...failedWith(reason) });
  },
);

it("#6496: a question option called decline is still an answer, while skipping it stays available", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  e.ok("turn.request", card(turnId, "question"));
  const reason = e.change(turnId);
  const ids = { turnId, requestId: "card" };
  expect(
    driven(e.record, e.clock).send("request.answer", { ...ids, answer: DECLINE }).receipt.error,
  ).toBe(reason);
  expect(kinds(e.ok("request.skip", ids))).toEqual(["request.skipped"]);
});

it("#6496: purging a removed team routine cannot detach its queued turn from the original team", () => {
  const e = world();
  const turnId = e.due();
  e.ok("checkin.remove", { checkInId: e.checkInId });
  e.clock.advance(HOUR + 1);
  e.ok("checkin.purge", { checkInId: e.checkInId });
  const reason = e.change(turnId);
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  expect(e.turn(e.chat)).toMatchObject({ id: turnId, ...failedWith(reason) });
});

it.each(["routine kept", "routine purged", "personal message"])(
  "#6496: deleting the team chat blocks only its routine's queued helper retry after restart (%s)",
  (kind) => {
    const personal = kind === "personal message";
    const e = limited(personal);
    e.ok("turn.end", { turnId: e.turn(e.chat).id, status: "finished" });
    e.ok("turn.retry.schedule", { turnId: e.id });
    e.clock.advance(HOUR);
    e.ok("turn.retry", { turnId: e.id });
    const retry = e.turn(e.helper);
    expect(retry.status).toBe("queued");
    expect(retry.retryOf).toBe(e.id);
    expect(refusal(e.record, retry.id)).toBeUndefined();

    // Removing another team an hour later clears the original team's chat row.
    const other = e.make("botTeam.create", {
      name: "Other",
      leadBotId: "finch",
      route: "open",
      members: [member("finch", "Collect"), member("river", "Compare")],
    });
    e.ok("botTeam.remove", { teamId: e.teamId });
    if (kind === "routine purged") e.ok("checkin.remove", { checkInId: e.checkInId });
    e.clock.advance(HOUR + 1);
    e.ok("botTeam.remove", { teamId: other });
    if (kind === "routine purged") e.ok("checkin.purge", { checkInId: e.checkInId });
    expect(refusal(e.record, retry.id) !== undefined).toBe(!personal);
    e.ok("task.delete", { taskId: e.chat });
    e.record.close();

    const record = testRecord(e.path, { newId: randomUUID });
    const { turn, ok } = driven(record, e.clock);
    expect(record.view((state) => state.handoffOf(e.helper))).toBeUndefined();
    expect(refusal(record, retry.id) !== undefined).toBe(!personal);
    ok("turn.begin", { turnId: retry.id, subscriptionId: "codex" });
    expect(turn(e.helper).status).toBe(personal ? "running" : "failed");
    if (personal) return;
    expect(turn(e.helper).failureMessage).toBe(refusal(record, retry.id));

    ok("message.send", { taskId: e.helper, text: "A separate request." });
    ok("turn.begin", { turnId: turn(e.helper).id, subscriptionId: "codex" });
    expect(turn(e.helper).status).toBe("running");
  },
);

it.each(["events", "pruned", "personal", "personal pruned"])(
  "#6496: a helper whose chat was deleted before upgrade retries only personal work (%s)",
  (kind) => {
    const personal = kind.startsWith("personal");
    const e = limited(personal);
    e.ok("turn.end", { turnId: e.turn(e.chat).id, status: "finished" });
    e.ok("turn.retry.schedule", { turnId: e.id });
    e.clock.advance(HOUR);
    e.ok("turn.retry", { turnId: e.id });
    const retry = e.turn(e.helper);
    expect(retry.status).toBe("queued");
    e.ok("checkin.remove", { checkInId: e.checkInId });
    e.clock.advance(HOUR + 1);
    e.ok("checkin.purge", { checkInId: e.checkInId });
    e.ok("task.delete", { taskId: e.chat });
    // Older records did not keep the binding when the chat was deleted.
    e.db.prepare("DELETE FROM meta WHERE key = ?").run("detached-team:" + e.helper);
    if (kind.endsWith("pruned")) {
      e.clock.advance(48 * HOUR);
      e.record.prune(e.clock.now());
    }
    e.record.close();

    const record = testRecord(e.path, { newId: randomUUID });
    const { turn, ok } = driven(record, e.clock);
    expect(refusal(record, retry.id) !== undefined).toBe(!personal);
    ok("turn.begin", { turnId: retry.id, subscriptionId: "codex" });
    expect(turn(e.helper).status).toBe(personal ? "running" : "failed");
  },
);

it.each(["first run", "after a fresh run"])(
  "#6496: a bot routine changed to one task keeps its own destination (%s)",
  (when) => {
    const e = world(recordPath(), true);
    const checkInId = e.checkInId;
    const run = () => {
      e.ok("checkin.run", { checkInId });
      return e.record.view((state) => state.lastSentRun(checkInId))!;
    };
    const finish = (turnId: string) => {
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      expect(e.record.view((state) => state.turn(turnId)?.status)).toBe("running");
      e.ok("turn.end", { turnId, status: "finished" });
    };
    const prior = when === "first run" ? null : run();
    if (prior) finish(prior.turnId!);
    const before = e.record.view((state) => state.checkIn(checkInId))!;
    expect(before.taskId).toBe(null);
    e.ok("checkin.update", { checkInId, target: "one-task", ifChange: before.changeId });
    const first = run();
    expect(first.taskId === e.chat || first.taskId === prior?.taskId).toBe(false);
    finish(first.turnId!);
    const next = run();
    expect(next.taskId).toBe(first.taskId);
    e.ok("checkin.remove", { checkInId });
    e.clock.advance(HOUR + 1);
    e.ok("checkin.purge", { checkInId });
    e.record.close();
    const record = testRecord(e.path, { newId: randomUUID });
    expect(refusal(record, next.turnId!)).toBeUndefined();
    const { turn, ok } = driven(record, e.clock);
    ok("turn.begin", { turnId: next.turnId!, subscriptionId: "codex" });
    expect(turn(next.taskId!).status).toBe("running");
  },
);

it.each(["archive", "delete"])(
  "#6496: a routine switched from fresh tasks keeps its ordinary successors after %s",
  (action) => {
    const e = world(recordPath(), true);
    const { checkInId } = e;
    const run = (due = false) => {
      if (due) {
        const slot = e.record.view((state) => state.checkIn(checkInId)!.nextRunAt)!;
        e.clock.jump(slot);
        e.ok("checkin.fire", { checkInId, slot });
      } else e.ok("checkin.run", { checkInId });
      return e.record.view((state) => state.lastSentRun(checkInId))!;
    };
    const finish = (turnId: string) => {
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      expect(e.record.view((state) => state.turn(turnId)?.status)).toBe("running");
      e.ok("turn.end", { turnId, status: "finished" });
    };
    if (action === "delete") finish(run().turnId!);
    e.ok("checkin.update", { checkInId, target: "one-task", ifChange: checkInId });
    const first = run();
    finish(first.turnId!);
    const reused = run();
    expect(reused.taskId).toBe(first.taskId);
    finish(reused.turnId!);
    e.ok("task." + action, { taskId: first.taskId });
    const replacement = run(action === "archive");
    expect(replacement.taskId === first.taskId || replacement.taskId === e.chat).toBe(false);
    finish(replacement.turnId!);
    const due = run(true);
    expect(due.taskId).toBe(replacement.taskId);
    finish(due.turnId!);
    e.ok("task.archive", { taskId: replacement.taskId });
    const queued = run();
    expect(queued.taskId === replacement.taskId).toBe(false);
    e.ok("checkin.remove", { checkInId });
    e.clock.advance(HOUR + 1);
    e.ok("checkin.purge", { checkInId });
    e.record.close();
    const record = testRecord(e.path, { newId: randomUUID });
    expect(refusal(record, queued.turnId!)).toBeUndefined();
    expect(refusal(record, replacement.turnId!)).toBeUndefined();
    const { turn, ok } = driven(record, e.clock);
    ok("turn.begin", { turnId: queued.turnId!, subscriptionId: "codex" });
    expect(turn(queued.taskId!).status).toBe("running");
  },
);

/** The routine's next slot comes and is held; then its team is put back and it is turned on again. */
function heldThenBack(e: ReturnType<typeof world>, record = e.record) {
  const { ok } = driven(record, e.clock);
  const { checkInId, teamId } = e;
  const next = () => record.view((state) => state.checkIn(checkInId)!.nextRunAt!);
  const fire = () => {
    const slot = next();
    e.clock.jump(slot - e.clock.now());
    return ok("checkin.fire", { checkInId, slot });
  };
  fire();
  expect(record.view((state) => state.checkIn(checkInId))).toMatchObject({ enabled: false });
  return {
    fire,
    back: () => {
      const members = [member("finch", "Collect"), member("poppy", "Check totals")];
      ok("botTeam.update", { teamId, revision: 2, leadBotId: "finch", members });
      ok("checkin.enable", { checkInId });
    },
  };
}

it("#6496: a hold ends its helpers' waiting runs and retries for good, and leaves the person's message", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  const [first, second, timed, given] = [1, 2, 3, 4].map(() => e.asks(turnId, { replyBack: true }));
  const limit = e.turn(timed!).id;
  e.ok("turn.begin", { turnId: limit, subscriptionId: "codex" });
  const resetsAt = e.clock.now() + 3 * HOUR;
  e.ok("turn.end", { turnId: limit, status: "failed", failureKind: "usage-limit", resetsAt });
  e.ok("turn.retry.schedule", { turnId: limit });
  e.ok("turn.end", { turnId, status: "finished" });
  e.ok("message.send", { taskId: e.chat, text: "And the totals?" });
  const mine = e.turn(e.chat);
  // One of them begun, its message not yet given, and one that has its own.
  for (const taskId of [second!, given!])
    e.ok("turn.begin", { turnId: e.turn(taskId).id, subscriptionId: "codex" });
  e.ok("turn.hand", { turnId: e.turn(given!).id });
  const waiting = [first!, second!].map((taskId) => e.turn(taskId));
  expect(waiting.map(({ status }) => status)).toEqual(["queued", "running"]);

  const why = e.change(waiting[0]!.id);
  const { back } = heldThenBack(e);
  for (const { id, taskId } of waiting)
    expect(e.turn(taskId)).toMatchObject({ id, ...failedWith(why) });
  expect(e.record.view((state) => state.retryOf(limit))).toMatchObject({
    ...{ state: "cancelled", why: "not-runnable" },
  });
  expect(e.turn(e.chat)).toMatchObject({ id: mine.id, status: "queued" });
  expect(e.turn(given!).status).toBe("running");
  // Both ends are told in the chat, each in a place of its own.
  const places = e.record.snapshot(e.chat).messages.map(({ ordinal }) => ordinal);
  expect(new Set(places).size).toBe(places.length);

  // The team put back as it was, and the routine turned on again: none of them goes.
  back();
  for (const { id } of waiting)
    for (const kind of ["turn.begin", "turn.hand"])
      expect(kinds(e.ok(kind, { turnId: id, subscriptionId: "codex" }))).toEqual([]);
  e.clock.jump(resetsAt);
  expect(kinds(e.ok("turn.retry", { turnId: limit }))).toEqual([]);
  expect(e.turn(timed!).id).toBe(limit);
});

it("#6496: a run a restart puts back is over at the hold, and what the person sent into it still goes", async () => {
  const e = world();
  const opening = gate();
  // Shortly before its next slot, so its time limit hasn't passed when the team is back.
  e.clock.jump(0.9 * HOUR);
  const turnId = e.due();
  const folder = tempDir("team-guards-");
  const first = running(e, [[]], { open: opening.wait }, folder);
  await vi.waitFor(() => expect(opening.waiting).toBe(true));
  const said = e.make("message.send", { taskId: e.chat, text: "And the totals?" });
  const closed = first.runner.close();
  opening.open();
  await closed;
  e.record.close();
  const record = testRecord(e.path, { newId: randomUUID });
  const { ok } = driven(record, e.clock);
  ok("turns.recover", {});
  expect(
    record.view((state) => [state.turn(turnId)?.status, state.attempt(turnId)?.phase]),
  ).toEqual(["running", "queued"]);
  const why = e.change(turnId, record);
  const { fire, back } = heldThenBack(e, record);
  back();
  const done: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
  const { seen, worker } = running({ record, clock: e.clock }, [done, done], {}, folder);
  await worker.drain();
  const turns = () => record.snapshot(e.chat).turns;
  expect(turns().find(({ id }) => id === turnId)).toMatchObject(failedWith(why));
  // Only the person's own words were given.
  expect(seen.given).toBe(1);
  expect(turns().at(-1)).toMatchObject({ messageId: said, status: "finished" });
  fire();
  await worker.drain();
  expect(seen.given).toBe(2);
});

it("#6496: a run whose session still opens at the hold is given nothing once the team is back", async () => {
  const e = world();
  const opening = gate();
  const turnId = e.due();
  const done: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
  const { seen, worker } = running(e, [done], { open: opening.wait });
  await vi.waitFor(() => expect(opening.waiting).toBe(true));
  const why = e.change(turnId);
  const { fire, back } = heldThenBack(e);
  back();
  opening.open();
  await worker.drain();
  expect(e.turn(e.chat)).toMatchObject({ id: turnId, ...failedWith(why) });
  expect(seen.given).toBe(0);
  fire();
  await worker.drain();
  expect(seen.given).toBe(1);
  expect(e.turn(e.chat).status).toBe("finished");
});

it("#6496: words steered into a run that never got its message have a run of their own after the hold", () => {
  const e = world();
  const turnId = e.due();
  e.ok("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
  const messageId = e.make("message.send", { taskId: e.chat, text: "And the totals?" });
  const message = () => e.record.view((state) => state.message(messageId));
  expect(message()).toMatchObject({ status: "steered", turnId });
  const why = e.change(turnId);
  heldThenBack(e).back();
  expect(e.record.view((state) => state.turn(turnId))).toMatchObject(failedWith(why));
  // As the steer's own effect does once it finds the run over.
  e.ok("message.requeue", { messageId });
  const mine = e.turn(e.chat);
  expect(mine).toMatchObject({ messageId, status: "queued" });
  expect(kinds(e.ok("turn.begin", { turnId: mine.id, subscriptionId: "codex" }))).toContain(
    "turn.began",
  );
});
