import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { appWidgetData, widgetApp } from "../src/apps/widget.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { makeWidget, updateWidget, widgetGuide } from "../src/tools/widgets.ts";
import { appSetUp, SETS } from "./app-record.ts";

afterEach(() => vi.useRealTimers());

const now = new Date(2026, 11, 29, 12).getTime();
const count = { in: "sets", take: "count" };
const weight = { in: "sets", take: "most", field: "weight" };
const design = { name: "Lifts", sizes: { small: { type: "text", text: "{n} {unit}" } } };

it("#7457: app questions use the chosen field, local days, Monday weeks and seven midnights", () => {
  const entries = [
    { day: "2026-12-29", weight: 8, exercise: "Squat" },
    { day: "2026-12-27", weight: 20, exercise: "Row" },
    { day: "2026-12-29", weight: 5.125, exercise: "Squat" },
    { day: "2026-12-30", weight: 6, exercise: "Squat" },
  ].map((values, i) => ({ createdAt: now + i, values: { ...values, at: now - i } }));
  const { values } = widgetApp({
    id: "one",
    values: {
      today: { ...count, days: 1, on: "day" },
      weekly: { ...weight, on: "day", each: "week", last: 2 },
      daily: { ...weight, on: "day", each: "day", last: 3, take: "sum" },
      few: { ...weight, on: "day", each: "day", last: 3, take: "least" },
      mean: { ...weight, take: "average", where: { exercise: "Squat" }, days: 1, on: "day" },
      best: { ...weight, where: { exercise: "Squat", weight: 6 } },
      latest: { ...weight, take: "latest", on: "at" },
      recent: { ...count, take: "list", last: 2 },
      created: { ...count, days: 1 },
    },
  });
  const data = appWidgetData([SETS], () => entries, values, { values: { unit: "lb" } }, now);
  expect(data.values).toMatchObject({
    today: 2,
    weekly: [
      ["Dec 21", 20],
      ["Dec 28", 8],
    ],
    daily: [
      ["Dec 27", 20],
      ["Dec 28", 0],
      ["Dec 29", 13.13],
    ],
    few: [
      ["Dec 27", 20],
      ["Dec 29", 5.13],
    ],
    mean: 6.56,
    best: 6,
    latest: 8,
    recent: [{ weight: 6 }, { weight: 5.125 }],
    created: 4,
    unit: "lb",
  });
  expect(data.later).toHaveLength(7);
  expect(data.later![0]).toMatchObject({
    at: new Date(2026, 11, 30).getTime(),
    values: { today: 1, created: 0, mean: 6 },
  });
  expect(data.later![6]).toMatchObject({
    at: new Date(2027, 0, 5).getTime(),
    values: { today: 0, mean: null },
  });
  expect(appWidgetData([SETS], () => [], values, { values: {} }, now).values).toMatchObject({
    today: 0,
    weekly: [],
    mean: null,
    best: null,
    recent: [],
    latest: null,
  });
});

it("#7457: widget tools refuse unreadable or ill-typed questions and the guide never returns entries", async () => {
  const s = await appSetUp();
  const id = s.make();
  const botId = "june";
  const context = {
    botId,
    taskId: s.task(botId),
    record: s.record(),
    commit: (kind: string, payload: Record<string, unknown>) =>
      s.record().commit({ id: randomUUID(), kind, payload, at: now }),
  } as ToolContext;
  const make = (n: unknown, values = {}) =>
    makeWidget.run(
      { design: { ...design, freshMinutes: 30 }, app: { id, values: { n } }, values },
      context,
    );
  expect(() => make(count)).toThrow("saved app");
  s.ok("app.save", { appId: id });
  expect(() => make(count)).toThrow("can read");
  s.ok("app.access.set", { appId: id, botId, level: "read" });
  expect(() => make({ ...count, in: "other" })).toThrow("collection");
  expect(() => make({ ...weight, field: "exercise" })).toThrow("number");
  expect(() => make({ ...weight, field: "unknown" })).toThrow("field");
  expect(() => make({ ...count, on: "weight" })).toThrow("date or time");
  expect(() => make({ ...count, where: { weight: "heavy" } })).toThrow("number");
  expect(() => make({ ...count, where: { weight: { from: 1 } } })).toThrow("where");
  expect(() => make(count, { n: 0 })).toThrow("only in app.values");
  s.add(id, "one", { exercise: "Private entry" });
  make(count, { unit: "sets" });
  const widget = s.record().view((state) => state.shellWidgets()[0]!.id);
  const app = { id, values: { n: { in: "sets", take: "latest", field: "exercise" } } };
  updateWidget.run({ widget, app }, context);
  expect(s.record().view((state) => state.shellWidgets()[0])).toMatchObject({
    appId: id,
    widget: { moments: [{ sizes: { small: { text: "Private entry sets" } } }] },
  });
  expect(s.record().view((state) => state.shellWidgets()[0]!.widget)).not.toHaveProperty("staleAt");
  const guide = widgetGuide.run({ widget }, context);
  expect(guide).toContain(JSON.stringify(app));
  expect(guide).not.toContain("Private entry");
  const meter = { name: "Lifts", sizes: { small: { type: "meter", value: "{n}" } } };
  expect(() => updateWidget.run({ widget, design: meter }, context)).toThrow("widget_guide");
  expect(
    s.db.prepare("SELECT error FROM receipts WHERE error LIKE '%Private entry%'").all(),
  ).toEqual([]);
  expect(() => updateWidget.run({ widget, values: { n: "duplicate" } }, context)).toThrow(
    "only in app.values",
  );
  expect(JSON.stringify(s.record().eventsAfter(0))).not.toContain("Private entry");
});

