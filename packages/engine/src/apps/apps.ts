// Apps (#6634): an interactive page with an identity, records the engine keeps and versions of its
// source. People and the bots allowed to change the same records through one checked write, and
// nothing here starts a run. A version is source only, so using another one never touches a record.
//
// What a person writes in an app is private: no event, receipt or refusal repeats it. An event says
// that an app changed, and what is written goes beside it (`NewEvent.beside`), into these tables.
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  mergePageValues,
  pageValuesOf,
  APP_VALUES_BAD,
  PAGE_UPDATE,
} from "@clawtrate/core/page-merge";
import { forgetGoogleReadIn, passGoogleRead } from "../connections/google-models.ts";
import { stmt } from "../statements.ts";
import { cutAtWord } from "../tasks/commands.ts";
import type {
  Command,
  Decider,
  Decision,
  NewEvent,
  Payload,
  Projector,
  StateView,
} from "../types.ts";
import {
  APP_ICONS,
  APP_NAME_MAX_CHARS,
  APP_NOTE_MAX_CHARS,
  APP_TINTS,
  hasForbiddenControlCharacter,
  MAX_APP_CHANGES,
  MAX_APP_OPS,
  MAX_APP_RECORDS,
  MAX_APP_SOURCE_BYTES,
  MAX_APP_VERSIONS,
  MAX_APP_WRITE_BYTES,
  MAX_APPS,
  type AppAccess,
  type AppCollection,
  type AppIcon,
  type AppOp,
  type AppPageValues,
  type AppSummary,
  type AppTint,
  type AppValues,
  type AppVersion,
} from "../wire/frames.ts";
import { filled, fitting, grown, isObject, oneLine, whole } from "./shape.ts";

export const APP_BOT_MOVING = "This bot is moving to another computer. Wait until the move ends.";
export const APP_GONE = "That app is no longer available.";
export const APPS_FULL = `Clawtrate keeps at most ${MAX_APPS} apps. Delete one for good first.`;
export const APPS_FULL_REMOVED = `Clawtrate keeps at most ${MAX_APPS} apps, and some of these are removed ones. Delete one of those for good first.`;
export const APP_UNNAMED = `An app needs a name of at most ${APP_NAME_MAX_CHARS} characters, on one line.`;
export const APP_ICON_BAD = `An app's icon is one of: ${APP_ICONS.join(", ")}.`;
export const APP_TINT_BAD = `An app's colour is one of: ${APP_TINTS.join(", ")}.`;
export const APP_NOTE_BAD = `Say what the version changes in at most ${APP_NOTE_MAX_CHARS} characters.`;
export const APP_SOURCE_BAD = `An app's source is JSX or HTML of at most ${MAX_APP_SOURCE_BYTES / 1024} KB.`;
export const APP_NOT_HERE = "An app is made in a chat of the bot that makes it.";
export const APP_NOT_ITS_BOT = "Only the bot that made an app can propose a new version of it.";
export const APP_READ_ONLY = "You can read this app's entries, and not change them.";
export const APP_WRITE_BAD = `A write is a list of 1 to ${MAX_APP_OPS} changes, each an add, an update or a remove with the entry's id.`;
export const APP_WRITE_LARGE =
  "These changes are too large to save together. Save fewer entries at a time.";
export const APP_UPDATE_BAD =
  "An update names the fields it sets, and in `was` the value it saw in each of them.";
export const APP_NO_COLLECTION = "The app has no such collection.";
export const APP_RECORDS_FULL = `An app keeps at most ${MAX_APP_RECORDS} entries. Remove some first.`;
export const APP_ENTRY_THERE = "There is another entry with that id already.";
export const APP_ENTRY_REMOVED = "That entry was removed.";
export const APP_ENTRY_CHANGED = "That entry changed since. Look at it again.";
export const APP_UNDO_GONE = "That change can't be undone any more.";
export const APP_VERSION_GONE = "That version is no longer kept.";
export const APP_VERSION_NOT_PROPOSED = "That version isn't waiting for an answer.";
export const APP_ACCESS_BAD = "A bot can read an app's entries, change them, or neither.";
export const APP_ACCESS_OWN = "The bot that made an app can always use it.";
export const APP_NO_PAGE = "That page can't be kept as an app.";
export const APP_PAGE_KEPT = "That page is an app already.";
export const APP_PAGE_ENTRIES = "A saved page can't show entries. Make a new app instead.";
export const APP_NO_VALUES = "That app keeps entries, not what a page sets.";
export { APP_VALUES_BAD };

/** A page as `render_page` hands it over. */
export const PAGE_TYPE = "application/vnd.clawtrate.page";
/** A page handed over is compiled, its libraries with it, so it is larger than what a bot writes. */
const MAX_PAGE_BYTES = 256 * 1024;
const TITLE_CHARS = 80;

/**
 * Who did something, as it is kept: a person, null for the original owner and none for a device
 * that is nobody's, or a bot, with its name for once it is gone.
 */
export type KeptActor =
  | { person?: string | null }
  /** `made`: when it was, as a later bot can have its id. `asked`: who it wrote an entry for. */
  | { bot: string; name: string; made: number; asked?: string | null };

export const writer = (by: KeptActor) => ("bot" in by ? by.asked : by.person);

export interface KeptRecord {
  id: string;
  collection: string;
  /** As written: a field added since isn't there (`filled`). */
  values: AppValues;
  revision: number;
  createdAt: number;
  createdBy: KeptActor;
  updatedAt: number;
  updatedBy: KeptActor;
  /** Someone else may have written part of it even when its first and last writers match. */
  mixed: boolean;
}

type ChangeRecord = KeptRecord & { defaulted?: string[] };

export interface KeptAppChange {
  change: number;
  at: number;
  by: KeptActor;
  op: AppOp["op"];
  /** The record before it; null for an add. */
  before: ChangeRecord | null;
  /** And after; null for a remove. */
  after: ChangeRecord | null;
}

export interface KeptApp extends AppSummary {
  collections: AppCollection[];
  recordCount: number;
  /** The page it was saved from, when it was. */
  fileId: string | null;
}

