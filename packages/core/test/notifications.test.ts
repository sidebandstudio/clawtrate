import { describe, expect, it } from "vitest";
import {
  createNotifier,
  CUT_OFF_NOTICE,
  inQuietHours,
  MAX_NOTICE_BODY_CHARS,
  MAX_NOTICE_LINE_CHARS,
  MAX_NOTICES_SHOWN,
  MAX_REQUESTS_TOLD,
  NOTICE_SETTLE_MS,
  NOTICE_WORDS,
  noticesBetween,
  noticeStillOpens,
  notTriedNotice,
  noticeRequestOpen,
  requestSettled,
  notifyTaskListed,
  QUIET_HOURS_DEFAULT,
  taskNotifies,
  TIME_LIMIT_NOTICE,
  routinesEnded,
  waitingNotices,
  waitingWords,
  type NoticeState,
  type NoticeView,
  type QuietHours,
  type TaskNotice,
  type TaskNotifyChoice,
} from "../src/notifications.ts";
import type { Task } from "../src/types.ts";

const GATEWAY = "a".repeat(64);
const VIEW: NoticeView = { onScreenBot: null, focused: false, off: [] };

function task(key: string, init: Partial<Task> = {}): Task {
  return {
    key,
    botId: key.split(":")[1]!,
    sessionId: `s-${key}`,
    title: "Plan the launch",
    preview: null,
    updatedAt: 1,
    status: "idle",
    unread: false,
    ...init,
  };
}

function state(
  tasks: Record<string, Task[]>,
  options: {
    gatewayId?: string | null;
    url?: string;
    status?: "connected" | "disconnected";
    /** Where the rows shown were read; by default on this connection of this gateway. */
    read?: { gatewayId: string | null; connectedAt: number } | null;
    connectedAt?: number;
    botName?: string;
    /** Where the bot list shown was read; by default where the rows were. */
    botsRead?: { gatewayId: string | null; connectedAt: number } | null;
  } = {},
): NoticeState {
  const gatewayId = options.gatewayId === undefined ? GATEWAY : options.gatewayId;
  const connectedAt = options.connectedAt ?? 1;
  const read = options.read === undefined ? { gatewayId, connectedAt } : options.read;
  const botsRead = options.botsRead === undefined ? read : options.botsRead;
  return {
    connection: {
      status: options.status ?? "connected",
      gatewayUrl: options.url ?? "ws://127.0.0.1:18790",
      gatewayId,
      target: 1,
      connectedAt,
    },
    discovery: {
      tasksRead: read && { ...read, target: 1 },
      botsRead: botsRead && { ...botsRead, target: 1 },
    },
    bots: [
      { id: "marlow", name: options.botName ?? "Marlow" },
      { id: "pip", name: "Pip" },
    ],
    tasksByBot: tasks,
  } as unknown as NoticeState;
}

const A = "agent:marlow:a";
const B = "agent:pip:b";
const running = (key = A, init: Partial<Task> = {}) => task(key, { status: "running", ...init });
const one = (key: string, each: Task) => ({ [key.split(":")[1]!]: [each] });
const between = (before: Task, after: Task, view: NoticeView = VIEW) =>
  noticesBetween(state(one(before.key, before)), state(one(after.key, after)), view);

