// The person's own message, stopped by a used-up plan, sent again as a new one at the reset because
// they pressed for it (`message.at-reset`): against the engine's record alone, each command
// committed as the person, the runner or the worker commits it.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { Effect, EngineRecord } from "../src/index.ts";
import type { From } from "../src/turns/speaker.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import type { Payload } from "../src/wire/frames.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";

const RESET = 50_000;
const GRACE = 10 * 60_000;
const ME: From = { allowed: "owner", owner: true };
const NOOR: From = { allowed: "manage", owner: false, person: "noor" };

function engine() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["ada", "bo"])
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(id, id);
  let now = 1000;
  const commit = (kind: string, payload: Payload, at = ++now, from?: From) =>
    record.commit({ id: randomUUID(), kind, payload, at, ...(from && { from }) });
  const ok = (...given: Parameters<typeof commit>) => {
    const result = commit(...given);
    expect(result.receipt.status, `${given[0]}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  /** The turn a message started runs, and stops on a usage limit that resets at `resetsAt`. */
  const stops = (messageId: string, resetsAt: number | null = RESET, at?: number) => {
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    ok("turn.begin", { turnId, subscriptionId: "codex" }, at);
    const failure = { failureKind: "usage-limit", failureMessage: "Used up.", resetsAt };
    ok("turn.end", { turnId, status: "failed", ...failure }, at);
    return turnId;
  };
  /** A chat whose one message, sent with `more`, stopped on a usage limit. */
  const stopped = (more: Payload = {}, from = ME, resetsAt: number | null = RESET) => {
    const taskId = String(ok("task.create", { botId: "ada" }, undefined, from).events[0]?.taskId);
    const payload = { taskId, text: "Read the note", ...more };
    const messageId = ok("message.send", payload, undefined, from).receipt.made[0]!;
    return { taskId, messageId, turnId: stops(messageId, resetsAt) };
  };
  type Stopped = { taskId: string; turnId: string };
  const press = ({ taskId, turnId }: Stopped, from = ME) =>
    commit("message.at-reset", { taskId, turnId }, undefined, from).receipt;
  /** What the worker does with the effect once its time has come, at `at`. */
  const fire = async ({ turnId }: Stopped, at = RESET) => {
    const effect = { payload: { turnId } } as unknown as Effect;
    const report = await retryEffectHandlers(record)["message.at-reset"]!(effect);
    return report && ok(report.kind, report.payload, at);
  };
  return {
    ...{ db, commit, ok, stops, stopped, press, fire },
    record: () => record,
    retry: ({ taskId, turnId }: Stopped) =>
      record.snapshot(taskId).turns.find((turn) => turn.id === turnId)?.retry,
    messages: ({ taskId }: Stopped) => record.snapshot(taskId).messages,
    turns: ({ taskId }: Stopped) => record.snapshot(taskId).turns,
    /** What the list says of the chat: its status, and whether its message waits for the reset. */
    row: ({ taskId }: Stopped) => {
      const task = record.shell(2000).tasks.find(({ id }) => id === taskId);
      return task && [task.status, task.waitsForReset];
    },
    restart: () => {
      record.close();
      record = testRecord(path, { newId: randomUUID });
    },
  };
}

describe("#5276: a message sent again when the plan resets", () => {
  it("#5968: a switch without a usable model leaves the bot, chat, files and scheduled message alone", async () => {
    const e = engine();
    const chat = e.stopped();
    const { taskId } = chat;
    e.ok("task.model.set", { taskId, model: "garden", effort: "high" });
    expect(e.press(chat).error).toBeNull();
    const bot = () => e.record().view((state) => state.bot("ada"));
    const effects = () => e.db.prepare("SELECT * FROM effects").all();
    const before = { bot: bot(), chat: e.record().snapshot(taskId), effects: effects() };
    for (const patch of [
      {},
      { model: null },
      { model: "garden" },
      { model: "/small" },
      { model: "garden/" },
    ]) {
      const move = e.commit("bot.update", { botId: "ada", agent: "opencode", ...patch });
      expect(move.receipt.error).toBe(
        "OpenCode needs a model before ada can switch. Try again once its models have loaded.",
      );
      expect(move.events).toEqual([]);
      expect({ bot: bot(), chat: e.record().snapshot(taskId), effects: effects() }).toEqual(before);
    }
    expect(e.retry(chat)?.state).toBe("scheduled");
    await e.fire(chat);
    expect(e.turns(chat).at(-1)?.status).toBe("queued");
  });

  it("#5918: switching subscriptions stops a scheduled reset even after restarting and switching back", async () => {
    for (const same of [false, true]) {
      const e = engine();
      const chat = e.stopped();
      const side = same
        ? e.ok("subscription.add", {
            agent: "codex",
            name: "Side",
            home: realpathSync(tempDir("side-")),
          }).receipt.made[0]
        : "claude";
      const move = { botId: "ada", subscription: side, ...(same ? {} : { agent: "claude" }) };
      const shown = (tasksAtReset: number) => ({
        agent: "codex",
        subscription: "codex",
        tasksAtReset,
      });
      expect(e.press(chat).error).toBeNull();
      const count = () =>
        e
          .record()
          .shell()
          .bots.find((bot) => bot.id === "ada")!.tasksAtReset;
      expect(count()).toBe(1);
      expect(e.commit("bot.update", { ...move, runsOnWas: shown(0) }).receipt.error).toBe(
        "This changed while you were choosing. Choose again.",
      );
      expect(e.retry(chat)?.state).toBe("scheduled");
      const moved = e.ok("bot.update", { ...move, runsOnWas: shown(1) });
      expect(moved.events.map((event) => event.kind)).toContain(
        same ? "bot.subscribed" : "bot.set",
      );
      expect(e.retry(chat)).toMatchObject({ state: "cancelled", why: "moved" });
      expect(count()).toBe(0);
      expect(e.press(chat).status).toBe("refused");
      e.restart();
      e.ok("bot.update", { botId: "ada", agent: "codex", subscription: "codex" });
      await e.fire(chat);
      await e.fire(chat);
      expect(e.messages(chat).map((message) => message.id)).toEqual([chat.messageId]);
      expect(e.retry(chat)?.state).toBe("cancelled");
    }
  });

  it("#5918: a reset copy already sent runs once where it begins", async () => {
    for (const started of [false, true]) {
      const e = engine();
      const chat = e.stopped();
      expect(e.press(chat).error).toBeNull();
      await e.fire(chat);
      const copy = e.turns(chat)[1]!;
      expect(copy).not.toHaveProperty("retryOf");
      expect(copy.messageId).not.toBe(chat.messageId);
      expect(
        e
          .record()
          .shell()
          .bots.find((bot) => bot.id === "ada")!.tasksAtReset,
      ).toBe(0);
      if (started) e.ok("turn.begin", { turnId: copy.id, subscriptionId: "codex" });
      e.ok("bot.update", { botId: "ada", agent: "claude" });
      if (!started) e.ok("turn.begin", { turnId: copy.id, subscriptionId: "claude" });
      await e.fire(chat);
      expect(e.messages(chat).map((message) => message.id)).toEqual([
        chat.messageId,
        copy.messageId,
      ]);
      expect(e.turns(chat)).toMatchObject([
        { id: chat.turnId, status: "failed" },
        { id: copy.id, status: "running", subscriptionId: started ? "codex" : "claude" },
      ]);
    }
  });

  it("#5918: a failure on the last chat rolls back the switch, every choice and the scheduled retry", () => {
    const e = engine();
    const chats = [e.stopped(), e.stopped()];
    for (const { taskId } of chats)
      e.ok("task.model.set", { taskId, model: "small", effort: "high" });
    expect(e.press(chats[0]!).error).toBeNull();
    const saved = () => ({
      bot: e.record().view((state) => state.bot("ada")),
      tasks: chats.map(({ taskId }) => e.record().snapshot(taskId)),
      effects: e.db.prepare("SELECT * FROM effects").all(),
    });
    const before = saved();
    e.db.exec(`CREATE TRIGGER fail_last BEFORE UPDATE OF model ON tasks
      WHEN NEW.model IS NULL AND NEW.id = (SELECT MAX(id) FROM tasks WHERE bot_id = 'ada')
      BEGIN SELECT RAISE(ABORT, 'last chat failed'); END`);
    const seen: string[] = [];
    const stop = e.record().subscribe((event) => seen.push(event.kind));
    expect(() => e.commit("bot.update", { botId: "ada", agent: "claude" })).toThrow(
      "last chat failed",
    );
    stop();
    expect(seen).toEqual([]);
    expect(saved()).toEqual(before);
    expect(e.retry(chats[0]!)?.state).toBe("scheduled");
  });

  it("#5276: goes once, as a new message of the person's with a turn of its own", async () => {
    const e = engine();
    const chat = e.stopped();
    expect(e.press(chat).error).toBeNull();
    expect(e.press(chat).error).toBeNull();
    expect(e.retry(chat)).toMatchObject({ at: RESET, state: "scheduled" });
    const held = e.db.prepare("SELECT available_at AS at FROM effects WHERE kind = ?");
    expect(held.all("message.at-reset")).toEqual([{ at: RESET }]);
    // It outlives a restart.
    e.restart();
    await e.fire(chat);
    expect(await e.fire(chat)).toBeUndefined();
    const [first, again, ...more] = e.messages(chat);
    expect(more).toEqual([]);
    expect(again).toMatchObject({ role: "person", text: "Read the note", createdAt: RESET });
    const [failed, turn] = e.turns(chat);
    expect(turn).toMatchObject({ messageId: again!.id, status: "queued" });
    expect(turn).not.toHaveProperty("retryOf");
    expect(failed).toMatchObject({ messageId: first!.id, status: "failed" });
    expect(e.retry(chat)).toEqual({ at: RESET, subscriptionId: "codex", state: "queued" });
    // The person's own words, as the first ones were, but with no more right than a carried message.
    const spoke = (id: string) => e.record().view((state) => state.speakerOf(id));
    expect(e.record().view((state) => state.sentByClient(again!.id))).toBe(true);
    expect(spoke(again!.id)).toMatchObject({ person: spoke(first!.id).person, allowed: "manage" });
  });

  it("#5276: takes its files, quotes, links and the reply it belonged to along", async () => {
    const e = engine();
    const linked = String(e.ok("task.create", { botId: "bo", title: "Tide" }).events[0]?.taskId);
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    const asked = e.ok("message.send", { taskId, text: "Hello" }).receipt.made[0]!;
    const turnId = e.record().view((state) => state.turnOfMessage(asked))!.id;
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.message", { turnId, messageId: "answer", text: "Which note?", whole: true });
    e.ok("turn.end", { turnId, status: "finished" });
    e.db
      .prepare(
        `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
         VALUES ('note', ?, NULL, 'note.txt', 'text/plain', 1, 'example', 1)`,
      )
      .run(taskId);
    const quotes = [{ messageId: "answer", at: 0, text: "Which", comment: "This one." }];
    const more = { files: ["note"], links: [linked], replyTo: "answer", quotes };
    const sent = e.ok("message.send", { taskId, text: "Read it", ...more }).receipt.made[0]!;
    const chat = { taskId, turnId: e.stops(sent) };
    expect(e.press(chat).error).toBeNull();
    await e.fire(chat);
    const [first, again] = e.messages(chat).slice(-2);
    expect(first!.id).toBe(sent);
    expect(again).toMatchObject({
      text: "Read it",
      files: [{ name: "note.txt", type: "text/plain", size: 1 }],
      links: [{ taskId: linked }],
      replyTo: { messageId: "answer" },
      quotes: first!.quotes,
    });
    // A copy of its own: deleting either message leaves the other its file.
    expect(again!.files[0]!.id).not.toBe("note");
  });

  it.each([
    [
      "the person writes first",
      "message",
      (e, chat) => e.ok("message.send", { taskId: chat.taskId, text: "Never mind" }),
    ],
    [
      "they cancel it",
      "cancelled",
      (e, chat) => e.ok("turn.retry.cancel", { turnId: chat.turnId }),
    ],
    [
      "its bot moves to another plan",
      "moved",
      (e) => e.ok("bot.update", { botId: "ada", subscription: "claude", agent: "claude" }),
    ],
  ] as [
    string,
    string,
    (e: ReturnType<typeof engine>, chat: { taskId: string; turnId: string }) => void,
  ][])("#5276: ends by itself once %s", async (_, why, change) => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    change(e, chat);
    const before = e.messages(chat).length;
    expect(await e.fire(chat)).toBeUndefined();
    expect(e.retry(chat)).toMatchObject({ state: "cancelled", why });
    expect(e.messages(chat)).toHaveLength(before);
  });

  it("#5276: can be asked for again after Cancel, and still goes once", async () => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    e.ok("turn.retry.cancel", { turnId: chat.turnId });
    expect(e.press(chat).error).toBeNull();
    expect(e.retry(chat)).toEqual({ at: RESET, subscriptionId: "codex", state: "scheduled" });
    await e.fire(chat);
    expect(await e.fire(chat)).toBeUndefined();
    expect(e.messages(chat)).toHaveLength(2);
    expect(e.press(chat).error).toBe("That turn was tried again already.");
  });

  it.each<[string, string, (chat: { taskId: string }) => Payload]>([
    ["chat is archived", "task.archive", ({ taskId }) => ({ taskId })],
    ["chat is deleted", "task.delete", ({ taskId }) => ({ taskId })],
    ["bot is removed", "bot.remove", () => ({ botId: "ada" })],
  ])("#5276: says nothing at the reset once its %s", async (_, kind, payload) => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    e.ok(kind, payload(chat));
    // The worker moved its folder.
    if (kind === "bot.remove") e.ok("bot.settle", { botId: "ada", work: "remove", ok: true });
    const sent = () =>
      e.db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'message.sent'").get();
    const before = sent();
    await e.fire(chat);
    expect(sent()).toEqual(before);
    expect(e.record().view((state) => state.pendingRetries({ taskId: chat.taskId }))).toEqual([]);
  });

  it("#5276: of two stopped messages in a chat, only the last can wait", async () => {
    const e = engine();
    const first = e.stopped();
    e.press(first);
    const again = { taskId: first.taskId, text: "And the other one" };
    const second = { ...first, turnId: e.stops(e.ok("message.send", again).receipt.made[0]!) };
    expect(e.press(first).error).not.toBeNull();
    expect(e.press(second).error).toBeNull();
    await e.fire(first);
    await e.fire(second);
    expect(e.messages(second).map(({ text }) => text)).toEqual([
      "Read the note",
      "And the other one",
      "And the other one",
    ]);
  });

  it("#5276: the message and the note of it are one write, so a restart sends no second one", async () => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    const events = (await e.fire(chat))!.events;
    expect(events.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(["turn.retry.queued", "message.sent"]),
    );
    // The worker had not noted that it was done, and asks again.
    e.restart();
    expect(e.ok("message.at-reset.send", { turnId: chat.turnId }, RESET + 1).events).toEqual([]);
    expect(e.messages(chat)).toHaveLength(2);
  });

  it("#5276: is not sent later when the engine wasn't running at the reset", async () => {
    const e = engine();
    const [late, missed] = [e.stopped(), e.stopped()];
    e.press(late);
    e.press(missed);
    e.restart();
    await e.fire(late, RESET + GRACE);
    await e.fire(missed, RESET + GRACE + 1);
    expect([e.messages(late).length, e.retry(late)?.state]).toEqual([2, "queued"]);
    expect(e.messages(missed)).toHaveLength(1);
    expect(e.retry(missed)).toMatchObject({ state: "cancelled", why: "missed" });
    // Nothing waits there any more, and it never comes back.
    expect(e.record().view((state) => state.pendingRetries({ taskId: missed.taskId }))).toEqual([]);
    e.restart();
    expect(await e.fire(missed, RESET)).toBeUndefined();
  });

  it("#5276: is tried once: used up again, it waits for another press", async () => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    await e.fire(chat);
    const again = e.messages(chat).at(-1)!;
    const turnId = e.stops(again.id, 2 * RESET, RESET + 1);
    expect(e.turns(chat).map((turn) => turn.retry?.state)).toEqual(["queued", undefined]);
    expect(e.db.prepare("SELECT count(*) AS n FROM retries").get()).toEqual({ n: 1 });
    expect(e.press({ taskId: chat.taskId, turnId }).error).toBeNull();
  });

  it("#5276: is refused with no reset to come, for a routine's message, and from another chat", () => {
    const e = engine();
    expect(e.press(e.stopped({}, ME, null)).error).toBe("That limit has no reset still to come.");
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Tide", text: "Look", target: "new-task", schedule };
    const checkInId = e.ok("checkin.create", routine).receipt.made[0]!;
    const run = e
      .ok("checkin.run", { checkInId })
      .events.find((event) => event.kind === "message.sent")!;
    const taskId = String(run.taskId);
    const turnId = e.stops(String(run.payload.messageId));
    expect(e.press({ taskId, turnId }).error).toBe("Only your own message is tried again.");
    expect(e.press({ taskId, turnId: e.stopped().turnId }).error).toBe("That turn does not exist.");
  });

  it("#5276: with a team, only the one who wrote the message can have it sent again", () => {
    const e = engine();
    addPerson(e.db, "noor", "owner");
    const mine = e.stopped();
    expect(e.press(mine, NOOR).error).toBe("Only your own message is tried again.");
    expect(e.press(mine).error).toBeNull();
    const theirs = e.stopped({}, NOOR);
    expect(e.press(theirs).error).toBe("Only your own message is tried again.");
    expect(e.press(theirs, NOOR).error).toBeNull();
  });
});

describe("#5612: the list says that a chat's message waits for the reset", () => {
  const FAILED = ["failed", undefined];
  const WAITS = ["failed", true];
  type Engine = ReturnType<typeof engine>;
  type Chat = ReturnType<Engine["stopped"]>;

  it("#5612: from the press until it goes, also after a restart, and not when used up again", async () => {
    const e = engine();
    const [chat, other] = [e.stopped(), e.stopped()];
    expect(e.row(chat)).toEqual(FAILED);
    e.press(chat);
    expect(e.row(chat)).toEqual(WAITS);
    expect(e.row(other)).toEqual(FAILED);
    e.restart();
    expect(e.row(chat)).toEqual(WAITS);
    await e.fire(chat);
    expect(e.row(chat)).toEqual(["queued", undefined]);
    const again = e.messages(chat).at(-1)!;
    const turnId = e.stops(again.id, 2 * RESET, RESET + 1);
    expect(e.row(chat)).toEqual(FAILED);
    e.press({ taskId: chat.taskId, turnId });
    expect(e.row(chat)).toEqual(WAITS);
  });

  it("#5612: also while the same turn waits to be tried again", () => {
    const e = engine();
    const chat = e.stopped();
    e.ok("turn.retry.schedule", { turnId: chat.turnId });
    expect(e.row(chat)).toEqual(WAITS);
    e.ok("turn.retry", { turnId: chat.turnId }, RESET);
    expect(e.row(chat)).toEqual(["queued", undefined]);
    const { retryTurnId } = e.retry(chat)!;
    e.ok("turn.retry.cancel", { turnId: chat.turnId, retryTurnId: retryTurnId! });
    expect(e.row(chat)).toEqual(FAILED);
  });

  it.each<[string, (e: Engine, chat: Chat) => unknown, unknown]>([
    ["the person cancels it", (e, { turnId }) => e.ok("turn.retry.cancel", { turnId }), FAILED],
    ["the person stops it", (e, { turnId }) => e.ok("turn.stop", { turnId }), FAILED],
    [
      "its bot moves to another plan",
      (e) => e.ok("bot.update", { botId: "ada", subscription: "claude", agent: "claude" }),
      FAILED,
    ],
    [
      "the engine wasn't running at the reset",
      (e, chat) => e.fire(chat, RESET + GRACE + 1),
      FAILED,
    ],
    [
      "its bot can't run at the reset",
      (e, chat) => {
        e.db.prepare("UPDATE bots SET status = 'failed' WHERE id = 'ada'").run();
        return e.fire(chat);
      },
      FAILED,
    ],
    [
      "somebody writes there",
      (e, { taskId }) => e.ok("message.send", { taskId, text: "Never mind" }),
      ["queued", undefined],
    ],
    ["the chat is archived", (e, { taskId }) => e.ok("task.archive", { taskId }), undefined],
    ["the chat is deleted", (e, { taskId }) => e.ok("task.delete", { taskId }), undefined],
  ])("#5612: no more once %s", async (_, change, row) => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    expect(e.row(chat)).toEqual(WAITS);
    await change(e, chat);
    expect(e.row(chat)).toEqual(row);
  });
});
