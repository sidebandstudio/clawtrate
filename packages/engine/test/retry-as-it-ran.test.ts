// A message sent again only as its failed run ran (`message.send`'s `asRun`): on that run's
// subscription and computer, or not at all. Each command is committed as the server, the runner or
// the worker commits it, so a bot can move at any moment of it. Names are made up.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { sendAgainId } from "@clawtrate/core";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import type { TurnRunnerOptions } from "../src/turns/runner.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const CHANGED =
  "This bot's setup changed since that run, so it wasn't tried again. Send your message again to run it now.";

/** Ada, on the subscription `plan`, with a chat whose message failed for want of its sign-in. */
function signedOut(on: "work" | "codex" | "there" = "work") {
  const path = recordPath();
  let record = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  ).run();
  let now = 1000;
  const commit = (kind: string, payload: Record<string, unknown>, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: ++now });
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const result = commit(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const folder = tempDir("as-it-ran-");
  const home = join(folder, "Work");
  mkdirSync(home);
  const work = String(
    ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
  );
  const plan = on === "work" ? work : "codex";
  if (plan === work) ok("bot.update", { botId: "ada", subscription: work });
  const there = { known: true, runs: true, connected: true, reported: true, ready: ["codex"] };
  /** As the server commits a move to another computer once it found it ready. */
  const relocate = () =>
    ok("bot.relocate", { botId: "ada", worksOn: "machine-1", subscription: "codex", there });
  const here = { ready: ["codex"] };
  const back = () =>
    ok("bot.relocate", { botId: "ada", worksOn: null, subscription: "codex", there: here });
  if (on === "there") relocate();
  const failed = () => {
    const taskId = String(ok("task.create", { botId: "ada" }).events[0]?.taskId);
    ok("message.send", { taskId, text: "Read the note" });
    const { id: turnId } = record.snapshot(taskId).turns[0]!;
    ok("turn.begin", { turnId, subscriptionId: plan });
    const why = { failureKind: "not-signed-in", failureMessage: "Not signed in." };
    ok("turn.end", { turnId, status: "failed", ...why });
    return { taskId, turnId };
  };
  const { taskId, turnId } = failed();
  const again = (more: Record<string, unknown> = {}) =>
    commit("message.send", { taskId, text: "Read the note", asRun: turnId, ...more });
  /** The task's last message sent again as any app does, which says nothing of where it may run. */
  const resend = (more: Record<string, unknown> = {}, attempt?: number) => {
    const { messageId } = record.snapshot(taskId).turns.at(-1)!;
    const payload = { taskId, text: "Read the note", ...more };
    return commit("message.send", payload, sendAgainId(messageId, attempt));
  };
  const counts = (of = taskId) => {
    const { messages, turns } = record.snapshot(of);
    return [messages.filter(({ role }) => role === "person").length, turns.length];
  };
  const kept = () => db.prepare("SELECT key FROM meta WHERE key LIKE 'held-turn:%'").all().length;
  const restart = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
  };
  /** Runs what waits, as the engine does; gives what the agent was started on, here or there. */
  const run = async () => {
    const agent = new ScriptedAgent({ turns: [[], [], []], capabilities: { canSteer: true } });
    const clock = manualClock();
    clock.advance(1_000_000);
    const runner = createTurnRunner({
      record,
      agents: new Map([["codex", agent]]),
      resolveBot: async () => {
        const subscription = record.view((state) => state.bot("ada"))!.subscription;
        const named = subscription === work && { home };
        return { folder, agent: "codex", instructions: "Be brief.", subscription, ...named };
      },
      live: new Live(),
      clock,
      // The other computer is linked, and runs the same agent.
      machines: {
        linked: () => true,
        dropped: () => false,
        cut: () => false,
        sendsFiles: () => false,
        adapter: () => agent,
        models: () => null,
      } as unknown as NonNullable<TurnRunnerOptions["machines"]>,
    });
    onTestFinished(() => runner.close());
    await record.startWorker({ handlers: runner.handlers, now: clock.now }).drain();
    return agent.started.map(({ text }) => text);
  };
  const last = () => record.snapshot(taskId).turns.at(-1)!;
  return {
    ...{
      work,
      taskId,
      turnId,
      commit,
      ok,
      failed,
      again,
      resend,
      relocate,
      back,
      counts,
      kept,
      restart,
      run,
      last,
    },
  };
}

