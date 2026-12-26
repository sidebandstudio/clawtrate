import { reviewOf } from "@clawtrate/core";
import { spawn } from "node:child_process";
import type * as Fs from "node:fs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, until } from "./engine.ts";

// Always run the real rename. Release the file only after Windows refuses this folder's move.
const watch = vi.hoisted(() => ({
  folder: "",
  failures: 0,
  release: undefined as (() => void) | undefined,
}));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const renameSync: typeof fs.renameSync = (from, to) => {
    try {
      fs.renameSync(from, to);
    } catch (error) {
      if (from === watch.folder && ++watch.failures === 1) watch.release?.();
      throw error;
    }
  };
  return { ...fs, renameSync };
});

async function holdOpen(path: string, cwd?: string) {
  const program = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script = `
    $ErrorActionPreference = 'Stop'
    $PSModuleAutoLoadingPreference = 'None'
    $file = [IO.File]::Open($env:CLAWTRATE_HELD, 'Open', 'Read', 'Read')
    try {
      [Console]::Out.WriteLine('held')
      [Console]::Out.Flush()
      [void][Console]::In.ReadToEnd()
    } finally { $file.Dispose() }
  `;
  const child = spawn(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CLAWTRATE_HELD: path },
    cwd,
    windowsHide: true,
    timeout: 45_000,
  });
  let error = "";
  child.stderr.on("data", (data: Buffer) => (error += String(data)));
  child.on("error", (cause) => (error += cause.message));
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  const release = () => {
    if (!child.stdin.writableEnded) child.stdin.end();
  };
  onTestFinished(async () => {
    release();
    expect(await ended, error).toBe(0);
  });
  await new Promise<void>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (data: Buffer) => {
      out += String(data);
      if (out.includes("held")) resolve();
    });
    void ended.then(() => reject(new Error(`The file holder ended early. ${error}`)));
  });
  return { release, ended };
}

async function setup() {
  const resume = Promise.withResolvers<void>();
  const { address, home, clock, agent } = await engine(
    [
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Done."] },
      ],
      [{ type: "say", pieces: ["Next."] }],
    ],
    { agent: { clock: { sleep: () => resume.promise } } },
  );
  const me = await peer(address);
  const botId = await bot(me, "Notes");
  const read = await me.apply({ type: "readBotDelete", botId });
  const folder = join(home, "bots", botId);
  const removed = join(home, "bots", ".removed", `${botId}-${clock.now()}`);
  writeFileSync(join(folder, "sheet.csv"), "Mine");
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
  return { me, botId, folder, removed, remove, undo, agent, resume: resume.resolve };
}

const advice = expect.stringMatching(/another program.*close.*try again/i);

describe.runIf(process.platform === "win32")("moving a bot with an open file on Windows", () => {
  for (const permanent of [false, true]) {
    it(`#6117: Delete ${permanent ? "for good" : "with Undo"} waits for the session holding its own folder to exit`, async () => {
      const { me, botId, folder, remove, undo, agent } = await setup();
      const holder = await holdOpen(join(folder, "sheet.csv"), folder);
      const open = agent.openSession.bind(agent);
      agent.openSession = async (input) => {
        expect(input?.cwd).toBe(folder);
        input?.programStarted?.(holder.ended.then(() => true as const));
        const session = await open(input);
        const close = session.close.bind(session);
        session.close = async () => {
          holder.release();
          await close();
        };
        return session;
      };
      const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: "Plan" });
      await me.apply({ type: "openSession", key });
      await until(
        me.client,
        () => me.client.record(key)?.turns[0]?.status === "running" && agent.started.length > 0,
      );
      Object.assign(watch, { folder, failures: 0, release: undefined });
      expect(await remove(permanent)).toMatchObject(
        permanent ? { kind: "answered", folder: "deleted" } : { kind: "answered" },
      );
      expect(watch.failures).toBe(0);
      expect(existsSync(folder)).toBe(false);
      if (!permanent) {
        expect(await undo()).toEqual({ kind: "restored" });
        expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
      }
    }, 60_000);
  }

  it("#6117: another program holding a file throughout Delete stops the run and leaves the queue intact", async () => {
    const { me, botId, folder, removed, remove, resume } = await setup();
    const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: "Plan" });
    await me.apply({ type: "openSession", key });
    const chat = () => me.client.record(key)!;
    await until(me.client, () => chat().turns[0]?.status === "running");
    await me.apply({
      type: "sendMessage",
      key,
      text: "Continue",
      mode: "queue",
      attachmentIds: [],
    });
    const file = join(folder, "sheet.csv");
    await holdOpen(file);
    const before = chat();
    expect(before.turns.map((turn) => turn.status)).toEqual(["running", "queued"]);
    Object.assign(watch, { folder, failures: 0, release: undefined });
    expect(await remove(true)).toMatchObject({ moveFailed: true, message: advice });
    expect(watch.failures).toBe(6);
    expect(me.client.bot(botId)?.status).toBe("ready");
    expect(existsSync(removed)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("Mine");
    expect(chat().messages).toEqual(before.messages);
    expect(chat().turns[0]?.status).toBe("stopped");
    resume();
    await until(me.client, () => chat().turns[1]?.status === "finished");
    expect(chat().messages.map((message) => message.text)).toEqual(
      expect.arrayContaining(["Start", "Done.", "Continue"]),
    );
  }, 60_000);

  it("#6117: Delete and Undo retry after Windows refuses a move and Undo can be tried again", async () => {
    const { me, botId, folder, removed, remove, undo } = await setup();
    const { release } = await holdOpen(join(folder, "sheet.csv"));
    Object.assign(watch, { folder, failures: 0, release });
    expect(await remove()).toMatchObject({ kind: "answered" });
    expect(watch.failures).toBeGreaterThan(0);

    const file = join(removed, "sheet.csv");
    const { release: close } = await holdOpen(file);
    Object.assign(watch, { folder: removed, failures: 0, release: undefined });
    expect(await undo()).toMatchObject({ kind: "refused", again: true, message: advice });
    expect(watch.failures).toBe(6);
    expect(me.client.bot(botId)?.status).toBe("removed");
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("Mine");

    Object.assign(watch, { failures: 0, release: close });
    expect(await undo()).toEqual({ kind: "restored" });
    expect(watch.failures).toBeGreaterThan(0);
    expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
  }, 60_000);
});
