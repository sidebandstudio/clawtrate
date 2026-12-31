// The steps a bot took in a chat brought over. Some programs give one id to several steps of one
// answer: each comes over once, and the next import knows it again.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { HERMES_TABLES } from "../../import/test/hermes/hermes-tables.ts";
import {
  agentDatabase,
  message,
  treeHash,
  write,
  writeChat,
  writeEvents,
} from "../../import/test/make-home.ts";
import type { ChatEntry } from "../src/import/record.ts";
import { stepNamer } from "../src/import/steps.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  checkBots,
  importEffectHandlers,
  importReaders,
  type ImportFrom,
  type ImportRow,
  type StoredEvent,
} from "../src/index.ts";
import { openTestRecord } from "./helpers.ts";

const T0 = 1_764_500_000;

/** One row of a chat: who, the words, and the ids and names of the steps it starts or answers. */
type Line = ["user" | "assistant" | "tool", string, ...string[]];
const asks = (text: string): Line => ["user", text];
const says = (text: string, ...calls: string[]): Line => ["assistant", text, ...calls];
/** The bot starts these steps, each `id name`. */
const calls = (...each: string[]): Line => ["assistant", "", ...each];
const gives = (text: string, id = "call_0", name = "look"): Line => ["tool", text, id, name];
/** A step under the one id each step here shares, and its result. */
const step = (result: string): Line[] => [calls("call_0 look"), gives(result)];

/** A made-up Hermes home: the bot of its root profile, and chats under their titles. */
function hermesHome(chats: Record<string, Line[]>) {
  const root = tempDir("hermes-steps-");
  const dir = join(root, ".hermes");
  write(join(dir, "SOUL.md"), "# Soul\n");
  const db = new DatabaseSync(join(dir, "state.db"));
  db.exec(HERMES_TABLES);
  db.exec("INSERT INTO schema_version VALUES (35)");
  db.close();
  let at = T0;
  const add = (title: string, lines: Line[]) => {
    const open = new DatabaseSync(join(dir, "state.db"));
    open
      .prepare(
        "INSERT OR IGNORE INTO sessions (id, source, started_at, title) VALUES (?, 'cli', ?, ?)",
      )
      .run(`s-${title}`, ++at, title);
    const insert = open.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [role, text, ...rest] of lines) {
      const [id, name] = role === "tool" ? rest : [];
      const started = rest.map((each) => {
        const [callId, called] = each.split(" ");
        return { id: callId, type: "function", function: { name: called, arguments: "{}" } };
      });
      const list = role === "assistant" && rest.length > 0 ? JSON.stringify(started) : null;
      insert.run(`s-${title}`, role, text, id ?? null, list, name ?? null, ++at);
    }
    open.close();
  };
  for (const [title, lines] of Object.entries(chats)) add(title, lines);
  return { from: { home: root, env: {} }, add, root };
}

/** An engine that brings over the bots of the one home there is. */
function engine(from: ImportFrom) {
  const home = tempDir("engine-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = join(home, "record.sqlite");
  const record = openTestRecord(path, { newId: randomUUID });
  checkBots({ record, botsRoot });
  const options = { record, botsRoot, importFrom: from, engineHome: home };
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, botsRoot), ...importEffectHandlers(options) },
  });
  const readers = importReaders(options);
  const read = (kind: string, payload: object) =>
    (readers[kind]!(payload as never) as { value: unknown }).value;
  const bring = async (): Promise<ImportRow> => {
    const [found] = (read("import.homes", {}) as { homes: { id: string }[] }).homes;
    const { bots } = read("import.preview", { home: found!.id }) as { bots: { source: string }[] };
    const payload = { home: found!.id, bots: bots.map((bot) => bot.source), agent: "codex" };
    const { receipt } = record.commit({
      id: randomUUID(),
      kind: "import.start",
      payload,
      at: Date.now(),
    });
    await worker.drain();
    return read("import.result", { importId: receipt.made[0]! }) as ImportRow;
  };
  const taskNamed = (title: string) =>
    record.shell().tasks.find((task) => task.title === title)!.id;
  /**
   * The chat as the app opens it, by its turns: each its words, a question's in its first, then
   * its steps, `…` for one with no result.
   */
  const chat = (title: string, limit = 100): string[][] => {
    const { messages, items, turns } = record.snapshot(taskNamed(title), limit);
    const first = (id: string) => turns.find((turn) => turn.messageId === id);
    return turns.map((turn) => [
      ...messages
        .filter((each) => each.turnId === turn.id || first(each.id) === turn)
        .map((each) => each.text),
      ...items
        .filter((each) => each.turnId === turn.id)
        .map((each) => `${each.title}: ${each.detail === null ? "…" : String(each.detail)}`),
    ]);
  };
  /** Changes the record as the released version would have left it. */
  const before = (sql: string, ...values: string[]) => {
    const db = new DatabaseSync(path);
    db.prepare(sql).run(...values);
    db.close();
  };
  return { record, bring, chat, taskNamed, before };
}