export interface KeptAppVersion extends Pick<AppVersion, "n" | "note" | "madeAt" | "state"> {
  madeBy: KeptActor;
  kind: "jsx" | "html";
  source: string;
  /** What it needs of the app's shape beside what was there, as its bot gave it. */
  adds: unknown;
}

export type AppLevel = AppAccess["level"] | "none";

type PageApp = Pick<KeptApp, "id" | "botId" | "taskId" | "fileId"> & {
  linked: boolean;
  removedAt: number;
};

export interface AppView {
  /** An app in use, even if its bot has gone. */
  app(id: unknown): KeptApp | undefined;
  removedApp(id: unknown): PageApp | undefined;
  /** Why no other app can be made: the removed ones count, as they are kept. */
  appsFull(): string | undefined;
  /** Whether an app was removed, or a change of a record made, by `before`: `apps.expire` clears them. */
  oldApps(before: number): boolean;
  /** The apps in use the bot may read: its own, then those a person let it use. */
  appsFor(botId: string): KeptApp[];
  expiringPages(before: number): PageApp[];
  /** A move would leave even a recently removed app behind. */
  hasApps(botId: string): boolean;
  /** Only unsaved apps go with the bot, including those in Recently deleted. */
  botUnsavedApps(botId: string): string[];
  /** The apps made in the task nobody saved: they go with it (`leaveTaskApps`), removed ones too. */
  unsavedApps(taskId: string): string[];
  pageKept(fileId: string): boolean;
  pageValues(id: string): AppPageValues;
  appVersion(id: string, n: unknown): KeptAppVersion | undefined;
  /** The version made last, whatever became of it. */
  lastAppVersion(id: string): number;
  /** What the bot may do with the app's records: anything with one it made. */
  appLevel(app: Pick<KeptApp, "id" | "botId">, botId: string): AppLevel;
  appRecord(id: string, recordId: string): KeptRecord | undefined;
  removedRecord(id: string, recordId: string): boolean;
  appChange(id: string, change: unknown): KeptAppChange | undefined;
  /** The newest change kept of a record. */
  lastAppChange(id: string, recordId: string): KeptAppChange | undefined;
}

type Row = Record<string, unknown>;

const json = <T>(value: unknown): T => JSON.parse(String(value)) as T;
const orNull = <T>(value: unknown, as: (value: unknown) => T): T | null =>
  value == null ? null : as(value);

// Keep the links for Undo, but expose neither until the bot is back.
const SUMMARY = `apps.id, COALESCE(bots.id, '') AS bot_id, apps.name, apps.icon, apps.tint, apps.saved,
  CASE WHEN bots.id IS NOT NULL THEN apps.task_id END AS task_id,
  apps.pinned_at, apps.opened_at, apps.version, apps.proposed, apps.changed, apps.updated_at`;
const VISIBLE = `FROM apps LEFT JOIN bots ON bots.id = apps.bot_id AND bots.status <> 'removed'
  WHERE (bots.id IS NOT NULL OR apps.saved = 1)`;
const IN_USE = `${VISIBLE} AND apps.removed_at IS NULL`;
const DETAIL = `SELECT ${SUMMARY}, apps.collections_json, apps.record_count, apps.file_id ${IN_USE}`;
export const REMOVED = `SELECT ${SUMMARY}, apps.removed_at, apps.record_count, apps.file_id,
  apps.task_id AS page_task_id ${VISIBLE} AND apps.removed_at IS NOT NULL`;

const PAGE_APP = `SELECT apps.id, apps.bot_id, apps.task_id, apps.file_id, apps.removed_at,
  (SELECT json_extract(messages.file_json, '$.app') FROM files
   JOIN messages ON messages.id = files.message_id WHERE files.id = apps.file_id) AS linked`;
const pageApp = (row: Row): PageApp => ({
  id: String(row.id),
  botId: String(row.bot_id),
  taskId: orNull(row.task_id, String),
  fileId: orNull(row.file_id, String),
  linked: row.linked === row.id,
  removedAt: Number(row.removed_at),
});

export const toSummary = (row: Row): AppSummary => ({
  id: String(row.id),
  botId: String(row.bot_id),
  name: String(row.name),
  icon: row.icon as AppIcon,
  tint: row.tint as AppTint,
  saved: row.saved === 1,
  taskId: orNull(row.task_id, String),
  pinnedAt: orNull(row.pinned_at, Number),
  openedAt: orNull(row.opened_at, Number),
  version: Number(row.version),
  proposed: orNull(row.proposed, Number),
  changed: Number(row.changed),
  updatedAt: Number(row.updated_at),
});

const toApp = (row: Row): KeptApp => ({
  ...toSummary(row),
  collections: json(row.collections_json),
  recordCount: Number(row.record_count),
  fileId: orNull(row.file_id, String),
});

export const toRecord = (row: Row): KeptRecord => ({
  id: String(row.id),
  collection: String(row.collection),
  values: json(row.values_json),
  revision: Number(row.revision),
  createdAt: Number(row.created_at),
  createdBy: json(row.created_by),
  updatedAt: Number(row.updated_at),
  updatedBy: json(row.updated_by),
  mixed: row.mixed === 1,
});

export const toChange = (row: Row): KeptAppChange => ({
  change: Number(row.change),
  at: Number(row.at),
  by: json(row.by_json),
  op: row.op as AppOp["op"],
  before: orNull(row.before_json, json<ChangeRecord>),
  after: orNull(row.after_json, json<ChangeRecord>),
});

export const botUnsavedApps = (db: DatabaseSync, botId: string): string[] =>
  stmt(db, "SELECT id FROM apps WHERE bot_id = ? AND saved = 0")
    .all(botId)
    .map(({ id }) => String(id));

/**
 * What a question before a delete is told of the unsaved apps that go: nothing for none, and which
 * ones only where the asker may delete (`mayDelete`).
 */
export const unsavedOf = (ids: string[], mayDelete: boolean) =>
  ids.length > 0 ? { unsavedApps: ids.length, ...(mayDelete && { unsavedAppIds: ids }) } : {};

