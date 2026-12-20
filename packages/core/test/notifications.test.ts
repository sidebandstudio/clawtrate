import { describe, expect, it } from "vitest";
import { ClawtrateClient } from "../src/client.ts";
import {
  createNotifier,
  inQuietHours,
  MAX_NOTICE_BODY_CHARS,
  MAX_NOTICE_LINE_CHARS,
  MAX_NOTICES_HELD,
  MAX_REQUESTS_TOLD,
  NOTICE_SETTLE_MS,
  NOTICE_WORDS,
  noticesBetween,
  noticeStillOpens,
  notifyTaskListed,
  QUIET_HOURS_DEFAULT,
  taskNotifies,
  type NoticeState,
  type NoticeView,
  type QuietHours,
  type TaskNotice,
  type TaskNotifyChoice,
} from "../src/notifications.ts";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import type { Task } from "../src/types.ts";
import { FAST, grantingGateway, KEY, openTask, URL_A } from "./client-harness.ts";
import { memoryStorage, sleep, testHost, tokenKey, until } from "./fake-gateway.ts";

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

  it("F-204 a bot's main conversation has no task name: the text alone", () => {
    const [notice] = between(
      running(A, { isMain: true }),
      task(A, { status: "done", isMain: true }),
    );
    expect(notice?.body).toBe("Finished.");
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

describe("who is looking (section 2)", () => {
  const before = state({ marlow: [running(A)], pip: [running(B)] });
  const after = state({
    marlow: [task(A, { status: "done" })],
    pip: [task(B, { status: "done" })],
  });

  it("F-204 a focused window silences only the bot on screen; every other bot notifies", () => {
    const shown = noticesBetween(before, after, { onScreenBot: "marlow", focused: true, off: [] });
    expect(shown.map((each) => each.botId)).toEqual(["pip"]);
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

  it("F-204 past the held notices, a Finished. shows at once rather than being lost", () => {
    const { shown, notifier } = harness();
    const keys = Array.from({ length: MAX_NOTICES_HELD + 1 }, (_, at) => `agent:marlow:${at}`);
    notifier.update(state({ marlow: keys.map((key) => running(key)) }), true);
    notifier.update(state({ marlow: keys.map((key) => task(key, { status: "done" })) }), true);
    expect(shown).toHaveLength(1);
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

  it("F-204 with the engine: the approvals read on connecting notify nothing; one asked as it happens does", async () => {
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    gateway.handlers["agents.list"] = () => ({
      defaultId: "pip",
      agents: [
        { id: "pip", name: "Pip" },
        { id: "otto", name: "Otto" },
      ],
    });
    const rows = ["pip", "otto"].map((bot) => ({
      key: `agent:${bot}:main`,
      agentId: bot,
      sessionId: `s-${bot}`,
      hasActiveRun: true,
      updatedAt: 10,
    }));
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: rows, hasMore: false },
    });
    gateway.handlers["users.prefs.get"] = () => ({ status: "no_durable_identity" });
    gateway.handlers["exec.approval.list"] = () => [
      {
        id: "a1",
        request: { command: "ls", sessionKey: "agent:pip:main", runId: "r1" },
        createdAtMs: 20,
        expiresAtMs: 9_999_999_999_999,
      },
    ];
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: INTERACTIVE_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
      }),
    });
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    const { shown, notifier } = harness();
    const unsubscribe = client.store.subscribe((next) =>
      notifier.update(next, client.handlingEvent()),
    );
    try {
      await client.start();
      await until(
        () =>
          client.state.tasksByBot.pip?.[0]?.status === "waiting" &&
          client.state.discovery.tasksRead?.gatewayId === "gateway-1",
      );
      expect(shown).toEqual([]);
      gateway.emit("agent", {
        runId: "r2",
        sessionKey: "agent:otto:main",
        stream: "lifecycle",
        data: { phase: "waiting-approval" },
      });
      await until(() => client.state.tasksByBot.otto?.[0]?.status === "waiting");
      expect(shown.map((each) => [each.botId, each.event, each.sessionId])).toEqual([
        ["otto", "approval", "s-otto"],
      ]);
      // The bot list was read on this connection, as its tasks were: the bot's own name.
      expect(shown[0]?.title).toBe("Otto");
    } finally {
      unsubscribe();
      client.stop();
    }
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
    // Waiting while its bot is on screen: the question is silenced, and the Finished. goes too.
    notifier.update(state(one(A, task(A, { status: "done" }))), true);
    view = { onScreenBot: "marlow", focused: true, off: [] };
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

describe("a run whose end the gateway marked not to show (#680): its end is said once it is known", () => {
  // OpenClaw 2026.11.10 ends a quiet answer and a failure alike: the row `failed`, marked
  // `suppressErrorNotice`, naming the run. For a task not open, the engine reads its history to
  // tell them apart, and shows it done meanwhile (`quietAnswer`).
  const OTHER = "agent:otto:nightly";
  const T0 = 1_795_000_000_000;
  const QUIET = "No answer was returned. Ask again if you still need one.";
  type Row = Record<string, unknown>;
  const runningRow: Row = {
    key: OTHER,
    agentId: "otto",
    sessionId: "s-nightly",
    status: "running",
    hasActiveRun: true,
    updatedAt: T0,
  };
  const markedRow = (runId: string): Row => ({
    ...runningRow,
    status: "failed",
    hasActiveRun: false,
    lastRunError: QUIET,
    lastRunId: runId,
    suppressErrorNotice: true,
    abortedLastRun: false,
    updatedAt: T0 + 5_000,
  });
  const eventRow = {
    role: "user",
    content: "Exec completed (otto-job, code 0) :: the command finished",
    timestamp: T0 + 2_000,
    idempotencyKey: "evt-1",
    provenance: { kind: "internal_system", sourceTool: "cron" },
    __openclaw: { id: "e-1", idempotencyKey: "evt-1", seq: 3 },
  };
  const thinkingRow = (runId: string) => ({
    role: "assistant",
    content: [{ type: "thinking", thinking: "Only thinking, no answer." }],
    stopReason: "stop",
    timestamp: T0 + 2_004,
    __openclaw: { runId, id: "t-4", seq: 4 },
  });

  /** An engine with the task running, its history read held until `release`. */
  async function engine(history: unknown[]) {
    const gateway = grantingGateway();
    gateway.handlers["agents.list"] = () => ({
      defaultId: "otto",
      agents: [{ id: "otto", identity: { name: "Otto" } }],
    });
    const rows = [
      { key: KEY, agentId: "otto", status: "done", hasActiveRun: false, updatedAt: T0 },
      runningRow,
    ];
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: rows, hasMore: false },
    });
    gateway.handlers["sessions.list"] = () => ({ sessions: rows, hasMore: false });
    let release: () => void = () => {};
    const held = new Promise<void>((done) => (release = done));
    let reads = 0;
    gateway.handlers["chat.history"] = async (params) => {
      if ((params as { sessionKey: string }).sessionKey !== OTHER)
        return { messages: [], hasMore: false };
      reads += 1;
      // Only the first read is held: a read on a later connection answers at once.
      if (reads === 1) await held;
      return { messages: history, hasMore: false };
    };
    const { client } = await openTask({ gateway });
    await until(() => client.state.discovery.tasksRead?.gatewayId === "gateway-test");
    const shown: TaskNotice[] = [];
    const timers: (() => void)[] = [];
    const notifier = createNotifier({
      view: () => VIEW,
      settling: (key) => client.outcomePending(key),
      show: (notice) => shown.push(notice),
      setTimer: (run) => timers.push(run),
      clearTimer: () => {},
    });
    notifier.update(client.state, false);
    const unsubscribe = client.store.subscribe((next) =>
      notifier.update(next, client.handlingEvent()),
    );
    const ended = (runId: string) => {
      // The list reads the same from now on, on any connection.
      rows[1] = markedRow(runId);
      gateway.emit("sessions.changed", {
        sessionKey: OTHER,
        agentId: "otto",
        ...markedRow(runId),
        session: markedRow(runId),
      });
    };
    const status = () => client.state.tasksByBot.otto?.find((each) => each.key === OTHER)?.status;
    const fire = () => {
      for (const run of timers.splice(0)) run();
    };
    const stop = () => {
      unsubscribe();
      client.stop();
    };
    return { gateway, client, shown, ended, status, fire, release, reads: () => reads, stop };
  }

  it("F-204 a failure that arrived as it happened says Couldn't finish. once its check confirms it, never Finished.", async () => {
    const run = await engine([eventRow, thinkingRow("wake-1")]);
    try {
      run.ended("wake-1");
      await until(() => run.reads() === 1);
      expect(run.status()).toBe("done");
      run.release();
      await until(() => run.status() === "failed");
      run.fire();
      expect(run.shown.map((each) => [each.event, each.body.split("\n").at(-1)])).toEqual([
        ["failed", "Couldn't finish."],
      ]);
    } finally {
      run.stop();
    }
  }, 30_000);

  it("F-204 a quiet answer that arrived as it happened says Finished. once its check finds it", async () => {
    const run = await engine([eventRow]);
    try {
      run.ended("wake-2");
      await until(() => run.reads() === 1);
      run.release();
      await until(() => !run.client.outcomePending(OTHER));
      run.fire();
      expect(run.status()).toBe("done");
      expect(run.shown.map((each) => [each.event, each.body.split("\n").at(-1)])).toEqual([
        ["finished", "Finished."],
      ]);
    } finally {
      run.stop();
    }
  }, 30_000);

  it("F-204 while the check is slow, nothing is shown: no Finished. for a run that may have failed", async () => {
    const run = await engine([eventRow, thinkingRow("wake-3")]);
    try {
      run.ended("wake-3");
      await until(() => run.reads() === 1);
      await sleep(200);
      run.fire();
      expect(run.status()).toBe("done");
      expect(run.client.outcomePending(OTHER)).toBe(true);
      expect(run.shown).toEqual([]);
      run.release();
      await until(() => run.status() === "failed");
      expect(run.shown.map((each) => each.event)).toEqual(["failed"]);
    } finally {
      run.stop();
    }
  }, 30_000);

  it("F-204 a connection lost and back while the check is under way says nothing: what the new one reads is a reading", async () => {
    const run = await engine([eventRow, thinkingRow("wake-4")]);
    try {
      run.ended("wake-4");
      await until(() => run.reads() === 1);
      const before = run.client.state.connection.connectedAt;
      run.gateway.dropAll();
      await until(() => run.reads() === 2, 10_000);
      await until(() => run.status() === "failed");
      expect(run.client.state.connection.connectedAt).not.toBe(before);
      run.release();
      await sleep(100);
      run.fire();
      expect(run.shown).toEqual([]);
    } finally {
      run.stop();
    }
  }, 30_000);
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
    expect(
      noticesBetween(before, after, { ...VIEW, tasks, onScreenBot: "marlow", focused: true }).map(
        (each) => each.taskKey,
      ),
    ).toEqual([B]);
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
