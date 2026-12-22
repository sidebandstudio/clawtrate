// One waited `message_bot` hand-off, run through a real engine with scripted agents, and what a
// record holds, read as plain data: so a record made by an older engine and one this engine made
// and took back to that schema (`recordAt`) can be compared, schema and rows.
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ScriptedAgent } from "@clawtrate/agents";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

/** What the run needs of an engine: this one's or a release's `startEngine`. */
type Start = (options: {
  home: string;
  port: number;
  ownerSecret: string;
  agents: Map<string, never>;
  env: Record<string, string>;
  clock: ReturnType<typeof manualClock>;
}) => Promise<{ port: number; close(): Promise<void> }>;
/** A scripted agent that plays `turns` in order, as `@clawtrate/agents` makes one. */
type Scripted = typeof ScriptedAgent;

/**
 * At `home`: Ada and Bo made, Ada's task asked "Hello", and Ada's turn calling `message_bot` to
 * ask Bo "Help" and wait, Bo answering, and both turns finished, as the engine runs them with
 * scripted agents. Every time is the manual clock's; the engine's own ids are random, so
 * `recordData` names them by where they first appear. Returns the record's path.
 */
export async function waitedHandoff(startEngine: Start, ScriptedAgent: Scripted, home: string) {
  const ada = new ScriptedAgent({
    turns: [
      [
        {
          type: "tool",
          id: "call-1",
          tool: "message_bot",
          input: { bot: "Bo", message: "Help", wait: true },
        },
      ],
    ],
  });
  const bo = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Here you go."] }]] });
  const engine = await startEngine({
    home,
    port: 0,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", ada as never],
      ["claude", bo as never],
    ]),
    env: {},
    clock: manualClock(),
  });
  try {
    const peer = await owner(engine.port);
    const until = async (match: (frame: Frame) => boolean) => {
      for (;;) {
        const frame = await peer.next();
        if (match(frame)) return frame;
      }
    };
    let ids = 0;
    const command = async (kind: string, payload: Frame) => {
      const id = `c-${++ids}`;
      peer.send({ t: "command", id, kind, payload });
      const result = await until((frame) => frame.t === "result" && frame.id === id);
      if (result.ok !== true) throw new Error(`${kind}: ${JSON.stringify(result.error)}`);
      return (result.made as string[] | undefined)?.[0];
    };
    peer.send({ t: "follow", stream: "shell" });
    const adaId = await command("bot.create", {
      name: "Ada",
      job: "Ask",
      agent: "codex",
      permissions: "full",
    });
    const boId = await command("bot.create", {
      name: "Bo",
      job: "Answer",
      agent: "claude",
      permissions: "full",
    });
    await until(
      (frame) =>
        frame.t === "shell" &&
        [adaId, boId].every((id) =>
          (frame.bots as Frame[]).some((bot) => bot.id === id && bot.status === "ready"),
        ),
    );
    const taskId = await command("task.create", { botId: adaId });
    await command("message.send", { taskId, text: "Hello" });
    // Done once Ada's call completed and her turn finished: the call returned Bo's finished reply.
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId });
      const frame = await until((each) => each.t === "task.snapshot" && each.taskId === taskId);
      peer.send({ t: "unfollow", stream: "task", taskId });
      const call = (frame.items as Frame[]).find((item) => item.engineTool === "message_bot");
      const turns = frame.turns as Frame[];
      if (call?.status === "completed" && turns.every((turn) => turn.status === "finished")) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    await engine.close();
  }
  return join(home, "record.sqlite");
}

/** The hash of an empty file, as a record keeps it for one: written by its name. */
const NOTHING = createHash("sha256").update("").digest("hex");
/** The engine's own ids and bot folder names, random in every run. */
const RANDOM_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32}\b/gu;

/**
 * The record `db` holds, as data: its schema, then every table's rows in order. The record's own
 * identity, made new by each engine, is left out; each random id and bot folder name is named
 * `id-N` by where it first appears, `home`, where the run kept the record, is named `<home>`, and
 * an empty file's hash is named for what it is.
 */
export function recordData(db: DatabaseSync, home?: string) {
  const schema = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const tables = (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map(({ name }) => name);
  const rows = Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
        .all()
        .filter((row) => table !== "meta" || row.key !== "engine_id"),
    ]),
  );
  const named = new Map<string, string>();
  let text = JSON.stringify({ schema, rows });
  if (home !== undefined) text = text.split(home).join("<home>");
  text = text.split(NOTHING).join("<sha256 of nothing>");
  text = text.replace(RANDOM_ID, (id) => {
    if (!named.has(id)) named.set(id, `id-${named.size + 1}`);
    return named.get(id)!;
  });
  return JSON.parse(text) as { schema: unknown[]; rows: Record<string, Record<string, unknown>[]> };
}