const looks = (...results: string[]) => results.map((each) => `look: ${each}`);

describe("the steps of a chat brought over", () => {
  it("#6391: a result that came later, and more steps under its id, come over once and end no import", async () => {
    const { from, add, root } = hermesHome({
      Garden: [asks("Look around."), calls("call_0 look")],
      Kitchen: [asks("Cook."), says("Done.")],
    });
    const e = engine(from);
    expect((await e.bring()).status).toBe("done");
    expect(e.chat("Garden")).toEqual([["Look around.", "look: …"]]);

    add("Garden", [gives("Roses"), ...step("Tulips"), says("All seen.")]);
    add("Kitchen", [asks("And now?")]);
    add("Cellar", [asks("Anything?"), says("Nothing.")]);
    const home = treeHash(root);
    const second = await e.bring();
    expect(second.status).toBe("done");
    expect(second.bots[0]!.left).toEqual({});
    expect(second.bots[0]!.came).toMatchObject({ chats: 1, messages: 4, workItems: 1 });
    // The step there was has its result now, and what is new follows it.
    const garden = [
      ["Look around.", "look: Roses"],
      ["All seen.", "look: Tulips"],
    ];
    expect(e.chat("Garden")).toEqual(garden);
    expect(e.chat("Kitchen")).toEqual([["Cook.", "Done."], ["And now?"]]);
    expect(e.chat("Cellar")).toEqual([["Anything?", "Nothing."]]);

    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
    expect(treeHash(root)).toEqual(home);
  });

  it("#6391: each step under one id comes over from the start, in order, and none twice", async () => {
    const { from, add } = hermesHome({
      Garden: [
        asks("Look around."),
        ...step("Roses"),
        ...step("Tulips"),
        says("Two so far."),
        // The same again is a step of its own.
        ...step("Tulips"),
        asks("And there?"),
        ...step("Ivy"),
        ...step("Moss"),
      ],
    });
    const e = engine(from);
    expect((await e.bring()).bots[0]!.came.workItems).toBe(5);
    const garden = [
      ["Look around.", "Two so far.", ...looks("Roses", "Tulips", "Tulips")],
      ["And there?", ...looks("Ivy", "Moss")],
    ];
    expect(e.chat("Garden")).toEqual(garden);
    await e.bring();
    expect(e.chat("Garden")).toEqual(garden);

    // Each later part is known again too, one that starts with a step among them.
    for (const [result, turn] of [
      ["Fern", looks("Fern")],
      ["Reed", looks("Reed")],
    ] as const) {
      add("Garden", step(result));
      expect((await e.bring()).bots[0]!.came).toEqual({ workItems: 1 });
      garden.push([...turn]);
      expect(e.chat("Garden")).toEqual(garden);
      expect((await e.bring()).bots[0]!.came).toEqual({});
      expect(e.chat("Garden")).toEqual(garden);
    }
  });

  it("#6391: steps started together under one id each get their own result, and one never answered gets none", async () => {
    const { from } = hermesHome({
      Garden: [
        asks("Look around."),
        calls("call_0 look", "call_0 smell"),
        gives("Roses"),
        gives("Sweet", "call_0", "smell"),
        calls("call_0 wait"),
        calls("call_0 look"),
        gives("Tulips"),
        // The answer again is no step.
        gives("Tulips"),
      ],
      // Results whose calls aren't there: each is a step, a copy isn't.
      Shed: [asks("And there?"), gives("Rake"), gives("Rake"), gives("Spade")],
    });
    const e = engine(from);
    await e.bring();
    const garden = [["Look around.", "look: Roses", "smell: Sweet", "wait: …", "look: Tulips"]];
    expect(e.chat("Garden")).toEqual(garden);
    expect(e.chat("Shed")).toEqual([["And there?", ...looks("Rake", "Spade")]]);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
    expect(e.chat("Shed")).toEqual([["And there?", ...looks("Rake", "Spade")]]);
  });

  it("#6391: many steps under one id come over once across pages, in the first import and in a later one", async () => {
    const many = (from: number, count: number) =>
      Array.from({ length: count }, (_, n) => `Leaf ${from + n}`);
    const count = CHAT_BATCH_MESSAGES + 30;
    const { from, add } = hermesHome({
      Garden: [asks("Count them."), ...many(0, count).flatMap(step)],
    });
    const e = engine(from);
    const pages: number[] = [];
    e.record.subscribe((event: StoredEvent) => {
      if (event.kind === "import.messages") pages.push((event.payload.items as unknown[]).length);
    });
    await e.bring();
    const first = ["Count them.", ...looks(...many(0, count))];
    expect(e.chat("Garden")).toEqual([first]);
    add("Garden", many(count, count).flatMap(step));
    pages.length = 0;
    await e.bring();
    expect(e.chat("Garden").flat()).toEqual([...first, ...looks(...many(count, count))]);
    // Still a page at a time.
    expect(Math.max(...pages)).toBeLessThanOrEqual(CHAT_BATCH_MESSAGES);
    expect((await e.bring()).bots[0]!.came).toEqual({});
  });

  it("#6391: steps that come over later belong to the question they answer, so opening the chat shows them", async () => {
    const { from, add } = hermesHome({
      Garden: [asks("Look around."), ...step("Roses")],
      // No question: they belong to the first words.
      Shed: [says("Hello."), ...step("Rake")],
    });
    const e = engine(from);
    await e.bring();
    for (const [title, result] of [
      ["Garden", "Tulips"],
      ["Garden", "Ivy"],
      ["Shed", "Spade"],
    ] as const) {
      add(title, step(result));
      await e.bring();
    }
    expect(e.chat("Garden")).toEqual([
      ["Look around.", ...looks("Roses")],
      looks("Tulips"),
      looks("Ivy"),
    ]);
    expect(e.chat("Shed")).toEqual([["Hello.", ...looks("Rake")], looks("Spade")]);
    for (const title of ["Garden", "Shed"]) {
      const { messages, turns } = e.record.snapshot(e.taskNamed(title), 100);
      expect(new Set(turns.map((turn) => turn.messageId))).toEqual(new Set([messages[0]!.id]));
    }

    // The next question's steps stay its own.
    add("Garden", [asks("And there?"), ...step("Moss")]);
    await e.bring();
    add("Garden", step("Fern"));
    for (const _ of [1, 2]) {
      await e.bring();
      expect(e.chat("Garden").slice(3)).toEqual([["And there?", ...looks("Moss")], looks("Fern")]);
    }
  });

  it("#6391: more steps than a page holds, before a reply, stay with that reply", async () => {
    const { from, add } = hermesHome({ Garden: [asks("Look around."), ...step("Roses")] });
    const e = engine(from);
    await e.bring();
    const leaves = Array.from({ length: CHAT_BATCH_MESSAGES + 10 }, (_, n) => `Leaf ${n}`);
    add("Garden", [...leaves.flatMap(step), says("All seen.")]);
    const pages: number[] = [];
    e.record.subscribe((event: StoredEvent) => {
      if (event.kind === "import.messages") pages.push((event.payload.items as unknown[]).length);
    });
    await e.bring();
    expect(pages.length).toBeGreaterThan(1);
    expect(e.chat("Garden")).toEqual([
      ["Look around.", ...looks("Roses")],
      ["All seen.", ...looks(...leaves)],
    ]);
    // Its own turn, not one of the question's: the app would draw the reply up there.
    const [asked, seen] = e.record.snapshot(e.taskNamed("Garden"), 100).turns;
    expect(seen!.messageId).not.toBe(asked!.messageId);
  });

  it("#6391: a result goes to its own step under a shared id, and to none it may not belong to", async () => {
    const { from } = hermesHome({
      // Started together, answered the other way round.
      Garden: [
        asks("Look around."),
        calls("call_0 look", "call_0 smell"),
        gives("Sweet", "call_0", "smell"),
        gives("Roses"),
      ],
      // Started one after the other, then answered.
      Shed: [
        asks("And there?"),
        calls("call_0 look"),
        calls("call_0 smell"),
        gives("Rake"),
        gives("Dust", "call_0", "smell"),
      ],
      // Either could have it: the record says so by keeping it apart.
      Cellar: [asks("Below?"), calls("call_0 look"), calls("call_0 look"), gives("Wine")],
      // A second result, and results that don't name their tool.
      Attic: [
        asks("Above?"),
        ...step("Trunk"),
        gives("Lamp"),
        calls("call_0 look"),
        gives("Hats", "call_0", ""),
        gives("Owl", "call_0", ""),
      ],
    });
    const e = engine(from);
    for (const _ of [1, 2]) {
      await e.bring();
      expect(e.chat("Garden")).toEqual([["Look around.", "look: Roses", "smell: Sweet"]]);
      expect(e.chat("Shed")).toEqual([["And there?", "look: Rake", "smell: Dust"]]);
      expect(e.chat("Cellar")).toEqual([["Below?", "look: …", "look: …", "look: Wine"]]);
      expect(e.chat("Attic")).toEqual([["Above?", ...looks("Trunk", "Lamp", "Hats"), "Tool: Owl"]]);
    }
  });

  it("#6391: no step is given an id that another has, also one that looks like a given one", () => {
    const at = 1;
    const call = (id: string): ChatEntry => ({ type: "call", id, title: "look", at });
    const ids = ["x", "x (step 2)", "x", "x (step 2)", "x (step 2) (step 1)", "x~2", "x"];
    const named = stepNamer()(ids.map(call));
    expect(new Set(named.map((entry) => entry.type === "call" && entry.id)).size).toBe(ids.length);
    expect(named[0]).toEqual(call("x"));
    expect(named[5]).toEqual(call("x~2"));
  });

  it("#6391: a step that came over after a turn's first part isn't brought again by each later import", async () => {
    const { from, add } = hermesHome({ Garden: [asks("Look around."), calls("a look")] });
    const e = engine(from);
    await e.bring();
    add("Garden", [gives("Roses", "a"), calls("b look"), gives("Tulips", "b"), says("Seen.")]);
    await e.bring();
    const garden = [
      ["Look around.", "look: Roses"],
      ["Seen.", "look: Tulips"],
    ];
    expect(e.chat("Garden")).toEqual(garden);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
  });
});

