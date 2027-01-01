// Records with made-up answers. Each is written by the engine, and its questions are marked secret
// after.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { newSendId, sendAgainId } from "@clawtrate/core";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  ANSWERED,
  clearEarlierAnswers,
  fileHas,
  NOT_ANEW_LINE,
  RemovalError,
  removalSeam,
  removeEarlierAnswers,
} from "../src/earlier-answers.ts";
import { ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import {
  clearAttempt,
  EARLIER_ANSWERS_FOUND,
  markOpened,
  openedFor,
  openForStart,
  readAttempt,
  writeAttempt,
  writeSwitch,
} from "../src/record-switch.ts";
import {
  asideName,
  copyName,
  copyRecord,
  KEPT_MS,
  schemaOf,
  roomFor,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import {
  EARLIER_ANSWERS_MIGRATION,
  MIGRATIONS,
  SCHEMA_VERSION,
  transaction,
  writeMeta,
} from "../src/schema.ts";
import { EngineHeldError, startEngine } from "../src/start.ts";
import type { From } from "../src/turns/speaker.ts";
import { addDevice, addPerson, recordAt, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const LIVE = "stand-in-alpha-lantern-901";
const LATE = "stand-in-beta-harbor-744";
const PLAIN = "stand-in-gamma-ribbon-118";
const REPLY = "About this one.";
/** When a usage limit resets, an engine time. */
const RESET = 900_000;
/** The schema a record here is of, unless a test names another. */
const SCHEMA = 128;
const OWNERS: From = { allowed: "owner", owner: true };
const SAMS: From = { allowed: "operate", owner: false, person: "sam" };

type Row = Record<string, unknown>;
afterEach(() => {
  removalSeam.beforeLook = undefined;
  removalSeam.after = undefined;
  removalSeam.found = undefined;
  removalSeam.free = undefined;
});

const recordOf = (home: string) => join(home, "record.sqlite");
const startedBy = (events: readonly { payload: Row }[]): string =>
  String(events.find(({ payload }) => payload.startsTurn)!.payload.startsTurn);
/** What a record is written with: its commands, and a turn of the chat with what it asks. */
function writer(record: EngineRecord, beside: DatabaseSync, from: From) {
  let at = 1000;
  const run = (kind: string, payload: Row, by?: From, id: string = randomUUID()) => {
    const { receipt, events } = record.commit({
      ...{ id, kind, payload, at: (at += 1) },
      ...(by && { from: by }),
    });
    expect(receipt.status, `${kind}: ${receipt.error}`).toBe("accepted");
    return { made: receipt.made, events };
  };
  const taskId = String(
    run("task.create", { botId: "bot-1", title: "Shed" }, from).events[0]!.taskId,
  );
  /** A message, and the turn it starts, running. */
  const turn = (text: string, more: Row = {}) => {
    const sent = run("message.send", { taskId, text, ...more }, from);
    return begin(startedBy(sent.events));
  };
  const ask = (turnId: string, requestId: string) =>
    run("turn.request", {
      ...{
        turnId,
        requestId,
        kind: "question",
        prompt: "Which word?",
        options: [],
        status: "open",
      },
    });
  /** An answer the run takes, and the message it is; `give` leaves it on its way to the program. */
  const give = (turnId: string, requestId: string, text: string) =>
    run("request.answer", { turnId, requestId, answer: { text } }, from).made[0]!;
  const answer = (turnId: string, requestId: string, text: string) => {
    const messageId = give(turnId, requestId, text);
    // As the worker leaves what it has done.
    beside.exec(
      "UPDATE effects SET status = 'succeeded', payload_json = '{}' WHERE kind = 'request.respond'",
    );
    return messageId;
  };
  const begin = (turnId: string) => (
    run("turn.begin", { turnId, subscriptionId: "codex", canSteer: false }),
    turnId
  );
  /** An answer after its run ended, and the turn it waits for. */
  const late = (turnId: string, requestId: string, text: string) =>
    startedBy(run("request.answer", { turnId, requestId, answer: { text } }, from).events);
  /** Its program is given what the turn says. */
  const hand = (turnId: string) => (run("turn.hand", { turnId }), turnId);
  /** One that finished had been given it. */
  const end = (turnId: string, status = "finished") => {
    if (status === "finished") hand(turnId);
    return run("turn.end", { turnId, status });
  };
  const fail = (turnId: string) =>
    run("turn.end", { turnId, status: "failed", failureKind: "other", failureMessage: "No." });
  /** The engine ends with the turn's start in hand, before its program is given anything. */
  const cut = (turnId: string) =>
    beside
      .prepare(
        `UPDATE effects SET status = 'running', attempt_count = 1
         WHERE kind = 'turn.start' AND json_extract(payload_json, '$.turnId') = ?`,
      )
      .run(turnId);
  const running = () => record.view((state) => state.runningTurn(taskId))?.id;
  /** The commands from here on are at `time` and later. */
  const later = (time: number) => ((at = Math.max(at, time)), { run });
  const messageOf = (turnId: string) => record.view((state) => state.turn(turnId))!.messageId;
  /** The run stops on a usage limit that resets at `resetsAt`. */
  const limited = (turnId: string, resetsAt = RESET) => {
    const failure = { failureKind: "usage-limit", failureMessage: "Used up.", resetsAt };
    run("turn.end", { turnId, status: "failed", ...failure });
  };
  /** Try again on a message, as an app sends it: the same words, under an id made from the first. */
  const again = (messageId: string, text: string) =>
    startedBy(run("message.send", { taskId, text }, from, sendAgainId(messageId)).events);
  return {
    run,
    taskId,
    turn,
    begin,
    ask,
    give,
    answer,
    late,
    hand,
    end,
    fail,
    cut,
    beside,
    messageOf,
    limited,
    again,
    running,
    at: later,
  };
}
type Writer = ReturnType<typeof writer>;

/** A home with a record of `SCHEMA` that `write` fills. `secret`: the questions marked so. */
function older(
  write: (writer: Writer) => void,
  secret: readonly string[],
  {
    from = OWNERS,
    setUp,
    overwrites = true,
    schema = SCHEMA,
  }: {
    from?: From;
    setUp?: (db: DatabaseSync, record: EngineRecord) => void;
    /** Whether what is deleted was overwritten, as the engine does. */
    overwrites?: boolean;
    schema?: number;
  } = {},
): string {
  const home = join(tempDir("earlier-"), "home");
  mkdirSync(home, { mode: 0o700 });
  const record = testRecord(recordOf(home), { newId: randomUUID });
  const beside = new DatabaseSync(recordOf(home));
  const overwriting = `PRAGMA secure_delete = ${overwrites ? "ON" : "OFF"}`;
  beside.exec(overwriting);
  beside.exec("UPDATE bots SET subscription = 'codex'");
  if (from.person) addPerson(beside, from.person, "member");
  write(writer(record, beside, from));
  setUp?.(beside, record);
  beside.close();
  record.close();
  const db = new DatabaseSync(recordOf(home));
  db.exec(overwriting);
  const marked = JSON.stringify(secret);
  db.prepare(
    `UPDATE requests SET action_json = '{"secret":true}'
     WHERE id IN (SELECT value FROM json_each(?))`,
  ).run(marked);
  recordAt(db, schema);
  db.close();
  return home;
}

/** A chat with a secret answer in time, an ordinary one, a late secret one, and a reply to the first. */
const chat = (w: Writer): void => {
  const first = w.turn("Open the shed.");
  for (const id of ["live", "plain", "late"]) w.ask(first, id);
  const live = w.answer(first, "live", LIVE);
  w.answer(first, "plain", PLAIN);
  w.end(first, "stopped");
  w.end(w.begin(w.late(first, "late", LATE)));
  w.end(w.turn(REPLY, { replyTo: live }));
};
/** The files under `home` that have `words`. */
const holding = (home: string, words: string): string[] =>
  readdirSync(home, { recursive: true, withFileTypes: true })
    .filter(
      (each) => each.isFile() && readFileSync(join(each.parentPath, each.name)).includes(words),
    )
    .map(({ name }) => name);
/** Every row of a record, by its table. */
const all = (db: DatabaseSync): Record<string, Row[]> =>
  Object.fromEntries(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map(({ name }) => [
        String(name),
        db.prepare(`SELECT rowid AS _row, * FROM "${String(name)}"`).all() as Row[],
      ]),
  );
/** A home's record as a start holds it. */
function opened(home: string): DatabaseSync {
  const db = new DatabaseSync(recordOf(home));
  onTestFinished(() => void (db.isOpen && db.close()));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON");
  return db;
}
const said = (db: DatabaseSync) =>
  db
    .prepare("SELECT text FROM messages WHERE answers_json IS NOT NULL ORDER BY rowid")
    .all()
    .map(({ text }) => text);
const requestIn = (db: DatabaseSync, id: string) => {
  const row = db.prepare("SELECT * FROM requests WHERE id = ?").get(id)!;
  const { delivery } = JSON.parse(String(row.action_json ?? "{}")) as Row;
  return { ...row, delivery } as Row;
};

describe("the words in a record", () => {
  it("#6447: a record without a question marked secret is left alone at the first look", () => {
    const home = older(chat, []);
    const db = opened(home);
    const before = all(db);
    const asked: string[] = [];
    const looked = {
      prepare: (sql: string) => (asked.push(sql), db.prepare(sql)),
      exec: (sql: string) => (asked.push(sql), db.exec(sql)),
    } as unknown as DatabaseSync;
    expect(clearEarlierAnswers(looked, recordOf(home))).toBe(0);
    // What each table has, the record's version, the questions, and the mark of a removal not
    // finished: no message or event is read, and nothing is written.
    const reads = asked.filter((sql) => !sql.startsWith("PRAGMA table_info"));
    expect(reads.map((sql) => /FROM (\w+)|^[A-Z ]+$/.exec(sql)?.slice(0, 2).join(" "))).toEqual([
      "FROM meta meta",
      "BEGIN IMMEDIATE ",
      "FROM meta meta",
      "FROM requests requests",
      "COMMIT ",
    ]);
    expect(db.prepare("SELECT total_changes() AS n").get()).toEqual({ n: 0 });
    expect(all(db)).toEqual(before);
  });

  it("#6447: an update has secret answers say Answered and checkpoints the log", () => {
    const home = older(chat, ["live", "late"]);
    const db = opened(home);
    const before = all(db);
    for (const words of [LIVE, LATE]) expect(holding(home, words)).toContain("record.sqlite");
    expect(clearEarlierAnswers(db, recordOf(home))).toBe(10);
    for (const words of [LIVE, LATE]) expect(holding(home, words)).toEqual([]);
    expect(holding(home, PLAIN)).toEqual(["record.sqlite"]);
    expect(statSync(`${recordOf(home)}-wal`).size).toBe(0);

    const after = all(db);
    // Marks for the start that follows, and for the apps that had read the chat before.
    expect(after.meta!.splice(-2).map(({ key }) => key)).toEqual([
      "earlier-answers-removed-through",
      "earlier-answers-to-close",
    ]);
    const differs = Object.entries(before).flatMap(([table, rows]) => {
      expect(after[table], table).toHaveLength(rows.length);
      return rows.flatMap((row, at) =>
        Object.keys(row)
          .filter((column) => row[column] !== after[table]![at]![column])
          .map((column) => `${table}.${column}`),
      );
    });
    expect(differs.sort()).toEqual([
      ...Array.from({ length: 5 }, () => "events.payload_json"),
      ...["messages.reply_json", "messages.text", "messages.text"],
      ...["requests.answer_json", "requests.answer_json"],
    ]);
    expect(said(db)).toEqual([ANSWERED, PLAIN, ANSWERED]);
    const reply = after.messages!.find(({ reply_json }) => reply_json !== null)!;
    expect(reply.text).toBe(REPLY);
    expect(JSON.parse(String(reply.reply_json))).toMatchObject({ text: ANSWERED });
    // Once more: nothing is written.
    expect(clearEarlierAnswers(db, recordOf(home))).toBe(0);
    expect({ ...all(db), meta: null }).toEqual({ ...after, meta: null });
  });

  it.each<[string, string]>([
    ["another row changed", "UPDATE tasks SET title = 'Other'"],
    ["a row went", "DELETE FROM meta WHERE rowid = (SELECT MAX(rowid) FROM meta)"],
    [
      "a row it named changed elsewhere",
      "UPDATE messages SET created_at = 5 WHERE answers_json IS NOT NULL",
    ],
  ])("#6447: a removal that goes wrong leaves the record as it was: %s", (_, sql) => {
    const home = older(chat, ["live", "late"]);
    const db = opened(home);
    const before = all(db);
    removalSeam.beforeLook = (each) => each.exec(sql);
    expect(() => removeEarlierAnswers(db)).toThrow(RemovalError);
    expect(all(db)).toEqual(before);
    expect(holding(home, LIVE)).toContain("record.sqlite");
  });

  it("#6447: an update blanks only the private part of a question and keeps an ordinary message with the same words", () => {
    const home = older(
      (w) => {
        const turnId = w.turn(LIVE);
        for (const id of ["1/1", "1/2"]) w.ask(turnId, id);
        w.answer(turnId, "1/1", LIVE);
        w.answer(turnId, "1/2", PLAIN);
        w.end(turnId);
      },
      ["1/1"],
    );
    const db = opened(home);
    clearEarlierAnswers(db, recordOf(home));
    const texts = db
      .prepare("SELECT text FROM messages WHERE role = 'person' ORDER BY rowid")
      .all();
    expect(texts.map(({ text }) => text)).toEqual([LIVE, ANSWERED, PLAIN]);
    expect(requestIn(db, "1/1").answer_json).toBeNull();
    expect(requestIn(db, "1/2").answer_json).toBe(JSON.stringify({ text: PLAIN }));
  });

  it("#6447: the file is looked at for the words, over the edge of a part too, and written anew only when it has one", () => {
    const home = older(chat, ["live", "late"]);
    const db = opened(home);
    const steps: string[] = [];
    removalSeam.after = (step) => void steps.push(step);
    removalSeam.found = true;
    clearEarlierAnswers(db, recordOf(home));
    expect(steps).toEqual(["changed", "removed", "folded", "written anew", "cleared"]);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(holding(home, PLAIN)).toEqual(["record.sqlite"]);
    removalSeam.found = undefined;
    const file = join(home, "made-up");
    const edge = 1024 * 1024;
    const many = Array.from({ length: 60 }, (_, at) => `${at * 7919}-made-up-word-number-${at}`);
    for (const at of [0, 5, edge - 20, edge - 7, edge - 1, edge, 2 * edge - 3]) {
      const bytes = Buffer.alloc(2 * edge + 60, 1);
      bytes.write(LIVE, at);
      writeFileSync(file, bytes);
      for (const others of [["nowhere-in-there", "short"], many]) {
        expect(fileHas(file, [...others, LIVE]), String(at)).toBe(true);
        expect(fileHas(file, others), String(at)).toBe(false);
      }
    }
    writeFileSync(file, JSON.stringify({ text: 'say "open" to\nthe door' }));
    expect(fileHas(file, ['say "open" to\nthe door'])).toBe(true);
  });
});

/** The engine started on `home` as an update does, and closed. `later`: how long after the first. */
async function updated(
  home: string,
  use?: (port: number) => Promise<void>,
  later = 0,
  committed = () => {},
  log?: (line: string) => void,
) {
  const clock = manualClock();
  clock.advance(later);
  const engine = await startEngine({
    ...{ home, ownerSecret: SECRET, env: {}, clock, closedMs: 0, people: true, committed },
    ...(log && { log }),
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
  });
  try {
    await use?.(engine.port);
  } finally {
    await engine.close();
  }
}
const setAside = (home: string) => readdirSync(home).filter((name) => /^record\.after-/.test(name));
const copies = (home: string) =>
  readdirSync(home).filter((name) => name.startsWith(`record.before-schema-${SCHEMA}`));
type Listed = { name: string; until: number; kind: string };
/** The list of files an update wrote, with each as it is here. */
const relist = (home: string, listed: readonly Listed[]): void => {
  const written = listed
    .filter(({ name }) => readdirSync(home).includes(name))
    .map((entry) => {
      const file = lstatSync(join(home, entry.name), { bigint: true });
      const { dev, ino, birthtimeNs, mtimeNs, size } = file;
      const id = entry.kind === "temp" ? [dev, ino, birthtimeNs] : [dev, ino, mtimeNs, size];
      return { ...entry, id: id.join(":") };
    });
  writeFileSync(join(home, WRITTEN_FILE), JSON.stringify({ written }));
};
/** A home as `older` makes it, with a record set aside that has the same answers. */
function withAside(): { home: string; aside: string } {
  const home = older(chat, ["live", "late"]);
  const until = Date.UTC(2100, 0);
  const aside = asideName(SCHEMA, until);
  cpSync(recordOf(home), join(home, aside));
  relist(home, [{ name: aside, until, kind: "aside" }]);
  return { home, aside };
}
const messagesIn = (path: string): number => {
  const db = new DatabaseSync(path);
  try {
    return Number(db.prepare("SELECT COUNT(*) AS n FROM messages").get()!.n);
  } finally {
    db.close();
  }
};

it("#6447: an update writes the record anew where a private answer is in its free pages", () => {
  const home = older(chat, ["live", "late"], { overwrites: false });
  const db = opened(home);
  const steps: string[] = [];
  removalSeam.after = (step) => void steps.push(step);
  clearEarlierAnswers(db, recordOf(home));
  expect(steps).toContain("written anew");
  for (const words of [LIVE, LATE]) expect(holding(home, words)).toEqual([]);
  expect(said(db)).toEqual([ANSWERED, PLAIN, ANSWERED]);
});

/** Every place in a record that has `words`: its table, its column, and an event's or item's kind. */
const places = (home: string, words: string): string[] => {
  const db = opened(home);
  try {
    return Object.entries(all(db)).flatMap(([table, rows]) =>
      rows.flatMap((row) =>
        Object.entries(row)
          .filter(([, value]) => typeof value === "string" && value.includes(words))
          .map(([column]) => `${table}.${column}${row.kind ? ` ${String(row.kind)}` : ""}`),
      ),
    );
  } finally {
    db.close();
  }
};
const stateOf = (home: string, id: string) => {
  const db = opened(home);
  try {
    const { status, delivery, answer_json } = requestIn(db, id);
    const task = db.prepare("SELECT status FROM tasks").get()!.status;
    const queued = Number(
      db.prepare("SELECT COUNT(*) AS n FROM turns WHERE status = 'queued'").get()!.n,
    );
    const running = Number(
      db.prepare("SELECT COUNT(*) AS n FROM turns WHERE status = 'running'").get()!.n,
    );
    const retries = db
      .prepare("SELECT state FROM retries")
      .all()
      .map((each) => each.state);
    return { status, delivery, answer_json, task, queued, running, retries, said: said(db) };
  } finally {
    db.close();
  }
};
/** A late answer's run, begun or not, after the run that asked was stopped. */
const lateRun = (w: Writer): string => {
  const first = w.turn("Open the shed.");
  w.ask(first, "q");
  w.end(first, "stopped");
  return w.late(first, "q", LATE);
};

describe("every way such an answer goes through the engine", { timeout: 60_000 }, () => {
  const GONE = { status: "open", delivery: "not-given", answer_json: null, said: [] };
  /** Its message stays, with its run that never got anywhere. */
  const NEVER = { ...GONE, said: [ANSWERED] };
  const WORDS = `Answer to "Which word?": ${LATE}`;
  /** A late answer's run that stopped on a usage limit; `handed`: its program had it. */
  const limited = (w: Writer, handed: boolean) => {
    const turnId = w.begin(lateRun(w));
    if (handed) w.hand(turnId);
    w.limited(turnId);
    return turnId;
  };
  const KEPT = { status: "answered", delivery: undefined, answer_json: null, said: [ANSWERED] };
  it.each<[string, (w: Writer) => void, Row]>([
    [
      "taken by its program",
      (w) => {
        const turnId = w.turn("Open the shed.");
        w.ask(turnId, "q");
        w.answer(turnId, "q", LATE);
        w.end(turnId);
      },
      { ...KEPT, task: "done" },
    ],
    [
      "on its way to its program",
      (w) => {
        const turnId = w.turn("Open the shed.");
        w.ask(turnId, "q");
        w.give(turnId, "q", LATE);
      },
      { ...GONE },
    ],
    [
      "forwarded to a run of its own, which ran",
      (w) => {
        const turnId = w.turn("Open the shed.");
        w.ask(turnId, "q");
        w.answer(turnId, "q", LATE);
        w.end(turnId);
        const sent = w.run("request.forward", { turnId, requestId: "q" });
        w.end(w.begin(String(sent.events[0]!.payload.turnId)));
      },
      { ...KEPT, task: "done" },
    ],
    [
      "forwarded, its run still waiting",
      (w) => {
        const turnId = w.turn("Open the shed.");
        w.ask(turnId, "q");
        w.answer(turnId, "q", LATE);
        w.end(turnId);
        w.run("request.forward", { turnId, requestId: "q" });
      },
      { ...GONE, task: "done", queued: 0 },
    ],
    [
      "late, its run still waiting",
      (w) => void lateRun(w),
      { ...GONE, task: "stopped", queued: 0 },
    ],
    [
      "late, its run put back to wait",
      (w) => {
        w.begin(lateRun(w));
        const turnId = String(
          w
            .run("message.send", { taskId: w.taskId, text: "And this.", mode: "queue" })
            .events.find(({ payload }) => payload.startsTurn)!.payload.startsTurn,
        );
        w.run("turn.requeue", { turnId: w.running()! });
        w.run("queued.cancel", { messageId: w.messageOf(turnId) });
      },
      { ...GONE, task: "stopped", queued: 0 },
    ],
    [
      "late, set aside by an archive",
      (w) => {
        lateRun(w);
        w.run("task.archive", { taskId: w.taskId, stop: true });
      },
      { ...GONE, queued: 0 },
    ],
    [
      "late, its run failed and tried again, twice in a row",
      (w) => {
        let turnId = w.begin(lateRun(w));
        for (let tries = 0; tries < 2; tries += 1) {
          w.fail(turnId);
          turnId = w.begin(w.again(w.messageOf(turnId), WORDS));
        }
        w.end(turnId);
      },
      { ...KEPT, task: "done" },
    ],
    [
      "late, never given to its program, tried again and still waiting",
      (w) => {
        const turnId = w.begin(lateRun(w));
        w.fail(turnId);
        w.again(w.messageOf(turnId), WORDS);
      },
      { ...NEVER, task: "failed", queued: 0 },
    ],
    [
      "late, given to its program, which failed, tried again and still waiting",
      (w) => {
        const turnId = w.hand(w.begin(lateRun(w)));
        w.fail(turnId);
        w.again(w.messageOf(turnId), WORDS);
      },
      { ...KEPT, task: "failed", queued: 0 },
    ],
    [
      "late, its run begun but not given it as the engine ended",
      (w) => w.cut(w.begin(lateRun(w))),
      { ...GONE, task: "stopped", queued: 0, running: 0 },
    ],
    [
      "late, tried again, that run begun but not given it as the engine ended",
      (w) => {
        const turnId = w.begin(lateRun(w));
        w.fail(turnId);
        w.cut(w.begin(w.again(w.messageOf(turnId), WORDS)));
      },
      { ...NEVER, task: "failed", queued: 0, running: 0 },
    ],
    [
      "late, sent again at the limit's reset, that run begun but not given it as the engine ended",
      (w) => {
        const turnId = limited(w, false);
        w.run("message.at-reset", { taskId: w.taskId, turnId }, OWNERS);
        const sent = w.at(RESET).run("message.at-reset.send", { turnId });
        w.cut(w.begin(startedBy(sent.events)));
      },
      { ...NEVER, task: "failed", queued: 0, running: 0 },
    ],
    [
      "late, its failed run's own retry begun but not given it as the engine ended",
      (w) => {
        const turnId = limited(w, false);
        w.run("turn.retry.schedule", { turnId });
        const { events } = w.run("turn.retry", { turnId });
        const retry = events.find(({ kind }) => kind === "turn.retry.queued")!;
        w.cut(w.begin(String(retry.payload.retryTurnId)));
      },
      { ...NEVER, task: "stopped", queued: 0, running: 0 },
    ],
    [
      "late, taken back while its run waited",
      (w) => w.run("queued.cancel", { messageId: w.messageOf(lateRun(w)) }),
      { status: "open", answer_json: null, said: [], queued: 0 },
    ],
    [
      "late, failed, answered with a reply, and deleted since",
      (w) => {
        const turnId = w.begin(lateRun(w));
        const first = w.messageOf(turnId);
        w.fail(turnId);
        w.end(w.turn(REPLY, { replyTo: first }));
        w.run("message.delete", { messageId: first });
      },
      { status: "open", answer_json: null, said: [], queued: 0 },
    ],
    [
      "late, tried again, and the first message deleted, so the question is open without an answer",
      (w) => {
        const turnId = lateRun(w);
        const first = w.messageOf(turnId);
        w.fail(w.begin(turnId));
        w.end(w.begin(w.again(first, WORDS)));
        w.run("message.delete", { messageId: first });
      },
      { status: "open", answer_json: null, said: [], queued: 0 },
    ],
    [
      "late, sent again at the limit's reset, and once more from that",
      (w) => {
        let turnId = w.begin(lateRun(w));
        for (let tries = 0; tries < 2; tries += 1) {
          const resets = RESET + tries * 10_000;
          w.limited(turnId, resets);
          w.run("message.at-reset", { taskId: w.taskId, turnId }, OWNERS);
          turnId = w.begin(startedBy(w.at(resets).run("message.at-reset.send", { turnId }).events));
        }
        w.end(turnId);
      },
      { ...KEPT, task: "done" },
    ],
    [
      "late, never given to its program, waiting for the limit's reset",
      (w) => {
        const turnId = limited(w, false);
        w.run("message.at-reset", { taskId: w.taskId, turnId }, OWNERS);
      },
      { ...NEVER, task: "failed", retries: ["cancelled"] },
    ],
    [
      "late, given to its program, waiting for the limit's reset",
      (w) => {
        const turnId = limited(w, true);
        w.run("message.at-reset", { taskId: w.taskId, turnId }, OWNERS);
      },
      { ...KEPT, task: "failed", retries: ["cancelled"] },
    ],
    [
      "late, never given to its program, its failed run queued again",
      (w) => {
        const turnId = limited(w, false);
        w.run("turn.retry.schedule", { turnId });
        w.run("turn.retry", { turnId });
      },
      { ...NEVER, task: "failed", queued: 0, retries: ["cancelled"] },
    ],
    [
      "read by another run of the bot's, whose tool call names the chat",
      (w) => {
        w.end(w.begin(lateRun(w)));
        const turnId = w.turn("What did I say?");
        const call = { turnId, itemId: "r", kind: "tool_call", title: "read_task" };
        for (const status of ["running", "completed"])
          w.run("turn.item", {
            ...{ ...call, engineTool: "read_task", status, input: { task: w.taskId } },
            detail: "Shed",
          });
        w.end(turnId);
      },
      { ...KEPT, task: "done" },
    ],
  ])("#6447: %s", async (_, write, then) => {
    const home = older(write, ["q"]);
    expect(places(home, LATE)).not.toEqual([]);
    const saved = join(tempDir("at-mark-"), "copy.sqlite");
    await updated(home, undefined, 0, () => cpSync(join(home, copies(home)[0]!), saved));
    expect(places(home, LATE)).toEqual([]);
    expect(holding(home, LATE)).toEqual([]);
    expect(stateOf(home, "q")).toMatchObject(then);
    // Nothing of it is left for the start after that, one that has to do the last step again too.
    const db = opened(home);
    const toClose = "SELECT * FROM meta WHERE key = 'earlier-answers-to-close'";
    expect(db.prepare(toClose).all()).toEqual([]);
    db.prepare("ATTACH ? AS copy").run(saved);
    db.exec(`INSERT INTO meta ${toClose.replace("meta", "copy.meta")}`);
    expect(db.prepare(toClose).all()).toHaveLength(1);
    db.close();
    await updated(home, undefined, 5000);
    expect(stateOf(home, "q")).toMatchObject(then);
  });

  it("#6447: another question in the same words that isn't secret keeps its answers, waiting or arrived, and a bot its own words", async () => {
    const plain = `Answer to "Which word?": ${PLAIN}`;
    const other = "stand-in-delta-anchor-552";
    const bots = 'Answer to "Which word?": I would say lantern.';
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        for (const id of ["q", "arrived", "waits"]) w.ask(first, id);
        w.run("turn.message", { turnId: first, messageId: "bots", text: bots, whole: true });
        w.end(first, "stopped");
        const arrived = w.begin(w.late(first, "arrived", PLAIN));
        w.fail(arrived);
        w.end(w.begin(w.again(w.messageOf(arrived), plain)));
        w.end(w.turn(REPLY, { replyTo: w.messageOf(arrived) }));
        w.end(w.begin(w.late(first, "q", LATE)));
        w.late(first, "waits", other);
      },
      ["q"],
    );
    const before = opened(home);
    const had = all(before);
    clearEarlierAnswers(before, recordOf(home));
    const rows = all(before);
    before.close();
    const changed = (table: string) =>
      had[table]!.filter((row, at) => JSON.stringify(row) !== JSON.stringify(rows[table]![at]));
    for (const table of ["messages", "events", "requests", "effects"])
      for (const row of changed(table)) expect(JSON.stringify(row), table).toContain(LATE);
    expect(changed("messages")).toHaveLength(1);
    await updated(home);
    expect(places(home, LATE)).toEqual([]);
    expect(stateOf(home, "q")).toMatchObject({ ...KEPT, said: expect.anything() });
    const db = opened(home);
    for (const [id, text] of [
      ["arrived", PLAIN],
      ["waits", other],
    ] as const)
      expect(requestIn(db, id)).toMatchObject({
        ...{ status: "answered", answer_json: JSON.stringify({ text }), delivery: undefined },
      });
    const texts = db.prepare("SELECT text FROM messages").all();
    expect(texts.filter(({ text }) => text === plain)).toHaveLength(2);
    expect(texts.map(({ text }) => text)).toEqual(
      expect.arrayContaining([bots, `Answer to "Which word?": ${other}`]),
    );
  });

  it.each<[string, (w: Writer, ordinary: string) => void]>([
    [
      "sent again by its link, the first one deleted",
      (w, ordinary) => {
        const again = w.again(ordinary, `Answer to "Which word?": ${PLAIN}`);
        w.run("message.delete", { messageId: ordinary });
        w.end(w.begin(again));
      },
    ],
    [
      "sent again without a link, by its exact words",
      (w) => w.end(w.turn(`Answer to "Which word?": ${PLAIN}`)),
    ],
  ])(
    "#6447: beside a secret answer to the same words, an ordinary one stays, %s",
    async (_, send) => {
      const home = older(
        (w) => {
          const first = w.turn("Open the shed.");
          for (const id of ["q", "plain"]) w.ask(first, id);
          w.end(first, "stopped");
          w.end(w.begin(w.late(first, "q", LATE)));
          const ordinary = w.begin(w.late(first, "plain", PLAIN));
          const messageId = w.messageOf(ordinary);
          w.fail(ordinary);
          send(w, messageId);
        },
        ["q"],
      );
      const count = (db: DatabaseSync) =>
        db.prepare("SELECT id FROM messages WHERE text LIKE '%' || ?").all(PLAIN);
      const before = opened(home);
      const had = count(before);
      before.close();
      expect(had.length).toBeGreaterThan(0);
      await updated(home);
      expect(places(home, LATE)).toEqual([]);
      expect(count(opened(home))).toEqual(had);
    },
  );

  /** The person's own words, which begin as an answer to the private question does. */
  const OWN = 'Answer to "Which word?": green is our new label';
  it.each([
    ["as an app gives a message", newSendId()],
    ["that is random alone", randomUUID()],
    ["as the engine gives what it sends itself", `effect:${randomUUID()}`],
  ])(
    "#8445: a person's own message that begins as an answer to a private question stays, with what repeats its words, under an id %s",
    (_, id) => {
      const home = older(
        (w) => {
          const { taskId } = w;
          const first = w.hand(w.turn("Open the shed."));
          w.ask(first, "q");
          w.end(first, "stopped");
          // As a chat a routine began: named by the first words its person writes in it.
          w.beside.exec("UPDATE tasks SET title = '', title_source = NULL, title_person = NULL");
          const sent = w.run("message.send", { taskId, text: OWN }, OWNERS, id);
          const own = w.begin(startedBy(sent.events));
          w.run("turn.message", { turnId: own, messageId: "reply", text: "Done.", whole: true });
          w.end(own);
          w.end(w.turn(REPLY, { replyTo: w.messageOf(own) }));
          w.run("task.branch", { taskId, messageId: "reply" }, OWNERS);
          w.end(w.begin(w.late(first, "q", LATE)));
        },
        ["q"],
        { schema: EARLIER_ANSWERS_MIGRATION - 1 },
      );
      // Without the quotation marks, which JSON writes otherwise.
      const had = places(home, "green is our new label").filter((place) =>
        /^(messages|tasks)\./.test(place),
      );
      expect(had.sort()).toEqual([
        // In its chat, in the task started from its reply, and in that one's first line.
        ...["messages.line_json", "messages.reply_json"],
        ...["messages.text", "messages.text", "messages.text", "tasks.title"],
      ]);
      const db = opened(home);
      clearEarlierAnswers(db, recordOf(home));
      db.close();
      expect(places(home, LATE)).toEqual([]);
      const has = places(home, "green is our new label").filter((place) =>
        /^(messages|tasks)\./.test(place),
      );
      expect(has.sort()).toEqual(had);
    },
  );

  it("#8445: a person's own message that begins as an answer to a private question and still waits keeps its run", () => {
    let own = "";
    const home = older(
      (w) => {
        w.end(w.begin(lateRun(w)));
        const sent = w.run("message.send", { taskId: w.taskId, text: OWN }, OWNERS, newSendId());
        own = w.messageOf(startedBy(sent.events));
      },
      ["q"],
    );
    const db = opened(home);
    clearEarlierAnswers(db, recordOf(home));
    expect(db.prepare("SELECT text FROM messages WHERE id = ?").get(own)).toEqual({ text: OWN });
    const { value } = db
      .prepare("SELECT value FROM meta WHERE key = 'earlier-answers-to-close'")
      .get()!;
    const closes = (JSON.parse(String(value)) as [string, unknown][]).map(([id]) => id);
    expect(closes).toHaveLength(1);
    expect(closes).not.toContain(own);
  });

  it("#8445: a person's own message that begins as an answer to a private question stays where they tried it again", async () => {
    const home = older(
      (w) => {
        w.end(w.begin(lateRun(w)));
        const own = w.hand(w.turn(OWN));
        w.fail(own);
        w.end(w.begin(w.again(w.messageOf(own), OWN)));
      },
      ["q"],
    );
    await updated(home);
    expect(places(home, LATE)).toEqual([]);
    const texts = opened(home).prepare("SELECT id FROM messages WHERE text = ?").all(OWN);
    expect(texts).toHaveLength(2);
  });

  it.each([
    ["says Answered where its id ends in a count", "40008000000000000001", true],
    ["says Answered where its id is no random one", "00000000000012345678", true],
    ["stays where its id could be a random one", "40008000000012345678", false],
  ])(
    "#8445: an answer sent again in other words, the first one long gone, %s",
    async (_, end, goes) => {
      const other = `Answer to "Which word?": ${LATE}, please`;
      const id = `message-send:${"0".repeat(12)}${end}`;
      const home = older(
        (w) => {
          const turnId = w.begin(lateRun(w));
          const first = w.messageOf(turnId);
          w.fail(turnId);
          const sent = w.run("message.send", { taskId: w.taskId, text: other }, OWNERS, id);
          w.end(w.begin(startedBy(sent.events)));
          w.run("message.delete", { messageId: first });
          // Past the day they are kept.
          w.beside.exec("DELETE FROM events");
        },
        ["q"],
      );
      expect(places(home, LATE)).toContain("messages.text");
      await updated(home);
      const db = opened(home);
      const texts = db.prepare("SELECT text FROM messages WHERE role = 'person'").all();
      expect(texts.map(({ text }) => text)).toEqual(["Open the shed.", goes ? ANSWERED : other]);
    },
  );

  it("#8445: another bot's message that begins as an answer to a private question stays", async () => {
    const home = older(
      (w) => {
        w.end(w.begin(lateRun(w)));
        const turnId = w.turn(OWN);
        w.end(turnId);
        // As the engine keeps one bot's message to another: in the person's place, sent by no app.
        w.beside
          .prepare(
            "UPDATE messages SET from_bot = ?, by_client = 0, command_id = NULL WHERE id = ?",
          )
          .run("bot-2", w.messageOf(turnId));
      },
      ["q"],
    );
    await updated(home);
    expect(places(home, LATE)).toEqual([]);
    const db = opened(home);
    expect(db.prepare("SELECT text FROM messages WHERE from_bot = 'bot-2'").all()).toEqual([
      { text: OWN },
    ]);
  });

  it("#8445: an ordinary answer in the very words of a private one to the same question stays, sent again too", async () => {
    const words = `Answer to "Which word?": ${LATE}`;
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        for (const id of ["q", "plain"]) w.ask(first, id);
        w.end(first, "stopped");
        w.end(w.begin(w.late(first, "q", LATE)));
        const plain = w.hand(w.begin(w.late(first, "plain", LATE)));
        w.fail(plain);
        w.end(w.turn(words));
      },
      ["q"],
    );
    await updated(home);
    const texts = opened(home).prepare("SELECT text FROM messages WHERE role = 'person'").all();
    expect(texts.map(({ text }) => text)).toEqual(["Open the shed.", ANSWERED, words, words]);
  });

  it("#8445: a chat keeps a name that an ordinary answer and a private one to the same long question both give", async () => {
    const prompt = "Which of the words on the list by the door did you mean to use for the shed?";
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        for (const id of ["q", "plain"]) w.ask(first, id);
        w.end(first, "stopped");
        w.beside.prepare("UPDATE requests SET prompt = ?").run(prompt);
        w.beside.exec("UPDATE tasks SET title = '', title_source = NULL, title_person = NULL");
        w.end(w.begin(w.late(first, "plain", PLAIN)));
        w.end(w.begin(w.late(first, "q", LATE)));
      },
      ["q"],
    );
    const title = () => {
      const db = opened(home);
      const found = db.prepare("SELECT title, title_source FROM tasks").get();
      clearEarlierAnswers(db, recordOf(home));
      expect(db.prepare("SELECT title, title_source FROM tasks").get()).toEqual(found);
      db.close();
      return found;
    };
    expect(title()).toEqual({
      title: expect.stringMatching(/^Answer to "Which of the words .*…$/),
      title_source: "first-message",
    });
    expect(places(home, LATE)).toEqual([]);
  });

  it("#6447: a chat elsewhere named after an ordinary answer to the same words keeps its name where it was read", async () => {
    const name = `Answer to "Which word?": ${PLAIN}`;
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        w.ask(first, "q");
        w.end(first, "stopped");
        w.end(w.begin(w.late(first, "q", LATE)));
        const made = w.run("task.create", { botId: "bot-1", title: name }, OWNERS);
        const reads = w.turn("Read that one.");
        const call = { turnId: reads, itemId: "r", kind: "tool_call", title: "read_task" };
        w.run("turn.item", {
          ...{ ...call, engineTool: "read_task", engineTitle: name, status: "completed" },
          input: { task_id: String(made.events[0]!.taskId) },
        });
        w.end(reads);
      },
      ["q"],
    );
    await updated(home);
    const db = opened(home);
    expect(db.prepare("SELECT engine_title FROM items").get()).toEqual({ engine_title: name });
    expect(db.prepare("SELECT title FROM tasks WHERE title = ?").all(name)).toHaveLength(1);
  });

  it("#6447: a chat named after such an answer has no name again, where it is linked and was read too, and one a person or the agent named keeps its name", async () => {
    const name = `Answer to "Which word?": ${LATE}`;
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        w.ask(first, "q");
        w.end(first, "stopped");
        // A chat a routine or another bot began has no name before its person writes in it.
        w.beside.exec("UPDATE tasks SET title = '', title_source = NULL, title_person = NULL");
        w.end(w.begin(w.late(first, "q", LATE)));
        const made = w.run("task.create", { botId: "bot-1", title: "Next" }, OWNERS);
        const taskId = String(made.events[0]!.taskId);
        const sent = w.run("message.send", { taskId, text: "See.", links: [w.taskId] }, OWNERS);
        const reads = w.begin(startedBy(sent.events));
        const call = { turnId: reads, itemId: "r", kind: "tool_call", title: "read_task" };
        w.run("turn.item", {
          ...{ ...call, engineTool: "read_task", engineTitle: name, status: "completed" },
          input: { task_id: w.taskId },
        });
        w.end(reads);
      },
      ["q"],
      {
        setUp: (db) => {
          const names = db.prepare("SELECT title FROM tasks ORDER BY rowid").all();
          expect(names.map(({ title }) => title)).toEqual([name, "Next"]);
        },
      },
    );
    const other = join(tempDir("named-"), "home");
    cpSync(home, other, { recursive: true });
    await updated(home);
    expect(places(home, LATE)).toEqual([]);
    const db = opened(home);
    const rows = db.prepare(
      "SELECT title, title_source, title_person FROM tasks ORDER BY rowid LIMIT 2",
    );
    expect(rows.all()).toEqual([
      { title: "", title_source: null, title_person: null },
      expect.objectContaining({ title: "Next", title_source: "person" }),
    ]);
    const link = db.prepare("SELECT links_json FROM messages WHERE links_json IS NOT NULL").get()!;
    expect(JSON.parse(String(link.links_json))).toEqual([
      expect.objectContaining({ name: "New task" }),
    ]);
    expect(db.prepare("SELECT engine_title FROM items").get()).toEqual({
      engine_title: "New task",
    });
    // With its events past their time, the chat has it still.
    const pruned = join(tempDir("pruned-"), "home");
    cpSync(other, pruned, { recursive: true });
    const old = opened(pruned);
    old.exec("DELETE FROM events");
    old.close();
    await updated(pruned);
    expect(places(pruned, LATE)).toEqual([]);
    // Named again since, by a person or by the agent: only what the engine cut from it goes.
    const named = opened(other);
    named.exec("UPDATE tasks SET title = 'The key', title_source = 'agent' WHERE rowid = 1");
    named.close();
    await updated(other);
    expect(places(other, LATE)).toEqual([]);
    expect(opened(other).prepare("SELECT title, title_source FROM tasks").get()).toEqual({
      title: "The key",
      title_source: "agent",
    });
  });

  it.each([
    ["with its events", false],
    ["with its events past their time", true],
  ])(
    "#6447: a task started from a reply of such a chat says Answered too, and one started from that, %s",
    async (_, pruned) => {
      const plain = `Answer to "Which word?": ${PLAIN}`;
      const home = older(
        (w) => {
          const first = w.hand(w.turn("Open the shed."));
          for (const id of ["live", "late", "plain"]) w.ask(first, id);
          w.answer(first, "live", LIVE);
          w.end(first, "stopped");
          // As a chat a routine began: named by the first words its person writes in it.
          w.beside.exec("UPDATE tasks SET title = '', title_source = NULL, title_person = NULL");
          w.end(w.begin(w.late(first, "late", LATE)));
          const last = w.begin(w.late(first, "plain", PLAIN));
          w.run("turn.message", { turnId: last, messageId: "reply", text: "Done.", whole: true });
          w.end(last);
          const started = w.run("task.branch", { taskId: w.taskId, messageId: "reply" }, OWNERS);
          const copy = started.events.findLast(({ payload }) => payload.role === "bot")!;
          const { messageId } = copy.payload;
          w.run("task.branch", { taskId: copy.taskId, messageId }, OWNERS);
          if (pruned) w.beside.exec("DELETE FROM events");
        },
        ["live", "late"],
        { schema: EARLIER_ANSWERS_MIGRATION - 1 },
      );
      const texts = (role: string) => {
        const db = opened(home);
        const of = db.prepare("SELECT text FROM messages WHERE task_id = ? AND role = ?");
        // Without the main chat the engine gives the bot as it starts.
        const chats = db.prepare("SELECT id FROM tasks WHERE main = 0 ORDER BY rowid").all();
        const found = chats.map(({ id }) => of.all(id!, role).map(({ text }) => text));
        db.close();
        return found;
      };
      const late = `Answer to "Which word?": ${LATE}`;
      expect(texts("person")).toEqual(
        Array.from({ length: 3 }, () => ["Open the shed.", LIVE, late, plain]),
      );
      expect(texts("system")[1]).toEqual([`Started from “${late}”`]);
      await updated(home);
      for (const words of [LIVE, LATE]) expect(places(home, words)).toEqual([]);
      expect(texts("person")).toEqual(
        Array.from({ length: 3 }, () => ["Open the shed.", ANSWERED, ANSWERED, plain]),
      );
      expect(texts("system")[1]).toEqual(["Started from “New task”"]);
    },
  );

  it("#6447: what the bot says after a reply to such an answer, written while it worked, has none of its words", async () => {
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        w.ask(first, "live");
        const replyTo = w.answer(first, "live", LIVE);
        w.end(first);
        const { taskId } = w;
        const turnId = startedBy(w.run("message.send", { taskId, text: "Go on." }, OWNERS).events);
        w.run("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
        w.hand(turnId);
        const { events } = w.run("message.send", { taskId, text: REPLY, replyTo }, OWNERS);
        const after = events[0]!.payload.messageId;
        const messageId = randomUUID();
        for (const text of ["It", "It is", "It is open."])
          w.run("turn.message", { turnId, messageId, text, after, whole: text.endsWith(".") });
        w.end(turnId);
      },
      ["live"],
      { schema: EARLIER_ANSWERS_MIGRATION - 1 },
    );
    const pieces = () => {
      const db = opened(home);
      const rows = db.prepare("SELECT payload_json FROM events WHERE kind = 'bot.message'").all();
      db.close();
      return rows.map(({ payload_json }) => JSON.parse(String(payload_json)) as Row);
    };
    const said = (thread: string) =>
      ["It", "It is", "It is open."].map((text) => ({ text, thread: { text: thread } }));
    expect(pieces()).toMatchObject(said(LIVE));
    const steps: string[] = [];
    removalSeam.after = (step) => void steps.push(step);
    await updated(home);
    expect(places(home, LIVE)).toEqual([]);
    expect(holding(home, LIVE)).toEqual([]);
    expect(pieces()).toMatchObject(said(ANSWERED));
    // The look at the file found none left, so it wasn't written anew.
    expect(steps).toEqual(["changed", "removed", "folded", "cleared", "copied"]);
  });

  it("#6447: an answer its program may have had stays closed and says so", async () => {
    const home = older(
      (w) => {
        const turnId = w.turn("Open the shed.");
        w.ask(turnId, "q");
        w.give(turnId, "q", LATE);
      },
      ["q"],
      {
        setUp: (db) =>
          db.exec("UPDATE effects SET attempt_count = 1 WHERE kind = 'request.respond'"),
      },
    );
    await updated(home);
    expect(places(home, LATE)).toEqual([]);
    expect(stateOf(home, "q")).toMatchObject({ status: "answered", delivery: "unsure" });
  });

  it("#6447: one cut off as its program was given it leaves something to read there, and says so again at the next look", () => {
    const home = older(
      (w) => {
        const turnId = w.turn("Open the shed.");
        w.ask(turnId, "q");
        w.give(turnId, "q", LATE);
      },
      ["q"],
      {
        setUp: (db) =>
          db.exec(
            "UPDATE effects SET status = 'running', attempt_count = 1 WHERE kind = 'request.respond'",
          ),
      },
    );
    const db = opened(home);
    clearEarlierAnswers(db, recordOf(home));
    expect(holding(home, LATE)).toEqual([]);
    const left = { status: "answered", answer_json: JSON.stringify({ text: ANSWERED }) };
    expect(requestIn(db, "q")).toMatchObject({ ...left, delivery: "sending" });
    expect(clearEarlierAnswers(db, recordOf(home))).toBe(0);
    // A start in between has done with it.
    db.exec("UPDATE effects SET status = 'cancelled', payload_json = '{}'");
    clearEarlierAnswers(db, recordOf(home));
    expect(requestIn(db, "q")).toMatchObject({ ...left, delivery: "unsure" });
  });

  it("#6447: what else waits behind such an answer stays, with its run", async () => {
    const home = older(
      (w) => {
        const first = w.turn("Open the shed.");
        w.ask(first, "q");
        w.end(first, "stopped");
        w.turn("Something else.");
        w.late(first, "q", LATE);
        w.run("message.send", { taskId: w.taskId, text: "And this after.", mode: "queue" }, OWNERS);
      },
      ["q"],
    );
    await updated(home);
    expect(stateOf(home, "q")).toMatchObject(GONE);
    const db = opened(home);
    const runs = db
      .prepare("SELECT text FROM turns JOIN messages ON messages.id = message_id ORDER BY ordinal")
      .all();
    expect(runs.map(({ text }) => text)).toEqual([
      "Open the shed.",
      "Something else.",
      "And this after.",
    ]);
  });
});

