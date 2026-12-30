// A page of a routine's history is read from where it starts, however many runs there were before.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { CHECKIN_READERS } from "../src/checkins/reads.ts";
import { migrateTo, openDatabase } from "../src/schema.ts";
import { stateView } from "../src/state.ts";
import { recordPath } from "./helpers.ts";

type Page = { runs: { id: string }[]; next: { at: number; id: string } | null };

/**
 * Two routines, and `runs` as [id, routine, time, status], in the order they were recorded, by an
 * engine whose record had the schema `since`, then opened by this one.
 */
function history(
  runs: [id: string, routine: string, at: number, status?: string][],
  since = Number.POSITIVE_INFINITY,
) {
  const path = recordPath();
  const made = new DatabaseSync(path);
  migrateTo(made, since);
  const routine =
    made.prepare(`INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target,
    enabled, made_by, created_at)
    VALUES (?, ?, 'Plums', 'Water them.', '{"kind":"every","ms":60000}', 'new-task', 1, 'person', 0)`);
  routine.run("morning", "bot-1");
  routine.run("evening", "bot-2");
  // With room between them, as deleted runs leave.
  const add = made.prepare(`INSERT INTO check_in_runs
    (rowid, id, check_in_id, slot, fired_at, status) VALUES (?, ?, ?, 0, ?, ?)`);
  for (const [i, [id, of, at, status = "sent"]] of runs.entries())
    add.run(10 * (i + 1), id, of, at, status);
  made.close();
  const db = openDatabase(path);
  onTestFinished(() => db.close());
  /** How the runs themselves are looked for, a page's cursor aside. */
  let plan: string[] = [];
  const watched = new Proxy(db, {
    get: (target, key) =>
      key === "prepare"
        ? (sql: string) => {
            if (sql.includes("AS by_hand FROM check_in_runs") || sql.includes("check_ins.name"))
              plan = target
                .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                .all()
                .map(({ detail }) => String(detail));
            return target.prepare(sql);
          }
        : Reflect.get(target, key),
  });
  const page = (kind: string, payload: Record<string, unknown>): Page => {
    const answer = CHECKIN_READERS[kind]!(watched, payload, stateView(db));
    if ("refused" in answer) throw new Error(answer.refused);
    return answer.value as Page;
  };
  /** The ids of every page, `limit` at a time; `between` runs after the first. */
  const pages = (kind: string, payload: Record<string, unknown>, between = () => {}) => {
    const all: string[][] = [];
    let after: Page["next"] = null;
    do {
      const one = page(kind, { ...payload, ...(after === null ? {} : { after }) });
      all.push(one.runs.map(({ id }) => id));
      if (all.length === 1) between();
      after = one.next;
    } while (after !== null && all.length < 20);
    return all;
  };
  return { db, page, pages, plan: () => plan };
}

describe("a routine's history", () => {
  it("#7460: a page is read from where it starts, without going through and sorting every run", () => {
    const e = history([
      ["a", "morning", 1],
      ["b", "morning", 2],
      ["c", "morning", 3],
    ]);
    for (const [kind, payload, read] of [
      ["checkin.runs", { checkInId: "morning" }, "(check_in_id=? AND rowid<?)"],
      ["checkin.runs", { checkInId: "morning", sentOnly: true }, "(check_in_id=? AND rowid<?)"],
      ["checkins.runs", {}, "(rowid<?)"],
    ] as const)
      for (const after of [{}, { after: { at: 3, id: "c" } }]) {
        e.page(kind, { ...payload, ...after, limit: 1 });
        const runs = e.plan().filter((step) => step.includes("check_in_runs"));
        expect(runs, kind).toHaveLength(1);
        expect(runs[0], kind).toMatch(/^SEARCH /);
        expect(runs[0], kind).toContain(read);
        expect(e.plan().join("\n"), kind).not.toContain("USE TEMP B-TREE FOR ORDER BY");
      }
  });

  it("#7460: runs that fired at one moment are each shown once, the last recorded first", () => {
    const e = history([
      ["b", "morning", 1],
      ["d", "morning", 2],
      ["a", "evening", 2],
      ["c", "morning", 2, "skipped-busy"],
      ["e", "morning", 3],
    ]);
    expect(e.pages("checkin.runs", { checkInId: "morning", limit: 2 })).toEqual([
      ["e", "c"],
      ["d", "b"],
    ]);
    expect(e.pages("checkin.runs", { checkInId: "morning", sentOnly: true, limit: 2 })).toEqual([
      ["e", "d"],
      ["b"],
    ]);
    expect(e.pages("checkins.runs", { limit: 2 })).toEqual([["e", "c"], ["a", "d"], ["b"]]);
    expect(e.pages("checkins.runs", { limit: 1, botId: "bot-2" })).toEqual([["a"]]);
  });

  it("#7460: the next page goes on when the routine the last one ended with is gone since", () => {
    const e = history([
      ["a", "morning", 1],
      ["b", "morning", 2],
      ["c", "evening", 3],
      ["d", "morning", 4],
    ]);
    const forget = (id: string) => () =>
      void e.db.prepare("DELETE FROM check_in_runs WHERE check_in_id = ?").run(id);
    expect(e.pages("checkins.runs", { limit: 2 }, forget("evening"))).toEqual([
      ["d", "c"],
      ["b", "a"],
    ]);
    // Nothing older is left: the pages end, and don't begin again.
    const { next } = e.page("checkins.runs", { limit: 1, after: { at: 2, id: "gone" } });
    expect(next).toEqual({ at: 2, id: "b" });
    expect(e.page("checkins.runs", { after: { at: 0, id: "gone" } })).toEqual({
      runs: [],
      next: null,
    });
  });

  it("#7460: runs from before the updates that rebuilt their table still come newest first", () => {
    // Neither the ids nor the routines are in the order the runs fired. Version 6 kept the first
    // runs, and 10, 45, 79 and 90 each made their table again.
    const e = history(
      [
        ["d", "morning", 1],
        ["b", "evening", 2],
        ["e", "morning", 3],
        ["a", "evening", 4],
        ["c", "morning", 5],
      ],
      6,
    );
    expect(e.pages("checkins.runs", { limit: 2 })).toEqual([["c", "a"], ["e", "b"], ["d"]]);
    expect(e.pages("checkin.runs", { checkInId: "morning", limit: 2 })).toEqual([
      ["c", "e"],
      ["d"],
    ]);
    // The copy kept before an update is written anew too.
    const copy = recordPath();
    e.db.prepare("VACUUM INTO ?").run(copy);
    const kept = openDatabase(copy);
    onTestFinished(() => kept.close());
    const ids = kept.prepare("SELECT id FROM check_in_runs ORDER BY rowid DESC").all();
    expect(ids.map(({ id }) => id)).toEqual(["c", "a", "e", "b", "d"]);
  });
});
