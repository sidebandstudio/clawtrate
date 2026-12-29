// One app open on a device. Frames can address only this app. A write keeps its id through
// disconnects and its promise waits for confirmation so a form keeps what was typed.
import {
  APP_TEXT_MAX_CHARS,
  MAX_APP_OPS,
  appOpsOf,
  appValuesOf,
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

export type AppWriteChange = { ops: AppOp[] } | { values: PageValues };

export interface AppLink {
  records(after?: string): Promise<AppRecordsPage>;
  changes(after: number): Promise<AppChangesRead>;
  write(writeId: string, change: AppWriteChange): Promise<AppWriteOutcome>;
}

export interface PageRecord {
  id: string;
  collection: string;
  revision: number;
  values: AppValues;
  createdAt: number;
  updatedAt: number;
  by: { kind: "person" | "bot"; name: string; you?: true };
}

export type AppToPage =
  | { appConnected: boolean }
  /** `reset`: those it had are gone. `loading`: more come. */
  | { appRecords: { reset?: true; changed: PageRecord[]; removed: string[]; loading?: true } }
  /** The write `n` is in, with the ids of what it added, or never will be. */
  | { appReply: { n: number; ids: string[] } | { n: number; error: string } };

export interface AppFrame {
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
  /** All unconfirmed writes, including those still on their way. */
  pending: number;
  unsaved: number;
  discardOnly: boolean;
  why: string | null;
  /** One write, all or none of its operations. A page's filter can't hide it here. */
  review?: {
    id: string;
    canRetry: boolean;
    items: { op: AppOp; now: Pick<AppRecord, "collection" | "values"> | null }[];
  };
}

export interface AppSession {
  readonly state: AppSessionState;
  subscribe(listener: () => void): () => void;
  follow(state: ClawtrateState): void;
  open(send: (message: AppToPage) => void): AppFrame;
  values(): PageValues;
  retry(shown?: AppSessionState): void;
  discard(shown?: AppSessionState): void;
  close(): void;
}

export interface AppSessionOptions {
  appId: string;
  gatewayId: string;
  link: AppLink;
  values?: PageValues;
  /** A trial runs on a local copy with this version’s fields. */
  trial?: AppCollection[];
  store?: {
    read(): string | null;
    write(kept: string | null): void;
    current?(id: string): boolean | { refused: string };
  };
}

export const MAX_APP_WRITES = 100;
/** A page that writes more often than this is stuck in a loop: a person can't. */
const MOST_WRITES = 200;
const WRITES_WITHIN_MS = 10_000;
const RECORDS_A_MESSAGE = 500;

const TOO_MANY = "Too many entries are waiting to be saved.";
const TOO_FAST = "This app writes too often.";
const NOT_AN_ENTRY = `An entry has only text up to ${APP_TEXT_MAX_CHARS} characters, numbers, true, false and null.`;
const NO_RECORD = "That entry isn't there any more.";
const WRONG_LIST = "That entry belongs to another list.";
const DISCARDED = "The entry was discarded.";
const DELETE_CHANGED =
  "The entry changed or was removed. Discard this deletion and check the entry again.";
const CLOSED = "This app isn't available any more.";

interface Write {
  frame?: symbol;
  id: string;
  change: AppWriteChange;
  /** Storage can return separate entries in any order. */
  order: number;
  stands: "queued" | "going" | "held" | "blocked";
  seen: string | undefined;
  again: boolean;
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
  return { id, collection, values, createdAt, updatedAt, by, revision: record.revision };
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
  let asked = false;
  let reading = false;
  let start: string | undefined;
  let reload = true;
  let active: { write: Write; missing: Set<string>; taken: boolean } | undefined;
  let changed = 0;
  let newest = -1;
  const held = ({ stands }: Write) => stands === "held" || stands === "blocked";
  // One write is atomic. Retrying any part of a refused deletion would resend it all.
  const refusedDelete = ({ change, refused }: Write) =>
    refused !== null && "ops" in change && change.ops.some((op) => op.op === "remove");
  const retryable = (write: Write) =>
    write.stands === "held" &&
    !refusedDelete(write) &&
    !missingEntry(write.change) &&
    !wrongList(write.change);
  let state = stateNow();

  function waiting(write: Write) {
    return held(write) || (write.stands === "queued" && (!connected || failed || reading || asked));
  }
  function stateNow(): AppSessionState {
    const stalled = writes.filter(waiting);
    const one =
      stalled.find(retryable) ?? stalled.find((write) => write.stands === "held") ?? stalled[0];
    const refusal = one?.refused;
    const discardOnly = !failed && !!one && refusedDelete(one);
    return {
      status: closed ? "closed" : failed ? "failed" : loaded ? "ready" : "loading",
      connected,
      valuesVersion,
      pending: writes.length - (active?.taken ? 1 : 0),
      unsaved: stalled.length,
      discardOnly,
      ...(one && {
        review: {
          id: one.id,
          canRetry: !reading && !asked && retryable(one),
          items:
            "ops" in one.change
              ? one.change.ops.map((op) => ({
                  op,
                  now: records.get(op.id) ?? null,
                }))
              : [],
        },
      }),
      why: failed
        ? "The records didn’t load"
        : discardOnly && refusal !== DELETE_CHANGED
          ? `${refusal} Discard this change, then check the entry before deleting it.`
          : (refusal ?? null),
    };
  }
  const keep = (record: AppRecord): PageRecord => {
    const fields = trial?.find(({ key }) => key === record.collection)?.fields;
    if (fields) {
      const unset = fields.map(({ key, default: value }) => [key, value ?? null]);
      record = { ...record, values: { ...Object.fromEntries(unset), ...record.values } };
    }
    active?.missing.delete(record.id);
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
    const blocked = new Set<string>();
    const kept = [];
    for (const write of writes) {
      if (active?.taken && write === active.write) continue;
      const { id, order, change, refused, seen } = write;
      const keys = "ops" in change ? change.ops.map((op) => op.id) : [""];
      if (write.stands === "queued" || write.stands === "blocked")
        write.stands = keys.some((key) => blocked.has(key)) ? "blocked" : "queued";
      if (held(write)) for (const key of keys) blocked.add(key);
      kept.push({ id, order, change, refused, seen });
    }
    store?.write(kept.length > 0 ? JSON.stringify(kept) : null);
    tell();
  };

  async function load(): Promise<void> {
    records.clear();
    send({ appRecords: { reset: true, changed: [], removed: [], loading: true } });
    let after: string | undefined;
    do {
      const page = await link.records(after);
      if (closed) return;
      // A record changed between two parts is told again by the changes since the first.
      if (after === undefined) changed = page.changed;
      after = page.next ?? undefined;
      send({ appRecords: { changed: page.records.map(keep), removed: [], loading: true } });
    } while (after !== undefined);
  }

  // Updates carry their old fields. Only a removal can mistake a restored record for
  // the one we saw when their revisions match.
  function removalSnapshot(change: AppWriteChange) {
    if ("values" in change) return;
    const prior = change.ops.filter((op) => op.op === "remove").map(({ id }) => records.get(id));
    return prior.some(Boolean) ? JSON.stringify(prior) : undefined;
  }

  async function refresh() {
    let reset = false;
    do {
      if (reload) loaded = false;
      reload = false;
      if (!loaded) await load();
      if (closed) return;
      const news = await link.changes(changed);
      if (closed) return;
      if (news.reset) {
        if (reset) throw new Error("The records can't be followed.");
        reset = reload = true;
        continue;
      }
      for (const id of news.removed) {
        active?.missing.delete(id);
        records.delete(id);
      }
      if (news.records.length || news.removed.length)
        send({
          appRecords: {
            changed: news.records.map(keep),
            removed: news.removed,
            ...(!loaded && { loading: true }),
          },
        });
      if (news.changed <= changed) break;
      changed = news.changed;
    } while (reload || changed < newest || (loaded && active?.taken && active.missing.size));
    // The removal of an accepted entry can predate the cursor after a restart.
    if (loaded && active?.taken && active.missing.size) {
      reload = asked = true;
      return;
    }
    if (!loaded) {
      for (const write of writes) {
        if (write !== active?.write && !current(write)) continue;
        if (held(write) || landed(write)) continue;
        const now = removalSnapshot(write.change);
        if (now !== undefined && now !== write.seen) {
          if (write !== active?.write) write.stands = "held";
          write.refused = DELETE_CHANGED;
        }
      }
      loaded = true;
      send({ appRecords: { changed: [], removed: [] } });
      keepWrites();
    }
  }

  /** In already, whatever its answer said: nothing else makes a record under this write's ids. */
  const landed = ({ change }: Write) =>
    "ops" in change && change.ops.some(({ op, id }) => op === "add" && records.has(id));
  const settle = (write: Write, error?: string) => {
    writes = writes.filter((each) => each !== write);
    if (error && "values" in write.change && values === write.change.values) {
      values = savedValues;
      valuesVersion++;
    }
    keepWrites();
    write.reply(error);
  };

  function current(write: Write) {
    const stored = store?.current?.(write.id) ?? true;
    if (stored === true) return true;
    if (stored === false) settle(write, DISCARDED);
    else {
      write.stands = "held";
      write.refused = stored.refused;
      keepWrites();
    }
    return false;
  }

  // Only this page's confirmed update can move its next Delete forward by one revision.
  function advanceRemoves(write: Write, revision: number) {
    if (!write.frame || !("ops" in write.change) || write.change.ops.length !== 1) return;
    const edit = write.change.ops[0]!;
    if (edit.op !== "update") return;
    for (const next of writes.slice(writes.indexOf(write) + 1)) {
      if (next.frame !== write.frame || next.stands !== "queued" || !("ops" in next.change))
        continue;
      for (const op of next.change.ops)
        if (op.op === "remove" && op.id === edit.id && op.revision + 1 === revision)
          op.revision = revision;
    }
  }

  // Incoming changes can be read while a reply is outstanding. Only one write can be going.
  async function drain() {
    while (connected && !reading && !failed) {
      if (asked) {
        asked = false;
        reading = true;
        tell();
        try {
          await refresh();
        } catch {
          failed = connected && !asked;
        }
        reading = false;
        tell();
        continue;
      }
      if (active) {
        if (!active.taken) return;
        const { write } = active;
        active = undefined;
        settle(write);
        continue;
      }
      const write = writes.find(({ stands }) => stands === "queued");
      if (!write) return;
      if (!current(write)) continue;
      // A queued edit may have been restored before its entry was read. Older engines go by id.
      if (wrongList(write.change)) {
        write.stands = "held";
        write.refused = WRONG_LIST;
        keepWrites();
        continue;
      }
      write.stands = "going";
      const missing = new Set<string>();
      active = { write, missing, taken: false };
      tell();
      if ("ops" in write.change)
        for (const op of write.change.ops) {
          const record = records.get(op.id);
          if (op.op === "add" && !record) missing.add(op.id);
        }
      const said: AppWriteOutcome = landed(write)
        ? { outcome: "taken" }
        : await link
            .write(write.id, write.change)
            .catch((): AppWriteOutcome => ({ outcome: "unknown" }));
      if (closed) break;
      if (said.outcome === "taken") {
        if ("ops" in write.change) {
          if (said.revision !== undefined) advanceRemoves(write, said.revision);
          // A failed refresh retries the read alone. The page still awaits its record.
          active.taken = true;
          keepWrites();
          asked = true;
        } else {
          active = undefined;
          savedValues = write.change.values;
          settle(write);
        }
        continue;
      }
      active = undefined;
      if (write.refused !== null) write.stands = "held";
      else if (
        (said.outcome === "unknown" && !write.again) ||
        (said.outcome === "unsent" && !connected)
      ) {
        write.again = connected;
        write.stands = "queued";
      } else {
        write.stands = "held";
        write.refused = said.outcome === "refused" ? said.why : null;
        if (said.outcome === "refused" && said.record) {
          if (refusedDelete(write)) write.refused = DELETE_CHANGED;
          const { id, now } = said.record;
          if (now === null) records.delete(id);
          const changed = now === null ? [] : [keep(now)];
          send({ appRecords: { changed, removed: now === null ? [id] : [] } });
        }
      }
      keepWrites();
    }
  }

  function missingEntry(change: AppWriteChange) {
    return "ops" in change && change.ops.some((op) => op.op === "update" && !records.has(op.id));
  }

  function wrongList(change: AppWriteChange): boolean {
    return (
      "ops" in change &&
      change.ops.some((op) => {
        if (op.op !== "update" || op.collection === undefined) return false;
        const record = records.get(op.id);
        return record !== undefined && record.collection !== op.collection;
      })
    );
  }

  function write(change: AppWriteChange, reply: Write["reply"], frame?: symbol): void {
    if (trial) {
      if (wrongList(change)) return reply(WRONG_LIST);
      if ("ops" in change) {
        if (
          change.ops.some(
            (op) => op.op === "remove" && records.get(op.id)?.revision !== op.revision,
          )
        )
          return reply("That entry changed since. Look at it again.");
        tryHere(change.ops);
      }
      return reply();
    }
    if (writes.length >= MAX_APP_WRITES) return reply(TOO_MANY);
    const order = Math.max(Date.now(), (writes.at(-1)?.order ?? 0) + 1);
    // A live editor can clear the form on submit. Keep the whole draft for review until Discard.
    const refused = wrongList(change) ? WRONG_LIST : missingEntry(change) ? NO_RECORD : null;
    writes.push({
      ...(frame && { frame }),
      ...{ id: randomId(), order, change, seen: removalSnapshot(change) },
      stands: refused ? "held" : "queued",
      again: false,
      refused,
      reply,
    });
    keepWrites();
    void drain();
  }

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
      if (
        op.op === "update" &&
        Object.keys(op.set).every((key) => was!.values[key] === op.set[key])
      )
        continue;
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

  // Include earlier changes so two quick edits of a field don't refuse each other.
  function onRecord(op: Exclude<PageOp, { op: "add" }>): AppOp | null {
    const { id } = op;
    const record = records.get(id);
    if (op.op === "remove") {
      if (!record || (op.collection !== undefined && op.collection !== record.collection))
        return null;
      return { ...op, revision: op.revision ?? record.revision };
    }
    if (!record && (!op.seen || trial)) return null;
    const was = wasOf(op.set, op.seen ?? record!.values);
    for (const write of writes) {
      if (!("ops" in write.change) || wrongList(write.change)) continue;
      for (const each of write.change.ops) {
        if (each.id !== id || each.op !== "update") continue;
        for (const key of Object.keys(was))
          if (Object.hasOwn(each.set, key) && (!op.seen || was[key] === each.was[key]))
            was[key] = each.set[key]!;
      }
    }
    const { collection } = op;
    return { op: "update", id, set: op.set, was, ...(collection !== undefined && { collection }) };
  }

  let recent: number[] = [];

  function end(): void {
    closed = true;
    connected = false;
    send({ appConnected: false });
    send({ appRecords: { reset: true, changed: [], removed: [] } });
    for (const { reply } of writes) reply(CLOSED);
    records.clear();
    active = undefined;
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
      if (app && (!connected || app.changed !== newest || start !== connection.engineStartId)) {
        reload ||= start !== connection.engineStartId;
        start = connection.engineStartId;
        newest = app.changed;
        failed = false;
        asked = !(trial && loaded);
      }
      if (here !== connected) {
        connected = here;
        send({ appConnected: here });
        if (!here)
          for (const each of writes) {
            each.again = false;
            if (each.stands === "held" && each.refused === null) each.stands = "queued";
          }
        tell();
      }
      if (asked) void drain();
    },
    open(tellFrame) {
      const frame = Symbol();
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
            writes = writes.filter(
              ({ change, stands }) => "ops" in change || stands === "going" || stands === "held",
            );
            write({ values: next }, () => {});
          }
          if (appWrite === undefined) return;
          const { n, ops } = asRecord(appWrite) ?? {};
          if (!Number.isSafeInteger(n)) return;
          const refuse = (error: string) => say({ appReply: { n: n as number, error } });
          const given = pageOpsOf(ops);
          if (given === null) return refuse(NOT_AN_ENTRY);
          const now = Date.now();
          recent = recent.filter((at) => now - at < WRITES_WITHIN_MS);
          if (recent.length >= MOST_WRITES) return refuse(TOO_FAST);
          recent.push(now);
          const filled = given.map((op) =>
            op.op === "add" ? { ...op, id: randomId() } : onRecord(op),
          );
          if (filled.includes(null)) return refuse(NO_RECORD);
          const whole = appOpsOf(filled);
          if (whole === null) return refuse(NOT_AN_ENTRY);
          const ids = whole.flatMap((op) => (op.op === "add" ? [op.id] : []));
          write(
            { ops: whole },
            (error) =>
              error === undefined ? say({ appReply: { n: n as number, ids } }) : refuse(error),
            frame,
          );
        },
        close() {
          open = false;
          frames.delete(say);
        },
      };
    },
    values: () => values,
    retry(shown = state) {
      if (shown !== state || !connected || reading || asked) return;
      if (failed) {
        failed = false;
        asked = true;
      } else {
        const one = writes.find((write) => write.id === shown.review?.id);
        if (!one || !retryable(one) || !current(one)) return;
        if (one.refused !== null) {
          // Only the fields just shown can replace newer values. Other writes keep their
          // original comparisons, including edits queued behind this one.
          one.id = randomId();
          if ("ops" in one.change)
            one.change.ops = one.change.ops.map((op) => {
              if (op.op === "update")
                return { ...op, was: wasOf(op.set, records.get(op.id)!.values) };
              return op;
            });
          one.seen = removalSnapshot(one.change);
          one.refused = null;
        }
        one.stands = "queued";
        keepWrites();
      }
      void drain();
    },
    discard(shown = state) {
      if (shown !== state) return;
      const one = writes.find((write) => write.id === shown.review?.id);
      if (!one || !waiting(one)) return;
      // Discarding the first edit must not silently apply (or discard) a later one.
      const ids = new Set("ops" in one.change ? one.change.ops.map((op) => op.id) : [""]);
      for (const other of writes) {
        if (other.stands !== "blocked") continue;
        const overlaps =
          "ops" in other.change ? other.change.ops.some((op) => ids.has(op.id)) : ids.has("");
        if (overlaps) {
          other.stands = "held";
          other.refused = "An earlier change was discarded. Check this one.";
        }
      }
      settle(one, DISCARDED);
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

type PageOp =
  | { op: "add"; collection: string; values: AppValues }
  | { op: "update"; id: string; collection?: string; set: AppValues; seen?: AppValues }
  | { op: "remove"; id: string; revision?: number; collection?: string };

function pageOpsOf(value: unknown): PageOp[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_APP_OPS) return null;
  const ops = value.map((each): PageOp | null => {
    const { op, id, collection, values, set, seen, revision } = asRecord(each) ?? {};
    if (op === "add" && isAppKey(collection) && asRecord(values))
      return { op, collection, values: values as AppValues };
    if (typeof id !== "string") return null;
    if (op === "update") {
      const fields = appValuesOf(set);
      if (!fields || (collection !== undefined && !isAppKey(collection))) return null;
      const list = collection === undefined ? {} : { collection };
      if (seen === undefined) return { op, id, set: fields, ...list };
      const prior = appValuesOf(seen);
      const keys = Object.keys(fields);
      if (
        !prior ||
        Object.keys(prior).length !== keys.length ||
        !keys.every((key) => Object.hasOwn(prior, key))
      )
        return null;
      return { op, id, set: fields, seen: prior, ...list };
    }
    if (op !== "remove") return null;
    if (collection === undefined && revision === undefined) return { op, id };
    if (!isAppKey(collection)) return null;
    if (revision === undefined) return { op, id, collection };
    return typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0
      ? { op, id, collection, revision }
      : null;
  });
  return ops.includes(null) ? null : (ops as PageOp[]);
}

export function hasQueuedAppWrites(kept: string): boolean {
  return restored(kept).some((write) => write.refused === null);
}

export function countStoredAppWrites(kept: string | null): number {
  return restored(kept).length;
}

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
      const { id, order, change, refused, seen } = asRecord(each) ?? {};
      const { ops, values } = asRecord(change) ?? {};
      const [set, kept] = [appOpsOf(ops), pageValuesOf(values)];
      if (typeof id !== "string" || (set === null && kept === null)) return [];
      return [
        {
          ...{ id, again: false, reply: () => {} },
          seen: typeof seen === "string" ? seen : undefined,
          order: typeof order === "number" ? order : 0,
          stands: typeof refused === "string" ? "held" : "queued",
          refused: typeof refused === "string" ? refused : null,
          change: set ? { ops: set } : { values: kept! },
        },
      ];
    })
    .sort((a, b) => a.order - b.order);
}