it.each(["work", "codex", "there"] as const)(
  "#7964: a retry without a destination from %s stops after a move, even from an older app",
  (on) => {
    const e = signedOut(on);
    const again = e.last().messageId;
    if (on === "work") e.ok("bot.update", { botId: "ada", subscription: "codex" });
    else if (on === "there") e.back();
    else e.relocate();
    e.restart();
    const copy = { taskId: e.taskId, text: "Read the note", again };
    for (const result of [
      e.resend({}, 1),
      e.resend({ pastWeekLimit: true }),
      e.commit("message.send", copy),
    ]) {
      expect(result.receipt.status).toBe("refused");
      expect(result.receipt.refusedFor).toBe(e.taskId);
      expect(result.receipt.error).toBe(
        "This bot has moved to another plan or computer since. Send your message and files again as a new message.",
      );
      expect(result.events).toEqual([]);
    }
    expect(e.counts()).toEqual([1, 1]);
    const worksOn = on === "codex" ? "machine-1" : null;
    e.ok("message.send", { ...copy, retryOn: { subscription: "codex", worksOn } });
    expect(e.counts()).toEqual([2, 2]);
  },
);

it.each(["work", "codex", "there"] as const)(
  "#7964: an older app can still retry on the same plan and computer from %s",
  (on) => {
    const e = signedOut(on);
    expect(e.resend({}, 1).receipt.status).toBe("accepted");
    expect(e.counts()).toEqual([2, 2]);
    expect(e.kept()).toBe(0);
  },
);

it.each([true, false])(
  "#7964: after a usage limit Try again can change plans on the same computer only (names the message: %s)",
  (namesMessage) => {
    const e = signedOut("codex");
    e.ok("message.send", { taskId: e.taskId, text: "Read the note" });
    const { id: turnId, messageId } = e.last();
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId });
    e.ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "Limit reached.",
      resetsAt: 10_000,
    });
    const copy = namesMessage ? { again: messageId } : {};
    e.relocate();
    const stopped = e.resend(copy, 1);
    expect(stopped.receipt.status).toBe("refused");
    expect(stopped.events).toEqual([]);
    expect(e.counts()).toEqual([2, 2]);
    e.back();
    e.ok("bot.update", { botId: "ada", subscription: e.work });
    expect(e.resend(copy, 2).receipt.status).toBe("accepted");
    expect(e.counts()).toEqual([3, 3]);
  },
);

it("#7964: a failed message and its file stay together when the bot moves to another plan", () => {
  const e = signedOut();
  const { taskId } = e;
  const put = e.ok("file.put", {
    taskId,
    name: "note.txt",
    type: "text/plain",
    size: 1,
    hash: "a".repeat(64),
  });
  const files = [(put.events[0]!.payload.file as { id: string }).id];
  e.ok("message.send", { taskId, text: "Read the note", files });
  const { id: turnId, messageId: again } = e.last();
  e.ok("turn.begin", { turnId, subscriptionId: e.work });
  e.ok("turn.end", { turnId, status: "failed", failureKind: "other", failureMessage: "Failed." });
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(e.resend({ files }).receipt.status).toBe("refused");
  expect(e.resend({ files, again }).receipt.status).toBe("refused");
  expect(e.counts()).toEqual([2, 2]);
  const retryOn = { subscription: "codex", worksOn: null };
  expect(e.resend({ files, again, retryOn }).receipt.status).toBe("accepted");
  expect(e.counts()).toEqual([3, 3]);
});

it("#7395: a retry that names another plan or computer than its bot's is refused, also past a limit", () => {
  const e = signedOut();
  const retryOn = { subscription: "codex", worksOn: null };
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  e.relocate();
  expect(e.resend({ retryOn, pastWeekLimit: true }).receipt.status).toBe("refused");
  e.back();
  e.ok("bot.update", { botId: "ada", subscription: e.work });
  expect(e.resend({ retryOn }, 1).receipt.status).toBe("refused");
  for (const target of [null, {}, { subscription: e.work }, { worksOn: null }])
    expect(
      e.commit("message.send", { taskId: e.taskId, text: "Read the note", retryOn: target }).receipt
        .status,
    ).toBe("refused");
  expect(e.counts()).toEqual([1, 1]);
});

it("#7395: an accepted retry runs only on the plan and computer it names, also after a restart", async () => {
  const e = signedOut();
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(e.resend({ retryOn: { subscription: "codex", worksOn: null } }).receipt.status).toBe(
    "accepted",
  );
  e.relocate();
  e.restart();
  expect(await e.run()).toEqual([]);
  expect(e.last()).toMatchObject({ status: "failed", failureMessage: CHANGED });
  const { receipt, events } = e.resend({
    retryOn: { subscription: "codex", worksOn: "machine-1" },
  });
  expect([receipt.status, receipt.error, events]).toEqual(["refused", CHANGED, []]);
  expect(e.counts()).toEqual([2, 2]);
});

