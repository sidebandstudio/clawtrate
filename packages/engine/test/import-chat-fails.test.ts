// A chat that can't be brought over: it is named, the other chats and bots still come, and the next
// import finishes it once nothing is in the way.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { HERMES_TABLES } from "../../import/test/hermes/hermes-tables.ts";
import { treeHash, write } from "../../import/test/make-home.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  checkBots,
  importEffectHandlers,
  importReaders,
  type ImportRow,
} from "../src/index.ts";
import { openTestRecord } from "./helpers.ts";

const T0 = 1_764_500_000;

/** One row of a chat: who, the words, then the step it starts or answers: its id and its name. */
type Line = ["user" | "assistant" | "tool", string, string?, string?];
const asks = (text: string): Line => ["user", text];
const says = (text: string): Line => ["assistant", text];
/** A step with its result, each named by the step. */
const step = (name: string): Line[] => [
  ["assistant", "", name, name],
  ["tool", `Result of ${name}`, name, name],
];

/** A made-up Hermes home with two bots: its root profile and Otto. */
function hermesHome() {
  const root = tempDir("hermes-fails-");
  const root0 = join(root, ".hermes");
  const dirs = { root: root0, otto: join(root0, "profiles/otto") };
  for (const dir of Object.values(dirs)) {
    write(join(dir, "SOUL.md"), "# Soul\n");
    const db = new DatabaseSync(join(dir, "state.db"));
    db.exec(HERMES_TABLES);
    db.exec("INSERT INTO schema_version VALUES (35)");
    db.close();
  }
  let at = T0;
  const add = (bot: keyof typeof dirs, title: string, lines: Line[]) => {
    const db = new DatabaseSync(join(dirs[bot], "state.db"));
    db.prepare(
      "INSERT OR IGNORE INTO sessions (id, source, started_at, title) VALUES (?, 'cli', ?, ?)",
    ).run(`s-${title}`, ++at, title);
    const insert = db.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN");
    for (const [role, text, id = null, name = null] of lines) {
      const call = { id, type: "function", function: { name, arguments: "{}" } };
      const started = role === "assistant" && id !== null ? JSON.stringify([call]) : null;
      const answers = role === "tool" ? [id, name] : [null, null];
      insert.run(`s-${title}`, role, text, answers[0]!, started, answers[1]!, ++at);
    }
    db.exec("COMMIT");
    db.close();
  };
  return { root, add };
}

/** An engine that brings over every bot of the one home there is. */
function engine(root: string) {
  const home = tempDir("engine-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = join(home, "record.sqlite");
  const record = openTestRecord(path, { newId: randomUUID });
  checkBots({ record, botsRoot });
  const options = { record, botsRoot, importFrom: { home: root, env: {} }, engineHome: home };
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, botsRoot), ...importEffectHandlers(options) },
  });
  const readers = importReaders(options);
  const read = (kind: string, payload: object) =>
    (readers[kind]!(payload as never) as { value: unknown }).value;
  const listed = () => {
    const [found] = (read("import.homes", {}) as { homes: { id: string }[] }).homes;
    const { bots } = read("import.preview", { home: found!.id }) as {
      bots: { source: string; unfinished?: true }[];
    };
    return { home: found!.id, bots };
  };
  const bring = async (): Promise<ImportRow> => {
    const { home, bots } = listed();
    const payload = { home, bots: bots.map((bot) => bot.source), agent: "codex" };
    const command = { id: randomUUID(), kind: "import.start", payload, at: Date.now() };
    const { receipt } = record.commit(command);
    await worker.drain();
    return read("import.result", { importId: receipt.made[0]! }) as ImportRow;
  };
  /** The chat's words, then its steps with their results, `…` for one with none. */
  const chat = (title: string): string[] => {
    const { id } = record.shell().tasks.find((task) => task.title === title)!;
    const { messages, items } = record.snapshot(id);
    return [
      ...messages.filter((each) => each.role !== "system").map((each) => each.text),
      ...items.map((each) => `${each.title}: ${String(each.detail ?? "…")}`),
    ];
  };
  /** Which bots the next look says aren't complete. */
  const unfinished = () => listed().bots.map((bot) => bot.unfinished === true);
  const sql = (text: string) => {
    const db = new DatabaseSync(path);
    db.exec(text);
    db.close();
  };
  return { record, bring, chat, unfinished, sql };
}

const steps = (...names: string[]) => names.map((name) => `${name}: Result of ${name}`);

