// The person's own message, stopped by a used-up plan, sent again as a new one at the reset because
// they pressed for it (`message.at-reset`): against the engine's record alone, each command
// committed as the person, the runner or the worker commits it.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Effect, EngineRecord } from "../src/index.ts";
import type { Viewer } from "../src/devices/people.ts";
import type { Standing } from "../src/devices/roles.ts";
import { notTheirs, notWritten, whoseMessages } from "../src/devices/whose.ts";
import type { From } from "../src/turns/speaker.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { weekOf } from "../src/turns/week-limit.ts";
import type { Message, Payload } from "../src/wire/frames.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

const RESET = 50_000;
const GRACE = 10 * 60_000;
const LATE = 12 * 60 * 60_000;
const ME: From = { allowed: "owner", owner: true };
const NOOR: From = { allowed: "manage", owner: false, person: "noor" };
/** A phone never marked as the owner's, nor as anyone's of a team. */
const PHONE: From = { allowed: "manage", owner: false, device: "phone" };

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
    now: () => now,
    retry: ({ taskId, turnId }: Stopped) =>
      record.snapshot(taskId).turns.find((turn) => turn.id === turnId)?.retry,
    messages: ({ taskId }: Stopped) => record.snapshot(taskId).messages,
    turns: ({ taskId }: Stopped) => record.snapshot(taskId).turns,
    /** What the list says of the chat: its status, and whether its message waits for the reset. */
    row: ({ taskId }: Stopped) => {
      const task = record.shell(2000).tasks.find(({ id }) => id === taskId);
      return task && [task.status, task.waitsForReset];
    },
    /** What the list says of a try the engine gave up there. */
    notTried: ({ taskId }: Stopped) =>
      record.shell(2000).tasks.find(({ id }) => id === taskId)?.notTriedAgain,
    restart: () => {
      record.close();
      record = testRecord(path, { newId: randomUUID });
    },
  };
}