describe("a task started from a reply of such a chat", { timeout: 60_000 }, () => {
  const WORDS = `Answer to "Which word?": ${LATE}`;
  const schema = EARLIER_ANSWERS_MIGRATION - 1;
  /** What the person writes in `taskId`, answered: the id of the reply. */
  const talk = (w: Writer, taskId: string, text: string, more: Row = {}) => {
    return replied(w, begun(w, taskId, text, more), `About: ${text.length}`);
  };
  /** The run of what the person writes in `taskId`. */
  const begun = (w: Writer, taskId: string, text: string, more: Row = {}) =>
    w.begin(startedBy(w.run("message.send", { taskId, text, ...more }, OWNERS).events));
  const replied = (w: Writer, turnId: string, text: string) => {
    const messageId = randomUUID();
    w.run("turn.message", { turnId, messageId, text, whole: true });
    w.end(turnId);
    return messageId;
  };
  /** A chat with two private answers, one its run took and one after it: the id of its last reply. */
  const asked = (w: Writer) => {
    const first = w.hand(w.turn("Open the shed."));
    for (const id of ["live", "late"]) w.ask(first, id);
    w.answer(first, "live", LIVE);
    w.end(first, "stopped");
    return replied(w, w.begin(w.late(first, "late", LATE)), "The shed is open.");
  };
  /** "Open the shed.", a private "yes" that its run took, and "Done.": the id of that reply. */
  const privately = (w: Writer, more: Row = {}) => {
    const turnId = w.hand(w.turn("Open the shed.", more));
    w.ask(turnId, "live");
    w.answer(turnId, "live", "yes");
    const messageId = randomUUID();
    w.run("turn.message", { turnId, messageId, text: "Done.", whole: true });
    w.run("turn.end", { turnId, status: "finished" });
    return messageId;
  };
  const newChat = (w: Writer, title: string) =>
    String(w.run("task.create", { botId: "bot-1", title }, OWNERS).events[0]!.taskId);
  /** A task started from the reply `messageId` of `taskId`: its id, and that reply's there. */
  const startFrom = (w: Writer, taskId: string, messageId: string) => {
    const { events } = w.run("task.branch", { taskId, messageId }, OWNERS);
    const copy = events.findLast(({ payload }) => payload.role === "bot")!;
    return { taskId: String(copy.taskId), reply: String(copy.payload.messageId) };
  };
  /** The person's own words in `taskId`, in order. */
  const textsIn = (home: string, taskId: string) => {
    const db = opened(home);
    const rows = db
      .prepare("SELECT text FROM messages WHERE task_id = ? AND role = 'person' ORDER BY ordinal")
      .all(taskId);
    db.close();
    return rows.map(({ text }) => text);
  };

  it.each([1, 2])(
    "#6447: one started by way of %i deleted since loses two answers in a row, and so does one started from it, but not what was written there after",
    async (between) => {
      const made: string[] = [];
      const home = older(
        (w) => {
          let from: ReturnType<typeof startFrom> = { taskId: w.taskId, reply: asked(w) };
          for (let at = 0; at < between + 2; at += 1) {
            from = startFrom(w, from.taskId, from.reply);
            made.push(from.taskId);
          }
          talk(w, made[between]!, LIVE);
          for (const taskId of made.slice(0, between)) w.run("task.delete", { taskId }, OWNERS);
        },
        ["live", "late"],
        { schema },
      );
      const [copy, next] = made.slice(between) as [string, string];
      expect(textsIn(home, copy)).toEqual(["Open the shed.", LIVE, WORDS, LIVE]);
      await updated(home);
      expect(textsIn(home, copy)).toEqual(["Open the shed.", ANSWERED, ANSWERED, LIVE]);
      expect(textsIn(home, next)).toEqual(["Open the shed.", ANSWERED, ANSWERED]);
      expect(places(home, LATE)).toEqual([]);
    },
  );

  it.each([
    ["other messages beside it", "Open the gate.", "It is locked.", true],
    ["the same reply after it and another message before", "Open the gate.", "Done.", true],
    ["another reply after it and the same message before", "Open the shed.", "It is locked.", true],
    [
      "the same messages beside it, by way of a chat that was no copy",
      "Open the shed.",
      "Done.",
      false,
    ],
  ])(
    "#6447: one started by way of a chat deleted since keeps an ordinary answer in the words of another chat's private one, with %s",
    async (_, before, after, copied) => {
      let from = "";
      let copy = "";
      const home = older(
        (w) => {
          from = w.taskId;
          privately(w);
          const other = newChat(w, "Gate");
          w.end(w.hand(begun(w, other, before)), "stopped");
          let gone: ReturnType<typeof startFrom> = {
            taskId: other,
            reply: replied(w, begun(w, other, "yes"), after),
          };
          if (copied) gone = startFrom(w, gone.taskId, gone.reply);
          copy = startFrom(w, gone.taskId, gone.reply).taskId;
          w.run("task.delete", { taskId: gone.taskId }, OWNERS);
        },
        ["live"],
        { schema },
      );
      await updated(home);
      expect(textsIn(home, from)).toEqual(["Open the shed.", ANSWERED]);
      expect(textsIn(home, copy)).toEqual([before, "yes"]);
    },
  );

  /** A task started by way of `gone`, one that is deleted then. */
  const byWayOf = (w: Writer, gone: { taskId: string; reply: string }) => {
    const { taskId } = startFrom(w, gone.taskId, gone.reply);
    w.run("task.delete", { taskId: gone.taskId }, OWNERS);
    return taskId;
  };
  it.each<[string, (w: Writer) => string, unknown[], unknown[]]>([
    [
      "the same word elsewhere in the chat of the private one",
      (w) => {
        privately(w);
        w.end(w.hand(w.turn("Go on.")), "stopped");
        return byWayOf(w, startFrom(w, w.taskId, replied(w, w.turn("yes"), "Painted.")));
      },
      ["Open the shed.", "yes", "Go on.", "yes"],
      ["Open the shed.", ANSWERED, "Go on.", "yes"],
    ],
    [
      "one copied before the private question was asked",
      (w) => {
        w.end(w.hand(w.turn("Open the shed.")), "stopped");
        const copy = byWayOf(w, startFrom(w, w.taskId, replied(w, w.turn("yes"), "Done.")));
        privately(w);
        return copy;
      },
      ["Open the shed.", "yes"],
      ["Open the shed.", "yes"],
    ],
    [
      "one written in the deleted chat, which had copied a file",
      (w) => {
        const file = { name: "shed.png", type: "image/png", size: 1, hash: "a".repeat(64) };
        const [id] = w.run("file.put", { taskId: w.taskId, ...file }, OWNERS).made;
        const gone = startFrom(w, w.taskId, privately(w, { files: [id] }));
        return byWayOf(w, { ...gone, reply: talk(w, gone.taskId, "yes") });
      },
      ["Open the shed.", "yes", "yes"],
      ["Open the shed.", ANSWERED, "yes"],
    ],
    [
      "one written in the deleted chat, with earlier messages left out",
      (w) => {
        // A copy has at most 198 messages, so each of the two begins further on than the one before.
        for (let at = 0; at < 98; at += 1) talk(w, w.taskId, `More ${at}.`);
        const gone = startFrom(w, w.taskId, privately(w));
        return byWayOf(w, { ...gone, reply: talk(w, gone.taskId, "yes") });
      },
      ["Open the shed.", "yes", "yes"],
      ["Open the shed.", ANSWERED, "yes"],
    ],
    [
      "one that its copy begins with, as the first chat does",
      (w) => {
        privately(w);
        const other = newChat(w, "Gate");
        const reply = replied(w, begun(w, other, "yes"), "Done.");
        return byWayOf(w, startFrom(w, other, reply));
      },
      ["yes"],
      ["yes"],
    ],
  ])(
    "#6447: one started by way of a chat deleted since loses only the private answer itself, not %s",
    async (_, write, before, after) => {
      let copy = "";
      const home = older((w) => (copy = write(w)), ["live"], { schema });
      const last = () => textsIn(home, copy).slice(-before.length);
      expect(last()).toEqual(before);
      await updated(home);
      expect(last()).toEqual(after);
    },
  );

  it("#6447: one started by way of a chat deleted since loses an answer beside a message whose quote was copied as words", async () => {
    let copy = "";
    const home = older(
      (w) => {
        const first = w.hand(w.turn("Open the shed."));
        const messageId = randomUUID();
        // A run that was stopped is not copied, so what quotes it takes the passage along.
        w.run("turn.message", { turnId: first, messageId, text: "It is blue.", whole: true });
        w.ask(first, "live");
        w.answer(first, "live", LIVE);
        w.end(first, "stopped");
        const quotes = [{ messageId, at: 0, text: "It is blue", comment: "This one" }];
        const gone = startFrom(w, w.taskId, talk(w, w.taskId, "Paint it.", { quotes }));
        copy = startFrom(w, gone.taskId, gone.reply).taskId;
        w.run("task.delete", { taskId: gone.taskId }, OWNERS);
      },
      ["live"],
      { schema },
    );
    const quoting = expect.stringMatching(/^> Quoting .*\n> It is blue\n\nThis one\n\nPaint it\.$/);
    expect(textsIn(home, copy)).toEqual(["Open the shed.", LIVE, quoting]);
    await updated(home);
    expect(textsIn(home, copy)).toEqual(["Open the shed.", ANSWERED, quoting]);
    expect(places(home, LIVE)).toEqual([]);
  });

  it("#6447: one started by way of a chat deleted since loses an answer that its copy begins with", async () => {
    let copy = "";
    const home = older(
      (w) => {
        const first = w.hand(w.turn("Open the shed."));
        w.ask(first, "live");
        w.answer(first, "live", LIVE);
        w.end(first, "stopped");
        w.end(w.hand(w.turn("Go on.")), "stopped");
        // A copy has at most 198 messages: the answer, the one above and two for each of these.
        let reply = "";
        for (let at = 0; at < 98; at += 1) reply = talk(w, w.taskId, `More ${at}.`);
        const gone = startFrom(w, w.taskId, reply);
        copy = startFrom(w, gone.taskId, gone.reply).taskId;
        w.run("task.delete", { taskId: gone.taskId }, OWNERS);
      },
      ["live"],
      { schema },
    );
    expect(textsIn(home, copy).slice(0, 2)).toEqual([LIVE, "Go on."]);
    await updated(home);
    expect(textsIn(home, copy).slice(0, 2)).toEqual([ANSWERED, "Go on."]);
    expect(places(home, LIVE)).toEqual([]);
  });

  it("#6447: one whose first chat was deleted is left as it is, and the start goes on", async () => {
    let copy = "";
    const home = older(
      (w) => {
        copy = startFrom(w, w.taskId, asked(w)).taskId;
        w.run("task.delete", { taskId: w.taskId }, OWNERS);
      },
      ["live", "late"],
      { schema },
    );
    const before = textsIn(home, copy);
    expect(before).toEqual(["Open the shed.", LIVE, WORDS]);
    await updated(home);
    expect(textsIn(home, copy)).toEqual(before);
  });

  it("#6447: a copied message in the words of a private answer says Answered, and one stays in its own chat and where it was written after", async () => {
    let from = "";
    let copy = "";
    const home = older(
      (w) => {
        from = w.taskId;
        asked(w);
        copy = startFrom(w, from, talk(w, from, LIVE)).taskId;
        talk(w, copy, LIVE);
      },
      ["live", "late"],
      { schema },
    );
    await updated(home);
    expect(textsIn(home, from)).toEqual(["Open the shed.", ANSWERED, ANSWERED, LIVE]);
    expect(textsIn(home, copy)).toEqual(["Open the shed.", ANSWERED, ANSWERED, ANSWERED, LIVE]);
  });

  it("#6447: a reply there to the copied answer says none of its words, in its message and its event", async () => {
    let copy = "";
    const home = older(
      (w) => {
        copy = startFrom(w, w.taskId, asked(w)).taskId;
        for (const words of [LIVE, WORDS]) {
          const { id } = w.beside
            .prepare("SELECT id FROM messages WHERE task_id = ? AND text = ?")
            .get(copy, words)!;
          talk(w, copy, REPLY, { replyTo: id });
        }
      },
      ["live", "late"],
      { schema },
    );
    expect(places(home, LIVE)).toContain("messages.reply_json");
    await updated(home);
    for (const words of [LIVE, LATE]) expect(places(home, words)).toEqual([]);
    const db = opened(home);
    const replies = db
      .prepare("SELECT text, reply_json FROM messages WHERE reply_json IS NOT NULL")
      .all();
    expect(replies.map(({ text }) => text)).toEqual([REPLY, REPLY]);
    for (const { reply_json } of replies)
      expect(JSON.parse(String(reply_json))).toMatchObject({ text: ANSWERED });
  });

  it("#6447: one that has such an answer for its name has none again, and links to it say New task", async () => {
    let copy = "";
    const home = older(
      (w) => {
        const from = w.taskId;
        copy = startFrom(w, from, asked(w)).taskId;
        // The engine names no task from a copied message. A record that has such a name loses it.
        w.beside
          .prepare("UPDATE tasks SET title = ?, title_source = 'first-message' WHERE id = ?")
          .run(WORDS, copy);
        const other = String(
          w.run("task.create", { botId: "bot-1", title: "Next" }, OWNERS).events[0]!.taskId,
        );
        talk(w, other, "See.", { links: [copy] });
      },
      ["live", "late"],
      { schema },
    );
    await updated(home);
    for (const words of [LIVE, LATE]) expect(places(home, words)).toEqual([]);
    const db = opened(home);
    expect(db.prepare("SELECT title, title_source FROM tasks WHERE id = ?").get(copy)).toEqual({
      title: "",
      title_source: null,
    });
    const link = db.prepare("SELECT links_json FROM messages WHERE links_json IS NOT NULL").get()!;
    expect(JSON.parse(String(link.links_json))).toEqual([
      expect.objectContaining({ name: "New task" }),
    ]);
  });

  it("#6447: a chat that came with its bot, without its questions, is left as it is, and the start goes on", async () => {
    let came = "";
    const home = older(
      (w) => {
        asked(w);
        came = String(
          w.run("task.create", { botId: "bot-1", title: "From there" }, OWNERS).events[0]!.taskId,
        );
        talk(w, came, WORDS);
      },
      ["live", "late"],
      { schema },
    );
    await updated(home);
    expect(textsIn(home, came)).toEqual([WORDS]);
  });

  it("#6447: an app that had read all of such a task gets it whole again, and it says Answered", async () => {
    let copy = "";
    let through = 0;
    const home = older(
      (w) => {
        copy = startFrom(w, w.taskId, asked(w)).taskId;
      },
      ["live", "late"],
      {
        schema,
        setUp: (db) => {
          through = Number(db.prepare("SELECT MAX(sequence) AS n FROM events").get()!.n);
        },
      },
    );
    await updated(home, async (port) => {
      const me = await owner(port);
      me.send({ t: "follow", stream: "task", taskId: copy, after: through });
      for (;;) {
        const frame = await me.next();
        if (frame.t === "task.events") throw new Error("It was given only what is new.");
        if (frame.t !== "task.snapshot") continue;
        // An app leaves its older messages as they are only under a snapshot that says so.
        expect(frame.upToDate).toBeUndefined();
        const texts = (frame.messages as Frame[]).flatMap(({ role, text }) =>
          role === "person" ? [text] : [],
        );
        expect(texts).toEqual(["Open the shed.", ANSWERED, ANSWERED]);
        break;
      }
      for (const words of [LIVE, LATE]) expect(me.texts.join("")).not.toContain(words);
    });
  });
});

