// What waits on the person, as the shell carries it without opening a task (`asking`), and the
// runs counted by bot, routine and source (`work.counts`), from the record alone.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  ASKING_CALL_MAX_CHARS,
  ASKING_MAX_PATHS,
  ASKING_PROMPT_MAX_CHARS,
  type EngineRecord,
  type ShellTask,
  type WorkCounts,
} from "../src/index.ts";
import { answerForKinds, listsByKind } from "../src/kinds-view.ts";
import { shellTasks } from "../src/tasks/state.ts";
import { commandScope, readScope } from "../src/wire/scopes.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });

const newTask = (record: EngineRecord, botId = "bot-1") =>
  taskIdOf(run(record, "task.create", { botId }));

/** A message sent into the task, and its turn begun: a run, started at `at`. */
function started(record: EngineRecord, taskId: string, at = 2000): string {
  const turnId = String(
    run(record, "message.send", { taskId, text: "Go" }, at).events[0]?.payload.startsTurn,
  );
  run(record, "turn.begin", { turnId, canSteer: false }, at);
  return turnId;
}

const request = (
  record: EngineRecord,
  turnId: string,
  requestId: string,
  kind: "question" | "approval",
  prompt: string,
  action?: Record<string, unknown>,
) =>
  run(record, "turn.request", {
    turnId,
    requestId,
    kind,
    prompt,
    options: [{ id: "yes", label: "Yes" }],
    status: "open",
    ...(action && { action }),
  });

const listed = (record: EngineRecord, taskId: string): ShellTask | undefined =>
  record.shell().tasks.find((task) => task.id === taskId);

const read = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.readers()[kind]?.(payload);

