// What waits for the person from Slack and Discord in a task (#4187): that it is news once, that
// the bot it is for stays in view, and the commands that read it and answer it.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { listedBots } from "../src/gateway-bot.ts";
import {
  createNotifier,
  noticesBetween,
  requestSettled,
  type NoticeState,
  type NoticeView,
  type TaskNotice,
} from "../src/notifications.ts";
import { waitsForPerson } from "../src/service-waits.ts";
import {
  enforceState,
  initialState,
  MAX_SERVICE_WAITS,
  MAX_LISTED_SERVICE_WAITS,
} from "../src/index.ts";
import type { Bot, Task, TaskServiceWait } from "../src/types.ts";

const VIEW: NoticeView = { onScreenBot: null, focused: false, off: [] };
const post: TaskServiceWait = { seq: 7, stands: "post", service: "slack", place: "#rota", at: 5 };
const late: TaskServiceWait = { ...post, seq: 8, stands: "start" };

const task = (init: Partial<Task> = {}): Task => ({
  key: "t-1",
  botId: "otto",
  sessionId: "t-1",
  title: "Rota",
  preview: null,
  updatedAt: 1,
  status: "done",
  unread: false,
  ...init,
});
const state = (tasks: Task[]): NoticeState =>
  ({
    connection: {
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:1",
      gatewayId: "engine",
      target: 1,
      connectedAt: 1,
    },
    discovery: {
      tasksRead: { gatewayId: "engine", target: 1, connectedAt: 1 },
      botsRead: { gatewayId: "engine", target: 1, connectedAt: 1 },
    },
    bots: [{ id: "otto", name: "Otto" }],
    tasksByBot: { otto: tasks },
  }) as unknown as NoticeState;
const between = (before: Task[], after: Task[], view = VIEW) =>
  noticesBetween(state(before), state(after), view);

