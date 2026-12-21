// What a `message_bot` call asked comes from its request as the call kept it, alone (#3871): the
// live event and a reread decode the same kept input, whatever its text holds, and a request the
// engine didn't keep shows nothing asked.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { openRecord, type EngineRecord } from "../src/index.ts";
import { migrateTo, openDatabase } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { ITEM_INPUT_MAX_BYTES, MAX_ASKED_BOT_CHARS, MAX_ASKED_CHARS } from "../src/wire/frames.ts";
import { waitedHandoff } from "./waited-handoff.ts";

/** Ada and Bo, and Ada's tasks, each with its turn running, in the record at `path`. */
function source(path: string, record: EngineRecord) {
  const raw = new DatabaseSync(path);
  try {
    raw.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready'),
             ('bo', 'Bo', 'null', 'claude', 'full', 0, 'ready')`);
  } finally {
    raw.close();
  }
  let at = 1000;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: ++at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result.events;
  };
  const create = () => {
    const taskId = String(commit("task.create", { botId: "ada" })[0]?.taskId);
    commit("message.send", { taskId, text: "Hello" });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    commit("turn.begin", { turnId });
    return { taskId, turnId };
  };
  return { commit, create };
}

/** The scripted agent, with Ada's `message_bot` asking `message`. */
function asking(message: string): typeof ScriptedAgent {
  return class extends ScriptedAgent {
    constructor(options: ConstructorParameters<typeof ScriptedAgent>[0]) {
      super({
        ...options,
        turns: options.turns.map((turn) =>
          turn.map((step) =>
            step.type === "tool" && step.tool === "message_bot"
              ? { ...step, input: { ...(step.input as object), message } }
              : step,
          ),
        ),
      });
    }
  };
}

/** The completed `message_bot` call of a real run asking `message`: its live event and its reread. */
async function realCall(message: string) {
  const path = await waitedHandoff(startEngine, asking(message), join(tempDir("asked-"), "home"));
  const raw = new DatabaseSync(path, { readOnly: true });
  const row = raw
    .prepare(
      `SELECT task_id, payload_json FROM events WHERE kind = 'item.changed'
        AND json_extract(payload_json, '$.status') = 'completed'
        AND json_extract(payload_json, '$.engineTool') = 'message_bot'`,
    )
    .get()!;
  const kept = raw
    .prepare("SELECT input_json FROM items WHERE engine_tool = 'message_bot'")
    .get()!.input_json;
  raw.close();
  const record = openRecord(path);
  try {
    return {
      live: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
      item: record.snapshot(String(row.task_id)).items[0]!,
      kept,
    };
  } finally {
    record.close();
  }
}

describe("what a message_bot call asked, from its kept request (#3871)", () => {
  it("#3871 review: a real call asking with a NUL in its words says the same on the event and a reread", async () => {
    const message = "Help\u0000with the build";
    const { live, item } = await realCall(message);
    expect(item.asked).toBe(message);
    expect(live.asked).toBe(item.asked);
    expect(live.askedBot).toBe(item.askedBot);
  });

  it("#3871 review: a request over the size the engine keeps shows no asked text, live or reread", async () => {
    const message = "\u0001".repeat(11_000);
    expect(message.length).toBeLessThan(MAX_ASKED_CHARS);
    expect(Buffer.byteLength(JSON.stringify({ bot: "Bo", message, wait: true }))).toBeGreaterThan(
      ITEM_INPUT_MAX_BYTES,
    );
    const { live, item, kept } = await realCall(message);
    expect(JSON.parse(String(kept))).toBeNull();
    expect(item).not.toHaveProperty("asked");
    expect(live).not.toHaveProperty("asked");
  });

  it("#3871 review: a refused call keeps a lone surrogate in its words, on the event and a reread", () => {
    const path = join(tempDir("asked-surrogate-"), "record.sqlite");
    const record = openRecord(path);
    try {
      const { commit, create } = source(path, record);
      const { taskId, turnId } = create();
      const fields = {
        turnId,
        itemId: "ask",
        kind: "tool_call",
        title: "message_bot",
        engineTool: "message_bot",
      };
      const input = { bot: "Missing", message: "Help\ud800with the build" };
      commit("turn.item", { ...fields, status: "running", input });
      const live = commit("turn.item", { ...fields, status: "failed" }).find(
        (event) => event.kind === "item.changed",
      )!.payload;
      const item = record.snapshot(taskId).items[0]!;
      expect(live.asked).toBe(input.message);
      expect(item.asked).toBe(live.asked);
      expect(item.askedBot).toBe(live.askedBot);
    } finally {
      record.close();
    }
  });

  it("#3871 review: live and reread cut to the same lengths, and only a message_bot hand-off from the call's own task names its words", () => {
    const path = join(tempDir("asked-limits-"), "record.sqlite");
    const record = openRecord(path);
    try {
      const { commit, create } = source(path, record);
      const ada = create();
      const other = create();
      const input = {
        bot: "B".repeat(MAX_ASKED_BOT_CHARS + 1),
        message: "H".repeat(MAX_ASKED_CHARS + 1),
      };
      const report = (itemId: string, fields: Record<string, unknown>) =>
        commit("turn.item", {
          ...ada,
          itemId,
          kind: "tool_call",
          title: "message_bot",
          engineTool: "message_bot",
          ...fields,
        }).find((event) => event.kind === "item.changed")!.payload;
      const sent = (from: typeof ada, tool: string) =>
        String(
          commit("task.start", {
            botId: tool === "start_task" ? "ada" : "bo",
            text: input.message,
            startedBy: { ...from, botId: "ada", tool },
          })[0]?.taskId,
        );
      const calls = [
        report("refused", { status: "failed", input }),
        report("matching", { status: "completed", startedTaskId: sent(ada, "message_bot"), input }),
        report("wrong-tool", { status: "failed", startedTaskId: sent(ada, "start_task"), input }),
        report("wrong-source", {
          status: "completed",
          startedTaskId: sent(other, "message_bot"),
          input,
        }),
        report("empty", { status: "running", input: { ...input, message: "" } }),
      ];
      const pick = ({ asked, askedBot }: { asked?: unknown; askedBot?: unknown }) => [
        asked,
        askedBot,
      ];
      const expected = [
        [input.message.slice(0, MAX_ASKED_CHARS), input.bot.slice(0, MAX_ASKED_BOT_CHARS)],
        [input.message.slice(0, MAX_ASKED_CHARS), undefined],
        [undefined, undefined],
        [undefined, undefined],
        [undefined, undefined],
      ];
      expect(calls.map(pick)).toEqual(expected);
      expect(record.snapshot(ada.taskId).items.map(pick)).toEqual(expected);
    } finally {
      record.close();
    }
  });

  it("#3871 review: a routine from a schema before routine origins keeps no origin and no chain once upgraded", () => {
    const path = join(tempDir("asked-depth-"), "record.sqlite");
    const old = new DatabaseSync(path);
    migrateTo(old, 6);
    old.exec(`
      INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
        VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready');
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
        VALUES ('top', 'ada', '', 'open', 0, 0, 0);
      INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, enabled, made_by, created_at)
        VALUES ('person', 'ada', 'Check', 'Hello', '{}', 'new-task', 1, 'person', 0),
               ('bot', 'ada', 'Check', 'Hello', '{}', 'new-task', 1, 'bot', 0);
    `);
    old.close();
    const upgraded = openDatabase(path);
    try {
      expect(
        upgraded.prepare("SELECT chain_depth, chain_json FROM tasks WHERE id = 'top'").get(),
      ).toEqual({ chain_depth: 0, chain_json: null });
      expect(
        upgraded
          .prepare("SELECT id, started_by_task, chain_depth, chain_json FROM check_ins ORDER BY id")
          .all(),
      ).toEqual([
        { id: "bot", started_by_task: null, chain_depth: 0, chain_json: null },
        { id: "person", started_by_task: null, chain_depth: 0, chain_json: null },
      ]);
    } finally {
      upgraded.close();
    }
  });
});
