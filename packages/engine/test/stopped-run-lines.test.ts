// The line a turn ends with where the person who wrote its message can send it again: a routine's or
// another bot's run says only what happened, as nobody has a message there. The same on another
// computer is in `remote-turns.test.ts`.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { folderChangedLine, ScriptedAgent, type TurnFailure } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";

const T0 = Date.UTC(2026, 11, 7, 9, 0);
const HOUR = 60 * 60_000;
const FOLDER = "This bot's folder changed. Send your message once more.";
/** What stops a run, its line for a person, and for a routine or another bot. */
const LINES: [string, TurnFailure | "settings", string, string][] = [
  [
    "folder changed",
    // As the Claude Code adapter says it.
    { kind: "other", folderChanged: true, message: folderChangedLine(true) },
    FOLDER,
    "This bot's folder changed.",
  ],
  [
    "model was refused",
    { kind: "model_refused", message: "No such model." },
    "The agent would not run this model or effort. Pick another one and send again.",
    "The agent would not run this model or effort. Pick another one.",
  ],
  [
    "settings kept changing",
    "settings",
    "This bot's settings changed before it could start. Try again.",
    "This bot's settings changed before it could start.",
  ],
];

/**
 * Two bots, June and Ada, whose program ends every turn with `failure`; "settings": their settings
 * change each time a turn of theirs is about to start.
 */
function engine(failure: TurnFailure | "settings") {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('june', 'June', 'null', 'claude', 'full', 0, 'ready'),
           ('ada', 'Ada', 'null', 'claude', 'full', 0, 'ready')`);
  onTestFinished(() => db.close());
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 4 }, () =>
      failure === "settings" ? [] : [{ type: "end", outcome: "failed", failure } as const],
    ),
  });
  const clock = { now: () => T0, after: () => () => {} };
  const runner = createTurnRunner({
    record,
    agents: new Map([["claude", agent]]),
    resolveBot: async (id) => {
      // What the bot may do: a person's message keeps all else as it was sent.
      if (failure === "settings")
        db.exec("UPDATE bots SET permissions = iif(permissions = 'full', 'ask', 'full')");
      return { folder: `/bots/${id}`, agent: "claude", instructions: "" };
    },
    live: new Live(),
    clock,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: T0 });
    expect(result.receipt.error).toBeNull();
    return result;
  };
  const taskId = String(commit("task.create", { botId: "june", title: "Plan" }).events[0]?.taskId);
  /** What the only turn of the task `made` started ended with. */
  const line = async (made: () => string) => {
    const id = made();
    await worker.drain();
    const { turns } = record.snapshot(id);
    expect(turns).toMatchObject([{ status: "failed" }]);
    return turns[0]!.failureMessage;
  };
  const start = (botId: string) => () =>
    String(
      commit("task.start", { botId, text: "Look into it.", startedBy: { botId: "june", taskId } })
        .events[0]?.taskId,
    );
  return {
    person: () =>
      line(() => {
        commit("message.send", { taskId, text: "Plan the day." });
        return taskId;
      }),
    routine: () =>
      line(() => {
        const schedule = { kind: "every", ms: HOUR, anchor: T0 + HOUR };
        const made = commit("checkin.create", {
          ...{ botId: "june", name: "Morning", text: "Plan the day.", schedule },
        });
        const { id } = made.events[0]?.payload.checkIn as { id: string };
        commit("checkin.run", { checkInId: id });
        return String(record.view((state) => state.lastSentRun(id))?.taskId);
      }),
    otherBot: () => line(start("ada")),
    ownTask: () => line(start("june")),
  };
}

describe.each(LINES)("a run stopped as its bot's %s", (_, failure, whole, short) => {
  it("#5675: asks the person who wrote its message to send it again", async () => {
    expect(await engine(failure).person()).toBe(whole);
  });

  it("#5675: says only what happened where a routine began it", async () => {
    expect(await engine(failure).routine()).toBe(short);
  });

  it("#5675: says only what happened where another bot, or the bot itself, began it", async () => {
    const e = engine(failure);
    expect(await e.otherBot()).toBe(short);
    expect(await e.ownTask()).toBe(short);
  });
});

it("#5675: a failure without the mark keeps the words it came with, a routine's too", async () => {
  expect(await engine({ kind: "other", message: FOLDER }).routine()).toBe(FOLDER);
});

it("#5648: a run its program was too old to go on with says which to update and where, whoever began it", async () => {
  const message = "Update Claude Code to use Ask before changes.";
  const e = engine({ kind: "other", tooOldToAsk: true, message });
  const line = "Update Claude Code on this computer to use Ask before changes.";
  for (const run of [e.person, e.routine, e.otherBot, e.ownTask]) expect(await run()).toBe(line);
});