describe("#4187: what waits from Slack and Discord", () => {
  it("#4187: a chat waits for its person while a reply or a late message does, and not once it is going out", () => {
    expect(waitsForPerson(task())).toBe(false);
    expect(waitsForPerson(task({ status: "waiting" }))).toBe(true);
    for (const status of ["idle", "running", "done", "failed"] as const)
      expect(waitsForPerson(task({ status, serviceWaits: [post] })), status).toBe(true);
    expect(waitsForPerson(task({ serviceWaits: [late] }))).toBe(true);
    expect(waitsForPerson(task({ serviceWaits: [{ ...post, stands: "posting" }] }))).toBe(false);
  });

  it("#4187: a reply that begins to wait is told once, as an approval, in place of Finished", () => {
    const asked = task({ serviceWaits: [post] });
    expect(between([task({ status: "running" })], [asked])).toEqual([
      {
        event: "approval",
        gatewayId: "engine",
        botId: "otto",
        taskKey: "t-1",
        sessionId: "t-1",
        card: "approval",
        title: "Otto",
        body: "Rota\nNeeds your approval.",
        requestId: "service-7",
      },
    ]);
    expect(between([asked], [asked])).toEqual([]);
    expect(between([asked], [task({ serviceWaits: [{ ...post, stands: "posting" }] })])).toEqual(
      [],
    );
    const second = { ...post, seq: 9 };
    expect(between([asked], [task({ serviceWaits: [post, second] })])).toMatchObject([
      { requestId: "service-9" },
    ]);
  });

  it("#4187: a run whose end is told a moment before its reply waits makes one notification", () => {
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
    notifier.update(state([task({ status: "running" })]), true);
    notifier.update(state([task()]), true);
    notifier.update(state([task({ serviceWaits: [post] })]), true);
    for (const { cleared, run } of timers) if (!cleared) run();
    expect(shown.map(({ event }) => event)).toEqual(["approval"]);
    notifier.stop();
  });

  it("#4187: a late message is told though its chat is new, and any other new chat still isn't", () => {
    const made = task({ status: "idle", serviceWaits: [late] });
    expect(between([], [made])).toMatchObject([{ event: "approval", requestId: "service-8" }]);
    expect(between([], [task({ status: "waiting", waitingFor: "approval" })])).toEqual([]);
    // Looked at, or switched off: as every other.
    const looking = { ...VIEW, onScreenBot: "otto", focused: true };
    expect(between([], [made], { ...looking, onScreenTask: made.key })).toEqual([]);
    // Another chat of the bot is on screen (#7372).
    expect(between([], [made], { ...looking, onScreenTask: "t-9" })).toHaveLength(1);
    expect(between([], [made], { ...VIEW, off: ["otto"] })).toEqual([]);
  });

  it("#4187: its notification is over once it no longer waits, whatever its chat does", () => {
    const notice = { gatewayId: "engine", botId: "otto", taskKey: "t-1", sessionId: "t-1" };
    const settled = (tasks: Task[]) =>
      requestSettled({ ...notice, requestId: "service-7" }, state(tasks));
    expect(settled([task({ serviceWaits: [post] })])).toBe(false);
    expect(settled([task({ status: "running", serviceWaits: [late, post] })])).toBe(false);
    expect(settled([task({ serviceWaits: [{ ...post, stands: "posting" }] })])).toBe(true);
    expect(settled([task({ status: "running", serviceWaits: [late] })])).toBe(true);
    expect(settled([])).toBe(true);
  });

  it("#4187: a bot that is out of the list comes back while something waits there", () => {
    const bots = ["atlas", "pip"].map((id) => ({ id, name: id, isDefault: id === "atlas" }));
    const listed = (each: Task) =>
      listedBots({ bots: bots as Bot[], tasksByBot: { atlas: [each] } }).map(({ id }) => id);
    expect(listed(task({ botId: "atlas" }))).toEqual(["pip"]);
    expect(listed(task({ botId: "atlas", serviceWaits: [post] }))).toEqual(["atlas", "pip"]);
  });

  it("#4187: the state keeps what waits, and no more of it than its bound", () => {
    const many = Array.from({ length: MAX_SERVICE_WAITS + 1 }, (_, seq) => ({ ...post, seq }));
    const kept = (serviceWaits: TaskServiceWait[]) =>
      enforceState({ ...initialState, tasksByBot: { otto: [task({ serviceWaits })] } }).tasksByBot
        .otto?.[0]?.serviceWaits;
    const named = {
      ...post,
      channel: { linkedAt: 12, sameName: true as const, server: "Harbour" },
    };
    expect(kept([post, named])).toEqual([post, named]);
    expect(kept(many)).toHaveLength(MAX_SERVICE_WAITS);
  });

  it("#6454: the state keeps the workspace of what waits", () => {
    const named = { ...post, workspace: "Harbour Press" };
    const state = {
      ...initialState,
      tasksByBot: { otto: [task({ serviceWaits: [named, post] })] },
    };
    expect(enforceState(state).tasksByBot.otto?.[0]?.serviceWaits).toEqual([named, post]);
  });

  it("#5898: listed tasks share the space for channel approvals across bots", () => {
    const full = Array.from({ length: MAX_LISTED_SERVICE_WAITS / MAX_SERVICE_WAITS }, (_, i) =>
      task({
        key: `task-${i}`,
        serviceWaits: Array.from({ length: MAX_SERVICE_WAITS }, (_, j) => ({
          ...post,
          seq: i * MAX_SERVICE_WAITS + j,
          channel: { linkedAt: i, server: "Harbour", sameName: true as const },
        })),
      }),
    );
    const first = enforceState({ ...initialState, tasksByBot: { otto: full } });
    expect(first.tasksByBot.otto).toEqual(full);
    const more = enforceState({
      ...first,
      tasksByBot: { ...first.tasksByBot, pip: [task({ botId: "pip", serviceWaits: [late] })] },
    });
    const kept = Object.values(more.tasksByBot)
      .flat()
      .flatMap((each) => each.serviceWaits ?? []);
    expect(kept).toHaveLength(MAX_LISTED_SERVICE_WAITS);
    expect(kept[0]).toEqual(full[0]!.serviceWaits![0]);
  });

  it("#4187: a choice names one thing that waits, and only Post names what it was pressed under", () => {
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const read = { type: "readServiceWaits", key: "t-1", stamp };
    const decide = { type: "decideServiceWait", seq: 7, decision: "post", digest: "d-1", stamp };
    for (const command of [
      read,
      decide,
      ...["answer", "again", "dismiss"].map((decision) => ({ ...decide, decision, digest: null })),
    ])
      expect(parseBridgeCommand(command)).toEqual(command);
    for (const wrong of [
      { ...read, key: undefined },
      { ...read, all: true },
      { ...decide, digest: null },
      { ...decide, digest: undefined },
      { ...decide, digest: ["d-1", "d-2"] },
      { ...decide, decision: "dismiss" },
      { ...decide, decision: "allow", digest: null },
      { ...decide, seq: "7" },
      { ...decide, seq: [7, 8] },
      { ...decide, seq: -1 },
      { ...decide, stamp: undefined },
      { ...decide, text: "Another answer" },
    ])
      expect(() => parseBridgeCommand(wrong), JSON.stringify(wrong)).toThrow();
  });
});
