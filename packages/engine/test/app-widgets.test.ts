import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { appWidgetData, widgetApp } from "../src/apps/widget.ts";
import { KEPT_FROM_APP, readAppRecords } from "../src/tools/apps.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { makeWidget, updateWidget, widgetGuide } from "../src/tools/widgets.ts";
import { appSetUp, SETS } from "./app-record.ts";

afterEach(() => vi.useRealTimers());

const now = new Date(2026, 11, 29, 12).getTime();
const count = { in: "sets", take: "count" };
const weight = { in: "sets", take: "most", field: "weight" };
const design = { name: "Lifts", sizes: { small: { type: "text", text: "{n} {unit}" } } };

it("#7457: opening a version 133 record keeps widgets made before apps could supply values", async () => {
  const s = await appSetUp();
  const id = s.ok("widget.make", {
    botId: "pip",
    taskId: s.taskId,
    design,
    data: { values: { n: 5, unit: "kg" } },
  });
  s.db.exec(`DROP INDEX app_records_by_collection;
    ALTER TABLE widgets DROP COLUMN app_json;
    ALTER TABLE task_changes DROP COLUMN unchecked;
    UPDATE meta SET value = '133' WHERE key = 'schema_version';`);
  s.reopen();
  expect(s.record().view((state) => state.shellWidgets())).toMatchObject([
    { id, widget: { moments: [{ sizes: { small: { text: "5 kg" } } }] } },
  ]);
  expect(s.db.prepare("SELECT app_json FROM widgets").get()).toEqual({ app_json: null });
});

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
  expect(() =>
    makeWidget.run(
      { design, app: { id, values: { n: count } } },
      { ...context, botId: "pip", taskId: s.taskId },
    ),
  ).toThrow("saved app");
  s.ok("app.save", { appId: id });
  expect(() => make(count)).toThrow("access");
  s.ok("app.access.set", { appId: id, botId, level: "read" });
  expect(() => make({ ...count, in: "other" })).toThrow("collection");
  expect(() => make({ ...weight, field: "exercise" })).toThrow("number");
  expect(() => make({ ...weight, field: "unknown" })).toThrow("field");
  expect(() => make({ ...count, on: "weight" })).toThrow("date or time");
  expect(() => make({ ...count, where: { weight: "heavy" } })).toThrow("number");
  expect(() => make({ ...count, where: { weight: { from: 1 } } })).toThrow("where");
  expect(() => make(count, { n: 0 })).toThrow("only in app.values");
  s.add(id, "one", { exercise: "Private entry" });
  const made = make({ in: "sets", take: "latest", field: "exercise" }, { unit: "sets" });
  const widget = s.record().view((state) => state.shellWidgets()[0]!.id);
  const app = { id, values: { n: { in: "sets", take: "latest", field: "exercise" } } };
  const updated = updateWidget.run({ widget, app }, context);
  expect(s.record().view((state) => state.shellWidgets()[0])).toMatchObject({
    appId: id,
    widget: { moments: [{ sizes: { small: { text: "Private entry sets" } } }] },
  });
  expect(s.record().view((state) => state.shellWidgets()[0]!.widget)).not.toHaveProperty("staleAt");
  const guide = widgetGuide.run({ widget }, context);
  expect(guide).toContain(JSON.stringify(app));
  expect(JSON.stringify([made, updated, guide, widgetGuide.run({}, context)])).not.toContain(
    "Private entry",
  );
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
  expect(changed()).toBe(3);
  access("read");
  s.ok("app.remove", { appId });
  vi.advanceTimersByTime(1000);
  expect(changed()).toBe(3);
  s.ok("app.restore", { appId });
  vi.advanceTimersByTime(1000);
  expect(shown()).toMatchObject({ text: "2 sets" });
  s.add(appId, "fourth");
  s.reopen();
  vi.advanceTimersByTime(1000);
  expect(shown()).toMatchObject({ text: "3 sets" });
  expect(changed()).toBe(5);
});

