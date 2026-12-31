// One app open on a device. Frames can address only this app. A write keeps its id through
// disconnects and its promise waits for confirmation so a form keeps what was typed.
import {
  APP_TEXT_MAX_CHARS,
  MAX_APP_OPS,
  appOpsOf,
  appValuesOf,
  isAppKey,
  pageValuesOf,
  pageValueChanges,
  type AppChangesRead,
  type AppCollection,
  type AppOp,
  type AppRecord,
  type AppRecordsPage,
  type AppValues,
  type AppWriteOutcome,
  type PageValues,
} from "./apps.ts";
import {
  APP_VALUES_BAD,
  PAGE_ENGINE_UPDATE,
  PAGE_FULL,
  PAGE_UPDATE,
  mergePageValues,
  type PageWrite,
} from "./page-merge.ts";
import { randomId } from "./bytes.ts";
import { asRecord } from "./mapping.ts";
import type { ClawtrateState } from "./types.ts";

export type AppWriteChange = { ops: AppOp[] } | PageWrite;
type PageChange = { values: PageValues; before?: PageValues };
type StoredChange = { ops: AppOp[] } | PageChange | { discarded: true };

// Another tab may have sent any version of this write. Only a refusal makes a mismatch visible.
function canCombine(change: PageChange, values: PageValues, versions: PageValues[]) {
  if (versions.length >= MAX_APP_WRITES) return false;
  const combined = outgoing({ ...change, values });
  if (!combined || "ops" in combined) return false;
  const expected = JSON.stringify(values);
  return versions.every((current) => {
    const merged = mergePageValues(current, combined.was, combined.set);
    return "refused" in merged || JSON.stringify(merged) === expected;
  });
}

function outgoing(change: StoredChange): AppWriteChange | null {
  if ("ops" in change) return change;
  // Claim the delayed retry’s receipt without writing its values.
  if ("discarded" in change) return { was: [], set: [] };
  if (!change.before) return null;
  const before = new Map(change.before);
  const after = new Map(change.values);
  return {
    was: [...before].filter(([key, value]) => after.get(key) !== value),
    set: [...after].filter(([key, value]) => before.get(key) !== value),
  };
}

export interface AppLink {
  values(): Promise<PageValues>;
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
  receive(said: {
    appWrite?: unknown;
    /** A refusal before queuing, or acceptance even if the frame has since gone. */
    result?: (error: string | undefined) => void;
    kept?: unknown;
    /** `kept` lacks what the page tried to store last: there was no room. */
    full?: boolean;
    editing?: boolean;
    edited?: boolean;
  }): void;
  /** The frame is gone, or starts again: nothing more is told to it. What it wrote goes on. */
  close(): void;
}

export interface AppSessionState {
  /** `closed`: the app was removed, or this person may not see it any more. */
  status: "loading" | "ready" | "failed" | "closed";
  connected: boolean;
  /** All unconfirmed writes, including those still on their way. */
  pending: number;
  unsaved: number;
  discardOnly: boolean;
  needsRestore: boolean;
  canRetry: boolean;
  why: string | null;
  /** One write, all or none of its operations. A page's filter can't hide it here. */
  review?: {
    id: string;
    needsRestore: boolean;
    canRetry: boolean;
    page?: { before: PageValues; values: PageValues };
    items: { op: AppOp; now: Pick<AppRecord, "collection" | "values"> | null }[];
  };
}

export interface AppSession {
  /** The page it was made from keeps what is set on it in the engine (`AppDetail.values`). */
  readonly keepsValues: boolean;
  readonly state: AppSessionState;
  subscribe(listener: () => void): () => void;
  follow(state: ClawtrateState): void;
  /** A refresh restarts just this frame. With an unfinished edit, offer the action first. */
  open(
    send: (message: AppToPage) => void,
    onRefresh?: (offer: (() => void) | null) => void,
    // A retry after a failed start deliberately opens empty, without erasing the saved keys.
    initial?: PageValues | null,
    // A frame met again with an unfinished edit in it, which last had `initial`.
    unfinished?: boolean,
  ): AppFrame;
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
    /** Shared stores only. Another window may already have sent this id. */
    current?(id: string, peek?: boolean): boolean | { refused: string } | { replaced: string };
    discardRetry?(slot: string): boolean;
  };
}

/** One press can change a whole list, an entry a write. */
export const MAX_APP_WRITES = 200;
/** A page that writes more often than this is stuck in a loop: a person can't. */
const MOST_WRITES = 200;
const WRITES_WITHIN_MS = 10_000;
const RECORDS_A_MESSAGE = 500;

