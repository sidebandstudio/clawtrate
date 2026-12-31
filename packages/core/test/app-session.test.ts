// An app open on a device (app-session.ts), against an engine small enough to read: what it takes,
// refuses and answers is the engine's own contract, and each test says when its answers come.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAppSession,
  hasQueuedAppWrites,
  mergePageValues,
  PAGE_CHANGED,
  PAGE_FULL,
  PAGE_UPDATE,
  type PageValues,
  initialState,
  MAX_APP_OPS,
  type AppChangesRead,
  type AppLink,
  type AppOp,
  type AppRecord,
  type AppRecordsPage,
  type AppSessionOptions,
  type AppSummary,
  type AppToPage,
  type AppWriteChange,
  type AppWriteOutcome,
  type ClawtrateState,
  type PageRecord,
} from "../src/index.ts";

const you = { kind: "person", you: true } as const;
const NEVER = new Promise<never>(() => {});

function fakeEngine(rows: Record<string, AppRecord["values"]> = {}) {
  const records = new Map<string, AppRecord>();
  const log: { id: string; removed: boolean }[] = [];
  const answers = new Map<string, AppWriteOutcome>();
  const engine = {
    records,
    pageSize: 200,
    keptFrom: 0,
    writes: [] as { id: string; change: AppWriteChange }[],
    values: [] as PageValues,
    /** What the next call of each kind does in place of answering, once. */
    next: {} as Partial<Record<keyof AppLink, () => Promise<unknown> | undefined>>,
    get changed() {
      return log.length;
    },
    /** What another device or a bot does. */
    take(op: AppOp): AppWriteOutcome {
      const held = records.get(op.id);
      const moved = (why: string): AppWriteOutcome => ({
        ...{ outcome: "refused", why },
        record: { id: op.id, now: held ?? null },
      });
      if (op.op === "add") {
        if (held) return { outcome: "refused", why: "There is one with that id." };
        const at = log.length + 1;
        const by = { createdAt: at, createdBy: you, updatedAt: at, updatedBy: you };
        records.set(op.id, { ...op, revision: 1, ...by });
      } else if (!held) return moved("It was removed.");
      else if (op.op === "remove") {
        if (held.revision !== op.revision) return moved("It changed.");
        records.delete(op.id);
      } else {
        for (const [key, was] of Object.entries(op.was))
          if ((held.values[key] ?? null) !== was && held.values[key] !== op.set[key])
            return moved("It changed.");
        if (Object.keys(op.set).every((key) => held.values[key] === op.set[key]))
          return { outcome: "taken" };
        const values = { ...held.values, ...op.set };
        records.set(op.id, { ...held, values, revision: held.revision + 1, updatedBy: you });
      }
      log.push({ id: op.id, removed: op.op === "remove" });
      return op.op === "update"
        ? { outcome: "taken", revision: records.get(op.id)!.revision }
        : { outcome: "taken" };
    },
  };
  for (const [id, values] of Object.entries(rows))
    engine.take({ op: "add", id, collection: "sets", values });
  const instead = (kind: keyof AppLink) => {
    const act = engine.next[kind];
    delete engine.next[kind];
    return act?.();
  };
  const link: AppLink = {
    values: async () => engine.values,
    async records(after) {
      const other = await instead("records");
      if (other) return other as AppRecordsPage;
      const ids = [...records.keys()].sort().filter((id) => after === undefined || id > after);
      const page = ids.slice(0, engine.pageSize);
      return {
        records: page.map((id) => records.get(id)!),
        next: ids.length > page.length ? page.at(-1)! : null,
        changed: log.length,
      };
    },
    async changes(after): Promise<AppChangesRead> {
      const other = await instead("changes");
      if (other) return other as AppChangesRead;
      if (after < engine.keptFrom || after > log.length) return { reset: true };
      const ids = [...new Set(log.slice(after).map(({ id }) => id))];
      return {
        records: ids.flatMap((id) => records.get(id) ?? []),
        removed: ids.filter((id) => !records.has(id)),
        changed: log.length,
      };
    },
    async write(id, change) {
      engine.writes.push(JSON.parse(JSON.stringify({ id, change })));
      const act = instead("write");
      const other = (await act) as AppWriteOutcome | undefined;
      if (other) return other;
      const before = answers.get(id);
      if (before) return before;
      let answer: AppWriteOutcome = { outcome: "taken" };
      if ("was" in change) {
        const merged = mergePageValues(engine.values, change.was, change.set);
        if ("refused" in merged) answer = { outcome: "refused", why: merged.refused };
        else engine.values = merged;
      } else for (const op of change.ops) if (answer.outcome === "taken") answer = engine.take(op);
      answers.set(id, answer);
      return answer;
    },
  };
  return { engine, link };
}

/** The device's state as its client has it. */
const known = (changed: number | null, connected = true, gatewayId = "g"): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    status: connected ? "connected" : "reconnecting",
    gatewayId,
    engineStartId: "first",
  },
  apps: changed === null ? [] : [{ id: "app", changed } as AppSummary],
});

const settled = () => vi.advanceTimersByTimeAsync(0);

/** A page of the app, as its worker keeps what the host tells it. */
function page(session: ReturnType<typeof createAppSession>) {
  const seen = {
    items: new Map<string, PageRecord>(),
    loading: true,
    connected: null as boolean | null,
    replies: new Map<number, string[] | string>(),
    messages: [] as AppToPage[],
    version: 0,
    refresh: null as (() => void) | null,
  };
  let n = 0;
  const frame = session.open(
    (message) => {
      seen.messages.push(message);
      if ("appConnected" in message) seen.connected = message.appConnected;
      else if ("appReply" in message)
        seen.replies.set(
          message.appReply.n,
          "error" in message.appReply ? message.appReply.error : message.appReply.ids,
        );
      else {
        const { reset, changed, removed, loading } = message.appRecords;
        if (reset) seen.items.clear();
        for (const each of changed) seen.items.set(each.id, each);
        for (const id of removed) seen.items.delete(id);
        seen.loading = loading === true;
      }
    },
    (offer) => {
      seen.refresh = offer;
      if (!offer) seen.version++;
    },
  );
  return {
    ...seen,
    seen,
    frame,
    write(...ops: object[]) {
      frame.receive({ appWrite: { n: ++n, ops } });
      return n;
    },
    reps: () => [...seen.items.values()].map(({ values }) => values.reps),
  };
}
const add = (reps: unknown) => ({ op: "add", collection: "sets", values: { reps } });

async function opened(
  rows: Parameters<typeof fakeEngine>[0] = {},
  more: Partial<AppSessionOptions> = {},
) {
  const { engine, link } = fakeEngine(rows);
  engine.values = more.values ?? [];
  const session = createAppSession({ appId: "app", gatewayId: "g", link, ...more });
  const follow = (connected = true) => session.follow(known(engine.changed, connected));
  const here = page(session);
  follow();
  await settled();
  return { engine, link, session, follow, page: here };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the records of an open app", () => {
  it("#6634: they are read in parts, and one changed or removed between two parts is as it is now", async () => {
    const { engine, link } = fakeEngine({ a: { reps: 1 }, b: { reps: 2 }, c: { reps: 3 } });
    engine.pageSize = 1;
    const session = createAppSession({ appId: "app", gatewayId: "g", link });
    const here = page(session);
    expect([session.state.status, here.seen.loading, here.seen.connected]).toEqual([
      "loading",
      true,
      false,
    ]);
    const second = link.records;
    let parts = 0;
    link.records = async (after) => {
      const part = await second(after);
      parts += 1;
      if (parts === 1) {
        engine.take({ op: "update", id: "a", set: { reps: 9 }, was: { reps: 1 } });
        engine.take({ op: "remove", id: "b", revision: 1 });
        engine.take({ op: "add", id: "0", collection: "sets", values: { reps: 7 } });
      }
      return part;
    };
    session.follow(known(3));
    await settled();
    expect(parts).toBe(2);
    expect(here.seen.loading).toBe(false);
    expect(session.state).toMatchObject({ status: "ready", connected: true, unsaved: 0 });
    expect(here.reps().sort()).toEqual([3, 7, 9]);
  });

  it("#6634: another device's change is there once its number is told, also when an answer is short", async () => {
    const { engine, follow, page: here } = await opened({ a: { reps: 1 } });
    engine.take({ op: "add", id: "b", collection: "sets", values: { reps: 2 } });
    engine.take({ op: "add", id: "c", collection: "sets", values: { reps: 3 } });
    const b = engine.records.get("b")!;
    engine.next.changes = () => Promise.resolve({ records: [b], removed: [], changed: 2 });
    follow();
    await settled();
    expect(here.reps()).toEqual([1, 2, 3]);
  });

  it("#6634: a change told while one is being read is read after it", async () => {
    const { engine, follow, page: here } = await opened({ a: { reps: 1 } });
    let answer = (_: unknown) => {};
    engine.next.changes = () => new Promise((resolve) => (answer = resolve));
    engine.take({ op: "add", id: "b", collection: "sets", values: { reps: 2 } });
    follow();
    await settled();
    engine.take({ op: "add", id: "c", collection: "sets", values: { reps: 3 } });
    follow();
    answer({ records: [engine.records.get("b")!], removed: [], changed: 2 });
    await settled();
    expect(here.reps()).toEqual([1, 2, 3]);
  });

  it("#6634: they are read anew when the changes since are no longer kept, or the engine was put back", async () => {
    const { engine, link, session, follow, page: here } = await opened({ a: { reps: 1 } });
    follow(false);
    engine.take({ op: "remove", id: "a", revision: 1 });
    engine.take({ op: "add", id: "b", collection: "sets", values: { reps: 2 } });
    engine.keptFrom = 3;
    follow();
    await settled();
    expect([here.reps(), here.seen.loading]).toEqual([[2], false]);

    const older = fakeEngine({ z: { reps: 5 } });
    follow(false);
    Object.assign(link, older.link);
    // The number can be the very same by chance: the connection alone asks.
    session.follow(known(3));
    await settled();
    expect(here.reps()).toEqual([5]);
  });

  it("#6634: a version adding a field during the first read reloads older entries with its default", async () => {
    const { engine, link } = fakeEngine({ a: { reps: 1 } });
    engine.next.changes = async () => {
      const record = engine.records.get("a")!;
      engine.records.set("a", { ...record, values: { reps: 1, unit: "kg" } });
      return { reset: true };
    };
    const session = createAppSession({ appId: "app", gatewayId: "g", link });
    const here = page(session);
    session.follow(known(1));
    await settled();
    expect(session.state.status).toBe("ready");
    expect(here.seen.items.get("a")!.values).toEqual({ reps: 1, unit: "kg" });
  });

  it("#6634: records that didn't load are read again by the person, or on the next connection", async () => {
    const { engine, link } = fakeEngine({ a: { reps: 1 } });
    const session = createAppSession({ appId: "app", gatewayId: "g", link });
    const here = page(session);
    engine.next.records = () => Promise.reject(new Error("Too slow."));
    session.follow(known(1));
    await settled();
    expect(session.state.status).toBe("failed");
    session.retry();
    expect(session.state.status).toBe("loading");
    await settled();
    expect([session.state.status, here.reps()]).toEqual(["ready", [1]]);
  });

  it("#6634: a load the connection's end cut off starts over, and shows each record once", async () => {
    const { engine, link } = fakeEngine({ a: { reps: 1 }, b: { reps: 2 } });
    engine.pageSize = 1;
    const session = createAppSession({ appId: "app", gatewayId: "g", link });
    const here = page(session);
    let cut = (_: Error) => {};
    const read = link.records;
    link.records = (after) =>
      after === undefined ? read() : new Promise((_, reject) => (cut = reject));
    session.follow(known(2));
    await settled();
    expect([here.reps(), here.seen.loading]).toEqual([[1], true]);
    session.follow(known(2, false));
    cut(new Error("cut"));
    await settled();
    expect(session.state).toMatchObject({ status: "loading", connected: false });
    link.records = read;
    session.follow(known(2));
    await settled();
    expect([here.reps(), here.seen.loading]).toEqual([[1, 2], false]);
  });

  it("#6634: a page opened later has every record, in messages of a bounded length", async () => {
    const rows = Object.fromEntries(
      Array.from({ length: 1_200 }, (_, n) => [`r${n}`, { reps: n }]),
    );
    const { session } = await opened(rows);
    const later = page(session);
    expect(later.seen.items.size).toBe(1_200);
    expect(later.seen.loading).toBe(false);
    expect(
      later.seen.messages.map((each) =>
        "appRecords" in each ? each.appRecords.changed.length : 0,
      ),
    ).toEqual([0, 500, 500, 200]);
  });

  it("#6634: reading ordinary records reuses the values the engine sent", async () => {
    const { page: here, engine } = await opened({ a: { reps: 3 } });
    expect(here.seen.items.get("a")!.values).toBe(engine.records.get("a")!.values);
  });

  it("#6634: a page is told who changed a record by name alone", async () => {
    const { engine, follow, page: here } = await opened({ a: { reps: 1 } });
    engine.records.set("a", {
      ...engine.records.get("a")!,
      updatedBy: { kind: "bot", botId: "pip-7", name: "Pip" },
    });
    engine.take({ op: "add", id: "b", collection: "sets", values: {} });
    engine.next.changes = () =>
      Promise.resolve({ records: [engine.records.get("a")!], removed: [], changed: 2 });
    follow();
    await settled();
    expect(here.seen.items.get("a")!.by).toEqual({ kind: "bot", name: "Pip" });
  });
});

