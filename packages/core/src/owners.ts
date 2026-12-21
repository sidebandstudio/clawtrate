// Every map, set and array the host keeps outside its state, with its bound:
// the client's own collections, a viewer's bridge session's, and the waiting
// files'. Two tests hold it to that: one reflects over the live objects' own
// properties, and the values of their maps, sets and arrays, and fails for any
// collection this registry does not name or past its `max`; the other scans
// the source and fails for any `new Map`, `Set`, `WeakMap`, `WeakSet`, array
// literal or factory-made collection (`Array.from`, `Array.of`,
// `Object.fromEntries`) kept in a class field, a module-level variable or a
// variable a later-running function captures, directly or inside an object
// literal written as that value, that is neither a field named here nor on its
// allowlist. Neither sees a collection put into a plain object after it was
// made (`box.list = []` on an object that is not `this`), nor one another
// function call returns.
// `hostWorstCase` adds each entry's `max × each` to the
// part of the host's worst case it names (`row`), so the documented table is
// arithmetic over this registry. Sizes are JSON characters, as in
// `state-bounds.ts`; an entry whose values are the state's own objects counts
// only its keys, since the state already counts the objects.

import { MAX_PENDING_ATTACHMENTS } from "./attachments.ts";
import { MAX_DESKTOP_BUFFER, MAX_DESKTOP_PENDING } from "./desktop.ts";
import {
  MAX_FILE_TRANSFERS,
  MAX_PENDING_SAVES,
  MAX_SAVE_BYTES,
  MAX_TRANSFER_BYTES,
} from "./files.ts";
import { MAX_OPENED_PICTURES, MAX_PICTURE_BYTES, MAX_WAITING_PICTURE_OPENS } from "./pictures.ts";
import {
  MAX_COMPUTER_PANES,
  MAX_FRAME_BYTES,
  MAX_INPUT_TEXT,
  MAX_QUEUED_INPUTS,
} from "./computer.ts";
import { MAX_STORE_LISTENERS } from "./store.ts";
import {
  MAX_FILE_NAME_CHARS,
  MAX_ID_CHARS,
  MAX_RUN_LIST,
  MAX_STEPS_PER_TASK,
  MAX_TRACKED_TASKS,
} from "./state-bounds.ts";

/** One collection: at most `max` entries of at most `each` JSON characters, counted in the host's `row`. */
export type Owner = {
  max: number;
  each: number;
  /**
   * The part of `hostWorstCase` its entries are counted in; null when it
   * keeps nothing, holds only functions or handles, or is inside another
   * entry's values and counted in that entry's `each`.
   */
  row: string | null;
  /** Entries die with the objects they name (a WeakSet), so there is no count to keep. */
  weak?: boolean;
  /**
   * Its values are bounded by a schema or a budget, not walked further for
   * collections: what bounds them.
   */
  opaque?: string;
};

const T = MAX_TRACKED_TASKS;
const ID = MAX_ID_CHARS;
/** A number, a counter or a short flag. */
const N = 24;

/**
 * The client's own collections, by property path. `*` stands for the values
 * of a map or set and the items of an array: a collection inside them is
 * named here too, with its count per value.
 */
export const CLIENT_OWNERS: Record<string, Owner> = {
  // Raw payloads: their content is the table's budget; these are their keys. Each retained step
  // and each retained run's failure has one, and one incoming entry before the table prunes.
  "raw.entries": {
    max: T * (MAX_STEPS_PER_TASK + MAX_RUN_LIST) + 1,
    each: 3 * ID + 1 + N,
    row: "rawPayloads",
    opaque: "the raw table's budget, `MAX_RAW_BYTES`",
  },
  "raw.perTask": { max: T, each: ID + N, row: "rawPayloads" },
  "foreignRaw.entries": { max: 0, each: 0, row: null },
  "foreignRaw.perTask": { max: 0, each: 0, row: null },
  // The store's listeners: a host's windows and web viewers.
  "store.listeners": { max: MAX_STORE_LISTENERS, each: 0, row: null },
  // File content on its way to a viewer, in chunks: the base64 of the largest content a reader
  // sends, its id and its counters; dropped once read, released, or idle past its time.
  "fileTransfers.held": {
    max: MAX_FILE_TRANSFERS,
    each: ID + Math.ceil(MAX_TRANSFER_BYTES / 3) * 4 + 4 * N,
    row: "fileTransfers",
  },
  // Each viewer's Computer tab, apart from the state (`computer.ts`): its ids, the view's ticket
  // until the stream opens, the stream's socket, the newest frame not yet drawn, the lease's
  // generation, the input waiting to go out, an answer waiting behind a release, and timers.
  // Queued text counts as JSON would write it: up to six characters (`\uXXXX`) for each typed one.
  "computer.lives": {
    max: MAX_COMPUTER_PANES,
    each:
      8 * ID +
      12 * N +
      Math.ceil(MAX_FRAME_BYTES / 3) * 4 +
      MAX_QUEUED_INPUTS * (6 * MAX_INPUT_TEXT + 4 * N),
    row: "computer",
    opaque:
      "a viewer's live part: one frame of at most `MAX_FRAME_BYTES`, at most `MAX_QUEUED_INPUTS` inputs of at most `MAX_INPUT_TEXT`, a socket and timer handles",
  },
};

/**
 * Properties of the client that are not walked for collections, and why: what
 * the host passed in, the official client package's objects, and the state.
 */
export const CLIENT_NOT_WALKED: Record<string, string> = {
  "store.value": "the state, bounded by its schema (`state-bounds.ts`) and counted in `state`",
};