describe("asking", () => {
  it("#5794: the waiting list preserves each tool name through the last character", () => {
    const record = testRecord();
    for (const action of [
      { kind: "tool", server: "s".repeat(190), tool: "t".repeat(75) },
      { kind: "tool", tool: "mcp__" + "s".repeat(241) + "__add_note" },
    ]) {
      const task = newTask(record);
      request(record, started(record, task), "a", "approval", "Go?", action);
      expect(listed(record, task)?.asking?.action).toEqual(action);
    }
    const task = newTask(record);
    request(record, started(record, task), "a", "approval", "Go?", {
      kind: "tool",
      server: "s".repeat(600),
      tool: "WebFetch",
    });
    expect(listed(record, task)?.asking?.action).toEqual({ kind: "tool" });
  });

  it("#5833: the list says which file a read is of and where, a long folder by its start and end", () => {
    const record = testRecord();
    const asks = (folder: string) => {
      const taskId = newTask(record);
      const place = { name: "june.pdf", folder, asGiven: true };
      const action = { kind: "tool", tool: "Read", exact: true, place };
      request(record, started(record, taskId), "a", "approval", "Read: /x/june.pdf", action);
      return listed(record, taskId)?.asking?.action?.place;
    };
    expect(asks("~/Documents")).toEqual({ name: "june.pdf", folder: "~/Documents" });
    const long = asks(`~/${"deep/".repeat(100)}Taxes`)!.folder;
    expect(long).toHaveLength(ASKING_CALL_MAX_CHARS);
    expect(long).toMatch(/^~\/deep.*\u2026.*\/Taxes$/u);
  });

  it("#6585: names what a command deletes from all of it, also past where the list cuts it", () => {
    const record = testRecord();
    const asks = (command: string) => {
      const taskId = newTask(record);
      const action = { kind: "command", command };
      request(record, started(record, taskId), "a", "approval", command, action);
      return listed(record, taskId)?.asking;
    };
    const far = `cd "/srv/${"deep/".repeat(60)}" && `;
    expect(asks(`${far}rm -r old_seeds`)).toMatchObject({
      title: "Delete old_seeds, and everything inside if it's a folder?",
      prompt: "rm -r old_seeds",
    });
    // On one line, the second command would read as more to delete.
    expect(asks("rm a.txt\nls b.txt")?.title).toBe("Delete a.txt?");
    const other = asks(`${far}python3 count.py`);
    expect(other?.prompt).toBe("python3 count.py");
    expect(other).not.toHaveProperty("title");
  });

  it("#6585: names what a command only reads by the bot's words, and never one that does more", () => {
    const record = testRecord();
    const folder = "/srv/bots/fern";
    const reads = `cd "${folder}" && unzip -p "${folder}/Orders.xlsx" xl/worksheets/sheet1.xml`;
    const asks = (command: string, more: object) => {
      const taskId = newTask(record);
      const action = { kind: "command", command, folder, ...more };
      request(record, started(record, taskId), "a", "approval", command, action);
      return listed(record, taskId)?.asking;
    };
    const said = { reason: "Read the sheet in Orders.xlsx", botReason: true };
    expect(asks(reads, said)?.title).toBe(said.reason);
    expect(asks(reads, {})?.title).toBe("Run unzip Orders.xlsx?");
    expect(asks(`${reads} && rm notes.txt`, said)?.title).toBe(
      "Delete notes.txt, and run more commands?",
    );
    expect(asks(`${reads} && python3 tidy.py`, said)).not.toHaveProperty("title");
    // The list carries what it is called, not where the bot's folder is.
    expect(asks("cat notes.md", said)?.action).not.toHaveProperty("folder");
  });

  it("#6653: the list names a read outside the bot's folder over the bot's words", () => {
    const record = testRecord();
    const said = { reason: "Read the notes", botReason: true };
    for (const [command, folder, title] of [
      [String.raw`cat "D:\Public\example.txt"`, ".", String.raw`Run cat “D:\Public\example.txt”?`],
      [
        "cd /work/other && ls && cat /work/fern/notes.md",
        "/work/fern",
        "Run ls /work/other and 1 more?",
      ],
    ] as const) {
      const taskId = newTask(record);
      const action = { kind: "command", command, folder, ...said };
      request(record, started(record, taskId), "a", "approval", command, action);
      expect(listed(record, taskId)?.asking?.title).toBe(title);
    }
  });

  it("#3783: the task list looks up open requests without scanning past answers", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = newTask(record);
    request(record, started(record, taskId), "ask", "question", "Which bed?");
    const db = new DatabaseSync(path);
    const prepare = vi.spyOn(db, "prepare");
    try {
      expect(shellTasks(db).find((row) => row.id === taskId)?.asking?.requestId).toBe("ask");
      const query = prepare.mock.calls.find(([sql]) => /\brequests\b/.test(sql))?.[0];
      expect(query).toBeDefined();
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${query}`).all();
      const steps = plan.map((row) => row.detail).join("\n");
      expect(steps).toMatch(/SEARCH requests USING (?:COVERING )?INDEX requests_by_task/);
      expect(steps).not.toContain("SCAN requests");
    } finally {
      prepare.mockRestore();
      db.close();
    }
  });

  it("#3783: a waiting task's row carries the request it waits on, and on any client loses it once the request is answered", () => {
    const record = testRecord();
    const taskId = newTask(record);
    const turnId = started(record, taskId);
    expect(listed(record, taskId)?.asking).toBeUndefined();
    request(record, turnId, "q1", "question", "Which bed\n  should I   water?");
    expect(listed(record, taskId)).toMatchObject({
      status: "waiting",
      waitingFor: "question",
      asking: {
        requestId: "q1",
        turnId,
        kind: "question",
        prompt: "Which bed should I water?",
        inWords: true,
        createdAt: expect.any(Number),
      },
    });
    run(record, "request.answer", { taskId, turnId, requestId: "q1", answer: { optionId: "yes" } });
    expect(listed(record, taskId)?.asking).toBeUndefined();
  });

  it("#3783: an approval carries what it asks to do, each part cut, and no paths when it changes many files", () => {
    const record = testRecord();
    const long = `npm run ${"build ".repeat(80)}`;
    const command = newTask(record);
    request(record, started(record, command), "a1", "approval", "Run it?", {
      kind: "command",
      command: long,
      exact: true,
    });
    const asked = listed(record, command)?.asking;
    expect(asked).toMatchObject({ kind: "approval", action: { kind: "command", exact: true } });
    expect(Array.from(asked?.action?.command ?? "").length).toBeLessThanOrEqual(
      ASKING_CALL_MAX_CHARS,
    );
    expect(asked?.action?.command?.endsWith("…")).toBe(true);

    const few = newTask(record);
    const paths = Array.from({ length: ASKING_MAX_PATHS }, (_, n) => `notes/${n}.md`);
    request(record, started(record, few), "a2", "approval", "Change them?", {
      kind: "file_change",
      paths,
    });
    expect(listed(record, few)?.asking?.action).toEqual({ kind: "file_change", paths });

    const many = newTask(record);
    request(record, started(record, many), "a3", "approval", "Change them?", {
      kind: "file_change",
      paths: [...paths, "notes/more.md"],
    });
    expect(listed(record, many)?.asking?.action).toEqual({ kind: "file_change" });

    const wordy = newTask(record);
    request(record, started(record, wordy), "q2", "question", "Why? ".repeat(200));
    expect(Array.from(listed(record, wordy)?.asking?.prompt ?? "").length).toBeLessThanOrEqual(
      ASKING_PROMPT_MAX_CHARS,
    );
  });

  it("#4904: a long address goes in the list with its site and its end, its middle cut", () => {
    const record = testRecord();
    const asks = (prompt: string, tool = "WebFetch") => {
      const taskId = newTask(record);
      request(record, started(record, taskId), "a1", "approval", prompt, { kind: "tool", tool });
      return listed(record, taskId)!.asking!.prompt;
    };
    const long = `${"row=2&".repeat(100)}end=1`;
    const cut = asks(`WebFetch: https://\u0435xample.com/beds?${long}`);
    expect(cut).toMatch(/^WebFetch: https:\/\/xn--xample-2of\.com\/beds\?row=2[^…]*…[^…]*&end=1$/u);
    expect(cut.length).toBeLessThanOrEqual(ASKING_PROMPT_MAX_CHARS);
    expect(asks("WebFetch: https://example.com/beds")).toBe("WebFetch: https://example.com/beds");
    // A site too long for the list, and any other words, are cut at their end.
    const site = `https://${"beds.".repeat(48)}example.com/`;
    for (const [prompt, tool] of [
      [`WebFetch: ${site}`, "WebFetch"],
      [`WebSearch: ${"beans ".repeat(100)}`, "WebSearch"],
      [`WebFetch: https://example.com/${long}`, "Skill"],
    ] as const) {
      const words = asks(prompt, tool);
      expect(words.endsWith("…")).toBe(true);
      expect(Array.from(words).length).toBeLessThanOrEqual(ASKING_PROMPT_MAX_CHARS);
    }
  });

  it("#4731: a question goes in the list as its words, and says so; an approval as it is written", () => {
    const record = testRecord();
    const link = `[the guide](https://plants.example.com/${"seedlings".repeat(70)})`;
    const asks = newTask(record);
    request(record, started(record, asks), "q1", "question", `Read ${link}. Move the pots?`);
    expect(listed(record, asks)?.asking).toMatchObject({
      prompt: "Read the guide. Move the pots?",
      inWords: true,
    });

    const short = newTask(record);
    request(record, started(record, short), "q2", "question", "Rename `__init__.py` **now**?");
    expect(listed(record, short)?.asking).toMatchObject({
      prompt: "Rename __init__.py now?",
      inWords: true,
    });

    const approves = newTask(record);
    request(record, started(record, approves), "a1", "approval", `Open ${link}?`);
    expect(listed(record, approves)?.asking?.prompt).toMatch(/^Open \[the guide\]\(https:/);
    expect(listed(record, approves)?.asking).not.toHaveProperty("inWords");
  });

  it("#4299: an approval only the owner may allow says so in the list, and one without the mark sends nothing new", () => {
    const record = testRecord();
    const marked = newTask(record);
    const card = {
      kind: "approval",
      prompt: "Open the page?",
      options: [{ id: "yes", label: "Yes" }],
      status: "open",
    };
    const turnId = started(record, marked);
    run(record, "turn.request", { ...card, turnId, requestId: "a1", ownerOnly: true });
    expect(listed(record, marked)?.asking).toEqual({
      requestId: "a1",
      turnId,
      kind: "approval",
      prompt: "Open the page?",
      createdAt: expect.any(Number),
      ownerOnly: true,
      live: true,
    });

    const plain = newTask(record);
    const plainTurn = started(record, plain);
    run(record, "turn.request", { ...card, turnId: plainTurn, requestId: "a2" });
    expect(Object.keys(listed(record, plain)?.asking ?? {})).toEqual([
      "requestId",
      "turnId",
      "kind",
      "prompt",
      "createdAt",
      "live",
    ]);
  });

  it("#3783: an approval its turn's end closed leaves nothing asking, and a question that stays open still asks", () => {
    const record = testRecord();
    const approving = newTask(record);
    const turnId = started(record, approving);
    request(record, turnId, "a1", "approval", "Run it?");
    expect(listed(record, approving)?.asking?.requestId).toBe("a1");
    run(record, "turn.end", { turnId, status: "finished" });
    expect(listed(record, approving)?.status).not.toBe("waiting");
    expect(listed(record, approving)?.asking).toBeUndefined();

    const asking = newTask(record);
    const asked = started(record, asking);
    request(record, asked, "q1", "question", "Which one?");
    run(record, "turn.end", { turnId: asked, status: "finished" });
    expect(listed(record, asking)).toMatchObject({
      status: "waiting",
      asking: { requestId: "q1", turnId: asked, kind: "question" },
    });
  });
});

describe("work.counts", () => {
  it("#3783: counts the runs started since a time, one row for each bot, routine and source, from the record, none imported", () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    try {
      db.exec(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES ('bot-2', 'Other', 'null', 'codex', 'full', 0, 'ready')`,
      );
    } finally {
      db.close();
    }
    const first = newTask(record);
    const second = newTask(record, "bot-2");
    // One run before the time asked about, and four after it.
    started(record, first, 500);
    const person = started(record, first, 2000);
    const routine = started(record, first, 2100);
    const fromBot = started(record, second, 2200);
    const other = started(record, second, 2300);
    // A run brought over with an import is not one of this engine's.
    const imported = started(record, first, 2350);
    // A message sent but whose run never started is not a run.
    run(record, "message.send", { taskId: second, text: "Later" }, 2400);
    const marks = new DatabaseSync(path);
    try {
      const messageOf = (turnId: string) =>
        String(marks.prepare("SELECT message_id FROM turns WHERE id = ?").get(turnId)?.message_id);
      marks.prepare("UPDATE messages SET by_client = 1 WHERE id = ?").run(messageOf(person));
      marks
        .prepare("UPDATE messages SET check_in_id = 'watering' WHERE id = ?")
        .run(messageOf(routine));
      marks.prepare("UPDATE messages SET from_bot = 'bot-1' WHERE id = ?").run(messageOf(fromBot));
      marks.prepare("UPDATE messages SET by_client = 0 WHERE id = ?").run(messageOf(other));
      marks.prepare("UPDATE messages SET source = 'import' WHERE id = ?").run(messageOf(imported));
    } finally {
      marks.close();
    }
    const answer = read(record, "work.counts", { since: 1000 });
    expect(answer).toEqual({
      value: {
        since: 1000,
        rows: expect.arrayContaining([
          { botId: "bot-1", checkInId: null, source: "person", runs: 1 },
          { botId: "bot-1", checkInId: "watering", source: "routine", runs: 1 },
          { botId: "bot-2", checkInId: null, source: "bot", runs: 1 },
          { botId: "bot-2", checkInId: null, source: "other", runs: 1 },
        ]),
      } satisfies WorkCounts,
    });
    expect((answer as { value: WorkCounts }).value.rows).toHaveLength(4);
    expect(read(record, "work.counts", { since: 0 })).toMatchObject({
      value: { rows: expect.arrayContaining([expect.objectContaining({ runs: 2 })]) },
    });
  });

  it("#3783: is refused without a time, is read with the read scope and lists rows by bot for an app that reads some kinds", () => {
    const record = testRecord();
    for (const since of [undefined, -1, Number.NaN, "1000"])
      expect(read(record, "work.counts", since === undefined ? {} : { since })).toEqual({
        refused: "Bad read.",
      });
    expect(readScope("work.counts")).toBe("read");
    expect(commandScope("work.counts")).toBeUndefined();
    expect(listsByKind("work.counts")).toBe(true);
    const value = {
      since: 0,
      rows: [
        { botId: "seen", checkInId: null, source: "person", runs: 2 },
        { botId: "hidden", checkInId: null, source: "person", runs: 3 },
      ],
    };
    expect(
      answerForKinds("work.counts", value, new Set(["codex"]), () => new Set(["hidden"])),
    ).toEqual({ since: 0, rows: [value.rows[0]] });
  });
});
