import { reviewOf } from "@clawtrate/core";
import type * as Fs from "node:fs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { resultView } from "../../ui/src/bots/delete-words.ts";
import { bot, engine, peer, until } from "./engine.ts";

// Refuse only the rename between this bot's folder and its place in .removed.
const disk = vi.hoisted(() => ({ folder: "", held: 0, attempts: 0, code: "EBUSY" }));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const renameSync: typeof fs.renameSync = (from, to) => {
    if ((from === disk.folder || to === disk.folder) && ++disk.attempts <= disk.held)
      throw Object.assign(new Error(disk.code), { code: disk.code });
    fs.renameSync(from, to);
  };
  return { ...fs, renameSync };
});

async function setup() {
  const pause = Promise.withResolvers<void>();
  const { address, home, agent } = await engine(
    [
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["First done."] },
      ],
      [{ type: "say", pieces: ["Second done."] }],
    ],
    { agent: { clock: { sleep: () => pause.promise } } },
  );
  const closed: number[] = [];
  const open = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    const session = await open(input);
    session.subscribe((event) => {
      if (event.type === "session" && event.status === "closed") closed.push(disk.attempts);
    });
    return session;
  };
  const me = await peer(address);
  const botId = await bot(me, "Notes");
  const folder = join(home, "bots", botId);
  const file = join(folder, "sheet.csv");
  writeFileSync(file, "Mine");
  const read = await me.apply({ type: "readBotDelete", botId });
  const remove = (deleteFiles = false) =>
    me.apply({
      type: "deleteBot",
      botId,
      stamp: read.stamp,
      reviewed: reviewOf(read),
      typed: "Notes",
      deleteFiles,
    });
  const undo = () => me.apply({ type: "restoreBot", botId, stamp: read.stamp });
  const hold = (held: number, code = "EBUSY") =>
    Object.assign(disk, { folder, held, attempts: 0, code });
  return {
    me,
    botId,
    file,
    agent,
    closed,
    stamp: read.stamp,
    remove,
    undo,
    hold,
    release: pause.resolve,
  };
}

it("#6117: a failed move stops the run but keeps the queued message, files and routine", async () => {
  const { me, botId, file, stamp, remove, hold, release } = await setup();
  await until(me.client, (state) => state.routines.status === "loaded");
  const made = await me.apply({
    type: "createRoutine",
    key: "draft",
    stamp,
    input: {
      botId,
      name: "Hourly",
      text: "Read the sheet.",
      schedule: { kind: "every", everyMs: 3600000, expr: null, tz: null, at: null, name: null },
      target: "isolated",
      delivery: "none",
    },
  });
  if (made.status !== "saved") throw new Error("Routine not saved");
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Plan" });
  await me.apply({ type: "openSession", key });
  const record = () => me.client.record(key)!;
  await until(me.client, () => record().turns[0]?.status === "running");
  await me.apply({ type: "sendMessage", key, text: "Second", mode: "queue", attachmentIds: [] });
  const before = record();
  expect(before.turns.map((turn) => turn.status)).toEqual(["running", "queued"]);

  hold(Infinity);
  const result = await remove();
  expect(result).toMatchObject({
    kind: "unconfirmed",
    moveFailed: true,
    listed: true,
    message: expect.stringContaining("The work Notes was doing was stopped."),
  });
  expect(me.client.bot(botId)?.status).toBe("ready");
  expect(readFileSync(file, "utf8")).toBe("Mine");
  expect(await me.apply({ type: "readRoutine", id: made.routine.id })).toMatchObject({
    enabled: true,
    nextRunAt: made.routine.nextRunAt,
  });
  expect(record().turns[0]?.status).toBe("stopped");
  expect(record().messages).toEqual(before.messages);
  release();
  await until(me.client, () => record().turns[1]?.status === "finished");
  expect(record().messages.map((message) => message.text)).toEqual(
    expect.arrayContaining(["First", "Second", "First done."]),
  );
});

const heldFile = /another program.*close.*try again/i;

it("#6116: a held file blocks the first move and the engine never purges the bot", async () => {
  const { me, botId, file, remove, hold } = await setup();
  hold(Infinity);
  const result = await remove(true);
  expect(resultView("Notes", result, "this computer")).toMatchObject({
    title: "Notes wasn't deleted",
    lines: [{ text: expect.stringMatching(heldFile) }],
    check: false,
  });
  expect(disk.attempts).toBe(6);
  expect(me.client.bot(botId)?.status).toBe("ready");
  expect(readFileSync(file, "utf8")).toBe("Mine");
  expect(me.sockets.flatMap((socket) => socket.sent).map((frame) => frame.kind)).not.toContain(
    "bot.purge",
  );
});