it("#6391: steps of an OpenClaw chat that share an id come over once too, one with its result only later", async () => {
  const root = tempDir("oc-steps-");
  const dir = join(root, ".openclaw");
  write(
    join(dir, "openclaw.json"),
    JSON.stringify({ meta: { lastTouchedVersion: "2026.11.13" }, agents: {} }),
  );
  write(join(dir, "workspace/AGENTS.md"), "# Pebble\n");
  const path = join(dir, "agents/main/agent/openclaw-agent.sqlite");
  const db = agentDatabase(path);
  const call = [{ type: "toolCall", id: "call_0", name: "look", arguments: {} }];
  const answers = { toolCallId: "call_0", toolName: "look" };
  const result = (id: string, text: string) =>
    message(id, "toolResult", [{ type: "text", text }], answers);
  const rows = [
    message("m1", "user", "Look around."),
    message("m2", "assistant", call),
    result("m3", "Roses"),
    message("m4", "assistant", call),
    result("m5", "Tulips"),
    message("m6", "assistant", call),
    result("m7", "Ivy"),
  ].map((event, at) => ({ seq: at + 1, event: { ...event, parentId: at ? `m${at}` : null } }));
  writeChat(db, "agent:main:telegram:direct:1", { label: "Garden" }, [
    { id: "s-1", rows: rows.slice(0, 4) },
  ]);
  const e = engine({ home: root, env: {} });
  await e.bring();
  expect(e.chat("Garden")).toEqual([["Look around.", "look: Roses", "look: …"]]);
  writeEvents(db, "s-1", rows.slice(4));
  db.close();
  for (const _ of [1, 2]) {
    expect((await e.bring()).status).toBe("done");
    expect(e.chat("Garden")).toEqual([["Look around.", ...looks("Roses", "Tulips")], looks("Ivy")]);
  }
});