describe("what a page writes", () => {
  it("#6634: an entry is in the page's records by the time its write resolves, with its id", async () => {
    const { page: here, engine } = await opened();
    const n = here.write(add(8));
    await settled();
    const [id] = here.seen.replies.get(n) as string[];
    expect(engine.records.has(id!)).toBe(true);
    const reply = here.seen.messages.findIndex((each) => "appReply" in each);
    const record = here.seen.messages.findIndex(
      (each) => "appRecords" in each && each.appRecords.changed.length > 0,
    );
    expect(record).toBeLessThan(reply);
  });

  it("#6634: after a restart only the edit to the same field waits", async () => {
    const {
      page: here,
      engine,
      session,
      follow,
    } = await opened({
      a: { reps: 4, weight: 80 },
      b: { reps: 4, weight: 80 },
    });
    follow(false);
    for (const id of ["a", "b"]) here.write({ op: "update", id, set: { reps: 5 } });
    engine.take({ op: "update", id: "a", set: { weight: 85 }, was: { weight: 80 } });
    engine.take({ op: "update", id: "b", set: { reps: 6 }, was: { reps: 4 } });
    const next = known(engine.changed);
    next.connection.engineStartId = "next";
    session.follow(next);
    await settled();
    expect(engine.records.get("a")?.values).toEqual({ weight: 85, reps: 5 });
    expect(here.reps()).toEqual([5, 6]);
    expect(session.state).toMatchObject({ unsaved: 1, why: "It changed." });
  });

  it.each(["update", "remove"] as const)(
    "#6634: a restart after a lost %s reply recovers the receipt under the original id",
    async (op) => {
      const { engine, session, link, follow, page: here } = await opened({ a: { reps: 1 } });
      const send = link.write;
      link.write = async (id, change) => {
        await send(id, change);
        follow(false);
        return { outcome: "unknown" };
      };
      const n = here.write(op === "update" ? { op, id: "a", set: { reps: 2 } } : { op, id: "a" });
      await settled();
      link.write = send;
      const next = known(engine.changed);
      next.connection.engineStartId = "next";
      session.follow(next);
      await settled();
      expect(here.seen.replies.get(n)).toEqual([]);
      expect(engine.writes).toEqual([engine.writes[0], engine.writes[0]]);
      expect(engine.changed).toBe(2);
      expect(session.state.unsaved).toBe(0);
    },
  );

  it.each(["restart", "reset"])(
    "#6634: after a %s, matching revision numbers cannot hide different records",
    async (kind) => {
      const {
        page: here,
        engine,
        session,
        follow,
        link,
      } = await opened({
        a: { reps: 1 },
        b: { reps: 2, kg: 50 },
        c: { reps: 3 },
      });
      follow(false);
      here.write({ op: "remove", id: "a" });
      here.write({ op: "update", id: "b", set: { reps: 4 } });
      here.write({ op: "remove", id: "c" });
      here.write(add(6));
      const other = fakeEngine({ a: { reps: 8 }, b: { reps: 2, kg: 70 }, c: { reps: 3 } });
      Object.assign(link, other.link);
      const next = known(engine.changed);
      if (kind === "restart") next.connection.engineStartId = "next";
      else other.engine.next.changes = async () => ({ reset: true });
      session.follow(next);
      await settled();
      expect(here.reps()).toEqual([8, 4, 6]);
      expect(other.engine.records.get("b")?.values).toEqual({ reps: 4, kg: 70 });
      expect(other.engine.writes).toHaveLength(3);
      expect(session.state.unsaved).toBe(1);
      session.retry();
      await settled();
      expect(here.reps()).toEqual([8, 4, 6]);
      expect(session.state.review?.canRetry).toBe(false);
      expect(session.state.discardOnly).toBe(true);
    },
  );

  it("#6634: losing the answer after a restore cannot replay a removal on a different record", async () => {
    const { page: here, engine, link, session, follow } = await opened({ a: { reps: 1 } });
    let lost = () => {};
    engine.next.write = () =>
      new Promise((resolve) => (lost = () => resolve({ outcome: "unknown" })));
    here.write({ op: "remove", id: "a" });
    follow(false);
    const other = fakeEngine({ a: { reps: 8 } });
    Object.assign(link, other.link);
    const next = known(1);
    next.connection.engineStartId = "next";
    session.follow(next);
    await settled();
    lost();
    await settled();
    expect(other.engine.writes).toEqual([]);
    expect(session.state.unsaved).toBe(1);
    expect(here.reps()).toEqual([8]);
  });

  it("#6634: export counts a write awaiting its answer and the one queued behind it", async () => {
    const { engine, session, page } = await opened({});
    let answer = () => {};
    engine.next.write = () => new Promise<void>((resolve) => (answer = resolve));
    page.write(add(1));
    page.write(add(2));
    await settled();
    expect(engine.writes).toHaveLength(1);
    expect(session.state).toMatchObject({ pending: 2, unsaved: 0 });
    engine.next.changes = () => NEVER;
    answer();
    await settled();
    expect(session.state.pending).toBe(1);
  });

  it("#6634: a refusal holds later edits of the same entry alone until retry", async () => {
    const { page: here, engine, session, follow } = await opened({ a: { reps: 1 } });
    follow(false);
    for (const reps of [2, 3]) here.write({ op: "update", id: "a", set: { reps } });
    here.write(add(9));
    engine.take({ op: "update", id: "a", set: { reps: 3 }, was: { reps: 1 } });
    follow();
    await settled();
    expect(engine.writes).toHaveLength(2);
    expect(here.reps()).toEqual([3, 9]);
    expect(session.state.unsaved).toBe(2);
    session.retry();
    await settled();
    expect(engine.writes.slice(2)).toMatchObject([
      { change: { ops: [{ was: { reps: 3 }, set: { reps: 2 } }] } },
      { change: { ops: [{ was: { reps: 2 }, set: { reps: 3 } }] } },
    ]);
    expect(here.reps()).toEqual([3, 9]);
    expect(session.state.unsaved).toBe(0);
  });

  it("#6634: a refused page change holds its replacement until retry", async () => {
    const { page: here, engine, session } = await opened({}, { values: [] });
    engine.next.write = async () => ({ outcome: "refused", why: "Wait." });
    here.frame.receive({ kept: [["a", "1"]] });
    here.frame.receive({ kept: [["a", "2"]] });
    await settled();
    expect(engine.writes).toHaveLength(1);
    session.retry();
    await settled();
    expect(engine.values).toEqual([["a", "2"]]);
  });

  it("#8782: a page without room for its last change says so until one fits", async () => {
    const { page: here, engine, session } = await opened({}, { values: [["days", "1"]] });
    here.frame.receive({ kept: [["days", "1"]], full: true });
    expect(session.state.why).toBe(PAGE_FULL);
    here.frame.receive({
      kept: [
        ["days", "1"],
        ["last", "2"],
      ],
      full: true,
    });
    await settled();
    expect(engine.values).toEqual([
      ["days", "1"],
      ["last", "2"],
    ]);
    expect(session.state.why).toBe(PAGE_FULL);
    here.frame.receive({
      kept: [
        ["days", "2"],
        ["last", "2"],
      ],
      full: false,
    });
    await settled();
    expect(session.state).toMatchObject({ why: null, unsaved: 0 });
  });

  it("#6634: a short confirming read has to reach the add before the next write", async () => {
    const { page: here, engine } = await opened();
    engine.take({ op: "add", id: "other", collection: "sets", values: { reps: 1 } });
    engine.next.changes = async () => ({
      records: [engine.records.get("other")!],
      removed: [],
      changed: 1,
    });
    here.write(add(5));
    here.write(add(6));
    let before: unknown[] = [];
    engine.next.write = () => {
      before = here.reps();
      return undefined;
    };
    await settled();
    expect(before).toEqual([1, 5]);
    expect(here.reps()).toEqual([1, 5, 6]);
  });

  it("#6634: removal before confirmation completes the add and lets the next entry through", async () => {
    const { page: here, engine, session } = await opened();
    engine.next.changes = () => {
      const [id] = engine.records.keys();
      engine.take({ op: "remove", id: id!, revision: 1 });
      return undefined;
    };
    const n = here.write(add(5));
    here.write(add(6));
    await settled();
    expect(here.seen.replies.get(n)).toHaveLength(1);
    expect(here.reps()).toEqual([6]);
    expect(session.state.status).toBe("ready");
  });

  it("#6634: a lost receipt replayed after removal finishes after one full read", async () => {
    const { engine, link } = fakeEngine();
    const change: AppWriteChange = {
      ops: [{ op: "add", id: "a", collection: "sets", values: { reps: 5 } }],
    };
    await link.write("lost", change);
    engine.take({ op: "remove", id: "a", revision: 1 });
    let kept: string | null = JSON.stringify([{ id: "lost", change }]);
    const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
    const records = vi.spyOn(link, "records");
    const session = createAppSession({ appId: "app", gatewayId: "g", link, store });
    const here = page(session);
    session.follow(known(engine.changed));
    here.write(add(6));
    await settled();
    expect(session.state.status).toBe("ready");
    expect(records).toHaveBeenCalledTimes(2);
    expect(here.reps()).toEqual([6]);
    expect(kept).toBeNull();
  });

  it("#6634: a failed refresh keeps offline entries visible and retry reads before sending", async () => {
    const { page: here, engine, session, follow } = await opened();
    follow(false);
    here.write(add(5));
    engine.next.changes = () => Promise.reject(new Error("Lost"));
    follow();
    await settled();
    expect(session.state).toMatchObject({
      status: "failed",
      unsaved: 1,
      why: "The records didn’t load",
    });
    expect(engine.writes).toHaveLength(0);
    let resume = () => {};
    engine.next.changes = () => new Promise<void>((resolve) => (resume = resolve));
    session.retry();
    await settled();
    expect(engine.writes).toHaveLength(0);
    expect(session.state.unsaved).toBe(1);
    resume();
    await settled();
    expect(here.reps()).toEqual([5]);
    expect(session.state.unsaved).toBe(0);
  });

  it("#6634: an accepted add waits for a failed refresh to be retried without writing again", async () => {
    const { page: here, engine, session } = await opened();
    engine.next.changes = () => Promise.reject(new Error("Too slow."));
    const n = here.write(add(8));
    await settled();
    expect(session.state.status).toBe("failed");
    expect(here.seen.replies.has(n)).toBe(false);
    session.retry();
    await settled();
    expect(session.state.status).toBe("ready");
    expect(here.reps()).toEqual([8]);
    expect(here.seen.replies.get(n)).toEqual([...engine.records.keys()]);
    expect(engine.writes).toHaveLength(1);
  });

  it("#6634: the change can arrive before its write's own answer, and the entry shows once", async () => {
    const { page: here, engine, follow } = await opened();
    let answer = (_: AppWriteOutcome) => {};
    engine.next.write = () => {
      const { change } = engine.writes.at(-1)!;
      if ("ops" in change) engine.take(change.ops[0]!);
      return new Promise((resolve) => (answer = resolve));
    };
    const n = here.write(add(8));
    await settled();
    follow();
    await settled();
    expect(here.reps()).toEqual([8]);
    expect(here.seen.replies.has(n)).toBe(false);
    answer({ outcome: "taken" });
    await settled();
    expect(here.reps()).toEqual([8]);
    expect(here.seen.replies.has(n)).toBe(true);
  });

  it.each(["unchanged", "changed", "removed"])(
    "#6634: an edit from a draft when the record is %s keeps the values the person saw",
    async (state) => {
      const { page: here, session, engine, follow } = await opened({ a: { note: "Walk" } });
      const seen = here.seen.items.get("a")!.values;
      if (state === "removed") engine.take({ op: "remove", id: "a", revision: 1 });
      if (state === "changed")
        engine.take({ op: "update", id: "a", set: { note: "Run" }, was: seen });
      follow();
      await settled();
      const n = here.write({ op: "update", id: "a", seen, set: { note: "Swim" } });
      await settled();
      if (state === "unchanged") {
        expect(engine.records.get("a")?.values.note).toBe("Swim");
        expect(here.seen.replies.get(n)).toEqual([]);
        return;
      }
      expect(session.state).toMatchObject({ unsaved: 1, why: expect.any(String) });
      expect(here.seen.replies.has(n)).toBe(false);
      if (state === "changed") {
        expect(engine.records.get("a")?.values.note).toBe("Run");
        session.retry();
        await settled();
        expect(engine.records.get("a")?.values.note).toBe("Swim");
      } else {
        expect(engine.writes).toEqual([]);
        session.discard();
        expect(here.seen.replies.get(n)).toBe("The entry was discarded.");
      }
    },
  );

  it("#6634: a queued edit cannot make a draft from an older value current", async () => {
    const { page: here, session } = await opened({ a: { reps: 4 } });
    here.write({ op: "update", id: "a", set: { reps: 5 }, seen: { reps: 4 } });
    here.write({ op: "update", id: "a", set: { reps: 6 }, seen: { reps: 1 } });
    await settled();
    expect(here.reps()).toEqual([5]);
    expect(session.state.unsaved).toBe(1);
  });

  it.each(["retry", "discard"] as const)(
    "#6634: two edits of one item wait together after a refusal until %s",
    async (action) => {
      const { page: here, session, engine } = await opened({ a: { reps: 1 } });
      engine.take({ op: "update", id: "a", set: { reps: 4 }, was: { reps: 1 } });
      for (const reps of [2, 3])
        here.write({ op: "update", id: "a", set: { reps }, seen: { reps: 1 } });
      await settled();
      expect(session.state.unsaved).toBe(2);
      session[action]();
      await settled();
      if (action === "discard") {
        expect(session.state.unsaved).toBe(1);
        session.discard();
      }
      expect(here.reps()).toEqual([action === "retry" ? 3 : 4]);
      expect(session.state.unsaved).toBe(0);
    },
  );

  it.each(["id", "item"])(
    "#6634: two quick edits by %s on a field don't refuse each other",
    async (kind) => {
      const { page: here, engine, session } = await opened({ a: { reps: 1, kg: 50 } });
      const update = (set: object) => ({
        op: "update",
        id: "a",
        set,
        ...(kind === "item" && { seen: { reps: 1 } }),
      });
      here.write(update({ reps: 2 }));
      here.write(update({ reps: 3 }));
      here.write({ op: "remove", id: "a" });
      await settled();
      expect(engine.writes.map(({ change }) => ("ops" in change ? change.ops[0] : null))).toEqual([
        { op: "update", id: "a", set: { reps: 2 }, was: { reps: 1 } },
        { op: "update", id: "a", set: { reps: 3 }, was: { reps: 2 } },
        { op: "remove", id: "a", revision: 3 },
      ]);
      expect([engine.records.size, session.state.unsaved]).toEqual([0, 0]);
    },
  );

  it.each(["same value elsewhere", "other page", "older engine"])(
    "#7139: a queued Delete keeps its revision after a save by %s",
    async (kind) => {
      const { page: here, engine, session, link } = await opened({ a: { kg: 50 } });
      const edit = { op: "update", id: "a", set: { kg: 55 } } as const;
      if (kind === "same value elsewhere") engine.take({ ...edit, was: { kg: 50 } });
      if (kind === "older engine") {
        const send = link.write;
        link.write = async (id, change) => {
          const answer = await send(id, change);
          return answer.outcome === "taken" ? { outcome: "taken" } : answer;
        };
      }
      (kind === "other page" ? page(session) : here).write(edit);
      here.write({ op: "remove", id: "a", collection: "sets", revision: 1 });
      await settled();
      expect(engine.records.get("a")?.values.kg).toBe(55);
      expect(session.state.discardOnly).toBe(true);
    },
  );

  it("#7139: a second Delete cannot retry after Undo brings the entry back", async () => {
    const { page: here, engine, session, follow } = await opened({ a: { kg: 50 } });
    here.write({ op: "remove", id: "a" });
    here.write({ op: "remove", id: "a" });
    await settled();
    engine.take({ op: "add", id: "a", collection: "sets", values: { kg: 55 } });
    follow();
    await settled();
    session.retry();
    await settled();
    expect(engine.records.get("a")?.values.kg).toBe(55);
    expect(session.state.discardOnly).toBe(true);
  });

  it("#7139: Trial and the open app reject another collection and Trial rejects stale deletes", async () => {
    for (const trial of [true, false]) {
      const { page: here, engine } = await opened({ a: { kg: 50 } }, trial ? { trial: [] } : {});
      const n = here.write({ op: "remove", id: "a", collection: "notes", revision: 1 });
      await settled();
      expect(here.seen.items.has("a")).toBe(true);
      expect(here.seen.replies.get(n)).toEqual(expect.any(String));
      expect(engine.writes).toEqual([]);
      if (!trial) continue;
      here.write({ op: "update", id: "a", set: { kg: 55 } });
      const stale = here.write({ op: "remove", id: "a", collection: "sets", revision: 1 });
      expect(here.seen.items.get("a")?.values.kg).toBe(55);
      expect(here.seen.replies.get(stale)).toEqual(expect.any(String));
      here.write({ op: "update", id: "a", set: { kg: 55 } });
      expect(here.seen.items.get("a")?.revision).toBe(2);
    }
  });

  it("#7139: a refused Delete needs Discard and a fresh Delete from the current entry", async () => {
    const { page: here, engine, session, follow } = await opened({ a: { kg: 50 } });
    const draft = here.seen.items.get("a")!;
    engine.take({ op: "update", id: "a", set: { kg: 55 }, was: { kg: 50 } });
    follow();
    await settled();
    expect(here.seen.items.get("a")!.values.kg).toBe(55);
    const n = here.write({
      op: "remove",
      id: draft.id,
      collection: draft.collection,
      revision: draft.revision,
    });
    await settled();
    expect(engine.records.get("a")?.values.kg).toBe(55);
    expect(here.seen.replies.has(n)).toBe(false);
    session.retry();
    await settled();
    expect(engine.records.get("a")?.values.kg).toBe(55);
    expect(session.state).toMatchObject({
      unsaved: 1,
      discardOnly: true,
      why: expect.stringContaining("changed"),
    });
    session.discard();
    expect(here.seen.replies.get(n)).toBe("The entry was discarded.");
    here.write({ op: "remove", id: "a", collection: "sets", revision: 2 });
    await settled();
    expect(engine.records.has("a")).toBe(false);
  });

  it.each(["unchanged", "already shown"])(
    "#6634: a remove after an %s edit cannot delete a later change from another device",
    async (kind) => {
      const { page: here, engine, follow, session } = await opened({ a: { reps: 1, kg: 50 } });
      let answer = (_: AppWriteOutcome) => {};
      engine.next.write = () => new Promise((resolve) => (answer = resolve));
      const reps = kind === "unchanged" ? 1 : 2;
      here.write({ op: "update", id: "a", set: { reps } });
      if (kind === "already shown") {
        engine.take({ op: "update", id: "a", set: { reps }, was: { reps: 1 } });
        follow();
        await settled();
      }
      expect(here.reps()).toEqual([reps]);
      here.write({ op: "remove", id: "a" });
      engine.take({ op: "update", id: "a", set: { kg: 55 }, was: { kg: 50 } });
      answer({ outcome: "taken" });
      await settled();
      expect(engine.records.get("a")?.values.kg).toBe(55);
      expect(session.state.why).toContain("Discard this deletion");
    },
  );

  it("#7132: a missing entry can be retried after Undo and does not block other retries", async () => {
    const { page: here, session, engine, follow } = await opened({ b: { reps: 3 } });
    const n = here.write({ op: "update", id: "a", seen: { reps: 1 }, set: { reps: 2 } });
    expect(session.state).toMatchObject({ needsRestore: true, canRetry: false });
    engine.take({ op: "update", id: "b", was: { reps: 3 }, set: { reps: 4 } });
    here.write({ op: "update", id: "b", set: { reps: 5 } });
    await settled();
    expect(session.state).toMatchObject({ needsRestore: true, canRetry: true });
    session.retry();
    await settled();
    expect(engine.records.get("b")?.values.reps).toBe(5);
    expect(session.state).toMatchObject({ needsRestore: true, canRetry: false });
    engine.take({ op: "add", id: "a", collection: "sets", values: { reps: 1 } });
    follow();
    await settled();
    expect(session.state).toMatchObject({
      needsRestore: false,
      canRetry: true,
      why: "The entry is back. Check it before trying again.",
    });
    session.retry();
    await settled();
    expect(here.seen.replies.get(n)).toEqual([]);
    expect(engine.records.get("a")?.values.reps).toBe(2);
  });

  it("#6634: a refused change is held, the page has the record as it is now, and Try again is on that one", async () => {
    const { page: here, engine, session } = await opened({ a: { reps: 1, kg: 50 } });
    // Another device was first, and this one hasn't heard.
    engine.take({ op: "update", id: "a", set: { reps: 5 }, was: { reps: 1 } });
    const n = here.write({ op: "update", id: "a", set: { reps: 2 } });
    await settled();
    expect(session.state).toMatchObject({ unsaved: 1, why: "It changed." });
    expect(here.reps()).toEqual([5]);
    expect(here.seen.replies.has(n)).toBe(false);
    session.retry();
    await settled();
    expect(engine.records.get("a")!.values).toEqual({ reps: 2, kg: 50 });
    // The engine keeps its refusal under the first id.
    expect(new Set(engine.writes.map(({ id }) => id)).size).toBe(2);
    expect(session.state).toMatchObject({ unsaved: 0, why: null });
    expect(here.seen.replies.get(n)).toEqual([]);
  });

  it("#6634: a refused entry keeps its record's id when it goes again", async () => {
    const { page: here, engine, session } = await opened();
    engine.next.write = () => Promise.resolve({ outcome: "refused", why: "Give its reps." });
    here.write(add(null));
    await settled();
    expect(session.state).toMatchObject({ unsaved: 1, why: "Give its reps." });
    session.retry();
    await settled();
    const ids = engine.writes.map(({ change }) => "ops" in change && change.ops[0]!.id);
    expect(engine.writes[0]!.id).not.toBe(engine.writes[1]!.id);
    expect(ids[0]).toBe(ids[1]);
    expect(engine.records.size).toBe(1);
  });

  it("#6634: a change of a record that is gone is refused at once", async () => {
    const { page: here, engine, session } = await opened();
    const n = here.write({ op: "update", id: "nowhere", set: { reps: 2 } });
    expect(here.seen.replies.get(n)).toBe("That entry isn't there any more.");
    expect([engine.writes.length, session.state.unsaved]).toEqual([0, 0]);
  });

  it("#6634: a write whose answer was lost goes once more by itself, under the same id, and is in once", async () => {
    const { page: here, engine, session, follow } = await opened();
    let lost = (_: AppWriteOutcome) => {};
    const { take } = engine;
    engine.next.write = () => {
      const { change } = engine.writes.at(-1)!;
      if ("ops" in change) take(change.ops[0]!);
      return new Promise((resolve) => (lost = resolve));
    };
    const n = here.write(add(8));
    await settled();
    follow(false);
    lost({ outcome: "unknown" });
    await settled();
    expect(session.state).toMatchObject({ connected: false, unsaved: 1 });
    follow();
    await settled();
    expect(session.state.unsaved).toBe(0);
    expect(here.reps()).toEqual([8]);
    expect(here.seen.replies.get(n)).toHaveLength(1);
    expect(new Set(engine.writes.map(({ id }) => id)).size).toBe(1);
  });

  it("#6634: one that is lost twice waits for the person, and still goes under its first id", async () => {
    const { page: here, engine, session } = await opened();
    const unknown = () => Promise.resolve({ outcome: "unknown" });
    engine.next.write = () => {
      engine.next.write = unknown;
      return unknown();
    };
    here.write(add(8));
    await settled();
    expect([engine.writes.length, session.state.unsaved]).toEqual([2, 1]);
    session.retry();
    await settled();
    expect(session.state.unsaved).toBe(0);
    expect(new Set(engine.writes.map(({ id }) => id)).size).toBe(1);
    expect(here.reps()).toEqual([8]);
  });

  it("#6634: offline sets go in once in order, even if the connection drops during the first send", async () => {
    const { page: here, engine, session, follow } = await opened();
    follow(false);
    const first = here.write(add(8));
    const second = here.write(add(6));
    expect(session.state.unsaved).toBe(2);
    expect(engine.writes).toEqual([]);
    const cut = () => {
      follow(false);
      return Promise.resolve({ outcome: "unknown" });
    };
    for (let n = 0; n < 2; n++) {
      engine.next.write = cut;
      follow();
      await settled();
      expect(session.state).toMatchObject({ connected: false, unsaved: 2 });
    }
    follow();
    await settled();
    const [one, two, three] = engine.writes;
    expect([two, three]).toEqual([one, one]);
    expect(engine.writes).toHaveLength(4);
    expect([here.reps(), session.state.unsaved]).toEqual([[8, 6], 0]);
    expect([...here.seen.replies.keys()]).toEqual([first, second]);
  });

  it("#7317: a wrong-list edit survives the editor clearing its form and a restart until Discard", async () => {
    let kept: string | null = null;
    const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
    const { engine, link, page: here, session } = await opened({ a: { note: "early" } }, { store });
    let note = "Meet at the lake";
    const submit = () => {
      const entry = here.items.get("a")!;
      const n = here.write(add(8), {
        op: "update",
        collection: "meals",
        id: entry.id,
        seen: entry.values,
        set: { note },
      });
      note = "";
      return n;
    };
    const n = submit();
    await settled();
    expect(note).toBe("");
    const held = {
      pending: 1,
      unsaved: 1,
      why: "That entry belongs to another list.",
      review: {
        canRetry: false,
        items: [
          { op: add(8) },
          {
            op: { op: "update", collection: "meals", set: { note: "Meet at the lake" } },
            now: { collection: "sets", values: { note: "early" } },
          },
        ],
      },
    };
    expect(session.state).toMatchObject(held);
    expect(here.replies.has(n)).toBe(false);
    expect(engine.writes).toEqual([]);
    session.close();
    const again = createAppSession({ appId: "app", gatewayId: "g", link, store });
    again.follow(known(engine.changed));
    await settled();
    expect(again.state).toMatchObject(held);
    again.retry();
    await settled();
    expect(again.state).toMatchObject(held);
    expect(engine.writes).toEqual([]);
    again.discard();
    expect(again.state.pending).toBe(0);
    expect(kept).toBeNull();
    expect(engine.records.get("a")!.values).toEqual({ note: "early" });
    expect(engine.records.size).toBe(1);
  });

  it("#7317: a restored edit for another list stays unsent even to an older engine", async () => {
    const edit = { op: "update", collection: "other", id: "a", was: { reps: 1 }, set: { reps: 2 } };
    const kept = JSON.stringify([{ id: "w", order: 1, change: { ops: [edit] } }]);
    const store = { read: () => kept, write: () => {} };
    const { engine, session } = await opened({ a: { reps: 1 } }, { store });
    expect(session.state).toMatchObject({ unsaved: 1, why: "That entry belongs to another list." });
    session.retry();
    await settled();
    expect(engine.writes).toEqual([]);
    expect(session.state.unsaved).toBe(1);
  });

  it("#7317: the original list stays on an offline update through restart and retry", async () => {
    let held: string | null = null;
    const store = { read: () => held, write: (value: string | null) => void (held = value) };
    const rows = { a: { reps: 1 } };
    const { page: here, engine, session, follow, link } = await opened(rows, { store });
    follow(false);
    const edit = { op: "update", id: "a", collection: "sets", set: { reps: 2 } };
    here.write({ ...edit, seen: { reps: 1 } });
    session.close();
    engine.take({ op: "update", id: "a", was: { reps: 1 }, set: { reps: 5 } });
    const again = createAppSession({ appId: "app", gatewayId: "g", link, store });
    again.follow(known(engine.changed));
    await settled();
    expect(again.state.unsaved).toBe(1);
    again.retry();
    await settled();
    expect(engine.writes.map(({ change }) => change)).toEqual([
      { ops: [{ ...edit, was: { reps: 1 } }] },
      { ops: [{ ...edit, was: { reps: 5 } }] },
    ]);
  });

  it("#6634: a conflicting offline edit waits for the person even through another reconnect", async () => {
    const { page: here, engine, session, follow } = await opened({ a: { reps: 1 } });
    follow(false);
    const n = here.write({ op: "update", id: "a", set: { reps: 2 } });
    engine.take({ op: "update", id: "a", was: { reps: 1 }, set: { reps: 5 } });
    follow();
    await settled();
    follow(false);
    follow();
    await settled();
    expect(session.state).toMatchObject({ unsaved: 1, why: "It changed." });
    expect(engine.writes).toHaveLength(1);
    expect(here.reps()).toEqual([5]);
    expect(here.seen.replies.has(n)).toBe(false);
    session.retry();
    await settled();
    expect(here.reps()).toEqual([2]);
    expect(engine.writes[1]!.id).not.toBe(engine.writes[0]!.id);
  });

  it.each(["reconnect", "restart"])(
    "#7873: after a %s, each edit following a discarded one waits for review and another entry saves",
    async (way) => {
      let kept: string | null = null;
      const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
      const {
        page: here,
        session,
        engine,
        link,
        follow,
      } = await opened({ a: { reps: 5 }, b: { reps: 10 } }, { store });
      follow(false);
      for (const reps of [6, 7, 8])
        here.write({ op: "update", id: "a", seen: { reps: 5 }, set: { reps } });
      here.write({ op: "update", id: "b", set: { reps: 11 } });
      session.discard();

      // The other device chose exactly the value discarded here. It was never shown here.
      engine.take({ op: "update", id: "a", was: { reps: 5 }, set: { reps: 6 } });
      let back = session;
      if (way === "restart") {
        session.close();
        back = createAppSession({ appId: "app", gatewayId: "g", link, store });
      }
      back.follow(known(engine.changed));
      await settled();
      expect(engine.records.get("b")!.values.reps).toBe(11);
      expect(engine.writes).toHaveLength(1);
      for (const reps of [7, 8]) {
        expect(engine.records.get("a")!.values.reps).toBe(reps - 1);
        expect(back.state).toMatchObject({
          why: "An earlier change was discarded. Check this one.",
          review: {
            canRetry: true,
            items: [{ now: { values: { reps: reps - 1 } }, op: { set: { reps } } }],
          },
        });
        back.retry();
        await settled();
      }
      expect(engine.records.get("a")!.values.reps).toBe(8);
      expect(engine.writes).toHaveLength(3);
      expect(kept).toBeNull();
    },
  );

  it("#7873: discarding the second of three edits leaves the first on its way and the third for review", async () => {
    const { page: here, session, engine, follow } = await opened({ a: { reps: 5 } });
    let answer = (_: AppWriteOutcome) => {};
    engine.next.write = () => new Promise((resolve) => (answer = resolve));
    const edit = (reps: number) => here.write({ op: "update", id: "a", set: { reps } });
    const first = edit(6);
    follow(false);
    const second = edit(7);
    const third = edit(8);
    session.discard();
    expect(here.replies.get(second)).toBe("The entry was discarded.");
    answer(engine.take({ op: "update", id: "a", was: { reps: 5 }, set: { reps: 6 } }));
    await settled();
    engine.take({ op: "update", id: "a", was: { reps: 6 }, set: { reps: 7 } });
    follow();
    await settled();
    expect(here.replies.get(first)).toEqual([]);
    expect(here.replies.has(third)).toBe(false);
    expect(here.reps()).toEqual([7]);
    expect(session.state.why).toBe("An earlier change was discarded. Check this one.");
    session.discard();
    expect(here.replies.get(third)).toBe("The entry was discarded.");
    expect(engine.writes).toHaveLength(1);
  });

  it("#7873: discarding a held edit in the middle lets an earlier queued edit of the same entry save", async () => {
    const { page: here, session, engine, follow } = await opened({ a: { reps: 5 } });
    follow(false);
    const edit = (reps: number) => ({ op: "update", id: "a", set: { reps } });
    here.write(edit(6));
    // The middle edit needs review first because it also changes a missing entry.
    const middle = here.write(edit(7), { ...edit(7), id: "gone", seen: { reps: 5 } });
    here.write(edit(8));
    session.discard();
    expect(here.replies.get(middle)).toBe("The entry was discarded.");
    follow();
    await settled();
    expect(engine.writes).toHaveLength(1);
    expect(here.reps()).toEqual([6]);
    expect(session.state).toMatchObject({
      unsaved: 1,
      why: "An earlier change was discarded. Check this one.",
      review: { items: [{ op: { set: { reps: 8 } } }] },
    });
  });

  it("#6634: discarding lets go of what is held alone, and its page hears of it", async () => {
    const { page: here, engine, session, follow } = await opened();
    follow(false);
    const n = here.write(add(8));
    session.discard();
    expect(session.state.unsaved).toBe(0);
    expect(here.seen.replies.get(n)).toBe("The entry was discarded.");
    follow();
    session.retry();
    await settled();
    expect(engine.writes).toEqual([]);
  });

  it("#6634: a page that starts again loses no write, and hears no answer to the one before it", async () => {
    const { page: first, engine, session } = await opened();
    let answer = (_: undefined) => {};
    engine.next.write = () => new Promise((resolve) => (answer = resolve));
    const n = first.write(add(8));
    await settled();
    first.frame.close();
    const second = page(session);
    answer(undefined);
    await settled();
    expect(second.reps()).toEqual([8]);
    expect([first.seen.replies.has(n), second.seen.replies.size]).toEqual([false, 0]);
    first.write(add(9));
    await settled();
    expect(engine.records.size).toBe(1);
  });

  it("#6634: two frames of one app show each other's entries, and each hears its own answers", async () => {
    const { page: chat, session } = await opened();
    const large = page(session);
    chat.write(add(1));
    large.write(add(2));
    await settled();
    expect([chat.reps(), large.reps()]).toEqual([
      [1, 2],
      [1, 2],
    ]);
    expect([chat.seen.replies.size, large.seen.replies.size]).toEqual([1, 1]);
  });

  it("#6634: an app that is gone answers every write, shows nothing and asks nothing more", async () => {
    const kept: (string | null)[] = [];
    const store = { read: () => null, write: (value: string | null) => void kept.push(value) };
    const { page: here, engine, session, follow } = await opened({ a: { reps: 1 } }, { store });
    engine.next.write = () => NEVER;
    const n = here.write(add(8));
    await settled();
    session.follow(known(null));
    await settled();
    expect(session.state).toMatchObject({ status: "closed", connected: false, unsaved: 0 });
    expect([here.reps(), here.seen.replies.get(n)]).toEqual([
      [],
      "This app isn't available any more.",
    ]);
    const { length } = engine.writes;
    here.write(add(9));
    follow();
    session.retry();
    await settled();
    expect([engine.writes.length, session.state.status]).toEqual([length, "closed"]);
    // An app put back has the entry again.
    expect(kept.at(-1)).toContain('"reps":8');
  });

  it("#6634: a list not here yet, or another engine's, closes nothing", async () => {
    const { session } = await opened({ a: { reps: 1 } });
    const { apps: _none, ...waiting } = known(1);
    session.follow(waiting);
    expect(session.state).toMatchObject({ status: "ready", connected: false });
    session.follow(known(null, true, "another"));
    expect(session.state).toMatchObject({ status: "ready", connected: false });
  });

  it("#6634: writes that weren't in come back after the host restarts, and what is not one doesn't", async () => {
    let held: string | null = null;
    const store = { read: () => held, write: (value: string | null) => void (held = value) };
    const { page: here, session, follow, engine, link } = await opened({}, { store });
    follow(false);
    here.write(add(8));
    session.close();
    expect(held).not.toBeNull();
    const again = createAppSession({ appId: "app", gatewayId: "g", link, store });
    expect(again.state.unsaved).toBe(1);
    again.follow(known(0, false));
    await settled();
    expect(engine.writes).toEqual([]);
    const [{ id, change }] = JSON.parse(held!);
    again.follow(known(0));
    await settled();
    expect(engine.writes).toEqual([{ id, change }]);
    expect([engine.records.size, held]).toEqual([1, null]);
    for (const wrong of ["{", "7", '[{"id":"w","change":{"ops":[{"op":"drop"}]}}]']) {
      held = wrong;
      expect(createAppSession({ appId: "app", gatewayId: "g", link, store }).state.unsaved).toBe(0);
    }
  });

  it("#6634: anything a page says in another shape reaches no engine", async () => {
    const { page: here, engine } = await opened({ a: { reps: 1 } });
    const refused = [
      ...[null, {}, { reps: [] }, { reps: 1, kg: 50 }].map((seen) => [
        { op: "update", id: "a", set: { reps: 3 }, seen },
      ]),
      [],
      [{ op: "drop", id: "a" }],
      [{ op: "add", collection: "sets", values: { id: "mine" } }],
      [{ op: "add", collection: "Sets", values: {} }],
      [{ op: "add", collection: "sets", values: { note: "n".repeat(4_001) } }],
      [{ op: "add", collection: "sets", values: { deep: {} } }],
      [{ op: "update", id: "a", set: null }],
      Array.from({ length: MAX_APP_OPS + 1 }, () => add(1)),
    ];
    refused.forEach((ops) => expect(here.seen.replies.has(here.write(...ops))).toBe(true));
    for (const appWrite of [null, 7, { ops: [add(1)] }, { n: "1", ops: [add(1)] }])
      here.frame.receive({ appWrite });
    here.write({ ...add(1), id: "a", appId: "another", revision: 9 });
    await settled();
    expect(engine.writes).toHaveLength(1);
    const { change } = engine.writes[0]!;
    const [op] = "ops" in change ? change.ops : [];
    expect(Object.keys(op!).sort()).toEqual(["collection", "id", "op", "values"]);
    expect(op!.id).not.toBe("a");
  });

  it("#6634: a page that writes without end is stopped, and can write again later", async () => {
    const { page: here, engine } = await opened();
    for (let n = 0; n < 300; n++) {
      here.write(add(n));
      await settled();
    }
    expect(engine.records.size).toBe(200);
    await vi.advanceTimersByTimeAsync(10_000);
    here.write(add(1));
    await settled();
    expect(engine.records.size).toBe(201);
  });

  it("#7993: five short fields can be too long together, while an invalid field needs the bot", async () => {
    const { page: here } = await opened();
    const result = vi.fn();
    const values = Object.fromEntries(
      ["a", "b", "c", "d", "e"].map((key) => [key, "x".repeat(4000)]),
    );
    for (const op of [
      { op: "add", collection: "sets", values },
      { op: "update", id: "row", set: values },
    ]) {
      here.frame.receive({ appWrite: { n: 1, ops: [op] }, result });
      expect(result).toHaveBeenLastCalledWith(
        "This entry is too long in total. Split it into smaller entries.",
      );
    }
    here.frame.receive({ appWrite: { n: 2, ops: [add({})] }, result });
    expect(result).toHaveBeenLastCalledWith(
      "This app tried to save something it can't. Ask its bot to fix it.",
    );
  });

  it("#7993: a bad entry or a full queue reports the refusal locally and never sends it", async () => {
    const { page: here, session, follow, engine } = await opened();
    follow(false);
    const result = vi.fn();
    const submit = (n: number, value: unknown) =>
      here.frame.receive({ appWrite: { n, ops: [add(value)] }, result });
    submit(1, "x".repeat(4001));
    expect(result).toHaveBeenCalledWith(expect.stringContaining("4,000"));
    submit(2, "good");
    for (let n = 0; n < 199; n++) here.write(add(n));
    await vi.advanceTimersByTimeAsync(10_000);
    submit(202, "no room");
    expect(result).toHaveBeenLastCalledWith("Too many entries are waiting to be saved.");
    expect(session.state.pending).toBe(200);
    here.frame.close();
    follow();
    await settled();
    expect(result.mock.calls).toHaveLength(3);
    expect(result).toHaveBeenLastCalledWith(undefined);
    expect(engine.writes).toHaveLength(200);
    expect([...engine.records.values()].map((record) => record.values.reps)).toEqual([
      "good",
      ...Array.from({ length: 199 }, (_, n) => n),
    ]);
  });

  it("#6634: at most 200 writes wait", async () => {
    const { page: here, session, follow } = await opened();
    follow(false);
    for (let n = 0; n < 199; n++) here.write(add(n));
    await vi.advanceTimersByTimeAsync(10_000);
    for (let n = 0; n < 2; n++) here.write(add(n));
    expect(session.state.unsaved).toBe(200);
    expect(here.seen.replies.size).toBe(1);
  });
});

