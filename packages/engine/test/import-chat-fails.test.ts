// A chat whose page holds a step with an id already in its turn can't be saved: it is named, the
// other chats and bots still come, and the next import finishes it once nothing is in the way.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type * as Import from "@clawtrate/import";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { HERMES_TABLES } from "../../import/test/hermes/hermes-tables.ts";
import { makeHome, message, treeHash, write } from "../../import/test/make-home.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  checkBots,
  checkImports,
  importEffectHandlers,
  importReaders,
  type ImportFrom,
  type ImportRow,
} from "../src/index.ts";
import { openTestRecord } from "./helpers.ts";

// Each chat's read as it is opened and closed. One that is given up can't be closed cleanly either.
const reads = vi.hoisted(() => [] as string[]);
const cantClose = vi.hoisted(() => (): never => {
  throw new Error("It can't be closed.");
});
vi.mock("@clawtrate/import", async (importOriginal) => {
  const original = await importOriginal<typeof Import>();
  return {
    ...original,
    readHermesHome(...args: Parameters<typeof original.readHermesHome>) {
      const home = original.readHermesHome(...args);
      for (const chat of home.bots.flatMap((bot) => bot.chats)) {
        const messages = chat.messages;
        chat.messages = async function* () {
          let ended = false;
          reads.push(`open ${chat.title}`);
          try {
            yield* messages();
            ended = true;
          } finally {
            reads.push(`close ${chat.title}`);
            if (!ended) cantClose();
          }
        };
      }
      return home;
    },
  };
});
beforeEach(() => {
  reads.length = 0;
});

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

/** An engine that brings over every bot of the one home there is, opened as a start opens it. */
function engine(root: string, env: ImportFrom["env"] = {}, home = tempDir("engine-")) {
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true });
  const path = join(home, "record.sqlite");
  const record = openTestRecord(path, { newId: randomUUID });
  checkBots({ record, botsRoot });
  checkImports({ record });
  const options = { record, botsRoot, importFrom: { home: root, env }, engineHome: home };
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
  const result = (importId: string) => read("import.result", { importId }) as ImportRow;
  const start = (): string => {
    const { home, bots } = listed();
    const payload = { home, bots: bots.map((bot) => bot.source), agent: "codex" };
    const command = { id: randomUUID(), kind: "import.start", payload, at: Date.now() };
    return record.commit(command).receipt.made[0]!;
  };
  const bring = async (): Promise<ImportRow> => {
    const importId = start();
    await worker.drain();
    return result(importId);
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
  /** Refuses the step `title` for its id, as when another in its turn has it, until `allow`. */
  const refuse = (title: string) =>
    sql(`CREATE TRIGGER taken BEFORE INSERT ON items WHEN new.title = '${title}' BEGIN
           INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
           VALUES (new.turn_id, new.id, new.task_id, new.kind, new.status, new.title,
             new.detail_json, new.ordinal);
         END`);
  const allow = () => sql("DROP TRIGGER taken");
  return { home, record, start, bring, result, chat, unfinished, sql, refuse, allow };
}

/** A chat's lines as `chat` gives them once all of it is here. */
const allOf = (lines: Line[]) => [
  ...lines.flatMap(([role, text]) => (role !== "tool" && text ? [text] : [])),
  ...lines.flatMap(([role, text, , name]) => (role === "tool" ? [`${name}: ${text}`] : [])),
];

