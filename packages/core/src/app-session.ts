// One app open on a device, for the desktop and the iPhone alike: the host's side of the page's
// `app` (packages/engine/pages/worker.js). It holds the app's records as the engine has them,
// follows their changes, and carries what the page writes to the engine. A page never says which
// app it is, and nothing here lets it ask for anything else.
//
// A write keeps its id through a disconnect or restart. Only the person retries a refusal.
// The page's promise waits so a form keeps what was typed until its entry is in or let go.
import {
  APP_TEXT_MAX_CHARS,
  MAX_APP_OPS,
  appOpsOf,
  isAppKey,
  pageValuesOf,
  type AppChangesRead,
  type AppCollection,
  type AppOp,
  type AppRecord,
  type AppRecordsPage,
  type AppValues,
  type AppWriteOutcome,
  type PageValues,
} from "./apps.ts";
import { randomId } from "./bytes.ts";
import { asRecord } from "./mapping.ts";
import type { ClawtrateState } from "./types.ts";

/** What a write sets: some of the records, or all a page that became an app keeps. */
export type AppWriteChange = { ops: AppOp[] } | { values: PageValues };

/** The session's way to the engine, each one bridge command. */
export interface AppLink {
  records(after?: string): Promise<AppRecordsPage>;
  changes(after: number): Promise<AppChangesRead>;
  write(writeId: string, change: AppWriteChange): Promise<AppWriteOutcome>;
}

/** A record as a page reads it, its values beside these once it is there. */
export interface PageRecord {
  id: string;
  collection: string;
  values: AppValues;
  createdAt: number;
  updatedAt: number;
  /** Who changed it last. */
  by: { kind: "person" | "bot"; name: string; you?: true };
}

/** What the host tells an app's page. The frame passes on these and nothing else. */
export type AppToPage =
  | { appConnected: boolean }
  /** `reset`: those it had are gone. `loading`: more come. */
  | { appRecords: { reset?: true; changed: PageRecord[]; removed: string[]; loading?: true } }
  /** The write `n` is in, with the ids of what it added, or never will be. */
  | { appReply: { n: number; ids: string[] } | { n: number; error: string } };

/** One frame of the app. */
export interface AppFrame {
  /** What the frame said, unchecked. */
  receive(said: { appWrite?: unknown; kept?: unknown }): void;
  /** The frame is gone, or starts again: nothing more is told to it. What it wrote goes on. */
  close(): void;
}

export interface AppSessionState {
  /** `closed`: the app was removed, or this person may not see it any more. */
  status: "loading" | "ready" | "failed" | "closed";
  connected: boolean;
  /** Restart a saved page with values() when a discard changes this number. */
  valuesVersion: number;
  /** Entries waiting for a connection or for the person. */
  unsaved: number;
  /** What the engine said of the first of them, when it refused it. */
  why: string | null;
}

export interface AppSession {
  readonly state: AppSessionState;
  subscribe(listener: () => void): () => void;
  /** What the host knows now: whether its engine is there, and the app's newest change. */
  follow(state: ClawtrateState): void;
  open(send: (message: AppToPage) => void): AppFrame;
  /** What the page starts with, of an app that was a page. */
  values(): PageValues;
  /** Sends what is held again, and reads the records again when they didn't load. */
  retry(): void;
  /** Lets go of what is held. */
  discard(): void;
  close(): void;
}

export interface AppSessionOptions {
  appId: string;
  /** The engine it is on. */
  gatewayId: string;
  link: AppLink;
  /** `AppDetail.values`, of an app that was a page. */
  values?: PageValues;
  /**
   * Runs on a copy: the records are read once, and nothing written leaves this session. They have
   * the fields of these, the version's own (`AppSource.collections`).
   */
  trial?: AppCollection[];
  /** Where writes that aren't in outlast the host, private to this device and this person. */
  store?: { read(): string | null; write(kept: string | null): void };
}

/** The most writes held or on their way at once. */
export const MAX_APP_WRITES = 100;
/** A page that writes more often than this is stuck in a loop: a person can't. */
const MOST_WRITES = 200;
const WRITES_WITHIN_MS = 10_000;
const RECORDS_A_MESSAGE = 500;

const TOO_MANY = "Too many entries are waiting to be saved.";
const TOO_FAST = "This app writes too often.";
const NOT_AN_ENTRY = `An entry has only text up to ${APP_TEXT_MAX_CHARS} characters, numbers, true, false and null.`;
const NO_RECORD = "That entry isn't there any more.";
const DISCARDED = "The entry was discarded.";
const CLOSED = "This app isn't available any more.";

