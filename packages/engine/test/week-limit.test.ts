// How many tokens a bot may use in a week (`turns/week-limit.ts`): what counts, what is refused at
// the limit with Pause, what always runs, and what its main chat is told. Each command is committed
// as the runner, the scheduler and the tools commit it, against the engine's record alone, on the
// engine's own clock, so every order below is exact.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SETTING_CHANGED_SINCE, SETTING_NOTHING_TO_UNDO } from "../src/bots/own-settings.ts";
import type { CheckIn, CheckInRun, EngineRecord } from "../src/index.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import { setWeekLimit } from "../src/tools/run-settings.ts";
import { startTask } from "../src/tools/start-task.ts";
import { STOPPED, type ToolContext } from "../src/tools/tool.ts";
import { weekOf } from "../src/turns/week-limit.ts";
import { WEEK_LIMIT_MIGRATION } from "../src/schema.ts";
import type { BotWeek, WeekLimitRefused } from "../src/wire/frames.ts";
import { commandScope, readScope } from "../src/wire/scopes.ts";
import { recordAt, recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_MS = 24 * HOUR;
/** A Wednesday at noon in this computer's own time zone, and its week. */
const WEEK = weekOf(Date.UTC(2026, 11, 9, 12));
const T0 = WEEK.from + 2 * DAY_MS + 12 * HOUR;

type Started = { taskId: string; turnId: string };
type Sent = Record<string, unknown>;

const usage = (tokens: number) => [
  { of: "turn", count: { tokens: { read: tokens, reread: 0, written: 0 } }, conversation: null },
];

/** A record with ready bots Otto and Fern on Codex and Kit on Kiro, and a clock the test sets. */
function engine() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const raw = <T>(use: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  let at = T0;
  const send = (
    kind: string,
    payload: Sent,
    more: Partial<Parameters<EngineRecord["commit"]>[0]> = {},
  ) => record.commit({ id: randomUUID(), kind, payload, at: ++at, ...more });
  const commit = (kind: string, payload: Sent) => {
    const result = send(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  raw((db) => {
    db.exec("DELETE FROM bots");
    for (const [id, name, agent] of [
      ["otto", "Otto", "codex"],
      ["fern", "Fern", "codex"],
      ["kit", "Kit", "kiro"],
    ])
      db.prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES (?, ?, 'null', ?, 'full', 0, 'ready')`,
      ).run(id!, name!, agent!);
  });
  commit("task.main.check", {});
  const main = (botId = "otto") => record.view((state) => state.mainTask(botId)!.id);
  const begun = (events: readonly { kind: string; payload: Sent }[]) =>
    String(events.find((event) => event.kind === "message.sent")?.payload.startsTurn);
  const begin = (turnId: string) => {
    commit("turn.begin", { turnId, canSteer: true });
    commit("turn.hand", { turnId });
  };
  const end = (turnId: string, tokens?: number, more: Sent = {}) =>
    commit("turn.end", {
      turnId,
      status: "finished",
      ...(tokens !== undefined && { usage: usage(tokens) }),
      ...more,
    });
  /** A person's message in a chat of the bot, its run going. */
  const asked = (botId = "otto", taskId = main(botId)): Started => {
    const turnId = begun(commit("message.send", { taskId, text: "Go" }).events);
    begin(turnId);
    return { taskId, turnId };
  };
  /** A run of the bot in a chat of its own that used `tokens`, done. */
  const ran = (tokens: number, botId = "otto") => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    end(asked(botId, taskId).turnId, tokens);
    return taskId;
  };
  const limit = (
    weekLimit: { tokens: number; pause?: boolean; once?: boolean } | null,
    botId = "otto",
  ) =>
    commit("bot.update", {
      botId,
      weekLimit: weekLimit && { pause: true, once: false, ...weekLimit },
    });
  const week = (botId = "otto"): BotWeek =>
    (record.readers()["bot.week"]!({ botId, now: at }) as { value: BotWeek }).value;
  const shown = (botId = "otto") => record.shell().bots.find((bot) => bot.id === botId)?.weekLimit;
  /** The lines about the weekly limit in the bot's chats. */
  const told = (botId = "otto") =>
    record
      .shell()
      .tasks.filter((task) => task.botId === botId)
      .flatMap((task) => record.snapshot(task.id).messages)
      .filter((message) => message.weekLine !== undefined)
      .map(({ taskId, role, text, line, weekLine }) => ({ taskId, role, text, line, weekLine }));
  const routine = (schedule: Sent, name = "Look") =>
    (
      commit("checkin.create", { botId: "otto", name, text: "Look around.", schedule }).events[0]
        ?.payload.checkIn as CheckIn
    ).id;
  /** Fires the routine at its next time, as the scheduler does. */
  const due = (id: string) => {
    const slot = record.view((state) => state.checkIn(id))!.nextRunAt!;
    at = Math.max(at, slot);
    return commit("checkin.fire", { checkInId: id, slot });
  };
  const fire = (id: string): CheckInRun =>
    due(id).events.find((event) => event.kind === "checkin.ran")?.payload.run as CheckInRun;
  /** The routine's row as an app's list has it. */
  const row = (id: string) => {
    const read = record.readers()["checkins.list"]!({ botId: "otto" }) as {
      value: { checkIns: CheckIn[] };
    };
    return read.value.checkIns.find((each) => each.id === id)!;
  };
  const tools = (botId: string, from: Started) =>
    ({
      botId,
      taskId: from.taskId,
      turnId: from.turnId,
      record,
      commit: send,
      signal: new AbortController().signal,
      refusal: (kind: string, payload: Sent) =>
        record.refusal({ id: randomUUID(), kind, payload, at: at + 1 }),
      startedThisTurn: () => ({ count: 0 }),
    }) as unknown as ToolContext;
  const effects = () =>
    raw((db) => Number(db.prepare("SELECT COUNT(*) AS n FROM effects").get()!.n));
  return {
    path,
    raw,
    record: () => record,
    now: () => at,
    set: (to: number) => void (at = to),
    send,
    commit,
    main,
    begun,
    begin,
    end,
    asked,
    ran,
    limit,
    week,
    shown,
    told,
    routine,
    due,
    fire,
    row,
    tools,
    effects,
    reopen(change?: (db: DatabaseSync) => void) {
      record.close();
      if (change) raw(change);
      record = testRecord(path, { newId: randomUUID });
    },
  };
}

type Engine = ReturnType<typeof engine>;

const REACHED = "Otto has used its 1,000 tokens this week. New work can start on Monday.";
const MEMBER = { from: { allowed: "operate" as const, owner: false } };
const HOURLY = { kind: "every", ms: HOUR, anchor: T0 };

/** The message `from`'s bot sends `botId`, as its tool does: what it answers, or why it can't. */
const messages = async (e: Engine, from: Started, by: string, bot: string) => {
  try {
    const said = await messageBot.run({ bot, message: "Help" }, e.tools(by, from));
    return typeof said === "string" ? said : said.text;
  } catch (error) {
    return (error as Error).message;
  }
};

describe("a bot's week", () => {
  it("#4832: the shell says when a bot's last counted run ended, so an app reads its week again though the next queued run follows at once", () => {
    const e = engine();
    const usedAt = (botId = "otto") =>
      e
        .record()
        .shell()
        .bots.find((bot) => bot.id === botId)?.usedAt;
    const first = e.asked();
    const queue = { taskId: first.taskId, text: "Then", queue: true };
    const next = e.begun(e.commit("message.send", queue).events);
    expect(e.record().shell().bots[0]).not.toHaveProperty("usedAt");
    e.end(first.turnId, 700);
    const once = usedAt();
    expect(once).toBe(e.now());
    e.begin(next);
    expect(usedAt()).toBe(once);
    e.end(next, 500);
    expect(usedAt()).toBe(e.now());
    expect(usedAt()).toBeGreaterThan(once!);
    expect(e.week().used).toBe(1200);
    // Another bot's stays as it was, and a restart keeps it.
    expect(usedAt("fern")).toBeUndefined();
    const last = usedAt();
    e.reopen();
    expect(usedAt()).toBe(last);
  });

  it("#6504: a run that gave a cost and no tokens adds none to the week, and stops no work", () => {
    const e = engine();
    e.limit({ tokens: 1000 });
    const usage = [{ of: "turn", count: { cost: { amount: 9, unit: "USD" } }, conversation: null }];
    e.end(e.asked().turnId, undefined, { usage });
    expect(e.week()).toMatchObject({ used: 0, counted: 1, unreported: 0, reached: false });
    e.ran(999);
    expect(e.week()).toMatchObject({ used: 999, counted: 2, reached: false });
    e.ran(1);
    expect(e.week()).toMatchObject({ used: 1000, counted: 3, reached: true });
    expect(e.send("message.send", { taskId: e.main(), text: "Go" }).receipt.error).toBe(REACHED);
  });

  it("#4659: a week runs from Monday's midnight to the next in its time zone, 167 hours as the clock goes forward and 169 as it goes back", () => {
    const newYork = (at: string) => weekOf(Date.parse(at), "America/New_York");
    const ordinary = { from: Date.parse("2026-06-08T04:00Z"), to: Date.parse("2026-06-15T04:00Z") };
    expect(newYork("2026-06-10T15:00Z")).toEqual(ordinary);
    expect(newYork("2026-06-08T04:00Z")).toEqual(ordinary);
    expect(newYork("2026-06-15T03:59:59.999Z")).toEqual(ordinary);
    expect(newYork("2026-06-15T04:00Z").from).toBe(ordinary.to);
    const spring = newYork("2026-03-08T12:00Z");
    expect(spring).toEqual({
      from: Date.parse("2026-03-02T05:00Z"),
      to: Date.parse("2026-03-09T04:00Z"),
    });
    expect(spring.to - spring.from).toBe(167 * HOUR);
    const autumn = newYork("2026-11-01T12:00Z");
    expect(autumn).toEqual({
      from: Date.parse("2026-10-26T04:00Z"),
      to: Date.parse("2026-11-02T05:00Z"),
    });
    expect(autumn.to - autumn.from).toBe(169 * HOUR);
  });

  it("#4659: in a changed time zone the week's edges are worked out again from the record: a run near an edge may change week, and none is lost", () => {
    const e = engine();
    // Two runs, either side of Monday's midnight in New York: Sunday night there is Monday in London.
    e.set(Date.parse("2026-12-14T03:00Z"));
    e.ran(1000);
    e.set(Date.parse("2026-12-14T06:00Z"));
    e.ran(2000);
    const used = (zone: string) => {
      const week = weekOf(e.now(), zone);
      const before = weekOf(week.from - 1, zone);
      return [before, week].map((each) =>
        e.record().view((state) => state.weekUse("otto", each).tokens),
      );
    };
    expect(used("America/New_York")).toEqual([1000, 2000]);
    expect(used("Europe/London")).toEqual([0, 3000]);
  });
});

describe("a bot's weekly limit", () => {
  it("#9520: asked for a limit in money, a bot says what it used last week, as a limit would have counted it, and asks for a number", async () => {
    const e = engine();
    const asks = async (botId = "otto") => {
      const from = e.asked(botId);
      const context = { ...e.tools(botId, from), now: () => e.now() } as ToolContext;
      const said = await setWeekLimit.run({}, context);
      e.end(from.turnId);
      return typeof said === "string" ? said : said.text;
    };
    const [NONE, NOTHING_MADE] = [
      "Clawtrate has no limit in money. Say so in one sentence, and that you can have a weekly limit in tokens instead. ",
      "Name no sum of money and work none out. Nothing was changed.",
    ];
    const last = (used: string) =>
      `${NONE}Then say that last week, Monday to Sunday, you used ${used} tokens, and ask how many you may use in a week. ${NOTHING_MADE}`;
    const before = weekOf(WEEK.from - 1);
    const countedFrom = (at: number) =>
      e.raw((db) =>
        db.prepare("UPDATE meta SET value = ? WHERE key = 'usage_counted_from'").run(String(at)),
      );
    countedFrom(before.from);
    // Either side of both of that week's edges, and another bot's in it.
    e.set(before.from - MINUTE);
    e.ran(9_000_000);
    e.set(before.from);
    e.ran(1_000_000);
    e.ran(5_000_000, "fern");
    e.set(WEEK.from - MINUTE);
    e.ran(2_050_000);
    // A limit that week would have been reached at just what both of its runs used.
    for (const [tokens, reached] of [
      [3_050_000, true],
      [3_050_001, false],
      // The number the bot says.
      [3_100_000, false],
    ] as const) {
      e.limit({ tokens });
      expect(e.week(), String(tokens)).toMatchObject({ used: 3_050_000, reached });
    }
    e.limit(null);
    e.set(T0);
    e.ran(70_000);
    expect(await asks()).toBe(last("about 3.1 million"));
    expect(await asks("fern")).toBe(last("about 5 million"));
    // Counted from inside that week, as for someone who began to use Clawtrate then.
    countedFrom(before.from + DAY_MS);
    expect(await asks()).toBe(last("at least 3 million"));
    // The next week it is this one's, where the run that asked said nothing of what it used.
    e.set(WEEK.to + HOUR);
    expect(await asks()).toBe(last("at least 70,000"));
    // None that week, or less than a limit can be.
    e.set(weekOf(WEEK.to).to + HOUR);
    expect(await asks()).toBe(`${NONE}${NOTHING_MADE}`);
  });

  it("#9520: someone who may not manage the bot is told no number, and a bot with a limit names that", async () => {
    const e = engine();
    e.set(WEEK.from - HOUR);
    e.ran(3_050_000);
    e.set(T0);
    const said = async (from: Started) => {
      const context = { ...e.tools("otto", from), now: () => e.now() } as ToolContext;
      const text = await setWeekLimit.run({}, context);
      return typeof text === "string" ? text : text.text;
    };
    const { events } = e.send("message.send", { taskId: e.main(), text: "Go" }, MEMBER);
    const theirs = { taskId: e.main(), turnId: e.begun(events) };
    e.begin(theirs.turnId);
    expect(await said(theirs)).toContain("no limit in money");
    expect(await said(theirs)).not.toContain("last week");
    e.end(theirs.turnId);
    const own = e.asked();
    expect(await said(own)).toContain("last week, Monday to Sunday, you used at least 3 million");
    e.limit({ tokens: 4_000_000 });
    expect(await said(own)).toContain("is the nearest: 4,000,000 tokens");
    expect(await said(own)).not.toContain("last week");
  });

  it("#4659: a person who may manage the bot sets it with bot.update, every week or this week only, Pause or Warn, and removes it", () => {
    const e = engine();
    expect(e.shown()).toBeNull();
    e.limit({ tokens: 2_000_000 });
    expect(e.shown()).toEqual({ tokens: 2_000_000, pause: true, held: true });
    e.limit({ tokens: 1000, pause: false, once: true });
    expect(e.shown()).toEqual({ tokens: 1000, pause: false, until: WEEK.to, held: true });
    e.limit(null);
    expect(e.shown()).toBeNull();
    for (const weekLimit of [
      { tokens: 999, pause: true, once: false },
      { tokens: 1e12 + 1, pause: true, once: false },
      { tokens: 1500.5, pause: true, once: false },
      { tokens: 1000, pause: "yes", once: false },
      { tokens: 1000, pause: true },
      { tokens: 1000, pause: true, once: false, more: 1 },
      1000,
    ]) {
      expect(e.send("bot.update", { botId: "otto", weekLimit }).receipt.status).toBe("refused");
    }
    expect(e.shown()).toBeNull();
    expect(commandScope("bot.update")).toBe("manage");
    expect(readScope("bot.week")).toBe("read");
  });

  it("#4659: is refused, with the reason, for a bot whose agent doesn't say what a run used; one moved to such an agent keeps its number and isn't held to it", () => {
    const e = engine();
    const asked = { tokens: 1000, pause: true, once: false };
    expect(e.send("bot.update", { botId: "kit", weekLimit: asked }).receipt.error).toBe(
      "Kiro doesn't say how many tokens a run used, so a weekly limit can't be held there. Use the daily run limit instead.",
    );
    expect(e.shown("kit")).toBeNull();
    e.ran(5000);
    e.limit({ tokens: 1000 });
    e.raw((db) => db.exec("UPDATE bots SET agent = 'kiro' WHERE id = 'otto'"));
    expect(e.shown()).toEqual({ tokens: 1000, pause: true, held: false });
    expect(e.week()).toMatchObject({ limit: { tokens: 1000, held: false }, reports: false });
    // Able to run there, it starts: past its number, nothing refuses it and nothing is said.
    e.raw((db) =>
      db.exec(`UPDATE bots SET subscription = 'kiro', subscription_chosen = 1, model = 'auto',
        model_subscription = 'kiro' WHERE id = 'otto'`),
    );
    e.end(e.asked().turnId);
    expect(e.told()).toEqual([]);
  });

  it("#4659: counts the tokens of the bot's runs that ended this week, all three kinds once each, and a deleted chat gives nothing back", () => {
    const e = engine();
    const taskId = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    const { turnId } = e.asked("otto", taskId);
    const tokens = { read: 100, reread: 2000, written: 30 };
    e.end(turnId, undefined, { usage: [{ of: "turn", count: { tokens }, conversation: null }] });
    e.ran(900, "fern");
    expect(e.week()).toMatchObject({
      used: 2130,
      counted: 1,
      unreported: 0,
      partly: 0,
      from: WEEK.from,
      resetsAt: WEEK.to,
      reports: true,
      limit: null,
      reached: false,
    });
    e.commit("task.delete", { taskId });
    expect(e.week().used).toBe(2130);
    expect(e.week("fern").used).toBe(900);
  });

  it("#4659: a run counts whole in the week it ends, so one that crosses Monday is the new week's and the finished week never changes", () => {
    const e = engine();
    e.ran(1000);
    e.set(WEEK.to - MINUTE);
    const over = e.asked();
    e.set(WEEK.to + MINUTE);
    e.end(over.turnId, 4000);
    expect(e.week().used).toBe(4000);
    expect(e.record().view((state) => state.weekUse("otto", WEEK).tokens)).toBe(1000);
  });

  it("#4659: a bot made under the id of one deleted for good counts from nothing", () => {
    const e = engine();
    e.ran(5000);
    e.raw((db) => db.exec("UPDATE bots SET status = 'removed' WHERE id = 'otto'"));
    e.commit("bot.settle", { botId: "otto", work: "purge", ok: true });
    e.raw((db) =>
      db.exec(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES ('otto', 'Otto', 'null', 'codex', 'full', 0, 'ready')`,
      ),
    );
    expect(e.week()).toMatchObject({ used: 0, counted: 0, limit: null });
  });

  it("#4659: a run that said nothing is not counted: the read says how many, and a limited bot's chat says so once a week", () => {
    const e = engine();
    e.limit({ tokens: 1_000_000 });
    e.ran(1000);
    e.end(e.asked().turnId);
    e.end(e.asked().turnId);
    expect(e.week()).toMatchObject({ used: 1000, counted: 1, unreported: 2 });
    expect(e.told()).toEqual([
      {
        taskId: e.main(),
        role: "system",
        text: "Clawtrate couldn't count one of Otto's runs, so its weekly limit may be reached later than it should.",
        line: null,
        weekLine: { kind: "week-uncounted", botId: "otto" },
      },
    ]);
    e.set(WEEK.to + MINUTE);
    e.end(e.asked().turnId);
    expect(e.told()).toHaveLength(2);
    // A bot with no limit is told nothing.
    e.end(e.asked("fern").turnId);
    expect(e.told("fern")).toEqual([]);
  });

  it("#4659: a run the plan's own limit ended before it did anything, one never given to its program and one a restart cut are no run it couldn't count", () => {
    const e = engine();
    e.limit({ tokens: 1_000_000 });
    const spent = { status: "failed", failureKind: "usage-limit", failureMessage: "No." };
    e.end(e.asked().turnId, undefined, spent);
    e.end(e.asked().turnId, undefined, { ...spent, failureKind: "busy" });
    expect(e.told()).toEqual([]);
    const early = e.begun(e.commit("message.send", { taskId: e.main(), text: "Go" }).events);
    e.commit("turn.begin", { turnId: early });
    e.end(early, undefined, { status: "failed", failureKind: "other", failureMessage: "No." });
    expect(e.told()).toEqual([]);
    const { turnId } = e.asked();
    e.reopen();
    e.commit("turns.recover", {});
    expect(e.record().view((state) => state.turn(turnId))?.failureKind).toBe("engine-restarted");
    expect(e.told()).toEqual([]);
    // One that worked before the plan's limit ended it did use something.
    const worked = e.asked().turnId;
    e.commit("turn.message", { turnId: worked, messageId: "part", text: "So far.", whole: true });
    e.end(worked, undefined, spent);
    expect(e.told()).toMatchObject([{ weekLine: { kind: "week-uncounted" } }]);
  });
});

