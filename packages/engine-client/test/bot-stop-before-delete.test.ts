// A confirmed Delete holds only its own bot's starts until the folder move settles.
import { reviewOf } from "@clawtrate/core";
import type * as Fs from "node:fs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { STOP_CONFIRM_MS } from "../../engine/src/turns/runner.ts";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const disk = vi.hoisted(() => ({ folder: "", held: false, log: [] as string[] }));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const renameSync: typeof fs.renameSync = (from, to) => {
    if (from === disk.folder) {
      disk.log.push("move");
      if (disk.held) throw Object.assign(new Error("held"), { code: "EBUSY" });
    }
    fs.renameSync(from, to);
  };
  return { ...fs, renameSync };
});

async function running(
  hang?: "interrupt" | "close" | "reject" | "reject-on-stop" | "open" | "exit",
) {
  const work = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  let first = true;
  const { address, home, agent, clock } = await engine(
    [
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Done."] },
      ],
    ],
    {
      agent: {
        clock: {
          sleep: async () => {
            if (!first) return;
            first = false;
            await work.promise;
          },
        },
      },
    },
  );
  const me = await peer(address);
  const botId = await bot(me, "Notes");
  const folder = join(home, "bots", botId);
  Object.assign(disk, { folder, held: false, log: [] });
  const open = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    const session = await open(input);
    if (input?.cwd !== folder) return session;
    if (hang === "exit" && agent.started.length > 0) {
      session.subscribe((event) => {
        if (event.type === "session" && event.status === "closed") disk.log.push("idle closed");
      });
      return session;
    }
    if (hang === "exit") input.programStarted?.(end.promise.then(() => true as const));
    if (hang === "open") {
      disk.log.push("opening");
      input.signal?.addEventListener("abort", () => disk.log.push("aborted"));
      await end.promise;
    }
    const interrupt = session.interruptTurn.bind(session);
    session.interruptTurn = async () => {
      disk.log.push("stop");
      if (hang === "interrupt") await end.promise;
      if (hang === "reject-on-stop") await close();
      else await interrupt();
    };
    const close = session.close.bind(session);
    session.close = async () => {
      disk.log.push("closing");
      if (hang === "reject" || hang === "reject-on-stop") throw new Error("Could not close");
      if (hang === "close") await end.promise;
      // A program can still write by absolute path until its close resolves.
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "last.txt"), "Last write");
      await close();
      disk.log.push("closed");
    };
    return session;
  };
  onTestFinished(() => {
    end.resolve();
    work.resolve();
  });
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Plan" });
  await me.apply({ type: "openSession", key });
  const chat = () => me.client.record(key)!;
  await until(
    me.client,
    () => chat().turns[0]?.status === "running" && (hang === "open" || agent.started.length > 0),
  );
  if (hang === "open") await vi.waitFor(() => expect(disk.log).toEqual(["opening"]));
  const read = await me.apply({ type: "readBotDelete", botId });
  const confirm = () =>
    me.apply({
      type: "deleteBot",
      botId,
      stamp: read.stamp,
      reviewed: reviewOf(read),
      typed: "Notes",
      deleteFiles: false,
    });
  const remove = () => me.client.command("bot.remove", { botId, stopWork: true });
  return { me, botId, folder, agent, clock, chat, key, remove, confirm, end: end.resolve };
}

it("#6117: Delete waits for the program's last write before moving the bot, so Undo works", async () => {
  const { me, botId, folder, chat, remove } = await running();
  await remove();
  await until(me.client, () => me.client.bot(botId)?.status === "removed");
  expect(disk.log).toEqual(["stop", "closing", "closed", "move"]);
  expect(existsSync(folder)).toBe(false);
  await me.client.command("bot.restore", { botId });
  await until(me.client, () => me.client.bot(botId)?.status === "ready");
  expect(readFileSync(join(folder, "last.txt"), "utf8")).toBe("Last write");
  expect(chat().turns[0]?.status).toBe("stopped");
});

it("#6117: Delete waits for a late-opening session and gives it no input", async () => {
  const { agent, remove, end, me, botId } = await running("open");
  await remove();
  await vi.waitFor(() => expect(disk.log).toEqual(["opening", "aborted"]));
  end();
  await until(me.client, () => me.client.bot(botId)?.status === "removed");
  expect(disk.log).toEqual(["opening", "aborted", "closing", "closed", "move"]);
  expect(agent.started).toHaveLength(0);
});

const notStopped = {
  kind: "unconfirmed",
  moveFailed: true,
  listed: true,
  message: "Notes couldn't be stopped.",
};