export const appView = (db: DatabaseSync): AppView => {
  const one = (sql: string, ...values: (string | number)[]) => stmt(db, sql).get(...values);
  return {
    app(id) {
      if (typeof id !== "string") return undefined;
      const row = one(`${DETAIL} AND apps.id = ?`, id);
      return row && toApp(row);
    },
    removedApp(id) {
      if (typeof id !== "string") return undefined;
      const row = one(`${PAGE_APP} ${VISIBLE} AND apps.removed_at IS NOT NULL AND apps.id = ?`, id);
      return row && pageApp(row);
    },
    appsFull() {
      const row = one("SELECT COUNT(*) AS n, COUNT(removed_at) AS removed FROM apps");
      if (Number(row?.n) < MAX_APPS) return undefined;
      return Number(row?.removed) > 0 ? APPS_FULL_REMOVED : APPS_FULL;
    },
    oldApps: (before) =>
      one(
        `SELECT 1 FROM apps WHERE removed_at <= ?1
         UNION ALL SELECT 1 FROM app_changes WHERE at <= ?1 LIMIT 1`,
        before,
      ) !== undefined,
    // shortcut: after a clock that ran ahead is set right, an app stays high in the list until that time, give sync its own number if that matters
    appsFor: (botId) =>
      stmt(
        db,
        `${DETAIL} AND (bots.id = ?1
           OR EXISTS (SELECT 1 FROM app_access WHERE app_id = apps.id AND app_access.bot_id = ?1))
         ORDER BY apps.bot_id <> ?1, apps.updated_at DESC`,
      )
        .all(botId)
        .map(toApp),
    expiringPages: (before) =>
      stmt(
        db,
        `${PAGE_APP} FROM apps WHERE removed_at <= ? AND task_id IS NOT NULL AND file_id IS NOT NULL`,
      )
        .all(before)
        .map(pageApp),
    hasApps: (botId) => one("SELECT 1 FROM apps WHERE bot_id = ? LIMIT 1", botId) !== undefined,
    botUnsavedApps: (botId) => botUnsavedApps(db, botId),
    unsavedApps: (taskId) =>
      stmt(db, "SELECT id FROM apps WHERE task_id = ? AND saved = 0")
        .all(taskId)
        .map(({ id }) => String(id)),
    pageKept: (fileId) => one(`SELECT 1 ${IN_USE} AND apps.file_id = ?`, fileId) !== undefined,
    pageValues: (id) => [
      ...new Map(
        json<AppPageValues>(one("SELECT values_json FROM apps WHERE id = ?", id)?.values_json),
      ),
    ],
    appVersion(id, n) {
      if (!Number.isSafeInteger(n)) return undefined;
      const row = one("SELECT * FROM app_versions WHERE app_id = ? AND n = ?", id, n as number);
      return (
        row && {
          n: Number(row.n),
          note: String(row.note),
          madeAt: Number(row.made_at),
          madeBy: json(row.made_by),
          state: row.state as AppVersion["state"],
          kind: row.kind as KeptAppVersion["kind"],
          source: String(row.source),
          adds: json(row.adds_json),
        }
      );
    },
    lastAppVersion: (id) =>
      Number(one("SELECT MAX(n) AS n FROM app_versions WHERE app_id = ?", id)?.n),
    appLevel(app, botId) {
      if (app.botId && app.botId === botId) return "change";
      const row = one(
        "SELECT level FROM app_access WHERE app_id = ? AND bot_id = ?",
        app.id,
        botId,
      );
      return row === undefined ? "none" : (row.level as AppLevel);
    },
    appRecord(id, recordId) {
      const row = one("SELECT * FROM app_records WHERE app_id = ? AND id = ?", id, recordId);
      return row && toRecord(row);
    },
    removedRecord: (id, recordId) =>
      one("SELECT 1 FROM app_removed_records WHERE app_id = ? AND id = ?", id, recordId) !==
      undefined,
    appChange(id, change) {
      if (!Number.isSafeInteger(change)) return undefined;
      const sql = "SELECT * FROM app_changes WHERE app_id = ? AND change = ?";
      const row = one(sql, id, change as number);
      return row && toChange(row);
    },
    lastAppChange(id, recordId) {
      const row = one(
        "SELECT * FROM app_changes WHERE app_id = ? AND record_id = ? ORDER BY change DESC LIMIT 1",
        id,
        recordId,
      );
      return row && toChange(row);
    },
  };
};

const NOTHING: Decision = { events: [], effects: [] };
const only = (...events: NewEvent[]): Decision => ({ events, effects: [] });

/** Whose command it is, as the server says. Until there is a team, every device is the owner's. */
const personOf = (state: StateView, { from }: Command): KeptActor => {
  if (from?.person !== undefined) return { person: from.person };
  return from === undefined || from.owner || !state.team() ? { person: null } : {};
};
const botOf = (state: StateView, botId: unknown): KeptActor | undefined => {
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  return bot === undefined || bot.status === "removed"
    ? undefined
    : { bot: bot.id, name: bot.name, made: bot.createdAt };
};

/** The name and look in `payload`, each only when it is given, or why one is refused. */
function lookOf(
  payload: Payload,
): Partial<Pick<AppSummary, "name" | "icon" | "tint">> | { refused: string } {
  const { icon, tint } = payload;
  const name = oneLine(payload.name, APP_NAME_MAX_CHARS);
  if (payload.name !== undefined && name === undefined) return { refused: APP_UNNAMED };
  if (icon !== undefined && !APP_ICONS.includes(icon as AppIcon)) return { refused: APP_ICON_BAD };
  if (tint !== undefined && !APP_TINTS.includes(tint as AppTint)) return { refused: APP_TINT_BAD };
  return {
    ...(name !== undefined && { name }),
    ...(icon !== undefined && { icon: icon as AppIcon }),
    ...(tint !== undefined && { tint: tint as AppTint }),
  };
}