describe("at a bot's weekly limit, with Pause", () => {
  it("#4659: a person's new message is refused with a kind, what the box needs and the words, and leaves nothing behind", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const before = e.record().snapshot(e.main());
    const effects = e.effects();
    e.commit("task.mark", { taskId: e.main(), unread: false });
    const id = randomUUID();
    const command = {
      id,
      kind: "message.send",
      payload: { taskId: e.main(), text: "Go" },
      at: e.now(),
    };
    const { receipt } = e.record().commit(command);
    const detail: WeekLimitRefused = {
      botId: "otto",
      botName: "Otto",
      tokens: 1000,
      resetsAt: WEEK.to,
      mayChange: true,
    };
    expect(receipt).toMatchObject({
      status: "refused",
      error: REACHED,
      refusedKind: "week-limit",
      refusedDetail: detail,
    });
    const after = e.record().snapshot(e.main());
    expect(after.messages).toEqual(before.messages);
    expect(after.turns).toEqual(before.turns);
    expect(after.task?.unread).toBe(false);
    expect(e.effects()).toBe(effects);
    // The same command again gets the same answer, and writes nothing.
    expect(e.record().commit({ ...command, at: e.now() + 5 }).receipt).toEqual(receipt);
    expect(e.record().snapshot(e.main()).messages).toEqual(before.messages);
  });

  it("#4659: a person who may not change the bot's settings is told who can, and can't send once anyway", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    for (const pastWeekLimit of [undefined, true]) {
      const payload = { taskId: e.main(), text: "Go", ...(pastWeekLimit && { pastWeekLimit }) };
      const { receipt } = e.send("message.send", payload, MEMBER);
      expect(receipt).toMatchObject({
        status: "refused",
        error: `${REACHED} Only an Owner or a Manager can change its limit.`,
        refusedKind: "week-limit",
        refusedDetail: { mayChange: false },
      });
    }
    expect(e.record().snapshot(e.main()).messages).toEqual([]);
  });

  it("#4659: send once anyway lets that one message through, by someone who may manage, and it counts", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const once = e.commit("message.send", { taskId: e.main(), text: "Go", pastWeekLimit: true });
    const turnId = e.begun(once.events);
    e.begin(turnId);
    e.end(turnId, 500);
    expect(e.week().used).toBe(1500);
    expect(e.send("message.send", { taskId: e.main(), text: "Again" }).receipt.error).toBe(REACHED);
  });

  it("#4659: what was accepted before runs to its end: a message that joins the run going, one already waiting and Send now", () => {
    const e = engine();
    const going = e.asked();
    const waiting = e.begun(
      e.commit("message.send", { taskId: e.main(), text: "Then", queue: true }).events,
    );
    e.ran(1000);
    e.limit({ tokens: 1000 });
    // Joins the run going: no new run.
    const joined = e.commit("message.send", { taskId: e.main(), text: "Also" });
    expect(joined.events[0]?.payload.status).toBe("steered");
    // Asked to wait for a run of its own, it is new work.
    expect(
      e.send("message.send", { taskId: e.main(), text: "Later", queue: true }).receipt.error,
    ).toBe(REACHED);
    // The one already waiting runs when the run going ends.
    e.end(going.turnId, 10);
    e.begin(waiting);
    e.end(waiting, 10);
    expect(e.week().used).toBe(1020);
    // Send now of a message already waiting joins the run going.
    const first = e.commit("task.create", { botId: "otto", text: "Go", pastWeekLimit: true });
    const taskId = String(first.events[0]?.taskId);
    e.begin(e.begun(first.events));
    const queued = e.commit("message.send", {
      taskId,
      text: "After",
      queue: true,
      pastWeekLimit: true,
    });
    const message = queued.events.find((event) => event.kind === "message.sent");
    const messageId = String(message?.payload.messageId);
    expect(e.send("queued.send-now", { messageId }).receipt.status).toBe("accepted");
  });

  it("#4659: a run put back after a restart goes on", () => {
    const e = engine();
    const turnId = e.begun(e.commit("message.send", { taskId: e.main(), text: "Go" }).events);
    e.commit("turn.begin", { turnId });
    e.ran(1000);
    e.limit({ tokens: 1000 });
    e.reopen();
    e.commit("turns.recover", {});
    // Put back, never ended as a restart ends one.
    expect(e.record().view((state) => state.turn(turnId))).toMatchObject({
      status: "running",
      failureKind: null,
    });
  });

  it("#4659: a retry after a plan's limit runs, and so does a reply that comes back", () => {
    const e = engine();
    const failedTurn = e.begun(e.commit("message.send", { taskId: e.main(), text: "Go" }).events);
    e.commit("turn.begin", { turnId: failedTurn, subscriptionId: "codex" });
    e.commit("turn.hand", { turnId: failedTurn });
    const failed = { taskId: e.main(), turnId: failedTurn };
    const resetsAt = e.now() + HOUR;
    e.end(failed.turnId, undefined, {
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "No.",
      resetsAt,
    });
    e.commit("turn.retry.schedule", { turnId: failed.turnId });
    // Otto asks Fern, and its limit is reached while Fern works.
    const from = e.asked(
      "otto",
      String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId),
    );
    const startedBy = { botId: "otto", ...from, tool: "message_bot" };
    const fern = e.begun(
      e.commit("task.start", { botId: "fern", text: "Help", replyBack: true, startedBy }).events,
    );
    e.end(from.turnId, 1000);
    e.limit({ tokens: 1000 });
    e.set(resetsAt);
    e.commit("turn.retry", { turnId: failed.turnId });
    expect(e.record().view((state) => state.lastTurn(failed.taskId))?.status).toBe("queued");
    e.begin(fern);
    e.commit("turn.message", { turnId: fern, messageId: "reply", text: "Here.", whole: true });
    e.end(fern, 10);
    const back = e.record().view((state) => state.lastTurn(from.taskId))!;
    expect(back).toMatchObject({ status: "queued" });
    expect(back.id).not.toBe(from.turnId);
  });

  it("#4659: a message from Slack or Discord is refused as a send is, and one taken before the limit still starts", () => {
    const e = engine();
    const person = e.record().view((state) => state.ownerPerson());
    const message = (waits: boolean) => ({
      ...{ botId: "otto", person, text: "Go", via: "slack", waits },
    });
    const early = e.commit("chat.message", message(true)).events.at(-1)!;
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const tasks = e.record().shell().tasks.length;
    for (const waits of [false, true])
      expect(e.send("chat.message", message(waits)).receipt.error).toBe(REACHED);
    expect(e.record().shell().tasks).toHaveLength(tasks);
    e.commit("chat.start", { messageId: early.payload.messageId, botId: "otto", person });
    expect(e.record().view((state) => state.lastTurn(early.taskId!))?.status).toBe("queued");
  });

  it("#4659: an answer to a question the bot asked in an earlier run goes through, as it finishes accepted work", () => {
    const e = engine();
    const { taskId, turnId } = e.asked();
    e.commit("turn.request", {
      ...{ turnId, requestId: "q1", kind: "question", prompt: "Which colour?" },
      ...{ options: [], status: "open" },
    });
    e.end(turnId, 1000);
    e.limit({ tokens: 1000 });
    e.commit("request.answer", { turnId, requestId: "q1", answer: { text: "Blue" } });
    expect(e.record().view((state) => state.lastTurn(taskId))?.status).toBe("queued");
  });

  it("#4659: a new chat's first message, a message handed to the bot from another chat and Run now are refused as a send is", () => {
    const e = engine();
    const id = e.routine(HOURLY);
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const tasks = e.record().shell().tasks.length;
    const refused = (kind: string, payload: Sent) => {
      const { receipt } = e.send(kind, payload);
      expect(receipt, kind).toMatchObject({ error: REACHED, refusedKind: "week-limit" });
    };
    refused("task.create", { botId: "otto", text: "Go" });
    refused("task.handTo", { taskId: e.main("fern"), botId: "otto", text: "Go" });
    refused("checkin.run", { checkInId: id });
    expect(e.record().shell().tasks).toHaveLength(tasks);
    expect(e.record().snapshot(e.main("fern")).messages).toEqual([]);
    // Each takes send once anyway.
    e.commit("task.create", { botId: "otto", text: "Go", pastWeekLimit: true });
  });

  it("#4659: a routine is skipped with its reason and its schedule moves on", () => {
    const e = engine();
    const id = e.routine(HOURLY);
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const due = e.record().view((state) => state.checkIn(id))!.nextRunAt!;
    expect(e.fire(id)).toMatchObject({
      status: "skipped-run-limit",
      reason: "Its bot had used its tokens for the week.",
      taskId: null,
      turnId: null,
    });
    expect(e.record().view((state) => state.checkIn(id))).toMatchObject({
      enabled: true,
      nextRunAt: due + HOUR,
    });
  });

  it("#4659: a routine skipped for the week says nothing of the daily limit the bot has too; with both reached, the week's reason is given", () => {
    const e = engine();
    const id = e.routine(HOURLY);
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const skipped = () => {
      const { reason } = e.fire(id);
      const { messages } = e.record().snapshot(e.main());
      return { reason, daily: messages.filter((message) => message.runsUsed !== undefined).length };
    };
    const week = { reason: "Its bot had used its tokens for the week.", daily: 0 };
    e.commit("bot.update", { botId: "otto", runsADay: 5 });
    expect(skipped()).toEqual(week);
    e.commit("bot.update", { botId: "otto", runsADay: 1 });
    expect(skipped()).toEqual(week);
    e.limit(null);
    expect(skipped()).toEqual({ reason: "Its bot had used its 1 run for the day.", daily: 1 });
  });

  it("#4659: a one-time routine at a limit set below what was already used doesn't run, stays marked as not run with its reason, and the main chat says so in the commit that skips it", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const id = e.routine({ kind: "once", at: T0 + HOUR }, "Remind me to call");
    e.commit("task.mark", { taskId: e.main(), unread: false });
    const effects = e.effects();
    const { events } = e.due(id);
    expect(events.map(({ kind, taskId }) => [kind, taskId])).toEqual([
      ["message.sent", e.main()],
      ["checkin.ran", null],
    ]);
    expect(e.told()).toEqual([
      {
        taskId: e.main(),
        role: "system",
        text: "Otto reached its weekly limit, so Remind me to call didn't run.",
        line: null,
        weekLine: {
          kind: "week-routine-skipped",
          botId: "otto",
          tokens: 1000,
          checkInId: id,
          name: "Remind me to call",
          once: true,
        },
      },
    ]);
    // Unread, and nothing starts: no run, no name asked for.
    expect(e.record().view((state) => state.mainTask("otto")!.unread)).toBe(true);
    expect(e.record().snapshot(e.main()).turns).toEqual([]);
    expect(e.effects()).toBe(effects);
    expect(e.row(id)).toMatchObject({
      enabled: false,
      nextRunAt: null,
      lastStatus: "skipped-run-limit",
      lastError: "Its bot had used its tokens for the week.",
      notRun: "week-limit",
    });
  });

  it("#4659: Run now of a one-time routine that didn't run is refused as a message is, let through once anyway, and runs again when the week turns", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const [one, two] = [1, 2].map((hours) => {
      const id = e.routine({ kind: "once", at: T0 + hours * HOUR });
      expect(e.fire(id).status).toBe("skipped-run-limit");
      return id;
    }) as [string, string];
    const run = (checkInId: string, more: Sent = {}) =>
      e.send("checkin.run", { checkInId, ...more });
    expect(run(one).receipt).toMatchObject({ error: REACHED, refusedKind: "week-limit" });
    expect(e.row(one).notRun).toBe("week-limit");
    expect(run(one, { pastWeekLimit: true }).receipt.status).toBe("accepted");
    expect(e.row(one)).toMatchObject({ enabled: false, lastStatus: "sent" });
    expect(e.row(one).notRun).toBeUndefined();
    // The other is as it was, and nothing more was said of either.
    expect(e.row(two).notRun).toBe("week-limit");
    expect(e.told()).toHaveLength(2);
    e.set(WEEK.to + MINUTE);
    expect(run(two).receipt.status).toBe("accepted");
    expect(e.row(two).notRun).toBeUndefined();
  });

  it("#4659: each one-time routine has one line of its own, never two for the same time; one set to another time is no longer marked, and has its line if that comes at the limit too", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const call = e.routine({ kind: "once", at: T0 + HOUR }, "Call");
    const post = e.routine({ kind: "once", at: T0 + HOUR }, "Post");
    e.fire(call);
    e.fire(post);
    const said = () => e.told().map((line) => line.text.replace(/^.*, so /u, ""));
    expect(said()).toEqual(["Call didn't run.", "Post didn't run."]);
    // Its time fires once, whoever asks again.
    expect(e.commit("checkin.fire", { checkInId: call, slot: T0 + HOUR }).events).toEqual([]);
    e.raw((db) => db.exec("DELETE FROM events"));
    e.reopen();
    expect(e.commit("checkin.fire", { checkInId: call, slot: T0 + HOUR }).events).toEqual([]);
    expect(said()).toHaveLength(2);
    e.commit("checkin.update", { checkInId: call, schedule: { kind: "once", at: T0 + 9 * HOUR } });
    expect(e.row(call).notRun).toBeUndefined();
    e.commit("checkin.enable", { checkInId: call });
    e.fire(call);
    expect(said()).toEqual(["Call didn't run.", "Post didn't run.", "Call didn't run."]);
    expect(e.row(call).notRun).toBe("week-limit");
    // None of them took the repeating ones' line of the week.
    e.fire(e.routine(HOURLY));
    expect(said().at(-1)).toBe("Look didn't run.");
  });

  it("#4659: repeating routines say it once for a limit in a week, also where no run's end reached it, once more for a raised one, and again the next week", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const look = e.routine(HOURLY);
    const post = e.routine(HOURLY, "Post");
    e.fire(look);
    e.fire(look);
    e.fire(post);
    expect(e.told()).toMatchObject([
      {
        text: "Otto reached its weekly limit, so Look didn't run.",
        line: null,
        weekLine: { kind: "week-routine-skipped", checkInId: look, tokens: 1000, once: false },
      },
    ]);
    // Each one's row says why, and it is no one-time routine left to run.
    for (const id of [look, post]) {
      expect(e.row(id)).toMatchObject({
        enabled: true,
        lastStatus: "skipped-run-limit",
        lastError: "Its bot had used its tokens for the week.",
      });
      expect(e.row(id).notRun).toBeUndefined();
    }
    // A one-time routine's line is its own, and leaves the repeating ones' as it was.
    e.fire(e.routine({ kind: "once", at: e.now() + MINUTE }, "Call"));
    e.fire(look);
    expect(e.told()).toHaveLength(2);
    // Raised, and already past that number too.
    e.limit({ tokens: 2000 });
    e.ran(1000);
    const reached = e.told().length;
    e.fire(look);
    e.fire(look);
    expect(e.told()).toHaveLength(reached + 1);
    e.limit({ tokens: 1500 });
    e.fire(look);
    expect(e.told()).toHaveLength(reached + 1);
    e.set(WEEK.to + MINUTE);
    e.ran(1500);
    const monday = e.told().length;
    e.fire(look);
    e.fire(look);
    expect(e.told()).toHaveLength(monday + 1);
  });

  it("#4659: another bot's request and a task the bot starts or writes to for itself are refused; a person's request it hands on runs", async () => {
    const e = engine();
    const otto = e.asked();
    const startedBy = { botId: "otto", ...otto, tool: "start_task" };
    const own = String(
      e.commit("task.start", { botId: "otto", text: "Sort", startedBy }).events[0]?.taskId,
    );
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const from = e.asked("fern");
    expect(await messages(e, from, "fern", "Otto")).toBe(
      "Otto has used its 1,000 tokens this week. Nothing was sent.",
    );
    expect(() =>
      startTask.run({ message: "Sort them", handoff: "background" }, e.tools("otto", otto)),
    ).toThrow("You have used your 1,000 tokens this week. Nothing was started.");
    expect(
      e.send("task.write", { botId: "otto", taskId: own, text: "More", from: otto }).receipt.error,
    ).toBe("You have used your 1,000 tokens this week. Nothing was started.");
    const handed = e.commit("task.start", {
      botId: "otto",
      text: "All of it",
      handoff: "task",
      startedBy,
    });
    expect(e.begun(handed.events)).not.toBe("undefined");
  });

  it("#4659: two messages at once near the limit are both taken, and the next is refused once a run's end reaches it", () => {
    const e = engine();
    e.ran(900);
    e.limit({ tokens: 1000 });
    const one = e.asked();
    const other = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    const two = e.begun(e.commit("message.send", { taskId: other, text: "Go" }).events);
    e.end(one.turnId, 200);
    expect(e.send("message.send", { taskId: e.main(), text: "Go" }).receipt.error).toBe(REACHED);
    // The second was taken before: it runs, and counts.
    e.begin(two);
    e.end(two, 50);
    expect(e.week().used).toBe(1150);
  });

  it("#4659: the main chat says once a week that the limit was reached, once more for a raised one, in the commit that ends the run, apart from `line`", () => {
    const e = engine();
    e.limit({ tokens: 1000 });
    e.commit("task.mark", { taskId: e.main(), unread: false });
    const chat = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    const ended = e.end(e.asked("otto", chat).turnId, 1000);
    const line = {
      taskId: e.main(),
      role: "system",
      text: REACHED,
      line: null,
      weekLine: { kind: "week-limit-reached", botId: "otto", tokens: 1000, pause: true },
    };
    expect(ended.events.at(-1)).toMatchObject({ kind: "message.sent", taskId: e.main() });
    expect(e.told()).toEqual([line]);
    expect(e.record().view((state) => state.mainTask("otto")!.unread)).toBe(true);
    // Nothing more that week for that number, even past it.
    const more = () => {
      const sent = e.commit("message.send", { taskId: chat, text: "Go", pastWeekLimit: true });
      const turnId = e.begun(sent.events);
      e.begin(turnId);
      e.end(turnId, 1000);
    };
    more();
    expect(e.told()).toHaveLength(1);
    // A raised limit reached is said once more; a lowered one says nothing again.
    e.limit({ tokens: 2500 });
    more();
    expect(e.told()).toHaveLength(2);
    expect(e.told()[1]?.text).toBe(
      "Otto has used its 2,500 tokens this week. New work can start on Monday.",
    );
    e.limit({ tokens: 1000 });
    more();
    expect(e.told()).toHaveLength(2);
    // The next week it is said again.
    e.set(WEEK.to + MINUTE);
    e.ran(1000);
    expect(e.told()).toHaveLength(3);
  });

  it("#4659: the line comes after what the same commit writes in the main chat, such as the result of a task the bot started", () => {
    const e = engine();
    const from = e.asked();
    const startedBy = { botId: "otto", ...from, tool: "start_task" };
    const started = e.commit("task.start", {
      botId: "otto",
      text: "Sort",
      handoff: "here",
      startedBy,
    });
    e.end(from.turnId, 10);
    e.limit({ tokens: 1000 });
    const turnId = e.begun(started.events);
    e.begin(turnId);
    e.commit("turn.message", { turnId, messageId: "sorted", text: "Sorted.", whole: true });
    const written = e
      .end(turnId, 1000)
      .events.filter((event) => event.kind === "message.sent" && event.taskId === e.main());
    expect(written).toHaveLength(2);
    expect(written[1]?.payload.weekLine).toMatchObject({ kind: "week-limit-reached" });
    const [result, line] = written.map((event) => Number(event.payload.ordinal));
    expect(line).toBe(result! + 1);
    const { messages } = e.record().snapshot(e.main());
    expect(messages.at(-1)?.weekLine).toMatchObject({ kind: "week-limit-reached" });
  });
});