it("#6117: Delete waits for the active program to exit before closing idle sessions", async () => {
  const { me, botId, confirm, end } = await running("exit");
  const { key } = await me.apply({ type: "createTask", botId, text: "Idle", label: "Idle" });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => me.client.record(key)?.turns[0]?.status === "finished");
  const result = confirm();
  await vi.waitFor(() => expect(disk.log).toContain("closed"));
  expect(disk.log).toEqual(["stop", "closing", "closed"]);
  end();
  expect(await result).toMatchObject({ kind: "answered" });
  expect(disk.log).toEqual(["stop", "closing", "closed", "idle closed", "move"]);
});

it("#6117: Delete still waits for a local program after its session closed and the first Delete timed out", async () => {
  const { confirm, folder, clock, end } = await running("exit");
  const first = confirm();
  await vi.waitFor(() => expect(disk.log).toContain("closed"));
  clock.advance(STOP_CONFIRM_MS);
  expect(await first).toMatchObject(notStopped);
  expect(existsSync(folder)).toBe(true);
  const after = vi.spyOn(clock, "after");
  const second = confirm();
  await vi.waitFor(() => expect(after).toHaveBeenCalledWith(STOP_CONFIRM_MS, expect.any(Function)));
  clock.advance(STOP_CONFIRM_MS);
  expect(await second).toMatchObject(notStopped);
  expect(disk.log).not.toContain("move");
  end();
  expect(await confirm()).toMatchObject({ kind: "answered" });
  expect(disk.log).toEqual(["stop", "closing", "closed", "move"]);
});

for (const refusal of ["reject", "reject-on-stop"] as const) {
  it(`#6117: Delete never moves the folder after repeated close refusals (${refusal})`, async () => {
    const { confirm, folder } = await running(refusal);
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await confirm()).toMatchObject(notStopped);
      expect(existsSync(folder)).toBe(true);
    }
    expect(disk.log).toEqual(["stop", "closing", "closing", "closing"]);
  });
}

for (const hang of ["interrupt", "close"] as const) {
  it(`#6117: Delete leaves the folder alone when the program doesn't ${hang} in time`, async () => {
    const { me, botId, folder, clock, confirm } = await running(hang);
    const result = confirm();
    await vi.waitFor(() => expect(disk.log.length).toBeGreaterThan(0));
    clock.advance(STOP_CONFIRM_MS);
    expect(await result).toMatchObject(notStopped);
    expect(disk.log).not.toContain("move");
    expect(me.client.bot(botId)).toMatchObject({ status: "ready", failure: "stop-unconfirmed" });
    expect(existsSync(folder)).toBe(true);
  });
}

it("#6117: Delete holds queued messages and routines for one bot and releases them after a failed move", async () => {
  const { me, botId, key, agent, chat, remove, end } = await running("close");
  const other = await bot(me, "Other");
  await until(me.client, (state) => state.routines.status === "loaded");
  const made = await me.apply({
    type: "createRoutine",
    key: "draft",
    stamp: stamp(me.client),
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
  await me.apply({ type: "sendMessage", key, text: "Second", mode: "queue", attachmentIds: [] });
  disk.held = true;
  await remove();
  await vi.waitFor(() => expect(disk.log.length).toBeGreaterThan(0));
  expect(disk.log).toEqual(["stop", "closing"]);
  await me.client.command("checkin.run", { checkInId: made.routine.id });
  await me.apply({ type: "createTask", botId: other, text: "Elsewhere", label: "Other" });
  await vi.waitFor(() => expect(agent.started.map((turn) => turn.text)).toContain("Elsewhere"));
  expect(agent.started.map((turn) => turn.text)).toEqual(["First", "Elsewhere"]);
  expect(chat().turns.map((turn) => turn.status)).toEqual(["stopped", "queued"]);
  end();
  await vi.waitFor(() => expect(disk.log).toContain("move"));
  expect(agent.started).toHaveLength(2);
  await until(me.client, () => me.client.bot(botId)?.failure);
  expect(me.client.bot(botId)).toMatchObject({ status: "ready", failure: "file-busy-stopped" });
  await until(me.client, () => chat().turns[1]?.status === "finished");
  await vi.waitFor(() => expect(agent.started).toHaveLength(4));
  expect(agent.started.map((turn) => turn.text)).toEqual(
    expect.arrayContaining(["Second", expect.stringContaining("Read the sheet.")]),
  );
  expect(chat().turns.map((turn) => turn.status)).toEqual(["stopped", "finished"]);
});
