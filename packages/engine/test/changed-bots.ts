// A bot on an engine several people share, with its folder on the disk and its record behind the
// socket, for the checks of who changed what the bot goes by: those that read the folder, which run
// on Windows too, and the rest. People are stand-ins written into the record. No agent runs.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { keepBefore, keepChanges, keepRun, lookAt, lookOutside } from "../src/bots/changes.ts";
import { createBot } from "../src/bots/index.ts";
import { botCallers, botEffectHandlers, botReaders } from "../src/bots/work.ts";
import { localPerson } from "../src/connections/record.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { createLibrary } from "../src/library/library.ts";
import { createFileStore } from "../src/tools/files.ts";
import type { From } from "../src/turns/speaker.ts";
import type { DeletedBots, RemovedBots, Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testConnection, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

export const OWNERS: From = { allowed: "owner", owner: true };
export const KITS: From = { allowed: "manage", owner: false, person: "kit" };
export const THEOS: From = { allowed: "manage", owner: false, person: "theo" };
export const DEVICE: Scope[] = ["read", "operate", "manage"];
export const ME = { owner: true, you: true };

/** A ready bot, Otto, that may read the owner's Gmail (unless `account` is false), and Kit and Theo. */
export async function engine({ team = true, account = true } = {}) {
  const botsRoot = tempDir("bot-changes-");
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const { id: otto, createdAt } = createBot(botsRoot, { name: "Otto", agent: "codex" });
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES (?, 'Otto', 'null', 'codex', 'ask', ?, 'ready', 'codex')`,
  ).run(otto, createdAt);
  testConnection(record, account ? otto : undefined);
  // The account is one the owner of this engine connected.
  db.prepare("UPDATE connections SET connected_by = ?").run(localPerson(db));
  const joined = () => {
    addPerson(db, "kit", "manager");
    addPerson(db, "theo", "manager");
  };
  if (team) joined();
  const kits = addDevice(record, db, "kit", DEVICE);
  const nobodys = addDevice(record, db, null, DEVICE);
  const marked = addDevice(record, db, null, DEVICE, true);
  const clock = manualClock();
  clock.advance(10_000);
  const store = createFileStore(tempDir("bot-changes-library-"), { under: "library" });
  const library = createLibrary({ record, botsRoot, store, now: Date.now });
  onTestFinished(() => library.close());
  const own = botCallers({ record, botsRoot, shared: library.copies });
  const { port } = await serve(record, {
    clock,
    readers: {
      ...library.readers,
      "bots.removed": botReaders({ record, botsRoot })["bots.removed"]!,
    },
    callers: { ...own, ...library.callers },
  });
  const welcomed = async (credential: string) => {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    while ((await peer.next()).t !== "welcome");
    return peer;
  };
  const ask = async (peer: Peer, t: "read" | "call" | "command", kind: string, payload: Frame) => {
    const id = randomUUID();
    peer.send({ t, id, kind, payload: { botId: otto, ...payload } });
    for (;;) {
      const frame = await peer.next();
      if (frame.id !== id && frame.commandId !== id) continue;
      expect(frame, kind).toMatchObject({ ok: true });
      return frame.value;
    }
  };
  let at = 5000;
  const commit = (kind: string, payload: Frame, from?: From) => {
    const command = { id: randomUUID(), kind, payload, at: ++at, ...(from && { from }) };
    const result = record.commit(command);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const chat = (from?: From) =>
    String(commit("task.create", { botId: otto }, from).events[0]?.taskId);
  /** A turn begins on `from`'s message in the chat: the owner's line in it, if any. */
  const begins = (from: From, taskId = chat(from)) => {
    const messageId = commit("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    const { events } = commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    const said = events.find((event) => event.kind === "message.sent");
    return { taskId, turnId, line: said?.payload.line as Frame | undefined };
  };
  const end = (turnId: string) => commit("turn.end", { turnId, status: "finished" });
  /** `work` done by the agent itself in the turn, with none of the engine's calls. */
  const itself = (turnId: string, work: () => void, beside: string[] = []) => {
    const before = lookAt(record, botsRoot, otto);
    work();
    keepChanges(record, botsRoot, before, { turnId, beside, found: true }, ++at);
  };
  /** A run of the bot, as the engine has one: what it changed is looked at once it ends. */
  const runs = (from: From) => {
    const { turnId } = begins(from);
    const before = keepBefore(record, turnId, lookOutside(record, botsRoot, otto, ++at));
    return {
      turnId,
      ends: (beside: string[] = []) => {
        keepRun(record, botsRoot, before, { turnId, beside }, ++at);
        end(turnId);
      },
    };
  };
  /** `from` saves something in Settings: `work`, with `shut` right after it. */
  const saves = (
    from: From,
    work: () => void,
    shut?: () => void,
    { added, wrote }: { added?: string; wrote?: string } = {},
  ) => {
    const before = lookOutside(record, botsRoot, otto, ++at);
    work();
    shut?.();
    const sure = added === undefined ? undefined : { name: added, removed: false };
    keepChanges(record, botsRoot, before, { from }, ++at, sure, wrote);
  };
  const file = (name: string) => join(botsRoot, otto, name);
  const write = (name: string, text: string) => writeFileSync(file(name), text);
  /** Time goes by for what is committed next. */
  const later = (ms: number) => void (at += ms);
  /** The look as a turn of the bot is about to begin. */
  const looks = () => lookOutside(record, botsRoot, otto, ++at);
  /** The lines of what was changed in a chat. */
  const lines = (taskId: string) =>
    db
      .prepare(
        "SELECT line_json FROM messages WHERE task_id = ? AND role = 'system' ORDER BY rowid",
      )
      .all(taskId)
      .map((row) => JSON.parse(String(row.line_json)) as Frame);
  const changes = (peer: Peer) => ask(peer, "read", "bot.changes", {}) as Promise<Frame[]>;
  /** Another ready bot, with its folder; its id. */
  const bot = (name: string) => {
    const made = createBot(botsRoot, { name, agent: "codex" });
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'ask', ?, 'ready', 'codex')`,
    ).run(made.id, name, made.createdAt);
    return made.id;
  };
  /** `from` deletes the bot and keeps its folder, or does what `kind` says, its file work done. */
  const deletes = async (botId: string, from: From, command = "bot.remove", given: Frame = {}) => {
    commit(command, { botId, ...given }, from);
    const kind = command === "bot.make.undo" ? "bot.remove" : command;
    const { payload } = db
      .prepare("SELECT payload_json AS payload FROM effects WHERE kind = ? ORDER BY rowid DESC")
      .get(kind) as { payload: string };
    const work = botEffectHandlers(record, botsRoot)[kind]!;
    const settled = (await work({ payload: JSON.parse(payload) } as Parameters<typeof work>[0]))!;
    commit(settled.kind, settled.payload);
    db.exec("UPDATE effects SET status = 'succeeded'");
  };
  const deleted = (peer: Peer) => ask(peer, "read", "bots.deleted", {}) as Promise<DeletedBots>;
  const removed = (peer: Peer) => ask(peer, "read", "bots.removed", {}) as Promise<RemovedBots>;
  return {
    record,
    db,
    botsRoot,
    otto,
    team: joined,
    me: await owner(port),
    kit: await welcomed(kits),
    nobody: await welcomed(nobodys),
    marked: await welcomed(marked),
    library,
    ask,
    commit,
    chat,
    begins,
    end,
    itself,
    runs,
    saves,
    file,
    write,
    later,
    looks,
    lines,
    changes,
    clock,
    bot,
    deletes,
    deleted,
    removed,
  };
}

export type Engine = Awaited<ReturnType<typeof engine>>;

/** `peer` saves the bot's instructions in Settings. */
export async function instructs({ ask, file }: Engine, peer: Peer, text: string) {
  const hash = createHash("sha256")
    .update(readFileSync(file("AGENTS.md"), "utf8"))
    .digest("hex");
  await ask(peer, "call", "bot.file.write", { name: "AGENTS.md", text, hash });
}
export const skill = (e: Engine, peer: Peer, name: string) =>
  e.ask(peer, "call", "bot.skill.add", { name, description: "How to do it.", text: "Do it." });
