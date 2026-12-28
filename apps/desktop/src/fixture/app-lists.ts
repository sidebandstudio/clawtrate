// The apps of the scenes about their sidebar and library (apps.ts), and the task Workouts was made in.
import type { AppSummary, ClawtrateState, Task, Transcript } from "@clawtrate/core";

export const LISTS = ["some", "many", "long", "proposed", "one-bot", "failing"] as const;
export type AppList = (typeof LISTS)[number];
export const isAppList = (value: string): value is AppList => LISTS.some((list) => list === value);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WORKOUTS_TASK = "agent:pip:workouts";
const LONG = "Everything the whole family borrowed, lent or promised to bring back this year";

const app = (now: number, id: string, name: string, rest: Partial<AppSummary>): AppSummary => ({
  id,
  name,
  botId: "pip",
  icon: "box",
  tint: "blue",
  saved: true,
  taskId: null,
  pinnedAt: null,
  openedAt: null,
  version: 1,
  proposed: null,
  changed: 0,
  updatedAt: now - 3 * DAY,
  ...rest,
});

const some = (now: number): AppSummary[] => [
  app(now, "app-workouts", "Workouts", {
    icon: "dumbbell",
    tint: "green",
    taskId: WORKOUTS_TASK,
    pinnedAt: now - 9 * DAY,
    openedAt: now - 2 * HOUR,
    updatedAt: now - 2 * HOUR,
    version: 2,
  }),
  app(now, "app-shopping", "Groceries", {
    icon: "cart",
    tint: "yellow",
    botId: "marlow",
    pinnedAt: now - 5 * DAY,
    openedAt: now - 5 * HOUR,
    updatedAt: now - 20 * 60_000,
  }),
  app(now, "budget", "Budget", {
    icon: "wallet",
    tint: "teal",
    openedAt: now - DAY,
    updatedAt: now - DAY,
  }),
  app(now, "plants", "Watering the plants", {
    icon: "leaf",
    tint: "pink",
    botId: "marlow",
    openedAt: now - 2 * DAY,
    updatedAt: now - 6 * DAY,
  }),
  app(now, "app-trips", "Trips", { icon: "plane", tint: "violet", botId: "otto" }),
];

const MORE = [
  ["books", "Books to read", "book"],
  ["cars", "Car service", "car"],
  ["films", "Films", "film"],
  ["gifts", "Gifts", "gift"],
  ["home", "House jobs", "house"],
  ["recipes", "Recipes", "fork"],
  ["school", "School runs", "people"],
  ["sleep", "Sleep", "moon"],
  ["walks", "Dog walks", "paw"],
] as const;

export function appsIn(scene: AppList, now: number): AppSummary[] {
  const base = some(now);
  switch (scene) {
    case "one-bot":
      return [];
    case "some":
      return base;
    case "many":
      return [
        ...base,
        ...MORE.map(([id, name, icon], at) =>
          app(now, id, name, {
            icon,
            tint: base[at % base.length]!.tint,
            botId: ["pip", "marlow", "otto"][at % 3]!,
            ...(id === "books" && { pinnedAt: now - DAY }),
          }),
        ),
      ];
    case "long":
      return base.map((each) => ({
        ...each,
        name: `${LONG.slice(0, 58)}${each.name.slice(0, 2)}`,
        proposed: each.version + 1,
      }));
    case "proposed":
    case "failing":
      return base.map((each) =>
        each.id === "app-workouts" ? { ...each, proposed: each.version + 1 } : each,
      );
  }
}

/** With the task Workouts was made in: a short one of the fixture's, about the app instead. */
export function withWorkoutsTask(state: ClawtrateState, now: number): ClawtrateState {
  const like = state.tasksByBot.otto!.find((each) => each.title.startsWith("Certificate"))!;
  const said = state.transcripts[like.key]!;
  const ask = "Make me an app: Log my workouts, with a chart of how each exercise is going.";
  const reply = "It's ready. Tell me what to change, or start logging.";
  const task: Task = {
    ...like,
    key: WORKOUTS_TASK,
    botId: "pip",
    title: "Workout log",
    preview: reply,
    updatedAt: now - 2 * HOUR,
  };
  const transcript: Transcript = {
    ...said,
    items: said.items.slice(0, 2).map((item) => ({
      ...item,
      id: `workouts-${item.id}`,
      blocks: [{ kind: "text", text: item.role === "user" ? ask : reply }],
    })),
  };
  return {
    ...state,
    tasksByBot: { ...state.tasksByBot, pip: [...(state.tasksByBot.pip ?? []), task] },
    transcripts: { ...state.transcripts, [WORKOUTS_TASK]: transcript },
  };
}
