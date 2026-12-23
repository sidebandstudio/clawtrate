import {
  createStore,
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
import { homeModel, taskRows, homeWork, needsList, newTaskBots } from "../src/lists.ts";
import {
  back,
  conversationRoute,
  settled,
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
    canOperate: true,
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

describe("F-707: work across bots", () => {
  it("keeps a row for each waiting task until its cards load, in waiting order", () => {
    const waiting = {
      ...state,
      tasksByBot: { Pip: [{ ...hike, waitingSince: 8 }], Otto: [{ ...beds, waitingSince: 12 }] },
    };
    for (const transcripts of [
      {},
      { Hike: { ...transcript(hike), status: "loading" as const }, Beds: transcript(beds) },
    ]) {
      const work = homeWork(
        { ...waiting, transcripts },
        {},
        new Map([["Hike", { text: "Unsent", at: 12 }]]),
      );
      expect(work.needs[0]).not.toHaveProperty("draft");
      expect(work.all.find((row) => row.key === "Hike")?.draft).toBe("Unsent");
      expect(work.needs.map((row) => [row.key, row.badge, row.preview])).toEqual([
        ["Hike", "Question", "Ready"],
        ["Beds", "Approval", "Ready"],
      ]);
      expect(work.needs[0]).not.toHaveProperty("question");
      expect(work.recent).toEqual([]);
    }
  });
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
  it("F-721: a waiting approval's row says what the bot wants to do, its call under it", () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    const asking = (id: string, createdAt: number, action?: { kind: "command"; command: string }) =>
      approvalCard(
        {
          ...request(id, createdAt),
          kind: "approval",
          taskId: "Beds",
          prompt: command,
          ...(action === undefined ? {} : { action }),
        },
        otto.id,
      );
    const here = {
      ...state,
      tasksByBot: { Pip: [], Otto: [beds] },
      transcripts: {
        Beds: {
          ...transcript(beds),
          approvals: [asking("new", 10, { kind: "command", command }), asking("old", 20)],
        },
      },
    };
    expect(homeWork(here, {}, new Map()).needs.map((row) => [row.preview, row.call])).toEqual([
      ["Run a command", command],
      [command, undefined],
    ]);
  });
  it("#3783: a waiting row leads with the request the engine names and says what answering changes, before its cards load", () => {
    const here = {
      ...state,
      tasksByBot: {
        Pip: [
          {
            ...hike,
            waitingSince: 9,
            asking: {
              requestId: "q1",
              kind: "question" as const,
              prompt: "Which  trail\n today?",
              createdAt: 4,
            },
          },
        ],
        Otto: [
          {
            ...beds,
            asking: {
              requestId: "a1",
              kind: "approval" as const,
              prompt: "Water the beds",
              createdAt: 6,
              action: { kind: "file_change" as const, paths: ["/garden/beds.md"] },
            },
          },
        ],
      },
    };
    expect(
      homeWork(here, {}, new Map()).needs.map((row) => [row.key, row.preview, row.change, row.at]),
    ).toEqual([
      ["Hike", "Which trail today?", "Your answer lets Pip go on.", 4],
      ["Beds", "Change beds.md", "Allowing changes beds.md.", 6],
    ]);
  });
  it("#4904: a request to open a web page names its site, over its address, before and after its cards load", () => {
    const path = `beds?row=${"2".repeat(200)}&end=1`;
    const action = { kind: "tool" as const, tool: "WebFetch" };
    const prompt = `WebFetch: https://example.com/${path}`;
    const asking = {
      requestId: "turn:a1",
      kind: "approval" as const,
      prompt,
      createdAt: 6,
      action,
    };
    const card = approvalCard(
      { ...request("a1", 6), kind: "approval", taskId: "Beds", prompt, action },
      otto.id,
    );
    const rows = (loaded: boolean) =>
      homeWork(
        {
          ...state,
          tasksByBot: { Pip: [], Otto: [{ ...beds, asking }] },
          transcripts: loaded ? { Beds: { ...transcript(beds), approvals: [card] } } : {},
        },
        {},
        new Map(),
      ).needs;
    const address = expect.stringMatching(/^https:\/\/example\.com\/beds\?row=2+…2+&end=1$/u);
    const change = "Allowing lets Otto open example.com.";
    expect(rows(false)).toMatchObject([{ preview: address, change, whole: true }]);
    expect(rows(true)).toMatchObject([
      { preview: "Open example.com", call: address, change, whole: true },
    ]);
    const settled = {
      asking,
      botId: "Otto",
      botName: "Otto",
      taskKey: beds.key,
      taskTitle: "Beds",
    };
    expect(needsList(state, [], [settled], false).shown).toMatchObject([
      { preview: expect.stringMatching(/^https:\/\/example\.com\/[^…]+…2+&end=1$/u), whole: true },
    ]);
  });
  it("#4445: a request to use the Mac names the computer the engine says, or the computer it runs on", () => {
    const mac = { kind: "access" as const, computer: "consent" as const };
    const asking = {
      requestId: "turn:a1",
      kind: "approval" as const,
      prompt: "Otto wants to use this Mac",
      createdAt: 6,
      action: mac,
    };
    const on = (computer: string | undefined, loaded: boolean) =>
      homeWork(
        {
          ...state,
          connection: { ...state.connection, ...(computer === undefined ? {} : { computer }) },
          tasksByBot: { Pip: [], Otto: [{ ...beds, asking }] },
          transcripts: loaded
            ? {
                Beds: {
                  ...transcript(beds),
                  approvals: [
                    approvalCard(
                      {
                        ...request("a1", 6),
                        kind: "approval",
                        taskId: "Beds",
                        prompt: asking.prompt,
                        action: mac,
                      },
                      otto.id,
                    ),
                  ],
                },
              }
            : {},
        },
        {},
        new Map(),
      ).needs.map((row) => [row.preview, row.call, row.change]);
    expect(on("Studio", false)).toEqual([
      ["Otto wants to use Studio", undefined, "Allowing lets Otto use Studio."],
    ]);
    expect(on(undefined, false)).toEqual([
      [
        "Otto wants to use the computer it runs on",
        undefined,
        "Allowing lets Otto use the computer it runs on.",
      ],
    ]);
    expect(on("Studio", true)).toEqual([
      ["Get more access", "Otto wants to use Studio", "Allowing lets Otto use Studio."],
    ]);
    expect(on(undefined, true)).toEqual([
      [
        "Get more access",
        "Otto wants to use the computer it runs on",
        "Allowing lets Otto use the computer it runs on.",
      ],
    ]);
  });
  it("#3783: of a task's loaded cards, only the one it waits on says what answering changes", () => {
    const here = {
      ...state,
      tasksByBot: {
        Pip: [
          {
            ...hike,
            asking: {
              requestId: "turn:second",
              kind: "question" as const,
              prompt: "second",
              createdAt: 30,
            },
          },
        ],
        Otto: [],
      },
      transcripts: {
        Hike: {
          ...transcript(hike),
          questions: [questionCard(request("first", 10)), questionCard(request("second", 30))],
        },
      },
    };
    expect(homeWork(here, {}, new Map()).needs.map((row) => [row.preview, row.change])).toEqual([
      ["first", undefined],
      ["second", "Your answer lets Pip go on."],
    ]);
  });
  it("#3783: a request no longer waiting stays quiet while its task is listed, open approvals first, past three folded", () => {
    const work = homeWork(state, {}, new Map());
    const asking = (requestId: string, kind: "question" | "approval") => ({
      requestId,
      kind,
      prompt: `Ask ${requestId}`,
      createdAt: 1,
    });
    const went = (botId: string, taskKey: string, requestId: string) => ({
      asking: asking(requestId, "question"),
      botId,
      botName: botId,
      taskKey,
      taskTitle: taskKey,
    });
    const settled = [went("Pip", "Hike", "old"), went("Pip", "Gone", "gone")];
    const listed = needsList(state, work.needs, settled, false);
    expect(listed.shown.map((row) => [row.key, row.badge, row.settled, row.preview])).toEqual([
      ["Beds", "Approval", undefined, "Ready"],
      ["Hike", "Question", undefined, "Ready"],
      ["Hike", null, "old", "Ask old"],
    ]);
    expect(listed.shown[2]).not.toHaveProperty("change");
    expect(listed.folds).toBe(false);
    const many = [1, 2, 3, 4].map((at) => ({ ...work.needs[0]!, key: `Beds${at}` }));
    const folded = needsList(state, [work.needs[1]!, ...many], settled, false);
    expect(folded.shown.map((row) => row.key)).toEqual(["Beds1", "Beds2", "Beds3", "Beds4"]);
    expect(folded).toMatchObject({ hidden: 2, folds: true });
    expect(needsList(state, [work.needs[1]!, ...many], settled, true).shown).toHaveLength(6);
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

it("F-708: new tasks default to the last start, then a pin, then the first bot", () => {
  expect(newTaskBots(state, [otto], pip.id).preset).toBe(pip);
  expect(newTaskBots(state, [otto], "gone").preset).toBe(otto);
  expect(newTaskBots(state, [], null).preset).toBe(pip);
  expect(newTaskBots(state, [otto], null).bots).toEqual([otto, pip]);
});

it("F-708: moving a new draft preserves the words, linked tasks and edit time across a launch", async () => {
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

describe("F-708: the field moves independently of a bot's saved new task", () => {
  const ada = draftKey(state.connection, "new:Ada");
  const pip = draftKey(state.connection, "new:Pip");
  const ready = async () => {
    const store = memoryStorage();
    const drafts = createDrafts(store, undefined, "paired");
    await drafts.ready;
    drafts.set(ada, "Buy seeds", null, ["Beds"]);
    return { drafts, store };
  };
  it("switching from an empty Pip to Ada and back leaves Buy seeds with Ada", async () => {
    const { drafts } = await ready();
    const field = draftKey(state.connection, drafts.moveNew(pip, ada));
    expect.soft(drafts.get(field)).toBe("");
    expect.soft(drafts.taskKeys(field)).toEqual([]);
    drafts.moveNew(field, pip);
    expect(drafts.get(pip)).toBe("");
    expect(drafts.get(ada)).toBe("Buy seeds");
    expect(drafts.taskKeys(ada)).toEqual(["Beds"]);
  });
  it("starting with Ada's words moves them to Pip on purpose", async () => {
    const { drafts } = await ready();
    const field = draftKey(state.connection, drafts.moveNew(ada, pip));
    expect(drafts.get(field)).toBe("Buy seeds");
    expect(drafts.taskKeys(field)).toEqual(["Beds"]);
    expect(drafts.get(ada)).toBe("");
  });
  it("switching carries only the current words and links, saving both drafts on leaving", async () => {
    const { drafts, store } = await ready();
    drafts.set(pip, "Water roses", null, ["Hike"]);
    const field = draftKey(state.connection, drafts.moveNew(pip, ada));
    expect(drafts.get(field)).toBe("Water roses");
    expect(drafts.taskKeys(field)).toEqual(["Hike"]);
    expect(drafts.get(ada)).toBe("Buy seeds");
    drafts.closeNew(field);
    expect(drafts.get(ada)).toBe("Buy seeds\n\nWater roses");
    expect(drafts.taskKeys(ada)).toEqual(["Beds", "Hike"]);
    await drafts.drop(pip);
    const next = createDrafts(store, undefined, "paired");
    await next.ready;
    expect(next.get(ada)).toBe("Buy seeds\n\nWater roses");
  });
  it("restores both drafts after the app ends with the field still open", async () => {
    const { drafts, store } = await ready();
    drafts.set(pip, "Water roses");
    drafts.moveNew(pip, ada);
    await drafts.drop(pip);
    const next = createDrafts(store, undefined, "paired");
    await next.ready;
    expect(next.get(ada)).toBe("Buy seeds\n\nWater roses");
    expect(next.get(pip)).toBe("");
  });
  it("a late read of Ada's draft keeps it out of the field until leaving", async () => {
    const { drafts, store } = await ready();
    await drafts.drop(pip);
    const next = createDrafts(store, undefined, "paired");
    next.set(pip, "Water roses");
    const field = draftKey(state.connection, next.moveNew(pip, ada));
    await next.ready;
    expect(next.get(field)).toBe("Water roses");
    expect(next.get(ada)).toBe("Buy seeds");
    next.closeNew(field);
    expect(next.get(ada)).toBe("Buy seeds\n\nWater roses");
  });
  it("a refused send after Back returns the words to the selected bot", async () => {
    const { drafts } = await ready();
    drafts.set(pip, "Water roses");
    const field = draftKey(state.connection, drafts.moveNew(pip, ada));
    const held = drafts.hold(field, drafts.get(field), "Ada");
    drafts.closeNew(field);
    held.back();
    expect(drafts.get(ada)).toBe("Buy seeds\n\nWater roses");
  });
  it("sending the carried words leaves the saved draft alone", async () => {
    const { drafts } = await ready();
    drafts.set(pip, "Water roses");
    const field = draftKey(state.connection, drafts.moveNew(pip, ada));
    drafts.hold(field, drafts.get(field), "Ada").release();
    expect(drafts.get(ada)).toBe("Buy seeds");
  });
});
it("F-708: a recorded send stays gone when the chat closes before the reply and the phone relaunches", async () => {
  const store = memoryStorage();
  const source = createStore<ClawtrateState>({
    ...state,
    transcripts: { Hike: transcript(hike) },
  });
  const drafts = createDrafts(store, source, "paired");
  await drafts.ready;
  const key = draftKey(state.connection, hike.key);
  drafts.set(key, "Water roses");
  const send = drafts.hold(key, drafts.get(key));
  source.set({ ...state, transcripts: {} });
  send.sent(hike.key, "recorded");
  await drafts.drop(draftKey(state.connection, beds.key));
  const next = createDrafts(store, undefined, "paired");
  await next.ready;
  expect(next.get(key)).toBe("");
  expect(next.list("garden").has(hike.key)).toBe(false);
});

it("F-706: Back remembers the last five other tasks, without duplicates, and preserves the opening list", () => {
  const visits = ["a", "b", "c", "d", "e", "f", "b"].reduce(recentVisits, [] as string[]);
  expect(visits).toEqual(["b", "f", "e", "d", "c", "a"]);
  for (const from of ["all", "home"] as const) {
    const list = from === "home" ? HOME : { name: "all" };
    expect(back(conversationRoute(state, hike, from))).toEqual(list);
    const fresh = { name: "new", botId: pip.id, key: null, from } as const;
    expect(back(fresh)).toEqual(list);
    expect(back(settled({ ...fresh, key: hike.key }, state))).toEqual(list);
  }
});
