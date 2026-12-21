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

import {
  MAX_ACCOUNTS,
  MAX_PREF_ID_CHARS,
  MAX_SECRET_JSON_CHARS,
  MAX_SIGNIN_SECRETS,
} from "./accounts.ts";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_PENDING_ATTACHMENTS } from "./attachments.ts";
import { worstCase } from "./bounds.ts";
import { MAX_HELD, MAX_STOPPED_USES } from "./computer-node.ts";
import { MAX_WANTED_GATEWAYS } from "./this-mac.ts";
import { MAX_DESKTOP_BUFFER, MAX_DESKTOP_PENDING } from "./desktop.ts";
import { MAX_GATEWAY_URL_CHARS } from "./gateway-url.ts";
import { MAX_COLLIDED, MAX_DEVICE_REQUESTS } from "./device-approval.ts";
import {
  MAX_FILE_TRANSFERS,
  MAX_PENDING_SAVES,
  MAX_SAVE_BYTES,
  MAX_TRANSFER_BYTES,
} from "./files.ts";
import { MAX_OPENED_PICTURES, MAX_PICTURE_BYTES, MAX_WAITING_PICTURE_OPENS } from "./pictures.ts";
import { MAX_ROUTINE_READS, MAX_ROUTINE_UPDATES } from "./routines.ts";
import { MAX_NOT_RUN_FILE_EVIDENCE, MAX_NOT_RUN_FILE_MESSAGES } from "./not-run.ts";
import {
  MAX_COMPUTER_PANES,
  MAX_FRAME_BYTES,
  MAX_INPUT_TEXT,
  MAX_QUEUED_INPUTS,
} from "./computer.ts";
import { MAX_STORE_LISTENERS } from "./store.ts";
import { MAX_INDEXED_SETTINGS, MAX_SCHEMA_SETTING_CHARS } from "./gateway-schema.ts";
import {
  MAX_CHOICES,
  MAX_EDITS_UNDER_WAY,
  MAX_KEPT_CONTROLS,
  MAX_SETTING_LABEL_CHARS,
  MAX_SETTING_PATH_CHARS,
} from "./gateway-settings.ts";
import {
  MAX_CHECKED_RUN_CHARS,
  MAX_CHECKED_RUNS,
  MAX_LEGACY_DECLINES,
  MAX_LEGACY_KEY_CHARS,
  MAX_NAME_CARDS,
  MAX_RECORD_DECLINED,
  MAX_NAME_ERROR_CHARS,
  MAX_SENT_RUNS,
  MAX_SENT_TEXT_CHARS,
} from "./bot-names.ts";
import {
  MAX_WAITING_ID_CHARS,
  MAX_WAITING_MARKERS,
  MAX_WAITING_SESSIONS,
  WAITING_HELD_CHARS,
  WAITING_MARKER_CHARS,
  WAITING_RUN_CHARS,
  MAX_OLDER_RUNS,
} from "./waiting.ts";
import { MAX_QUIET_CHECKS, quietCheckChars } from "./quiet-end.ts";
import {
  MAX_BOTS,
  MAX_FILE_NAME_CHARS,
  MAX_ID_CHARS,
  MAX_NAME_CHARS,
  MAX_RUN_LIST,
  MAX_STEPS_PER_TASK,
  MAX_TRACKED_TASKS,
  OUTGOING,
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
/** A scope name, a resync reason, a list kind. */
const SHORT = 32;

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
  // Which tasks wait for the person (`waiting.ts`): a key, and its markers (counted below).
  "waiting.sessions": {
    max: MAX_WAITING_SESSIONS,
    each: MAX_WAITING_ID_CHARS + MAX_WAITING_MARKERS * WAITING_MARKER_CHARS,
    row: "bookkeeping",
  },
  "waiting.sessions.*": { max: MAX_WAITING_MARKERS, each: WAITING_MARKER_CHARS, row: null },
  // Each task's latest run by id, and whether it was stopped.
  "waiting.runs": { max: MAX_WAITING_SESSIONS, each: WAITING_RUN_CHARS, row: "bookkeeping" },
  "waiting.runs.*.older": { max: MAX_OLDER_RUNS, each: MAX_WAITING_ID_CHARS, row: null },
  "waiting.held": { max: MAX_WAITING_SESSIONS, each: WAITING_HELD_CHARS, row: "bookkeeping" },
  // What history said of a marked failure of a task not followed (#680): its key, run and verdict.
  "quietChecks.checks": { max: MAX_QUIET_CHECKS, each: quietCheckChars(ID), row: "bookkeeping" },
  "foreignRaw.entries": { max: 0, each: 0, row: null },
  "foreignRaw.perTask": { max: 0, each: 0, row: null },
  "notRunFiles.entries": {
    max: MAX_NOT_RUN_FILE_MESSAGES,
    each:
      7 * ID +
      2 * N +
      worstCase(OUTGOING) +
      MAX_ATTACHMENTS_PER_MESSAGE * (3 * MAX_FILE_NAME_CHARS + 4),
    row: "notRunFiles",
    opaque: "the original message and files; file content shares MAX_NOT_RUN_FILE_BYTES",
  },
  // That a run's message had files, kept without them: its key, task, bot and run.
  "notRunFiles.hadFiles": {
    max: MAX_NOT_RUN_FILE_EVIDENCE,
    each: 6 * ID + SHORT,
    row: "notRunFiles",
  },
  // The store's listeners: a host's windows and web viewers.
  "store.listeners": { max: MAX_STORE_LISTENERS, each: 0, row: null },
  // Provider accounts (`accounts-engine.ts`): how each account was made, from the record of the
  // sign-ins Clawtrate started; what it set for each bot; bots whose empty fallback list did not land.
  // Keys and values are bounded where they enter (`prefProfileId`, `prefBotId`, `readIntent`).
  "accounts.kinds": { max: MAX_ACCOUNTS, each: MAX_PREF_ID_CHARS + SHORT, row: "bookkeeping" },
  "accounts.intents": {
    max: MAX_ACCOUNTS,
    each: 2 * MAX_PREF_ID_CHARS + SHORT,
    row: "bookkeeping",
  },
  "accounts.unwritten": { max: MAX_ACCOUNTS, each: ID, row: "bookkeeping" },
  // The applied config revision each bot's current binding was read from (#1279).
  "accounts.bindingRevisions": {
    max: MAX_ACCOUNTS,
    each: ID + MAX_PREF_ID_CHARS,
    row: "bookkeeping",
  },
  // Each bot's settings as its Edit picture opened on them, on a gateway without the bots plugin:
  // the gateway and the bot, the settings' hash, the entry's key and its picture's digest.
  "accounts.pictureReads": { max: MAX_ACCOUNTS, each: 3 * ID + 2 * SHORT, row: "bookkeeping" },
  // The bots there before the first Create of the bot being made, while its answer is in doubt.
  "accounts.before": { max: MAX_BOTS, each: ID, row: "bookkeeping" },
  // What the person typed into the one sign-in under way, in the forms it may come back in, while
  // that sign-in lasts, to scrub the gateway's answers: never in the state, forgotten at its end.
  "accounts.secrets": { max: MAX_SIGNIN_SECRETS, each: MAX_SECRET_JSON_CHARS, row: "bookkeeping" },
  // OpenClaw's settings (`gateway-settings.ts`): each listed setting's reload kind, looked up when
  // it is first shown on a connection, and the settings read from the gateway's schema (`gateway-schema.ts`),
  // both let go on another connection or gateway.
  "gatewaySettings.reloads": {
    max: MAX_INDEXED_SETTINGS,
    each: MAX_SETTING_PATH_CHARS + SHORT,
    row: "bookkeeping",
  },
  "gatewaySettings.latest": {
    max: MAX_EDITS_UNDER_WAY,
    each: MAX_SETTING_PATH_CHARS + SHORT,
    row: "bookkeeping",
  },
  "gatewaySettings.schemaSettings": {
    max: MAX_INDEXED_SETTINGS,
    each: MAX_SCHEMA_SETTING_CHARS,
    row: "bookkeeping",
  },
  // The control of each setting with an edit waiting, written or under way: a switch, or a choice
  // of at most `MAX_CHOICES` values no longer than a label, to say its value in the foot.
  "gatewaySettings.controls": {
    max: MAX_KEPT_CONTROLS,
    each: MAX_SETTING_PATH_CHARS + MAX_CHOICES * (MAX_SETTING_LABEL_CHARS + 3) + SHORT,
    row: "bookkeeping",
  },
  // Names bots wrote for themselves (`bot-names.ts`): one line per listed bot, the reads under
  // way (one per bot, within the file reads), the bots whose file is too long to read, and the
  // runs this device started with the first characters of what it sent, to judge whose ask a
  // rename was.
  "botNames.lines": {
    max: MAX_BOTS,
    // The error as JSON writes it: up to six characters (`\uXXXX`) for each one kept.
    each: 3 * ID + 3 * MAX_NAME_CHARS + 6 * MAX_NAME_ERROR_CHARS + 4 * SHORT + 2 * N,
    row: "bookkeeping",
  },
  // Undos whose decline couldn't be written to the gateway yet: a key, a stamp, a bot, a name,
  // and the tags of a run, a file and a claim each, one per listed bot.
  "botNames.unrecorded": {
    max: MAX_BOTS,
    each: 6 * ID + MAX_NAME_CHARS + N,
    row: "bookkeeping",
  },
  // Renames this device applied, for its own Undo: a key, a gateway, a bot, the name before and
  // after, and the tags of the run and the file, one per listed bot.
  "botNames.applied": {
    max: MAX_BOTS,
    each: 6 * ID + 2 * MAX_NAME_CHARS,
    row: "bookkeeping",
  },
  // Changes whose line was closed on this device: their run's tag, one per listed bot.
  "botNames.dismissed": { max: MAX_BOTS, each: ID, row: "bookkeeping" },
  "botNames.sentRuns": {
    max: MAX_SENT_RUNS,
    // The run id and the text as JSON writes them: up to six characters (`\uXXXX`) for each
    // one kept, and their quotes.
    each: 6 * MAX_CHECKED_RUN_CHARS + ID + 6 * MAX_SENT_TEXT_CHARS + 6 + 2 * SHORT,
    row: "bookkeeping",
  },
  // The checks under way, one per bot, bounded on their own: an entry outlives its file read's
  // slot and its bot leaving the roster.
  "botNames.reading": { max: MAX_NAME_CARDS, each: ID, row: "bookkeeping" },
  // The name each run found in IDENTITY.md as it started: its run id, its bot and the name.
  "botNames.starts": {
    max: MAX_CHECKED_RUNS,
    each: 6 * MAX_CHECKED_RUN_CHARS + 2 + ID + MAX_NAME_CHARS,
    row: "bookkeeping",
  },
  // An earlier build's "Not now" answers, as kept on this device: a gateway and bot key, a name.
  "botNames.legacy": {
    max: MAX_LEGACY_DECLINES,
    each: MAX_LEGACY_KEY_CHARS + MAX_NAME_CHARS,
    row: "bookkeeping",
  },
  // This device's Undo claims left standing when their outcome couldn't be read: a gateway and
  // change key, and the claim's tag.
  "botNames.heldUndos": { max: MAX_NAME_CARDS, each: 3 * ID, row: "bookkeeping" },
  "botNames.skipped": { max: MAX_BOTS, each: ID, row: "bookkeeping" },
  // Names a line offered from a bot's identity file, by gateway, bot and name: once each here.
  "botNames.offered": {
    max: MAX_NAME_CARDS,
    each: 2 * ID + MAX_NAME_CHARS + 2,
    row: "bookkeeping",
  },
  // The record's declined edits as last read, bounded as the record is.
  "botNames.declines": {
    max: MAX_RECORD_DECLINED,
    each: 2 * ID + MAX_NAME_CHARS + 2 * N,
    row: "bookkeeping",
    opaque: "`parseNameRecord`",
  },
  "botNames.checkedRuns": {
    max: MAX_CHECKED_RUNS,
    each: MAX_CHECKED_RUN_CHARS,
    row: "bookkeeping",
  },

  // Waiting devices (`device-approval.ts`): requests a pick here approved nothing for, requests
  // this host opened by itself, and requests seen without admin with when each notice ends. Each
  // is pruned to the listed requests, or by the time.
  "deviceApprovals.spent": { max: MAX_DEVICE_REQUESTS, each: ID, row: "bookkeeping" },
  "deviceApprovals.prompted": { max: MAX_DEVICE_REQUESTS, each: ID, row: "bookkeeping" },
  // Requests seen sharing a code, kept while each waits; past the bound every request is blocked.
  "deviceApprovals.collided": { max: MAX_COLLIDED, each: ID, row: "bookkeeping" },
  // Requests a decision is under way for, or the gateway may have acted on, until they leave,
  // each with the token of the decision under way, or 0.
  "deviceApprovals.deciding": { max: MAX_DEVICE_REQUESTS, each: ID + N, row: "bookkeeping" },
  "deviceApprovals.noticed": { max: MAX_DEVICE_REQUESTS, each: ID + N, row: "bookkeeping" },
  "routines.updates": { max: MAX_ROUTINE_UPDATES, each: ID + N, row: "bookkeeping" },
  // Jobs read again after a `cron` event carried only their summary (OpenClaw 2026.11.10).
  "routines.reads": { max: MAX_ROUTINE_READS, each: ID + N, row: "bookkeeping" },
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
  "accounts.ctx": "the client's own functions, handed to the accounts engine",
  "accounts.signInAbort": "a handle that ends the one sign-in request that waits",
  "routines.ctx": "the client's own functions, handed to the routines engine",
  "usage.ctx": "the client's own functions, handed to the usage engine",
  "gatewaySettings.ctx":
    "the client's own functions, handed to OpenClaw's settings engine, which keeps its edits in the state",
  "quietTails.ctx":
    "the client's own functions, handed to the reads of tasks' last rows, which keep their results in the state",
  "botNames.ctx": "the client's own functions, handed to the bot names engine",
  "botNames.published":
    "the record of changes as last published, the same object the state holds (`botNameRecord`)",
  "machines.ctx": "the client's own functions, handed to the machines engine, which keeps nothing",
  "openclawUpdates.ctx": "the client's own functions, handed to the OpenClaw update engine",
  "deviceApprovals.ctx": "the client's own functions, handed to the device approval engine",
  "deviceApprovals.secret": "32 random bytes the made-up codes come from, made once",
  "openclawUpdates.lookFor":
    "one lost press's gateway identity and time, at most one, read on the next hello",
  "openclawUpdates.refused":
    "the gateway's one refusal of a press with no run: a reason code and its bounded sentence",
};