/** The class of each client property whose own collections are named under it. */
export const CLIENT_PARTS: Record<string, string> = {
  raw: "RawTable",
  foreignRaw: "RawTable",
  store: "ObservableStore",
  fileTransfers: "FileTransfers",
  computer: "ComputerViews",
};

/** The files waiting for a message (`AttachmentStore`); their content is `uploads`. */
export const ATTACHMENT_OWNERS: Record<string, Owner> = {
  entries: {
    max: MAX_PENDING_ATTACHMENTS,
    each: 2 * ID + 3 * MAX_FILE_NAME_CHARS,
    row: "uploads",
    opaque: "file content within `MAX_PENDING_ATTACHMENT_BYTES`",
  },
  reserved: { max: MAX_PENDING_ATTACHMENTS, each: N, row: "uploads" },
};
export const ATTACHMENT_NOT_WALKED: Record<string, string> = {
  options: "the store's settings: an id source, a clock and two numbers",
};

/**
 * Files waiting for their save dialog in the desktop app (`PendingSaves`):
 * the bytes a viewer handed over, kept as bytes, keyed by its window.
 */
export const SAVE_OWNERS: Record<string, Owner> = {
  held: {
    max: MAX_PENDING_SAVES,
    each: N + MAX_SAVE_BYTES,
    row: "saves",
    opaque: "file bytes, at most `MAX_SAVE_BYTES` each",
  },
};

/**
 * The pictures the desktop host opens in the default app (`OpenedPictures`, #1385): the folders
 * of those it opened, each a path in the app's own data folder whose bytes are on disk, not
 * held; and the requests waiting their turn, each a PNG the page drew, kept as bytes.
 */
export const OPENED_PICTURE_OWNERS: Record<string, Owner> = {
  folders: { max: MAX_OPENED_PICTURES, each: 4096, row: null },
  waiting: {
    max: MAX_WAITING_PICTURE_OPENS,
    each: N + MAX_PICTURE_BYTES,
    row: "openingPictures",
    opaque: "PNG bytes, at most `MAX_PICTURE_BYTES` each",
  },
};
/**
 * The gateway's computer in each viewer's Computer tab (`DesktopView`, `desktop.ts`): the stream's
 * bytes the viewer hasn't read, and the viewer's bytes until the stream opens, each counted as
 * one value of its whole bound, in base64, as a read carries it.
 */
export const DESKTOP_VIEW_OWNERS: Record<string, Owner> = {
  chunks: {
    max: 1,
    each: Math.ceil(MAX_DESKTOP_BUFFER / 3) * 4,
    row: "computer",
    opaque: "the stream's unread bytes, at most `MAX_DESKTOP_BUFFER` in all",
  },
  pending: {
    max: 1,
    each: Math.ceil(MAX_DESKTOP_PENDING / 3) * 4,
    row: "computer",
    opaque: "the viewer's bytes before the stream opens, at most `MAX_DESKTOP_PENDING` in all",
  },
};
/**
 * The collection fields of each class whose instances the host keeps, from
 * the registry: what a class's source may declare. A field not named here is
 * found by the source scan.
 */
export function ownerClassFields(): Record<string, string[]> {
  const fields: Record<string, Set<string>> = {
    AttachmentStore: new Set(Object.keys(ATTACHMENT_OWNERS)),
    PendingSaves: new Set(Object.keys(SAVE_OWNERS)),
    OpenedPictures: new Set(Object.keys(OPENED_PICTURE_OWNERS)),
    DesktopView: new Set(Object.keys(DESKTOP_VIEW_OWNERS)),
  };
  for (const path of Object.keys(CLIENT_OWNERS)) {
    const parts = path.split(".");
    if (parts.length === 2 && CLIENT_PARTS[parts[0]!]) {
      const owner = CLIENT_PARTS[parts[0]!]!;
      (fields[owner] ??= new Set()).add(parts[1]!);
    }
  }
  return Object.fromEntries(Object.entries(fields).map(([name, set]) => [name, [...set].sort()]));
}

/** The records in the desktop updater's private preference store. */
export const UPDATE_PREFERENCE_OWNERS: Record<string, Owner> = {
  attempt: {
    max: 1,
    each: JSON.stringify({
      target: "v".repeat(50),
      from: "v".repeat(50),
      track: "nightly",
      time: "2000-01-01T00:00:00.000Z",
      phase: "handoff",
    }).length,
    row: "updatePreferences",
  },
  selectedTrack: { max: 1, each: JSON.stringify("nightly").length, row: "updatePreferences" },
  lastCheck: {
    max: 1,
    each: JSON.stringify({ track: "nightly", readAt: "2000-01-01T00:00:00.000Z" }).length,
    row: "updatePreferences",
  },
};

/** JSON characters each registry row adds to the host's worst case. */
export function ownerRows(): Record<string, number> {
  const rows: Record<string, number> = {};
  const add = (owners: Record<string, Owner>, times: number) => {
    for (const owner of Object.values(owners)) {
      if (owner.row === null) continue;
      rows[owner.row] = (rows[owner.row] ?? 0) + times * owner.max * owner.each;
    }
  };
  add(CLIENT_OWNERS, 1);
  add(ATTACHMENT_OWNERS, 1);
  add(SAVE_OWNERS, 1);
  add(OPENED_PICTURE_OWNERS, 1);
  add(DESKTOP_VIEW_OWNERS, MAX_COMPUTER_PANES);
  add(UPDATE_PREFERENCE_OWNERS, 1);
  return rows;
}