/** A version's source and note, or why they are refused. */
function versionOf({
  kind,
  source,
  note = "",
}: Payload): { kind: "jsx" | "html"; source: string; note: string } | { refused: string } {
  if ((kind !== "jsx" && kind !== "html") || typeof source !== "string" || source.trim() === "")
    return { refused: APP_SOURCE_BAD };
  if (Buffer.byteLength(source) > MAX_APP_SOURCE_BYTES) return { refused: APP_SOURCE_BAD };
  const said = typeof note === "string" ? note.trim() : undefined;
  if (said === undefined || said.length > APP_NOTE_MAX_CHARS || hasForbiddenControlCharacter(said))
    return { refused: APP_NOTE_BAD };
  return { kind, source, note: said };
}

/** No collection ever goes, so a record's is there. */
export const collectionOf = (
  collections: AppCollection[],
  { collection }: Pick<KeptRecord, "collection">,
): AppCollection => collections.find(({ key }) => key === collection)!;

/** The record in a few words: its first text, or what one entry of its collection is called. */
export const titleField = (collection: AppCollection, values: AppValues) =>
  collection.fields.find(
    ({ key, type }) => (type === "text" || type === "choice") && String(values[key] ?? "").trim(),
  );

function titleOf(collections: AppCollection[], record: KeptRecord): string {
  const collection = collectionOf(collections, record);
  const values = filled(collection, record.values);
  const field = titleField(collection, values);
  const said = field ? String(values[field.key]).trim() : collection.one;
  return cutAtWord(said.replace(/\s+/g, " "), TITLE_CHARS);
}

// Defaults are immutable but can be added later. Keep their keys beside the raw values Undo needs.
function changeRecord(collections: AppCollection[], record: KeptRecord) {
  const shown = filled(collectionOf(collections, record), record.values);
  const defaulted = Object.keys(shown).filter((key) => shown[key] !== (record.values[key] ?? null));
  return JSON.stringify({ ...record, defaulted });
}

/** History shows the defaults at the time of the edit. Undo compares both versions as read today. */
export function undoRefusal(app: KeptApp, { before, after }: KeptAppChange): string | undefined {
  if (before === null) return undefined;
  if (after === null) return app.recordCount >= MAX_APP_RECORDS ? APP_RECORDS_FULL : undefined;
  const collection = collectionOf(app.collections, before);
  return isDeepStrictEqual(filled(collection, before.values), filled(collection, after.values))
    ? APP_UNDO_GONE
    : undefined;
}

/** One change of a write, before it has its number. */
type Written = Omit<KeptAppChange, "change" | "at" | "by">;

const written = (
  app: Pick<KeptApp, "id" | "collections">,
  by: KeptActor,
  writes: Written[],
  count: number,
  from?: unknown,
): Decision =>
  writes.length === 0
    ? NOTHING
    : only({
        kind: "app.written",
        payload: { appId: app.id, changes: writes.length },
        beside: { by, writes, count, from, collections: app.collections },
      });

const RECORD_ID = /^[\w.:-]{1,64}$/;

/** All of `ops`, in order, each on the records as those before it leave them; or none of them. */
export function writeRecords(
  state: Pick<StateView, "appRecord" | "removedRecord">,
  app: Pick<KeptApp, "id" | "collections" | "recordCount">,
  ops: unknown,
  by: KeptActor,
  at: number,
  from?: unknown,
): Decision {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > MAX_APP_OPS)
    return { refused: APP_WRITE_BAD };
  if (Buffer.byteLength(JSON.stringify(ops)) > MAX_APP_WRITE_BYTES)
    return { refused: APP_WRITE_LARGE };
  const now = new Map<string, KeptRecord | null>();
  const writes: Written[] = [];
  let count = app.recordCount;
  for (const given of ops as unknown[]) {
    const op = isObject(given) ? given : {};
    const { id } = op;
    if (typeof id !== "string" || !RECORD_ID.test(id)) return { refused: APP_WRITE_BAD };
    const before = now.has(id) ? now.get(id)! : (state.appRecord(app.id, id) ?? null);
    const conflict = (refused: string): Decision => ({
      refused,
      refusedFor: id,
      refusedKind: "app-record-changed",
    });
    const put = (kind: AppOp["op"], after: KeptRecord | null) => {
      writes.push({ op: kind, before, after });
      now.set(id, after);
    };
    const key = op.op === "add" ? op.collection : before?.collection;
    const collection = app.collections.find((each) => each.key === key);
    if (op.op === "add") {
      if (collection === undefined) return { refused: APP_NO_COLLECTION };
      const fits = fitting(collection, op.values, "add");
      if ("refused" in fits) return fits;
      const made = whole(collection, fits.values);
      if ("refused" in made) return made;
      if (before !== null) {
        // The same entry sent again under another command's id: it is there once.
        const same =
          before.collection === key &&
          isDeepStrictEqual(filled(collection, before.values), filled(collection, made.values));
        if (same) continue;
        return conflict(APP_ENTRY_THERE);
      }
      if (now.has(id) || state.removedRecord(app.id, id)) return conflict(APP_ENTRY_REMOVED);
      count += 1;
      if (count > MAX_APP_RECORDS) return { refused: APP_RECORDS_FULL };
      put("add", {
        ...{ id, collection: collection.key, values: made.values, revision: 1, mixed: false },
        ...{ createdAt: at, createdBy: by, updatedAt: at, updatedBy: by },
      });
    } else if (op.op === "update") {
      const { set, was } = op;
      if (!isObject(set) || !isObject(was) || Object.keys(set).length === 0)
        return { refused: APP_UPDATE_BAD };
      if (!Object.keys(set).every((each) => Object.hasOwn(was, each)))
        return { refused: APP_UPDATE_BAD };
      if (before === null || collection === undefined) return conflict(APP_ENTRY_REMOVED);
      if (op.collection !== undefined && op.collection !== before.collection)
        return { refused: "That entry belongs to another list." };
      const fits = fitting(collection, set, "update");
      if ("refused" in fits) return fits;
      const { values } = fits;
      const is = filled(collection, before.values);
      const changed = collection.fields.find(
        ({ key: each }) =>
          Object.hasOwn(values, each) && is[each] !== was[each] && is[each] !== values[each],
      );
      if (changed !== undefined)
        return conflict(`${changed.label} was changed since. Look at it again.`);
      if (Object.keys(values).every((each) => is[each] === values[each])) continue;
      const after = whole(collection, { ...before.values, ...values });
      if ("refused" in after) return after;
      const revision = before.revision + 1;
      put("update", {
        ...before,
        ...{ values: after.values, revision, updatedAt: at, updatedBy: by },
      });
    } else if (op.op === "remove") {
      if (before === null) return conflict(APP_ENTRY_REMOVED);
      if (
        op.revision !== before.revision ||
        (op.collection !== undefined && op.collection !== before.collection)
      )
        return conflict(APP_ENTRY_CHANGED);
      count -= 1;
      put("remove", null);
    } else return { refused: APP_WRITE_BAD };
  }
  const decision = written(app, by, writes, count, from);
  // A successful no-op has no revision to pass on to a queued Delete.
  if (
    from === undefined &&
    ops.length === 1 &&
    writes[0]?.op === "update" &&
    !("refused" in decision)
  )
    decision.made = [String(writes[0].after!.revision)];
  return decision;
}

