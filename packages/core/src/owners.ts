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
import { jsonLength, worstCase } from "./bounds.ts";
import { MAX_HELD, MAX_STOPPED_USES } from "./computer-node.ts";
import { MAX_WANTED_GATEWAYS } from "./this-mac.ts";
import { MAX_HELD_HISTORY_CHARS } from "./earlier-history.ts";
import { MAX_DESKTOP_BUFFER, MAX_DESKTOP_PENDING, MAX_SIGN_IN_BYTES } from "./desktop.ts";
import { MAX_GATEWAY_URL_CHARS } from "./gateway-url.ts";
import {
  MAX_GATEWAY_NAME_CHARS,
  MAX_GATEWAY_NAMES,
  MAX_NAMED_ADDRESS_CHARS,
} from "./gateway-names.ts";
import { COPY_ROWS, MAX_COPY_SHOWN_CHARS } from "./bot-copy.ts";
import { MAX_SHOWN_NAME_CHARS } from "./bot-delete.ts";
import {
  FOREIGN_RUNS_PER_SESSION,
  FOREIGN_SESSIONS,
  MAX_ACCESS_WAITERS,
  MAX_FOREIGN_READ_SESSIONS,
  MAX_OPENED_READS,
  MAX_BOT_COPIES,
  MAX_BOT_DELETES,
  MAX_SETUPS_TAKEN,
  MAX_COPIES_MADE,
  MAX_APPROVAL_ATTEMPTS,
  MAX_APPROVAL_OUTCOMES,
  MAX_APPROVAL_READERS,
  MAX_DEFERRED_STOPS,
  MAX_ENDS_SEEN,
  MAX_NAMED_TASKS,
  MAX_REPAIR_GATEWAYS,
  MAX_TEXTLESS_SENDS,
  MAX_NAMING_TRIED,
  MAX_FIRST_MESSAGE_TITLES,
  MAX_FOLLOW_UPS,
  MAX_OUTCOME_LOOKUPS,
  MAX_PICTURE_READS,
  MAX_READ_BACK_PICTURES,
  MAX_SENT_PICTURE_MESSAGES,
  MAX_SKILL_VERDICTS,
  MAX_SPAWN_LINKS,
  MAX_STREAMS_PER_TASK,
} from "./client.ts";
import { MAX_VIEWER_OPEN_TASKS } from "./bridge.ts";
import { MAX_COLLIDED, MAX_DEVICE_REQUESTS } from "./device-approval.ts";
import { MAX_INBOUND_REF_CHARS, MAX_SENT_SOURCES } from "./mapping.ts";
import { ADMIN_SCOPES } from "./scopes.ts";
import {
  MAX_FILE_TRANSFERS,
  MAX_PENDING_SAVES,
  MAX_SAVE_BYTES,
  MAX_TRANSFER_BYTES,
} from "./files.ts";
import { MAX_OPENED_PICTURES, MAX_PICTURE_BYTES, MAX_WAITING_PICTURE_OPENS } from "./pictures.ts";
import {
  CLAUDE_CODE_SELECTOR,
  MAX_CLAUDE_CODE_MOVES,
  MAX_CLAUDE_CODE_UNDO_CHARS,
} from "./claude-code.ts";
import { MAX_ROUTINE_READS, MAX_ROUTINE_UPDATES } from "./routines.ts";
import { MAX_NOT_RUN_FILE_EVIDENCE, MAX_NOT_RUN_FILE_MESSAGES } from "./not-run.ts";
import { emptyActivity, MAX_QUEUE_ALIASES } from "./runs.ts";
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
  MAX_NESTED_ARGS_CHARS,
  MAX_NESTED_CALLS,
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
  APPROVAL_ATTEMPTS,
  MAX_BOTS,
  APPROVAL_OUTCOME,
  MAX_CREATIONS,
  MAX_FILE_NAME_CHARS,
  MAX_ID_CHARS,
  MAX_LISTED_TASKS,
  MAX_NAME_CHARS,
  MAX_OUTBOX,
  MAX_PENDING_APPROVAL_COUNT,
  MAX_RUN_LIST,
  MAX_RUN_TEXT_CHARS,
  MAX_STEERS_PER_RUN,
  MAX_STEPS_PER_TASK,
  MAX_TITLE_CHARS,
  MAX_TRACKED_TASKS,
  MAX_UNROUTED,
  RUN,
  OUTGOING,
  WORST_ROW_CHARS,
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
/** A skill note's verdict key: a SHA-256 in hex. */
const VERDICT_KEY = 64;
/** A digest key (`digestKey`): three base-36 numbers. */
const DIGEST = 32;
const runWithoutSteps = worstCase(RUN, new Map([["steps", 0]]));
const ROW = ID + WORST_ROW_CHARS;
/** One call a Code Mode cell made (`NestedCall`): four ids, a flag, and a write's arguments as JSON writes them. */
const NESTED_CALL = 4 * 6 * ID + 6 * MAX_NESTED_ARGS_CHARS + 128;