describe("what notifies (docs/design/notifications.md, section 3)", () => {
  it("#7244: a live event and the same question after quiet hours carry the same lifetime", () => {
    const question = task(A, {
      status: "waiting",
      waitingFor: "question",
      asking: { requestId: "q", kind: "question", prompt: "Key?", createdAt: 1, endsWithRun: true },
    });
    const expected = { requestId: "q", endsWithRun: true };
    expect(between(running(), question)[0]).toMatchObject(expected);
    expect(waitingNotices(state(one(A, question)))?.[0]?.notice).toMatchObject(expected);
  });

  it("F-204 a run that ends says Finished., under the bot's name, with the task's name", () => {
    const [notice, ...rest] = between(running(), task(A, { status: "done" }));
    expect(rest).toEqual([]);
    expect(notice).toEqual({
      event: "finished",
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: A,
      sessionId: `s-${A}`,
      card: null,
      title: "Marlow",
      body: "Plan the launch\nFinished.",
    });
  });

  it("#7751: a word of a reply looks at no chat for news, and one chat's news looks at each once", () => {
    let reads = 0;
    const counted = (at: number, init: Partial<Task> = {}): Task => {
      const key = `${A}-${at}`;
      return Object.defineProperty(task(key, init), "key", {
        enumerable: true,
        get() {
          reads += 1;
          return key;
        },
      });
    };
    const chats = Array.from({ length: 100 }, (_, at) => counted(at));
    chats[99] = counted(99, { status: "running" });
    const before = state({ marlow: chats });
    reads = 0;
    expect(noticesBetween(before, { ...before }, VIEW)).toEqual([]);
    expect(reads).toBe(0);

    const after = { ...before, tasksByBot: { marlow: chats.with(99, counted(99)) } };
    after.tasksByBot.marlow[99]!.status = "done";
    reads = 0;
    expect(noticesBetween(before, after, VIEW).map(({ event }) => event)).toEqual(["finished"]);
    expect(reads).toBeLessThan(1_000);

    // A whole run between two lists is told, though the rows are the same.
    const same = state({ marlow: [task(A, { status: "done" })] });
    const news = noticesBetween(same, { ...same, taskNews: [A] }, VIEW);
    expect(news.map(({ event }) => event)).toEqual(["finished"]);
  });

  it("F-204 a bot's main conversation has no task name: the text alone", () => {
    const [notice] = between(
      running(A, { isMain: true }),
      task(A, { status: "done", isMain: true }),
    );
    expect(notice?.body).toBe("Finished.");
  });

  it("#5612: a failed run is told once, whatever becomes of its message's wait for the reset", () => {
    const failed = task(A, { status: "failed" });
    const waits = task(A, { status: "idle", waitsForReset: true });
    expect(between(running(), failed)).toHaveLength(1);
    expect(between(failed, waits)).toEqual([]);
    // Cancelled, missed or not sent.
    expect(between(waits, failed)).toEqual([]);
    // Between two lists it failed and was asked for again: that it failed is still told.
    expect(between(running(), waits).map(({ event }) => event)).toEqual(["failed"]);
    // It went, and used the plan up again.
    expect(between(waits, running())).toEqual([]);
    expect(between(running(), failed)).toHaveLength(1);
  });

  it("F-204 a question says Has a question for you., and goes to its card", () => {
    const [notice] = between(
      running(),
      task(A, { status: "waiting", waitingFor: "question", waitingSince: 10 }),
    );
    expect(notice?.body).toBe("Plan the launch\nHas a question for you.");
    expect(notice?.card).toBe("question");
    expect(notice?.event).toBe("question");
  });

  it("F-204 an approval says Needs your approval., and goes to its card", () => {
    const [notice] = between(
      running(),
      task(A, { status: "waiting", waitingFor: "approval", waitingSince: 10 }),
    );
    expect(notice?.body).toBe("Plan the launch\nNeeds your approval.");
    expect(notice?.card).toBe("approval");
  });

  it("F-204 a failure says Couldn't finish.", () => {
    const [notice] = between(running(), task(A, { status: "failed" }));
    expect(notice?.body).toBe("Plan the launch\nCouldn't finish.");
    expect(notice?.event).toBe("failed");
    expect(notice?.card).toBeNull();
  });

  it("F-046: a run whose machine disconnected before its end was known says only that, never that it failed", () => {
    const [notice] = between(running(), task(A, { status: "failed", cutOff: true }));
    expect(notice?.body).toBe(`Plan the launch\n${CUT_OFF_NOTICE}`);
    expect(CUT_OFF_NOTICE).toBe("Disconnected. We couldn't confirm how this run ended.");
    expect(notice?.event).toBe("failed");
    // A long name is cut so the body keeps to its bound.
    const [long] = between(
      running(),
      task(A, { status: "failed", cutOff: true, title: "w".repeat(400) }),
    );
    expect(Array.from(long!.body).length).toBeLessThanOrEqual(MAX_NOTICE_BODY_CHARS);
    expect(long!.body.endsWith(`…\n${CUT_OFF_NOTICE}`)).toBe(true);
  });

  it("#7370: a run stopped at the time limit says so, once, and one the person stopped says nothing", () => {
    const limited = task(A, { status: "stopped", endedAs: "time-limit" });
    const [notice, ...rest] = between(running(), limited);
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({ event: "failed", card: null });
    expect(notice?.body).toBe(`Plan the launch\n${TIME_LIMIT_NOTICE}`);
    expect(TIME_LIMIT_NOTICE).toBe("Stopped at the time limit.");
    expect(between(running(), task(A, { status: "stopped" }))).toEqual([]);
    expect(between(limited, { ...limited, updatedAt: 2 })).toEqual([]);
    // Another person's chat, or its bot switched off.
    expect(between(running(), { ...limited, cantWrite: true })).toEqual([]);
    expect(between(running(), limited, { ...VIEW, off: ["marlow"] })).toEqual([]);
  });

  it("#7371: a run that only handed its work on says nothing, and the task that does it says it finished", () => {
    const handed = task(A, { status: "done", endedAs: "handed-on" });
    expect(between(running(), handed)).toEqual([]);
    // Its own next run does.
    expect(
      between(running(A, { endedAs: "handed-on" }), task(A, { status: "done" })),
    ).toMatchObject([{ event: "finished" }]);
    // Also while an earlier run's question keeps the chat waiting: only that is told.
    const asking = { requestId: "q1", kind: "question", prompt: "Which?", createdAt: 1 } as const;
    const waits = { status: "waiting", waitingFor: "question", asking } as const;
    const lastRun = { id: "r2", status: "done" } as const;
    const after = task(A, { ...waits, lastRun, endedAs: "handed-on" });
    expect(between(running(), after).map(({ event }) => event)).toEqual(["question"]);
    expect(between(task(A, waits), after)).toEqual([]);
  });

  it("#7387: a promised try that wasn't made is told once, by its time, and opens its chat", () => {
    const at = new Date(2026, 11, 29, 3, 0).getTime();
    const clock = { locale: "en-US", hour12: true };
    const waits = task(A, { status: "idle", waitsForReset: true });
    const missed = task(A, { status: "failed", notTriedAgain: { turnId: "r1", at } });
    const view = { ...VIEW, clock, now: at + 1 };
    const [notice, ...rest] = between(waits, missed, view);
    // Not once more that it failed: that was told as it did.
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({ event: "failed", taskKey: A, card: null });
    expect(notice?.body).toBe("Plan the launch\nNot tried again at 3:00 AM.");
    // Given up before its time, as when its subscription's folder is found moved.
    expect(between(waits, missed, { ...view, now: at - 1 })[0]?.body).toBe(
      "Plan the launch\nThe try at 3:00 AM was cancelled.",
    );
    const day = { locale: "en-GB", hour12: false };
    expect(notTriedNotice(at, at, day)).toBe("Not tried again at 03:00.");
    // On another day than its own, with the day.
    const DAY = 24 * 60 * 60_000;
    expect(notTriedNotice(at, at + DAY, clock)).toBe("Not tried again at Dec 29, 3:00 AM.");
    expect(notTriedNotice(at, at - DAY, clock)).toBe("The try at Dec 29, 3:00 AM was cancelled.");
    expect(between(missed, { ...missed, updatedAt: 2 }, view)).toEqual([]);
    expect(between(missed, waits, view)).toEqual([]);
    const next = { ...missed, notTriedAgain: { turnId: "r2", at } };
    expect(between(waits, next, view)).toHaveLength(1);
    // Its bot was moved, which the person was told of then (#7448).
    const moved = { ...missed, notTriedAgain: { turnId: "r1", at, moved: true as const } };
    expect(between(waits, moved, view)).toEqual([]);
    // Another person's chat, its bot switched off, or a chat first seen.
    expect(between(waits, { ...missed, cantWrite: true }, view)).toEqual([]);
    expect(between(waits, missed, { ...view, off: ["marlow"] })).toEqual([]);
    expect(noticesBetween(state({}), state(one(A, missed)), view)).toEqual([]);
  });

  it("F-204 a notification carries no words of a bot or a gateway: names made one bounded line, and one of four sentences", () => {
    expect(Object.values(NOTICE_WORDS)).toEqual([
      "Finished.",
      "Needs your approval.",
      "Has a question for you.",
      "Couldn't finish.",
    ]);
    const title = `Plan\u0007 the\r\nlaunch\u2028now\u0000 ${"w".repeat(400)}`;
    const before = state(one(A, running(A, { title })), {
      botName: `Mar\nlow\u001b[2J${"m".repeat(300)}`,
    });
    for (const after of [
      task(A, { status: "waiting", waitingFor: "question", title }),
      task(A, { status: "failed", title }),
    ]) {
      const [notice] = noticesBetween(
        before,
        state(one(A, after), { botName: `Mar\nlow\u001b[2J${"m".repeat(300)}` }),
        VIEW,
      );
      const [name, sentence, ...rest] = notice!.body.split("\n");
      expect(rest).toEqual([]);
      expect(Object.values(NOTICE_WORDS)).toContain(sentence);
      expect(name!.startsWith("Plan the launch now ")).toBe(true);
      expect(name!.endsWith("…")).toBe(true);
      expect(Array.from(notice!.body).length).toBeLessThanOrEqual(MAX_NOTICE_BODY_CHARS);
      expect(notice!.title.startsWith("Mar low [2J")).toBe(true);
      expect(Array.from(notice!.title)).toHaveLength(MAX_NOTICE_LINE_CHARS);
      for (const text of [notice!.title, name!]) expect(text).not.toMatch(/[\p{Cc}\p{Zl}\p{Zp}]/u);
    }
    expect(MAX_NOTICE_BODY_CHARS).toBe(
      MAX_NOTICE_LINE_CHARS +
        1 +
        Math.max(...Object.values(NOTICE_WORDS).map((each) => each.length)),
    );
  });

  it("F-204 names lose every format character; a name with nothing else is as none", () => {
    const marks = "\u202e\u2066\u200b\u200d\u2069\u202c\ufeff\u00ad";
    const [notice] = noticesBetween(
      state(one(A, running(A, { title: `Pl${marks}an` })), { botName: `Mar${marks}low` }),
      state(one(A, task(A, { status: "done", title: `Pl${marks}an` })), {
        botName: `Mar${marks}low`,
      }),
      VIEW,
    );
    expect(notice?.title).toBe("Marlow");
    expect(notice?.body).toBe("Plan\nFinished.");
    // Nothing but marks: the bot is named by its id, and the task's name line is left out.
    const [bare] = noticesBetween(
      state(one(A, running(A, { title: marks })), { botName: marks }),
      state(one(A, task(A, { status: "done", title: marks })), { botName: marks }),
      VIEW,
    );
    expect(bare?.title).toBe("marlow");
    expect(bare?.body).toBe("Finished.");
  });

  it("F-204 a bot's name only from a bot list read on the connection its task was read on; else Clawtrate", () => {
    const before = state(one(A, running()));
    // Another gateway answering at the same address listed its tasks and not its bots: the name
    // shown is the earlier gateway's, so it isn't used.
    for (const botsRead of [
      { gatewayId: "b".repeat(64), connectedAt: 1 },
      { gatewayId: GATEWAY, connectedAt: 0 },
      { gatewayId: null, connectedAt: 1 },
      null,
    ]) {
      const [notice] = noticesBetween(
        before,
        state(one(A, task(A, { status: "done" })), { botsRead }),
        VIEW,
      );
      expect(notice?.title).toBe("Clawtrate");
      expect(notice?.body).not.toContain("Marlow");
    }
    const [named] = noticesBetween(before, state(one(A, task(A, { status: "done" }))), VIEW);
    expect(named?.title).toBe("Marlow");
  });

  it("#7279: a missing list leaves a request unconfirmed unless the current question names it", () => {
    const request = {
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: A,
      sessionId: `s-${A}`,
      requestId: "first",
    };
    const asking = (requestId: string) =>
      task(A, {
        status: "waiting",
        asking: { requestId, kind: "question", prompt: "Which notes?", createdAt: 1 },
      });
    for (const row of [running(), asking("second")]) {
      const now = state(one(A, row));
      expect(noticeRequestOpen(request, now)).toBeUndefined();
      expect(requestSettled(request, now)).toBe(false);
    }
    expect(noticeRequestOpen(request, state(one(A, asking("first"))))).toBe(true);
    expect(
      noticeRequestOpen(request, state(one(A, asking("first")), { read: null })),
    ).toBeUndefined();
    expect(
      noticeRequestOpen(
        request,
        state(one(A, { ...asking("second"), openRequests: ["first", "second"] })),
      ),
    ).toBe(true);
    expect(
      noticeRequestOpen(request, state(one(A, { ...asking("first"), openRequests: [] }))),
    ).toBe(false);
  });

  it("F-207 a chosen notice still opens only while its gateway's rows are this connection's and its key holds that session", () => {
    const target = {
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: A,
      sessionId: `s-${A}`,
      card: null,
    };
    expect(noticeStillOpens(target, state(one(A, running())))).toBe(true);
    expect(noticeStillOpens(target, state(one(A, running(A, { sessionId: "s-new" }))))).toBe(false);
    expect(noticeStillOpens(target, state({}))).toBe(false);
    expect(noticeStillOpens(target, state(one(A, running()), { gatewayId: "b".repeat(64) }))).toBe(
      false,
    );
    expect(
      noticeStillOpens(
        target,
        state(one(A, running()), { read: { gatewayId: GATEWAY, connectedAt: 0 } }),
      ),
    ).toBe(false);
    expect(noticeStillOpens(target, state(one(A, running()), { status: "disconnected" }))).toBe(
      false,
    );
  });

  it("F-204 never notifies: a run starting, a stop, a task staying as it was, a second question", () => {
    expect(between(task(A), running())).toEqual([]);
    expect(between(running(), task(A, { status: "stopped" }))).toEqual([]);
    expect(between(running(), task(A, { status: "idle" }))).toEqual([]);
    expect(between(task(A, { status: "done" }), task(A, { status: "done" }))).toEqual([]);
    expect(between(task(A, { status: "idle" }), task(A, { status: "done" }))).toEqual([]);
    expect(between(task(A, { status: "failed" }), task(A, { status: "failed" }))).toEqual([]);
    const waiting = task(A, { status: "waiting", waitingFor: "question", waitingSince: 1 });
    expect(between(waiting, { ...waiting, waitingSince: 2 })).toEqual([]);
  });

  it("F-204 never notifies for a task first seen, another gateway, or a connection not up", () => {
    const done = task(A, { status: "done" });
    expect(noticesBetween(state({}), state(one(A, done)), VIEW)).toEqual([]);
    expect(noticesBetween(state({ marlow: [] }), state(one(A, done)), VIEW)).toEqual([]);
    const before = state(one(A, running()));
    expect(
      noticesBetween(before, state(one(A, done), { gatewayId: "b".repeat(64) }), VIEW),
    ).toEqual([]);
    expect(noticesBetween(before, state(one(A, done), { gatewayId: null }), VIEW)).toEqual([]);
    expect(noticesBetween(before, state(one(A, done), { status: "disconnected" }), VIEW)).toEqual(
      [],
    );
    expect(
      noticesBetween(
        state(one(A, running()), { status: "disconnected" }),
        state(one(A, done)),
        VIEW,
      ),
    ).toEqual([]);
  });
});

