// What a client or a bot's tool reads of apps (`apps.ts`), in the terms of whoever asks: who changed
// a record is told as they may see it, and an app of a bot their app can't show isn't there.
import type { DatabaseSync } from "node:sqlite";
import { shown, theOwner, type Viewer } from "../devices/people.ts";
import { stmt } from "../statements.ts";
import { cutAtWord } from "../tasks/commands.ts";
import type { Payload, StateView } from "../types.ts";
import {
  APP_RECORDS_PAGE,
  type AppAccess,
  type AppActivity,
  type AppActor,
  type AppChangesRead,
  type AppCollection,
  type AppDetail,
  type AppExport,
  type AppPageValues,
  type AppRecord,
  type AppRecordsPage,
  type AppSource,
  type AppVersion,
  type RemovedApp,
} from "../wire/frames.ts";
import {
  APP_GONE,
  APP_VERSION_GONE,
  REMOVED,
  toChange,
  toRecord,
  toSummary,
  type KeptActor,
  type KeptApp,
  type KeptRecord,
} from "./apps.ts";
import { filled, grown } from "./shape.ts";

/** Who asks, and the kinds of bot their app shows, every one unless given. */
export interface AppReadFor {
  viewer: Pick<Viewer, "owner" | "person">;
  kinds?: ReadonlySet<string>;
}

type Read = { value: unknown } | { refused: string };

const BAD_READ = { refused: "Bad read." };
/** An answer's records stop near this size, well under what one answer holds. */
const PAGE_BYTES = 1024 * 1024;
const ACTIVITY_PAGE = 50;
const TITLE_CHARS = 80;

function actorShown(state: StateView, by: KeptActor, { viewer }: AppReadFor): AppActor {
  if (!("bot" in by)) {
    // One person's engine has nobody to name.
    if (!state.team()) return { kind: "person", you: true };
    const { person } = by;
    const told = person === null ? theOwner(state, viewer) : person && shown(state, person, viewer);
    const { name, you } = told || {};
    return { kind: "person", ...(name !== undefined && { name }), ...(you && { you }) };
  }
  const bot = state.bot(by.bot);
  const name = bot?.createdAt === by.made ? bot.name : by.name;
  return { kind: "bot", botId: by.bot, name };
}

function recordShown(
  state: StateView,
  app: Pick<KeptApp, "collections">,
  record: KeptRecord,
  who: AppReadFor,
): AppRecord {
  const { createdBy, updatedBy, values, ...rest } = record;
  return {
    ...rest,
    values: filled(collectionOf(app, record), values),
    createdBy: actorShown(state, createdBy, who),
    updatedBy: actorShown(state, updatedBy, who),
  };
}

/** No collection ever goes, so a record's is there. */
const collectionOf = (
  { collections }: Pick<KeptApp, "collections">,
  { collection }: Pick<KeptRecord, "collection">,
): AppCollection => collections.find(({ key }) => key === collection)!;

/** The record in a few words: its first text, or what one entry of its collection is called. */
function titleOf(app: KeptApp, record: KeptRecord): string {
  const collection = collectionOf(app, record);
  const said = collection.fields
    .filter(({ type }) => type === "text" || type === "choice")
    .map(({ key }) => String(record.values[key] ?? "").trim())
    .find((text) => text !== "");
  return cutAtWord((said ?? collection.one).replace(/\s+/g, " "), TITLE_CHARS);
}

const sourceOf = (state: StateView, app: KeptApp, n: unknown) => state.appVersion(app.id, n);

const pageValues = (db: DatabaseSync, { id, fileId }: KeptApp): { values?: AppPageValues } => {
  if (fileId === null) return {};
  const row = stmt(db, "SELECT values_json FROM apps WHERE id = ?").get(id);
  return { values: JSON.parse(String(row?.values_json)) as AppPageValues };
};

const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function records(
  db: DatabaseSync,
  state: StateView,
  app: KeptApp,
  { after = "", limit = APP_RECORDS_PAGE }: Payload,
  who: AppReadFor,
): { value: AppRecordsPage } | { refused: string } {
  if (typeof after !== "string" || !count(limit) || limit === 0) return BAD_READ;
  const most = Math.min(limit, APP_RECORDS_PAGE);
  const rows = stmt(
    db,
    "SELECT * FROM app_records WHERE app_id = ? AND id > ? ORDER BY id LIMIT ?",
  ).all(app.id, after, most + 1);
  const page: AppRecord[] = [];
  let bytes = 0;
  for (const row of rows.slice(0, most)) {
    const record = recordShown(state, app, toRecord(row), who);
    bytes += Buffer.byteLength(JSON.stringify(record));
    if (page.length > 0 && bytes > PAGE_BYTES) break;
    page.push(record);
  }
  const next = page.length < rows.length ? page.at(-1)!.id : null;
  return { value: { records: page, next, changed: app.changed } };
}

/** What `app.source` answers, before the server compiles it. */
export type KeptAppSource = AppSource & { kind: "jsx" | "html" };

type AppReader = (
  db: DatabaseSync,
  state: StateView,
  app: KeptApp,
  payload: Payload,
  who: AppReadFor,
) => Read;

