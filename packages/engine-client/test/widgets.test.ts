import { expect, it } from "vitest";
import { DEVICE_SESSION_ENDED, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const design = { name: "Next up", sizes: { small: { type: "text", text: "{next}" } } };
const make = {
  type: "tool",
  id: "make",
  tool: "make_widget",
  tell: true,
  input: { design, values: { next: "Plant seeds", unused: "Not shown" } },
} as const;

async function markPhone(me: Peer, address: string) {
  const shells: Record<string, unknown>[] = [];
  const { code } = (await me.client.call("device.code.create", {})) as { code: string };
  const phone = await peer(address, {
    pair: { code, name: "iPhone" },
    reshape(frame) {
      if (frame.t === "shell") shells.push(frame);
    },
  });
  await connected(phone.client);
  expect(phone.client.state.widgets).toBeUndefined();
  const listed = (await me.client.read("devices.list", {})) as { id: string }[];
  const deviceId = listed.at(-1)!.id;
  const { code: shown } = (await phone.client.call("device.owner.ask", {})) as { code: string };
  await me.client.call("device.owner.set", {
    deviceId,
    ownerDevice: true,
    code: shown,
  });
  return { phone, deviceId, shells };
}

it("#7457: a phone keeps its widgets through unrelated shell changes and clears them when unpaired", async () => {
  const e = await engine([[make]]);
  const me = await peer(e.address);
  const botId = await bot(me);
  const { phone, deviceId, shells } = await markPhone(me, e.address);
  const { key } = await me.apply({ type: "createTask", botId, text: "Next up", label: null });
  const held = await until(phone.client, ({ widgets }) => widgets?.[0] && widgets);
  const version = phone.client.widgetVersion()!;
  shells.length = 0;
  await me.client.command("task.rename", { taskId: key, title: "Garden" });
  await until(phone.client, ({ tasksByBot }) =>
    tasksByBot[botId]?.some((task) => task.title === "Garden"),
  );
  expect(shells.at(-1)).toHaveProperty("changed");
  const next = phone.client.widgetVersion()!;
  expect(next.startedAt).toBe(version.startedAt);
  expect(next.revision).toBeGreaterThan(version.revision);
  for (const frame of shells) expect(frame).not.toHaveProperty("widgets");
  expect(phone.client.state.widgets).toBe(held);
  await me.client.call("device.revoke", { deviceId });
  await until(phone.client, ({ connection }) => connection.error?.code === DEVICE_SESSION_ENDED);
  expect(phone.client.state.widgets).toBeUndefined();
});

it("#7457: a bot makes, reads and updates a widget live and a phone catches up after reconnecting", async () => {
  const update = { widget: "", values: { next: "Water" } };
  const restyle = { widget: "", design: { ...design, tint: "blue" } };
  const e = await engine([
    [make],
    [
      { type: "tool", id: "values", tool: "update_widget", input: update },
      { type: "tool", id: "guide", tool: "widget_guide", tell: true },
    ],
    [{ type: "tool", id: "layout", tool: "update_widget", input: restyle, tell: true }],
  ]);
  const me = await peer(e.address);
  const botId = await bot(me);
  const { phone, deviceId, shells } = await markPhone(me, e.address);
  const { key } = await me.apply({ type: "createTask", botId, text: "Next up", label: null });
  const made = await until(phone.client, ({ widgets }) => widgets?.[0]);
  expect(made).toEqual({
    id: expect.any(String),
    botId,
    taskId: key,
    madeAt: e.clock.now(),
    widget: {
      name: design.name,
      tint: "green",
      fill: "soft",
      asOf: e.clock.now(),
      moments: [
        { at: e.clock.now(), sizes: { small: expect.objectContaining({ text: "Plant seeds" }) } },
      ],
    },
  });
  const chat = () => me.client.state.transcripts[key]!;
  await until(me.client, () => chat()?.items.length === 2);
  expect(JSON.stringify(chat().items)).toContain("Add Widget");
  expect(chat().runs[0]?.steps[0]).toMatchObject({
    engineTool: "make_widget",
    engineTitle: `[${made.id}] Next up`,
  });
  update.widget = restyle.widget = made.id;
  e.clock.step(1000);
  const send = (text: string) =>
    me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  await send("Change the words");
  const changed = await until(
    phone.client,
    ({ widgets }) => widgets?.[0]?.widget.asOf === e.clock.now() && widgets[0],
  );
  expect(changed.widget.moments[0]?.sizes.small).toMatchObject({ text: "Water" });
  await until(me.client, () => chat().items.length === 4);
  const told = JSON.stringify(chat().items.at(-1)?.blocks);
  expect(told).toContain(made.id);
  expect(told).toContain("{next}");
  expect(told).toContain("Water");
  expect(told).not.toContain("unused");
  expect(chat().runs.flatMap((run) => run.steps)).toContainEqual(
    expect.objectContaining({
      engineTool: "update_widget",
      engineTitle: `[${made.id}] Next up`,
    }),
  );

  phone.sockets.at(-1)!.socket.terminate();
  await until(phone.client, ({ connection }) => connection.status === "reconnecting");
  e.clock.step(1000);
  await send("Make it blue");
  await until(me.client, ({ widgets }) => widgets?.[0]?.widget.tint === "blue");
  phone.clock.advance(RETRY_FIRST_MS);
  await until(phone.client, ({ widgets }) => widgets?.[0]?.widget.tint === "blue");
  expect(phone.client.state.widgets).toEqual([
    { ...changed, widget: { ...changed.widget, tint: "blue" } },
  ]);
  await me.client.call("device.owner.set", { deviceId, ownerDevice: false });
  await until(phone.client, ({ widgets }) => widgets?.length === 0);
  expect(shells.at(-1)).toMatchObject({ changed: expect.anything(), widgets: [] });
  await expect(phone.client.command("widget.remove", { widgetId: made.id })).rejects.toThrow();
  await me.apply({ type: "removeWidget", widgetId: made.id, stamp: stamp(me.client) });
  await until(me.client, ({ widgets }) => widgets?.length === 0);
});

it("#7457: old clients get no widgets, old engines get no new fields, and clients cannot write as a bot", async () => {
  const e = await engine([[make]]);
  const me = await peer(e.address);
  const botId = await bot(me);
  const legacy = await peer(e.address, {
    rewrite(frame) {
      delete frame.widgets;
    },
  });
  const older = await peer(e.address, {
    reshape(frame) {
      if (frame.t === "welcome") delete frame.widgets;
    },
  });
  await connected(older.client);
  await markPhone(me, e.address);
  expect(older.client.state.connection.widgets).toBe(false);
  expect(older.sockets[0]?.sent.find((f) => f.t === "follow")).not.toHaveProperty("widgets");
  const { key } = await me.apply({ type: "createTask", botId, text: "Make it", label: null });
  const widget = await until(me.client, ({ widgets }) => widgets?.[0]);
  await until(legacy.client, ({ tasksByBot }) => tasksByBot[botId]?.length);
  expect(legacy.client.state.widgets).toBeUndefined();
  await expect(
    older.apply({ type: "removeWidget", widgetId: widget.id, stamp: stamp(older.client) }),
  ).rejects.toThrow();
  for (const kind of ["widget.make", "widget.change", "widget.refresh"]) {
    await expect(
      me.client.command(kind, {
        botId,
        taskId: key,
        widgetId: widget.id,
        design,
        data: { values: {} },
      }),
    ).rejects.toThrow();
  }
});

it("#7457: a rejected design tells the bot which block to fix and an identical retry makes only one widget", async () => {
  const broken = { ...design, sizes: { small: { type: "meter", value: "{count}" } } };
  const e = await engine([
    [
      { ...make, id: "bad", input: { design: broken, values: {} } },
      { ...make, tell: false },
      { ...make, id: "again", tell: false },
      { type: "say", pieces: ["Finished"] },
    ],
  ]);
  const me = await peer(e.address);
  const botId = await bot(me);
  await markPhone(me, e.address);
  const { key } = await me.apply({
    type: "createTask",
    botId,
    text: "Count",
    label: null,
  });
  await until(me.client, ({ transcripts }) => transcripts[key]?.items.length === 3);
  expect(JSON.stringify(me.client.state.transcripts[key]?.items)).toContain(
    "sizes.small.meter.value",
  );
  expect(me.client.state.widgets).toHaveLength(1);
});

it("#7457: a bot can make a widget only once an iPhone marked as the owner's shows them, also after a restart", async () => {
  const first = await engine([[make]]);
  const me = await peer(first.address);
  const botId = await bot(me);
  const pair = async (showsWidgets: boolean) => {
    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const phone = await peer(first.address, { pair: { code, name: "iPhone" }, showsWidgets });
    await connected(phone.client);
    const { key } = await me.apply({ type: "createTask", botId, text: "Next up", label: null });
    const chat = () => me.client.state.transcripts[key];
    await until(me.client, () => chat()?.items.length === 2);
    expect(me.client.state.widgets).toEqual([]);
    return JSON.stringify(chat()!.items);
  };
  expect(await pair(false)).toContain("open the newest Clawtrate app on an iPhone");
  expect(await pair(true)).toContain("tap Mark as yours");
  await markPhone(me, first.address);
  await first.close();
  const second = await engine([[make]], { home: first.home });
  const again = await peer(second.address);
  await connected(again.client);
  await again.apply({ type: "createTask", botId, text: "Next up", label: null });
  await until(again.client, ({ widgets }) => widgets?.length === 1);
});