/** Ends the process of a start on `home` as `step` is done, or with the sql of migration `step` run. */
function killAt(home: string, step: string | number) {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
          const { DatabaseSync } = await import("node:sqlite");
          const [source, home, step] = process.argv.slice(1);
          const from = (file) => import(new URL(file, source));
          const stop = () => {
            if (process.platform === "win32") process.exit(77);
            process.kill(process.pid, "SIGKILL");
          };
          const { removalSeam } = await from("./earlier-answers.ts");
          removalSeam.after = (done) => { if (done === step) stop(); };
          const { MIGRATIONS } = await from("./schema.ts");
          const sql = MIGRATIONS.find(({ version }) => String(version) === step)?.sql;
          const { exec } = DatabaseSync.prototype;
          DatabaseSync.prototype.exec = function (text) {
            exec.call(this, text);
            if (text === sql) stop();
          };
          const { openForStart } = await from("./record-switch.ts");
          openForStart(home, { version: "2.0.0", now: 1 });
        `,
      new URL("../src/start.ts", import.meta.url).href,
      home,
      String(step),
    ],
    { timeout: 30_000 },
  );
  expect(child.signal ?? child.status, child.stderr.toString()).toBe(
    process.platform === "win32" ? 77 : "SIGKILL",
  );
}

describe("an update whose process ends in a step", { timeout: 60_000 }, () => {
  const from = EARLIER_ANSWERS_MIGRATION - 1;
  const steps = MIGRATIONS.filter(({ version }) => version > from).map(({ version }) => version);
  it.each<string | number>(["changed", "removed", "folded", "cleared", "copied", ...steps])(
    "#6447: at %s, leaves the record at the version before, and the next start brings it up whole",
    async (step) => {
      const home = older(
        (w) => {
          chat(w);
          w.run(
            "checkin.create",
            {
              ...{ botId: "bot-1", name: "Look", text: "Look at the shed.", target: "new-task" },
              schedule: { kind: "every", ms: 3_600_000, anchor: 1 },
            },
            OWNERS,
          );
        },
        ["live", "late"],
        {
          schema: from,
          setUp: (db) =>
            db.exec(
              `INSERT INTO check_in_runs (id, check_in_id, slot, fired_at, task_id, turn_id, status, reason)
               SELECT 'run-1', id, 10, 11, NULL, NULL, 'skipped-busy', 'It was busy.' FROM check_ins
               UNION ALL SELECT 'run-2', id, 20, 21, 'gone', 'gone', 'sent', NULL FROM check_ins`,
            ),
        },
      );
      const kept = () => {
        const db = opened(home);
        const { check_ins, check_in_runs, messages } = all(db);
        const schema = schemaOf(db);
        const broken = db.prepare("PRAGMA foreign_key_check").all();
        db.close();
        return { schema, broken, check_ins, check_in_runs, messages: messages!.length };
      };
      const before = kept();
      expect([before.check_ins, before.check_in_runs].map((rows) => rows!.length)).toEqual([1, 2]);
      killAt(home, step);
      expect(kept()).toEqual(before);
      await updated(home);
      expect(kept()).toMatchObject({ ...before, schema: SCHEMA_VERSION });
      for (const words of [LIVE, LATE]) expect(places(home, words)).toEqual([]);
    },
  );
});

/** A start at 131 that copied 128 and ended before opening to apps. */
function unfinished(secret = true) {
  const home = older(chat, secret ? ["live", "late"] : []);
  const path = recordOf(home);
  const db = new DatabaseSync(path);
  markOpened(db, SCHEMA);
  db.close();
  const { name, link } = copyRecord(home, 1);
  writeAttempt(home, {
    version: "1.0.0",
    from: SCHEMA,
    to: 131,
    failures: 1,
    copy: name,
    copyLink: link,
  });
  const next = new DatabaseSync(path);
  try {
    transaction(next, () => {
      for (const { version, sql } of MIGRATIONS) {
        if (version <= SCHEMA || version > 131) continue;
        next.exec(sql);
        writeMeta(next, "schema_version", version);
      }
    });
  } finally {
    next.close();
  }
  return { home, name, link };
}

function killStart(home: string, when: "closed" | "marked") {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
          const [source, home, ownerSecret, when] = process.argv.slice(1);
          const stop = () => {
            if (process.platform === "win32") process.exit(77);
            process.kill(process.pid, "SIGKILL");
          };
          if (when === "closed") {
            const { openForStart } = await import(new URL("./record-switch.ts", source));
            const start = openForStart(home, {version:"2.0.0", now:1});
            if (start.mode !== "closed") throw Error(start.mode);
            stop();
          }
          const { startEngine } = await import(source);
          await startEngine({
            home, ownerSecret, agents: new Map(), env: {}, version: "2.0.0", closedMs: 0,
            committed: stop,
          });
        `,
      new URL("../src/start.ts", import.meta.url).href,
      home,
      SECRET,
      when,
    ],
    { timeout: 30_000 },
  );
  expect(child.signal ?? child.status, child.stderr.toString()).toBe(
    process.platform === "win32" ? 77 : "SIGKILL",
  );
}