describe("a run between two lists of the engine", () => {
  const listed = (tasks: Task[], taskNews?: readonly string[]) => ({
    ...state({ marlow: tasks }),
    ...(taskNews && { taskNews }),
  });
  const events = (before: NoticeState, after: NoticeState) =>
    noticesBetween(before, after, VIEW).map(({ taskKey, event, requestId }) => [
      taskKey,
      event,
      ...(requestId === undefined ? [] : [requestId]),
    ]);
  const asks = task(A, {
    status: "waiting",
    waitingFor: "question",
    asking: { requestId: "q1", kind: "question", prompt: "Which?", createdAt: 1 },
  });

  it("#5332: a chat first listed with its run over, failed or waiting notifies as any other, and only for news", () => {
    const cases: [Task, unknown[]][] = [
      [task(A, { status: "done" }), [A, "finished"]],
      [task(A, { status: "failed" }), [A, "failed"]],
      [asks, [A, "question", "q1"]],
    ];
    for (const [first, notice] of cases) {
      expect(events(listed([]), listed([first], [A]))).toEqual([notice]);
      // Its bot is as new as the chat.
      expect(events(state({}), listed([first], [A]))).toEqual([notice]);
      // Brought back from the archive, or first shown to this person.
      expect(events(listed([]), listed([first]))).toEqual([]);
      expect(events(listed([]), listed([first], [B]))).toEqual([]);
    }
    expect(events(listed([]), listed([running()], [A]))).toEqual([]);
    expect(events(listed([]), listed([task(A, { status: "stopped" })], [A]))).toEqual([]);
    const anothers = task(A, { status: "done", cantWrite: true });
    expect(events(listed([]), listed([anothers], [A]))).toEqual([]);
  });

  it("#5332: a chat whose next run ended as the one before notifies again, once", () => {
    for (const [status, event] of [
      ["done", "finished"],
      ["failed", "failed"],
    ] as const) {
      const row = task(A, { status });
      const after = listed([row], [A]);
      expect(events(listed([row], [A]), after)).toEqual([[A, event]]);
      expect(events(listed([task(A)]), after)).toEqual([[A, event]]);
      // The same list still: only a message or the title came since.
      expect(events(after, { ...after, tasksByBot: { marlow: [{ ...row, title: "B" }] } })).toEqual(
        [],
      );
    }
    // Another run ended, and the question asked before it still waits.
    expect(events(listed([asks]), listed([asks], [A]))).toEqual([]);
  });
});