describe("an app that was a page", () => {
  it("#6634: successive edits keep the values they started from", async () => {
    const { page: here, engine, session, follow } = await opened({}, { values: [["a", "1"]] });
    expect(session.values()).toEqual([["a", "1"]]);
    let answer = (_: undefined) => {};
    engine.next.write = () => new Promise((resolve) => (answer = resolve));
    here.frame.receive({ kept: [["a", "2"]] });
    await settled();
    here.frame.receive({ kept: [["a", "3"]] });
    here.frame.receive({ kept: [["a", "4"]] });
    answer(undefined);
    await settled();
    expect(engine.writes.map(({ change }) => change)).toEqual([
      { was: [["a", "1"]], set: [["a", "2"]] },
      { was: [["a", "2"]], set: [["a", "4"]] },
    ]);
    follow(false);
    here.frame.receive({ kept: [["a", "5"]] });
    here.frame.receive({ kept: [] });
    expect(session.state.unsaved).toBe(1);
    follow();
    await settled();
    expect([engine.values, session.values(), session.state.unsaved]).toEqual([[], [], 0]);
  });

  it("#7032: a reopened page sends only offline edits", async () => {
    let kept: string | null = null;
    const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
    const initial: PageValues = [
      ["list", "[false,false]"],
      ["note", "home"],
      ["old", "x"],
    ];
    const first = await opened({}, { values: initial, store });
    first.follow(false);
    first.page.frame.receive({
      kept: [
        ["list", "[true,false]"],
        ["note", "home"],
      ],
    });
    first.session.close();
    const again = await opened(
      {},
      {
        values: [
          ["list", "[false,true]"],
          ["note", "away"],
          ["old", "x"],
        ],
        store,
      },
    );
    expect(again.engine.writes[0]?.change).toEqual({
      was: [
        ["list", "[false,false]"],
        ["old", "x"],
      ],
      set: [["list", "[true,false]"]],
    });
    expect(again.session.values()).toEqual([
      ["list", "[true,true]"],
      ["note", "away"],
    ]);
    expect(kept).toBeNull();
  });

  it.each([true, false])(
    "#7032: a full restored queue never folds a new edit into an old one (fresh %s)",
    async (fresh) => {
      const value = (n: number): PageValues => [["n", String(n)]];
      let kept: string | null = JSON.stringify(
        Array.from({ length: 200 }, (_, i) => ({
          id: String(i),
          order: i,
          fresh,
          change: { before: value(i), values: value(i + 1) },
        })),
      );
      const store = { read: () => kept, write: (next: string | null) => void (kept = next) };
      const { link } = fakeEngine();
      link.values = () => NEVER;
      const session = createAppSession({
        appId: "app",
        gatewayId: "g",
        link,
        store,
        values: value(0),
      });
      session.follow(known(0));
      const here = page(session);
      here.frame.receive({ kept: value(201) });
      expect(session.values()).toEqual(value(200));
      expect(session.state.why).toContain("not saved");
      expect(here.seen.version).toBe(1);
      here.frame.receive({ edited: true });
      here.frame.receive({ kept: value(102) });
      expect(here.seen.version).toBe(1);
      expect(here.seen.refresh).toBeTypeOf("function");
    },
  );

  it("#7032: a new copy gets the saved values while an older copy keeps its draft", async () => {
    const { session, engine, page: chat } = await opened({}, { values: [["name", "Pear"]] });
    chat.frame.receive({ edited: true });
    engine.values = [["name", "Plum"]];
    session.follow(known(1));
    await settled();
    expect(chat.seen.refresh).toBeTypeOf("function");
    expect(chat.seen.version).toBe(0);
    expect(session.values()).toEqual(engine.values);
    const app = page(session);
    app.frame.receive({ kept: [["name", "Apple"]] });
    await settled();
    expect(engine.values).toEqual([["name", "Apple"]]);
  });

  it("#7032: different offline edits in chat and Apps are both visible on reopening", async () => {
    let kept: string | null = null;
    const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
    const { session, page: chat, follow } = await opened({}, { values: [], store });
    const app = page(session);
    follow(false);
    chat.frame.receive({ kept: [["note", "check list"]] });
    app.frame.receive({ kept: [["packed", "true"]] });
    session.close();
    const { link } = fakeEngine();
    const again = createAppSession({ appId: "app", gatewayId: "g", link, values: [], store });
    expect(again.values()).toEqual([
      ["note", "check list"],
      ["packed", "true"],
    ]);
  });

  it.each(["refresh", "discard"])(
    "#7032: %s in Apps leaves the chat's draft and its own Refresh offer",
    async (action) => {
      const { session, engine, page: chat } = await opened({}, { values: [["note", "initial"]] });
      const app = page(session);
      chat.frame.receive({ edited: true });
      engine.values = [["note", "elsewhere"]];
      if (action === "discard") {
        app.frame.receive({ kept: [["note", "refused"]] });
        await settled();
        expect(session.state.why).toBe(PAGE_CHANGED);
        session.discard();
      } else {
        app.frame.receive({ edited: true });
        session.follow(known(1));
        await settled();
        app.seen.refresh!();
      }
      expect(chat.seen.version).toBe(0);
      expect(chat.seen.refresh).toBeTypeOf("function");
      expect(app.seen.version).toBe(1);
      expect(app.seen.refresh).toBeNull();
      expect(session.values()).toEqual(engine.values);
      chat.frame.receive({ kept: [["note", "draft"]] });
      await settled();
      expect(session.state.why).toBe(PAGE_CHANGED);
      expect(engine.values).toEqual([["note", "elsewhere"]]);
    },
  );

  it("#7032: a cleared field keeps Refresh in view while focus holds the old page", async () => {
    const { session, engine, page: here } = await opened({}, { values: [] });
    here.frame.receive({ edited: true });
    engine.values = [["packed", "10"]];
    session.follow(known(1));
    await settled();
    expect(here.seen.refresh).toBeTypeOf("function");
    here.frame.receive({ editing: true });
    here.frame.receive({ edited: false });
    expect(here.seen).toMatchObject({ refresh: expect.any(Function), version: 0 });
    here.frame.receive({ editing: false });
    expect(here.seen).toMatchObject({ refresh: null, version: 1 });
    expect(session.values()).toEqual(engine.values);
  });

  it.each([false, true])(
    "#7032: a restart keeps a pending page write after a refresh offer (pressed %s)",
    async (pressed) => {
      let kept: string | null = null;
      const store = { read: () => kept, write: (next: string | null) => void (kept = next) };
      const { session, engine, page: here, link } = await opened({}, { store, values: [] });
      here.frame.receive({ edited: true });
      engine.values = [["away", "1"]];
      session.follow(known(1));
      await settled();
      expect(here.seen.refresh).toBeTypeOf("function");
      engine.next.write = () => NEVER;
      here.frame.receive({ kept: [["note", "here"]] });
      if (pressed) here.seen.refresh!();
      else expect(here.seen.refresh).toBeTypeOf("function");
      expect(here.seen.version).toBe(0);
      session.close();
      const again = createAppSession({
        appId: "app",
        gatewayId: "g",
        link,
        store,
        values: engine.values,
      });
      again.follow(known(1));
      await settled();
      expect(again.values()).toEqual([
        ["away", "1"],
        ["note", "here"],
      ]);
      expect(kept).toBeNull();
    },
  );

  it("#7032: combining an offline edit in shared storage replaces only the last id", async () => {
    let kept: string | null = null;
    const store = {
      read: () => kept,
      write: (next: string | null) => void (kept = next),
      current: vi.fn(() => true).mockReturnValueOnce(false),
    };
    const { page: here, follow } = await opened({}, { values: [], store });
    follow(false);
    const edit = (name: string) => here.frame.receive({ kept: [["name", name]] });
    edit("Pear");
    edit("Plum");
    const [first, second] = JSON.parse(kept!);
    edit("Apple");
    const writes = JSON.parse(kept!);
    expect(writes[1].id).not.toBe(second.id);
    expect(writes).toMatchObject([
      first,
      { change: { before: [["name", "Pear"]], values: [["name", "Apple"]] } },
    ]);
  });

  it.each(["add", "remove"])("#7032: undoing a shared %s keeps both writes", async (action) => {
    const fruit: PageValues = [["name", "Pear"]];
    const initial = action === "add" ? [] : fruit;
    const next = action === "add" ? fruit : [];
    let kept: string | null = null;
    const store = {
      read: () => kept,
      write: (value: string | null) => void (kept = value),
      current: () => true,
    };
    const { page: here, follow } = await opened({}, { values: initial, store });
    follow(false);
    here.frame.receive({ kept: next });
    here.frame.receive({ kept: initial });
    expect(JSON.parse(kept!)).toMatchObject([
      { change: { before: initial, values: next } },
      { change: { before: next, values: initial } },
    ]);
  });

  it("#7032: offline edits sent by another tab end up saved or held for review", async () => {
    for (let seed = 1; seed <= 700; seed++) {
      let state = seed * 7032;
      const pick = (n: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return Math.floor((state / 2 ** 32) * n);
      };
      let text = "";
      const ticks = [false, false];
      const items = new Set<number>();
      const done = new Set<number>();
      const notes = new Set([0, 1]);
      const list = (ids: Set<number>) => JSON.stringify([...ids].map((id) => ({ id })));
      const values = (): PageValues => [
        ["text", text],
        ["ticks", JSON.stringify(ticks)],
        ["items", list(items)],
        ["done", list(done)],
        ["notes", list(notes)],
      ];
      const edits = [values()];
      const count = 1 + pick(5);
      const sent = 1 + pick(count);
      for (let i = 0; i < count; i++) {
        const key = pick(4);
        const index = pick(2);
        if (key === 0) text = index === 1 && text ? text.slice(0, -1) : text + "x";
        else if (key === 1) ticks[index] = !ticks[index];
        else if (key === 3) {
          if (!notes.delete(index)) notes.add(index);
        } else if (done.delete(index)) items.add(index);
        else if (!items.delete(index)) items.add(index);
        else if (pick(2)) done.add(index);
        edits.push(values());
      }

      for (const first of [true, false]) {
        const { engine, link } = fakeEngine();
        engine.values = edits[0]!;
        const shared = new Map<string, { id: string }>();
        function tab(connection: AppLink) {
          let seen = [...shared.keys()];
          const store = {
            read: () => JSON.stringify([...shared.values()]),
            current: (id: string) => shared.has(id),
            write(kept: string | null) {
              const next: { id: string }[] = JSON.parse(kept ?? "[]");
              for (const id of seen) if (!next.some((entry) => entry.id === id)) shared.delete(id);
              for (const entry of next) if (!seen.includes(entry.id)) shared.set(entry.id, entry);
              seen = next.map(({ id }) => id);
            },
          };
          return createAppSession({
            appId: "app",
            gatewayId: "g",
            values: engine.values,
            link: connection,
            store,
          });
        }
        const a = tab(link);
        const { frame } = page(a);
        for (const kept of edits.slice(1, sent + 1)) frame.receive({ kept });
        const reply = Promise.withResolvers<void>();
        const b = tab({
          ...link,
          async write(id, change) {
            const answer = await link.write(id, change);
            await reply.promise;
            return answer;
          },
        });
        b.follow(known(0));
        await settled();
        for (const kept of edits.slice(sent + 1)) frame.receive({ kept });
        const reconnect = () => a.follow(known(0));
        const order = first ? [reply.resolve, reconnect] : [reconnect, reply.resolve];
        for (const resume of order) {
          resume();
          await settled();
        }
        if (!a.state.review?.canRetry && !b.state.review?.canRetry)
          expect(engine.values, `seed ${seed}, other tab first: ${first}`).toEqual(edits.at(-1));
        a.close();
        b.close();
      }
    }
  });

  it("#7032: restarting offline preserves every restored write before a later undo", async () => {
    let kept: string | null = null;
    const store = { read: () => kept, write: (next: string | null) => void (kept = next) };
    const { link } = fakeEngine();
    const start = () => createAppSession({ appId: "app", gatewayId: "g", link, store, values: [] });
    const first = start();
    link.write = () => NEVER;
    first.follow(known(0));
    await settled();
    const edit = page(first);
    edit.frame.receive({ kept: [["n", "1"]] });
    edit.frame.receive({ kept: [["n", "2"]] });
    first.close();
    const next = start();
    page(next).frame.receive({ kept: [["n", "1"]] });
    expect(JSON.parse(kept!)).toMatchObject([
      { change: { before: [], values: [["n", "1"]] } },
      { change: { before: [["n", "1"]], values: [["n", "2"]] } },
      { change: { before: [["n", "2"]], values: [["n", "1"]] } },
    ]);
  });

  it("#7032: a merged page over the limit leaves the edit unsaved on this device", async () => {
    const { engine, session, page: here } = await opened({}, { values: [] });
    engine.values = [["a", "1"]];
    const mine = [["b", "x".repeat(32767)]];
    here.frame.receive({ kept: mine });
    await settled();
    expect(session.state).toMatchObject({ unsaved: 1, why: "A page keeps at most 32 KB of text." });
    expect(session.values()).toEqual(mine);
    expect(engine.values).toEqual([["a", "1"]]);
  });

  it.each([null, PAGE_UPDATE])(
    "#7032: a whole page from an older app waits for review before retry (%s)",
    async (refused) => {
      const values: PageValues = [["note", "new"]];
      const mine: PageValues = [["note", "old"]];
      let kept: string | null = JSON.stringify([
        { id: "older", change: { values: mine }, refused },
      ]);
      const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
      expect(hasQueuedAppWrites(kept)).toBe(false);
      const { engine, session } = await opened({}, { values, store });
      expect(engine.writes).toEqual([]);
      expect(session.values()).toEqual(mine);
      expect(session.state.review?.page).toEqual({ before: values, values: mine });
      session.retry(session.state);
      await settled();
      expect(engine.writes[0]?.change).toEqual({ was: values, set: mine });
      expect(engine.values).toEqual(mine);
      expect(kept).toBeNull();
    },
  );

  it("#7032: an offline undo follows a tick whose reply was lost", async () => {
    const values: PageValues = [["item", "0"]];
    const { engine, link, page: here, follow, session } = await opened({}, { values });
    const send = link.write;
    link.write = async (id, change) => {
      const answer = await send(id, change);
      if (engine.writes.length !== 1) return answer;
      follow(false);
      return { outcome: "unknown" };
    };
    here.frame.receive({ kept: [["item", "1"]] });
    await settled();
    expect(engine.values).toEqual([["item", "1"]]);
    here.frame.receive({ kept: values });
    follow();
    await settled();
    expect(engine.values).toEqual(values);
    expect(engine.writes[1]).toEqual(engine.writes[0]);
    expect(engine.writes[2]!.id).not.toBe(engine.writes[0]!.id);
    expect(session.state.pending).toBe(0);
  });

  it.each(["retry", "discard"] as const)(
    "#7032: ten offline additions survive a conflict and restart until %s",
    async (action) => {
      let kept: string | null = null;
      const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
      const list = (n: number): PageValues => [
        ["list", JSON.stringify(Array.from({ length: n }, (_, i) => i))],
      ];
      const first = await opened({}, { values: list(0), store });
      first.follow(false);
      for (let n = 1; n <= 10; n++) first.page.frame.receive({ kept: list(n) });
      first.engine.values = [["list", '["away"]']];
      first.follow();
      await settled();
      expect(first.session.state).toMatchObject({ pending: 1, unsaved: 1, why: PAGE_CHANGED });
      first.session.close();
      const again = await opened({}, { values: first.engine.values, store });
      expect(again.session.values()).toEqual(list(10));
      expect(again.engine.writes).toEqual([]);
      const shown = again.session.state;
      expect(shown.review?.canRetry).toBe(true);
      const newest: PageValues = [
        ["list", '["newer"]'],
        ["note", "keep"],
      ];
      again.engine.values = newest;
      again.session.follow(known(1));
      await settled();
      again.session[action](shown);
      expect(again.session.state.unsaved).toBe(1);
      again.session[action](again.session.state);
      await settled();
      const expected = action === "retry" ? [...list(10), ["note", "keep"]] : newest;
      expect(again.engine.values).toEqual(expected);
      expect(again.session.values()).toEqual(expected);
      expect(kept).toBeNull();
    },
  );

  it("#7032: another device changing the item during retry leaves it for review again", async () => {
    const { session, engine, page: here } = await opened({}, { values: [] });
    engine.values = [["note", "away"]];
    here.frame.receive({ kept: [["note", "here"]] });
    await settled();
    const shown = session.state;
    engine.values = [["note", "later"]];
    session.retry(shown);
    await settled();
    expect(session.state.review?.page?.before).toEqual(engine.values);
    expect(session.values()).toEqual([["note", "here"]]);
    session.discard(session.state);
    expect(session.values()).toEqual([["note", "later"]]);
  });

  it("#7032: discarding a refused page edit leaves its later edit for a separate review", async () => {
    const { session, engine, page: here, follow } = await opened({}, { values: [] });
    engine.values = [["note", "away"]];
    here.frame.receive({ kept: [["note", "first"]] });
    await settled();
    expect(session.state.why).toBe(PAGE_CHANGED);
    follow(false);
    here.frame.receive({ kept: [["note", "later"]] });
    expect(session.state.unsaved).toBe(2);
    session.discard(session.state);
    follow();
    await settled();
    expect(engine.writes).toHaveLength(1);
    expect(session.state.review?.page).toEqual({
      before: [["note", "away"]],
      values: [["note", "later"]],
    });
    session.retry(session.state);
    await settled();
    expect(engine.values).toEqual([["note", "later"]]);
    expect(session.state.pending).toBe(0);
  });

  it("#7032: discarding a refused save waits for Refresh when another field has a draft", async () => {
    const { session, engine, page: here } = await opened({}, { values: [] });
    engine.values = [["note", "away"]];
    here.frame.receive({ kept: [["note", "here"]] });
    await settled();
    expect(session.state.why).toBe(PAGE_CHANGED);
    here.frame.receive({ edited: true });
    session.discard();
    expect(session.state.unsaved).toBe(0);
    expect(here.seen.version).toBe(0);
    here.seen.refresh!();
    expect(here.seen).toMatchObject({ refresh: null, version: 1 });
    expect(session.values()).toEqual(engine.values);
  });

  it("#6634: discarding returns the page to the last values the engine took", async () => {
    const { page: here, session, follow } = await opened({}, { values: [["a", "1"]] });
    here.frame.receive({ kept: [["a", "2"]] });
    await settled();
    follow(false);
    here.frame.receive({ kept: [["a", "3"]] });
    session.discard();
    expect(session.values()).toEqual([["a", "2"]]);
  });

  it("#6634: any other app keeps nothing there", async () => {
    const { page: here, engine } = await opened();
    here.frame.receive({ kept: [["a", "2"]] });
    await settled();
    expect(engine.writes).toEqual([]);
  });
});

