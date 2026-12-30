// Going back in the calendar of a routine that kept one chat for months: only the runs due then are
// looked up, and each reply among the messages of its own run.
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { CHECKIN_READERS } from "../src/checkins/reads.ts";
import type { ListedRun } from "../src/index.ts";
import { stateView } from "../src/state.ts";
import { recordPath, testRecord } from "./helpers.ts";

const HOUR = 3_600_000;
const MANY = 60;

/** A routine that ran every hour in one chat, each run saying two things, the last still running. */
function hourly() {
  const path = recordPath();
  testRecord(path).close();
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec(`INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
    VALUES ('chat', 'bot-1', 'Chat', 'idle', 0, 0, 0), ('other', 'bot-1', 'Other', 'idle', 0, 0, 0);
    INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, task_id, enabled, made_by,
      created_at)
    VALUES ('hourly', 'bot-1', 'Hourly', 'Look.', '{"kind":"every","ms":3600000}', 'one-task',
      'chat', 1, 'person', 0)`);
  const message = db.prepare(`INSERT INTO messages
    (id, task_id, role, text, status, turn_id, created_at, ordinal)
    VALUES (?, ?, ?, ?, 'whole', ?, ?, ?)`);
  const turn = db.prepare(`INSERT INTO turns
    (id, task_id, message_id, status, created_at, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const run = db.prepare(`INSERT INTO check_in_runs
    (id, check_in_id, slot, fired_at, task_id, turn_id, status)
    VALUES (?, 'hourly', ?, ?, 'chat', ?, 'sent')`);
  for (let n = 1; n <= MANY; n += 1) {
    // Decided a while after it was due.
    const at = n * HOUR + 1000;
    const last = n === MANY;
    message.run(`asked-${n}`, "chat", "person", "Look.", null, at, 3 * n);
    turn.run(
      `turn-${n}`,
      "chat",
      `asked-${n}`,
      last ? "running" : "finished",
      at,
      at,
      last ? null : at + 20,
    );
    message.run(`first-${n}`, "chat", "bot", `Looking ${n}`, `turn-${n}`, at, 3 * n + 1);
    // Another chat's bot answers in the same moment.
    message.run(`aside-${n}`, "other", "bot", "Pears", "turn-of-another", at + 20, n);
    message.run(`second-${n}`, "chat", "bot", `Found ${n}`, `turn-${n}`, at + 20, 3 * n + 2);
    run.run(`run-${n}`, n * HOUR, at, `turn-${n}`);
  }
  /** The turns asked for, and how their replies are looked for. */
  let [turns, plan]: [string[], string[]] = [[], []];
  const watched = new Proxy(db, {
    get: (target, key) =>
      key === "prepare"
        ? (sql: string) => {
            const statement = target.prepare(sql);
            if (!sql.includes("AS reply")) return statement;
            const steps = target.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
            plan = steps.map(({ detail }) => String(detail));
            return {
              all: (ids: string) => {
                turns = JSON.parse(ids) as string[];
                return statement.all(ids);
              },
            };
          }
        : Reflect.get(target, key),
  });
  const read = (payload: Record<string, unknown>) =>
    CHECKIN_READERS["checkin.runs"]!(watched, { checkInId: "hourly", ...payload }, stateView(db));
  const runs = (payload: Record<string, unknown>) => {
    const answer = read(payload);
    if ("refused" in answer) throw new Error(answer.refused);
    return answer.value as { runs: ListedRun[]; next: { at: number; id: string } | null };
  };
  return { read, runs, looked: () => ({ turns, plan }) };
}

it("#7256: going back in a routine's calendar looks up only the runs due then", () => {
  const e = hourly();
  const due = { from: 5 * HOUR, to: 8 * HOUR };
  const first = e.runs({ due, limit: 2 });
  expect(first.runs.map(({ id, turn }) => [id, turn?.reply])).toEqual([
    ["run-7", "Found 7"],
    ["run-6", "Found 6"],
  ]);
  expect(e.looked().turns).toEqual(["turn-7", "turn-6"]);
  const rest = e.runs({ due, limit: 2, after: first.next });
  expect(rest.runs.map(({ id }) => id)).toEqual(["run-5"]);
  expect(rest.next).toBeNull();
  expect(e.looked().turns).toEqual(["turn-5"]);
  for (const bad of [null, 5, {}, { from: 0 }, { from: 0, to: "1" }])
    expect(e.read({ due: bad })).toEqual({ refused: "Bad read." });
});

it("#7256: a run's reply is looked for in the run's own time, not through the whole chat", () => {
  const e = hourly();
  const { runs } = e.runs({ limit: 200 });
  expect(runs.map(({ turn }) => turn?.reply)).toEqual(
    Array.from({ length: MANY }, (_, n) => `Found ${MANY - n}`),
  );
  expect(e.looked().plan.filter((step) => step.includes("messages_by_time"))).toEqual([
    expect.stringMatching(
      /^SEARCH messages USING INDEX messages_by_time \(created_at>\? AND created_at<\?\)$/,
    ),
  ]);
});
