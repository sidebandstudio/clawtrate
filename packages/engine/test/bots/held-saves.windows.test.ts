import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { FILE_HELD, FILE_MAY_BE_HELD, hashText } from "../../src/bots/files.ts";
import { startEngine } from "../../src/index.ts";
import { notesHome, ORIGINAL } from "../memory-home.ts";
import { keepFolderHelper, manualClock, owner, SECRET, type Frame } from "../socket.ts";

keepFolderHelper();

const before = "Keep this.\n";
const text = "Keep that.\n";

async function notes() {
  const home = join(realpathSync.native(tempDir("held-saves-")), "home");
  const clock = manualClock();
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    clock,
  });
  onTestFinished(() => engine.close());
  const setup = await owner(engine.port);
  setup.send({ t: "follow", stream: "shell" });
  setup.send({
    t: "command",
    id: "new",
    kind: "bot.create",
    payload: { name: "Notes", job: "Helps.", agent: "codex" },
  });
  let botId = "";
  for (;;) {
    const frame = await setup.next();
    if (frame.t === "result") {
      expect(frame.ok).toBe(true);
      botId = (frame.made as string[])[0]!;
    }
    if (
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready")
    )
      break;
  }
  const peer = await owner(engine.port);
  const folder = join(home, "bots", botId);
  const name = "MEMORY.md";
  const path = join(folder, name);
  writeFileSync(path, before);
  const save = () =>
    peer.send({
      t: "call",
      kind: "bot.file.write",
      id: "save",
      payload: { botId, name, text, hash: hashText(before) },
    });
  const stillWaiting = async () => {
    peer.send({ t: "ping" });
    expect(await peer.next()).toEqual({ t: "pong" });
  };
  const leftovers = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".tmp"),
    );
  return { clock, peer, path, botId, folder, save, stillWaiting, leftovers };
}

/** Holds `path` open in another program that shares it as `share` says, until `release`. */
async function heldOpen(path: string, share: "None" | "ReadWrite") {
  const program = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script =
    "$ErrorActionPreference='Stop'\n" +
    "$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','ReadWrite',$env:CLAWTRATE_SHARE)\n" +
    "[Console]::Out.WriteLine('held')\n" +
    "[void][Console]::In.ReadToEnd()\n" +
    "$f.Close()";
  const child = spawn(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CLAWTRATE_HELD: path, CLAWTRATE_SHARE: share },
    windowsHide: true,
  });
  let said = "";
  child.stderr.on("data", (data: Buffer) => (said += String(data)));
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", (error) => {
      said += error.message;
      resolve();
    });
  });
  const release = async () => {
    child.stdin.end();
    await ended;
  };
  onTestFinished(release);
  await Promise.race([
    new Promise((resolve) => child.stdout.once("data", resolve)),
    ended.then(() => {
      throw new Error(`The other program ended first: ${said}`);
    }),
  ]);
  return { release };
}

describe.runIf(process.platform === "win32")("saving a file held open on Windows", () => {
  it("#6130: a blocked rename cannot save notes after the chat was deleted on Windows", async () => {
    const e = await notesHome();
    const held = await heldOpen(e.notes, "ReadWrite");
    e.peer.send({
      t: "call",
      id: "save",
      kind: "bot.file.write",
      payload: {
        botId: e.botId,
        name: `memory/tasks/${e.taskId}.md`,
        text,
        hash: hashText(ORIGINAL),
      },
    });
    e.peer.send({ t: "ping" });
    expect(await e.peer.next()).toEqual({ t: "pong" });
    await e.deleteTask();
    expect(readFileSync(e.notes, "utf8")).toBe(ORIGINAL);
    await held.release();
    e.clock.advance(100);
    expect(await e.peer.next()).toMatchObject({
      id: "save",
      ok: false,
      reason: "This chat was deleted. Your changes weren't saved.",
    });
    expect(readFileSync(e.notes, "utf8")).toBe(ORIGINAL);
    await e.restart();
    expect(existsSync(e.notes)).toBe(false);
  }, 60_000);

  it.each(["ReadWrite", "None"] as const)(
    "#6117: a save finishes after a program sharing %s closes its handle",
    async (share) => {
      const e = await notes();
      const held = await heldOpen(e.path, share);
      e.save();
      await e.stillWaiting();
      e.clock.advance(100);
      await e.stillWaiting();
      expect(e.leftovers()).toEqual([]);
      await held.release();
      e.clock.advance(100);
      expect(await e.peer.next()).toMatchObject({ ok: true });
      expect(readFileSync(e.path, "utf8")).toBe(text);
      expect(e.leftovers()).toEqual([]);
    },
    60_000,
  );

  it.each(["ReadWrite", "None"] as const)(
    "#6117: a program sharing %s throughout leaves the original file intact",
    async (share) => {
      const e = await notes();
      const held = await heldOpen(e.path, share);
      e.save();
      await e.stillWaiting();
      for (let n = 0; n < 4; n++) e.clock.advance(100);
      await e.stillWaiting();
      e.clock.advance(100);
      const answer = await e.peer.next();
      expect(answer.ok).toBe(false);
      expect([FILE_HELD, FILE_MAY_BE_HELD]).toContain(answer.reason);
      await held.release();
      expect(readFileSync(e.path, "utf8")).toBe(before);
      expect(e.leftovers()).toEqual([]);
    },
    60_000,
  );

  it("#6117: a retry waits for a program to release the bot's settings too", async () => {
    const e = await notes();
    const memory = await heldOpen(e.path, "ReadWrite");
    e.save();
    await e.stillWaiting();
    await memory.release();
    const settings = await heldOpen(join(e.folder, "bot.json"), "None");
    e.clock.advance(100);
    await e.stillWaiting();
    expect(readFileSync(e.path, "utf8")).toBe(before);
    expect(e.leftovers()).toEqual([]);
    await settings.release();
    e.clock.advance(100);
    expect(await e.peer.next()).toMatchObject({ id: "save", ok: true });
    expect(readFileSync(e.path, "utf8")).toBe(text);
    expect(e.leftovers()).toEqual([]);
  }, 60_000);

  it("#6117: a memory item rolls its archive back until the file can be replaced", async () => {
    const e = await notes();
    e.peer.send({ t: "read", id: "list", kind: "bot.memory", payload: { botId: e.botId } });
    const list = await e.peer.next();
    const item = (list.value as { items: Frame[] }).items.find(
      (entry) => entry.text === before.trim(),
    );
    expect(item).toBeDefined();
    const archive = join(e.folder, "archive", "memory.md");
    const held = await heldOpen(e.path, "ReadWrite");
    e.peer.send({
      t: "call",
      kind: "bot.memory.item",
      id: "edit",
      payload: { botId: e.botId, id: item!.id, text },
    });
    await e.stillWaiting();
    expect(readFileSync(archive, "utf8")).not.toContain("<!-- archived ");
    expect(readFileSync(e.path, "utf8")).toBe(before);
    expect(e.leftovers()).toEqual([]);
    await held.release();
    e.clock.advance(100);
    expect(await e.peer.next()).toMatchObject({ ok: true });
    expect(readFileSync(archive, "utf8").match(/<!-- archived /g)).toHaveLength(1);
    expect(readFileSync(e.path, "utf8")).toBe(text);
    expect(e.leftovers()).toEqual([]);
  }, 60_000);
});