async function afterClosedKill(home: string, from: number, keep: boolean) {
  killStart(home, "closed");
  const db = new DatabaseSync(recordOf(home));
  try {
    expect(schemaOf(db)).toBe(SCHEMA_VERSION);
    expect(openedFor(db)).toBeLessThan(SCHEMA_VERSION);
  } finally {
    db.close();
  }
  const attempt = readAttempt(home)!;
  expect(attempt.from).toBe(from);
  const names = [attempt.copy, attempt.copyLink!];
  const bytes = readFileSync(join(home, names[0]!));
  expect(readFileSync(join(home, names[1]!)).equals(bytes)).toBe(true);
  await updated(home, undefined, 2);
  for (const name of names) expect(readdirSync(home).includes(name)).toBe(keep);
  if (keep) {
    await updated(home, undefined, KEPT_MS);
    for (const name of names) expect(readFileSync(join(home, name)).equals(bytes)).toBe(true);
    await updated(home, undefined, KEPT_MS + 1);
    for (const name of names) expect(readdirSync(home)).not.toContain(name);
  }
}

describe("the rollback copy at the open mark", { timeout: 60_000 }, () => {
  it.each([
    ["fresh", false],
    ["inherited", false],
    ["fresh", true],
    ["inherited", true],
  ] as const)(
    "#6447: a kill before opening preserves the decision for %s copies when private answers are present (%s)",
    async (kind, secret) => {
      const home =
        kind === "inherited"
          ? unfinished(secret).home
          : older(chat, secret ? ["live", "late"] : []);
      await afterClosedKill(home, SCHEMA, !secret);
      if (secret) expect(holding(home, LIVE)).toEqual([]);
    },
  );

  it("#6447: a kill before opening counts private answers changed on a previous attempt", async () => {
    const { home } = unfinished();
    const db = new DatabaseSync(recordOf(home));
    try {
      expect(clearEarlierAnswers(db, recordOf(home))).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    await afterClosedKill(home, SCHEMA, false);
    expect(holding(home, LIVE)).toEqual([]);
  });

  it("#6447: a kill before opening with no recorded answer check retires the older pair", async () => {
    const { home, name, link } = unfinished(false);
    killStart(home, "closed");
    const db = new DatabaseSync(recordOf(home));
    try {
      expect(db.prepare("DELETE FROM meta WHERE key = ?").run(EARLIER_ANSWERS_FOUND).changes).toBe(
        1,
      );
    } finally {
      db.close();
    }
    await updated(home);
    for (const file of [name, link]) expect(readdirSync(home)).not.toContain(file);
  });

  it("#6447: opening to apps retires both inherited names and preserves a person's files", async () => {
    const { home, name, link } = unfinished();
    const other = join(home, copyName(128, Date.UTC(2100, 0)));
    cpSync(join(home, name), other);
    const before = readFileSync(other);
    expect(before.includes(LIVE)).toBe(true);
    await updated(home);
    expect(readdirSync(home)).not.toContain(name);
    expect(readdirSync(home)).not.toContain(link);
    expect(readFileSync(other).equals(before)).toBe(true);
    expect(holding(home, LIVE)).toEqual([basename(other)]);
    expect(holding(home, PLAIN)).toContain("record.sqlite");
  });

  it("#6447: a record put back at 128 before the mark can be updated again from 131", async () => {
    const { home, name, link } = unfinished();
    const bytes = readFileSync(join(home, name));
    const start = openForStart(home, { version: "2.0.0", now: 2 });
    try {
      expect(start.mode).toBe("closed");
      expect(readAttempt(home)).toMatchObject({ from: 128, copy: name, copyLink: link });
      for (const file of [name, link])
        expect(readFileSync(join(home, file)).equals(bytes)).toBe(true);
    } finally {
      start.db.close();
      start.lock.release();
    }
    // As a start that goes back does, and one that updates to 131: the copy is as it was made.
    cpSync(join(home, name), recordOf(home));
    clearAttempt(home);
    const db = new DatabaseSync(recordOf(home));
    try {
      expect(schemaOf(db)).toBe(128);
      expect(requestIn(db, "live").answer_json).toContain(LIVE);
      recordAt(db, 131);
      markOpened(db, 131);
    } finally {
      db.close();
    }
    await updated(home, undefined, 3);
    expect(holding(home, LIVE)).toEqual([]);
    expect(
      readdirSync(home).filter((file) => /^(record\.before-schema-|\.record-copy-id-)/.test(file)),
    ).toEqual([]);
    expect(holding(home, PLAIN)).toContain("record.sqlite");
  });

  it("#6447: a start killed at the mark leaves cleanup to the next start", async () => {
    const { home, name, link } = unfinished();
    killStart(home, "marked");
    const db = new DatabaseSync(recordOf(home));
    expect(openedFor(db)).toBe(SCHEMA_VERSION);
    db.close();
    expect(holding(home, LIVE).sort()).toEqual([name, link].sort());
    await updated(home);
    expect(holding(home, LIVE)).toEqual([]);
    expect(readdirSync(home)).not.toContain(name);
    expect(readdirSync(home)).not.toContain(link);
  });

  it.each(["ENOSPC", "EROFS"])(
    "#6447: startup retries a rollback name refused with %s and respects a replacement",
    async (code) => {
      const { home, name, link } = unfinished();
      const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;
      const { rmSync, renameSync } = fs;
      const manifest = join(home, WRITTEN_FILE);
      const listed = readFileSync(manifest, "utf8");
      const blocked = code === "ENOSPC" ? name : link;
      const other = blocked === name ? link : name;
      try {
        fs.rmSync = (path, options) => {
          if (String(path) === join(home, blocked)) throw Object.assign(new Error(code), { code });
          rmSync(path, options);
        };
        // The disk also refuses the list update. The surviving name must still be recognised
        // on the next start, and the other name may belong to someone else by then.
        fs.renameSync = (from, to) => {
          if (String(to) === manifest) throw Object.assign(new Error(code), { code });
          renameSync(from, to);
        };
        syncBuiltinESMExports();
        await updated(home);
      } finally {
        fs.rmSync = rmSync;
        fs.renameSync = renameSync;
        syncBuiltinESMExports();
      }
      expect(readFileSync(manifest, "utf8")).toBe(listed);
      expect(holding(home, LIVE)).toEqual([blocked]);
      expect(readdirSync(home)).not.toContain(other);
      writeFileSync(join(home, other), "personal");
      await updated(home, undefined, 1);
      expect(readdirSync(home)).not.toContain(blocked);
      expect(readFileSync(join(home, other), "utf8")).toBe("personal");
    },
  );
});

describe("an update of a home that has them", { timeout: 60_000 }, () => {
  it("#6447: the rollback copy at commit and the record set aside keep ordinary messages", async () => {
    const { home, aside } = withAside();
    const had = messagesIn(recordOf(home));
    await updated(home, undefined, 0, () => {
      const [copy, ...more] = copies(home);
      expect(more).toEqual([]);
      expect(messagesIn(join(home, copy!))).toBe(had);
      expect(holding(home, PLAIN)).toContain(copy);
      for (const words of [LIVE, LATE]) expect(holding(home, words)).not.toContain(copy);
    });
    for (const words of [LIVE, LATE]) expect(holding(home, words)).toEqual([]);
    expect(copies(home)).toEqual([]);
    expect(setAside(home)).toHaveLength(1);
    expect(setAside(home)).not.toContain(aside);
    for (const name of setAside(home)) {
      expect(holding(home, PLAIN)).toContain(name);
      expect(messagesIn(join(home, name)), name).toBe(had);
    }
  });

  it("#6447: a record set aside with its log beside it is folded in once, and not looked at again", async () => {
    const home = older((w) => void w.end(w.turn("Open the shed.")), []);
    const until = Date.UTC(2100, 0);
    const aside = asideName(SCHEMA, until);
    const db = opened(home);
    db.exec("PRAGMA wal_autocheckpoint = 0");
    db.exec("UPDATE messages SET text = 'In the log.' WHERE role = 'person'");
    for (const suffix of ["", "-wal"])
      cpSync(`${recordOf(home)}${suffix}`, join(home, `${aside}${suffix}`));
    db.close();
    relist(
      home,
      ["", "-wal"].map((suffix) => ({ name: `${aside}${suffix}`, until, kind: "aside" })),
    );
    const steps: string[] = [];
    removalSeam.after = (step) => void steps.push(step);
    await updated(home);
    expect(steps.filter((step) => step === "aside begun")).toHaveLength(1);
    expect(setAside(home)).toHaveLength(1);
    const copy = join(tempDir("kept-"), "record.sqlite");
    cpSync(join(home, setAside(home)[0]!), copy);
    const kept = new DatabaseSync(copy);
    expect(kept.prepare("SELECT text FROM messages").all()).toEqual([{ text: "In the log." }]);
    kept.close();
    await updated(home, undefined, 5000);
    expect(steps.filter((step) => step === "aside begun")).toHaveLength(1);
  });

  for (const why of ["there is no room", "it breaks off"] as const)
    it(`#6447: where the file can't be written anew as ${why}, the engine opens all the same, and a later start does it`, async () => {
      // Words are in its free pages, so the file has to be written anew.
      const home = older(chat, ["live", "late"], { overwrites: false });
      const steps: string[] = [];
      removalSeam.after = (step) => void steps.push(step);
      const { exec } = DatabaseSync.prototype;
      onTestFinished(() => void (DatabaseSync.prototype.exec = exec));
      if (why === "there is no room") removalSeam.free = () => 1000;
      else
        DatabaseSync.prototype.exec = function (sql) {
          if (sql === "VACUUM") throw new Error("It broke off.");
          exec.call(this, sql);
        };
      /** One start: how often it says so, and how often the file was written anew. */
      const start = async (later: number, committed = () => {}) => {
        steps.length = 0;
        const lines: string[] = [];
        await updated(home, undefined, later, committed, (line) => void lines.push(line));
        const times = (all: string[], one: string) => all.filter((each) => each === one).length;
        return [times(lines, NOT_ANEW_LINE), times(steps, "written anew")];
      };
      const files = () => [LIVE, LATE].map((words) => holding(home, words));
      const onlyUnused = () => {
        // Of the second, that place can be in use again by then.
        expect(files()[0]).toEqual(["record.sqlite"]);
        expect(new Set(files().flat())).toEqual(new Set(["record.sqlite"]));
        for (const words of [LIVE, LATE]) expect(places(home, words)).toEqual([]);
      };
      // The safety copy has none of them, whatever is left in the record's unused parts.
      let beside: string[] = [];
      expect(await start(0, () => (beside = files().flat()))).toEqual([1, 0]);
      expect(new Set(beside)).toEqual(new Set(["record.sqlite"]));
      onlyUnused();
      expect(copies(home)).toEqual([]);
      const db = opened(home);
      expect([schemaOf(db), openedFor(db)]).toEqual([SCHEMA_VERSION, SCHEMA_VERSION]);
      expect(said(db)).toEqual([ANSWERED, PLAIN, ANSWERED]);
      db.close();
      // Tried once at each start, and none is held for it.
      expect(await start(5000)).toEqual([1, 0]);
      onlyUnused();
      removalSeam.free = undefined;
      DatabaseSync.prototype.exec = exec;
      // An update that doesn't migrate waits a minute at most for its restart.
      const versions = { from: "1.0.0", to: "1.0.1", kept: undefined };
      writeSwitch({ ...versions, home, schema: SCHEMA_VERSION, migrates: false });
      expect(await start(8000)).toEqual([0, 0]);
      onlyUnused();
      rmSync(join(home, SWITCH_FILE));
      expect(await start(10_000)).toEqual([0, 1]);
      expect(files()).toEqual([[], []]);
      expect(holding(home, PLAIN)).toEqual(["record.sqlite"]);
      expect(await start(15_000)).toEqual([0, 0]);
    });

  for (const [what, times, opens] of [
    ["that broke off", 3, true],
    ["there was no room for", 1, false],
  ] as const)
    it(`#6447: after a rewrite ${what}, a safety copy that finds the disk full is tried ${times === 1 ? "once" : "again"}`, async () => {
      const home = older(chat, ["live", "late"], { overwrites: false });
      const { exec, prepare } = DatabaseSync.prototype;
      onTestFinished(() => void Object.assign(DatabaseSync.prototype, { exec, prepare }));
      const full = () => {
        throw Object.assign(new Error("full"), { errcode: 13 });
      };
      if (!opens) removalSeam.free = () => 1000;
      DatabaseSync.prototype.exec = function (sql) {
        if (sql === "VACUUM") full();
        exec.call(this, sql);
      };
      let tried = 0;
      DatabaseSync.prototype.prepare = function (sql) {
        const statement = prepare.call(this, sql);
        if (sql === "VACUUM INTO ?" && ++tried < 3) statement.run = full;
        return statement;
      };
      const start = await updated(home).catch((error: unknown) => error);
      expect(tried).toBe(times);
      if (opens) expect(start).toBeUndefined();
      else expect((start as EngineHeldError).why).toBe("no-copy");
      for (const words of [LIVE, LATE]) expect(places(home, words)).toEqual([]);
      expect(copies(home)).toEqual([]);
    });

  it("#6447: a full disk while the answers are changed leaves every row as it was, and the start is held as without room for the copy", async () => {
    const home = older(chat, ["live", "late"]);
    const rows = () => {
      const db = opened(home);
      const found = all(db);
      db.close();
      return found;
    };
    const before = rows();
    removalSeam.after = (step) => {
      if (step === "changed") throw Object.assign(new Error("full"), { errcode: 13 });
    };
    const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;
    const { statfsSync } = fs;
    const roomIs = (to: unknown) => {
      Object.assign(fs, { statfsSync: to });
      syncBuiltinESMExports();
    };
    onTestFinished(() => roomIs(statfsSync));
    roomIs(() => ({ bavail: 1, bsize: 1 }));
    const held = await updated(home).catch((error: unknown) => error);
    roomIs(statfsSync);
    expect(held).toBeInstanceOf(EngineHeldError);
    expect((held as EngineHeldError).why).toBe("no-copy");
    expect((held as EngineHeldError).room!.needed).toBe(roomFor(home, () => 1).needed);
    expect(rows()).toEqual(before);
    removalSeam.after = undefined;
    await updated(home, undefined, 5000);
    for (const words of [LIVE, LATE]) expect(holding(home, words)).toEqual([]);
  });

  it("#6447: a record set aside before its file was written anew is written anew too", async () => {
    const home = older(chat, ["live", "late"], { overwrites: false });
    removalSeam.free = () => 1000;
    await updated(home);
    const until = Date.UTC(2100, 0);
    const aside = asideName(SCHEMA_VERSION, until);
    cpSync(recordOf(home), join(home, aside));
    relist(home, [{ name: aside, until, kind: "aside" }]);
    expect(holding(home, LIVE)).toContain(aside);
    removalSeam.free = undefined;
    await updated(home, undefined, 5000);
    for (const words of [LIVE, LATE]) expect(holding(home, words)).toEqual([]);
    expect(setAside(home)).toHaveLength(1);
  });

  it("#6447: an update of a large record without such an answer asks for no more room than a copy, and writes nothing anew", async () => {
    const home = older((w) => {
      const turnId = w.turn("Open the shed.");
      w.ask(turnId, "plain");
      w.answer(turnId, "plain", PLAIN);
      for (let at = 0; at < 200; at += 1)
        w.run("turn.message", {
          ...{ turnId, messageId: randomUUID(), text: "The garden. ".repeat(2000), whole: true },
        });
      w.end(turnId);
    }, []);
    const steps: string[] = [];
    removalSeam.after = (step) => void steps.push(step);
    const asked: string[] = [];
    removalSeam.free = (folder) => (asked.push(folder), 0);
    const { size } = statSync(recordOf(home));
    expect(size).toBeGreaterThan(8_000_000);
    expect(roomFor(home, () => 1).needed).toBe(size + 64 * 1024 * 1024);
    await updated(home);
    expect([asked, steps.filter((step) => step === "folded" || step === "written anew")]).toEqual([
      [],
      [],
    ]);
    expect(steps).toContain("copied");
    expect(copies(home)).toEqual([copyName(SCHEMA, KEPT_MS)]);
  });

  it("#8445: what is written after that update stays at each later one, in the record and in one set aside since", async () => {
    const home = older(chat, ["live", "late"]);
    await updated(home);
    // Even under an id that only a message sent again has.
    const own = 'Answer to "Which word?": green is our new label';
    const db = opened(home);
    db.prepare("UPDATE messages SET text = ?, command_id = ? WHERE text = ?").run(
      ...[own, `message-send:${"0".repeat(31)}1`, REPLY],
    );
    // As each update that changes the record begins.
    expect(clearEarlierAnswers(db, recordOf(home))).toBe(0);
    db.close();
    expect(places(home, own)).toContain("messages.text");
    const until = Date.UTC(2100, 0);
    const aside = asideName(SCHEMA_VERSION, until);
    cpSync(recordOf(home), join(home, aside));
    relist(home, [{ name: aside, until, kind: "aside" }]);
    const lines: string[] = [];
    await updated(home, undefined, 5000, undefined, (line) => void lines.push(line));
    expect(setAside(home)).toEqual([aside]);
    expect(holding(home, own).sort()).toEqual([aside, "record.sqlite"].sort());
    expect(lines).not.toContain("A record set aside could not be cleaned.");
  });

  it("#6447: a home with no other migration to do is seen to as well, so this has a number of its own", async () => {
    const home = older(chat, ["live", "late"], { schema: EARLIER_ANSWERS_MIGRATION - 1 });
    expect(holding(home, LIVE)).not.toEqual([]);
    await updated(home);
    for (const words of [LIVE, LATE]) expect(holding(home, words)).toEqual([]);
  });

  it("#6447: ended after any step of it, the next start finishes", async () => {
    const { home } = withAside();
    const had = messagesIn(recordOf(home));
    const ends: [string, string][] = [];
    removalSeam.after = (step) => {
      const at = join(tempDir("ended-"), "home");
      cpSync(home, at, { recursive: true, preserveTimestamps: true });
      ends.push([`${ends.length + 1} ${step}`, at]);
    };
    await updated(home);
    removalSeam.after = undefined;
    const removal = ["changed", "removed", "folded", "cleared"];
    expect(ends.map(([step]) => step.replace(/^\d+ /, ""))).toEqual([
      ...removal,
      "copied",
      "aside begun",
      ...removal,
      "aside made",
    ]);
    for (const [step, at] of ends) {
      const { written } = JSON.parse(readFileSync(join(at, WRITTEN_FILE), "utf8")) as {
        written: Listed[];
      };
      relist(at, written);
      await updated(at, undefined, 5000);
      for (const words of [LIVE, LATE]) expect(holding(at, words), step).toEqual([]);
      const db = opened(at);
      expect(said(db), step).toEqual([ANSWERED, PLAIN, ANSWERED]);
      db.close();
      expect(setAside(at).length, step).toBeGreaterThanOrEqual(1);
      for (const name of setAside(at)) expect(messagesIn(join(at, name)), step).toBe(had);
    }
  });

  it("#6447: in a team, each person who reads the chat is given who answered and when, and Answered for the words", async () => {
    let kits = "";
    let taskId = "";
    let through = 0;
    const home = older(
      (w) => {
        taskId = w.taskId;
        chat(w);
      },
      ["live", "late"],
      {
        from: SAMS,
        setUp: (db, record) => {
          addPerson(db, "kit", "manager");
          kits = addDevice(record, db, "kit", ["read", "operate", "manage"]);
          through = Number(db.prepare("SELECT MAX(sequence) AS n FROM events").get()!.n);
        },
      },
    );
    await updated(home, async (port) => {
      const until = async (peer: Peer, match: (frame: Frame) => boolean) => {
        for (;;) {
          const frame = await peer.next();
          if (match(frame)) return frame;
        }
      };
      const kit = await connect(port);
      kit.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: kits });
      expect(await until(kit, ({ t }) => t === "welcome")).toMatchObject({ wordsRemoved: through });
      const me = await owner(port);
      for (const [peer, after] of [
        [kit, undefined],
        [kit, through],
        [me, through - 2],
      ] as const) {
        peer.send({ t: "follow", stream: "task", taskId, ...(after !== undefined && { after }) });
        const shown = await until(peer, ({ t }) => t === "task.snapshot");
        const requests = (shown.requests as Frame[]).filter(({ secret }) => secret === true);
        expect(requests).toHaveLength(2);
        for (const request of requests) {
          expect(request).toMatchObject({ status: "answered", answeredBy: { name: "sam" } });
          expect(request.answeredAt).toEqual(expect.any(Number));
        }
        const texts = (shown.messages as Frame[]).filter(({ answers }) => answers);
        expect(texts.map(({ text }) => text)).toEqual([ANSWERED, PLAIN, ANSWERED]);
        peer.send({ t: "unfollow", stream: "task", taskId });
      }
      for (const peer of [kit, me])
        for (const words of [LIVE, LATE]) expect(peer.texts.join("")).not.toContain(words);
    });
  });
});