describe("a version being tried", () => {
  const field = { key: "rest", label: "Rest", type: "number", default: 90 } as const;
  const trial = [{ key: "sets", label: "Sets", one: "set", fields: [field] }];

  it.each(["live", "preview"])(
    "#7317: a %s app leaves both lists unchanged when the entry belongs to another list",
    async (mode) => {
      const lists = [...trial, { ...trial[0]!, key: "other" }];
      const {
        page: here,
        engine,
        session,
      } = await opened({ a: { rest: 30 } }, mode === "preview" ? { trial: lists } : {});
      const update = { op: "update", id: "a", collection: "other", set: { rest: 60 } };
      for (const op of [update, { ...update, seen: { rest: 30 } }]) {
        const n = here.write(add(8), op);
        await settled();
        if (mode === "preview") {
          expect(here.replies.get(n)).toBe("That entry belongs to another list.");
        } else {
          expect(session.state.review?.canRetry).toBe(false);
          expect(session.state.why).toBe("That entry belongs to another list.");
          session.discard();
          expect(here.replies.get(n)).toBe("The entry was discarded.");
        }
        expect(here.items.size).toBe(1);
        expect(here.items.get("a")!.values.rest).toBe(30);
        expect(engine.writes).toEqual([]);
        expect(session.state.pending).toBe(0);
      }
      const n = here.write({ ...update, collection: "sets" });
      await settled();
      expect(here.replies.get(n)).toEqual([]);
      expect(here.items.get("a")!.values.rest).toBe(60);
    },
  );

  it("#6634: it runs on a copy with its new fields, and nothing it writes leaves", async () => {
    const { page: here, engine, session, follow } = await opened({ a: { reps: 1 } }, { trial });
    expect(here.seen.items.get("a")!.values).toEqual({ rest: 90, reps: 1 });
    const n = here.write({ ...add(8), values: { reps: 8, rest: "" } });
    const [id] = here.seen.replies.get(n) as string[];
    here.write({ op: "update", id, set: { reps: 9 } });
    here.write({ op: "remove", id: "a" });
    expect([...here.seen.items.values()].map(({ values }) => values)).toEqual([
      { rest: 90, reps: 9 },
    ]);
    expect([engine.writes, [...engine.records.keys()], session.state.unsaved]).toEqual([
      [],
      ["a"],
      0,
    ]);
    engine.take({ op: "add", id: "b", collection: "sets", values: { reps: 2 } });
    follow();
    follow(false);
    follow();
    await settled();
    expect(here.reps()).toEqual([9]);
  });
});

