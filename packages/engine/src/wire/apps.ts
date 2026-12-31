// Apps (#6634): interactive pages with an identity, records the engine keeps and versions of their
// source (`apps/apps.ts`). The core's `apps.ts` has the same shapes and limits for an app to read.

/** The most apps an engine keeps, removed ones included. */
export const MAX_APPS = 100;
export const APP_NAME_MAX_CHARS = 60;
export const APP_NOTE_MAX_CHARS = 300;
export const MAX_APP_COLLECTIONS = 12;
export const MAX_APP_FIELDS = 40;
/** The most characters of one text value. */
export const APP_TEXT_MAX_CHARS = 4_000;
/** One record's values as JSON, in UTF-8. */
export const MAX_APP_RECORD_BYTES = 16 * 1024;
export const MAX_APP_RECORDS = 20_000;
/** The most changes one write makes, all or none of them. */
export const MAX_APP_OPS = 50;
/** UTF-8 JSON of the operations, including defaults a writer saw in `was`. */
export const MAX_APP_WRITE_BYTES = 3 * 1024 * 1024;
export const MAX_APP_VERSIONS = 50;
/** A version's source as its bot wrote it, in UTF-8. */
export const MAX_APP_SOURCE_BYTES = 128 * 1024;
/** The most records one answer has; one of large records has fewer. */
export const APP_RECORDS_PAGE = 200;
/** A removed app is kept this many days, and so is a change of a record, for Undo. */
export const APP_KEEP_DAYS = 30;
/** The most changes of records kept, the newest of each app. */
export const MAX_APP_CHANGES = 2_000;

export const APP_ICONS = [
  "dumbbell",
  "book",
  "wallet",
  "cart",
  "calendar",
  "checklist",
  "chart",
  "heart",
  "drop",
  "flame",
  "leaf",
  "plane",
  "house",
  "car",
  "paw",
  "music",
  "film",
  "camera",
  "fork",
  "cup",
  "pill",
  "moon",
  "sun",
  "star",
  "bolt",
  "clock",
  "people",
  "gift",
  "brush",
  "code",
  "globe",
  "box",
] as const;
export type AppIcon = (typeof APP_ICONS)[number];

/** The bots' own colours. */
export const APP_TINTS = [
  "green",
  "blue",
  "orchid",
  "violet",
  "yellow",
  "pink",
  "sky",
  "lime",
] as const;
export type AppTint = (typeof APP_TINTS)[number];

export type AppValue = string | number | boolean | null;
export type AppValues = Record<string, AppValue>;

/** `date` is a day, `YYYY-MM-DD`; `time` a moment, in milliseconds since 1970. */
export const APP_FIELD_TYPES = ["text", "number", "yesno", "date", "time", "choice"] as const;
export type AppFieldType = (typeof APP_FIELD_TYPES)[number];

export interface AppField {
  key: string;
  label: string;
  type: AppFieldType;
  required?: true;
  /** What a `choice` can be. */
  options?: string[];
  /** What a record written before the field reads as. */
  default?: AppValue;
}

export interface AppCollection {
  key: string;
  label: string;
  /** One of its records: "set", in a collection labelled "Sets". */
  one: string;
  fields: AppField[];
}

/** Who made or changed something, as the connection asking is told. */
export type AppActor =
  | { kind: "person"; name?: string; you?: true }
  | { kind: "bot"; botId: string; name: string };

export interface AppRecord {
  id: string;
  collection: string;
  /** Every field the collection has now, one the record was written without at its default. */
  values: AppValues;
  /** Goes up with each change of the record. */
  revision: number;
  createdAt: number;
  createdBy: AppActor;
  updatedAt: number;
  updatedBy: AppActor;
}

/** One change of `app.write`. Its writer makes the ids, so a write sent again lands once. */
export type AppOp =
  | { op: "add"; id: string; collection: string; values: AppValues }
  /** Older pages omit `collection`. `was` holds the values the writer saw in the fields it sets. */
  | { op: "update"; id: string; collection?: string; set: AppValues; was: AppValues }
  | { op: "remove"; id: string; revision: number; collection?: string };