/**
 * The client's own collections, by property path. `*` stands for the values
 * of a map or set and the items of an array: a collection inside them is
 * named here too, with its count per value.
 */
export const CLIENT_OWNERS: Record<string, Owner> = {
  // Task list rows: only the fields read, the newest `MAX_LISTED_TASKS`.
  rows: { max: MAX_LISTED_TASKS, each: ROW, row: "sessionRows", opaque: "`SESSION_ROW`" },
  // Task lists being read: a hello's and one refresh's, each its rows so far, bounded per page.
  listings: { max: 2, each: MAX_LISTED_TASKS * ROW, row: "sessionRows" },
  "listings.*": { max: MAX_LISTED_TASKS, each: ROW, row: null, opaque: "`SESSION_ROW`" },
  // Per followed task: keys and small values.
  openSessions: { max: T, each: ID + N, row: "bookkeeping" },
  // Bots removed while one task read is out, at most the bot list's own cap; cleared as the next read starts.
  removedDuringRead: { max: MAX_BOTS, each: ID, row: "bookkeeping" },
  // The last whole roster's ids, kept while there are at most `MAX_BOTS`; dropped as the connection closes.
  lastRosterIds: { max: MAX_BOTS, each: ID, row: "bookkeeping" },
  // Bots whose AGENTS.md didn't exist at this connection's guide change; each read again once.
  guidesMissing: { max: MAX_BOTS, each: ID, row: "bookkeeping" },
  retained: { max: T, each: ID, row: "bookkeeping" },
  incarnations: { max: T, each: ID + N, row: "bookkeeping" },
  // `needs_` questions seen asked, by the gateway's id: their task's key and hint id (`open-questions.ts`).
  needsQuestions: { max: 64, each: 3 * ID, row: "bookkeeping" },
  loads: { max: T, each: ID + SHORT, row: "bookkeeping" },
  deliveries: { max: T, each: ID, row: "bookkeeping" },
  historyTimers: { max: T, each: ID, row: "bookkeeping" },
  expiryTimers: { max: T, each: ID, row: "bookkeeping" },
  afterRunning: { max: T, each: ID, row: "bookkeeping" },
  afterAgain: { max: T, each: ID, row: "bookkeeping" },
  // A task's `agent.wait` check in flight, and the ids of the active runs it last checked.
  endChecking: { max: T, each: ID, row: "bookkeeping" },
  endChecked: { max: T, each: ID + MAX_RUN_LIST * (ID + 1), row: "bookkeeping" },
  // Runs of tasks let go whose completion or steers this client saw: task and run ids, the flag,
  // the gateway's id, the run's end, and the steers' ids (#1244).
  endsSeen: {
    max: MAX_ENDS_SEEN,
    each: 3 * ID + 2 * N + MAX_STEERS_PER_RUN * (ID + 1),
    row: "bookkeeping",
  },
  "endsSeen.*.steers": {
    max: MAX_STEERS_PER_RUN,
    each: ID + 1,
    row: null,
    opaque: "counted in `endsSeen`",
  },
  // Computer Stops whose first abort waits for the gateway to name the run: task and run ids, and
  // the task's opening that asked (an empty object); gone once sent, settled or withdrawn.
  unsentStops: { max: T * MAX_RUN_LIST, each: 2 * ID + 1, row: "bookkeeping" },
  // An archive's or a delete's Stop of a run not named yet: task and run ids, and the action's
  // connection check; kept while its run is stopping, and never past the bound.
  deferredStops: { max: MAX_DEFERRED_STOPS, each: 2 * ID + 1, row: "bookkeeping" },
  // The turn the gateway owes a task after a Stop of this client's stopped a recipient (#645):
  // task, recipient session and run, the stopped run, when the wait ends, the run found to be
  // that turn, whether its stop was asked and the connection (target, epoch); gone once the wait
  // ends.
  followUps: { max: MAX_FOLLOW_UPS, each: 5 * ID + 3 + 3 * N, row: "bookkeeping" },
  // One per task and list kind (three approval kinds and questions).
  listRequested: { max: T * 4, each: ID + SHORT + N, row: "bookkeeping" },
  listApplied: { max: T * 4, each: ID + SHORT + N, row: "bookkeeping" },
  // A task's tool map read in flight, and whether another was asked for.
  toolReads: { max: T, each: ID + N, row: "bookkeeping" },
  // A run's turn limit, for each run of a followed task.
  turnTimers: { max: T * MAX_RUN_LIST, each: 2 * ID + 1, row: "bookkeeping" },
  // Streaming `chat` text: run id, task, agent and the text only.
  "streams.runs": {
    max: T * MAX_STREAMS_PER_TASK,
    each: 3 * ID + MAX_RUN_TEXT_CHARS,
    row: "streamBaselines",
  },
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
  // Tasks the engine follows, as their runs describe them.
  // A task's read on opening, while it is on its way.
  openedReads: { max: MAX_OPENED_READS, each: ID, row: "bookkeeping" },
  taskModelWrites: { max: MAX_OPENED_READS, each: ID, row: "bookkeeping" },
  // Bot deletes under way, by gateway and bot: two ids, each within `ID` as JSON, and the
  // separator between them, which JSON escapes to six characters (`\u0000`).
  botDeletes: { max: MAX_BOT_DELETES, each: 2 * ID + 4, row: "bookkeeping" },
  // Offer asks the gateway took, by message id.
  setupsTaken: { max: MAX_SETUPS_TAKEN, each: ID, row: "bookkeeping" },
  // Bot copies under way, by gateway and the copy's name, measured as the delete's key is.
  botCopies: { max: MAX_BOT_COPIES, each: 2 * ID + 4, row: "bookkeeping" },
  // The copies this host made, with their key, ids, name, ticks, account and rows: each row's
  // words are cut for display (`MAX_COPY_SHOWN_CHARS`), its values compared as SHA-256s.
  copiesMade: {
    max: MAX_COPIES_MADE,
    each:
      6 * ID + COPY_ROWS.length * (2 * MAX_COPY_SHOWN_CHARS + MAX_SHOWN_NAME_CHARS + 512) + 2_048,
    row: "bookkeeping",
  },
  "waiting.held": { max: MAX_WAITING_SESSIONS, each: WAITING_HELD_CHARS, row: "bookkeeping" },
  // What history said of a marked failure of a task not followed (#680): its key, run and verdict.
  "quietChecks.checks": { max: MAX_QUIET_CHECKS, each: quietCheckChars(ID), row: "bookkeeping" },
  // Sessions no viewer has open: a few runs each, without their steps; their payloads are not kept.
  foreign: {
    max: FOREIGN_SESSIONS,
    each:
      ID +
      jsonLength(emptyActivity) +
      MAX_QUEUE_ALIASES * 2 * ID +
      FOREIGN_RUNS_PER_SESSION * (runWithoutSteps + 1),
    row: "foreignRuns",
  },
  foreignReads: {
    max: MAX_FOREIGN_READ_SESSIONS,
    each: ID + MAX_STEPS_PER_TASK * N,
    row: "bookkeeping",
  },
  "foreignReads.*": { max: MAX_STEPS_PER_TASK, each: N, row: null },
  "foreign.*.runs": {
    max: FOREIGN_RUNS_PER_SESSION,
    each: runWithoutSteps,
    row: null,
    opaque: "`RUN`, its steps dropped",
  },
  "foreign.*.outbox": { max: 0, each: 0, row: null },
  "foreign.*.questions": { max: 0, each: 0, row: null },
  "foreign.*.approvals": { max: 0, each: 0, row: null },
  "foreignRaw.entries": { max: 0, each: 0, row: null },
  "foreignRaw.perTask": { max: 0, each: 0, row: null },
  spawnedBy: { max: MAX_SPAWN_LINKS, each: 2 * ID, row: "spawnLinks" },
  recipients: { max: T, each: ID + 2 * MAX_STEPS_PER_TASK * ID, row: "recipientLinks" },
  "recipients.*.runs": { max: MAX_STEPS_PER_TASK, each: ID, row: null },
  "recipients.*.sessions": { max: MAX_STEPS_PER_TASK, each: ID, row: null },
  // Each unsettled approval's attempts, apart from any task, while anything is outstanding.
  approvalAttempts: {
    max: MAX_APPROVAL_ATTEMPTS,
    each: ID + worstCase(APPROVAL_ATTEMPTS),
    row: "approvalAttempts",
    opaque: "`APPROVAL_ATTEMPTS`",
  },
  approvalOutcomes: {
    max: MAX_APPROVAL_OUTCOMES,
    each: ID + worstCase(APPROVAL_OUTCOME),
    row: "approvalOutcomes",
    opaque: "`APPROVAL_OUTCOME`",
  },
  // The same objects as the state's `unroutedApprovals`: only the keys are more.
  unrouted: { max: MAX_UNROUTED, each: ID, row: "bookkeeping", opaque: "`APPROVAL`" },
  lookingUp: { max: MAX_OUTCOME_LOOKUPS, each: ID, row: "bookkeeping" },
  // Whole reads of pending approvals' text: the digest given to each viewer.
  approvalReads: {
    max: T * MAX_PENDING_APPROVAL_COUNT + 1,
    each: 2 * ID + 1 + MAX_APPROVAL_READERS * DIGEST,
    row: "approvalReads",
  },
  "approvalReads.*": { max: MAX_APPROVAL_READERS, each: DIGEST, row: null },
  // Creations: the same objects as the state's `creations`, and their timers, waiters and slots.
  creations: { max: MAX_CREATIONS, each: ID, row: "bookkeeping", opaque: "`CREATION`" },
  creationTimers: { max: MAX_CREATIONS, each: ID, row: "bookkeeping" },
  creationWaiters: { max: MAX_CREATIONS, each: ID, row: "bookkeeping" },
  "creationWaiters.*": { max: MAX_ACCESS_WAITERS, each: 0, row: null },
  checkingSlots: { max: MAX_CREATIONS, each: ID, row: "bookkeeping" },
  accessWaiters: { max: MAX_ACCESS_WAITERS, each: ID + SHORT, row: "bookkeeping" },
  // The scopes a device-access request keeps: those of the admin tier the connection held.
  heldBase: { max: ADMIN_SCOPES.length, each: SHORT, row: "bookkeeping" },
  // The names given to gateways on this device (`gateway-names.ts`): an address and a name each.
  gatewayNames: {
    max: MAX_GATEWAY_NAMES,
    each: MAX_NAMED_ADDRESS_CHARS + 2 * MAX_GATEWAY_NAME_CHARS + N,
    row: "bookkeeping",
  },
  // Outgoing messages written on a connection that hadn't named its gateway yet: by id, their task
  // key and that connection's number. Only messages still in an outbox stay.
  unnamedSends: { max: T * MAX_OUTBOX, each: 2 * ID + N, row: "bookkeeping" },
  // Files of outgoing messages: their content is `outboxFiles`; these are the names kept beside it.
  attachmentContent: {
    max: T * MAX_OUTBOX,
    // Its ids and, until its gateway is known, the connection it was sent on.
    each: 4 * ID + N + MAX_ATTACHMENTS_PER_MESSAGE * 3 * MAX_FILE_NAME_CHARS,
    row: "outboxFiles",
  },
  "attachmentContent.*.files": {
    max: MAX_ATTACHMENTS_PER_MESSAGE,
    each: 3 * MAX_FILE_NAME_CHARS,
    row: null,
    opaque: "file content, counted in `outboxFiles`",
  },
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
  // Pictures of messages history holds, kept to show: their content is in `outboxFiles`'s budget.
  sentPictures: {
    max: MAX_SENT_PICTURE_MESSAGES,
    each: 4 * ID + SHORT + N + MAX_ATTACHMENTS_PER_MESSAGE * (N + MAX_FILE_NAME_CHARS),
    row: "outboxFiles",
  },
  "sentPictures.*.files": {
    max: MAX_ATTACHMENTS_PER_MESSAGE,
    each: N + MAX_FILE_NAME_CHARS,
    row: null,
    opaque: "picture content, counted in `outboxFiles`",
  },
  // Pictures read back from the gateway, kept to show: their content is in `outboxFiles`'s budget.
  readBackPictures: {
    max: MAX_READ_BACK_PICTURES,
    each: 4 * ID + 2 * N + SHORT,
    row: "outboxFiles",
    opaque: "picture content, counted in `outboxFiles`",
  },
  // Pictures being read back, under way or waiting their turn: each its task's key, its bot and a flag.
  pictureReadsInFlight: { max: MAX_PICTURE_READS, each: 2 * ID + SHORT, row: "bookkeeping" },
  // Each followed task's references to its person's newest files, by row key and place.
  sentSources: {
    max: T,
    each: ID + MAX_SENT_SOURCES * (2 * MAX_INBOUND_REF_CHARS + N),
    row: "bookkeeping",
  },
  "sentSources.*": { max: MAX_SENT_SOURCES, each: 2 * MAX_INBOUND_REF_CHARS + N, row: null },
  // Each followed task's skill notes, by review id, and whether the gateway's skill changes confirm it.
  skillVerdicts: {
    max: T,
    each: ID + MAX_SKILL_VERDICTS * (VERDICT_KEY + N),
    row: "bookkeeping",
  },
  "skillVerdicts.*": { max: MAX_SKILL_VERDICTS, each: VERDICT_KEY + N, row: null },
  // Each followed task's rows from its last history read, when they hold rows read before its
  // latest page (#1670): raw rows of the gateway's, and whether it keeps no more before them.
  heldHistory: {
    max: T,
    each: ID + MAX_HELD_HISTORY_CHARS + SHORT,
    row: "rawPayloads",
  },
  // The followed tasks whose reader reached the conversation's top, for their next read.
  earlierAsked: { max: T, each: ID, row: "bookkeeping" },
  // Each followed task's last history read, by key: the session it was read in, the connection's
  // count, the gateway that connection named and whether a title asked for it again, with the
  // names and marks of its fields and its place in the map.
  historyReads: { max: T, each: 3 * ID + SHORT + 5 * N, row: "bookkeeping" },
  // Each outgoing message's session and connection when it entered the outbox, by message id.
  outboxOrigins: { max: T * MAX_OUTBOX, each: 2 * ID + SHORT + 2 * N, row: "bookkeeping" },
  // Tasks this client names, or waits to name from their first message with text, by key: the stage,
  // the session the task was created as, the gateway it was made on, the message it is named from
  // once the gateway accepts it, the ids of this client's messages there with no text, and of its
  // messages with text after that one.
  taskNames: {
    max: MAX_NAMED_TASKS,
    each: 4 * ID + SHORT + 2 * MAX_TEXTLESS_SENDS * ID,
    row: "bookkeeping",
  },
  "taskNames.*.textless": {
    max: MAX_TEXTLESS_SENDS,
    each: ID,
    row: null,
    opaque: "counted in `taskNames`",
  },
  "taskNames.*.later": {
    max: MAX_TEXTLESS_SENDS,
    each: ID,
    row: null,
    opaque: "counted in `taskNames`",
  },
  // The tasks this device asked a model to name, by gateway, key and session, with when.
  namingTried: { max: MAX_NAMING_TRIED, each: 3 * ID + 2 + N, row: "bookkeeping" },
  // The gateways step 2 of naming was written on in this run.
  repairsTried: { max: MAX_REPAIR_GATEWAYS, each: ID, row: "bookkeeping" },
  // The tasks a row event queued for naming on the current connection, by key and session, and
  // those of them not reached yet, by key.
  unnamedQueued: { max: MAX_FIRST_MESSAGE_TITLES, each: 2 * ID + 1, row: "bookkeeping" },
  unnamedWaiting: { max: MAX_FIRST_MESSAGE_TITLES, each: ID, row: "bookkeeping" },
  // The title each task's first message makes, by task key, with the outgoing message it was
  // made from until history holds it, the session it was made in and the connection's count: two
  // Ns for the names and marks of its four fields and its place in the map.
  firstMessageTitles: {
    max: MAX_FIRST_MESSAGE_TITLES,
    each: 3 * ID + 2 * MAX_TITLE_CHARS + SHORT + 2 * N,
    row: "bookkeeping",
  },
  // The store's listeners: a host's windows and web viewers.
  "store.listeners": { max: MAX_STORE_LISTENERS, each: 0, row: null },
  // Settings reads a stop ends: connection commands run one at a time, each with one read.
  stopWaiters: { max: 1, each: 0, row: null },
  // Startups still reading: a host starts once, and again only after a stop.
  startReads: { max: 1, each: 0, row: null },
  // Viewers that went away; an entry lives only as long as the viewer's own object.
  withdrawnOwners: { max: 0, each: 0, row: null, weak: true },
  // Each failed request's log policy; an entry lives only as long as that error object.
  dispatchedQuiet: { max: 0, each: 0, row: null, weak: true },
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
  // The gateway computer's sign-in, on a host without secure storage: the current gateway's
  // alone, in this process only (`desktop.ts`).
  sessionSignIns: {
    max: 1,
    each: MAX_GATEWAY_URL_CHARS * 3 + ID + SHORT + 2 * 6 * MAX_SIGN_IN_BYTES,
    row: "bookkeeping",
  },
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
  // Each task's calls Code Mode cells made, from its last read of history, for the rename alone:
  // the newest `MAX_NAME_CARDS` tasks, each its newest `MAX_NESTED_CALLS` calls.
  nestedCalls: {
    max: MAX_NAME_CARDS,
    each: ID + MAX_NESTED_CALLS * (NESTED_CALL + 1),
    row: "bookkeeping",
  },
  "nestedCalls.*": { max: MAX_NESTED_CALLS, each: NESTED_CALL, row: null, opaque: "`nestedCalls`" },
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
  writes:
    "shared by clients of the host store; one writer per live pairing, one token per unresolved refusal, one rotation count per token key an access request rotated, one grant (a flag and a number) per token key written, removed or read and one retired shared gateway token per gateway URL whose device token was saved",
  host: "the host's own objects: its socket factory, storage and signer",
  protocol: "the official client package's protocol client; its requests time out",
  auth: "the official client package's device-auth lifecycle and this connection's token store",
  scopeUpgrade: "the official client package's access request, one at a time",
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
  streams: "ChatTextBaselines",
  store: "ObservableStore",
  fileTransfers: "FileTransfers",
  accounts: "AccountsEngine",
  routines: "RoutinesEngine",
  usage: "UsageEngine",
  gatewaySettings: "GatewaySettingsEngine",
  t3: "T3SignInEngine",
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

/** One viewer's bridge session, per viewer (`MAX_WEB_VIEWERS` on the web host). */
export const VIEWER_OWNERS: Record<string, Owner> = {
  open: { max: MAX_VIEWER_OPEN_TASKS, each: ID, row: "viewers" },
};
/** Properties of a viewer's session that are not walked: the client and the host's policy. */
export const VIEWER_NOT_WALKED: Record<string, string> = {
  client: "the client, walked on its own",
  policy: "the host's policy; its waiting files are walked on their own (`ATTACHMENT_OWNERS`)",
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

/** Captured host keys waiting for the person's decision, in the desktop app's SSH transport. */
export const MAX_SSH_CAPTURES = 8;
/** Routes one SSH transport knows the latest preparation of; an older route is stale. */
export const MAX_SSH_ROUTES = 16;
/** Forwards one SSH transport keeps open at once. */
export const MAX_SSH_FORWARDS = 8;
/** `ssh` processes one SSH transport runs at once. */
export const MAX_SSH_PROCESSES = 32;
/** Listeners to one forward's states. */
export const MAX_FORWARD_LISTENERS = 8;
/** The longest key a captured known-hosts line may carry, in base64 characters. */
export const MAX_HOST_KEY_CHARS = 8192;

/**
 * The desktop app's SSH transport (`apps/desktop/src/main/ssh/`). It is not
 * held by a bridge session yet, so nothing here is counted in a row of the
 * host's worst case; the unit that puts it behind the interface gives its
 * captured keys a row.
 */
export const SSH_TRANSPORT_OWNERS: Record<string, Owner> = {
  captures: {
    max: MAX_SSH_CAPTURES,
    each: 3 * ID + MAX_HOST_KEY_CHARS + SHORT,
    row: null,
    opaque: "one public host key, at most `MAX_HOST_KEY_CHARS`, each dropped after 2 minutes",
  },
  forwards: { max: MAX_SSH_FORWARDS, each: N, row: null },
  routes: { max: MAX_SSH_ROUTES, each: 2 * ID, row: null },
};
/** The `ssh` processes an SSH transport runs (`ProcessTable`), by PID. */
export const SSH_PROCESS_OWNERS: Record<string, Owner> = {
  running: { max: MAX_SSH_PROCESSES, each: N, row: null },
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
/** A forward's state listeners (`ForwardSupervisor`): functions. */
export const SSH_FORWARD_OWNERS: Record<string, Owner> = {
  listeners: { max: MAX_FORWARD_LISTENERS, each: N, row: null },
};

/**
 * The moves the desktop host keeps for Undo (`ClaudeCodeMoves`), by the host's own id: each its
 * bot, the model ref and key it wrote, what was there before (at most
 * `MAX_CLAUDE_CODE_UNDO_CHARS` encoded), the gateway it was made on, and what the page is told of
 * it (whether it applied, and the plan found).
 */
const MODEL_KEY = `anthropic/${"m".repeat(128)}`;
export const CLAUDE_CODE_MOVE_OWNERS: Record<string, Owner> = {
  moves: {
    max: MAX_CLAUDE_CODE_MOVES,
    each:
      jsonLength({
        id: "0".repeat(36),
        change: {
          botId: "b".repeat(64),
          ref: `${MODEL_KEY}@${CLAUDE_CODE_SELECTOR}`,
          key: MODEL_KEY,
          before: null,
        },
        gatewayId: "g".repeat(ID),
        move: { id: "0".repeat(36), botId: "b".repeat(64), applied: "unknown", plan: "enterprise" },
      }) +
      MAX_CLAUDE_CODE_UNDO_CHARS -
      jsonLength(null),
    row: "claudeCodeMoves",
  },
};

/**
 * The collection fields of each class whose instances the host keeps, from
 * the registry: what a class's source may declare. A field not named here is
 * found by the source scan.
 */
export function ownerClassFields(): Record<string, string[]> {
  const fields: Record<string, Set<string>> = {
    ClawtrateClient: new Set(),
    ThisComputer: new Set(Object.keys(COMPUTER_OWNERS)),
    ThisMac: new Set(Object.keys(THIS_MAC_OWNERS)),
    ViewerSession: new Set(Object.keys(VIEWER_OWNERS)),
    AttachmentStore: new Set(Object.keys(ATTACHMENT_OWNERS)),
    PendingSaves: new Set(Object.keys(SAVE_OWNERS)),
    SshTransport: new Set(Object.keys(SSH_TRANSPORT_OWNERS)),
    ProcessTable: new Set(Object.keys(SSH_PROCESS_OWNERS)),
    ForwardSupervisor: new Set(Object.keys(SSH_FORWARD_OWNERS)),
    OpenedPictures: new Set(Object.keys(OPENED_PICTURE_OWNERS)),
    ClaudeCodeMoves: new Set(Object.keys(CLAUDE_CODE_MOVE_OWNERS)),
    DesktopView: new Set(Object.keys(DESKTOP_VIEW_OWNERS)),
  };
  for (const path of Object.keys(CLIENT_OWNERS)) {
    const parts = path.split(".");
    if (parts.length === 1) fields.ClawtrateClient!.add(path);
    else if (parts.length === 2 && CLIENT_PARTS[parts[0]!]) {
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

/** JSON characters each registry row adds to the host's worst case, with `viewers` bridge sessions. */
export function ownerRows(viewers: number): Record<string, number> {
  const rows: Record<string, number> = {};
  const add = (owners: Record<string, Owner>, times: number) => {
    for (const owner of Object.values(owners)) {
      if (owner.row === null) continue;
      rows[owner.row] = (rows[owner.row] ?? 0) + times * owner.max * owner.each;
    }
  };
  add(CLIENT_OWNERS, 1);
  add(VIEWER_OWNERS, viewers);
  add(ATTACHMENT_OWNERS, 1);
  add(SAVE_OWNERS, 1);
  add(OPENED_PICTURE_OWNERS, 1);
  add(CLAUDE_CODE_MOVE_OWNERS, 1);
  add(DESKTOP_VIEW_OWNERS, MAX_COMPUTER_PANES);
  add(UPDATE_PREFERENCE_OWNERS, 1);
  return rows;
}
