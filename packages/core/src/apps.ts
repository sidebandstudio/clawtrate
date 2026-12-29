// Apps (#6634): interactive pages with an identity, records the engine keeps and versions of their
// source. A person and the bots allowed to change the same records through one command.
import { AVATAR_COLOR_NAMES } from "./avatar.ts";
import { utf8Length } from "./encoding.ts";
import { asRecord } from "./mapping.ts";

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
export const MAX_APP_WRITE_BYTES = 3 * 1024 * 1024;
export const MAX_APP_VERSIONS = 50;
/** The most records an app is sent at once; an engine may send fewer. */
export const APP_RECORDS_PAGE = 200;

/** Each has an icon of the desktop app (`packages/ui/src/icons.tsx`) and a symbol on the iPhone. */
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

/** The bots' own colours: `AVATAR_COLORS` has each. */
export const APP_TINTS = AVATAR_COLOR_NAMES;
export type AppTint = (typeof APP_TINTS)[number];

export type AppValue = string | number | boolean | null;
export type AppValues = Record<string, AppValue>;

/** `date` is a day, `YYYY-MM-DD`; `time` a moment, in milliseconds since 1970. */
export type AppFieldType = "text" | "number" | "yesno" | "date" | "time" | "choice";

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

export const blankAppValue = (value: unknown): boolean =>
  value === null || (typeof value === "string" && value.trim() === "");

/** Preview and saved records read the same defaults. History can pin which fields used one. */
export function appFieldValue(field: AppField, values: AppValues, defaulted?: string[]): AppValue {
  const kept = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
  const absent = defaulted
    ? defaulted.includes(field.key)
    : kept === undefined || (field.required && blankAppValue(kept));
  return (absent ? field.default : kept) ?? null;
}

export interface AppCollection {
  key: string;
  label: string;
  /** One of its records: "set", in a collection labelled "Sets". */
  one: string;
  fields: AppField[];
}

/** Who made or changed something. `you`: the person this app is of. */
export type AppActor =
  | { kind: "person"; name?: string; you?: true }
  | { kind: "bot"; botId: string; name: string };

export interface AppRecord {
  id: string;
  collection: string;
  values: AppValues;
  /** Counts the record's changes. */
  revision: number;
  createdAt: number;
  createdBy: AppActor;
  updatedAt: number;
  updatedBy: AppActor;
}

/** One change of a write. Its writer makes the ids, so a write sent again lands once. */
export type AppOp =
  | { op: "add"; id: string; collection: string; values: AppValues }
  /**
   * `was`: the values the writer saw in the fields it sets. Refused when one of those is another
   * now; a change to any other field stands beside it.
   */
  | { op: "update"; id: string; set: AppValues; was: AppValues }
  /** Refused once the record has another revision. */
  | { op: "remove"; id: string; revision: number };

/** An app as the state lists it. */
export interface AppSummary {
  id: string;
  /** The bot that made it, or that the page it was saved from is of. */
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
  /** A version a bot proposes, which waits for a person. */
  proposed: number | null;
  /** Advances when a record changes or the shape grows. */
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

export interface AppDetail extends AppSummary {
  collections: AppCollection[];
  versions: AppVersion[];
  /** The other bots that may use its records. */
  access: AppAccess[];
  recordCount: number;
  /**
   * Of an app that was a page (`savePageAsApp`): what is set on it, which the engine keeps in place
   * of records. Absent on every other.
   */
  values?: PageValues;
}

/** A removed app, until it is put back or deleted for good. */
export interface RemovedApp extends AppSummary {
  removedAt: number;
  purgedAt: number;
  readOnly?: true;
  recordCount: number;
}

/** One change of its records, for its activity. */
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
  undoable: boolean;
}

/** One version's source, compiled as a page runs it. */
export interface AppSource {
  n: number;
  source: string;
  /** The app's collections as they are with this version used: those it would add among them. */
  collections: AppCollection[];
}

/**
 * What became of a write. `refused`: the engine took none of it, and says why. `unsent`: it never
 * went. `unknown`: it went and no answer came, so only the same write under the same id is safe.
 */
export type AppWriteOutcome =
  | { outcome: "taken" }
  | {
      outcome: "refused";
      why: string;
      /** The record that moved on since its writer read it, as it is now; null once it is removed. */
      record?: { id: string; now: AppRecord | null };
    }
  | { outcome: "unsent" }
  | { outcome: "unknown" };

/** A part of an app's records, of every collection. */
export interface AppRecordsPage {
  records: AppRecord[];
  /** What the next part is asked for with; null after the last. */
  next: string | null;
  /** The change these are as of. */
  changed: number;
}

export interface AppExport extends AppRecordsPage {
  /** Only on the first page. */
  app?: Pick<AppSummary, "name" | "icon" | "tint" | "version"> & {
    collections: AppCollection[];
    source: string;
    kind: "jsx" | "html";
    values?: PageValues;
  };
}