describe("a chat that can't be brought over", () => {
  it("#6391: a result that came later, then a step with the same id, stops that chat alone", async () => {
    const { root, add } = hermesHome();
    add("root", "Garden", [asks("Look around."), ["assistant", "", "call_0", "look"]]);
    add("root", "Kitchen", [asks("Cook."), says("Done.")]);
    add("otto", "Cellar", [asks("Anything?"), says("Nothing.")]);
    const e = engine(root);
    expect((await e.bring()).status).toBe("done");
    const garden = ["Look around.", "look: …"];
    expect(e.chat("Garden")).toEqual(garden);
    expect(e.unfinished()).toEqual([false, false]);

    add("root", "Garden", [
      ["tool", "Roses", "call_0", "look"],
      ["assistant", "", "call_0", "look"],
      ["tool", "Tulips", "call_0", "look"],
      says("All seen."),
    ]);
    add("root", "Kitchen", [asks("And now?")]);
    add("otto", "Cellar", [asks("And today?")]);
    add("otto", "Attic", [asks("Up there?")]);
    const home = treeHash(root);
    for (const came of [
      [{ messages: 1 }, { chats: 1, messages: 2 }],
      [{}, {}],
    ]) {
      const { status, progress, bots } = await e.bring();
      expect(status).toBe("done");
      expect(progress.bots).toEqual({ done: 2, total: 2 });
      expect(bots.map((bot) => bot.left)).toEqual([{ chatsFailed: 1 }, {}]);
      expect(bots[0]!.items).toEqual([{ code: "chatsFailed", where: "Garden" }]);
      expect(bots.map((bot) => bot.came)).toEqual(came);
      // As the last import had it, and offered again by itself.
      expect(e.chat("Garden")).toEqual(garden);
      expect(e.unfinished()).toEqual([true, false]);
      expect(e.chat("Kitchen")).toEqual(["Cook.", "Done.", "And now?"]);
      expect(e.chat("Cellar")).toEqual(["Anything?", "Nothing.", "And today?"]);
      expect(e.chat("Attic")).toEqual(["Up there?"]);
    }
    expect(treeHash(root)).toEqual(home);
  });

  // The first run's steps alone are more than a page, and its answer starts the next.
  const many = Array.from({ length: CHAT_BATCH_MESSAGES - 50 }, (_, n) => `first-${n}`);
  const more = Array.from({ length: CHAT_BATCH_MESSAGES / 4 + 10 }, (_, n) => n);
  const lines = [
    asks("Count them."),
    ...many.flatMap(step),
    says("Counted."),
    ...more.flatMap((n) => [asks(`Ask ${n}`), ...step(`then-${n}`), says(`Told ${n}`)]),
  ];
  const whole = [
    ...lines.flatMap(([role, text]) => (role !== "tool" && text ? [text] : [])),
    ...steps(...many, ...more.map((n) => `then-${n}`)),
  ];

  it.each([
    ["first", "Count them.", 0],
    ["middle", "Counted.", 1],
    ["last", `Told ${more.length - 1}`, 2],
  ])(
    "#6391: one that fails in its %s commit is finished by the next import, with nothing twice",
    async (_, text, written) => {
      const { root, add } = hermesHome();
      add("root", "Garden", lines);
      add("root", "Kitchen", [asks("Cook."), says("Done.")]);
      add("otto", "Cellar", [asks("Anything?"), says("Nothing.")]);
      const e = engine(root);
      e.sql(`CREATE TRIGGER refused BEFORE INSERT ON messages WHEN new.text = '${text}'
             BEGIN SELECT RAISE(ABORT, 'refused'); END`);
      let commits = 0;
      const stop = e.record.subscribe((event) => {
        const task = event.taskId && e.record.view((state) => state.task(event.taskId as string));
        if (event.kind === "import.messages" && task && task.title === "Garden") commits += 1;
      });
      const first = await e.bring();
      stop();
      expect(commits).toBe(written);
      expect(first.status).toBe("done");
      expect(first.bots.map((bot) => bot.left)).toEqual([{ chatsFailed: 1 }, {}]);
      // Not counted as brought over when nothing of it was.
      expect(first.bots.map((bot) => bot.came.chats)).toEqual([written === 0 ? 1 : 2, 1]);
      expect(e.chat("Garden")).not.toContain(text);
      expect(e.chat("Kitchen")).toEqual(["Cook.", "Done."]);
      expect(e.chat("Cellar")).toEqual(["Anything?", "Nothing."]);

      e.sql("DROP TRIGGER refused");
      expect((await e.bring()).bots.map((bot) => bot.left)).toEqual([{}, {}]);
      expect(e.chat("Garden")).toEqual(whole);
      expect(e.unfinished()).toEqual([false, false]);
      expect((await e.bring()).bots.map((bot) => bot.came)).toEqual([{}, {}]);
      expect(e.chat("Garden")).toEqual(whole);
    },
  );

  it.each([
    ["a full disk", { errcode: 13 }],
    ["a disk that fails", { errcode: 778 }],
    ["a damaged record", { errcode: 11 }],
    ["a record that is no database", { errcode: 26 }],
    ["a closed record", { code: "ERR_INVALID_STATE" }],
    ["a file the computer refuses", { code: "ENOSPC", syscall: "write" }],
  ])("#6391: %s still ends the import", async (_, error) => {
    const { root, add } = hermesHome();
    add("root", "Garden", [asks("Hello?")]);
    add("otto", "Cellar", [asks("Anything?")]);
    const e = engine(root);
    const commit = e.record.commit.bind(e.record);
    e.record.commit = (command) => {
      if (command.kind === "import.messages") throw Object.assign(new Error("refused"), error);
      return commit(command);
    };
    const { status, failure, bots } = await e.bring();
    expect({ status, failure }).toEqual({ status: "failed", failure: "interrupted" });
    expect(bots.map((bot) => bot.left)).toEqual([{}, {}]);
  });
});