describe("who is looking (section 2)", () => {
  const before = state({ marlow: [running(A)], pip: [running(B)] });
  const after = state({
    marlow: [task(A, { status: "done" })],
    pip: [task(B, { status: "done" })],
  });

  it("F-204 a run that finished is silent for the bot on screen in a focused window; every other bot's notifies", () => {
    const shown = noticesBetween(before, after, { onScreenBot: "marlow", focused: true, off: [] });
    expect(shown.map((each) => each.botId)).toEqual(["pip"]);
  });

  it("#7372 F-204: a focused window silences the chat on screen; in the bot's other chats what needs the person notifies, and a finished run doesn't", () => {
    const OTHER = "agent:marlow:other";
    const chats = (each: (key: string) => Task) => state({ marlow: [each(A), each(OTHER)] });
    const shown = (init: Partial<Task>, view: Partial<NoticeView> = {}) =>
      noticesBetween(
        chats((key) => running(key)),
        chats((key) => task(key, init)),
        { ...VIEW, onScreenBot: "marlow", onScreenTask: A, focused: true, ...view },
      ).map((each) => each.taskKey);
    const needs: Partial<Task>[] = [
      { status: "waiting", waitingFor: "question" },
      { status: "waiting", waitingFor: "approval" },
      { status: "failed" },
    ];
    for (const init of needs) {
      expect(shown(init)).toEqual([OTHER]);
      // The bot is open with no chat of its own on screen yet.
      expect(shown(init, { onScreenTask: null })).toEqual([A, OTHER]);
      expect(shown(init, { focused: false })).toEqual([A, OTHER]);
      expect(shown(init, { off: ["marlow"] })).toEqual([]);
    }
    expect(shown({ status: "done" })).toEqual([]);
    expect(shown({ status: "done" }, { focused: false })).toEqual([A, OTHER]);
  });

  it("#3535: the live call's completion stays quiet, but questions, failures and other tasks still notify", () => {
    for (const focused of [true, false]) {
      const shown = noticesBetween(before, after, {
        onScreenBot: null,
        focused,
        off: [],
        calling: A,
      });
      const view = { ...VIEW, focused, calling: A };
      expect(
        between(running(), task(A, { status: "waiting", waitingFor: "question" }), view),
      ).toHaveLength(1);
      expect(between(running(), task(A, { status: "failed" }), view)).toHaveLength(1);
      expect(shown.map((each) => each.taskKey)).toEqual([B]);
    }
  });

  it("F-204 a window in the background silences nothing, the bot on screen included", () => {
    const shown = noticesBetween(before, after, { onScreenBot: "marlow", focused: false, off: [] });
    expect(shown.map((each) => each.botId)).toEqual(["marlow", "pip"]);
  });

  it("F-202 a bot switched off on this device makes no notification; the others still do", () => {
    const shown = noticesBetween(before, after, {
      onScreenBot: null,
      focused: false,
      off: ["pip"],
    });
    expect(shown.map((each) => each.botId)).toEqual(["marlow"]);
  });
});