/** The class of each client property whose own collections are named under it. */
export const CLIENT_PARTS: Record<string, string> = {
  raw: "RawTable",
  foreignRaw: "RawTable",
  store: "ObservableStore",
  fileTransfers: "FileTransfers",
  accounts: "AccountsEngine",
  routines: "RoutinesEngine",
  usage: "UsageEngine",
  gatewaySettings: "GatewaySettingsEngine",
  botNames: "BotNames",
  openclawUpdates: "OpenClawUpdates",
  deviceApprovals: "DeviceApprovals",
  machines: "MachinesEngine",
  waiting: "WaitingIndex",
  quietChecks: "QuietChecks",
  quietTails: "QuietTailReads",
  notRunFiles: "NotRunFiles",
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
    ThisComputer: new Set(Object.keys(COMPUTER_OWNERS)),
    ThisMac: new Set(Object.keys(THIS_MAC_OWNERS)),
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

/**
 * This computer as a bot's computer (`ThisComputer`, computer-node.ts): the uses a person stopped,
 * refused from then on, and what the current use holds pressed, as the events that let it go. Not
 * held by a bridge session, so counted in no row of the host's worst case.
 */
export const COMPUTER_OWNERS: Record<string, Owner> = {
  stopped: { max: MAX_STOPPED_USES, each: ID, row: null },
  held: { max: MAX_HELD, each: SHORT + 4 * N, row: null },
};

/**
 * This Mac's set-up (`ThisMac`, this-mac.ts): the gateways the person said yes to in this run, by
 * id or address. Not held by a bridge session, so counted in no row of the host's worst case.
 */
export const THIS_MAC_OWNERS: Record<string, Owner> = {
  wanted: { max: MAX_WANTED_GATEWAYS, each: MAX_GATEWAY_URL_CHARS, row: null },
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