it("#7395: a retry runs once on the plan it names", async () => {
  const e = signedOut();
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(e.resend({ retryOn: { subscription: "codex", worksOn: null } }).receipt.status).toBe(
    "accepted",
  );
  expect(await e.run()).toEqual(["Read the note"]);
  expect(e.last()).toMatchObject({ status: "finished", subscriptionId: "codex" });
});

it("#6507: a run tried again as it ran makes one message and one turn, which runs once on its plan", async () => {
  const e = signedOut();
  expect(e.again().receipt.status).toBe("accepted");
  expect(e.counts()).toEqual([2, 2]);
  expect(e.last().status).toBe("queued");
  expect(await e.run()).toEqual(["Read the note"]);
  expect(e.last()).toMatchObject({ status: "finished", subscriptionId: e.work });
  expect(e.kept()).toBe(0);
});

it.each(["work", "codex"] as const)(
  "#6507: once its bot works on another computer, a run on %s tried again makes no message and no turn, and the refusal names no computer",
  async (plan) => {
    const e = signedOut(plan);
    e.relocate();
    for (const more of [{}, { pastWeekLimit: true }, { queue: true }]) {
      const { receipt, events } = e.again(more);
      expect([receipt.status, receipt.error, events]).toEqual(["refused", CHANGED, []]);
    }
    expect(e.counts()).toEqual([1, 1]);
    expect(await e.run()).toEqual([]);
  },
);

it("#6507: on another plan, as another chat's run, or as one that didn't fail or isn't there, nothing is sent", () => {
  const e = signedOut();
  const other = e.failed();
  expect(e.again({ asRun: other.turnId }).receipt.error).toBe(CHANGED);
  for (const asRun of ["gone", 7, null]) expect(e.again({ asRun }).receipt.error).toBe(CHANGED);
  const going = String(
    e.ok("message.send", { taskId: other.taskId, text: "Go on" }).events[0]?.payload.startsTurn,
  );
  const asGoing = { taskId: other.taskId, asRun: going };
  expect(e.again(asGoing).receipt.error).toBe(CHANGED);
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(e.again().receipt.error).toBe(CHANGED);
  expect(e.counts()).toEqual([1, 1]);
  expect(e.counts(other.taskId)).toEqual([2, 2]);
});

it("#6507: beside a run that takes messages, it waits for a turn of its own and Send now can't put it in that run", () => {
  const e = signedOut();
  e.ok("message.send", { taskId: e.taskId, text: "Something else" });
  e.ok("turn.begin", { turnId: e.last().id, subscriptionId: e.work, canSteer: true });
  const sent = e.again();
  const { messageId, status } = sent.events.find(({ kind }) => kind === "message.sent")!.payload;
  expect(status).toBeUndefined();
  expect(e.last()).toMatchObject({ status: "queued", messageId });
  expect(e.commit("queued.send-now", { messageId }).receipt.error).toBe(
    "The running turn can't take a message now. This one waits for it.",
  );
  // Taken away, or its chat deleted, nothing of the hold is left.
  e.ok("queued.cancel", { messageId });
  expect(e.kept()).toBe(0);
  e.again();
  expect(e.kept()).toBe(1);
  e.ok("task.delete", { taskId: e.taskId });
  expect(e.kept()).toBe(0);
});

it.each([
  ["while it waits", false, "relocate"],
  ["while it waits, on another plan here", false, "plan"],
  ["after it was put back to wait", true, "relocate"],
  ["after it was put back to wait, on another plan here", true, "plan"],
] as const)(
  "#6507: a bot moved %s starts nothing, and the message says why",
  async (_, putBack, how) => {
    const e = signedOut();
    expect(e.again().receipt.status).toBe("accepted");
    if (putBack) {
      e.ok("turn.begin", { turnId: e.last().id, subscriptionId: e.work });
      e.ok("turn.requeue", { turnId: e.last().id });
      expect(e.last().status).toBe("queued");
    }
    if (how === "relocate") e.relocate();
    else e.ok("bot.update", { botId: "ada", subscription: "codex" });
    e.restart();
    expect(await e.run()).toEqual([]);
    expect(e.last()).toMatchObject({ status: "failed", failureMessage: CHANGED });
    expect(e.counts()).toEqual([2, 2]);
    // Still held, for when it is itself sent again.
    expect(e.kept()).toBe(1);
  },
);