it("#6391: a message that comes over late doesn't bring the step after it again", async () => {
  const { from, root } = hermesHome({
    Garden: [asks("Look around."), says("Wait."), calls("a look"), gives("Roses", "a")],
  });
  /** Shows or hides the message in Hermes. */
  const show = (active: number) => {
    const db = new DatabaseSync(join(root, ".hermes/state.db"));
    db.prepare("UPDATE messages SET active = ? WHERE content = 'Wait.'").run(active);
    db.close();
  };
  show(0);
  const e = engine(from);
  await e.bring();
  show(1);
  for (const _ of [1, 2, 3]) {
    await e.bring();
    expect(e.chat("Garden")).toEqual([["Look around.", ...looks("Roses")], ["Wait."]]);
  }
});

describe("the steps of a chat the released version brought over", () => {
  /** The released version kept only the first step of an id in a turn. */
  const onlyFirst = "DELETE FROM items WHERE id LIKE 'call_0_%'";

  it("#6391: steps it left out at the end come over, once", async () => {
    const { from, add } = hermesHome({
      Garden: [asks("Look around."), ...step("Roses"), ...step("Tulips"), ...step("Ivy")],
    });
    const e = engine(from);
    await e.bring();
    e.before(onlyFirst);
    expect(e.chat("Garden")).toEqual([["Look around.", ...looks("Roses")]]);
    await e.bring();
    const garden = [["Look around.", ...looks("Roses")], looks("Tulips", "Ivy")];
    expect(e.chat("Garden")).toEqual(garden);
    add("Garden", step("Moss"));
    await e.bring();
    expect(e.chat("Garden")).toEqual([...garden, looks("Moss")]);
    await e.bring();
    expect(e.chat("Garden")).toEqual([...garden, looks("Moss")]);
  });

  it("#6391: a step it left out before something that came stays out, and what is new still comes", async () => {
    const { from, add } = hermesHome({
      Garden: [
        asks("Look around."),
        ...step("Roses"),
        ...step("Tulips"),
        says("Seen."),
        asks("And there?"),
        ...step("Ivy"),
        ...step("Moss"),
        calls("other smell"),
        gives("Sweet", "other", "smell"),
      ],
    });
    const e = engine(from);
    await e.bring();
    e.before(onlyFirst);
    const garden = [
      ["Look around.", "Seen.", ...looks("Roses")],
      ["And there?", ...looks("Ivy"), "smell: Sweet"],
    ];
    expect(e.chat("Garden")).toEqual(garden);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
    add("Garden", step("Fern"));
    await e.bring();
    expect(e.chat("Garden")).toEqual([...garden, looks("Fern")]);
    await e.bring();
    expect(e.chat("Garden")).toEqual([...garden, looks("Fern")]);
  });

  it("#6391: a step it left out of two started together comes over, once", async () => {
    const { from } = hermesHome({
      Garden: [
        asks("Look around."),
        calls("call_0 look", "call_0 smell"),
        gives("Roses"),
        gives("Sweet", "call_0", "smell"),
      ],
    });
    const e = engine(from);
    await e.bring();
    e.before(onlyFirst);
    for (const _ of [1, 2]) {
      await e.bring();
      expect(e.chat("Garden")).toEqual([["Look around.", ...looks("Roses")], ["smell: Sweet"]]);
    }
  });

  it("#6391: the result of a step it left out stays out too, also on the chat's next page", async () => {
    // The page ends between the three calls and their results.
    const words = Array.from({ length: CHAT_BATCH_MESSAGES - 4 }, (_, n) => `Leaf ${n}`);
    const { from } = hermesHome({
      Garden: [
        asks("Look around."),
        ...words.map((each) => says(each)),
        calls("call_0 look", "call_0 look", "other smell"),
        gives("Roses"),
        gives("Tulips"),
        gives("Sweet", "other", "smell"),
      ],
    });
    const e = engine(from);
    await e.bring();
    e.before(onlyFirst);
    const garden = [["Look around.", ...words, ...looks("Roses"), "smell: Sweet"]];
    const whole = () => e.chat("Garden", 2 * CHAT_BATCH_MESSAGES);
    expect(whole()).toEqual(garden);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(whole()).toEqual(garden);
  });

  it("#6391: a step whose own id ends in a number comes over once, beside others of the id before it", async () => {
    const { from, add } = hermesHome({
      Garden: [
        asks("Look around."),
        ...step("Roses"),
        ...step("Tulips"),
        calls("call_0~2 look"),
        gives("Ivy", "call_0~2"),
      ],
    });
    const e = engine(from);
    await e.bring();
    e.before("DELETE FROM items WHERE detail_json = ?", JSON.stringify("Tulips"));
    const garden = [["Look around.", ...looks("Roses", "Ivy")]];
    expect(e.chat("Garden")).toEqual(garden);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
    add("Garden", step("Moss"));
    for (const _ of [1, 2]) {
      await e.bring();
      expect(e.chat("Garden")).toEqual([...garden, looks("Moss")]);
    }
  });

  it("#6391: a result it gave to another step isn't brought a second time", async () => {
    const { from, add } = hermesHome({
      Garden: [asks("Look around."), calls("call_0 wait"), calls("call_0 look"), gives("Roses")],
    });
    const e = engine(from);
    await e.bring();
    expect(e.chat("Garden")).toEqual([["Look around.", "wait: …", "look: Roses"]]);
    // It kept the first step alone, with the first result under its id.
    e.before(onlyFirst);
    e.before("UPDATE items SET detail_json = ?", JSON.stringify("Roses"));
    const garden = [["Look around.", "wait: Roses"]];
    expect(e.chat("Garden")).toEqual(garden);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
    // The same words again are another step's.
    add("Garden", step("Roses"));
    for (const _ of [1, 2]) {
      await e.bring();
      expect(e.chat("Garden")).toEqual([...garden, looks("Roses")]);
    }
  });

  it("#6391: a copy it made of an earlier step isn't taken for a new one with the same id", async () => {
    const { from, add } = hermesHome({ Garden: [asks("Look around."), ...step("Roses")] });
    const e = engine(from);
    await e.bring();
    add("Garden", [asks("And there?")]);
    await e.bring();
    // Each of its imports brought a result that came later once more, in a turn no message began.
    const task = e.taskNamed("Garden");
    e.before(
      `INSERT INTO turns (id, task_id, message_id, status, created_at)
       VALUES ('copy', ?, 'none', 'finished', 1)`,
      task,
    );
    e.before(
      `INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
       VALUES ('copy', 'call_0', ?, 'tool_call', 'completed', 'look', '"Roses"', 1)`,
      task,
    );
    add("Garden", step("Tulips"));
    for (const _ of [1, 2]) {
      await e.bring();
      expect(e.chat("Garden")).toEqual([
        ["Look around.", ...looks("Roses")],
        ["And there?"],
        looks("Tulips"),
      ]);
    }
  });

  it("#6391: a later step it brought under the plain id, in a turn of its own, isn't brought again", async () => {
    const { from, add } = hermesHome({ Garden: [asks("Look around."), ...step("Roses")] });
    const e = engine(from);
    await e.bring();
    add("Garden", [...step("Tulips"), says("Two."), ...step("Ivy")]);
    await e.bring();
    expect(e.chat("Garden")).toEqual([
      ["Look around.", ...looks("Roses")],
      ["Two.", ...looks("Tulips", "Ivy")],
    ]);
    // It left out the second, as its id was in the turn before, and gave the third the plain id.
    e.before("DELETE FROM items WHERE detail_json = ?", JSON.stringify("Tulips"));
    e.before("UPDATE items SET id = 'call_0'");
    const garden = [
      ["Look around.", ...looks("Roses")],
      ["Two.", ...looks("Ivy")],
    ];
    expect(e.chat("Garden")).toEqual(garden);
    expect((await e.bring()).bots[0]!.came).toEqual({});
    expect(e.chat("Garden")).toEqual(garden);
  });
});