/** The app's new version by `payload`, on `before`'s shape, or why it is refused. */
function nextVersion(
  before: readonly AppCollection[],
  adds: unknown,
  payload: Payload,
): (ReturnType<typeof versionOf> & { collections: AppCollection[] }) | { refused: string } {
  const version = versionOf(payload);
  if ("refused" in version) return version;
  const shape = grown(before, adds);
  return "refused" in shape ? shape : { ...version, ...shape };
}

/**
 * The app's shape once `version` runs, or why it can't. One that ran before has all it needs there
 * already, so going back to it never fails; the shape can have grown otherwise since another was made.
 */
export const shapeWith = (app: KeptApp, version: KeptAppVersion): ReturnType<typeof grown> =>
  version.state === "used"
    ? { collections: app.collections }
    : grown(app.collections, version.adds);

function useVersion(app: KeptApp, n: number, collections: AppCollection[]): NewEvent {
  // Collections, fields and choices only append. A new label alone changes no record.
  const grew = collections.some(({ fields }, i) =>
    fields.some((field, j) => {
      const was = app.collections[i]?.fields[j];
      return (
        !was ||
        field.required !== was.required ||
        field.default !== was.default ||
        field.options?.length !== was.options?.length
      );
    }),
  );
  return { kind: "app.version.used", payload: { appId: app.id, n }, beside: { collections, grew } };
}

function pageChange({ id, taskId, fileId, linked }: PageApp, keep: boolean): NewEvent[] {
  // The page may have been saved as another app while this one was removed.
  if (taskId === null || fileId === null || linked === keep) return [];
  return [{ kind: "file.app", taskId, payload: { fileId, app: keep ? id : null } }];
}