it("#6507: any other message still runs on what its bot runs on as it starts, also once put back", async () => {
  const e = signedOut();
  e.ok("message.send", { taskId: e.taskId, text: "Read the note" });
  e.ok("turn.begin", { turnId: e.last().id, subscriptionId: e.work });
  e.ok("turn.requeue", { turnId: e.last().id });
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(await e.run()).toEqual(["Read the note"]);
  expect(e.last()).toMatchObject({ status: "finished", subscriptionId: "codex" });
});

it("#6507: a default's run tried again starts nothing once its bot is on another computer's default, of the same name", async () => {
  const e = signedOut("codex");
  expect(e.again().receipt.status).toBe("accepted");
  e.relocate();
  expect(await e.run()).toEqual([]);
  expect(e.last()).toMatchObject({ status: "failed", failureMessage: CHANGED });
  expect(e.counts()).toEqual([2, 2]);
  expect(e.kept()).toBe(1);
});

it.each([
  ["runs once there while its bot stays", false],
  ["starts nothing once its bot is back here", true],
] as const)("#6507: a run on another computer tried again %s", async (_, moved) => {
  const e = signedOut("there");
  expect(e.again().receipt.status).toBe("accepted");
  if (moved) e.back();
  expect(await e.run()).toEqual(moved ? [] : ["Read the note"]);
  expect(e.last()).toMatchObject({
    worksOn: "machine-1",
    ...(moved ? { status: "failed", failureMessage: CHANGED } : { status: "finished" }),
  });
  expect(e.counts()).toEqual([2, 2]);
  expect(e.kept()).toBe(moved ? 1 : 0);
  if (moved) expect(e.again().receipt.error).toBe(CHANGED);
});

it("#6697: a retry refused as it started is held when it is itself sent again, whoever sends it, past the weekly limit and over a restart", async () => {
  const e = signedOut("codex");
  e.again();
  e.relocate();
  expect(await e.run()).toEqual([]);
  e.restart();
  const asRun = e.last().id;
  for (const more of [{}, { pastWeekLimit: true }, { asRun }, { asRun, pastWeekLimit: true }]) {
    const { receipt, events } = e.resend(more);
    expect([receipt.status, receipt.error, events]).toEqual(["refused", CHANGED, []]);
  }
  expect(e.counts()).toEqual([2, 2]);
  // Back where that run was, it goes once, held there again.
  e.back();
  expect(e.resend({}, 1).receipt.status).toBe("accepted");
  expect(e.kept()).toBe(2);
  expect(await e.run()).toEqual(["Read the note"]);
  expect(e.last().status).toBe("finished");
  expect(e.kept()).toBe(1);
});

it("#6697: a retry stopped before its agent had it is held when it is sent again", async () => {
  const e = signedOut();
  e.again();
  const { id: turnId } = e.last();
  e.ok("turn.begin", { turnId, subscriptionId: e.work });
  e.ok("turn.stop", { turnId });
  e.ok("turn.end", { turnId, status: "stopped" });
  expect(e.last()).toMatchObject({ status: "stopped", handed: false });
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(e.resend().receipt.error).toBe(CHANGED);
  e.ok("bot.update", { botId: "ada", subscription: e.work });
  expect(e.resend().receipt.status).toBe("accepted");
});

it("#6697: a retry its agent had can go to a named new plan, and fresh messages still go", async () => {
  const e = signedOut();
  const other = e.failed();
  e.again();
  const { id: turnId } = e.last();
  e.ok("turn.begin", { turnId, subscriptionId: e.work });
  e.ok("turn.hand", { turnId });
  e.ok("turn.end", { turnId, status: "failed", failureKind: "other", failureMessage: "It broke." });
  expect(e.kept()).toBe(0);
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  expect(e.resend().receipt.status).toBe("refused");
  expect(e.resend({ retryOn: { subscription: "codex", worksOn: null } }).receipt.status).toBe(
    "accepted",
  );
  expect(e.kept()).toBe(1);
  e.ok("message.send", { taskId: e.taskId, text: "Read the note" });
  e.ok("message.send", { taskId: other.taskId, text: "Read the note" });
});

it("#6697: a held run whose message is removed leaves nothing of its hold", async () => {
  const e = signedOut();
  e.again();
  e.ok("bot.update", { botId: "ada", subscription: "codex" });
  await e.run();
  expect(e.kept()).toBe(1);
  e.ok("message.delete", { messageId: e.last().messageId });
  expect(e.kept()).toBe(0);
});