describe("one notification per event (section 2)", () => {
  function harness(view: NoticeView = VIEW) {
    const shown: TaskNotice[] = [];
    const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
    const notifier = createNotifier({
      view: () => view,
      show: (notice) => shown.push(notice),
      setTimer: (run, ms) => {
        const timer = { run, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => ((timer as (typeof timers)[number]).cleared = true),
    });
    const fire = () => {
      for (const timer of timers.splice(0)) if (!timer.cleared) timer.run();
    };
    return { shown, timers, notifier, fire };
  }

  it("#7387: a try given up again is told again, and none that a start or a new connection reads", () => {
    const at = new Date(2026, 11, 29, 3, 0).getTime();
    const waits = one(A, task(A, { status: "idle", waitsForReset: true }));
    const missed = one(A, task(A, { status: "failed", notTriedAgain: { turnId: "r1", at } }));
    const { shown, notifier } = harness({ ...VIEW, now: at });
    // One from weeks ago, there on the first list after an update.
    notifier.update(state(missed), true);
    notifier.update(state(missed), true);
    expect(shown).toHaveLength(0);
    // The same message asked for again, and given up again by the same time.
    for (const times of [1, 2]) {
      notifier.update(state(waits), true);
      notifier.update(state(missed), true);
      expect(shown).toHaveLength(times);
    }
    // Given up while the app wasn't connected.
    notifier.update(state(waits), true);
    notifier.update(state(missed, { connectedAt: 2 }), true);
    notifier.update(state(missed, { connectedAt: 2 }), true);
    expect(shown).toHaveLength(2);
  });

  it("F-204 the first state shown makes nothing: it is a reading, not an event", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    fire();
    expect(shown).toEqual([]);
  });

  it("F-204 Finished. waits a moment, then shows once", () => {
    const { shown, timers, notifier, fire } = harness();
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    expect(shown).toEqual([]);
    expect(timers.map((each) => each.ms)).toEqual([NOTICE_SETTLE_MS]);
    fire();
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    fire();
    expect(shown.map((each) => each.body)).toEqual(["Plan the launch\nFinished."]);
  });

  it("F-204 a run that ends and asks at once makes one notification, the question", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    notifier.update(
      state(one(A, task(A, { status: "waiting", waitingFor: "question", waitingSince: 3 }))),
      true,
    );
    fire();
    expect(shown.map((each) => each.event)).toEqual(["question"]);
  });

  it("F-204 a question or an approval shows at once; another task's Finished. still shows", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state({ marlow: [running(A)], pip: [running(B)] }), true);
    notifier.update(
      state({
        marlow: [task(A, { status: "waiting", waitingFor: "approval" })],
        pip: [task(B, { status: "done" })],
      }),
      true,
    );
    expect(shown.map((each) => each.event)).toEqual(["approval"]);
    fire();
    expect(shown.map((each) => each.event)).toEqual(["approval", "finished"]);
  });

  it("#3783: one request is told of once, even asked again after its task moved away and back", () => {
    const { shown, notifier } = harness();
    const asking = (requestId: string) => ({
      status: "waiting" as const,
      waitingFor: "question" as const,
      asking: { requestId, kind: "question" as const, prompt: "Which?", createdAt: 1 },
    });
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, asking("q1")))), true);
    // A message queued meanwhile ran and ended: the same question waits again.
    notifier.update(state(one(A, task(A, { status: "queued" }))), true);
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, asking("q1")))), true);
    expect(shown.map((each) => [each.event, each.requestId])).toEqual([["question", "q1"]]);
    // Another question asked in its place, with no move between, is news of its own.
    notifier.update(state(one(A, task(A, asking("q2")))), true);
    expect(shown.map((each) => each.requestId)).toEqual(["q1", "q2"]);
    // A notice chooses its task and its card, and carries nothing that answers it.
    expect(Object.keys(shown[0]!).sort()).toEqual([
      "body",
      "botId",
      "card",
      "event",
      "gatewayId",
      "requestId",
      "sessionId",
      "taskKey",
      "title",
    ]);
  });

  it("#5349: a question that closes after its run was over tells of no finished run", () => {
    const asking = { requestId: "q1", kind: "question" as const, prompt: "Which?", createdAt: 1 };
    const waits = { status: "waiting" as const, waitingFor: "question" as const };
    const done = task(A, { status: "done" });
    expect(between(task(A, { ...waits, asking }), done)).toEqual([]);
    // Its run still under way: that one finished.
    const live = task(A, { ...waits, asking: { ...asking, live: true } });
    expect(between(live, done).map((each) => each.event)).toEqual(["finished"]);
  });

  it("#3783: [q1, a2, q1] on one task tells of q1 and a2, once each", () => {
    const { shown, notifier } = harness();
    const waits = (requestId: string, kind: "question" | "approval") =>
      task(A, {
        status: "waiting",
        waitingFor: kind,
        asking: { requestId, kind, prompt: "Which?", createdAt: 1 },
      });
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("q1", "question"))), true);
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("a2", "approval"))), true);
    notifier.update(state(one(A, waits("q1", "question"))), true);
    expect(shown.map((each) => each.requestId)).toEqual(["q1", "a2"]);
    // The same request, asked anew in the same task, is told of again only with a new id.
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("q1", "question"))), true);
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("q3", "question"))), true);
    expect(shown.map((each) => each.requestId)).toEqual(["q1", "a2", "q3"]);
  });

  it("#3783: the requests told of are each engine's own, and at most MAX_REQUESTS_TOLD are kept", () => {
    const { shown, notifier } = harness();
    const waits = (requestId: string) =>
      task(A, {
        status: "waiting",
        waitingFor: "question",
        asking: { requestId, kind: "question", prompt: "Which?", createdAt: 1 },
      });
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("q1"))), true);
    // Another engine, at another address, with the same task key and request id: its own.
    const other = { gatewayId: "b".repeat(64), url: "ws://127.0.0.1:18791" };
    notifier.update(state(one(A, running()), other), true);
    notifier.update(state(one(A, waits("q1")), other), true);
    expect(shown.map((each) => [each.gatewayId, each.requestId])).toEqual([
      [GATEWAY, "q1"],
      [other.gatewayId, "q1"],
    ]);
    // Back on the first engine, q1 was told of there.
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("q1"))), true);
    expect(shown).toHaveLength(2);
    // Past the bound the oldest goes: q1 is told of again once that many others were.
    for (let n = 0; n < MAX_REQUESTS_TOLD; n += 1) {
      notifier.update(state(one(A, running())), true);
      notifier.update(state(one(A, waits(`many-${n}`))), true);
    }
    expect(shown).toHaveLength(2 + MAX_REQUESTS_TOLD);
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, waits("q1"))), true);
    expect(shown.at(-1)?.requestId).toBe("q1");
  });

  it("#1414: however many tasks finish together, each Finished. waits, and gives way to its task's question", () => {
    const { shown, timers, notifier, fire } = harness();
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 4 }, (_, at) => `agent:marlow:${at}`);
    const last = keys.at(-1)!;
    const done = keys.map((key) => task(key, { status: "done" }));
    notifier.update(state({ marlow: keys.map((key) => running(key)) }), true);
    notifier.update(state({ marlow: done }), true);
    expect(shown).toEqual([]);
    expect(timers.map((each) => each.ms)).toEqual(keys.map(() => NOTICE_SETTLE_MS));
    // The last of them asks at once: its question is all that is shown of it.
    const asks = task(last, { status: "waiting", waitingFor: "question", waitingSince: 3 });
    notifier.update(state({ marlow: [...done.slice(0, -1), asks] }), true);
    expect(shown.map((each) => [each.taskKey, each.event])).toEqual([[last, "question"]]);
    fire();
    expect(shown.slice(1).map((each) => [each.taskKey, each.event])).toEqual(
      keys.slice(0, -1).map((key) => [key, "finished"]),
    );
  });

  it("F-204 a Finished. isn't shown if its bot is brought on screen or switched off while it waits", () => {
    let view: NoticeView = VIEW;
    const shown: TaskNotice[] = [];
    const timers: (() => void)[] = [];
    const notifier = createNotifier({
      view: () => view,
      show: (notice) => shown.push(notice),
      setTimer: (run) => timers.push(run),
      clearTimer: () => {},
    });
    notifier.update(state({ marlow: [running(A)], pip: [running(B)] }), true);
    notifier.update(
      state({ marlow: [task(A, { status: "done" })], pip: [task(B, { status: "done" })] }),
      true,
    );
    view = { onScreenBot: "marlow", focused: true, off: ["pip"] };
    for (const run of timers.splice(0)) run();
    expect(shown).toEqual([]);
  });

  it("F-204 a Finished. isn't shown once the app is on another gateway or not connected", () => {
    for (const next of [
      state({ marlow: [task(A, { status: "done" })] }, { gatewayId: "b".repeat(64) }),
      state({ marlow: [task(A, { status: "done" })] }, { status: "disconnected" }),
    ]) {
      const { shown, notifier, fire } = harness();
      notifier.update(state(one(A, running())), true);
      notifier.update(state(one(A, task(A, { status: "done" }))), true);
      notifier.update(next, true);
      fire();
      expect(shown).toEqual([]);
    }
  });

  it("F-204 stopping drops the held notices and the state before", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    notifier.stop();
    fire();
    notifier.update(state(one(A, task(A, { status: "failed" }))), true);
    expect(shown).toEqual([]);
  });
});

describe("what choosing a notification opens (section 4)", () => {
  it("F-207 a notice names its gateway, bot, task and card", () => {
    const [notice] = between(running(), task(A, { status: "waiting", waitingFor: "approval" }));
    expect(notice).toMatchObject({
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: A,
      sessionId: `s-${A}`,
      card: "approval",
    });
  });
});

