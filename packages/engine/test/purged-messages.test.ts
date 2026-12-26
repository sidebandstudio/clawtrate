// A bot deleted for good takes what a person sent it along, also a message kept as its chat was
// archived or the bot deleted (#6218): from the record, its events and the disk, on a real engine
// with the scripted agent.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

const WORDS = "a made-up sentence nobody else writes";
const BYTES = "a made-up file nobody else has\n";

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function ask(peer: Peer, t: "command" | "call", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = await until(
    peer,
    (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id,
  );
  expect(answer, kind).toMatchObject({ ok: true });
  return answer;
}

/** A file sent to the task's engine; its id. */
async function put(peer: Peer, taskId: string, name: string): Promise<string> {
  const bytes = Buffer.from(BYTES + name);
  const begun = await ask(peer, "call", "file.put.begin", { taskId, name, size: bytes.length });
  const { uploadId } = begun.value as { uploadId: string };
  const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
  await ask(peer, "call", "file.put.piece", piece);
  const { value } = await ask(peer, "call", "file.put.end", { uploadId });
  return (value as { fileId: string }).fileId;
}

/** Every file below the folder, but the record's own. */
const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => !path.includes("record.sqlite") && statSync(path).isFile());

/** The home's engine, and the owner's app on it, following the bots. */
async function engineOn(home: string) {
  // Every run stays at work until it is stopped.
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 4 }, () => [{ type: "pause" as const, ms: 1 }]),
    clock: { sleep: () => new Promise<void>(() => {}) },
  });
  const agents = new Map([["codex", agent]]);
  const engine = await startEngine({ home, ownerSecret: SECRET, agents, env: {} });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  /** Once the bot or the chat stands so. */
  const isNow = (list: "bots" | "tasks", id: string, status: string) =>
    until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        (frame[list] as Frame[]).some((each) => each.id === id && each.status === status),
    );
  return { engine, peer, isNow };
}

/** What a closed engine's home holds of the messages: their chats, each table, each file. */
function held(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    return {
      chats: db
        .prepare("SELECT task_id FROM messages WHERE text = ? ORDER BY rowid")
        .all(WORDS)
        .map((row) => row.task_id),
      tables: tables
        .map(({ name }) => String(name))
        .filter((name) => {
          const rows = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all());
          return rows.includes(WORDS) || rows.includes("waits-");
        }),
      files: filesIn(home).filter((path) => readFileSync(path, "utf8").includes(BYTES.trim())),
    };
  } finally {
    db.close();
  }
}

it("#6218: a bot deleted for good takes its kept messages along, with their words in every table and their files", async () => {
  const home = join(tempDir("purged-messages-"), "home");
  const { engine, peer, isNow } = await engineOn(home);
  const bot = { name: "Ada", job: "Helps.", agent: "codex" };
  const [botId] = (await ask(peer, "command", "bot.create", bot)).made as [string];
  await isNow("bots", botId, "ready");
  // In each chat one message at work, and one behind it that never begins.
  const chats: string[] = [];
  for (const name of ["waits-archived.txt", "waits-deleted.txt"]) {
    const task = await ask(peer, "command", "task.create", { botId, title: "Plan" });
    const [taskId] = task.made as [string];
    chats.push(taskId);
    await ask(peer, "command", "message.send", { taskId, text: "Hello" });
    await isNow("tasks", taskId, "running");
    const files = [await put(peer, taskId, name)];
    await ask(peer, "command", "message.send", { taskId, text: WORDS, files });
  }
  await ask(peer, "command", "task.archive", { taskId: chats[0]!, stop: true });
  await ask(peer, "command", "bot.remove", { botId, stopWork: true });
  await isNow("bots", botId, "removed");
  await engine.close();
  const before = held(home);
  expect(before.chats).toEqual(chats);
  expect(before.tables).toEqual(expect.arrayContaining(["messages", "files", "events"]));
  expect(before.files).toHaveLength(2);

  const again = await engineOn(home);
  await ask(again.peer, "command", "bot.purge", { botId });
  await until(again.peer, (frame) => frame.t === "bot.purged");
  await again.engine.close();
  expect(held(home)).toEqual({ chats: [], tables: [], files: [] });
});
