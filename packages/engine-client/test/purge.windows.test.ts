// A Windows program shares a file for reading but not deletion, after the bot has moved aside.
// The engine, its scripted agent, the file and every replacement use temporary homes.
import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, until } from "./engine.ts";

async function holdOpen(path: string) {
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
    windowsHide: true,
    timeout: 45_000,
  });
  let error = "";
  child.stderr.on("data", (data: Buffer) => (error += String(data)));
  child.on("error", (cause) => (error += cause.message));
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  const release = async () => {
    if (!child.stdin.writableEnded) child.stdin.end();
    expect(await ended, error).toBe(0);
  };
  onTestFinished(release);
  await new Promise<void>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (data: Buffer) => {
      out += String(data);
      if (out.includes("held")) resolve();
    });
    void ended.then(() => reject(new Error(`The file holder ended early. ${error}`)));
  });
  return release;
}

function identity(path: string) {
  const { ino, birthtimeNs } = lstatSync(path, { bigint: true });
  expect(ino).not.toBe(0n);
  expect(birthtimeNs).toBeGreaterThan(0n);
  return { ino, birthtimeNs };
}

/** A real removal and purge, with an open file left inside the removed folder. */
async function pending(partial = false) {
  const first = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const { home } = first;
  const me = await peer(first.address);
  const { client } = me;
  const botId = await bot(me, "Notes");
  const { key } = await me.apply({ type: "createTask", botId, text: "Plan", label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(client, () => client.record(key)?.turns[0]?.status === "finished");
  expect(client.record(key)?.messages.length).toBeGreaterThan(0);

  const bots = join(home, "bots");
  const before = join(bots, botId);
  const folder = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  writeFileSync(join(before, "sheet.csv"), "Mine");
  const original = identity(before);
  await client.command("bot.remove", { botId });
  await until(client, () => client.bot(botId)?.status === "removed");
  expect(identity(folder)).toEqual(original);
  const settings = readFileSync(join(folder, "bot.json"));
  const file = join(folder, "sheet.csv");
  const release = await holdOpen(file);
  // Make the partial case independent of the order Windows enumerates the files.
  if (partial) unlinkSync(join(folder, "bot.json"));
  const reports: unknown[] = [];
  client.onBotPurged((report) => reports.push(report));
  await client.command("bot.purge", { botId });
  await until(client, () => !client.bot(botId));
  expect(reports).toEqual([{ botId, filesLeft: expect.stringMatching(/^(busy|unavailable)$/) }]);
  await first.close();
  expect(identity(folder)).toEqual(original);
  expect(readFileSync(file, "utf8")).toBe("Mine");
  if (partial) expect(existsSync(join(folder, "bot.json"))).toBe(false);
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    expect(db.prepare("SELECT id FROM bots WHERE id = ?").all(botId)).toEqual([]);
    expect(db.prepare("SELECT id FROM tasks WHERE bot_id = ?").all(botId)).toEqual([]);
    expect(db.prepare("SELECT id FROM messages").all()).toEqual([]);
    expect(db.prepare("SELECT key FROM meta WHERE key GLOB 'purge-folder:*'").all()).toHaveLength(
      1,
    );
  } finally {
    db.close();
  }
  return { home, folder, file, settings, original, release };
}

describe.runIf(process.platform === "win32")("deleting a bot's files on Windows", () => {
  for (const partial of [false, true]) {
    const when = partial ? "after bot.json has gone" : "after the bot moves aside";
    it(`#6116: an open file ${when} leaves no chat and goes on restart once released`, async () => {
      const { home, folder, file, original, release } = await pending(partial);
      const held = await engine([], { home });
      expect(identity(folder)).toEqual(original);
      expect(readFileSync(file, "utf8")).toBe("Mine");
      await held.close();
      await release();
      await engine([], { home });
      expect(existsSync(folder)).toBe(false);
    }, 60_000);
  }

  it("#6133: Delete in Settings says a file is still open, and finishes once it's released", async () => {
    const { home, folder, file, original, release } = await pending();
    const me = await peer((await engine([], { home })).address);
    const list = () => me.apply({ type: "listUnfinishedDeletions" });
    // Windows can give either for a file that is open.
    const filesLeft = expect.stringMatching(/^(busy|unavailable)$/);
    const [left, ...rest] = await list();
    expect(rest).toEqual([]);
    expect(left).toMatchObject({ name: "Notes", path: folder, filesLeft });
    const finish = () => me.apply({ type: "finishDeletion", id: left!.id });
    expect(await finish()).toEqual({ filesLeft });
    expect(identity(folder)).toEqual(original);
    expect(readFileSync(file, "utf8")).toBe("Mine");
    expect(await list()).toMatchObject([{ id: left!.id, path: folder, filesLeft }]);
    await release();
    expect(await finish()).toEqual({ folder: "deleted" });
    expect(existsSync(folder)).toBe(false);
    expect(await list()).toEqual([]);
  }, 60_000);

  for (const copied of [false, true]) {
    const which = copied ? "with a copy of bot.json" : "without bot.json";
    it(`#6116: a replacement folder ${which} survives restart intact`, async () => {
      const { home, folder, settings, original, release } = await pending();
      await release();
      renameSync(folder, folder + "-old");
      mkdirSync(folder);
      if (copied) writeFileSync(join(folder, "bot.json"), settings);
      writeFileSync(join(folder, "keep"), "New");
      const replacement = identity(folder);
      expect(replacement).not.toEqual(original);
      await engine([], { home });
      expect(identity(folder)).toEqual(replacement);
      expect(readFileSync(join(folder, "keep"), "utf8")).toBe("New");
      if (copied) expect(readFileSync(join(folder, "bot.json"))).toEqual(settings);
      expect(readFileSync(join(folder + "-old", "sheet.csv"), "utf8")).toBe("Mine");
    }, 60_000);
  }

  it("#6116: restart leaves a junction and its target intact", async () => {
    const { home, folder, release } = await pending();
    await release();
    renameSync(folder, folder + "-old");
    const outside = tempDir("outside-");
    writeFileSync(join(outside, "keep"), "Safe");
    symlinkSync(outside, folder, "junction");
    await engine([], { home });
    expect(lstatSync(folder).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(folder, "keep"), "utf8")).toBe("Safe");
    expect(readFileSync(join(outside, "keep"), "utf8")).toBe("Safe");
  }, 60_000);

  it("#6116: new Notes gets notes-2 while old files wait and survives cleanup", async () => {
    const { home, folder, release } = await pending();
    const held = await engine([], { home });
    const newId = await bot(await peer(held.address), "Notes");
    expect(newId).toBe("notes-2");
    const file = join(home, "bots", newId, "sheet.csv");
    writeFileSync(file, "New");
    await held.close();
    await release();
    const last = await engine([], { home });
    expect(readFileSync(file, "utf8")).toBe("New");
    expect(existsSync(folder)).toBe(false);
    const { client } = await peer(last.address);
    await until(client, () => client.bot(newId));
    expect(client.bot(newId)).toMatchObject({ name: "Notes", status: "ready" });
  }, 60_000);
});
