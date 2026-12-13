import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { approvalCard, questionCard } from "../../../packages/engine-client/src/fold/cards.ts";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { homeModel, taskRows, homeWork, newTaskBots } from "../src/lists.ts";
import {
  back,
  conversationRoute,
  created,
  current,
  HOME,
  recentVisits,
  startedTask,
} from "../src/navigation.ts";
import { memoryStorage } from "./fixtures/waits.ts";

const bot = (id: string): Bot => ({
  id,
  name: id,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const pip = bot("Pip");
const otto = bot("Otto");
const task = (bot: Bot, key: string, updatedAt: number, extra: Partial<Task> = {}): Task => ({
  ...startedTask(bot.id, key),
  title: key,
  preview: "Ready",
  updatedAt,
  ...extra,
});
const hike = task(pip, "Hike", 2, { status: "waiting", waitingFor: "question" });
const beds = task(otto, "Beds", 1, { status: "waiting", waitingFor: "approval" });
const state: ClawtrateState = {
  ...initialState,
  connection: {
    ...initialState.connection,
    engine: true,
    status: "connected",
    gatewayId: "garden",
    canWrite: true,
  },
  discovery: { ...initialState.discovery, status: "ready" },
  bots: [pip, otto],
  tasksByBot: { Pip: [hike], Otto: [beds] },
};
const request = (id: string, createdAt: number) => ({
  id,
  createdAt,
  kind: "question" as const,
  turnId: "turn",
  taskId: hike.key,
  prompt: id,
  options: [],
  status: "open" as const,
  answer: null,
});
const transcript = (task: Task): Transcript => ({
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: task.key,
  status: "ready",
  items: [],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
});

describe("F-704: work across bots", () => {
  it("counts approvals and targets each pending question by its own id", () => {
    expect(homeModel(state, {}, 100).rows.find((row) => row.bot.id === otto.id)?.state).toBe(
      "waiting",
    );
    expect(taskRows([beds], {}, 100, true, {}, true)[0]?.state).toBe("waiting");
    const here = {
      ...state,
      transcripts: {
        Hike: {
          ...transcript(hike),
          questions: [
            questionCard(request("second", 30)),
            questionCard(request("first", 10)),
            questionCard({ ...request("closed", 1), status: "answered" }),
          ],
        },
        Beds: {
          ...transcript(beds),
          approvals: [
            approvalCard({ ...request("approval", 20), kind: "approval", taskId: "Beds" }, otto.id),
          ],
        },
      },
    };
    const work = homeWork(here, {}, new Map());
    expect(work.needs.map((row) => [row.preview, row.badge, row.question])).toEqual([
      ["first", "Question", "turn:first"],
      ["approval", "Approval", null],
      ["second", "Question", "turn:second"],
    ]);
    expect(work.recent).toEqual([]);
    expect(
      homeWork(
        { ...here, connection: { ...here.connection, status: "disconnected" } },
        {},
        new Map(),
      ).needs,
    ).toEqual([]);
  });
  it("orders Recent by activity including typing and keeps all tasks and main chats reachable", () => {
    const here = {
      ...state,
      tasksByBot: {
        Pip: [task(pip, "Main", 10, { isMain: true }), task(pip, "Old", 1), hike],
        Otto: [
          task(otto, "Working", 12, { status: "running" }),
          task(otto, "Unread", 8, { unread: true }),
        ],
      },
    };
    const drafts = new Map([
      ["Old", { text: "Finish", at: 20 }],
      ["new:Otto", { text: "Ask", at: 21 }],
    ]);
    const { all, recent } = homeWork(here, {}, drafts);
    expect(recent.map((row) => row.key)).toEqual(["new:Otto", "Old", "Working"]);
    expect(recent.map((row) => row.badge)).toEqual(["Draft", "Draft", "Working"]);
    expect(all.map((row) => row.key)).toEqual([
      "new:Otto",
      "Old",
      "Working",
      "Main",
      "Unread",
      "Hike",
    ]);
    expect(all[3]?.title).toBe("Pip");
    expect(all[4]?.unread).toBe(true);
  });
});

it("F-705: new tasks default to the last start, then a pin, then the first bot", () => {
  expect(newTaskBots(state, [otto], pip.id).preset).toBe(pip);
  expect(newTaskBots(state, [otto], "gone").preset).toBe(otto);
  expect(newTaskBots(state, [], null).preset).toBe(pip);
  expect(newTaskBots(state, [otto], null).bots).toEqual([otto, pip]);
});

it("F-705: moving a new draft preserves the words, linked tasks and edit time across a launch", async () => {
  const store = memoryStorage();
  const drafts = createDrafts(store, undefined, "paired");
  await drafts.ready;
  const one = draftKey(state.connection, "new:Pip");
  const two = draftKey(state.connection, "new:Otto");
  drafts.set(one, "Plan the walk", null, ["Hike"]);
  drafts.moveNew(one, two);
  drafts.started("garden", "Otto");
  expect(drafts.get(one)).toBe("");
  expect(drafts.taskKeys(two)).toEqual(["Hike"]);
  const kept = drafts.list("garden");
  expect(kept.get("new:Otto")).toMatchObject({ text: "Plan the walk", at: expect.any(Number) });
  expect(drafts.list("other").size).toBe(0);
  await drafts.drop(one);
  const next = createDrafts(store, undefined, "paired");
  await next.ready;
  expect(next.list("garden")).toEqual(kept);
  expect(next.lastBot("garden")).toBe("Otto");
  await next.forget();
  expect(next.list("garden").size).toBe(0);
  expect(next.lastBot("garden")).toBeNull();
});

it("F-706: Back remembers the last five other tasks, without duplicates, and preserves the opening list", () => {
  const visits = ["a", "b", "c", "d", "e", "f", "b"].reduce(recentVisits, [] as string[]);
  expect(visits).toEqual(["b", "f", "e", "d", "c", "a"]);
  for (const from of ["all", "home"] as const) {
    const list = from === "home" ? HOME : { name: "all" };
    expect(back(conversationRoute(state, hike, from))).toEqual(list);
    const fresh = { name: "new", botId: pip.id, key: null, from } as const;
    expect(back(fresh)).toEqual(list);
    expect(back(current(created(fresh, hike.key)(fresh), state))).toEqual(list);
  }
});
