import { expect, it } from "vitest";
import type { PairedDevice } from "../src/device-changes.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { widgetGuide } from "../src/tools/widgets.ts";
import { addPerson, testRecord } from "./helpers.ts";
import { appSetUp } from "./app-record.ts";

const design = { name: "Pages", sizes: { small: { type: "meter", value: "{read}", max: 100 } } };
const data = { values: { read: 5 }, later: [{ at: 2e12, values: { read: 20 } }] };

it("#9081: the widget guide explains an unmarked phone and still works with a marked phone", () => {
  const phones: Pick<PairedDevice, "id" | "widgets">[] = [{ id: "phone", widgets: "unmarked" }];
  const context = {
    botId: "bot-1",
    record: testRecord(),
    computerName: () => "Studio",
    devices: {
      list: () => phones,
      noDeviceMark: (id?: string): boolean => id === undefined || id === "phone",
    },
  } as ToolContext;
  expect(() => widgetGuide.run({}, context)).toThrow(
    "Only an iPhone marked as yours can show a widget. No device can be marked as yours on Studio yet.",
  );
  phones[0]!.id = "member";
  expect(() => widgetGuide.run({}, context)).toThrow(
    /^Only an iPhone marked as yours can show a widget\.$/,
  );
  phones.push({ id: "other", widgets: "shown" });
  expect(widgetGuide.run({}, context)).toContain("Your widgets:");
});

it("#7457: widgets belong to one bot, survive undo and leave with it for good", async () => {
  const s = await appSetUp();
  const botId = "pip";
  const own = { botId, taskId: s.taskId };
  const other = { botId: "june", taskId: s.task("june") };
  const widgetId = s.ok("widget.make", { ...own, design, data });
  const list = () => s.record().shell(s.clock.now, false, false, true).widgets;
  const made = list();
  expect(made?.[0]?.widget.moments.map((m) => m.sizes.small)).toMatchObject([
    { part: 0.05 },
    { part: 0.2 },
  ]);
  expect(s.record().view((state) => state.widgetsFor("june"))).toEqual([]);
  expect(s.send("widget.change", { ...other, widgetId, design }).error).toContain("no such widget");
  expect(s.send("widget.make", { ...own, taskId: other.taskId, design, data }).error).toBeTruthy();
  s.reopen();
  expect(list()).toEqual(made);
  await s.settled("bot.remove", { botId });
  expect(list()).toEqual([]);
  await s.settled("bot.restore", { botId });
  expect(list()).toEqual(made);
  await s.settled("bot.remove", { botId });
  await s.settled("bot.purge", { botId });
  expect(s.db.prepare("SELECT * FROM widgets").all()).toEqual([]);
});

it("#7457: a bad update keeps the old widget, a complete update replaces it and deletion frees a slot", async () => {
  const s = await appSetUp();
  const own = { botId: "pip", taskId: s.taskId };
  const create = { ...own, design, data };
  const widgetId = s.ok("widget.make", create);
  const change = { ...own, widgetId };
  const read = () => s.record().view((state) => state.widgetsFor("pip")[0]);
  const before = read();
  expect(s.send("widget.change", { ...change, data: { values: {} } }).error).toContain(
    "sizes.small.meter.value",
  );
  expect(s.send("widget.change", { ...change, design: { name: "New" } }).error).toContain("sizes");
  expect(s.send("widget.change", change).error).toBeTruthy();
  expect(read()).toEqual(before);
  const next = { design: { ...design, name: "New" }, data: { values: { read: 50 } } };
  s.ok("widget.change", { ...change, ...next });
  expect(read()).toEqual({ ...before, ...next, asOf: s.clock.now });
  const named = (name: string) => ({ ...create, design: { ...design, name } });
  expect(s.send("widget.make", named(" New ")).error).toContain("already have a widget named New");
  for (let i = 1; i < 12; i++) s.ok("widget.make", named(`Pages ${i}`));
  expect(s.send("widget.change", { ...change, design: named("Pages 1").design }).error).toContain(
    "already have a widget named Pages 1",
  );
  expect(s.send("widget.make", create).error).toContain("12 widgets");
  s.ok("widget.remove", { widgetId });
  s.ok("widget.make", create);
  expect(s.send("widget.change", { ...change, ...next }).error).toBeTruthy();
  const events = s
    .record()
    .eventsAfter(0)
    .filter(({ kind }) => kind.startsWith("widget."));
  expect(events.map(({ kind }) => kind)).toContain("widget.removed");
  expect(JSON.stringify(events)).not.toContain("read");
});

it("#7457: a small design that expands beyond the state limit cannot displace existing widgets", async () => {
  const s = await appSetUp();
  const own = { botId: "pip", taskId: s.taskId };
  const widgetId = s.ok("widget.make", { ...own, design, data });
  const chart = { type: "chart", points: "{history}" };
  const large = {
    name: "Chart",
    sizes: { large: { type: "column", items: Array(40).fill(chart) } },
  };
  const values = { history: Array(120).fill(["a".repeat(44), 1]) };
  const later = Array.from({ length: 24 }, (_, index) => ({ at: 2e12 + index, values: {} }));
  expect(
    s.send("widget.change", { ...own, widgetId, design: large, data: { values, later } }).error,
  ).toContain("too large");
  expect(s.record().shell(s.clock.now, false, false, true).widgets?.[0]?.widget.name).toBe("Pages");
});

it("#7457: a long widget guide lists every id and returns a whole design by id only for its bot", async () => {
  const s = await appSetUp();
  const own = { botId: "pip", taskId: s.taskId };
  const context = { ...own, record: s.record() } as ToolContext;
  const values = { read: 7, details: "x".repeat(7000) };
  const ids = Array.from({ length: 10 }, (_, n) =>
    s.ok("widget.make", { ...own, design: { ...design, name: `Pages ${n}` }, data: { values } }),
  );
  const list = widgetGuide.run({}, context);
  for (const id of ids) expect(list).toContain(id);
  expect(list).not.toContain(values.details);
  const input = { widget: ids[0] };
  expect(widgetGuide.run(input, context)).toContain(values.details);
  expect(
    widgetGuide.run(input, { ...context, botId: "june", taskId: s.task("june") }),
  ).not.toContain(values.details);
  addPerson(s.db);
  expect(() => widgetGuide.run(input, context)).toThrow("owner's words");
});

it("#7457: deleting a hidden bot's chat moves its widget before the bot returns", async () => {
  const s = await appSetUp();
  const botId = "pip";
  const taskId = s.taskId;
  const id = s.ok("widget.make", { botId, taskId, design, data });
  const main = s.record().view((state) => state.mainTask(botId)!.id);
  await s.settled("bot.remove", { botId });
  await s.settled("task.delete", { taskId });
  await s.settled("bot.restore", { botId });
  expect(s.record().shell(s.clock.now, false, false, true).widgets).toMatchObject([
    { id, taskId: main },
  ]);
});