describe("#5276: a message sent again when the plan resets", () => {
  it("#7352: the reset never sends the words alone if their app was removed during the wait", async () => {
    const e = engine();
    const taskId = e.ok("task.create", { botId: "ada" }, undefined, ME).events[0]!.taskId!;
    const app = e.ok("app.make", {
      taskId,
      botId: "ada",
      name: "Lifts",
      icon: "dumbbell",
      tint: "green",
      collections: [],
      kind: "html",
      source: "<p>Lifts</p>",
    }).receipt.made[0]!;
    const message = e.ok("message.send", { taskId, text: "Add 42", app }, undefined, ME);
    const chat = { taskId, turnId: e.stops(message.receipt.made[0]!) };
    expect(e.press(chat).error).toBeNull();
    e.ok("app.remove", { appId: app }, undefined, ME);
    e.restart();
    await e.fire(chat);
    expect(e.retry(chat)).toMatchObject({ state: "cancelled", why: "not-runnable" });
    expect(e.messages(chat)).toMatchObject([{ app, text: "Add 42" }]);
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

  it("#5276: takes its files, quotes, links, app reference and the reply it belonged to along", async () => {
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
    const made = {
      name: "Notes",
      icon: "book",
      tint: "blue",
      collections: [],
      kind: "jsx",
      source: "export default () => null",
    };
    const app = e.ok("app.make", { botId: "ada", taskId, ...made }).receipt.made[0]!;
    const more = { files: ["note"], links: [linked], replyTo: "answer", quotes, app };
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
      app,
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

  it("#7502: the idle engine checks a reset after waking without waiting out the hours asleep", async () => {
    const e = engine();
    const hour = 60 * 60_000;
    const reset = 3 * hour;
    const chat = e.stopped({}, ME, reset);
    expect(e.press(chat).error).toBeNull();
    vi.useFakeTimers({ now: 2000 });
    const worker = e.record().startWorker({
      handlers: { ...retryEffectHandlers(e.record()), "turn.start": async () => undefined },
    });
    try {
      await vi.advanceTimersByTimeAsync(1000);
      expect(e.retry(chat)).toMatchObject({ state: "scheduled" });
      // The lid was closed. Only the wall clock advanced. No other work wakes the worker.
      vi.setSystemTime(reset + hour);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(e.retry(chat)).toMatchObject({ state: "queued" });
      await vi.advanceTimersByTimeAsync(reset);
      expect(e.messages(chat)).toHaveLength(2);
    } finally {
      await worker.stop();
      vi.useRealTimers();
    }
  });

  it("#7387: is sent within twelve hours when the engine wasn't running at the reset, and says when; later it isn't", async () => {
    const e = engine();
    const [soon, late, last, missed] = [e.stopped(), e.stopped(), e.stopped(), e.stopped()];
    for (const chat of [soon, late, last, missed]) e.press(chat);
    e.restart();
    await e.fire(soon, RESET + GRACE);
    await e.fire(late, RESET + GRACE + 1);
    await e.fire(last, RESET + LATE);
    await e.fire(missed, RESET + LATE + 1);
    const sent = { at: RESET, subscriptionId: "codex", state: "queued" };
    expect(e.retry(soon)).toEqual(sent);
    expect(e.retry(late)).toEqual({ ...sent, triedAt: RESET + GRACE + 1 });
    expect(e.retry(last)).toEqual({ ...sent, triedAt: RESET + LATE });
    for (const chat of [soon, late, last]) expect(e.messages(chat)).toHaveLength(2);
    expect(e.messages(missed)).toHaveLength(1);
    expect(e.retry(missed)).toMatchObject({ state: "cancelled", why: "missed" });
    // Nothing waits there any more, and it never comes back.
    expect(e.record().view((state) => state.pendingRetries({ taskId: missed.taskId }))).toEqual([]);
    e.restart();
    expect(await e.fire(missed, RESET)).toBeUndefined();
    expect(e.retry(late)).toEqual({ ...sent, triedAt: RESET + GRACE + 1 });
  });

  it("#7387: a late try goes once, also when the worker asks again after a restart", async () => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    await e.fire(chat, RESET + LATE / 2);
    e.restart();
    expect(await e.fire(chat, RESET + LATE / 2 + 1)).toBeUndefined();
    const again = e.ok("message.at-reset.send", { turnId: chat.turnId }, RESET + LATE / 2 + 2);
    expect(again.events).toEqual([]);
    expect(e.messages(chat)).toHaveLength(2);
    // Deleted with its chat, nothing of it is kept.
    e.ok("task.delete", { taskId: chat.taskId });
    const kept = "SELECT count(*) AS n FROM meta WHERE key LIKE 'tried-turn:%'";
    expect(e.db.prepare(kept).get()).toEqual({ n: 0 });
  });

  it.each<[string, string, (e: ReturnType<typeof engine>, taskId: string) => unknown]>([
    [
      "its bot can't run",
      "not-runnable",
      (e) => e.db.prepare("UPDATE bots SET status = 'failed' WHERE id = 'ada'").run(),
    ],
    [
      "somebody wrote there",
      "message",
      (e, taskId) => e.ok("message.send", { taskId, text: "Never mind" }, RESET + 1),
    ],
    [
      "its bot moved to another plan",
      "moved",
      (e) => e.ok("bot.update", { botId: "ada", subscription: "claude", agent: "claude" }),
    ],
  ])("#7387: no late try once %s", async (_, why, change) => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    change(e, chat.taskId);
    const before = e.messages(chat).length;
    await e.fire(chat, RESET + LATE / 2);
    expect(e.retry(chat)).toMatchObject({ state: "cancelled", why });
    expect(e.retry(chat)).not.toHaveProperty("triedAt");
    expect(e.messages(chat)).toHaveLength(before);
  });

  it("#7387: one the engine didn't send leaves its chat unread, and one a person cancelled or that went doesn't", async () => {
    const TOO_LATE = RESET + 2 * 24 * 60 * 60_000;
    for (const how of ["missed", "moved", "cancelled", "went"]) {
      const e = engine();
      await serve(e.record());
      const chat = e.stopped();
      const unread = () =>
        e
          .record()
          .shell(2000)
          .tasks.find(({ id }) => id === chat.taskId)?.unread;
      expect(e.press(chat).error).toBeNull();
      expect(unread()).toBe(false);
      if (how === "cancelled") e.ok("turn.retry.cancel", { turnId: chat.turnId });
      else if (how === "moved")
        e.ok("bot.update", { botId: "ada", subscription: "claude", agent: "claude" });
      else await e.fire(chat, how === "missed" ? TOO_LATE : RESET);
      expect(e.retry(chat)?.state).toBe(how === "went" ? "queued" : "cancelled");
      expect(unread(), how).toBe(how === "missed" || how === "moved");
    }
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

  describe("#8812: the engine marks a message for each app exactly where it refuses to send it again at the reset", () => {
    const PEOPLE: readonly [string, Standing, From][] = [
      ["the original owner", "original", ME],
      ["a later Owner", "owner", NOOR],
      ["a Manager", "manager", { ...NOOR, person: "max" }],
      ["a Member", "member", { ...NOOR, allowed: "operate", person: "kit" }],
      ["an unmarked phone", "unassigned", PHONE],
    ];
    type Engine = ReturnType<typeof engine>;
    type Chat = ReturnType<Engine["stopped"]>;
    const team = (e: Engine) => {
      for (const [person, role] of [
        ["noor", "owner"],
        ["max", "manager"],
        ["kit", "member"],
      ] as const)
        addPerson(e.db, person, role, e.now());
    };
    /** Who is there with no team, or once everyone else left it. */
    const ALONE = PEOPLE.filter(([, , from]) => from.person === undefined);
    /** For each person and chat: whether the engine refuses the press, once its mark said the same. */
    const refusals = (e: Engine, chats: readonly Chat[], people = PEOPLE) =>
      Object.fromEntries(
        people.map(([name, standing, from]) => {
          const { owner, person = null } = from;
          const viewer = { standing, scopes: [], owner, person } as unknown as Viewer;
          const each = chats.map((chat) => {
            const { marked, gate } = e.record().view((state) => {
              const { taskId, turnId } = chat;
              const asks = ["message.at-reset", { taskId, turnId }] as const;
              return {
                marked: whoseMessages(state, [chat.messageId], viewer).get(chat.messageId)!
                  .notAtReset,
                gate:
                  notWritten(state, viewer, ...asks, undefined) ??
                  (standing === "member" ? notTheirs(state, person, ...asks) : undefined),
              };
            });
            const refused = (gate ?? e.press(chat, from).error) !== null;
            expect(marked, `${name}, ${chats.indexOf(chat)}`).toBe(refused || undefined);
            return refused;
          });
          return [name, each];
        }),
      );

    it("#8812: with no team nothing is marked", () => {
      const e = engine();
      const chats = [e.stopped(), e.stopped({}, PHONE)];
      expect(Object.values(refusals(e, chats, ALONE)).flat()).not.toContain(true);
    });

    it("#8812: with a team, also once everyone else left it", () => {
      const e = engine();
      const before = [e.stopped(), e.stopped({}, PHONE)];
      team(e);
      const chats = [...before, ...PEOPLE.map(([, , from]) => e.stopped({}, from))];
      // From before the team, the owner's own and a phone's; since, one of each of `PEOPLE`.
      const refused = {
        "the original owner": [false, true, false, true, true, true, true],
        "a later Owner": [true, true, true, false, true, true, true],
        "a Manager": [true, true, true, true, false, true, true],
        "a Member": [true, true, true, true, true, false, true],
        "an unmarked phone": [true, true, true, true, true, true, true],
      };
      expect(refusals(e, chats)).toEqual(refused);
      e.db.exec("UPDATE people SET removed_at = 3000");
      expect(refusals(e, chats, ALONE)).toEqual({
        "the original owner": refused["the original owner"],
        "an unmarked phone": refused["an unmarked phone"],
      });
    });

    it("#8812: nothing marks what an unmarked phone sent for an owner who never wrote from their own app, as the engine takes their press", () => {
      const e = engine();
      const chat = e.stopped({}, PHONE);
      team(e);
      expect(e.record().view((state) => state.ownerPerson())).toBeNull();
      expect(refusals(e, [chat])).toEqual({
        "the original owner": [false],
        "a later Owner": [true],
        "a Manager": [true],
        "a Member": [true],
        "an unmarked phone": [true],
      });
    });

    it("#8812: a chat that stays open gets the mark once the owner first writes from their own app elsewhere", async () => {
      const e = engine();
      const chat = e.stopped({}, PHONE);
      const other = e.ok("task.create", { botId: "bo" }, undefined, PHONE).events[0]!.taskId;
      team(e);
      e.db.exec("UPDATE people SET removed_at = 3000");
      const clock = manualClock();
      clock.jump(e.now());
      const { port } = await serve(e.record(), { clock });
      const open = await owner(port);
      /** The message as the open chat was last sent it, up to now. */
      const shown = async () => {
        open.send({ t: "ping" });
        let message: Message | undefined;
        for (;;) {
          const frame = await open.next();
          if (frame.t === "pong") return message;
          if (frame.t === "task.snapshot") message = (frame.messages as Message[])[0];
        }
      };
      open.send({ t: "follow", stream: "task", taskId: chat.taskId });
      expect((await shown())!.notAtReset).toBeUndefined();
      const elsewhere = await owner(port);
      const said = { taskId: other, text: "Mine" };
      elsewhere.send({ t: "command", id: "say", kind: "message.send", payload: said });
      while ((await elsewhere.next()).t !== "result");
      expect(await shown()).toHaveProperty("notAtReset", true);
      expect(e.press(chat).error).toBe("Only your own message is tried again.");
    });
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
    ["the engine wasn't running at the reset", (e, chat) => e.fire(chat, RESET + LATE + 1), FAILED],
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

describe("#7387: the list says that the engine gave up a chat's promised try", () => {
  type Engine = ReturnType<typeof engine>;
  type Chat = ReturnType<Engine["stopped"]>;
  const move = (e: Engine) =>
    e.ok("bot.update", { botId: "ada", subscription: "claude", agent: "claude" });

  it.each<[string, (e: Engine, chat: Chat) => unknown]>([
    ["the engine wasn't running in time", (e, chat) => e.fire(chat, 2 * 86_400_000)],
    [
      "its bot couldn't run",
      (e, chat) => {
        e.db.prepare("UPDATE bots SET status = 'failed' WHERE id = 'ada'").run();
        return e.fire(chat);
      },
    ],
    ["#7448: its bot moved to another plan", move],
  ])("#7387: once %s, also after a restart, until something is sent there", async (_, change) => {
    const e = engine();
    const [chat, other] = [e.stopped(), e.stopped()];
    e.press(chat);
    expect(e.notTried(chat)).toBeUndefined();
    await change(e, chat);
    // Only a move says so: the app told the person before it.
    const said = { turnId: chat.turnId, at: RESET, ...(change === move && { moved: true }) };
    expect(e.notTried(chat)).toEqual(said);
    // A chat where nobody asked for a try has none to miss.
    expect(e.notTried(other)).toBeUndefined();
    e.restart();
    expect(e.notTried(chat)).toEqual(said);
    e.db.prepare("UPDATE bots SET status = 'ready' WHERE id = 'ada'").run();
    e.ok("message.send", { taskId: chat.taskId, text: "Read the note" }, RESET + 1);
    expect(e.notTried(chat)).toBeUndefined();
  });

  it.each<[string, (e: Engine, chat: Chat) => unknown]>([
    ["cancelled it", (e, { turnId }) => e.ok("turn.retry.cancel", { turnId })],
    ["stopped it", (e, { turnId }) => e.ok("turn.stop", { turnId })],
    ["wrote there", (e, { taskId }) => e.ok("message.send", { taskId, text: "Never mind" })],
  ])("#7387: never once the person %s", async (_, change) => {
    const e = engine();
    const chat = e.stopped();
    e.press(chat);
    change(e, chat);
    expect(e.notTried(chat)).toBeUndefined();
    await e.fire(chat);
    expect(e.notTried(chat)).toBeUndefined();
  });

  it("#7387: no more once the person asks for another try, and not when it went", async () => {
    const e = engine();
    const [chat, went] = [e.stopped(), e.stopped()];
    e.press(chat);
    e.press(went);
    await e.fire(went);
    expect(e.notTried(went)).toBeUndefined();
    const bot = e.db.prepare("UPDATE bots SET status = ? WHERE id = 'ada'");
    bot.run("failed");
    await e.fire(chat);
    expect(e.notTried(chat)).toEqual({ turnId: chat.turnId, at: RESET });
    bot.run("ready");
    expect(e.press(chat).error).toBeNull();
    expect(e.notTried(chat)).toBeUndefined();
  });
});

describe("#6472: a retry its bot's weekly limit stops says so", () => {
  const WEEK = weekOf(RESET);
  const LATER = WEEK.to + 60_000;
  /** Ada held to `tokens` a week, with 1,250 used, and a message sent once anyway that stopped. */
  function heldBot(tokens: number | null = 1000, resetsAt = RESET) {
    const e = engine();
    const limit = (tokens: number | null, pause = true) =>
      e.ok("bot.update", {
        botId: "ada",
        weekLimit: tokens === null ? null : { tokens, pause, once: false },
      });
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    const first = e.ok("message.send", { taskId, text: "Count the beds" }).receipt.made[0]!;
    const turnId = e.record().view((state) => state.turnOfMessage(first))!.id;
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId });
    const count = { tokens: { read: 1250, reread: 0, written: 0 } };
    const usage = [{ of: "turn", count, conversation: null }];
    e.ok("turn.end", { turnId, status: "finished", usage });
    if (tokens !== null) limit(tokens);
    return { e, limit, chat: e.stopped({ pastWeekLimit: true }, ME, resetsAt) };
  }

  it("#6472: keeps the limit and when new work can start, over a restart, and sends nothing", async () => {
    const { e, chat } = heldBot();
    expect(e.press(chat).error).toBeNull();
    e.restart();
    await e.fire(chat);
    const stopped = {
      ...{ at: RESET, subscriptionId: "codex", state: "cancelled", why: "not-runnable" },
      week: { tokens: 1000, resetsAt: WEEK.to },
    };
    expect(e.retry(chat)).toEqual(stopped);
    e.restart();
    expect(e.retry(chat)).toEqual(stopped);
    expect(await e.fire(chat)).toBeUndefined();
    expect(e.messages(chat)).toHaveLength(1);
    expect(e.row(chat)).toEqual(["failed", undefined]);
  });

  it("#6472: the exception was for one send: the retry has none, and a new Send once anyway goes once", async () => {
    const { e, chat } = heldBot();
    e.press(chat);
    await e.fire(chat);
    const again = { taskId: chat.taskId, text: "Read the note" };
    const at = RESET + 1;
    expect(e.commit("message.send", again, at).receipt.refusedKind).toBe("week-limit");
    e.ok("message.send", { ...again, pastWeekLimit: true }, at + 1);
    expect(e.messages(chat)).toHaveLength(2);
  });

  it.each<[string, (limit: ReturnType<typeof heldBot>["limit"]) => unknown]>([
    ["raised past what was used", (limit) => limit(2000)],
    ["removed", (limit) => limit(null)],
    ["set to warn", (limit) => limit(1000, false)],
  ])("#6472: it goes at the reset once the limit was %s", async (_, change) => {
    const { e, limit, chat } = heldBot();
    e.press(chat);
    change(limit);
    await e.fire(chat);
    expect(e.retry(chat)).toEqual({ at: RESET, subscriptionId: "codex", state: "queued" });
    expect(e.messages(chat)).toHaveLength(2);
  });

  it("#6472: a limit raised too little still stops it, and it keeps the one that did", async () => {
    const { e, limit, chat } = heldBot();
    e.press(chat);
    limit(1100);
    await e.fire(chat);
    expect(e.retry(chat)?.week).toEqual({ tokens: 1100, resetsAt: WEEK.to });
  });

  it("#6472: a bot with no limit goes, and so does a limited one whose week turned by the reset", async () => {
    for (const { e, chat, at } of [
      { ...heldBot(null), at: RESET },
      { ...heldBot(1000, WEEK.to), at: WEEK.to },
      { ...heldBot(1000, LATER), at: LATER },
    ]) {
      e.press(chat);
      await e.fire(chat, at);
      expect(e.retry(chat)).toEqual({ at, subscriptionId: "codex", state: "queued" });
      expect(e.messages(chat)).toHaveLength(2);
    }
  });

  it("#6472: another reason is kept as it was, with nothing said of the limit", async () => {
    const broken = heldBot();
    broken.e.press(broken.chat);
    broken.e.db.prepare("UPDATE bots SET status = 'failed' WHERE id = 'ada'").run();
    await broken.e.fire(broken.chat);
    expect(broken.e.retry(broken.chat)).toEqual({
      ...{ at: RESET, subscriptionId: "codex", state: "cancelled", why: "not-runnable" },
    });
    const missed = heldBot();
    missed.e.press(missed.chat);
    await missed.e.fire(missed.chat, RESET + LATE + 1);
    expect(missed.e.retry(missed.chat)).toEqual({
      ...{ at: RESET, subscriptionId: "codex", state: "cancelled", why: "missed" },
    });
  });

  it("#6472: asked for again after it was stopped, it waits with the old reason gone", async () => {
    const { e, limit, chat } = heldBot();
    e.press(chat);
    const early = e.ok("message.at-reset.send", { turnId: chat.turnId }, RESET - 1000);
    expect(early.events.map(({ kind }) => kind)).toEqual(["turn.retry.cancelled"]);
    limit(null);
    expect(e.press(chat).error).toBeNull();
    expect(e.retry(chat)).toEqual({ at: RESET, subscriptionId: "codex", state: "scheduled" });
  });
});