describe("nothing across two gateways, and only what happens while connected (section 3)", () => {
  function harness(view: () => NoticeView = () => VIEW) {
    const shown: TaskNotice[] = [];
    const timers: { run: () => void; cleared: boolean }[] = [];
    const notifier = createNotifier({
      view,
      show: (notice) => shown.push(notice),
      setTimer: (run) => {
        const timer = { run, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => ((timer as (typeof timers)[number]).cleared = true),
    });
    const fire = () => {
      for (const timer of timers.splice(0)) if (!timer.cleared) timer.run();
    };
    return { shown, notifier, fire };
  }
  const done = task(A, { status: "done" });

  it("F-204 rows kept from another gateway or an earlier connection never notify", () => {
    const before = state(one(A, running()));
    for (const read of [
      { gatewayId: "b".repeat(64), connectedAt: 1 },
      { gatewayId: null, connectedAt: 1 },
      { gatewayId: GATEWAY, connectedAt: 0 },
      null,
    ])
      expect(noticesBetween(before, state(one(A, done), { read }), VIEW)).toEqual([]);
    // Both states' rows must be this connection's own.
    expect(
      noticesBetween(state(one(A, running()), { read: null }), state(one(A, done)), VIEW),
    ).toEqual([]);
    expect(noticesBetween(before, state(one(A, done)), VIEW)).toHaveLength(1);
  });

  it("F-204 another gateway at the same address, or another address, starts again and drops what was held", () => {
    for (const away of [
      state(one(A, done), { gatewayId: "b".repeat(64) }),
      state(one(A, done), { url: "ws://127.0.0.1:18791" }),
    ]) {
      const { shown, notifier, fire } = harness();
      notifier.update(state(one(A, running())), true);
      notifier.update(state(one(A, done)), true);
      notifier.update(away, true);
      notifier.update(state(one(A, done)), true);
      fire();
      expect(shown).toEqual([]);
      // Every task is seen anew there: its next move notifies.
      notifier.update(state(one(A, task(A, { status: "failed" }))), true);
      expect(shown.map((each) => each.event)).toEqual(["failed"]);
    }
  });

  it("F-204 what a read on connecting or catching up brings never notifies; an event as it happens does", () => {
    const { shown, notifier } = harness();
    notifier.update(state({ marlow: [running(A)], pip: [running(B)] }), true);
    notifier.update(
      state({
        marlow: [task(A, { status: "waiting", waitingFor: "question" })],
        pip: [running(B)],
      }),
      false,
    );
    expect(shown).toEqual([]);
    notifier.update(
      state({
        marlow: [task(A, { status: "waiting", waitingFor: "question" })],
        pip: [task(B, { status: "waiting", waitingFor: "approval" })],
      }),
      true,
    );
    expect(shown.map((each) => [each.botId, each.event])).toEqual([["pip", "approval"]]);
  });
});

describe("a held Finished. (section 2)", () => {
  it("F-204 is let go the moment its task's status changes at all, whoever is looking", () => {
    let view: NoticeView = VIEW;
    const shown: TaskNotice[] = [];
    const timers: { run: () => void; cleared: boolean }[] = [];
    const notifier = createNotifier({
      view: () => view,
      show: (notice) => shown.push(notice),
      setTimer: (run) => {
        const timer = { run, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => ((timer as (typeof timers)[number]).cleared = true),
    });
    const fire = () => {
      for (const timer of timers.splice(0)) if (!timer.cleared) timer.run();
    };
    // Running again: that change notifies nothing, and the Finished. goes.
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    notifier.update(state(one(A, running())), true);
    fire();
    expect(shown).toEqual([]);
    // Waiting while it is on screen: the question is silenced, and the Finished. goes too.
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    view = { onScreenBot: "marlow", onScreenTask: A, focused: true, off: [] };
    notifier.update(state(one(A, task(A, { status: "waiting", waitingFor: "question" }))), true);
    view = VIEW;
    fire();
    expect(shown).toEqual([]);
    // A read changes it too: what a list read brings lets it go.
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    notifier.update(state(one(A, task(A, { status: "failed" }))), false);
    fire();
    expect(shown).toEqual([]);
  });
});

describe("that very task (section 4)", () => {
  it("F-207 a task without its session's id, or whose key now holds another session, makes none", () => {
    expect(
      between(running(A, { sessionId: null }), task(A, { status: "done", sessionId: null })),
    ).toEqual([]);
    expect(
      between(running(A, { sessionId: "s-1" }), task(A, { status: "done", sessionId: "s-2" })),
    ).toEqual([]);
  });

  it("F-207 a held Finished. whose key now holds another session isn't shown", () => {
    const shown: TaskNotice[] = [];
    const timers: { run: () => void; cleared: boolean }[] = [];
    const notifier = createNotifier({
      view: () => VIEW,
      show: (notice) => shown.push(notice),
      setTimer: (run) => {
        const timer = { run, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => ((timer as (typeof timers)[number]).cleared = true),
    });
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    notifier.update(state(one(A, task(A, { status: "done", sessionId: "s-other" }))), false);
    for (const timer of timers.splice(0)) if (!timer.cleared) timer.run();
    expect(shown).toEqual([]);
  });
});

describe("quiet hours (section 7)", () => {
  const NIGHT: QuietHours = { ...QUIET_HOURS_DEFAULT, on: true };
  // A day on this device's own clock, in its own time zone.
  const at = (hour: number, minute: number, second = 0, day = 30) =>
    new Date(2026, 10, day, hour, minute, second);

  it("F-203 are off by default, from 22:00 to 08:00 once turned on", () => {
    expect(QUIET_HOURS_DEFAULT).toEqual({
      on: false,
      from: { hour: 22, minute: 0 },
      to: { hour: 8, minute: 0 },
    });
    expect(inQuietHours(QUIET_HOURS_DEFAULT, at(23, 0))).toBe(false);
  });

  it("F-203 span midnight by the wall clock: in force from the start's minute, no longer at the end's", () => {
    expect(inQuietHours(NIGHT, at(21, 59, 59))).toBe(false);
    expect(inQuietHours(NIGHT, at(22, 0))).toBe(true);
    expect(inQuietHours(NIGHT, at(23, 59, 59))).toBe(true);
    expect(inQuietHours(NIGHT, at(0, 0))).toBe(true);
    expect(inQuietHours(NIGHT, at(7, 59, 59))).toBe(true);
    expect(inQuietHours(NIGHT, at(8, 0))).toBe(false);
    expect(inQuietHours(NIGHT, at(12, 0))).toBe(false);
    // Within one day too.
    const lunch: QuietHours = {
      on: true,
      from: { hour: 12, minute: 30 },
      to: { hour: 13, minute: 15 },
    };
    expect(inQuietHours(lunch, at(12, 29))).toBe(false);
    expect(inQuietHours(lunch, at(12, 30))).toBe(true);
    expect(inQuietHours(lunch, at(13, 14))).toBe(true);
    expect(inQuietHours(lunch, at(13, 15))).toBe(false);
    expect(inQuietHours(lunch, at(23, 0))).toBe(false);
  });

  it("F-203 a start equal to the end is no quiet hours at all", () => {
    const none: QuietHours = { on: true, from: { hour: 9, minute: 0 }, to: { hour: 9, minute: 0 } };
    for (const hour of [0, 8, 9, 10, 23]) expect(inQuietHours(none, at(hour, 0))).toBe(false);
  });

  function harness() {
    let view: NoticeView = { ...VIEW, quiet: true };
    const shown: TaskNotice[] = [];
    const timers: (() => void)[] = [];
    const notifier = createNotifier({
      view: () => view,
      show: (notice) => shown.push(notice),
      setTimer: (run) => timers.push(run),
      clearTimer: () => {},
    });
    return {
      shown,
      notifier,
      fire: () => {
        for (const run of timers.splice(0)) run();
      },
      set: (next: Partial<NoticeView>) => (view = { ...view, ...next }),
    };
  }

  it("F-368 while they are in force no notification is shown, of any kind", () => {
    const run = harness();
    run.notifier.update(state({ marlow: [running(A)], pip: [running(B)] }), true);
    run.notifier.update(
      state({
        marlow: [task(A, { status: "waiting", waitingFor: "question" })],
        pip: [running(B)],
      }),
      true,
    );
    run.notifier.update(
      state({
        marlow: [task(A, { status: "waiting", waitingFor: "approval" })],
        pip: [task(B, { status: "failed" })],
      }),
      true,
    );
    run.notifier.update(
      state({ marlow: [task(A, { status: "done" })], pip: [task(B, { status: "failed" })] }),
      true,
    );
    run.fire();
    expect(run.shown).toEqual([]);
    // After them, the next move notifies as ever: the states were taken in meanwhile.
    run.set({ quiet: false });
    run.notifier.update(
      state({
        marlow: [task(A, { status: "done" })],
        pip: [task(B, { status: "waiting", waitingFor: "approval" })],
      }),
      true,
    );
    expect(run.shown.map((each) => [each.botId, each.event])).toEqual([["pip", "approval"]]);
  });

  it("F-368 a Finished. waiting its moment as they begin isn't shown", () => {
    const run = harness();
    run.set({ quiet: false });
    run.notifier.update(state(one(A, running())), true);
    run.notifier.update(state(one(A, task(A, { status: "done" }))), true);
    run.set({ quiet: true });
    run.fire();
    expect(run.shown).toEqual([]);
  });
});

describe("a task's own setting (section 8)", () => {
  const before = state({ marlow: [running(A), running("agent:marlow:c")], pip: [running(B)] });
  const after = state({
    marlow: [
      task(A, { status: "waiting", waitingFor: "approval" }),
      task("agent:marlow:c", { status: "waiting", waitingFor: "approval" }),
    ],
    pip: [task(B, { status: "waiting", waitingFor: "approval" })],
  });
  const choice = (
    key: string,
    on: boolean,
    init: Partial<TaskNotifyChoice> = {},
  ): TaskNotifyChoice => ({
    gatewayId: GATEWAY,
    taskKey: key,
    sessionId: `s-${key}`,
    on,
    ...init,
  });

  it("F-367 On and Off take precedence over the bot's switch, for that task alone", () => {
    const shown = noticesBetween(before, after, {
      ...VIEW,
      off: ["marlow"],
      tasks: [choice(A, true), choice(B, false)],
    });
    expect(shown.map((each) => each.taskKey)).toEqual([A]);
  });

  it("F-367 a choice holds only on its gateway and for its session: elsewhere the bot's switch", () => {
    const view = { ...VIEW, off: ["marlow"] };
    for (const other of [
      choice(A, true, { gatewayId: "b".repeat(64) }),
      choice(A, true, { sessionId: "s-earlier" }),
    ]) {
      expect(
        taskNotifies({ ...view, tasks: [other] }, GATEWAY, "marlow", {
          key: A,
          sessionId: `s-${A}`,
        }),
      ).toBe(false);
      expect(
        noticesBetween(before, after, { ...view, tasks: [other] }).map((each) => each.taskKey),
      ).toEqual([B]);
    }
    expect(taskNotifies({ off: [] }, GATEWAY, "marlow", { key: A, sessionId: `s-${A}` })).toBe(
      true,
    );
  });

  it("F-367 the focus rule and quiet hours still apply to a task set to On", () => {
    const tasks = [choice(A, true)];
    const view = { ...VIEW, tasks, onScreenBot: "marlow", onScreenTask: A, focused: true };
    expect(noticesBetween(before, after, view).map((each) => each.taskKey)).toEqual([
      "agent:marlow:c",
      B,
    ]);
    const shown: TaskNotice[] = [];
    const notifier = createNotifier({
      view: () => ({ ...VIEW, tasks, quiet: true }),
      show: (notice) => shown.push(notice),
      setTimer: () => null,
      clearTimer: () => {},
    });
    notifier.update(before, true);
    notifier.update(after, true);
    expect(shown).toEqual([]);
  });

  it("F-367 a held Finished. isn't shown if its task is set to Off while it waits", () => {
    let view: NoticeView = VIEW;
    const shown: TaskNotice[] = [];
    const timers: (() => void)[] = [];
    const notifier = createNotifier({
      view: () => view,
      show: (notice) => shown.push(notice),
      setTimer: (run) => timers.push(run),
      clearTimer: () => {},
    });
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    view = { ...VIEW, tasks: [choice(A, false)] };
    for (const run of timers.splice(0)) run();
    expect(shown).toEqual([]);
  });

  it("F-367 a choice is for a task listed now, read on this connection of its gateway", () => {
    const now = state({ marlow: [running(A)] });
    const target = { gatewayId: GATEWAY, taskKey: A, sessionId: `s-${A}` };
    expect(notifyTaskListed(target, now)).toBe(true);
    expect(notifyTaskListed({ ...target, sessionId: "s-other" }, now)).toBe(false);
    expect(notifyTaskListed({ ...target, gatewayId: "b".repeat(64) }, now)).toBe(false);
    expect(
      notifyTaskListed(
        target,
        state(now.tasksByBot, { read: { gatewayId: GATEWAY, connectedAt: 0 } }),
      ),
    ).toBe(false);
    expect(notifyTaskListed(target, state(now.tasksByBot, { gatewayId: null }))).toBe(false);
  });
});

describe("notifications on this device (F-788)", () => {
  const choice = (key: string, on: boolean): TaskNotifyChoice => ({
    gatewayId: GATEWAY,
    taskKey: key,
    sessionId: `s-${key}`,
    on,
  });

  it("F-788 off silences every event for every bot and task, including tasks set to On", () => {
    const before = state({
      marlow: [running(A), running("agent:marlow:c")],
      pip: [running(B), running("agent:pip:d")],
    });
    const after = state({
      marlow: [
        task(A, { status: "done" }),
        task("agent:marlow:c", { status: "waiting", waitingFor: "question" }),
      ],
      pip: [
        task(B, { status: "waiting", waitingFor: "approval" }),
        task("agent:pip:d", { status: "failed" }),
      ],
    });
    expect(
      noticesBetween(before, after, {
        ...VIEW,
        enabled: false,
        tasks: [choice(A, true), choice(B, true)],
      }),
    ).toEqual([]);
  });

  it("F-788 turning off suppresses held Finished. notices, replays nothing on re-enable, and resumes on the next move", () => {
    let view: NoticeView = { ...VIEW, enabled: true };
    const shown: TaskNotice[] = [];
    const timers: (() => void)[] = [];
    const notifier = createNotifier({
      view: () => view,
      show: (notice) => shown.push(notice),
      setTimer: (run) => timers.push(run),
      clearTimer: () => {},
    });
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    // Turned off while Finished. waits its settle window: dropped.
    view = { ...VIEW, enabled: false };
    for (const run of timers.splice(0)) run();
    expect(shown).toEqual([]);
    // Events while off are silenced and not replayed when turned back on.
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "waiting", waitingFor: "approval" }))), true);
    expect(shown).toEqual([]);
    view = { ...VIEW, enabled: true };
    notifier.update(state(one(A, task(A, { status: "waiting", waitingFor: "approval" }))), true);
    expect(shown).toEqual([]);
    // Next live move notifies again.
    notifier.update(state(one(A, running())), true);
    notifier.update(state(one(A, task(A, { status: "waiting", waitingFor: "question" }))), true);
    expect(shown.map((each) => each.event)).toEqual(["question"]);
  });
});

describe("#3617: another person's chat on an engine several share", () => {
  const asking = { requestId: "r1", kind: "question" as const, prompt: "Which?", createdAt: 1 };
  const own = task("agent:marlow:a", { status: "running" });
  const running: Task = { ...own, cantWrite: true };
  const told = (before: Task, after: Task) =>
    noticesBetween(state({ marlow: [before] }), state({ marlow: [after] }), VIEW).map(
      ({ event }) => event,
    );

  it("#3617: how a run ended there notifies nobody else, and what waits there for someone else neither", () => {
    for (const status of ["done", "failed"] as const)
      expect(told(running, { ...running, status })).toEqual([]);
    const theirs: Task = { ...running, waitsForOthers: true };
    expect(told(running, theirs)).toEqual([]);
    expect(told(theirs, { ...theirs, status: "idle" })).toEqual([]);
    // One's own chat, on the same engine.
    expect(told(own, { ...own, status: "done" })).toEqual(["finished"]);
    expect(told(own, { ...own, status: "failed" })).toEqual(["failed"]);
    expect(told(own, { ...own, status: "waiting", waitingFor: "question", asking })).toEqual([
      "question",
    ]);
  });

  it("#3617: an approval there notifies whoever may give it, also after a question that isn't theirs", () => {
    const approval = { ...asking, requestId: "r2", kind: "approval" as const };
    const mine: Task = { ...running, status: "waiting", waitingFor: "approval", asking: approval };
    expect(told(running, mine)).toEqual(["approval"]);
    expect(told({ ...running, waitsForOthers: true }, mine)).toEqual(["approval"]);
    // Its end after their yes is news for the person whose chat it is.
    expect(told(mine, { ...running, status: "done" })).toEqual([]);
  });

  it("#3617: a question that becomes this person's own notifies them, its run still going or over", () => {
    const mine: Task = { ...own, status: "waiting", waitingFor: "question", asking };
    for (const status of ["running", "idle"] as const)
      expect(told({ ...running, status, waitsForOthers: true }, mine)).toEqual(["question"]);
  });
});

describe("what waits for the person now", () => {
  const asking = { requestId: "q1", kind: "question", prompt: "Which?", createdAt: 7 } as const;
  const waits = task(A, { status: "waiting", waitingFor: "question", asking });
  const slack = { serviceWaits: [{ seq: 4, stands: "post", at: 3 }] } as unknown as Partial<Task>;

  it("#5081: open requests and what waits from Slack or Discord, the longest first, each with today's own words", () => {
    const over = [
      task("agent:pip:c", { status: "done" }),
      task("agent:pip:d", { status: "failed" }),
    ];
    const all = state({ marlow: [waits], pip: [task(B, slack), running("agent:pip:e"), ...over] });
    const waiting = waitingNotices(all)!;
    expect(waiting.map(({ at }) => at)).toEqual([3, 7]);
    const [live] = noticesBetween(state({ marlow: [running()] }), state({ marlow: [waits] }), VIEW);
    expect(waiting[1]!.notice).toEqual(live);
    expect(waiting[0]!.notice).toMatchObject({
      ...{ title: "Pip", body: `Plan the launch\n${NOTICE_WORDS.approval}` },
      ...{ card: "approval", requestId: "service-4", taskKey: B },
    });
  });

  it("#5081: unknown until the tasks are read on the connection open now", () => {
    expect(waitingNotices(state({ marlow: [waits] }, { status: "disconnected" }))).toBeNull();
    const before = { gatewayId: GATEWAY, connectedAt: 1 };
    expect(waitingNotices(state({ marlow: [waits] }, { connectedAt: 2, read: before }))).toBeNull();
    expect(waitingNotices(state({}))).toEqual([]);
  });

  it("#5276: a routine's last run counts by when it ended, while its chat is unread and the person's", () => {
    const ran = (endedAt: number, more: Partial<Task> = {}): Task =>
      task(A, { status: "done", unread: true, routineRun: { id: "backup", endedAt }, ...more });
    const ended = (...tasks: Task[]) =>
      routinesEnded(state({ marlow: tasks }), [{ from: 100, to: 200 }]).map(
        ({ notice, at, brief }) => [notice.event, at, brief],
      );
    const failed = { id: "backup", endedAt: 150, failed: true } as const;
    const brief = { id: "brief", endedAt: 160, brief: true } as const;
    // Neither the chat's last line nor how its last turn ended says anything of the run.
    expect(ended(ran(0, { routineRun: failed, updatedAt: 9000 }))).toEqual([
      ["failed", 150, false],
    ]);
    expect(ended(ran(0, { routineRun: brief, updatedAt: 1 }))).toEqual([["finished", 160, true]]);
    expect([99, 100, 199, 200].map((at) => ended(ran(at)).length)).toEqual([0, 1, 1, 0]);
    const { routineRun: _, ...older } = ran(150);
    for (const none of [ran(150, { unread: false }), ran(150, { cantWrite: true }), older])
      expect(ended(none)).toEqual([]);
    expect(
      routinesEnded(state({ marlow: [ran(150)] }, { status: "disconnected" }), [
        { from: 100, to: 200 },
      ]),
    ).toEqual([]);
  });

  it("#5276: what routines did stands in the same sentence, after what waits", () => {
    expect(waitingWords(0, 1, { failed: 1 })).toBe("1 routine couldn't finish.");
    expect(waitingWords(0, 1, { finished: 1 })).toBe("1 routine finished.");
    expect(waitingWords(2, 1, { failed: 1 })).toBe(
      "2 things need you, and 1 routine couldn't finish.",
    );
    expect(waitingWords(1, 1, { finished: 2 })).toBe("1 thing needs you, and 2 routines finished.");
    expect(waitingWords(3, 2, { failed: 2, finished: 1 })).toBe(
      "3 things need you on 2 computers, 2 routines couldn't finish, and 1 finished.",
    );
  });

  it("#5081: several say how many, and on how many computers past one", () => {
    expect(waitingWords(3, 1)).toBe("3 things need you.");
    expect(waitingWords(3, 2)).toBe("3 things need you on 2 computers.");
  });
});