/**
 * What changed after a change: the records as they are now, and those removed. `changed` is how far
 * it reads, which can be short of the app's newest. `reset`: the shape grew or the changes expired. Read all records again.
 */
export type AppChangesRead =
  | { reset: true }
  | { reset?: never; records: AppRecord[]; removed: string[]; changed: number };

/** Newest first. `next`: what the changes before these are asked for with; null when none are. */
export interface AppActivity {
  changes: AppChange[];
  next: number | null;
}

/** What a page sets in its `localStorage`: each a key and a value of text. */
export type PageValues = [string, string][];
/** The most a page keeps, keys and values together, in UTF-8 bytes. */
export const MAX_PAGE_VALUE_BYTES = 32 * 1024;
/** The most keys a page keeps, as its worker allows. */
export const MAX_PAGE_VALUE_KEYS = 1000;

/**
 * The check of a page's values (#3918): at most `MAX_PAGE_VALUE_KEYS` keys and
 * `MAX_PAGE_VALUE_BYTES` of UTF-8, keys and values together, each entry exactly a key and a value
 * of text. Anything else is null and changes nothing. It is written the same in the page's worker
 * and display (packages/engine/pages/), and packages/ui/test/page-values.test.ts holds the three
 * to one table of cases.
 */
export function pageValuesOf(pairs: unknown): PageValues | null {
  if (!Array.isArray(pairs) || pairs.length > MAX_PAGE_VALUE_KEYS) return null;
  let bytes = 0;
  const values: PageValues = [];
  for (const pair of pairs as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    if (typeof pair[0] !== "string" || typeof pair[1] !== "string") return null;
    bytes += utf8Length(pair[0]) + utf8Length(pair[1]);
    if (bytes > MAX_PAGE_VALUE_BYTES) return null;
    values.push([pair[0], pair[1]]);
  }
  return values;
}

/** A frame reports its whole storage. Only its edits belong on top of another frame's changes. */
export function pageValueChanges(initial: PageValues) {
  let before = new Map(initial);
  return (current: PageValues, pairs: unknown): PageValues | null => {
    const checked = pageValuesOf(pairs);
    if (!checked) return null;
    const next = new Map(checked);
    const merged = new Map(current);
    for (const key of before.keys()) if (!next.has(key)) merged.delete(key);
    for (const [key, value] of next) if (before.get(key) !== value) merged.set(key, value);
    const values = pageValuesOf([...merged]);
    if (values) before = next;
    return values;
  };
}

const KEY = /^[a-z][a-zA-Z0-9]{0,39}$/;
/** What a page reads on every record beside its values. */
const TAKEN = new Set(["id", "createdAt", "updatedAt", "by"]);
/** Whether a collection can have this key. */
export const isAppKey = (key: unknown): key is string => typeof key === "string" && KEY.test(key);
/** Whether a field can. */
export const isAppFieldKey = (key: unknown): key is string => isAppKey(key) && !TAKEN.has(key);

const isRecordId = (id: unknown): id is string =>
  typeof id === "string" && /^[\w.:-]{1,64}$/.test(id);

const isAppValue = (value: unknown): value is AppValue =>
  value === null ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (typeof value === "string" && value.length <= APP_TEXT_MAX_CHARS);

/** A record's values by their shape and size alone: which fields there are is the engine's to say. */
export function appValuesOf(value: unknown): AppValues | null {
  const given = asRecord(value);
  if (given === null) return null;
  const entries = Object.entries(given);
  if (entries.length > MAX_APP_FIELDS) return null;
  if (!entries.every(([key, each]) => isAppFieldKey(key) && isAppValue(each))) return null;
  const values = Object.fromEntries(entries) as AppValues;
  return utf8Length(JSON.stringify(values)) <= MAX_APP_RECORD_BYTES ? values : null;
}

/** A write's changes by their shape and size alone; null for anything else. */
export function appOpsOf(value: unknown): AppOp[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_APP_OPS) return null;
  const ops: AppOp[] = [];
  for (const given of value as unknown[]) {
    const each = asRecord(given);
    if (each === null || !isRecordId(each.id)) return null;
    const { op, id } = each;
    if (op === "add") {
      const values = appValuesOf(each.values);
      if (values === null || !isAppKey(each.collection)) return null;
      ops.push({ op, id, collection: each.collection, values });
    } else if (op === "update") {
      const set = appValuesOf(each.set);
      const was = appValuesOf(each.was);
      if (set === null || was === null) return null;
      ops.push({ op, id, set, was });
    } else if (op === "remove") {
      if (!Number.isSafeInteger(each.revision)) return null;
      ops.push({ op, id, revision: each.revision as number });
    } else return null;
  }
  return utf8Length(JSON.stringify(ops)) <= MAX_APP_WRITE_BYTES ? ops : null;
}