it("#7457: seven days of notes, lists and long charts refresh from one read of the app", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  s.clock.now = now;
  const id = s.make();
  s.ok("app.save", { appId: id });
  const make = (name: string, small: object, q: object) =>
    s.ok("widget.make", {
      botId: "pip",
      taskId: s.taskId,
      design: { name, sizes: { small } },
      data: { values: {} },
      app: { id, values: { n: { ...count, ...q } } },
    });
  make("Latest", { type: "text", text: "{n}" }, { take: "latest", field: "exercise", days: 7 });
  make(
    "List",
    { type: "list", each: "n", row: { type: "text", text: "{exercise}" } },
    { take: "list", days: 7 },
  );

  make("Count", { type: "chart", points: "{n}" }, { each: "day", last: 112 });
  s.add(id, "first", { exercise: "z".repeat(1200) });
  const entry = s.db
    .prepare("SELECT values_json FROM app_records WHERE app_id = ?")
    .get(id)!.values_json;
  const parse = vi.spyOn(JSON, "parse");
  vi.advanceTimersByTime(1000);
  const reads = parse.mock.calls.filter(([text]) => text === entry).length;
  parse.mockRestore();
  expect(reads).toBe(1);
  const [latest, list, chart] = s
    .record()
    .view((state) => state.shellWidgets().map((w) => w.widget.moments));
  expect(latest![0]!.sizes.small).toMatchObject({ text: expect.stringMatching(/^zz/) });
  expect(list![6]!.sizes.small).toMatchObject({ items: [{ text: expect.stringMatching(/^zz/) }] });
  expect(list![7]!.sizes.small).toBeUndefined();
  expect(chart![0]!.sizes.small).toMatchObject({
    points: expect.arrayContaining([expect.objectContaining({ value: 1 })]),
  });
  s.add(id, "large", { exercise: "水".repeat(3200) });
  vi.advanceTimersByTime(1000);
  const note = s.record().view((state) => state.shellWidgets()[0]!.widget);
  expect(note.staleAt).toBeUndefined();
  expect(note.moments[0]!.sizes.small).toMatchObject({ text: "水".repeat(199) + "…" });
  const rows = s.record().view((state) => state.shellWidgets()[1]!.widget.moments);
  expect(rows[6]!.sizes.small).toMatchObject({
    items: [{ text: expect.stringMatching(/^水/) }, { text: expect.stringMatching(/^zz/) }],
  });
});