const TOO_MANY = "Too many entries are waiting to be saved.";
export const APP_ENTRY_ERRORS = {
  long: "One field has more than 4,000 characters. Shorten it and add it again.",
  total: "This entry is too long in total. Split it into smaller entries.",
  invalid: "This app tried to save something it can't. Ask its bot to fix it.",
  fast: "This app is saving too often. Wait a moment, then add it again.",
};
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
  /** A shared retry needs a fresh engine receipt without ever vacating its place in storage. */
  slot?: string;
  change: StoredChange;
  /** Storage can return separate entries in any order. */
  order: number;
  stands: "queued" | "going" | "held" | "blocked";
  seen: string | undefined;
  versions?: PageValues[] | null;
  again: boolean;
  refused: string | null;
  reply(error?: string): void;
}

const isEntry = ({ change }: Write) => !("discarded" in change);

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
  const frames = new Set<{ say(message: AppToPage): void; show(): void }>();
  const records = new Map<string, AppRecord>();
  let writes = restored(store?.read() ?? null);
  let savedValues = options.values ?? [];
  let updatedAt: number | undefined;
  let pageError: string | null = null;
  let failedDiscard: string | null = null;
  const latest = writes.findLast(isEntry)?.change;
  let values = options.values && latest && "values" in latest ? latest.values : savedValues;
  let connected = false;
  let needsPageUpdate = false;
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
    // A saved page reads between writes. The restart sender must wait for the rest of the queue.
    return (
      held(write) ||
      (write.stands === "queued" &&
        (!connected || failed || (!options.values && (reading || asked))))
    );
  }
  function replacement(change: PageChange) {
    // A whole page from an older app has no comparison. Only an explicit retry can replace it.
    return change.before
      ? pageValueChanges(change.before)(savedValues, change.values)
      : change.values;
  }
  function stateNow(): AppSessionState {
    const entries = writes.filter(isEntry);
    const stalled = entries.filter(waiting);
    const one =
      stalled.find(retryable) ?? stalled.find((write) => write.stands === "held") ?? stalled[0];
    const refusal = one?.refused;
    const discardOnly = !failed && !!one && refusedDelete(one);
    const update = needsPageUpdate && options.values && writes.length > 0;
    const page =
      one &&
      "values" in one.change &&
      !update &&
      one.refused !== null &&
      one.refused !== PAGE_ENGINE_UPDATE
        ? one.change
        : null;
    const next = page && replacement(page);
    let why = pageError ?? one?.refused ?? null;
    if (update) why = PAGE_ENGINE_UPDATE;
    else if (connected && why === PAGE_ENGINE_UPDATE) why = null;
    if (page && !page.before) why = "This change was made in an older version of Clawtrate.";
    if (page && !next) why = APP_VALUES_BAD;
    if (discardOnly && refusal !== DELETE_CHANGED)
      why = `${refusal} Discard this change, then check the entry before deleting it.`;
    if (one?.id === failedDiscard)
      why = "This change couldn’t be discarded. It’s still waiting to be saved.";
    const needsRestore =
      loaded && !failed && stalled.some((each) => held(each) && missingEntry(each.change));
    const missing = !!one && missingEntry(one.change);
    if (loaded && !missing && why === NO_RECORD)
      why = "The entry is back. Check it before trying again.";
    const canRetry =
      !!one && !update && !reading && !asked && retryable(one) && (!page || (!active && !!next));
    return {
      status: closed ? "closed" : failed ? "failed" : loaded ? "ready" : "loading",
      connected,
      pending: entries.length - (active?.taken ? 1 : 0),
      unsaved: stalled.length,
      discardOnly,
      needsRestore,
      canRetry: failed || canRetry,
      ...(one && {
        review: {
          id: one.id,
          needsRestore: needsRestore && missing && !discardOnly,
          canRetry,
          ...(next && { page: { before: savedValues, values: next } }),
          items:
            "ops" in one.change
              ? one.change.ops.map((op) => ({
                  op,
                  now: records.get(op.id) ?? null,
                }))
              : [],
        },
      }),
      why: failed ? "The records didn’t load" : why,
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
    for (const frame of frames) frame.say(message);
  };
  const keepWrites = () => {
    if (closed) return;
    const blocked = new Set<string>();
    const kept = [];
    for (const write of writes) {
      if (active?.taken && write === active.write) continue;
      const { id, slot, order, change, refused, seen } = write;
      const keys = "ops" in change ? change.ops.map((op) => op.id) : [""];
      if (write.stands === "queued" || write.stands === "blocked")
        write.stands = keys.some((key) => blocked.has(key)) ? "blocked" : "queued";
      if (held(write)) for (const key of keys) blocked.add(key);
      kept.push({ id: slot ?? id, ...(slot && { attempt: id }), order, change, refused, seen });
    }
    store?.write(kept.length > 0 ? JSON.stringify(kept) : null);
    showSaved();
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
  function removalSnapshot(change: StoredChange) {
    if (!("ops" in change)) return;
    const prior = change.ops.filter((op) => op.op === "remove").map(({ id }) => records.get(id));
    return prior.some(Boolean) ? JSON.stringify(prior) : undefined;
  }

  function showSaved() {
    if (options.values && !writes.some(isEntry) && !asked && !failed && !reading) {
      values = savedValues;
      for (const frame of frames) frame.show();
    }
    tell();
  }

  async function refresh() {
    if (options.values && !trial) {
      const latest = await link.values();
      if (closed) return;
      savedValues = latest;
      for (const write of writes) if (held(write)) current(write);
      if (!loaded) {
        loaded = true;
        if (writes.length) keepWrites();
        send({ appRecords: { changed: [], removed: [] } });
      }
      return;
    }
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
    keepWrites();
    write.reply(error);
  };

  function current(write: Write, action?: "discard") {
    const stored = store?.current?.(write.slot ?? write.id) ?? true;
    if (stored === true) return true;
    if (stored === false) settle(write, DISCARDED);
    else if ("replaced" in stored) {
      const [next] = restored(`[${stored.replaced}]`);
      if (next) {
        if (isEntry(next)) next.stands = "held";
        Object.assign(write, next, { reply: write.reply, versions: null });
        keepWrites();
      } else settle(write, DISCARDED);
    } else {
      if (action === "discard") return true;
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
        // A page read after the reply includes both this edit and any it merged with.
        if (options.values && active && !active.taken) return;
        asked = false;
        reading = true;
        tell();
        try {
          await refresh();
        } catch {
          failed = connected && !asked;
        }
        reading = false;
        showSaved();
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
      const change = outgoing(write.change);
      if (!change) {
        write.stands = "held";
        write.refused = PAGE_UPDATE;
        keepWrites();
        continue;
      }
      write.stands = "going";
      const missing = new Set<string>();
      active = { write, missing, taken: false };
      // Once sent, a lost reply must not let a later offline edit replace this write.
      write.versions = null;
      tell();
      if ("ops" in write.change)
        for (const op of write.change.ops) {
          const record = records.get(op.id);
          if (op.op === "add" && !record) missing.add(op.id);
        }
      const said: AppWriteOutcome = landed(write)
        ? { outcome: "taken" }
        : await link.write(write.id, change).catch((): AppWriteOutcome => ({ outcome: "unknown" }));
      if (closed) break;
      const discarded = !isEntry(write);
      if (
        said.outcome === "taken" ||
        (discarded && said.outcome === "refused" && said.why !== PAGE_ENGINE_UPDATE)
      ) {
        if ("ops" in write.change) {
          if (said.outcome === "taken" && said.revision !== undefined)
            advanceRemoves(write, said.revision);
          // A failed refresh retries the read alone. The page still awaits its record.
          active.taken = true;
          keepWrites();
          asked = true;
        } else {
          active = undefined;
          asked = true;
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
      } else if (discarded && said.outcome === "refused") {
        needsPageUpdate = true;
        write.stands = "held";
      } else if (discarded) {
        // A receipt has no entry to review. Retry it with the read instead.
        write.stands = "queued";
        failed = connected;
      } else {
        write.stands = "held";
        write.refused = said.outcome === "refused" ? said.why : null;
        if ("values" in write.change && write.refused !== null) asked = true;
        // The person sees what it is now before they press Try again.
        if (said.outcome === "refused" && said.record) {
          if (refusedDelete(write)) write.refused = DELETE_CHANGED;
          const { id, now } = said.record;
          if (now === null) {
            records.delete(id);
            if (missingEntry(write.change)) write.refused = NO_RECORD;
          }
          const changed = now === null ? [] : [keep(now)];
          send({ appRecords: { changed, removed: now === null ? [id] : [] } });
        }
      }
      keepWrites();
    }
  }

  function missingEntry(change: StoredChange) {
    return "ops" in change && change.ops.some((op) => op.op === "update" && !records.has(op.id));
  }

  function wrongList(change: StoredChange): boolean {
    return (
      "ops" in change &&
      change.ops.some((op) => {
        if (op.op !== "update" || op.collection === undefined) return false;
        const record = records.get(op.id);
        return record !== undefined && record.collection !== op.collection;
      })
    );
  }

  function write(change: StoredChange, reply: Write["reply"], frame?: symbol): void {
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
    const last = writes.at(-1);
    if (last) last.versions = null;
    const order = Math.max(Date.now(), (last?.order ?? 0) + 1);
    // A live editor can clear the form on submit. Keep the whole draft for review until Discard.
    const refused = wrongList(change) ? WRONG_LIST : missingEntry(change) ? NO_RECORD : null;
    writes.push({
      ...(frame && { frame }),
      ...{ id: randomId(), order, change, seen: removalSnapshot(change) },
      stands: refused ? "held" : "queued",
      versions: "values" in change ? [change.values] : null,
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
    keepsValues: options.values !== undefined,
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
      if (here) needsPageUpdate = connection.pageEdits === false;
      const app = here ? apps.find(({ id }) => id === appId) : undefined;
      if (here && app === undefined) return end();
      if (
        app &&
        (!connected ||
          app.changed !== newest ||
          (options.values && app.updatedAt !== updatedAt) ||
          start !== connection.engineStartId)
      ) {
        reload ||= start !== connection.engineStartId;
        start = connection.engineStartId;
        newest = app.changed;
        updatedAt = app.updatedAt;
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
    open(tellFrame, onRefresh, initial = values, unfinished = false) {
      const origin = Symbol();
      let open = true;
      const say = (message: AppToPage) => {
        if (open) tellFrame(message);
      };
      // An empty recovery still knows which saved values failed to open.
      let displayed = initial ?? values;
      let current = initial ?? [];
      let editing = false;
      let edited = unfinished;
      let offered: PageValues | undefined;
      function refresh() {
        if (!open || closed || !offered) return;
        edited = false;
        showSaved();
      }
      function show() {
        const changed = JSON.stringify(displayed) !== JSON.stringify(values);
        if (!changed && !offered) return;
        if (editing || edited) {
          // A second change can replace a different field while Refresh is already in view.
          if (edited && offered !== values) {
            offered = values;
            onRefresh?.(refresh);
          }
          return;
        }
        displayed = current = values;
        offered = undefined;
        onRefresh?.(null);
      }
      const frame = { say, show };
      frames.add(frame);
      if (options.values) showSaved();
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
        receive({ appWrite, result, kept, full, editing: busy, edited: dirty }) {
          if (!open || closed) return;
          if (options.values && (busy !== undefined || dirty !== undefined)) {
            editing = busy ?? editing;
            edited = dirty ?? edited;
            showSaved();
          }
          const next = kept === undefined ? null : pageValuesOf(kept);
          if (next && options.values && JSON.stringify(next) !== JSON.stringify(current)) {
            // Keep the other frame's keys on both sides, but compare this edit with what it saw.
            const prior = pageValueChanges(next)(values, current);
            const combined = pageValueChanges(current)(values, next);
            const before = prior && combined ? prior : current;
            const previous = values;
            values = prior && combined ? combined : next;
            current = next;
            displayed = initial === null ? values : next;
            pageError = null;
            const last = writes.at(-1);
            if (
              last?.versions &&
              last.stands !== "held" &&
              "values" in last.change &&
              JSON.stringify(last.change.values) === JSON.stringify(before) &&
              (!store?.current ||
                (store.current(last.id, true) === true &&
                  canCombine(last.change, values, last.versions)))
            ) {
              // A private queue needs the same receipt if an undo outpaces its storage.
              if (store?.current) {
                last.id = randomId();
                last.versions.push(values);
              }
              last.change.values = values;
              keepWrites();
            } else {
              write({ values, before }, (error) => {
                if (error !== TOO_MANY) return;
                values = previous;
                pageError = "Your last change was not saved. Too many changes are waiting.";
                show();
                tell();
              });
            }
          }
          if (next && options.values) {
            if (full) pageError = PAGE_FULL;
            else if (pageError === PAGE_FULL) pageError = null;
            tell();
          }
          if (appWrite === undefined) return;
          const { n, ops } = asRecord(appWrite) ?? {};
          if (!Number.isSafeInteger(n)) return;
          let problem = APP_ENTRY_ERRORS.invalid;
          const refuse = (error: string, reason = error) => {
            result?.(reason);
            say({ appReply: { n: n as number, error } });
          };
          const given = pageOpsOf(ops, (cause) => {
            problem = APP_ENTRY_ERRORS[cause];
          });
          if (given === null) return refuse(NOT_AN_ENTRY, problem);
          const now = Date.now();
          recent = recent.filter((at) => now - at < WRITES_WITHIN_MS);
          if (recent.length >= MOST_WRITES) return refuse(TOO_FAST, APP_ENTRY_ERRORS.fast);
          recent.push(now);
          const filled = given.map((op) =>
            op.op === "add" ? { ...op, id: randomId() } : onRecord(op),
          );
          if (filled.includes(null)) return refuse(NO_RECORD);
          const whole = appOpsOf(filled);
          if (whole === null) return refuse(NOT_AN_ENTRY, problem);
          const ids = whole.flatMap((op) => (op.op === "add" ? [op.id] : []));
          write(
            { ops: whole },
            (error) => {
              // A discarded or closed queue entry already has its own outcome.
              if (error !== DISCARDED && error !== CLOSED) result?.(error);
              say({
                appReply: error === undefined ? { n: n as number, ids } : { n: n as number, error },
              });
            },
            origin,
          );
        },
        close() {
          if (!open) return;
          open = false;
          frames.delete(frame);
          if (!closed && options.values) showSaved();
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
        if (!one || !shown.review?.canRetry) return;
        if (!current(one)) return void drain();
        if (one.refused !== null) {
          // Only the fields just shown can replace newer values. Other writes keep their
          // original comparisons, including edits queued behind this one.
          if (store?.current) one.slot ??= one.id;
          one.id = randomId();
          if ("ops" in one.change)
            one.change.ops = one.change.ops.map((op) => {
              if (op.op === "update")
                return { ...op, was: wasOf(op.set, records.get(op.id)!.values) };
              return op;
            });
          else if (shown.review.page) one.change = shown.review.page;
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
      const index = writes.findIndex((write) => write.id === shown.review?.id);
      const one = writes[index];
      if (!one || !waiting(one)) return;
      if (!current(one, "discard")) return void drain();
      if (one.slot && one.refused === null && "values" in one.change) {
        // A private copy cannot stop another window sending the old retry.
        if (store?.discardRetry?.(one.slot) === false) {
          failedDiscard = one.id;
          return tell();
        }
        failedDiscard = null;
        one.change = { discarded: true };
        one.stands = "queued";
      }
      // Later edits can expect the discarded value even offline, before a refusal blocks them.
      const ids = new Set("ops" in one.change ? one.change.ops.map((op) => op.id) : [""]);
      for (const other of writes.slice(index + 1)) {
        if (other.stands !== "queued" && other.stands !== "blocked") continue;
        const overlaps =
          "ops" in other.change ? other.change.ops.some((op) => ids.has(op.id)) : ids.has("");
        if (overlaps) {
          other.stands = "held";
          other.refused = "An earlier change was discarded. Check this one.";
        }
      }
      if (!isEntry(one)) {
        keepWrites();
        void drain();
      } else settle(one, DISCARDED);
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

function pageOpsOf(value: unknown, refuse: (cause: "long" | "total") => void): PageOp[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_APP_OPS) return null;
  const ops = value.map((each): PageOp | null => {
    const { op, id, collection, values, set, seen, revision } = asRecord(each) ?? {};
    if (op === "add" && isAppKey(collection)) {
      const fields = appValuesOf(values, refuse);
      return fields && { op, collection, values: fields };
    }
    if (typeof id !== "string") return null;
    if (op === "update") {
      const fields = appValuesOf(set, refuse);
      if (!fields || (collection !== undefined && !isAppKey(collection))) return null;
      const list = collection === undefined ? {} : { collection };
      if (seen === undefined) return { op, id, set: fields, ...list };
      const prior = appValuesOf(seen, refuse);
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
  return restored(kept).some(
    ({ refused, change }) => refused === null && outgoing(change) !== null,
  );
}

export function countStoredAppWrites(kept: string | null): number {
  return restored(kept).filter(isEntry).length;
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
      const { id, attempt, order, change, refused, seen } = asRecord(each) ?? {};
      const { ops, values, before, discarded } = asRecord(change) ?? {};
      const base = pageValuesOf(before);
      if (before !== undefined && !base) return [];
      const [set, kept] = [appOpsOf(ops), pageValuesOf(values)];
      const receipt = discarded === true && typeof attempt === "string";
      if (typeof id !== "string" || (!receipt && set === null && kept === null)) return [];
      return [
        {
          ...(typeof attempt === "string" ? { id: attempt, slot: id } : { id }),
          again: false,
          reply: () => {},
          seen: typeof seen === "string" ? seen : undefined,
          order: typeof order === "number" ? order : 0,
          stands: typeof refused === "string" ? "held" : "queued",
          refused: typeof refused === "string" ? refused : null,
          change: receipt
            ? { discarded: true }
            : set
              ? { ops: set }
              : { values: kept!, ...(base && { before: base }) },
        },
      ];
    })
    .sort((a, b) => a.order - b.order);
}