it("#7457: writes coalesce, undo refreshes, lost access freezes and a restart catches up", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  const appId = s.make();
  const botId = "june";
  s.ok("app.save", { appId });
  const access = (level: string) => s.ok("app.access.set", { appId, botId, level });
  access("read");
  const taskId = s.task(botId);
  s.ok("widget.make", {
    botId,
    taskId,
    design,
    data: { values: { unit: "sets" } },
    app: { id: appId, values: { n: { ...count, where: { exercise: "Squat" } } } },
  });
  const shown = () =>
    s.record().view((state) => state.shellWidgets()[0]!.widget.moments[0]!.sizes.small);
  const changed = () =>
    s
      .record()
      .eventsAfter(0)
      .filter((e) => e.kind === "widget.changed").length;
  s.add(appId, "first");
  vi.advanceTimersByTime(800);
  s.add(appId, "second");
  expect(changed()).toBe(0);
  vi.advanceTimersByTime(200);
  expect(shown()).toMatchObject({ text: "2 sets" });
  expect(changed()).toBe(1);
  s.add(appId, "other", { exercise: "Row" });
  vi.advanceTimersByTime(1000);
  expect(changed()).toBe(1);
  s.ok("app.undo", { appId, change: 2 });
  vi.advanceTimersByTime(1000);
  expect(shown()).toMatchObject({ text: "1 sets" });
  access("none");
  s.add(appId, "third");
  vi.advanceTimersByTime(1000);
  expect(changed()).toBe(2);
  access("read");
  s.ok("app.remove", { appId });
  vi.advanceTimersByTime(1000);
  expect(changed()).toBe(2);
  s.ok("app.restore", { appId });
  vi.advanceTimersByTime(1000);
  expect(shown()).toMatchObject({ text: "2 sets" });
  s.add(appId, "fourth");
  s.reopen();
  vi.advanceTimersByTime(1000);
  expect(shown()).toMatchObject({ text: "3 sets" });
  expect(changed()).toBe(4);
});

it("#7457: at midnight the timeline rolls forward even with no new entry", async () => {
  const s = await appSetUp();
  const evening = new Date(2026, 11, 29, 23, 59, 58).getTime();
  vi.useFakeTimers({ now: evening });
  s.clock.now = evening;
  const id = s.make();
  s.ok("app.save", { appId: id });
  s.add(id, "today");
  s.ok("widget.make", {
    botId: "pip",
    taskId: s.taskId,
    design,
    data: { values: { unit: "sets" } },
    app: { id, values: { n: { ...count, days: 1 } } },
  });
  s.reopen();
  const moments = () => s.record().view((state) => state.shellWidgets()[0]!.widget.moments);
  expect(moments()[0]!.sizes.small).toMatchObject({ text: "1 sets" });
  expect(moments()[1]).toMatchObject({
    at: new Date(2026, 11, 30).getTime(),
    sizes: { small: { text: "0 sets" } },
  });
  vi.advanceTimersByTime(3000);
  expect(moments()[0]!.sizes.small).toMatchObject({ text: "0 sets" });
  expect(moments().at(-1)?.at).toBe(new Date(2027, 0, 6).getTime());
});