it("#7457: an undrawable refresh shows its age until the app recovers", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  s.clock.now = now;
  const id = s.make();
  s.ok("app.save", { appId: id });
  s.add(id, "first", { exercise: "1" });
  s.ok("widget.make", {
    botId: "pip",
    taskId: s.taskId,
    design: { name: "Score", sizes: { small: { type: "meter", value: "{n}" } } },
    data: { values: {} },
    app: { id, values: { n: { ...count, take: "latest", field: "exercise" } } },
  });
  const current = () => s.record().view((state) => state.shellWidgets()[0]!.widget);
  const first = current();
  s.add(id, "bad", { exercise: "missing" });
  vi.advanceTimersByTime(1000);
  expect(current()).toMatchObject({ ...first, staleAt: first.asOf });
  s.add(id, "fixed", { exercise: "1" });
  vi.advanceTimersByTime(1000);
  expect(current().staleAt).toBeUndefined();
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

it("#7457: button drafts can use an App's numbers and dates but never text or rows, even when empty", async () => {
  const s = await appSetUp();
  const id = s.make();
  s.ok("app.save", { appId: id });
  const latest = (field: string) => ({ ...count, take: "latest", field });
  const app = {
    id,
    values: {
      n: count,
      date: latest("day"),
      title: latest("exercise"),
      rows: { ...count, take: "list" },
    },
  };
  const button = (say: string) => ({ type: "button", text: "Log", say });
  const own = { botId: "pip", taskId: s.taskId };
  const layout = (medium: unknown) => ({ name: "Log", sizes: { medium } });
  const make = { ...own, app, data: { values: { unit: "sets" } } };
  expect(
    s.send("widget.make", { ...make, design: layout(button("Log { title }")) }).error,
  ).toContain("say");
  const widgetId = s.ok("widget.make", {
    ...make,
    design: layout(button("Log {n} {unit} on {date}")),
  });
  for (const block of [
    button("Log {rows.0.exercise}"),
    { type: "list", each: "{rows}", row: button("Log {weight}") },
    { ...button("Log {title}"), when: "title" },
  ])
    expect(s.send("widget.change", { ...own, widgetId, design: layout(block) }).error).toContain(
      "say",
    );
});

it("#7457: making and updating a widget respect the same Google restrictions as reading the App", async () => {
  const s = await appSetUp();
  const id = s.make();
  const botId = "june";
  s.ok("app.save", { appId: id });
  s.ok("app.access.set", { appId: id, botId, level: "read" });
  s.db.prepare("INSERT INTO meta (key, value) VALUES (?, 'mail')").run(`google-read-in:${id}`);
  const context = {
    botId,
    taskId: s.task(botId),
    record: s.record(),
    commit: (kind: string, payload: Record<string, unknown>) =>
      s.record().commit({ id: randomUUID(), kind, payload, at: now }),
  } as ToolContext;
  const make = () => makeWidget.run({ design, app: { id, values: { n: count } } }, context);
  make();
  const widget = s.record().view((state) => state.shellWidgets()[0]!.id);
  expect(s.record().view((state) => state.googleReadIn(context.taskId))).toEqual(["mail"]);
  s.db.exec(`UPDATE bots SET agent = 'opencode', subscription = 'opencode',
    model = 'opencode/free', model_subscription = 'opencode' WHERE id = 'june'`);
  const later = { ...context, taskId: s.task(botId) };
  expect(() => readAppRecords.run({ app: id, collection: "sets", limit: 1 }, later)).toThrow(
    KEPT_FROM_APP,
  );
  expect(() => makeWidget.run({ design, app: { id, values: { n: count } } }, later)).toThrow(
    KEPT_FROM_APP,
  );
  expect(() => updateWidget.run({ widget, design }, later)).toThrow(KEPT_FROM_APP);
});

it("#7457: a refresh measures only the fields and shortened words the widget actually shows", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  const id = s.make();
  s.ok("app.save", { appId: id });
  for (const field of ["weight", "exercise"]) {
    const small = { type: "list", each: "rows", row: { type: "text", text: "{" + field + "}" } };
    s.ok("widget.make", {
      botId: "pip",
      taskId: s.taskId,
      design: { name: field, sizes: { small } },
      data: { values: {} },
      app: { id, values: { rows: { ...count, take: "list", last: 3 } } },
    });
  }
  for (const weight of [1, 2, 3])
    s.add(id, String(weight), { weight, exercise: String(weight).repeat(3500) });
  vi.advanceTimersByTime(1000);
  const shown = s
    .record()
    .view((state) => state.shellWidgets().map((w) => w.widget.moments[0]!.sizes.small));
  expect(shown).toMatchObject([
    { items: [{ text: "3" }, { text: "2" }, { text: "1" }] },
    { items: ["3", "2", "1"].map((n) => ({ text: n.repeat(199) + "…" })) },
  ]);
});

it("#7457: a widget asks at most twelve questions and answers identical ones once", () => {
  const latest = { ...weight, take: "latest" };
  const input = (n: number) => ({
    id: "one",
    values: Object.fromEntries(Array.from({ length: n }, (_, i) => ["n" + i, latest])),
  });
  const records = vi.fn(() => [{ createdAt: now, values: { weight: 33 } }]);
  const data = appWidgetData([SETS], records, widgetApp(input(12)).values, { values: {} }, now);
  expect(data.values.n11).toBe(33);
  expect(records).toHaveBeenCalledOnce();
  expect(() => widgetApp(input(13))).toThrow("12");
});