/** An app as the shell carries it to a client that follows it with `apps`. */
export interface AppSummary {
  id: string;
  /** The bot that made it or its page. Empty while the bot is gone. */
  botId: string;
  name: string;
  icon: AppIcon;
  tint: AppTint;
  /** False until a person keeps it: it goes with its task then. */
  saved: boolean;
  /** The task it was made in; null once that one is gone. */
  taskId: string | null;
  pinnedAt: number | null;
  openedAt: number | null;
  /** The version it runs. */
  version: number;
  /** A version its bot proposes, which waits for a person. */
  proposed: number | null;
  /** Goes up when a record changes or the shape grows: another number says there is something to read. */
  changed: number;
  updatedAt: number;
}

export interface AppVersion {
  n: number;
  note: string;
  madeAt: number;
  madeBy: AppActor;
  state: "used" | "proposed" | "set-aside";
  current: boolean;
}

export interface AppAccess {
  botId: string;
  level: "read" | "change";
}

/** What a page kept as an app wrote to its `localStorage`, whole: each key with its value. */
export type AppPageValues = [string, string][];

/** What `app.get` answers. */
export interface AppDetail extends AppSummary {
  collections: AppCollection[];
  /** The versions kept, the newest first. */
  versions: AppVersion[];
  /** The other bots that may use its records. */
  access: AppAccess[];
  recordCount: number;
  /** For a page kept as an app, which has no collections (`app.save-page`). */
  values?: AppPageValues;
}

/** What `app.source` answers. */
export interface AppSource {
  n: number;
  /** The document as a page runs it. */
  source: string;
  /** The app's collections as they are with this version used: those it would add among them. */
  collections: AppCollection[];
}

/** What `app.records` answers: every collection's, by id. */
export interface AppRecordsPage {
  records: AppRecord[];
  /** What the next page is asked for with; null after the last. */
  next: string | null;
  /**
   * The change these are as of. A record changed while the pages are read is in `app.changes` after
   * the first page's.
   */
  changed: number;
}

/**
 * What `app.changes` answers: the records changed since, as they are now, and the ids of those
 * removed. `changed` is how far it reads, which can be short of the app's: the rest is asked for
 * after it. `reset`: before the latest shape growth or the changes kept. Read every record again.
 */
export type AppChangesRead =
  | { reset: true }
  | { reset?: never; records: AppRecord[]; removed: string[]; changed: number };

/** One change of a record, as `app.activity` lists it. */
export interface AppChange {
  change: number;
  at: number;
  by: AppActor;
  op: AppOp["op"];
  restored?: true;
  recordId: string;
  collection: string;
  /** The record in a few words, as it was then. */
  title: string;
  /** The other leading values, or each changed field with its previous value. */
  fields: { label: string; type: AppFieldType; value: AppValue; before?: AppValue }[];
  /** The latest change, if Undo would change the entry and there is room to restore a removal. */
  undoable: boolean;
}

/** What `app.activity` answers, newest first. */
export interface AppActivity {
  changes: AppChange[];
  /** What those before these are asked for with; null when there are none. */
  next: number | null;
}

/** What `app.export` answers: a page of records, and with the first one what the app is. */
export interface AppExport extends AppRecordsPage {
  app?: Pick<AppSummary, "name" | "icon" | "tint" | "version"> & {
    collections: AppCollection[];
    /** The source of the version it runs, as it was written. */
    source: string;
    kind: "jsx" | "html";
    values?: AppPageValues;
  };
}

/** A removed app, as `apps.removed` lists it: what `app.restore` and `app.purge` take. */
export interface RemovedApp extends AppSummary {
  removedAt: number;
  purgedAt: number;
  page?: true;
  readOnly?: true;
  recordCount: number;
}