it("#7302: Try again changes just the shown entry and keeps the other comparison through a restart", async () => {
  let kept: string | null = null;
  const store = { read: () => kept, write: (value: string | null) => void (kept = value) };
  const {
    engine,
    link,
    session,
    page: here,
    follow,
  } = await opened(
    {
      a: { day: "Monday", reps: 1 },
      b: { day: "Tuesday", reps: 2 },
    },
    { store },
  );
  follow(false);
  for (const [id, reps] of [
    ["a", 1],
    ["b", 2],
  ] as const) {
    here.write({ op: "update", id, set: { reps: reps + 2 } });
    engine.take({ op: "update", id, was: { reps }, set: { reps: reps + 4 } });
  }
  follow();
  await settled();
  const shown = session.state;
  expect(shown).toMatchObject({
    unsaved: 2,
    review: { items: [{ now: { values: { day: "Monday", reps: 5 } }, op: { set: { reps: 3 } } }] },
  });
  session.retry(shown);
  await settled();
  expect(engine.records.get("a")!.values.reps).toBe(3);
  expect(engine.records.get("b")!.values.reps).toBe(6);
  expect(engine.writes).toHaveLength(3);
  expect(JSON.parse(kept!)).toMatchObject([{ change: { ops: [{ id: "b", was: { reps: 2 } }] } }]);
  session.retry(shown);
  session.discard(shown);
  expect(session.state.unsaved).toBe(1);
  session.close();
  const again = createAppSession({ gatewayId: "g", appId: "app", link, store });
  again.follow(known(engine.changed));
  await settled();
  expect(again.state.review?.items).toMatchObject([
    { now: { values: { day: "Tuesday", reps: 6 } } },
  ]);
  again.retry(again.state);
  await settled();
  expect(engine.records.get("b")!.values.reps).toBe(4);
  expect(kept).toBeNull();
});

