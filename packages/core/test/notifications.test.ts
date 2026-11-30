import { describe, expect, it } from "vitest";
import {
  createNotifier,
  MAX_NOTICE_LINE_CHARS,
  MAX_NOTICES_HELD,
  NOTICE_SETTLE_MS,
  noticesBetween,
  type NoticeState,
  type NoticeView,
  type TaskNotice,
} from "../src/notifications.ts";
import { newRun, type QuestionCard, type Run } from "../src/runs.ts";
import type { Task } from "../src/types.ts";

const GATEWAY = "a".repeat(64);
const VIEW: NoticeView = { onScreenBot: null, focused: false, off: [] };

function task(key: string, init: Partial<Task> = {}): Task {
  return {
    key,
    botId: key.split(":")[1]!,
    sessionId: null,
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
    status?: "connected" | "disconnected";
    transcripts?: Record<string, unknown>;
  } = {},
): NoticeState {
  return {
    connection: {
      status: options.status ?? "connected",
      gatewayId: options.gatewayId === undefined ? GATEWAY : options.gatewayId,
    },
    bots: [
      { id: "marlow", name: "Marlow" },
      { id: "pip", name: "Pip" },
    ],
    tasksByBot: tasks,
    transcripts: options.transcripts ?? {},
  } as unknown as NoticeState;
}

const A = "agent:marlow:a";
const B = "agent:pip:b";
const running = (key = A, init: Partial<Task> = {}) => task(key, { status: "running", ...init });
const one = (key: string, each: Task) => ({ [key.split(":")[1]!]: [each] });
const between = (before: Task, after: Task, view: NoticeView = VIEW, transcripts = {}) =>
  noticesBetween(
    state(one(before.key, before)),
    state(one(after.key, after), { transcripts }),
    view,
  );

function question(text: string, init: Partial<QuestionCard> = {}): QuestionCard {
  return {
    id: "q1",
    runId: "r1",
    status: "pending",
    questions: [
      {
        id: "x",
        header: "Launch",
        question: text,
        options: [],
        optionsOmitted: 0,
        multiSelect: false,
        allowsOther: true,
      },
    ],
    createdAt: 10,
    expiresAt: null,
    answers: null,
    submitting: false,
    error: null,
    raw: null,
    ordinary: true,
    sent: null,
    settledBy: [],
    ...init,
  };
}

function failedRun(message: string, init: Partial<Run> = {}): Run {
  return newRun(
    "r1",
    {
      state: "failed",
      origin: "gateway",
      reportedStartAt: 5,
      text: "partial",
      error: { message, kind: null },
      ...init,
    },
    5,
  );
}