it("#7457: a saved app still updates a reader's widget after its own bot is deleted", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  const appId = s.make();
  s.ok("app.save", { appId });
  s.ok("app.access.set", { appId, botId: "june", level: "read" });
  for (const botId of ["pip", "june"])
    s.ok("widget.make", {
      botId,
      taskId: botId === "pip" ? s.taskId : s.task(botId),
      design,
      data: { values: { unit: "sets" } },
      app: { id: appId, values: { n: count } },
    });
  vi.advanceTimersByTime(1000);
  await s.settled("bot.remove", { botId: "pip" });
  await s.settled("bot.purge", { botId: "pip" });
  expect(s.get(appId).botId).toBe("");
  s.add(appId, "first");
  s.add(appId, "second");
  vi.advanceTimersByTime(1000);
  expect(s.record().view((state) => state.shellWidgets())).toMatchObject([
    { botId: "june", appId, widget: { moments: [{ sizes: { small: { text: "2 sets" } } }] } },
  ]);
});

it("#7457: losing an app after midnight keeps the value already showing today", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  s.clock.now = now;
  const id = s.make();
  s.ok("app.save", { appId: id });
  s.add(id, "one");
  s.ok("widget.make", {
    botId: "pip",
    taskId: s.taskId,
    design,
    data: { values: { unit: "sets" } },
    app: { id, values: { n: { ...count, days: 1 } } },
  });
  vi.setSystemTime(now + 86400000);
  s.ok("app.remove", { appId: id });
  vi.advanceTimersByTime(1000);
  const shown = s.record().view((state) => state.shellWidgets()[0]!.widget);
  expect(shown.staleAt).toBe(shown.asOf);
  expect(shown.moments).toMatchObject([{ sizes: { small: { text: "0 sets" } } }]);
});

it("#7457: a chart follows local midnight when the computer changes zone or wakes a day later", async () => {
  const s = await appSetUp();
  vi.stubEnv("TZ", "UTC");
  try {
    const at = Date.parse("2026-12-29T12:00:00Z");
    vi.useFakeTimers({ now: at });
    s.clock.now = at;
    const id = s.make();
    s.ok("app.save", { appId: id });
    s.add(id, "one");
    s.ok("widget.make", {
      botId: "pip",
      taskId: s.taskId,
      design: { name: "Days", sizes: { small: { type: "chart", points: "{n}" } } },
      data: { values: {} },
      app: { id, values: { n: { ...count, each: "day", last: 1 } } },
    });
    s.reopen();
    vi.advanceTimersByTime(1000);
    const moments = () => s.record().view((state) => state.shellWidgets()[0]!.widget.moments);
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.advanceTimersByTime(32000);
    expect(moments()[1]!.at).toBe(Date.parse("2026-12-29T15:00:00Z"));
    expect(moments()[0]!.sizes.small).toMatchObject({ points: [{ label: "Dec 29", value: 1 }] });
    vi.setSystemTime(at + 86400000);
    vi.advanceTimersByTime(32000);
    expect(moments()[0]!.sizes.small).toMatchObject({ points: [{ label: "Dec 30", value: 0 }] });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("#7457: two recent lists leave older app records unread", async () => {
  const s = await appSetUp();
  vi.useFakeTimers({ now });
  const id = s.make();
  s.ok("app.save", { appId: id });
  for (const last of [1, 2])
    s.ok("widget.make", {
      botId: "pip",
      taskId: s.taskId,
      design: {
        name: String(last),
        sizes: { small: { type: "list", each: "rows", row: { type: "text", text: "{exercise}" } } },
      },
      data: { values: {} },
      app: { id, values: { rows: { ...count, take: "list", last } } },
    });
  for (let i = 0; i < 10; i++) s.add(id, String(i), { exercise: "log" + i });
  const parse = vi.spyOn(JSON, "parse");
  vi.advanceTimersByTime(1000);
  const reads = parse.mock.calls.filter(([text]) => text.startsWith('{"exercise":"log')).length;
  parse.mockRestore();
  expect(reads).toBeLessThan(10);
  expect(
    s.record().view((state) => state.shellWidgets()[1]!.widget.moments[0]!.sizes.small),
  ).toMatchObject({ items: [{ text: "log9" }, { text: "log8" }] });
});