describe("a bot's weekly limit on the wire", () => {
  it("#4659: a refused send's result carries what the box needs, and bot.week is read by the engine's clock, whatever time the app sends", async () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const clock = manualClock();
    clock.jump(e.now() + MINUTE);
    const peer = await owner((await serve(e.record(), { clock })).port);
    const answered = async (frame: Sent) => {
      peer.send({ ...frame, id: "asked" });
      for (;;) {
        const got = await peer.next();
        if (got.id === "asked") return got;
      }
    };
    const payload = { taskId: e.main(), text: "Go" };
    expect(await answered({ t: "command", kind: "message.send", payload })).toEqual({
      t: "result",
      id: "asked",
      ok: false,
      reason: REACHED,
      kind: "week-limit",
      weekLimit: {
        botId: "otto",
        botName: "Otto",
        tokens: 1000,
        resetsAt: WEEK.to,
        mayChange: true,
      },
    });
    const later = { botId: "otto", now: WEEK.to + DAY_MS };
    expect(await answered({ t: "read", kind: "bot.week", payload: later })).toMatchObject({
      ok: true,
      value: { used: 1000, reached: true, from: WEEK.from, resetsAt: WEEK.to },
    });
  });
});

describe("a bot's weekly limit with Warn", () => {
  it("#4659: refuses nothing, and the main chat is told once a week that it is only a warning", async () => {
    const e = engine();
    const id = e.routine(HOURLY);
    e.ran(1000);
    e.limit({ tokens: 1000, pause: false });
    e.ran(10);
    expect(e.told()).toMatchObject([
      {
        text: "Otto has used its 1,000 tokens this week. It can go on: this is only a warning.",
        weekLine: { kind: "week-limit-reached", tokens: 1000, pause: false },
      },
    ]);
    expect(e.send("message.send", { taskId: e.main(), text: "Go" }).receipt.status).toBe(
      "accepted",
    );
    expect(e.fire(id).status).not.toBe("skipped-run-limit");
    const from = e.asked("fern");
    expect(await messages(e, from, "fern", "Otto")).toMatch(/^Started task /);
    expect(e.week()).toMatchObject({ reached: true, limit: { pause: false } });
  });
});