export const APP_DECIDERS: Record<string, Decider> = {
  /**
   * `{ botId, taskId, name, icon, tint, collections, kind, source, note? }`, `make_app`'s for the bot
   * its token stands for. The app is the task's until a person saves it. Its id is `made[0]`.
   */
  "app.make"(state, { payload }, newId) {
    const { botId, taskId, collections = [] } = payload;
    const by = botOf(state, botId);
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (by === undefined || task === undefined || task.botId !== botId)
      return { refused: APP_NOT_HERE };
    if (state.movingBots.has(task.botId)) return { refused: APP_BOT_MOVING };
    const full = state.appsFull();
    if (full !== undefined) return { refused: full };
    const look = lookOf(payload);
    if ("refused" in look) return look;
    if (look.name === undefined) return { refused: APP_UNNAMED };
    if (look.icon === undefined) return { refused: APP_ICON_BAD };
    if (look.tint === undefined) return { refused: APP_TINT_BAD };
    const version = nextVersion([], collections, payload);
    if ("refused" in version) return version;
    const { collections: adds, ...made } = version;
    const app = { id: newId(), botId, taskId: task.id, saved: false, ...look };
    return only({
      kind: "app.made",
      payload: { app },
      beside: { by, version: made, adds },
    });
  },

  /**
   * `{ taskId, fileId, name?, icon?, tint?, values? }`: a page a bot handed over in a task, kept as a
   * saved app with what a person set on it. It has no collections. The server gives the page's
   * `source`, whatever the payload says.
   */
  "app.save-page"(state, command, newId) {
    const { payload } = command;
    const { taskId, fileId, source, values = [] } = payload;
    const file = typeof fileId === "string" ? state.storedFile(fileId) : undefined;
    const task = file && state.task(file.taskId);
    if (
      file === undefined ||
      task === undefined ||
      file.messageId === null ||
      file.taskId !== taskId ||
      file.type !== PAGE_TYPE ||
      typeof source !== "string" ||
      Buffer.byteLength(source) > MAX_PAGE_BYTES
    )
      return { refused: APP_NO_PAGE };
    if (botOf(state, task.botId) === undefined) return { refused: APP_GONE };
    if (state.movingBots.has(task.botId)) return { refused: APP_BOT_MOVING };
    if (state.pageKept(file.id)) return { refused: APP_PAGE_KEPT };
    const full = state.appsFull();
    if (full !== undefined) return { refused: full };
    const look = lookOf(payload);
    if ("refused" in look) return look;
    const kept = pageValuesOf(values);
    if (!kept) return { refused: APP_VALUES_BAD };
    const title = [...file.name.replace(/\.html?$/i, "")].slice(0, APP_NAME_MAX_CHARS).join("");
    const named = {
      name: oneLine(title, APP_NAME_MAX_CHARS) ?? "Page",
      icon: "globe",
      tint: "blue",
    };
    const place = { botId: task.botId, taskId: task.id, fileId: file.id };
    const app = { id: newId(), ...place, saved: true, ...named, ...look };
    const version = { kind: "html", source, note: "" };
    return only(
      {
        kind: "app.made",
        payload: { app },
        beside: { by: personOf(state, command), version, adds: [], values: kept },
      },
      { kind: "file.app", taskId: task.id, payload: { fileId: file.id, app: app.id } },
    );
  },

  /**
   * `{ botId, appId, adds?, kind, source, note }`, `revise_app`'s: a new version that waits for a
   * person, in the place of one that waited. On an app nobody saved yet it is used at once.
   */
  "app.revise"(state, { payload }) {
    const { botId, adds = [] } = payload;
    const app = state.app(payload.appId);
    const by = botOf(state, botId);
    if (app === undefined || by === undefined || state.appLevel(app, String(botId)) === "none")
      return { refused: APP_GONE };
    if (app.botId !== botId) return { refused: APP_NOT_ITS_BOT };
    if (app.fileId !== null && Array.isArray(adds) && adds.length)
      return { refused: APP_PAGE_ENTRIES };
    const version = nextVersion(app.collections, adds, payload);
    if ("refused" in version) return version;
    const { collections, ...made } = version;
    const n = state.lastAppVersion(app.id) + 1;
    const revised = {
      kind: "app.revised",
      payload: { appId: app.id, n },
      beside: { by, version: made, adds },
    };
    if (app.saved) return only(revised);
    return only(revised, useVersion(app, n, collections));
  },

  "app.save"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    if (state.movingBots.has(app.botId)) return { refused: APP_BOT_MOVING };
    return app.saved ? NOTHING : only({ kind: "app.saved", payload: { appId: app.id } });
  },

  /** Its name, icon and colour, each only when it is given. */
  "app.rename"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    const look = lookOf(payload);
    if ("refused" in look) return look;
    const { name, icon, tint } = { ...app, ...look };
    return only({ kind: "app.renamed", payload: { appId: app.id, name, icon, tint } });
  },

  "app.pin"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    const pinned = payload.pinned === true;
    if (pinned === (app.pinnedAt !== null)) return NOTHING;
    return only({ kind: "app.pinned", payload: { appId: app.id, pinned } });
  },

  "app.opened"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    return only({ kind: "app.opened", payload: { appId: app.id } });
  },

  /** With all it has, until `app.restore`, `app.purge` or `apps.expire`. */
  "app.remove"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    return only({ kind: "app.removed", payload: { appId: app.id } });
  },

  "app.restore"(state, { payload }) {
    const app = state.removedApp(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    if (state.movingBots.has(app.botId)) return { refused: APP_BOT_MOVING };
    if (payload.removedAt !== undefined && payload.removedAt !== app.removedAt)
      return { refused: "This app was restored and deleted again. Check it before restoring it." };
    if (app.fileId !== null && state.pageKept(app.fileId)) return { refused: APP_PAGE_KEPT };
    return only({ kind: "app.restored", payload: { appId: app.id } }, ...pageChange(app, true));
  },

  /** A removed app, for good. */
  "app.purge"(state, { payload }) {
    const app = state.removedApp(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    if (payload.removedAt !== app.removedAt)
      return {
        refused:
          "This app was restored and deleted again. Check its entries before deleting it for good.",
      };
    return only({ kind: "app.purged", payload: { appId: app.id } }, ...pageChange(app, false));
  },

  /** The engine's own: the apps removed, and the changes of records made, by `before` go for good. */
  "apps.expire"(state, { payload }) {
    const before = Number(payload.before);
    if (!state.oldApps(before)) return NOTHING;
    const cleared = state.expiringPages(before).flatMap((app) => pageChange(app, false));
    return only({ kind: "apps.expired", payload: { before } }, ...cleared);
  },

  "app.write"(state, command) {
    const app = state.app(command.payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    return writeRecords(state, app, command.payload.ops, personOf(state, command), command.at);
  },

  /** `{ botId, taskId, appId, ops, asked }`, for the bot its tool's token stands for: no client sends it. */
  "app.write.bot"(state, { payload, at }) {
    const app = state.app(payload.appId);
    const by = botOf(state, payload.botId);
    const level = app && by ? state.appLevel(app, String(payload.botId)) : "none";
    if (app === undefined || by === undefined || level === "none") return { refused: APP_GONE };
    if (level === "read") return { refused: APP_READ_ONLY };
    const asked = state.team() ? (payload.asked as string | null) : null;
    return writeRecords(state, app, payload.ops, { ...by, asked }, at, payload.taskId);
  },

  /** Takes back one change of a record, which is a change too, while nothing changed it since. */
  "app.undo"(state, command) {
    const { payload, at } = command;
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    const undone = state.appChange(app.id, payload.change);
    if (undone === undefined) return { refused: APP_UNDO_GONE };
    const { before, after } = undone;
    const { id, revision } = (after ?? before)!;
    if (state.lastAppChange(app.id, id)?.change !== undone.change) {
      return {
        refused: APP_ENTRY_CHANGED,
        refusedFor: id,
        refusedKind: "app-record-changed",
      };
    }
    const refused = undoRefusal(app, undone);
    if (refused !== undefined) return { refused };
    const by = personOf(state, command);
    if (before === null)
      return written(app, by, [{ op: "remove", before: after, after: null }], app.recordCount - 1);
    const back = { ...before, revision: revision + 1, updatedAt: at, updatedBy: by };
    if (after !== null)
      return written(app, by, [{ op: "update", before: after, after: back }], app.recordCount);
    return written(app, by, [{ op: "add", before: null, after: back }], app.recordCount + 1);
  },

  "app.values.set"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    if (app.fileId === null) return { refused: APP_NO_VALUES };
    if ("values" in payload) return { refused: PAGE_UPDATE };
    const was = pageValuesOf(payload.was);
    const set = pageValuesOf(payload.set);
    if (!was || !set) return { refused: APP_VALUES_BAD };
    const current = state.pageValues(app.id);
    const values = mergePageValues(current, was, set);
    if ("refused" in values) return values;
    if (isDeepStrictEqual(current, values)) return NOTHING;
    return only({ kind: "app.valued", payload: { appId: app.id }, beside: { values } });
  },

  /** Runs version `n` from now on, an earlier one or the one proposed. No record changes. */
  "app.version.use"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    const version = state.appVersion(app.id, payload.n);
    if (version === undefined) return { refused: APP_VERSION_GONE };
    if (payload.proposalOnly === true && version.n !== app.proposed)
      return { refused: APP_VERSION_NOT_PROPOSED };
    if (version.n === app.version) return NOTHING;
    if (version.state !== "used" && version.n !== app.proposed)
      return { refused: APP_VERSION_NOT_PROPOSED };
    const shape = shapeWith(app, version);
    if ("refused" in shape) return shape;
    // An older engine may have left a proposal waiting. Used versions keep the existing shape.
    if (app.fileId !== null && shape.collections.length > app.collections.length)
      return { refused: APP_PAGE_ENTRIES };
    return only(useVersion(app, version.n, shape.collections));
  },

  "app.version.setAside"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    const version = state.appVersion(app.id, payload.n);
    if (version?.state === "set-aside") return NOTHING;
    if (version === undefined || version.n !== app.proposed)
      return { refused: APP_VERSION_NOT_PROPOSED };
    return only({ kind: "app.version.setAside", payload: { appId: app.id, n: version.n } });
  },

  /** What another bot may do with its records. Its own bot needs no leave. */
  "app.access.set"(state, { payload }) {
    const app = state.app(payload.appId);
    if (app === undefined) return { refused: APP_GONE };
    const { botId, level } = payload;
    if (level !== "none" && level !== "read" && level !== "change")
      return { refused: APP_ACCESS_BAD };
    if (botOf(state, botId) === undefined) return { refused: "That bot does not exist." };
    if (botId === app.botId) return { refused: APP_ACCESS_OWN };
    if (state.appLevel(app, String(botId)) === level) return NOTHING;
    return only({ kind: "app.access.changed", payload: { appId: app.id, botId, level } });
  },
};