describe("what notifies (docs/design/notifications.md, section 3)", () => {
  it("F-204 a run that ends says Finished., under the bot's name, with the task's name", () => {
    const [notice, ...rest] = between(running(), task(A, { status: "done" }));
    expect(rest).toEqual([]);
    expect(notice).toEqual({
      event: "finished",
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: A,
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

  it("F-204 a question says its first line where this device holds it, and goes to its card", () => {
    const transcripts = {
      [A]: { questions: [question("\n  Which   date works?\nMore detail here")], runs: [] },
    };
    const [notice] = between(
      running(),
      task(A, { status: "waiting", waitingFor: "question", waitingSince: 10 }),
      VIEW,
      transcripts,
    );
    expect(notice?.body).toBe("Plan the launch\nWhich date works?");
    expect(notice?.card).toBe("question");
    expect(notice?.event).toBe("question");
  });

  it("F-204 a question this device doesn't hold says Has a question for you.", () => {
    const [notice] = between(
      running(),
      task(A, { status: "waiting", waitingFor: "question", waitingSince: 10 }),
    );
    expect(notice?.body).toBe("Plan the launch\nHas a question for you.");
  });

  it("F-204 a question's line is cut to one short line, never more", () => {
    const long = "w".repeat(400);
    const transcripts = { [A]: { questions: [question(long)], runs: [] } };
    const [notice] = between(
      running(A, { isMain: true }),
      task(A, { status: "waiting", waitingFor: "question", isMain: true }),
      VIEW,
      transcripts,
    );
    expect(Array.from(notice!.body)).toHaveLength(MAX_NOTICE_LINE_CHARS);
    expect(notice!.body.endsWith("…")).toBe(true);
  });

  it("F-204 an approval says Needs your approval., and goes to its card", () => {
    const [notice] = between(
      running(),
      task(A, { status: "waiting", waitingFor: "approval", waitingSince: 10 }),
    );
    expect(notice?.body).toBe("Plan the launch\nNeeds your approval.");
    expect(notice?.card).toBe("approval");
  });

  it("F-204 a failure says its own first line where this device holds the run", () => {
    const transcripts = {
      [A]: { questions: [], runs: [failedRun("Provider returned 529: overloaded\nstack…")] },
    };
    const [notice] = between(running(), task(A, { status: "failed" }), VIEW, transcripts);
    expect(notice?.body).toBe("Plan the launch\nProvider returned 529: overloaded");
    expect(notice?.event).toBe("failed");
    expect(notice?.card).toBeNull();
  });

  it("F-204 a failure without its run here, or a message never run, says Couldn't finish.", () => {
    expect(between(running(), task(A, { status: "failed" }))[0]?.body).toBe(
      "Plan the launch\nCouldn't finish.",
    );
    // A message the gateway couldn't run: its words are the conversation's own card, not a line.
    const notRun = failedRun("No API key found for provider", {
      text: "",
      reportedStartAt: null,
      origin: "local",
    });
    const transcripts = { [A]: { questions: [], runs: [notRun] } };
    expect(between(task(A), task(A, { status: "failed" }), VIEW, transcripts)[0]?.body).toBe(
      "Plan the launch\nCouldn't finish.",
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
    notifier.update(state(one(A, task(A, { status: "done" }))));
    fire();
    expect(shown).toEqual([]);
  });

  it("F-204 Finished. waits a moment, then shows once", () => {
    const { shown, timers, notifier, fire } = harness();
    notifier.update(state(one(A, running())));
    notifier.update(state(one(A, task(A, { status: "done" }))));
    expect(shown).toEqual([]);
    expect(timers.map((each) => each.ms)).toEqual([NOTICE_SETTLE_MS]);
    fire();
    notifier.update(state(one(A, task(A, { status: "done" }))));
    fire();
    expect(shown.map((each) => each.body)).toEqual(["Plan the launch\nFinished."]);
  });

  it("F-204 a run that ends and asks at once makes one notification, the question", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state(one(A, running())));
    notifier.update(state(one(A, task(A, { status: "done" }))));
    notifier.update(
      state(one(A, task(A, { status: "waiting", waitingFor: "question", waitingSince: 3 }))),
    );
    fire();
    expect(shown.map((each) => each.event)).toEqual(["question"]);
  });

  it("F-204 a question or an approval shows at once; another task's Finished. still shows", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state({ marlow: [running(A)], pip: [running(B)] }));
    notifier.update(
      state({
        marlow: [task(A, { status: "waiting", waitingFor: "approval" })],
        pip: [task(B, { status: "done" })],
      }),
    );
    expect(shown.map((each) => each.event)).toEqual(["approval"]);
    fire();
    expect(shown.map((each) => each.event)).toEqual(["approval", "finished"]);
  });

  it("F-204 past the held notices, a Finished. shows at once rather than being lost", () => {
    const { shown, notifier } = harness();
    const keys = Array.from({ length: MAX_NOTICES_HELD + 1 }, (_, at) => `agent:marlow:${at}`);
    notifier.update(state({ marlow: keys.map((key) => running(key)) }));
    notifier.update(state({ marlow: keys.map((key) => task(key, { status: "done" })) }));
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
    notifier.update(state({ marlow: [running(A)], pip: [running(B)] }));
    notifier.update(
      state({ marlow: [task(A, { status: "done" })], pip: [task(B, { status: "done" })] }),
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
      notifier.update(state(one(A, running())));
      notifier.update(state(one(A, task(A, { status: "done" }))));
      notifier.update(next);
      fire();
      expect(shown).toEqual([]);
    }
  });

  it("F-204 stopping drops the held notices and the state before", () => {
    const { shown, notifier, fire } = harness();
    notifier.update(state(one(A, running())));
    notifier.update(state(one(A, task(A, { status: "done" }))));
    notifier.stop();
    fire();
    notifier.update(state(one(A, task(A, { status: "failed" }))));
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
      card: "approval",
    });
  });
});