describe("a weekly limit for this week only", () => {
  it("#4659: holds until the week it was set in ends, then reads as none and refuses nothing", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000, once: true });
    expect(e.send("message.send", { taskId: e.main(), text: "Go" }).receipt.error).toBe(REACHED);
    expect(e.week().limit).toEqual({ tokens: 1000, pause: true, until: WEEK.to, held: true });
    e.set(WEEK.to);
    e.ran(5000);
    expect(e.week()).toMatchObject({ limit: null, reached: false, used: 5000 });
    expect(e.send("message.send", { taskId: e.main(), text: "Go" }).receipt.status).toBe(
      "accepted",
    );
  });
});

describe("#7191: a limit for one week only, put back with the end it had", () => {
  const LIMIT = { tokens: 1000, pause: true, once: true };
  const back = (e: Engine, more: Sent) =>
    e.send("bot.update", { botId: "otto", weekLimit: LIMIT, ...more }).receipt;

  it("#7191: it ends as it would have, and once its week is over by the engine's clock it is refused and nothing changes", () => {
    const e = engine();
    e.limit(LIMIT);
    const { until } = e.shown()!;
    e.limit(null);
    // The last moment of that week, and the first of the next.
    e.set(until! - 2);
    expect(back(e, { weekLimitUntil: until }).status).toBe("accepted");
    expect(e.shown()).toEqual({ tokens: 1000, pause: true, until, held: true });
    e.limit(null);
    e.set(until! - 1);
    expect(back(e, { weekLimitUntil: until, label: "Garden" })).toMatchObject({
      status: "refused",
      error: "That limit was for one week only, and that week is over.",
    });
    expect(e.shown()).toBeNull();
    // One set anew holds for the new week, as ever.
    expect(back(e, {}).status).toBe("accepted");
    expect(e.shown()?.until).toBe(weekOf(e.now()).to);
  });

  it("#7191: an end is only taken with a limit for one week", () => {
    const e = engine();
    for (const wrong of [
      { weekLimitUntil: "soon" },
      { weekLimitUntil: 1.5 },
      { weekLimitUntil: WEEK.to, weekLimit: { ...LIMIT, once: false } },
      { weekLimitUntil: WEEK.to, weekLimit: null },
    ])
      expect(back(e, wrong).status, JSON.stringify(wrong)).toBe("refused");
    expect(e.shown()).toBeNull();
  });
});