describe("a chat that can't be brought over", () => {
  it("#6391: is named, and the other chats and bots come over", async () => {
    const root = tempDir("oc-refused-");
    const dir = join(root, ".openclaw");
    const entries = {
      main: { default: true, identity: { name: "Pebble" } },
      otto: { identity: { name: "Otto" } },
    };
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ meta: { lastTouchedVersion: "2026.11.13" }, agents: { entries } }),
    );
    write(join(dir, "workspace/AGENTS.md"), "# Pebble\n");
    write(join(dir, "workspace-otto/AGENTS.md"), "# Otto\n");
    for (const bot of ["main", "otto"]) {
      const db = agentDatabase(join(dir, `agents/${bot}/agent/openclaw-agent.sqlite`));
      ["First", "Second", "Third"].forEach((label, at) => {
        const rows = [{ seq: 1, event: message("m1", "user", `${label} of ${bot}`) }];
        const windows = [{ id: `${bot}-${at}`, rows }];
        writeChat(
          db,
          `agent:${bot}:telegram:direct:${at}`,
          { label: `${label} ${bot}` },
          windows,
          at + 1,
        );
      });
      db.close();
    }
    const e = engine({ home: root, env: {} });
    // Whatever the reason: here the record refuses that chat's words.
    e.before(
      `CREATE TRIGGER refused BEFORE INSERT ON messages WHEN new.text = 'Second of main'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    const first = await e.bring();
    expect(first.status).toBe("done");
    expect(first.progress.bots).toEqual({ done: 2, total: 2 });
    expect(first.bots.map((bot) => bot.left)).toEqual([{ chatsFailed: 1 }, {}]);
    expect(first.bots[0]!.items).toEqual([{ code: "chatsFailed", where: "Second main" }]);
    for (const title of ["First main", "Third main", "First otto", "Second otto", "Third otto"]) {
      const [label, bot] = title.split(" ");
      expect(e.chat(title)).toEqual([[`${label} of ${bot}`]]);
    }

    e.before("DROP TRIGGER refused");
    const second = await e.bring();
    expect(second.bots[0]!.left).toEqual({});
    expect(e.chat("Second main")).toEqual([["Second of main"]]);
    expect(e.chat("First main")).toEqual([["First of main"]]);
  });

  it("#6391: a full disk still ends the import, as no chat could be kept", async () => {
    const { from } = hermesHome({ Garden: [asks("Hello?")], Kitchen: [asks("Cook.")] });
    const e = engine(from);
    const commit = e.record.commit.bind(e.record);
    e.record.commit = (command) => {
      if (command.kind === "import.messages")
        throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
      return commit(command);
    };
    const { status, failure, bots } = await e.bring();
    expect({ status, failure }).toEqual({ status: "failed", failure: "interrupted" });
    expect(bots[0]!.left).toEqual({});
  });
});