it("#6117: Delete and Undo retry a folder move when a file is released", async () => {
  const { remove, undo, file, hold } = await setup();
  hold(2);
  expect(await remove()).toMatchObject({ kind: "answered" });
  expect(disk.attempts).toBe(3);
  hold(2, "EPERM");
  expect(await undo()).toEqual({ kind: "restored" });
  expect(disk.attempts).toBe(3);
  expect(readFileSync(file, "utf8")).toBe("Mine");
});

it("#6117: Undo explains a held file and works again once it closes", async () => {
  const { me, botId, remove, undo, hold, file } = await setup();
  expect(await remove()).toMatchObject({ kind: "answered" });
  hold(Infinity);
  expect(await undo()).toMatchObject({
    kind: "refused",
    again: true,
    message: expect.stringMatching(heldFile),
  });
  expect(disk.attempts).toBe(6);
  expect(me.client.bot(botId)?.status).toBe("removed");
  hold(0);
  expect(await undo()).toEqual({ kind: "restored" });
  expect(readFileSync(file, "utf8")).toBe("Mine");
});

it("#6117: Delete and Undo distinguish a permission refusal from a held file", async () => {
  const { remove, undo, hold } = await setup();
  hold(Infinity, "EACCES");
  const denied = { message: expect.stringMatching(/permission/i) };
  expect(await remove()).toMatchObject(denied);
  expect(await remove()).toMatchObject(denied);
  expect(disk.attempts).toBe(12);
  hold(0);
  expect(await remove()).toMatchObject({ kind: "answered" });
  hold(Infinity, "EACCES");
  expect(await undo()).toMatchObject({ kind: "refused", again: true, ...denied });
});

it("#6117: Delete closes an idle session before moving the folder and leaves it usable on failure", async () => {
  const { me, botId, agent, closed, release, hold, remove } = await setup();
  release();
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => me.client.record(key)?.turns[0]?.status === "finished");
  hold(Infinity);
  expect(await remove()).toMatchObject({ moveFailed: true });
  expect(closed).toEqual([0]);
  await me.apply({
    type: "sendMessage",
    key,
    text: "Still here?",
    mode: "auto",
    attachmentIds: [],
  });
  await until(me.client, () => me.client.record(key)?.turns[1]?.status === "finished");
  expect(agent.started.at(-1)?.text).toBe("Still here?");
});

it("#6116: a successful retry stops the active session before deleting the files", async () => {
  const { me, botId, closed, hold, remove } = await setup();
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => me.client.record(key)?.turns[0]?.status === "running");
  hold(2);
  expect(await remove(true)).toMatchObject({ kind: "answered", folder: "deleted" });
  expect(closed).toEqual([0]);
  expect(me.client.bot(botId)).toBeUndefined();
});

it("#6117: a repeat Delete waits for its own result when the previous move failed", async () => {
  const { me, remove, hold } = await setup();
  hold(Infinity);
  expect(await remove()).toMatchObject({
    moveFailed: true,
    message: expect.stringMatching(heldFile),
  });
  hold(0);
  me.hold.when = (frame) => frame.t === "shell";
  const again = remove();
  await vi.waitFor(() => expect(disk.attempts).toBe(1));
  me.hold.when = null;
  for (const frame of me.hold.frames.splice(0)) frame.deliver();
  expect(await again).toMatchObject({ kind: "answered" });
});

it("#6117: a permission refusal says when Delete stopped a run", async () => {
  const { me, botId, agent, remove, hold } = await setup();
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(
    me.client,
    () => me.client.record(key)?.turns[0]?.status === "running" && agent.started.length > 0,
  );
  hold(Infinity, "EACCES");
  expect(await remove()).toMatchObject({
    kind: "unconfirmed",
    listed: true,
    moveFailed: true,
    message: expect.stringMatching(/permission.*The work Notes was doing was stopped\./i),
  });
  expect(me.client.bot(botId)?.failure).toBe("move-denied-stopped");
  expect(me.client.record(key)?.turns[0]?.status).toBe("stopped");
});