it("#7302: a newer value must be shown before a retry can replace it", async () => {
  const { engine, session, page: here, follow } = await opened({ a: { reps: 1 }, b: { reps: 1 } });
  for (const id of ["a", "b"]) {
    engine.take({ op: "update", id, was: { reps: 1 }, set: { reps: 3 } });
    here.write({ op: "update", id, set: { reps: 2 } });
  }
  await settled();
  const first = session.state;
  engine.take({ op: "update", id: "a", was: { reps: 3 }, set: { reps: 4 } });
  follow();
  await settled();
  session.retry(first);
  await settled();
  expect(engine.writes).toHaveLength(2);
  expect(session.state.review?.items).toMatchObject([{ now: { values: { reps: 4 } } }]);
  session.discard(session.state);
  expect(session.state.review?.items).toMatchObject([{ op: { id: "b" } }]);
  expect(engine.records.get("a")!.values.reps).toBe(4);
});

it.each(["alone", "in a batch"])(
  "#7302: a refused deletion %s shows the current entry and cannot be retried",
  async (kind) => {
    const {
      engine,
      session,
      page: here,
      follow,
    } = await opened({ a: { reps: 1 }, b: { reps: 2 } });
    follow(false);
    const remove = { op: "remove", id: "a" };
    const update = { op: "update", id: "b", set: { reps: 3 } };
    const n = here.write(...(kind === "alone" ? [remove] : [remove, update]));
    engine.take({ op: "update", id: "a", was: { reps: 1 }, set: { reps: 4 } });
    follow();
    await settled();
    expect(session.state.review?.canRetry).toBe(false);
    expect(session.state.review?.items[0]?.now?.values.reps).toBe(4);
    session.retry(session.state);
    await settled();
    expect(engine.writes).toHaveLength(1);
    expect(engine.records.get("b")?.values.reps).toBe(2);
    session.discard(session.state);
    expect(here.seen.replies.get(n)).toBe("The entry was discarded.");
    here.write(remove);
    await settled();
    expect(engine.records.has("a")).toBe(false);
    expect(engine.records.get("b")?.values.reps).toBe(2);
  },
);