describe("a bot's own change to its weekly limit", () => {
  /** Counting began long before this week: what the runs used is whole. */
  const counted = () => {
    const e = engine();
    e.raw((db) => db.exec("UPDATE meta SET value = '0' WHERE key = 'usage_counted_from'"));
    return e;
  };
  /** The bot sets its limit in the run `from`, as its tool does: what it answers, or why it can't. */
  const sets = async (e: Engine, from: Started, tokens: number, by = "otto") => {
    try {
      return await setWeekLimit.run({ tokens }, e.tools(by, from));
    } catch (error) {
      return { refused: (error as Error).message };
    }
  };
  /** The lines in the bot's main chat that say it changed its limit. */
  const lines = (e: Engine, botId = "otto") =>
    e
      .record()
      .snapshot(e.main(botId))
      .messages.filter((message) => message.weekLowered !== undefined);
  const undo = (e: Engine, line = 0, botId = "otto") =>
    e.send("bot.run-setting.undo", { botId, changeId: lines(e)[line]!.weekLowered!.changeId })
      .receipt;
  const nothingWritten = async (e: Engine, change: () => Promise<unknown>) => {
    const [before, was] = [e.shown(), e.record().snapshot(e.main()).sequence];
    const said = await change();
    expect(e.shown()).toEqual(before);
    expect(e.record().snapshot(e.main()).sequence).toBe(was);
    return said;
  };
  const ends = new Date(WEEK.to).toLocaleString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const ONLY = (now: string) => ({
    refused:
      "Only a person can raise or remove your weekly limit, or change what it does or how long it " +
      `holds. It is ${now} Nothing was changed.`,
  });
  const NOT_ASKED = {
    refused:
      "You can set your weekly limit only when the person asks you to in the chat. Nothing was " +
      "changed.",
  };
  const MILLIONS = "2,000,000 tokens every week, and pauses new work.";

  it("#4659: asked in the chat, it sets a first limit, every week with Pause, or lowers it, says so in a line, and is told what it used", async () => {
    const e = counted();
    e.ran(500);
    const from = e.asked();
    expect(await sets(e, from, 2_000_000)).toBe(
      `Your weekly limit is now ${MILLIONS} You have used 500 tokens this week, which ends ` +
        `${ends}. This run is counted once it ends.`,
    );
    expect(e.shown()).toEqual({ tokens: 2_000_000, pause: true, held: true });
    expect(await sets(e, from, 1_000_000)).toContain(
      "Your weekly limit is now 1,000,000 tokens every week",
    );
    expect(e.shown()).toEqual({ tokens: 1_000_000, pause: true, held: true });
    const kept = { kind: "week-limit-lowered", botId: "otto", undone: false };
    // An app from before shows the text: `line` is null.
    expect(lines(e)).toMatchObject([
      {
        role: "system",
        text: "Otto set its weekly limit to 2,000,000 tokens.",
        line: null,
        weekLowered: { ...kept, from: null, to: 2_000_000 },
      },
      {
        role: "system",
        text: "Otto lowered its weekly limit from 2,000,000 to 1,000,000 tokens.",
        line: null,
        weekLowered: { ...kept, from: { tokens: 2_000_000, pause: true }, to: 1_000_000 },
      },
    ]);
    expect(e.told()).toEqual([]);
  });

  it("#4659: lowering keeps the rest of the limit: a warning stays one, and one week only still ends with that week", async () => {
    const e = counted();
    e.limit({ tokens: 5000, pause: false, once: true });
    e.ran(1500);
    const from = e.asked();
    expect(await sets(e, from, 1000)).toBe(
      "Your weekly limit is now 1,000 tokens this week only, and only warns. You have used 1,500 " +
        `tokens this week, which ends ${ends}. That reaches the limit, which is only a warning, ` +
        "so you can go on.",
    );
    expect(e.shown()).toEqual({ tokens: 1000, pause: false, until: WEEK.to, held: true });
    expect(await nothingWritten(e, () => sets(e, from, 1000))).toBe(
      "Your weekly limit is already 1,000 tokens this week only, and only warns. Nothing was " +
        "changed.",
    );
    e.end(from.turnId);
    // Once that week is over there is no limit, so any number is a first one.
    e.set(WEEK.to + HOUR);
    expect(await sets(e, e.asked(), 9000)).toContain("9,000 tokens every week, and pauses");
    expect(lines(e)[1]?.weekLowered).toMatchObject({ from: null, to: 9000 });
  });

  it("#4659: its own command never raises or removes its limit, makes it a warning or holds it for one week, and the same number changes nothing", async () => {
    const e = counted();
    const from = e.asked();
    expect(await nothingWritten(e, () => sets(e, from, 0))).toBe(
      "You have no weekly limit. Nothing was changed.",
    );
    e.limit({ tokens: 2_000_000 });
    for (const tokens of [2_000_001, 0]) {
      const raise = { botId: "otto", ...from, setting: "week", tokens };
      const refused = async () => e.send("bot.run-setting.change", raise).receipt.error;
      expect(await nothingWritten(e, refused)).toBe(ONLY(MILLIONS).refused);
    }
    expect(await nothingWritten(e, () => sets(e, from, 2_000_000))).toBe(
      `Your weekly limit is already ${MILLIONS} Nothing was changed.`,
    );
    // The tool takes the number alone, and its command refuses the rest.
    expect(Object.keys(setWeekLimit.input)).toEqual(["tokens"]);
    for (const more of [{ pause: false }, { once: true }]) {
      const change = { botId: "otto", ...from, setting: "week", tokens: 1000, ...more };
      const refused = async () => e.send("bot.run-setting.change", change).receipt.error;
      expect(await nothingWritten(e, refused)).toBe(ONLY(MILLIONS).refused);
      e.limit(null);
      expect(await nothingWritten(e, refused)).toBe(
        "Only a person can raise or remove your weekly limit, or change what it does or how long " +
          "it holds. You have none now. Nothing was changed.",
      );
      e.limit({ tokens: 2_000_000 });
    }
    expect(lines(e)).toEqual([]);
  });

  it("#4659: a number outside the range is refused in the dialog's words", async () => {
    const e = counted();
    const from = e.asked();
    for (const tokens of [999, 1_000_000_000_001, 1500.5, -1])
      expect(await nothingWritten(e, () => sets(e, from, tokens))).toEqual({
        refused: "Use a whole number from 1,000 to 1,000,000,000,000. Nothing was changed.",
      });
    await sets(e, from, 1_000_000_000_000);
    await sets(e, from, 1000);
    expect(e.shown()?.tokens).toBe(1000);
  });

  it("#4659: only the run a person's own message began may set it: not a routine's, one a person wrote into, another bot's, or a late call", async () => {
    const e = counted();
    e.limit({ tokens: 2_000_000 });
    const id = (
      e.commit("checkin.create", {
        botId: "otto",
        name: "Look",
        text: "Look around.",
        schedule: HOURLY,
        target: "one-task",
      }).events[0]?.payload.checkIn as CheckIn
    ).id;
    const run = e.fire(id);
    const routine = { taskId: run.taskId!, turnId: run.turnId! };
    e.begin(routine.turnId);
    expect(await nothingWritten(e, () => sets(e, routine, 1000))).toEqual(NOT_ASKED);
    const joined = e.commit("message.send", { taskId: routine.taskId, text: "A thousand" });
    expect(joined.events[0]?.payload).toMatchObject({ turnId: routine.turnId, status: "steered" });
    expect(await sets(e, routine, 1000)).toEqual(NOT_ASKED);
    e.end(routine.turnId);

    const startedBy = { botId: "fern", ...e.asked("fern"), tool: "message_bot" };
    const theirs = e.commit("task.start", { botId: "otto", text: "A thousand", startedBy });
    const there = { taskId: String(theirs.events[0]?.taskId), turnId: e.begun(theirs.events) };
    e.begin(there.turnId);
    expect(await sets(e, there, 1000)).toEqual(NOT_ASKED);

    // The routine's late call, in the person's run that follows it in the same chat.
    const mine = e.asked("otto", routine.taskId);
    expect(await sets(e, routine, 1000)).toEqual(NOT_ASKED);
    expect(e.shown()?.tokens).toBe(2_000_000);
    await sets(e, mine, 1000);
    expect(e.shown()?.tokens).toBe(1000);
    e.end(mine.turnId);
    // A raise asks on a card, which a run that is over can't put up.
    expect(await sets(e, mine, 1000 + 1)).toEqual({ refused: STOPPED });
    expect(e.shown()?.tokens).toBe(1000);
    // The engine's own command: no client can send it.
    expect(commandScope("bot.run-setting.change")).toBeUndefined();
  });

  it("#4659: a bot whose agent doesn't say what a run used can't have one, and is told of the daily run limit", async () => {
    const e = counted();
    e.raw((db) =>
      db.exec(`UPDATE bots SET subscription = 'kiro', subscription_chosen = 1, model = 'auto',
        model_subscription = 'kiro' WHERE id = 'kit'`),
    );
    const from = e.asked("kit");
    expect(await sets(e, from, 1000, "kit")).toEqual({
      refused:
        "Kiro doesn't say how many tokens a run used, so a weekly limit can't be held there. Use " +
        "the daily run limit instead. Nothing was changed.",
    });
    expect(e.shown("kit")).toBeNull();
    expect(lines(e, "kit")).toEqual([]);
  });

  it("#4659: a number already reached pauses new work at once, and this run finishes", async () => {
    const e = counted();
    e.ran(1000);
    const from = e.asked();
    expect(await sets(e, from, 1000)).toBe(
      "Your weekly limit is now 1,000 tokens every week, and pauses new work. You have used 1,000 " +
        `tokens this week, which ends ${ends}. That reaches the limit, so new work pauses now. ` +
        "This run still finishes.",
    );
    const other = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    expect(e.send("message.send", { taskId: other, text: "Go" }).receipt).toMatchObject({
      status: "refused",
      error: REACHED,
    });
    expect(e.commit("message.send", { taskId: from.taskId, text: "Also" }).events[0]).toMatchObject(
      { payload: { turnId: from.turnId, status: "steered" } },
    );
    e.end(from.turnId, 100);
    expect(e.week()).toMatchObject({ used: 1100, reached: true });
  });

  it("#4659: runs that said nothing of what they used, or came before counting began this week, make it at least that many", async () => {
    const said = "You have used at least 500 tokens this week";
    const e = counted();
    e.ran(500);
    e.end(e.asked().turnId);
    expect(await sets(e, e.asked(), 1000)).toContain(said);
    const begun = engine();
    begun.ran(500);
    expect(await sets(begun, begun.asked(), 1000)).toContain(said);
  });

  it("#4659: Undo puts back exactly what was there, newest first: another number, a warning for this week with its end, or none", async () => {
    const e = counted();
    const from = e.asked();
    for (const tokens of [3000, 2000]) await sets(e, from, tokens);
    expect(undo(e, 0)).toMatchObject({ status: "refused", error: SETTING_CHANGED_SINCE });
    expect(undo(e, 1).status).toBe("accepted");
    expect(e.shown()).toEqual({ tokens: 3000, pause: true, held: true });
    expect(lines(e).map(({ weekLowered }) => weekLowered?.undone)).toEqual([false, true]);
    expect(undo(e, 1)).toMatchObject({ status: "refused", error: SETTING_NOTHING_TO_UNDO });
    expect(undo(e, 0).status).toBe("accepted");
    expect(e.shown()).toBeNull();

    e.limit({ tokens: 5000, pause: false, once: true });
    const was = e.shown();
    await sets(e, from, 4000);
    e.set(WEEK.to - HOUR);
    expect(undo(e, 2).status).toBe("accepted");
    expect(e.shown()).toEqual(was);
    expect(commandScope("bot.run-setting.undo")).toBe("manage");
  });

  it("#4659: a one-week limit keeps the end it had, through a lowering and its Undo, whatever week the engine's clock would give it now", async () => {
    const e = counted();
    e.limit({ tokens: 5000, once: true });
    // As a computer whose time zone changed since: that week ends at another instant now.
    const until = WEEK.to - 5 * HOUR;
    e.raw((db) => db.prepare("UPDATE bots SET week_until = ? WHERE id = 'otto'").run(until));
    await sets(e, e.asked(), 1000);
    expect(e.shown()).toEqual({ tokens: 1000, pause: true, until, held: true });
    expect(undo(e).status).toBe("accepted");
    expect(e.shown()).toEqual({ tokens: 5000, pause: true, until, held: true });
  });

  it("#4659: once the week a one-week limit held for is over, Undo says so and starts no new one", async () => {
    const e = counted();
    e.limit({ tokens: 5000, once: true });
    await sets(e, e.asked(), 1000);
    e.set(WEEK.to);
    expect(undo(e)).toMatchObject({
      status: "refused",
      error: "That limit was for one week only, and that week is over.",
    });
    expect(e.week().limit).toBeNull();
    expect(lines(e)[0]!.weekLowered!.undone).toBe(false);
  });

  it("#4659: Undo never replaces what a person set since, even the same number again or only what it does", async () => {
    const e = counted();
    const from = e.asked();
    await sets(e, from, 1000);
    e.limit({ tokens: 1000, pause: false });
    expect(undo(e)).toMatchObject({ status: "refused", error: SETTING_CHANGED_SINCE });
    e.limit({ tokens: 1000 });
    expect(undo(e)).toMatchObject({ status: "refused", error: SETTING_CHANGED_SINCE });
    expect(e.shown()).toEqual({ tokens: 1000, pause: true, held: true });
    expect(lines(e)[0]!.weekLowered!.undone).toBe(false);
    // The daily run limit is another setting: a change of it is no newer change of this one.
    e.limit(null);
    await sets(e, from, 1000);
    e.commit("bot.update", { botId: "otto", runsADay: 5 });
    expect(undo(e, 1).status).toBe("accepted");
    expect(e.shown()).toBeNull();
  });
});