const READS: Record<string, AppReader> = {
  "app.get"(db, state, app, _payload, who) {
    const { fileId: _, ...rest } = app;
    const versions = stmt(
      db,
      `SELECT n, note, made_at, made_by, state FROM app_versions WHERE app_id = ? ORDER BY n DESC`,
    )
      .all(app.id)
      .map((row): AppVersion => ({
        n: Number(row.n),
        note: String(row.note),
        madeAt: Number(row.made_at),
        madeBy: actorShown(state, JSON.parse(String(row.made_by)) as KeptActor, who),
        state: row.state as AppVersion["state"],
        current: Number(row.n) === app.version,
      }));
    const access = stmt(
      db,
      `SELECT app_access.bot_id, level, agent FROM app_access JOIN bots ON bots.id = bot_id
       WHERE app_id = ? AND bots.status <> 'removed' ORDER BY app_access.rowid`,
    )
      .all(app.id)
      .filter((row) => who.kinds?.has(String(row.agent)) ?? true)
      .map((row) => ({ botId: String(row.bot_id), level: row.level }) as AppAccess);
    const value: AppDetail = { ...rest, versions, access, ...pageValues(db, app) };
    return { value };
  },

  /** `{ appId, n? }`: version `n`, or the one it runs, as its bot wrote it. */
  "app.source"(_db, state, app, { n = app.version }) {
    const version = sourceOf(state, app, n);
    if (version === undefined) return { refused: APP_VERSION_GONE };
    const shape = grown(app.collections, version.adds);
    if ("refused" in shape) return shape;
    const { kind, source } = version;
    return { value: { n: version.n, kind, source, ...shape } satisfies KeptAppSource };
  },

  /** `{ appId, after?, limit? }`. */
  "app.records": records,

  /** `{ appId, after }`. */
  "app.changes"(db, state, app, { after }, who) {
    if (!count(after)) return BAD_READ;
    const changesRead = (value: AppChangesRead) => ({ value });
    const oldest = stmt(db, "SELECT MIN(change) AS n FROM app_changes WHERE app_id = ?").get(
      app.id,
    )?.n;
    // The changes kept have no gap, so those after `after` are all there or the first ones went.
    const kept = oldest == null ? app.changed : Number(oldest) - 1;
    if (after < kept || after > app.changed) return changesRead({ reset: true });
    const rows = stmt(
      db,
      `SELECT record_id, MAX(change) AS last FROM app_changes WHERE app_id = ? AND change > ?
       GROUP BY record_id ORDER BY last LIMIT ?`,
    ).all(app.id, after, APP_RECORDS_PAGE + 1);
    const found: AppRecord[] = [];
    const removed: string[] = [];
    let bytes = 0;
    let read = 0;
    for (const { record_id: id } of rows.slice(0, APP_RECORDS_PAGE)) {
      const record = state.appRecord(app.id, String(id));
      if (record === undefined) removed.push(String(id));
      else {
        const told = recordShown(state, app, record, who);
        bytes += Buffer.byteLength(JSON.stringify(told));
        if (read > 0 && bytes > PAGE_BYTES) break;
        found.push(told);
      }
      read += 1;
    }
    const changed = read < rows.length ? Number(rows[read - 1]!.last) : app.changed;
    return changesRead({ records: found, removed, changed });
  },

  /** `{ appId, before? }`. */
  "app.activity"(db, state, app, { before = Number.MAX_SAFE_INTEGER }, who) {
    if (!count(before)) return BAD_READ;
    const rows = stmt(
      db,
      `SELECT *, NOT EXISTS (SELECT 1 FROM app_changes later WHERE later.app_id = c.app_id
           AND later.record_id = c.record_id AND later.change > c.change) AS last
       FROM app_changes c WHERE app_id = ? AND change < ? ORDER BY change DESC LIMIT ?`,
    ).all(app.id, before, ACTIVITY_PAGE + 1);
    const changes = rows.slice(0, ACTIVITY_PAGE).map((row) => {
      const { change, at, by, op, before: was, after } = toChange(row);
      const record = (after ?? was)!;
      return {
        ...{ change, at, by: actorShown(state, by, who), op },
        ...{ recordId: record.id, collection: record.collection, title: titleOf(app, record) },
        undoable: row.last === 1,
      };
    });
    const next = rows.length > ACTIVITY_PAGE ? changes.at(-1)!.change : null;
    return { value: { changes, next } satisfies AppActivity };
  },

  /** `{ appId, after? }`: all of it, a page at a time. */
  "app.export"(db, state, app, payload, who) {
    const page = records(db, state, app, payload, who);
    if ("refused" in page || payload.after !== undefined) return page;
    const { name, icon, tint, version, collections } = app;
    const { source, kind } = sourceOf(state, app, version)!;
    const about = { name, icon, tint, version, collections, source, kind, ...pageValues(db, app) };
    return { value: { app: about, ...page.value } satisfies AppExport };
  },

  /** `{ appId, id }`: one record as it is now, or null. A refused write is answered with it. */
  "app.record"(_db, state, app, { id }, who) {
    const record = state.appRecord(app.id, String(id));
    return { value: record === undefined ? null : recordShown(state, app, record, who) };
  },
};

export function readApp(
  db: DatabaseSync,
  state: StateView,
  kind: string,
  payload: Payload,
  who: AppReadFor,
): Read {
  const reads = (botId: string) => who.kinds?.has(state.bot(botId)?.agent ?? "") ?? true;
  if (kind === "apps.removed") {
    const apps = stmt(db, `${REMOVED} ORDER BY apps.removed_at DESC`)
      .all()
      .map((row): RemovedApp => ({ ...toSummary(row), removedAt: Number(row.removed_at) }))
      .filter((app) => reads(app.botId));
    return { value: { apps } };
  }
  const app = state.app(payload.appId);
  const read = READS[kind];
  if (read === undefined) throw new Error(`No reader for ${kind}`);
  return app === undefined || !reads(app.botId)
    ? { refused: APP_GONE }
    : read(db, state, app, payload, who);
}