describe("a chat that can't be saved", () => {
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

  // Four entries a question, so each page ends with a question's answer.
  const perPage = CHAT_BATCH_MESSAGES / 4;
  const lines = Array.from({ length: perPage * 2 + 20 }, (_, n) => [
    asks(`Ask ${n}`),
    ...step(`step-${n}`),
    says(`Told ${n}`),
  ]).flat();

  it.each([
    ["first", "step-0", 0],
    ["middle", `step-${perPage}`, 1],
    ["last", `step-${perPage * 2 + 19}`, 2],
  ])(
    "#6391: one that fails in its %s commit is closed before the next, and finished by the next import with nothing twice",
    async (_, title, written) => {
      const { root, add } = hermesHome();
      add("root", "Garden", lines);
      add("root", "Kitchen", [asks("Cook."), says("Done.")]);
      add("otto", "Cellar", [asks("Anything?"), says("Nothing.")]);
      const e = engine(root);
      e.refuse(title);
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
      expect(reads).toEqual(
        ["Garden", "Kitchen", "Cellar"].flatMap((name) => [`open ${name}`, `close ${name}`]),
      );
      expect(e.chat("Garden")).not.toContain(`${title}: Result of ${title}`);
      expect(e.chat("Kitchen")).toEqual(["Cook.", "Done."]);
      expect(e.chat("Cellar")).toEqual(["Anything?", "Nothing."]);

      e.allow();
      expect((await e.bring()).bots.map((bot) => bot.left)).toEqual([{}, {}]);
      expect(e.chat("Garden")).toEqual(allOf(lines));
      expect(e.unfinished()).toEqual([false, false]);
      expect((await e.bring()).bots.map((bot) => bot.came)).toEqual([{}, {}]);
      expect(e.chat("Garden")).toEqual(allOf(lines));
    },
  );

  it("#6391: a result without its call at a page's end, then a call with its id, comes over as before", async () => {
    const { root, add } = hermesHome();
    const names = Array.from({ length: CHAT_BATCH_MESSAGES / 2 - 1 }, (_, n) => `step-${n}`);
    const before = [asks("Look around."), ...names.flatMap(step)];
    // The page's last entry is the result; the call starts the next page.
    const late: Line = ["tool", "Roses", "late", "late"];
    expect([...before, late]).toHaveLength(CHAT_BATCH_MESSAGES);
    add("root", "Garden", [...before, late, ["assistant", "", "late", "late"], says("All seen.")]);
    add("root", "Kitchen", [asks("Cook."), says("Done.")]);
    const e = engine(root);
    for (const messages of [4, undefined]) {
      const { status, bots } = await e.bring();
      expect(status).toBe("done");
      expect(bots[0]!.left).toEqual({});
      expect(bots[0]!.came.messages).toBe(messages);
      expect(e.chat("Garden")).toEqual(allOf([...before, late, says("All seen.")]));
      expect(e.chat("Kitchen")).toEqual(["Cook.", "Done."]);
    }
  });

  it("#6391: a message written twice in a file, on two pages, comes over once with what follows it", async () => {
    const { root, dir } = makeHome();
    const sessions = join(dir, "agents/main/sessions");
    const index = {
      "agent:main:garden": { sessionId: "f-1", label: "Garden" },
      "agent:main:kitchen": { sessionId: "f-2", label: "Kitchen" },
    };
    write(join(sessions, "sessions.json"), JSON.stringify(index));
    const file = (id: string, events: object[]) =>
      write(
        join(sessions, `${id}.jsonl`),
        [{ type: "session", version: 3, id }, ...events]
          .map((event) => `${JSON.stringify(event)}\n`)
          .join(""),
      );
    const words = Array.from({ length: CHAT_BATCH_MESSAGES - 1 }, (_, n) => `Question ${n}`);
    const asked = words.map((text, n) => message(`q${n}`, "user", text));
    file("f-1", [
      ...asked,
      message("c1", "assistant", [{ type: "toolCall", id: "x", name: "look", arguments: {} }]),
      message("r1", "toolResult", "Roses", { toolCallId: "x", toolName: "look" }),
      asked.at(-1)!,
      message("a1", "assistant", "All seen."),
    ]);
    file("f-2", [message("k1", "user", "Cook."), message("k2", "assistant", "Done.")]);
    const e = engine(root, { OPENCLAW_STATE_DIR: dir });
    for (const _ of ["first", "again"]) {
      const { status, bots } = await e.bring();
      expect(status).toBe("done");
      expect(bots[0]!.left.chatsFailed).toBeUndefined();
      expect(e.chat("Garden")).toEqual([...words, "All seen.", "look: Roses"]);
      expect(e.chat("Kitchen")).toEqual(["Cook.", "Done."]);
    }
  });

  it("#6391: a restart right after one failed still offers its bot again, and says why", async () => {
    const { root, add } = hermesHome();
    add("root", "Garden", [asks("Look around."), ["assistant", "", "call_0", "look"]]);
    add("otto", "Cellar", [asks("Anything?"), says("Nothing.")]);
    const e = engine(root);
    await e.bring();
    add("root", "Garden", [
      ["tool", "Roses", "call_0", "look"],
      ["assistant", "", "call_0", "look"],
    ]);
    const closed = new Promise<void>((resolve) => {
      e.record.subscribe(({ kind, payload }) => {
        const { bots } = payload as Partial<ImportRow>;
        if (kind !== "import.counted" || !bots?.[0]?.left.chatsFailed) return;
        queueMicrotask(() => {
          e.record.close();
          resolve();
        });
      });
    });
    const importId = e.start();
    await closed;
    const again = engine(root, {}, e.home);
    const { status, bots } = again.result(importId);
    expect(status).toBe("stopped");
    expect(bots.map((bot) => [bot.botId !== null, bot.came, bot.left])).toEqual([
      [true, {}, { chatsFailed: 1 }],
      [false, {}, {}],
    ]);
    expect(bots[0]!.items).toEqual([{ code: "chatsFailed", where: "Garden" }]);
    expect(again.unfinished()).toEqual([true, false]);
  });

  it.each([
    ["a full disk", { errcode: 13 }],
    ["a damaged record", { errcode: 11 }],
    ["an id taken in another table", { errcode: 1555 }],
    ["an error nobody expected", {}],
  ])("#6391: %s still ends the import", async (_, error) => {
    const { root, add } = hermesHome();
    add("root", "Garden", [asks("Hello?")]);
    add("otto", "Cellar", [asks("Anything?")]);
    const e = engine(root);
    const commit = e.record.commit.bind(e.record);
    e.record.commit = (command) => {
      if (command.kind === "import.messages")
        throw Object.assign(new TypeError("UNIQUE constraint failed: messages.id"), error);
      return commit(command);
    };
    const { status, failure, bots } = await e.bring();
    expect({ status, failure }).toEqual({ status: "failed", failure: "interrupted" });
    expect(bots.map((bot) => bot.left)).toEqual([{}, {}]);
  });

  it("#6391: a damaged message in the engine's own record still ends the import", async () => {
    const { root, dir } = makeHome();
    const e = engine(root, { OPENCLAW_STATE_DIR: dir });
    expect((await e.bring()).status).toBe("done");
    // The main task as if only used here: bringing the main chat over reads its messages.
    e.sql(`UPDATE messages SET links_json = '{' WHERE task_id IN (SELECT id FROM tasks WHERE main = 1);
           UPDATE tasks SET source = NULL WHERE main = 1`);
    const { status, failure, bots } = await e.bring();
    expect({ status, failure }).toEqual({ status: "failed", failure: "interrupted" });
    expect(bots.map((bot) => bot.left.chatsFailed)).toEqual(bots.map(() => undefined));
  });
});