interface Write {
  id: string;
  change: AppWriteChange;
  /** Storage can return separate entries in any order. */
  order: number;
  stands: "queued" | "going" | "held";
  again: boolean;
  /** Why the engine took none of it. It goes again as a new write, on the records as they are then. */
  refused: string | null;
  reply(error?: string): void;
}

const shown = (record: AppRecord): PageRecord => {
  const { id, collection, values, createdAt, updatedAt, updatedBy } = record;
  const by: PageRecord["by"] =
    updatedBy.kind === "bot"
      ? { kind: "bot", name: updatedBy.name }
      : {
          kind: "person",
          name: updatedBy.name ?? (updatedBy.you ? "You" : ""),
          ...(updatedBy.you && { you: true }),
        };
  return { id, collection, values, createdAt, updatedAt, by };
};

export function createAppSession(options: AppSessionOptions): AppSession {
  const { appId, gatewayId, link, trial, store } = options;
  const listeners = new Set<() => void>();
  const frames = new Set<(message: AppToPage) => void>();
  const records = new Map<string, AppRecord>();
  let writes: Write[] = restored(store?.read() ?? null);
  let savedValues = options.values ?? [];
  let valuesVersion = 0;
  const latest = writes.at(-1)?.change;
  let values = options.values && latest && "values" in latest ? latest.values : savedValues;
  let connected = false;
  let closed = false;
  let loaded = false;
  let failed = false;
  let confirming: { write: Write; before: Map<string, AppRecord> } | undefined;
  /** The change the records are as of, and the newest the host was told of. */
  let changed = 0;
  let newest = -1;
  let state = stateNow();

  function waiting({ stands }: Write) {
    return stands === "held" || (!connected && stands === "queued");
  }
  function stateNow(): AppSessionState {
    const pending = writes.filter(waiting);
    return {
      status: closed ? "closed" : failed ? "failed" : loaded ? "ready" : "loading",
      connected,
      valuesVersion,
      unsaved: pending.length,
      why: pending.find(({ refused }) => refused !== null)?.refused ?? null,
    };
  }
  const keep = (record: AppRecord): PageRecord => {
    const fields = trial?.find(({ key }) => key === record.collection)?.fields;
    if (fields) {
      const unset = fields.map(({ key, default: value }) => [key, value ?? null]);
      record = { ...record, values: { ...Object.fromEntries(unset), ...record.values } };
    }
    records.set(record.id, record);
    return shown(record);
  };
  const tell = () => {
    const next = stateNow();
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const send = (message: AppToPage) => {
    for (const frame of frames) frame(message);
  };
  const keepWrites = () => {
    if (closed) return;
    const kept = writes
      .filter((each) => each !== confirming?.write)
      .map(({ id, order, change, refused }) => ({ id, order, change, refused }));
    store?.write(kept.length > 0 ? JSON.stringify(kept) : null);
    tell();
  };

  async function load(): Promise<void> {
    records.clear();
    send({ appRecords: { reset: true, changed: [], removed: [], loading: true } });
    let after: string | undefined;
    let first = true;
    do {
      const page = await link.records(after);
      if (closed) return;
      // A record changed between two parts is told again by the changes since the first.
      if (first) changed = page.changed;
      first = false;
      after = page.next ?? undefined;
      send({ appRecords: { changed: page.records.map(keep), removed: [], loading: true } });
    } while (after !== undefined);
  }

  let asked = false;
  let reading: Promise<void> | null = null;
  /** Reads what changed. Resolves once everything the engine had when this was called is here. */
  function read(): Promise<void> {
    asked = true;
    return (reading ??= readAll());
  }
  async function readAll(): Promise<void> {
    // Never over before `reading` is set, or it would never be read again.
    await null;
    try {
      while (asked && connected && !closed && !(trial && loaded)) {
        asked = false;
        let reset = false;
        if (!loaded) await load();
        for (let before = -1; !closed && (before < 0 || (changed < newest && changed > before));) {
          before = changed;
          const news = await link.changes(changed);
          if (closed) return;
          if (news.reset) {
            if (reset) throw new Error("The records can't be followed.");
            reset = true;
            loaded = false;
            await load();
            before = -1;
            continue;
          }
          for (const id of news.removed) records.delete(id);
          const changedNow = news.records.map(keep);
          changed = Math.max(changed, news.changed);
          if (news.records.length + news.removed.length > 0)
            send({
              appRecords: {
                ...{ changed: changedNow, removed: news.removed },
                ...(!loaded && { loading: true }),
              },
            });
        }
        if (closed) return;
        if (!loaded) send({ appRecords: { changed: [], removed: [] } });
        loaded = true;
        failed = false;
      }
      if (confirming && connected && loaded && !closed) {
        const { write, before } = confirming;
        if ("ops" in write.change) {
          const { ops } = write.change;
          if (ops.some((op) => op.op === "add" && !records.has(op.id))) {
            failed = true;
            return;
          }
          for (const op of ops) {
            if (op.op === "update") advanceRemoves(before.get(op.id), op.set);
          }
        }
        confirming = undefined;
        settle(write);
      }
    } catch {
      // A read the connection's end cut off is asked again on the next one.
      failed = connected;
    } finally {
      reading = null;
      tell();
      if (connected && loaded && !failed) void sendAll();
    }
  }

  /** In already, whatever its answer said: nothing else makes a record under this write's ids. */
  const landed = ({ change }: Write) =>
    "ops" in change && change.ops.some(({ op, id }) => op === "add" && records.has(id));
  const settle = (write: Write, error?: string) => {
    writes = writes.filter((each) => each !== write);
    keepWrites();
    write.reply(error);
  };

  // Only the exact edit this session made can carry a queued removal forward. A no-op
  // has no revision of its own, and the page may already have seen the edit before its reply.
  function advanceRemoves(before: AppRecord | undefined, set: AppValues) {
    if (!before) return;
    const now = records.get(before.id);
    if (!now || now.revision !== before.revision + 1) return;
    if (now.updatedBy.kind !== "person" || !now.updatedBy.you) return;
    if (!Object.keys(set).some((key) => before.values[key] !== set[key])) return;
    const expected = { ...before.values, ...set };
    if (Object.keys(now.values).length !== Object.keys(expected).length) return;
    if (Object.keys(now.values).some((key) => now.values[key] !== expected[key])) return;
    for (const { stands, change } of writes) {
      if (stands !== "queued" || !("ops" in change)) continue;
      for (const op of change.ops)
        if (op.op === "remove" && op.id === before.id && op.revision === before.revision)
          op.revision = now.revision;
    }
  }

  let sending = false;
  /** One at a time, in the order they were made: one can stand on what the one before it set. */
  async function sendAll(): Promise<void> {
    if (sending || confirming) return;
    sending = true;
    while (!confirming) {
      const write = writes.find(({ stands }) => stands === "queued");
      if (write === undefined || !connected) break;
      write.stands = "going";
      tell();
      const before = new Map<string, AppRecord>();
      if ("ops" in write.change)
        for (const op of write.change.ops) {
          const record = records.get(op.id);
          if (op.op === "update" && record) before.set(op.id, record);
        }
      const said: AppWriteOutcome = landed(write)
        ? { outcome: "taken" }
        : await link
            .write(write.id, write.change)
            .catch((): AppWriteOutcome => ({ outcome: "unknown" }));
      if (closed) break;
      if (said.outcome === "taken") {
        if ("ops" in write.change) {
          // A failed refresh retries the read alone. The page still awaits its record.
          confirming = { write, before };
          keepWrites();
          await read();
        } else {
          savedValues = write.change.values;
          settle(write);
        }
        continue;
      }
      if (
        (said.outcome === "unknown" && !write.again) ||
        (said.outcome === "unsent" && !connected)
      ) {
        write.again = connected;
        write.stands = "queued";
      } else {
        write.stands = "held";
        write.refused = said.outcome === "refused" ? said.why : null;
        // The person sees what it is now before they press Try again.
        if (said.outcome === "refused" && said.record) {
          const { id, now } = said.record;
          if (now === null) records.delete(id);
          const changed = now === null ? [] : [keep(now)];
          send({ appRecords: { changed, removed: now === null ? [id] : [] } });
        }
      }
      keepWrites();
    }
    sending = false;
  }

  function write(change: AppWriteChange, reply: Write["reply"]): void {
    if (trial) {
      if ("ops" in change) tryHere(change.ops);
      return reply();
    }
    if (writes.length >= MAX_APP_WRITES) return reply(TOO_MANY);
    const order = Math.max(Date.now(), (writes.at(-1)?.order ?? 0) + 1);
    writes.push({
      id: randomId(),
      order,
      change,
      stands: "queued",
      again: false,
      refused: null,
      reply,
    });
    keepWrites();
    void sendAll();
  }

  /** A trial's own copy: as the engine would have it, with no engine. */
  function tryHere(ops: readonly AppOp[]): void {
    const now = Date.now();
    const you = { kind: "person", you: true } as const;
    const news: PageRecord[] = [];
    const removed: string[] = [];
    for (const op of ops) {
      const was = records.get(op.id);
      if (op.op === "remove") {
        records.delete(op.id);
        removed.push(op.id);
        continue;
      }
      const by = { updatedAt: now, updatedBy: you };
      const record: AppRecord =
        op.op === "add"
          ? { ...op, revision: 1, createdAt: now, createdBy: you, ...by }
          : { ...was!, values: { ...was!.values, ...op.set }, revision: was!.revision + 1, ...by };
      if (op.op === "add") {
        const fields = trial?.find(({ key }) => key === op.collection)?.fields;
        for (const { key, type, required } of fields ?? [])
          if (record.values[key] === "" && !required && (type === "number" || type === "date"))
            delete record.values[key];
      }
      news.push(keep(record));
    }
    send({ appRecords: { changed: news, removed } });
  }

  /**
   * A page's change as the engine takes it, on the record as this device's writes on their way
   * leave it: two quick changes of one field don't refuse each other. Null when it is gone.
   */
  function onRecord(op: Exclude<PageOp, { op: "add" }>): AppOp | null {
    const { id } = op;
    const record = records.get(id);
    if (record === undefined) return null;
    if (op.op === "remove") return { op: "remove", id, revision: record.revision };
    const before = writes.flatMap(({ stands, change }) =>
      (stands === "queued" || stands === "going") && "ops" in change
        ? change.ops.filter((each) => each.id === id && each.op === "update")
        : [],
    ) as Extract<AppOp, { op: "update" }>[];
    const values: AppValues = Object.assign({}, record.values, ...before.map(({ set }) => set));
    return { op: "update", id, set: op.set, was: wasOf(op.set, values) };
  }

  /** What the engine refused, on the record as it is now: the person has seen it and says so again. */
  const onTheseNow = (change: AppWriteChange): AppWriteChange =>
    "values" in change
      ? change
      : {
          ops: change.ops.map((op): AppOp => {
            const record = records.get(op.id);
            if (record === undefined || op.op === "add") return op;
            return op.op === "remove"
              ? { ...op, revision: record.revision }
              : { ...op, was: wasOf(op.set, record.values) };
          }),
        };

  let recent: number[] = [];
  const tooFast = () => {
    const now = Date.now();
    recent = recent.filter((at) => now - at < WRITES_WITHIN_MS);
    if (recent.length >= MOST_WRITES) return true;
    recent.push(now);
    return false;
  };

  function end(): void {
    closed = true;
    connected = false;
    send({ appConnected: false });
    send({ appRecords: { reset: true, changed: [], removed: [] } });
    for (const { reply } of writes) reply(CLOSED);
    records.clear();
    confirming = undefined;
    // The store keeps what wasn't in: an app put back has it.
    writes = [];
    tell();
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    follow({ connection, apps }) {
      if (closed) return;
      const here =
        connection.status === "connected" &&
        connection.gatewayId === gatewayId &&
        apps !== undefined;
      const app = here ? apps.find(({ id }) => id === appId) : undefined;
      if (here && app === undefined) return end();
      const came = here && !connected;
      const news = app !== undefined && app.changed !== newest;
      if (app) newest = app.changed;
      if (here !== connected) {
        connected = here;
        send({ appConnected: here });
        if (!here) {
          for (const each of writes) {
            each.again = false;
            if (each.stands === "held" && each.refused === null) each.stands = "queued";
          }
        }
        tell();
      }
      // Each connection starts with a read: the engine may have been put back to an earlier day.
      // What goes again waits for it: the records can say that it is in.
      if (came || news) void read();
    },
    open(tellFrame) {
      let open = true;
      const say = (message: AppToPage) => {
        if (open) tellFrame(message);
      };
      frames.add(say);
      say({ appConnected: connected });
      const all = [...records.values()].map(shown);
      for (let at = 0; at === 0 || at < all.length; at += RECORDS_A_MESSAGE) {
        const more = !loaded || at + RECORDS_A_MESSAGE < all.length;
        const part = all.slice(at, at + RECORDS_A_MESSAGE);
        const reset = at === 0 && { reset: true as const };
        say({
          appRecords: { ...reset, changed: part, removed: [], ...(more && { loading: true }) },
        });
      }
      return {
        receive({ appWrite, kept }) {
          if (!open || closed) return;
          const next = kept === undefined ? null : pageValuesOf(kept);
          if (next !== null && options.values !== undefined) {
            values = next;
            // It is the whole of them: one not on its way yet has nothing left to say.
            writes = writes.filter(({ change, stands }) => "ops" in change || stands === "going");
            write({ values: next }, () => {});
          }
          if (appWrite === undefined) return;
          const { n, ops } = asRecord(appWrite) ?? {};
          if (!Number.isSafeInteger(n)) return;
          const refuse = (error: string) => say({ appReply: { n: n as number, error } });
          const given = pageOpsOf(ops);
          if (given === null) return refuse(NOT_AN_ENTRY);
          if (tooFast()) return refuse(TOO_FAST);
          const filled = given.map((op) =>
            op.op === "add" ? { ...op, id: randomId() } : onRecord(op),
          );
          if (filled.includes(null)) return refuse(NO_RECORD);
          const whole = appOpsOf(filled);
          if (whole === null) return refuse(NOT_AN_ENTRY);
          const ids = whole.flatMap((op) => (op.op === "add" ? [op.id] : []));
          write({ ops: whole }, (error) =>
            error === undefined ? say({ appReply: { n: n as number, ids } }) : refuse(error),
          );
        },
        close() {
          open = false;
          frames.delete(say);
        },
      };
    },
    values: () => values,
    retry() {
      for (const each of writes) {
        if (!connected || each.stands !== "held") continue;
        if (each.refused !== null) {
          // The engine answers a refused id the same again; the records' own ids stay.
          each.id = randomId();
          each.change = onTheseNow(each.change);
          each.refused = null;
        }
        each.stands = "queued";
      }
      if (failed) {
        failed = false;
        void read();
      }
      keepWrites();
      void sendAll();
    },
    discard() {
      for (const each of writes.filter(waiting)) {
        if ("values" in each.change) {
          values = savedValues;
          valuesVersion++;
        }
        settle(each, DISCARDED);
      }
    },
    close() {
      if (!closed) end();
      frames.clear();
      listeners.clear();
    },
  };
}

const wasOf = (set: AppValues, values: AppValues): AppValues =>
  Object.fromEntries(Object.keys(set).map((key) => [key, values[key] ?? null]));

/** A change as a page asks for it: it says nothing of ids it makes, revisions or what was there. */
type PageOp =
  | { op: "add"; collection: string; values: AppValues }
  | { op: "update"; id: string; set: AppValues }
  | { op: "remove"; id: string };

/** What a page asks for, by its shape; the values are checked with the whole write (`appOpsOf`). */
function pageOpsOf(value: unknown): PageOp[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_APP_OPS) return null;
  const ops = value.map((each): PageOp | null => {
    const { op, id, collection, values, set } = asRecord(each) ?? {};
    if (op === "add" && isAppKey(collection) && asRecord(values))
      return { op, collection, values: values as AppValues };
    if (typeof id !== "string") return null;
    if (op === "update" && asRecord(set)) return { op, id, set: set as AppValues };
    return op === "remove" ? { op, id } : null;
  });
  return ops.includes(null) ? null : (ops as PageOp[]);
}

/** The writes this device kept when the app last ended. Whether one is in may not be known. */
function restored(kept: string | null): Write[] {
  let entries: unknown;
  try {
    entries = JSON.parse(kept ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  return entries
    .slice(0, MAX_APP_WRITES)
    .flatMap((each: unknown): Write[] => {
      const { id, order, change, refused } = asRecord(each) ?? {};
      const { ops, values } = asRecord(change) ?? {};
      const [set, kept] = [appOpsOf(ops), pageValuesOf(values)];
      if (typeof id !== "string" || (set === null && kept === null)) return [];
      return [
        {
          ...{ id, again: false, reply: () => {} },
          order: typeof order === "number" ? order : 0,
          stands: typeof refused === "string" ? "held" : "queued",
          refused: typeof refused === "string" ? refused : null,
          change: set ? { ops: set } : { values: kept! },
        },
      ];
    })
    .sort((a, b) => a.order - b.order);
}