describe("a weekly limit as the bot changes", () => {
  it("#4659: a copy and a bot it makes have the same limit and count from nothing; a removed bot restored keeps both", () => {
    const e = engine();
    e.ran(1000);
    e.limit({ tokens: 1000 });
    const copy = e.commit("bot.duplicate", { botId: "otto", name: "Otto two" }).receipt.made[0]!;
    const taskId = e.main();
    const sent = e.commit("message.send", { taskId, text: "Go", pastWeekLimit: true });
    e.begin(e.begun(sent.events));
    const made = e.commit("bot.make", { botId: "otto", taskId, name: "Scout", job: "Looks." });
    const reserved = made.events.find((event) => event.kind === "bot.reserved");
    const scout = (reserved?.payload.bot as { id: string }).id;
    for (const id of [copy, scout]) {
      expect(e.record().view((state) => state.bot(id))?.weekLimit).toEqual({
        tokens: 1000,
        pause: true,
        until: null,
      });
      expect(e.week(id).used).toBe(0);
    }
    e.raw((db) => db.exec("UPDATE bots SET status = 'removed' WHERE id = 'otto'"));
    e.raw((db) => db.exec("UPDATE bots SET status = 'ready' WHERE id = 'otto'"));
    expect(e.week()).toMatchObject({ used: 1000, limit: { tokens: 1000 } });
  });

  it("#4659: a record from before the limit opens with no bot limited, and the runs of the week counted", () => {
    const e = engine();
    e.ran(1000);
    e.reopen((db) => {
      recordAt(db, WEEK_LIMIT_MIGRATION - 1);
      const columns = db.prepare("SELECT name FROM pragma_table_info('bots')").all();
      expect(columns.map(({ name }) => name)).not.toContain("week_tokens");
    });
    expect(e.shown()).toBeNull();
    expect(e.week()).toMatchObject({ used: 1000, limit: null });
    e.limit({ tokens: 1000 });
    expect(e.send("message.send", { taskId: e.main(), text: "Go" }).receipt.error).toBe(REACHED);
  });
});