const appIdOf = (payload: Payload): string => String(payload.appId);

function addVersion(
  db: DatabaseSync,
  at: { appId: string; n: number; now: number },
  beside: Payload,
  state: AppVersion["state"],
): void {
  const { kind, source, note } = beside.version as { kind: string; source: string; note: string };
  db.prepare(
    `INSERT INTO app_versions (app_id, n, kind, source, adds_json, note, made_at, made_by, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    ...[at.appId, at.n, kind, source, JSON.stringify(beside.adds), note],
    ...[at.now, JSON.stringify(beside.by), state],
  );
}

export const APP_PROJECTORS: Record<string, Projector> = {
  "app.made"(db, event, beside) {
    const app = event.payload.app as KeptApp;
    const { occurredAt: now } = event;
    const values = beside.values === undefined ? null : JSON.stringify(beside.values);
    db.prepare(
      `INSERT INTO apps (id, bot_id, task_id, file_id, name, icon, tint, saved, collections_json,
         values_json, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      ...[app.id, app.botId, app.taskId, app.fileId ?? null, app.name, app.icon, app.tint],
      ...[app.saved ? 1 : 0, JSON.stringify(beside.adds), values, now],
    );
    passGoogleRead(db, app.taskId, app.id);
    addVersion(db, { appId: app.id, n: 1, now }, beside, "used");
  },
  "file.app"(db, { taskId, sequence, payload }) {
    db.prepare(
      `UPDATE messages SET file_json = json_patch(file_json, json_object('app', ?))
       WHERE task_id = ? AND id = (SELECT message_id FROM files WHERE id = ?)`,
    ).run(payload.app as string | null, taskId, String(payload.fileId));
    db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(sequence, taskId);
  },
  "app.revised"(db, { payload, occurredAt: now }, beside) {
    const appId = appIdOf(payload);
    const n = Number(payload.n);
    db.prepare(
      "UPDATE app_versions SET state = 'set-aside' WHERE app_id = ? AND state = 'proposed'",
    ).run(appId);
    addVersion(db, { appId, n, now }, beside, "proposed");
    db.prepare(
      "UPDATE apps SET proposed = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ?",
    ).run(n, now, appId);
    db.prepare(
      `DELETE FROM app_versions WHERE app_id = ?1 AND n IN (
         SELECT v.n FROM app_versions v JOIN apps ON apps.id = v.app_id
         WHERE v.app_id = ?1 AND v.n NOT IN (apps.version, apps.proposed)
         ORDER BY v.state = 'set-aside', v.n DESC LIMIT -1 OFFSET ?2)`,
    ).run(appId, MAX_APP_VERSIONS - 2);
  },
  "app.version.used"(db, { payload, occurredAt }, beside) {
    const appId = appIdOf(payload);
    const n = Number(payload.n);
    db.prepare("UPDATE app_versions SET state = 'used' WHERE app_id = ? AND n = ?").run(appId, n);
    db.prepare(
      `UPDATE apps SET version = ?1, proposed = NULLIF(proposed, ?1), collections_json = ?2,
         updated_at = MAX(updated_at + 1, ?3), changed = changed + ?4,
         shape_changed = CASE WHEN ?4 THEN changed + 1 ELSE shape_changed END WHERE id = ?5`,
    ).run(n, JSON.stringify(beside.collections), occurredAt, beside.grew ? 1 : 0, appId);
  },
  "app.version.setAside"(db, { payload }) {
    const appId = appIdOf(payload);
    db.prepare("UPDATE app_versions SET state = 'set-aside' WHERE app_id = ? AND n = ?").run(
      appId,
      Number(payload.n),
    );
    db.prepare("UPDATE apps SET proposed = NULL WHERE id = ?").run(appId);
  },
  "app.saved"(db, { payload, occurredAt }) {
    db.prepare("UPDATE apps SET saved = 1, updated_at = MAX(updated_at + 1, ?) WHERE id = ?").run(
      occurredAt,
      appIdOf(payload),
    );
  },
  "app.renamed"(db, { payload, occurredAt }) {
    const { name, icon, tint } = payload as Partial<AppSummary>;
    db.prepare(
      "UPDATE apps SET name = ?, icon = ?, tint = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ?",
    ).run(...[name!, icon!, tint!, occurredAt, appIdOf(payload)]);
  },
  "app.pinned"(db, { payload, occurredAt }) {
    db.prepare("UPDATE apps SET pinned_at = ? WHERE id = ?").run(
      payload.pinned ? occurredAt : null,
      appIdOf(payload),
    );
  },
  "app.opened"(db, { payload, occurredAt }) {
    db.prepare("UPDATE apps SET opened_at = ? WHERE id = ?").run(occurredAt, appIdOf(payload));
  },
  "app.removed"(db, { payload, occurredAt }) {
    db.prepare("UPDATE apps SET removed_at = ? WHERE id = ?").run(occurredAt, appIdOf(payload));
  },
  "app.restored"(db, { payload }) {
    db.prepare("UPDATE apps SET removed_at = NULL WHERE id = ?").run(appIdOf(payload));
  },
  "app.purged"(db, { payload }) {
    forgetGoogleReadIn(db, appIdOf(payload));
    db.prepare("DELETE FROM apps WHERE id = ?").run(appIdOf(payload));
  },
  "apps.expired"(db, { payload }) {
    const before = Number(payload.before);
    for (const { id } of db.prepare("SELECT id FROM apps WHERE removed_at <= ?").all(before))
      forgetGoogleReadIn(db, String(id));
    db.prepare("DELETE FROM apps WHERE removed_at <= ?").run(before);
    const old = db
      .prepare(
        "SELECT app_id, MAX(change) AS change FROM app_changes WHERE at <= ? GROUP BY app_id",
      )
      .all(before);
    for (const { app_id: appId, change } of old)
      stmt(db, "DELETE FROM app_changes WHERE app_id = ? AND change <= ?").run(appId!, change!);
  },
  "app.written"(db, { payload, occurredAt: now }, beside) {
    const appId = appIdOf(payload);
    passGoogleRead(db, beside.from, appId);
    const { by, writes, count } = beside as { by: KeptActor; writes: Written[]; count: number };
    const collections = beside.collections as AppCollection[];
    let changed = Number(stmt(db, "SELECT changed FROM apps WHERE id = ?").get(appId)?.changed);
    for (const { op, before, after } of writes) {
      changed += 1;
      const record = (after ?? before)!;
      const { id } = record;
      if (after === null) {
        stmt(db, "DELETE FROM app_records WHERE app_id = ? AND id = ?").run(appId, id);
        stmt(db, "INSERT OR IGNORE INTO app_removed_records (app_id, id) VALUES (?, ?)").run(
          appId,
          id,
        );
      } else {
        after.mixed ||= before?.mixed === true || writer(after.createdBy) !== writer(by);
        stmt(
          db,
          `INSERT INTO app_records (app_id, id, collection, values_json, revision, created_at,
             created_by, updated_at, updated_by, mixed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (app_id, id) DO UPDATE SET values_json = excluded.values_json,
             revision = excluded.revision, updated_at = excluded.updated_at,
             updated_by = excluded.updated_by, mixed = excluded.mixed`,
        ).run(
          ...[appId, id, after.collection, JSON.stringify(after.values), after.revision],
          ...[after.createdAt, JSON.stringify(after.createdBy)],
          ...[after.updatedAt, JSON.stringify(after.updatedBy), Number(after.mixed)],
        );
      }
      stmt(
        db,
        `INSERT INTO app_changes (app_id, change, at, by_json, op, record_id, title, before_json, after_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ...[appId, changed, now, JSON.stringify(by), op, id, titleOf(collections, record)],
        before && changeRecord(collections, before),
        after && changeRecord(collections, after),
      );
    }
    stmt(
      db,
      "UPDATE apps SET changed = ?, record_count = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ?",
    ).run(...[changed, count, now, appId]);
    if (changed > MAX_APP_CHANGES)
      stmt(
        db,
        `DELETE FROM app_changes WHERE app_id = ?1 AND change <= (
        SELECT change FROM app_changes WHERE app_id = ?1 ORDER BY change DESC LIMIT 1 OFFSET ?2)`,
      ).run(appId, MAX_APP_CHANGES);
  },
  "app.valued"(db, { payload, occurredAt }, beside) {
    db.prepare(
      "UPDATE apps SET values_json = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ?",
    ).run(JSON.stringify(beside.values), occurredAt, appIdOf(payload));
  },
  "app.access.changed"(db, { payload, occurredAt }) {
    // Followers read access again when the summary changes, even for two choices in one millisecond.
    db.prepare("UPDATE apps SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?").run(
      occurredAt,
      appIdOf(payload),
    );
    const { botId, level } = payload;
    db.prepare("DELETE FROM app_access WHERE app_id = ? AND bot_id = ?").run(
      appIdOf(payload),
      String(botId),
    );
    if (level === "none") return;
    db.prepare("INSERT INTO app_access (app_id, bot_id, level) VALUES (?, ?, ?)").run(
      appIdOf(payload),
      String(botId),
      String(level),
    );
  },
};

/** A deleted task takes the apps nobody saved; a saved one stays without it. */
export function leaveTaskApps(db: DatabaseSync, taskId: string): void {
  db.prepare("DELETE FROM apps WHERE task_id = ? AND saved = 0").run(taskId);
  db.prepare("UPDATE apps SET task_id = NULL WHERE task_id = ?").run(taskId);
}

export function leaveBotApps(db: DatabaseSync, botId: string): void {
  const gone = db
    .prepare("DELETE FROM apps WHERE bot_id = ? AND saved = 0 RETURNING id")
    .all(botId);
  for (const { id } of gone) forgetGoogleReadIn(db, String(id));
  // The file id still marks a page that keeps values after its file is gone.
  db.prepare("UPDATE apps SET bot_id = '', task_id = NULL WHERE bot_id = ?").run(botId);
  db.prepare("DELETE FROM app_access WHERE bot_id = ?").run(botId);
}

// First-bot setup must leave a way back to Recently deleted even when the library is empty.
export function shellApps(db: DatabaseSync) {
  const rows = stmt(
    db,
    `SELECT ${SUMMARY}, apps.removed_at ${VISIBLE}
     AND (apps.removed_at IS NULL OR bots.id IS NULL) ORDER BY apps.rowid`,
  ).all();
  const apps = rows.filter((row) => row.removed_at === null).map(toSummary);
  return { apps, ...(apps.length < rows.length && { removedAppsWithoutBot: true as const }) };
}
