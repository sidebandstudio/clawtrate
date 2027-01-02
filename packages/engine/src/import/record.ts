// Imports in the record. One row per import, with its counts. Each bot, task and message it
// brings over carries the source id it came from, and `imported_files` keeps the hash of each
// file as it was copied, so a second run adds only what is new.
import { isAbsolute, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { NOT_ONE_LINE } from "@clawtrate/agents/text";
import type { RoutineWarning } from "@clawtrate/import";
import { checkLabel, checkPicture } from "../bots/bot.ts";
import { hashText } from "../bots/files.ts";
import {
  botWorkWaitingSql,
  createBot,
  forgetLandingRoutineRemovals,
  namedOther,
  pictureInput,
  removal,
  WORKING,
} from "../bots/record.ts";
import { importChoice, isHere } from "../bots/reviewed.ts";
import { othersWrote } from "../chat/tables.ts";
import { localPerson } from "../connections/record.ts";
import {
  landedWriter,
  ownersOwn,
  PRODUCTS as PRODUCT_NAMES,
  type KeptWriter,
  type Writer,
} from "../moved-writer.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { TASK_DECIDERS } from "../tasks/commands.ts";
import { SEVERAL } from "../turns/speaker.ts";
import type { Decider, Decision, NewEvent, Payload, Projector, StateView } from "../types.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import {
  CHAT_CHANGED,
  CHAT_WRITTEN_IN,
  NO_SUCH_TASK,
  isKnown,
  isOffered,
  NOT_OFFERED_LINE,
  NOT_REVIEWED,
  REMOVED_SINCE,
  type ImportProgress,
  type ShellImport,
  type TaskLine,
} from "../wire/frames.ts";

export type { ImportProgress, ShellImport };

export const PRODUCTS = ["openclaw", "hermes"] as const;
export type Product = (typeof PRODUCTS)[number];
export type ImportStatus = "running" | "done" | "failed" | "stopped";

/** A home as the reads name it: its product and a hash of its folder. */
export const HOME_ID = /^(openclaw|hermes)-[0-9a-f]{16}$/;
/** The longest path of a folder the person chooses as a home. */
export const CHOSEN_PATH_MAX_CHARS = 4096;
/** Why a chosen folder is refused, for any check but the two below. */
export const CHOSEN_REFUSED = "That folder isn't an OpenClaw or Hermes home of yours.";
// Each begins with `CHOSEN_REFUSED`, so a client that knows only that sentence still reads a refusal.
/** Why a chosen folder is refused when a folder on its path is a link. */
export const CHOSEN_LINK = `${CHOSEN_REFUSED} A folder on its path is a link.`;
/** Why a chosen folder is refused when nothing is at its path. */
export const CHOSEN_MISSING = `${CHOSEN_REFUSED} Nothing is at that path.`;

/** A chosen folder's path as text the engine takes: absolute, resolved, one printable line. */
export const isChosenPath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.length <= CHOSEN_PATH_MAX_CHARS &&
  isAbsolute(path) &&
  resolve(path) === path &&
  !NOT_ONE_LINE.test(path);

/**
 * The label a bot comes over with while another bot has its name, so that they can be told apart:
 * where it came from, then its own label. Undefined while no other bot has the name.
 */
export const labelBesideNamesake = (
  state: StateView,
  product: Product,
  name: string,
  label: string | undefined,
): string | undefined =>
  namedOther(state, name) === undefined
    ? undefined
    : checkLabel(
        [`From ${PRODUCT_NAMES[product]}`, label].filter((each) => each !== undefined).join(" · "),
      )!;

/** The most bots one import may name. */
export const MAX_IMPORT_BOTS = 500;
const MAX_SOURCE_CHARS = 512;

/** The text kept for a `fresh-start` line: a plain fallback for a reader that cannot draw its kind. */
export const FRESH_START_TEXT = "The conversation above was brought over from another app.";

/** A fresh-start line's source: one a task for each import, so a second write adds none. */
const lineSource = (product: string, importId: string): string =>
  `import-line:${product}:${importId}`;
const LINE_SOURCE = /^import-line:(openclaw|hermes):/;

/** Where a chat read to its end leaves off: the import and product its line names. */
interface LineFor {
  importId: string;
  product: string;
}

/**
 * Whether a line goes after what the import wrote: in a task holding an imported message after its
 * last line (`added`, one this commit adds), and none of this import's yet. With nothing added, not
 * under what was said here in an imported chat since: the line would call that brought over.
 */
const wantsLine = (state: ImportView, taskId: string, given: LineFor, added: boolean): boolean =>
  (added ||
    (state.needsLine(taskId) && !(state.isImportedTask(taskId) && state.saidSince(taskId)))) &&
  state.knownMessages(taskId, [lineSource(given.product, given.importId)]).size === 0;

/**
 * The line after an import's part of a task, at `ordinal`. Its bot goes on from there (`goesOn`)
 * when the person is known to have written in it (`own`, in what this commit adds), and while nothing
 * was said in the task here: a conversation it has already isn't given what comes over later.
 */
const lineEvent = (
  state: ImportView,
  taskId: string,
  given: LineFor,
  ordinal: number,
  at: number,
  id: string,
  own = false,
) => ({
  kind: "message.sent",
  taskId,
  payload: {
    messageId: id,
    role: "system",
    text: FRESH_START_TEXT,
    status: "whole",
    ordinal,
    source: lineSource(given.product, given.importId),
    line: {
      kind: "fresh-start",
      product: given.product,
      at,
      ...((own || state.persons(taskId)) && !state.saidHere(taskId) && { goesOn: true }),
    },
  },
});

/** The product a chat came from, by its own source or its line's; undefined for any other. */
const productOf = (source: unknown): Product | undefined =>
  /^(?:import-line:)?(openclaw|hermes):/.exec(String(source))?.[1] as Product | undefined;

/** Of a messages row brought over: the person is known to have written it (`ownersOwn`). */
export const PERSONS = `role = 'person' AND source IS NOT NULL
  AND json_extract(line_json, '$.by.who') = 'owner' AND json_extract(line_json, '$.by.owners') = 1`;

/** The messages brought over into the task not known to be the person's: how many, the first at `since`. */
export function othersIn(
  db: DatabaseSync,
  taskId: string,
): { count: number; since: number } | undefined {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count, MIN(ordinal) AS since FROM messages
       WHERE task_id = ? AND role = 'person' AND source IS NOT NULL AND NOT COALESCE(${PERSONS}, 0)`,
    )
    .get(taskId);
  return row?.since == null ? undefined : { count: Number(row.count), since: Number(row.since) };
}

const personsIn = (db: DatabaseSync, taskId: string): boolean =>
  db.prepare(`SELECT 1 FROM messages WHERE task_id = ? AND ${PERSONS} LIMIT 1`).get(taskId) !==
  undefined;

export function broughtFrom(
  db: DatabaseSync,
  taskId: string,
): { product: Product; goesOn: boolean } | undefined {
  const lines = db
    .prepare(
      `SELECT source, json_extract(line_json, '$.goesOn') AS goes_on FROM messages
       WHERE task_id = ? AND source LIKE 'import-line:%'`,
    )
    .all(taskId);
  const task = db.prepare("SELECT source, imported FROM tasks WHERE id = ?").get(taskId);
  const product = productOf(task?.source) ?? productOf(lines[0]?.source);
  if (product === undefined) return undefined;
  // An imported chat's own task had no line before #6695: its lines only say where it came from.
  const goesOn =
    task?.imported === 1 || lines.length === 0 || lines.some((line) => line.goes_on === 1);
  return { product, goesOn: goesOn && personsIn(db, taskId) };
}

/** The meta key kept, as `LINES_RULE`, once the lines of an older home are marked by it. */
const LINES_MARKED = "import_lines_go_on";
const LINES_RULE = 2;

/**
 * Marks the lines there are of each chat brought over that nobody has gone on with, once, at the
 * engine's start: its bot goes on from it, or doesn't, as from one brought over now. For one that
 * somebody has gone on with: `anew.ts`.
 */
export function markLines(db: DatabaseSync): void {
  if (Number(readMeta(db, LINES_MARKED) ?? 0) >= LINES_RULE) return;
  transaction(db, () => {
    const lines = db.prepare(
      `SELECT id, task_id, role, source, created_at FROM messages WHERE source LIKE 'import-line:%'
         AND NOT EXISTS (SELECT 1 FROM messages AS here WHERE here.task_id = messages.task_id
           AND here.source IS NULL AND here.role <> 'system')`,
    );
    const mark = db.prepare("UPDATE messages SET line_json = ? WHERE id = ?");
    for (const row of lines.all())
      mark.run(
        JSON.stringify({
          ...lineOf(row),
          ...(personsIn(db, String(row.task_id)) && { goesOn: true }),
        }),
        row.id!,
      );
    writeMeta(db, LINES_MARKED, LINES_RULE);
  });
}

/** A message row's line, read from its source: only a system line of an import has one. */
export function lineOf(row: Record<string, unknown>): TaskLine | null {
  if (row.role !== "system" || typeof row.source !== "string") return null;
  const product = LINE_SOURCE.exec(row.source)?.[1] as
    | Extract<TaskLine, { kind: "fresh-start" }>["product"]
    | undefined;
  return product === undefined
    ? null
    : { kind: "fresh-start", product, at: Number(row.created_at) };
}

/** How many of something, by code: what came over, or what stayed behind and why. */
export type Counts = Record<string, number>;

export interface ImportedBot {
  /** The bot's source id. */
  source: string;
  /** The bot here, once it is made or found. */
  botId: string | null;
  /** True when this run made the bot (its own `import.bot`); absent when it filled one already here. */
  made?: true;
  /**
   * For a bot already here, each task this run made for it, by id, with the last ordinal the run
   * wrote in it and how it looked when made (`taskLook`). Absent on a run recorded before this
   * was kept.
   */
  added?: Record<string, { ordinal: number; look: string }>;
  came: Counts;
  left: Counts;
  /**
   * What stayed behind, item by item: the code it is counted under in `left`, where it was (a path
   * under the home, a path elsewhere, or a name) and how many it counts for when more than one.
   * At most `LEFT_ITEMS_MAX` across a run; absent on a run recorded before this was kept.
   */
  items?: LeftItem[];
  /** Why no bot was made for it, for the person: they can choose again for this one alone. */
  refused?: string;
}

/** An import that copied files into a bot; one still running has no end yet. */
export interface BroughtFiles {
  product: Product;
  from: number;
  to: number;
}

/** The import a file of the bot last written at `at` came with; undefined for any other time. */
export const broughtAt = (imports: readonly BroughtFiles[], at: number): BroughtFiles | undefined =>
  imports.find(({ from, to }) => from <= at && at <= to);

export type LeftItem = { code: string; where: string; count?: number };

const IMPORT_ID_PREFIX = `${REPORT_ID_PREFIX}import:`;

/** The id of a commit of an import's own work: what it did is found in the log by it. */
export const importCommandId = (importId: string, key: string): string =>
  `${IMPORT_ID_PREFIX}${importId}:${key}`;

/** Whether a commit is one of an import's own work, by its command's id. */
export const isOfImport = (commandId: string): boolean => commandId.startsWith(IMPORT_ID_PREFIX);

/** The key of the receipt Undo checks, even after the import's events have gone. */
export const importBotKey = (source: string): string => `bot:${hashText(source)}`;

/**
 * An import as recorded. Of `bots`, the first `progress.bots.done` are finished. Once it ended
 * without being done, one after those with a `botId` may be missing something, and one with none
 * was not brought over.
 */
export interface ImportRow {
  id: string;
  home: string;
  product: Product;
  startedAt: number;
  endedAt: number | null;
  status: ImportStatus;
  stopRequested: boolean;
  /** Why the whole import failed, as a code. */
  failure: string | null;
  progress: ImportProgress;
  routineWarning?: RoutineWarning;
  bots: ImportedBot[];
}

/** One thing a chat's page brings: a message, a tool call, or a call's result. */
export type ChatEntry =
  | {
      type: "message";
      source: string;
      role: "person" | "bot";
      text: string;
      at: number;
      /** Who wrote a message in the person's place, where it is told (`moved-writer.ts`). */
      by?: unknown;
      /** On the first reply of a moved chat with no person messages, when account reads must ask. */
      readUnproven?: true;
    }
  | {
      type: "call";
      id: string;
      title: string;
      at: number;
      /** The other program's own id of the step, where `id` is another (`steps.ts`). */
      given?: string;
    }
  | {
      type: "result";
      id: string;
      title: string;
      text: string;
      failed: boolean;
      at: number;
      given?: string;
    };

type StepEntry = Exclude<ChatEntry, { type: "message" }>;
type ResultEntry = Extract<ChatEntry, { type: "result" }>;

/** A step in the record: its place in its turn, and whether it has its result. */
export interface KeptStep {
  turn: string;
  id: string;
  ordinal: number;
  done: boolean;
  title: string;
}

/** A turn of a task. */
export interface KeptTurn {
  id: string;
  /** Whether it is the first of a message the person wrote and an import brought over. */
  asked: boolean;
  /** Whether a message sent here began it, rather than one brought over. */
  own: boolean;
  /** Whether no message there began it: released versions added such turns, also for copies. */
  unbegun: boolean;
}

export interface ImportView {
  importRow(id: string): ImportRow | undefined;
  runningImport(): ImportRow | undefined;
  /** What the running import of a process that ended had brought over, read back from its commits. */
  importLeftBy(row: ImportRow): Pick<ImportRow, "progress" | "bots">;
  /** Of this preview page's bots already here, which the last import to touch them didn't finish. */
  unfinishedBots(product: Product, ids: readonly string[]): Set<string>;
  /**
   * The bot brought over from `source` while it holds it: a removed bot's source is free once its
   * bot work has settled, so a bot still being removed or put back holds it.
   */
  botOfSource(source: string): string | undefined;
  /** Whether any bot, a removed one too, has a source that starts so. */
  hasSourceOf(start: string): boolean;
  /** A bot here, not removed, whose source ends so. */
  botWithSourceEnd(end: string): string | undefined;
  /** The task brought over from `source`, while its bot holds its source. */
  taskOfSource(source: string): string | undefined;
  /** Whether the task is an imported chat's own, rather than one a person talks in that holds one. */
  isImportedTask(taskId: string): boolean;
  /** Whether the task holds an imported message after its last line, or imported messages and no line. */
  needsLine(taskId: string): boolean;
  /** When an import last wrote messages into the task. */
  broughtAt(taskId: string): number | undefined;
  /** Each file and skill brought into the bot, by name, with its hash as copied. */
  importedFiles(botId: string): Record<string, string>;
  /** Each import that copied files into the bot there is now: from what, and the time it ran. */
  broughtFiles(botId: string): BroughtFiles[];
  /** Whether the person is known to have written any of what was brought over into the task. */
  persons(taskId: string): boolean;
  /** Whether the person or the bot said anything in the task here, sent or still waiting. */
  saidHere(taskId: string): boolean;
  /** The same, after the last message an import wrote there. */
  saidSince(taskId: string): boolean;
  /** Whether the task holds a message no import wrote, or any but a line past `ordinal`. */
  writtenSince(taskId: string, ordinal: number): boolean;
  /**
   * What a person changes of a task besides its messages, as one text: its title and the title's
   * source, pin, archive, model, effort, speed and files, sent or not. Whether it was read is not.
   */
  taskLook(taskId: string): string | undefined;
  /** How a task an import makes under `title` looks when made. */
  madeLook(title: string): string;
  /** Previous imports used a chat key or session id followed by a line or row number. */
  oldChatMessages(
    taskId: string,
    visit: (source: string, role: string, text: string, at: number) => void,
  ): void;
  /** Each of `sources` the task already has, with the turn its message belongs to or starts. */
  knownMessages(taskId: string, sources: readonly string[]): Map<string, string | undefined>;
  lastOrdinal(taskId: string): number;
  /** The ordinal of the last message an import wrote in the task. */
  lastImported(taskId: string): number;
  firstTurn(taskId: string): string | undefined;
  /** The message the turn belongs to, or with none there, the first that belongs to the turn. */
  messageOf(turnId: string): string | undefined;
  /** The task's turns, in order. */
  turnsOf(taskId: string): KeptTurn[];
  /** The steps of the turns, in the order the turns are given. */
  stepsIn(turnIds: readonly string[]): KeptStep[];
  /** The work item `id` of the turn, whether it has its result, and that as JSON. */
  itemOf(turnId: string, id: string): { done: boolean; detail: string } | undefined;
}

type Row = Record<string, unknown>;

const EMPTY_PROGRESS: ImportProgress = {
  bots: { done: 0, total: 0 },
  chats: { done: 0, total: 0 },
  messages: { done: 0 },
};

const toImport = (row: Row): ImportRow => {
  const counts = JSON.parse(String(row.counts_json)) as Partial<ImportRow>;
  return {
    id: String(row.id),
    home: String(row.home),
    product: String(row.product) as Product,
    startedAt: Number(row.started_at),
    endedAt: row.ended_at === null ? null : Number(row.ended_at),
    status: String(row.status) as ImportStatus,
    stopRequested: row.stop_requested === 1,
    failure: row.failure === null ? null : String(row.failure),
    progress: counts.progress ?? EMPTY_PROGRESS,
    bots: counts.bots ?? [],
    ...(counts.routineWarning && { routineWarning: counts.routineWarning }),
  };
};

const RUNNING = "SELECT * FROM imports WHERE status = 'running' ORDER BY rowid LIMIT 1";

/** Whether the row of `bots` holds its source: it is not removed, or its bot work is waiting. */
const HOLDS_SOURCE = `(bots.status <> 'removed' OR ${botWorkWaitingSql("bots.id")})`;

/** How a task looks (`taskLook`), of these values and the files `which` selects. */
const lookOf = (values: string, which: string): string =>
  `json_array(${values},
     (SELECT json_group_array(id) FROM (SELECT id FROM files WHERE ${which} ORDER BY id)))`;

/**
 * What the commits of the running import `row` say it brought over. A bot it finished is as its
 * `import.landed` has it; an import begun by an engine that kept none has those its last counts
 * give. Any other bot it wrote for has what was committed of it, with the reasons its last counts
 * give; the files copied into it are not counted, as the log doesn't say which were new.
 */
function leftBy(
  db: DatabaseSync,
  view: ImportView,
  row: ImportRow,
): Pick<ImportRow, "progress" | "bots"> {
  const from = importCommandId(row.id, "");
  // Every id that starts with `from`: ";" comes right after ":".
  const until = `${from.slice(0, -1)};`;
  const mine = "command_id >= ? AND command_id < ?";
  const landings = db
    .prepare(
      `SELECT sequence, payload_json FROM events
       WHERE ${mine} AND kind = 'import.landed' ORDER BY sequence`,
    )
    .all(from, until);
  const saved = row.bots.slice(0, row.progress.bots.done);
  const landed =
    landings.length >= saved.length
      ? landings.map((each) => (JSON.parse(String(each.payload_json)) as { bot: ImportedBot }).bot)
      : saved;
  const finished = new Set(landed.map((bot) => bot.source));

  const parts = new Map<string, ImportedBot>();
  const partOf = (botId: string): ImportedBot | undefined => {
    const bot = db.prepare("SELECT source, status FROM bots WHERE id = ?").get(botId);
    if (bot?.source == null || finished.has(String(bot.source))) return undefined;
    let part = parts.get(botId);
    if (part === undefined) {
      const source = String(bot.source);
      const { left = {}, items } = row.bots.find((each) => each.source === source) ?? {};
      const here = bot.status === "removed" ? null : botId;
      part = { source, botId: here, came: {}, left, ...(items && { items }) };
      parts.set(botId, part);
    }
    return part;
  };
  const count = (counts: Counts, code: string, by: number) => {
    if (by > 0) counts[code] = (counts[code] ?? 0) + by;
  };
  const events = db
    .prepare(
      `SELECT kind, task_id, CASE kind WHEN 'import.messages' THEN '{}' ELSE payload_json END AS payload,
         json_array_length(payload_json, '$.messages') AS messages,
         json_array_length(payload_json, '$.items') AS items,
         (SELECT bot_id FROM tasks WHERE id = task_id) AS bot_id
       FROM events WHERE ${mine} AND sequence > ? ORDER BY sequence`,
    )
    .iterate(from, until, Number(landings.at(-1)?.sequence ?? 0));
  const titles = new Map<string, string>();
  for (const event of events) {
    const payload = JSON.parse(String(event.payload)) as Payload;
    const taskId = String(event.task_id);
    const checkIn = payload.checkIn as { botId: string } | undefined;
    const part = partOf(String(event.bot_id ?? payload.botId ?? checkIn?.botId));
    if (part === undefined) continue;
    switch (event.kind) {
      case "import.bot":
        part.made = true;
        break;
      case "import.files": {
        const names = Object.keys(payload.files as Record<string, string>);
        count(part.came, "skills", names.filter((name) => name.startsWith("skills/")).length);
        break;
      }
      case "checkin.created":
        count(part.came, "schedules", 1);
        break;
      case "task.created":
        titles.set(taskId, String(payload.title));
        break;
      case "import.main":
      case "import.task":
        count(part.came, "chats", 1);
        // Undo of a chat made for a bot already here, as `copyChat` keeps it.
        if (event.kind === "import.task" && part.made !== true)
          (part.added ??= {})[taskId] = {
            ordinal: view.lastImported(taskId),
            look: view.madeLook(titles.get(taskId) ?? ""),
          };
        break;
      case "import.messages":
        count(part.came, "messages", Number(event.messages ?? 0));
        count(part.came, "workItems", Number(event.items ?? 0));
    }
  }

  const under = [...parts.values()];
  const known = new Set([...finished, ...under.map((bot) => bot.source)]);
  const chosen = db
    .prepare(
      `SELECT json_extract(payload_json, '$.bots') AS bots FROM effects
       WHERE kind = 'import.run' AND status IN ('pending', 'running')
         AND json_extract(payload_json, '$.importId') = ?`,
    )
    .get(row.id)?.bots;
  const sources = chosen == null ? [] : (JSON.parse(String(chosen)) as string[]);
  const bots = [...landed, ...under, ...notReached(sources, known)];
  const { chats, messages } = row.progress;
  const came = (code: string) => bots.reduce((total, bot) => total + (bot.came[code] ?? 0), 0);
  const copied = Math.max(chats.done, came("chats"));
  return {
    bots,
    progress: {
      bots: { done: landed.length, total: bots.length },
      chats: { done: copied, total: Math.max(chats.total, copied) },
      messages: { done: Math.max(messages.done, came("messages")) },
    },
  };
}

/** The bots chosen for an import that ended before it began them: `sources` but for the `known`. */
export const notReached = (sources: readonly string[], known: ReadonlySet<string>): ImportedBot[] =>
  sources
    .filter((source) => !known.has(source))
    .map((source) => ({ source, botId: null, came: {}, left: {} }));

export function importView(db: DatabaseSync): ImportView {
  const one = (sql: string, ...values: (string | number)[]): Row | undefined =>
    db.prepare(sql).get(...values);
  const view: ImportView = {
    importRow(id) {
      const row = one("SELECT * FROM imports WHERE id = ?", id);
      return row === undefined ? undefined : toImport(row);
    },
    runningImport() {
      const row = one(RUNNING);
      return row === undefined ? undefined : toImport(row);
    },
    importLeftBy(row) {
      try {
        return leftBy(db, view, row);
      } catch (error) {
        // Both SQLite and JSON.parse read the history. If an entry is broken, keep the
        // last saved report intact, including exactly which chats Undo may remove.
        if (
          error instanceof SyntaxError ||
          error instanceof TypeError ||
          (error instanceof Error && error.message === "malformed JSON")
        )
          return { progress: row.progress, bots: row.bots };
        throw error;
      }
    },
    unfinishedBots(product, ids) {
      const waiting = new Set(ids);
      const unfinished = new Set<string>();
      if (!waiting.size) return unfinished;
      const rows = db.prepare("SELECT * FROM imports WHERE product = ? ORDER BY rowid DESC");
      for (const row of rows.iterate(product)) {
        const { status, progress, bots } = toImport(row);
        bots.forEach(({ botId }, at) => {
          // Neither an unstarted bot nor a previous holder of its source counts.
          if (botId === null || !waiting.delete(botId)) return;
          if (status !== "done" && at >= progress.bots.done) unfinished.add(botId);
        });
        if (!waiting.size) break;
      }
      return unfinished;
    },
    botOfSource: (source) =>
      one(`SELECT id FROM bots WHERE source = ? AND ${HOLDS_SOURCE}`, source)?.id as string,
    hasSourceOf: (start) =>
      one("SELECT 1 FROM bots WHERE substr(source, 1, ?) = ?", start.length, start) !== undefined,
    botWithSourceEnd: (end) =>
      one(
        "SELECT id FROM bots WHERE status <> 'removed' AND substr(source, ?) = ?",
        -end.length,
        end,
      )?.id as string | undefined,
    taskOfSource: (source) =>
      one(
        `SELECT tasks.id FROM tasks JOIN bots ON bots.id = tasks.bot_id
         WHERE tasks.source = ? AND ${HOLDS_SOURCE}`,
        source,
      )?.id as string,
    isImportedTask: (taskId) =>
      one("SELECT imported FROM tasks WHERE id = ?", taskId)?.imported === 1,
    needsLine: (taskId) =>
      one(
        `SELECT COALESCE(MAX(CASE WHEN source NOT LIKE 'import-line:%' THEN ordinal END), 0) >
           COALESCE(MAX(CASE WHEN source LIKE 'import-line:%' THEN ordinal END), 0) AS needs
         FROM messages WHERE task_id = ? AND source IS NOT NULL`,
        taskId,
      )?.needs === 1,
    broughtAt: (taskId) =>
      (one(
        "SELECT MAX(occurred_at) AS at FROM events WHERE task_id = ? AND kind = 'import.messages'",
        taskId,
      )?.at ?? undefined) as number | undefined,
    persons: (taskId) => personsIn(db, taskId),
    saidHere: (taskId) =>
      one(
        "SELECT 1 FROM messages WHERE task_id = ? AND source IS NULL AND role <> 'system' LIMIT 1",
        taskId,
      ) !== undefined,
    saidSince: (taskId) =>
      one(
        `SELECT 1 FROM messages WHERE task_id = ?1 AND source IS NULL AND role <> 'system'
           AND ordinal > (SELECT COALESCE(MAX(ordinal), 0) FROM messages
             WHERE task_id = ?1 AND source IS NOT NULL) LIMIT 1`,
        taskId,
      ) !== undefined,
    writtenSince: (taskId, ordinal) =>
      one(
        `SELECT 1 FROM messages WHERE task_id = ? AND (source IS NULL
           OR (ordinal > ? AND source NOT LIKE 'import-line:%')) LIMIT 1`,
        taskId,
        ordinal,
      ) !== undefined,
    taskLook: (taskId) =>
      one(
        `SELECT ${lookOf(
          "title, title_source, pinned, archived_at, model, effort, fast",
          "task_id = ?",
        )} AS look FROM tasks WHERE id = ?`,
        taskId,
        taskId,
      )?.look as string | undefined,
    madeLook: (title) =>
      one(
        `SELECT ${lookOf("?1, iif(?1 = '', NULL, 'person'), 0, NULL, NULL, NULL, NULL", "0")} AS look`,
        title,
      )?.look as string,
    importedFiles(botId) {
      const rows = db.prepare("SELECT name, hash FROM imported_files WHERE bot_id = ?").all(botId);
      return Object.fromEntries(rows.map((row) => [String(row.name), String(row.hash)]));
    },
    broughtFiles(botId) {
      // A bot deleted before can have had this one's id: its imports ended before this one was made.
      const rows = db
        .prepare(
          `SELECT product, started_at, ended_at FROM imports, json_each(counts_json, '$.bots') AS bot
           WHERE json_extract(bot.value, '$.botId') = ?1
             AND (json_extract(bot.value, '$.came.files') > 0
               OR json_extract(bot.value, '$.came.filesUpdated') > 0)
             AND (ended_at IS NULL OR ended_at >= (SELECT created_at FROM bots WHERE id = ?1))
           ORDER BY started_at`,
        )
        .all(botId);
      return rows.map((row) => ({
        product: String(row.product) as Product,
        from: Number(row.started_at),
        to: row.ended_at === null ? Number.MAX_SAFE_INTEGER : Number(row.ended_at),
      }));
    },
    oldChatMessages(taskId, visit) {
      const rows = db.prepare(
        "SELECT source, role, text, created_at FROM messages WHERE task_id = ? AND source GLOB '*:[0-9]*' ORDER BY ordinal DESC",
      );
      for (const row of rows.iterate(taskId)) {
        visit(String(row.source), String(row.role), String(row.text), Number(row.created_at));
      }
    },
    knownMessages(taskId, sources) {
      const known = new Map<string, string | undefined>();
      const find = db.prepare("SELECT id, turn_id FROM messages WHERE task_id = ? AND source = ?");
      let first: Map<string, string> | undefined;
      for (const source of sources) {
        const row = find.get(taskId, source);
        if (row === undefined) continue;
        // The turns of the task are read once, not for each message.
        first ??= new Map(
          db
            .prepare(
              "SELECT message_id, id, MIN(rowid) FROM turns WHERE task_id = ? GROUP BY message_id",
            )
            .all(taskId)
            .map((turn) => [String(turn.message_id), String(turn.id)]),
        );
        known.set(source, row.turn_id === null ? first.get(String(row.id)) : String(row.turn_id));
      }
      return known;
    },
    lastOrdinal: (taskId) =>
      Number(one("SELECT MAX(ordinal) AS last FROM messages WHERE task_id = ?", taskId)?.last ?? 0),
    lastImported: (taskId) =>
      Number(
        one(
          "SELECT MAX(ordinal) AS last FROM messages WHERE task_id = ? AND source IS NOT NULL",
          taskId,
        )?.last ?? 0,
      ),
    firstTurn: (taskId) =>
      one("SELECT id FROM turns WHERE task_id = ? ORDER BY rowid LIMIT 1", taskId)?.id as string,
    messageOf(turnId) {
      const row =
        one(
          "SELECT id FROM messages WHERE id = (SELECT message_id FROM turns WHERE id = ?)",
          turnId,
        ) ?? one("SELECT id FROM messages WHERE turn_id = ? ORDER BY ordinal LIMIT 1", turnId);
      return row?.id as string | undefined;
    },
    turnsOf(taskId) {
      const rows = db
        .prepare(
          `SELECT turns.id, turns.message_id, messages.role, messages.source, messages.id AS there
             FROM turns LEFT JOIN messages ON messages.id = turns.message_id
             WHERE turns.task_id = ? ORDER BY turns.rowid`,
        )
        .all(taskId);
      const begun = new Set<unknown>();
      return rows.map((row) => {
        const brought = row.there !== null && row.source !== null;
        const asked = brought && row.role === "person" && !begun.has(row.message_id);
        begun.add(row.message_id);
        const own = row.there !== null && !brought;
        return { id: String(row.id), asked, own, unbegun: row.there === null };
      });
    },
    stepsIn(turnIds) {
      const rows = db
        .prepare(
          `SELECT items.turn_id, items.id, items.ordinal, items.title,
             items.detail_json <> 'null' AS done
           FROM json_each(?) AS wanted CROSS JOIN items ON items.turn_id = wanted.value
           ORDER BY wanted.key, items.ordinal`,
        )
        .all(JSON.stringify(turnIds));
      return rows.map((row) => ({
        turn: String(row.turn_id),
        id: String(row.id),
        ordinal: Number(row.ordinal),
        done: row.done === 1,
        title: String(row.title),
      }));
    },
    itemOf(turnId, id) {
      const row = one("SELECT detail_json FROM items WHERE turn_id = ? AND id = ?", turnId, id);
      const detail = String(row?.detail_json);
      return row === undefined ? undefined : { done: detail !== "null", detail };
    },
  };
  return view;
}

/** Only one import runs at a time, so the newest ended row is the last to finish. */
export function shellImport(db: DatabaseSync): {
  import?: ShellImport;
  lastEndedImportId?: string;
} {
  const last = db
    .prepare("SELECT id FROM imports WHERE status != 'running' ORDER BY rowid DESC LIMIT 1")
    .get();
  const ended = last === undefined ? {} : { lastEndedImportId: String(last.id) };
  const row = db.prepare(RUNNING).get();
  if (row === undefined) return ended;
  const { id, product, progress } = toImport(row);
  return { ...ended, import: { id, product, ...progress } };
}

const NOTHING: Decision = { events: [], effects: [] };

const isText = (value: unknown, max = MAX_SOURCE_CHARS): value is string =>
  typeof value === "string" && value !== "" && value.length <= max;

/**
 * `import.start`'s `pictures`: for some of `bots`, the picture the list showed, as base64 of a
 * PNG, JPEG or WebP file; each checked whole, as a new bot's picture is.
 */
function isListedPictures(value: unknown, bots: readonly unknown[]): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([source, bytes]) => {
    if (!bots.includes(source)) return false;
    try {
      checkPicture(pictureInput({ bytes }) as { bytes: Uint8Array });
      return true;
    } catch {
      return false;
    }
  });
}

const textOf = (payload: Payload, key: string): string => {
  const value = payload[key];
  if (typeof value !== "string") throw new Error(`The import command has no ${key}.`);
  return value;
};

/** A turn a page starts, by the index of the entry that starts it; never a turn id in the record. */
const NEW_TURN = "+";

/**
 * An entry not in the task yet, with its turn: one in the record, or `+<index>` for one the page
 * starts. `after`, for a step: the turn, there already, whose message a turn of steps alone that
 * it starts belongs to.
 */
export interface PlacedEntry {
  entry: ChatEntry;
  turn: string;
  after?: string;
}

/**
 * Where one page of a chat leaves off, for the next page of the same run: `open`, the turn this
 * run made that new entries still go in; `known`, the turn of the last entry already in the task.
 * The rest is for the run alone, never in the record: `asked`, the turn of the person's last
 * message when it was there already, or of the first message there after it; `at`, the place in
 * `known` of its last step read; `as`, the step in the record each one read since then is, by
 * their ids; `due`, those of them whose results weren't read yet; and `out`, the steps left out
 * since that message.
 */
export interface Carry {
  open?: string;
  known?: string;
  asked?: string;
  at?: number;
  as?: Record<string, string>;
  due?: Record<string, KeptStep>;
  out?: string[];
}

/** The entries of a page that are new, and what the page says of the others. */
export interface Placed {
  /** The new ones, in order. */
  placed: PlacedEntry[];
  end: Carry;
  /** Steps, by their index, that an earlier import left out: what came after them is there. */
  left: Set<number>;
  /**
   * Where the page's last steps begin, when they come right after something already there and
   * aren't: new when nothing after them in the chat is there, else left out by an earlier import.
   * They are in `placed`, as at the chat's end. The page's length when there are none.
   */
  held: number;
}

/**
 * The entries not in the task yet, in order, each with the turn it belongs to, and where the page
 * leaves off. New entries go only in turns this run makes: a person's message starts one, and so
 * does the first new entry after what is already there; a turn an earlier run made, or one the
 * person's own message started, is given nothing but the result of a step it has without one.
 *
 * A step is looked for by its id in all that came over between the person's message before it and
 * their next one, so an id used again after that is another step. Each one there is only one of the
 * chat's. One that isn't there goes where the chat goes on, unless something after it is there
 * already: there it would stand in the wrong place, so it stays out.
 */
export function newEntries(
  view: ImportView,
  taskId: string,
  entries: readonly ChatEntry[],
  carry: Carry = {},
): Placed {
  const sources = entries.flatMap((entry) => (entry.type === "message" ? [entry.source] : []));
  const there = view.knownMessages(taskId, sources);
  const placed: PlacedEntry[] = [];
  const left = new Set<number>();
  let { open: turn, known, asked, at = 0 } = carry;
  const as = new Map(Object.entries(carry.as ?? {}));
  const due = new Map(Object.entries(carry.due ?? {}));
  const out = new Set(carry.out);
  /** The steps there that one of the chat's is. */
  const taken = new Set(as.values());
  /** The turn of each step this page adds, and which of them have a result, since the person wrote. */
  const started = new Map<string, string>();
  const answered = new Set<string>();
  /** Steps not there, right after something that is. */
  let waiting: { entry: StepEntry; index: number }[] = [];
  const waits = new Set<string>();

  /** The task's turns by their ids, each with its place. Read once, when a step is looked for. */
  let turns: Map<string, KeptTurn & { place: number }> | undefined;
  let from: string | undefined;
  const read = new Set<string>();
  const steps = new Map<string, KeptStep[]>();
  /** The steps there under `id` since the person wrote. */
  const stepsOf = (id: string): KeptStep[] => {
    if (known === undefined) return [];
    const start = asked ?? known;
    if (from !== start || !read.has(known)) {
      from = start;
      turns ??= new Map(
        view.turnsOf(taskId).map((each, place) => [each.id, { ...each, place }] as const),
      );
      const all = [...turns.values()];
      const first = turns.get(start)?.place ?? all.length;
      const next = all.findIndex((each) => each.place > first && each.asked);
      const those = all.slice(first, next === -1 ? undefined : next);
      const last = turns.get(known);
      if (last !== undefined && !those.includes(last)) those.push(last);
      read.clear();
      read.add(known);
      for (const each of those) read.add(each.id);
      steps.clear();
      for (const step of view.stepsIn(those.filter(({ own }) => !own).map((each) => each.id))) {
        const same = steps.get(step.id);
        if (same === undefined) steps.set(step.id, [step]);
        else same.push(step);
      }
    }
    return steps.get(id) ?? [];
  };
  const keyOf = (step: KeptStep): string => `${step.turn}\n${step.id}`;
  const says = (step: KeptStep, { text }: ResultEntry): boolean =>
    step.done && view.itemOf(step.turn, step.id)?.detail === JSON.stringify(text);
  /** The step there that this one is. */
  const kept = (entry: StepEntry, index: number): KeptStep | undefined => {
    // A turn no message began may hold a step from before the person wrote, brought once more by a
    // released version: it is this one only with the same name and result.
    const isIt = (step: KeptStep): boolean => {
      if (taken.has(keyOf(step))) return false;
      if (turns?.get(step.turn)?.unbegun !== true) return true;
      if (step.title !== entry.title) return false;
      const result =
        entry.type === "result"
          ? entry
          : entries.find(
              (each, at): each is ResultEntry =>
                at > index && each.type === "result" && each.id === entry.id,
            );
      return !step.done || result === undefined || says(step, result);
    };
    const same = stepsOf(entry.id).filter(isIt);
    const found = (entry.type === "result" ? same.find((step) => step.done) : undefined) ?? same[0];
    if (found !== undefined || entry.given === undefined) return found;
    // Released versions kept the plain id for the first step of it in each turn: that is this one
    // when it comes after the last step read there.
    return stepsOf(entry.given).find(
      (step) => step.turn === known && step.ordinal > at && isIt(step),
    );
  };
  /** Whether a released version gave this result to a step there that it doesn't answer. */
  const isMisplaced = (entry: ResultEntry): boolean => {
    for (const [id, step] of due) {
      if (step.id === (entry.given ?? entry.id) && says(step, entry)) return due.delete(id);
    }
    return false;
  };
  const put = (entry: StepEntry, place: string) => {
    if (entry.type === "call" ? started.has(entry.id) : answered.has(entry.id)) return;
    const to = started.get(entry.id) ?? place;
    const item = to.startsWith(NEW_TURN) ? undefined : view.itemOf(to, entry.id);
    if (entry.type === "call" ? item !== undefined : item?.done === true) return;
    if (entry.type === "result") answered.add(entry.id);
    started.set(entry.id, to);
    placed.push({ entry, turn: to, ...(asked !== undefined && { after: asked }) });
  };
  const putWaiting = () => {
    for (const { entry, index } of waiting) put(entry, (turn ??= `${NEW_TURN}${index}`));
    waiting = [];
    waits.clear();
  };
  const leaveWaiting = () => {
    for (const { entry, index } of waiting) {
      left.add(index);
      out.add(entry.id);
    }
    waiting = [];
    waits.clear();
  };

  entries.forEach((entry, index) => {
    if (entry.type === "message") {
      const isThere = there.has(entry.source);
      if (isThere) leaveWaiting();
      else putWaiting();
      const person = entry.role === "person";
      if (person) for (const each of [started, answered, as, due, out, taken]) each.clear();
      if (isThere) {
        const was = known;
        known = there.get(entry.source) ?? known;
        if (known !== was) at = 0;
        asked = person ? known : (asked ?? known);
        turn = undefined;
        return;
      }
      if (person) {
        turn = `${NEW_TURN}${index}`;
        known = asked = undefined;
      } else turn ??= `${NEW_TURN}${index}`;
      placed.push({ entry, turn });
      return;
    }
    if (out.has(entry.id)) {
      left.add(index);
      return;
    }
    // Its result, or the step once more, as a moved chat can have it.
    const mine = entry.type === "result" ? due.get(entry.id) : undefined;
    if (mine === undefined && as.has(entry.id)) return;
    const isNew = started.has(entry.id) || waits.has(entry.id);
    const step = mine ?? (isNew ? undefined : kept(entry, index));
    if (
      step === undefined &&
      entry.type === "result" &&
      !started.has(entry.id) &&
      isMisplaced(entry)
    ) {
      leaveWaiting();
      return;
    }
    // One this run added on an earlier page is in the turn it goes on with.
    if (step === undefined || step.turn === turn) {
      if (turn === undefined && known !== undefined) {
        waiting.push({ entry, index });
        waits.add(entry.id);
      } else put(entry, (turn ??= `${NEW_TURN}${index}`));
      return;
    }
    if (entry.type === "result" && !step.done) {
      // Its step came over before it had one. Released versions brought it as a step of its own.
      const copy = stepsOf(entry.given ?? entry.id).find(
        (each) => !taken.has(keyOf(each)) && each.title === entry.title && says(each, entry),
      );
      if (copy !== undefined) taken.add(keyOf(copy));
      else placed.push({ entry: { ...entry, id: step.id }, turn: step.turn });
      as.set(entry.id, keyOf(copy ?? step));
      due.delete(entry.id);
      return;
    }
    // The result of a step already read says nothing of what comes after what.
    if (due.delete(entry.id)) return;
    if (entry.type === "call") due.set(entry.id, step);
    as.set(entry.id, keyOf(step));
    taken.add(keyOf(step));
    leaveWaiting();
    turn = undefined;
    at = step.turn === known ? Math.max(at, step.ordinal) : step.ordinal;
    known = step.turn;
  });
  const held = waiting[0]?.index ?? entries.length;
  putWaiting();
  return {
    placed,
    left,
    held,
    end: {
      ...(turn === undefined ? {} : { open: turn }),
      ...(known === undefined ? {} : { known }),
      ...(asked === undefined ? {} : { asked }),
      ...(at === 0 ? {} : { at }),
      ...(as.size === 0 ? {} : { as: Object.fromEntries(as) }),
      ...(due.size === 0 ? {} : { due: Object.fromEntries(due) }),
      ...(out.size === 0 ? {} : { out: [...out] }),
    },
  };
}

/** The wire's import commands. */
export const IMPORT_DECIDERS: Record<string, Decider> = {
  "import.start"(state, command, newId) {
    const { home, path, bots, agent, pictures } = command.payload;
    if (typeof home !== "string" || !HOME_ID.test(home)) return { refused: "No such home." };
    // A chosen folder is checked on the disk when the import runs, as a found home is looked for.
    if (path !== undefined && !isChosenPath(path)) return { refused: CHOSEN_REFUSED };
    if (
      !Array.isArray(bots) ||
      bots.length === 0 ||
      bots.length > MAX_IMPORT_BOTS ||
      !bots.every((bot) => isText(bot))
    ) {
      return { refused: "Choose the bots to bring over." };
    }
    const sources = new Set(bots);
    const bySource = agent !== null && typeof agent === "object" && !Array.isArray(agent);
    if (
      bySource &&
      (Object.keys(agent).length !== sources.size ||
        !bots.every((bot) => Object.hasOwn(agent, bot)))
    ) {
      return { refused: "Choose an agent for the bots." };
    }
    for (const each of bySource ? Object.values(agent) : [agent]) {
      const { agent: choice } = importChoice(each);
      if (!isOffered(choice))
        return { refused: isKnown(choice) ? NOT_OFFERED_LINE : "Choose an agent for the bots." };
    }
    if (pictures !== undefined && !isListedPictures(pictures, bots)) {
      return { refused: "A bot's picture isn't one." };
    }
    if (state.runningImport() !== undefined) return { refused: "An import is running." };
    // A bot already here keeps what it runs on: what its choice says is of nothing new.
    // A bot shown as already here was chosen only for updates. Keep that decision
    // even if another device removed it before the person pressed Bring over.
    const { existing = [] } = command.payload;
    if (
      !Array.isArray(existing) ||
      existing.length > MAX_IMPORT_BOTS ||
      existing.some((source) => !sources.has(source))
    ) {
      return { refused: "Choose the bots to bring over." };
    }
    const seen = new Set(existing);
    const here = [...sources].filter((source) => seen.has(source) || isHere(state, source));
    for (const source of sources) {
      if (here.includes(source)) continue;
      // OpenCode's name alone says nothing of the model: its default can be a free one nobody saw.
      if ((bySource ? (agent as Payload)[source] : agent) === "opencode")
        return { refused: NOT_REVIEWED };
    }
    const importId = newId();
    const product = home.slice(0, home.indexOf("-"));
    return {
      events: [{ kind: "import.started", payload: { importId, home, product } }],
      // It holds its home open and its place in the work: a restart stops it, and it is started again.
      effects: [
        {
          kind: "import.run",
          payload: {
            importId,
            home,
            ...(path === undefined ? {} : { path }),
            bots: [...sources],
            agent,
            ...(here.length > 0 && { here }),
            ...(pictures === undefined ? {} : { pictures }),
          },
          diesWithAgent: true,
        },
      ],
      made: [importId],
    };
  },

  "import.stop"(state, command) {
    const { importId } = command.payload;
    const row = typeof importId === "string" ? state.importRow(importId) : undefined;
    if (row?.status !== "running") return { refused: "That import is not running." };
    if (row.stopRequested) return NOTHING;
    return { events: [{ kind: "import.stopping", payload: { importId } }], effects: [] };
  },

  /** A later bot can have both the same id and the same source, even in the same clock tick. */
  "import.undo.bot"(state, command) {
    const { importId, botId } = command.payload;
    const run = typeof importId === "string" ? state.importRow(importId) : undefined;
    if (run === undefined) return { refused: "No such import." };
    if (run.status === "running") return { refused: "That import is still running." };
    const made = run.bots.find((bot) => bot.made && bot.botId === botId);
    if (typeof botId !== "string" || made === undefined)
      return { refused: "That import made no such bot." };
    const bot = state.bot(botId);
    if (bot === undefined || bot.status === "removed") return NOTHING;
    const receipt = state.receipt(importCommandId(run.id, importBotKey(made.source)));
    if (
      receipt?.kind !== "import.bot" ||
      receipt.status !== "accepted" ||
      receipt.made[0] !== botId
    )
      return { refused: "That import made no such bot." };
    if (bot.createdAt !== receipt.acceptedAt || bot.botSequence > receipt.resultSequence)
      return NOTHING;
    if (state.botOfSource(made.source) !== botId)
      return { refused: "That bot no longer belongs to this import." };
    if (state.botTurnRunning(botId)) return { refused: WORKING };
    return removal(bot, command.at, { removalSequence: bot.botSequence });
  },

  /**
   * Undo of one task an ended import made for a bot already here: deleted as `task.delete` deletes
   * it, unless its bot is at work, anything was written in it after the import (`writtenSince`),
   * or it no longer looks as it did when made (`taskLook`). Each is checked in the deleting commit.
   */
  "import.undo.task"(state, command, newId) {
    const { importId, taskId } = command.payload;
    const row = typeof importId === "string" ? state.importRow(importId) : undefined;
    if (row === undefined) return { refused: "No such import." };
    if (row.status === "running") return { refused: "That import is still running." };
    if (typeof taskId !== "string") return { refused: NO_SUCH_TASK };
    const bot = row.bots.find((each) => Object.hasOwn(each.added ?? {}, taskId));
    const was = bot?.added?.[taskId];
    if (was === undefined) return { refused: "That import added no such task." };
    const task = state.task(taskId);
    if (task === undefined) return { refused: NO_SUCH_TASK };
    if (task.botId !== bot?.botId) return { refused: "That import added no such task." };
    if (state.botTurnRunning(task.botId)) return { refused: WORKING };
    if (state.writtenSince(task.id, was.ordinal)) return { refused: CHAT_WRITTEN_IN };
    if (state.taskLook(task.id) !== was.look) return { refused: CHAT_CHANGED };
    const payload = { taskId: task.id };
    return (TASK_DECIDERS["task.delete"] as Decider)(state, { ...command, payload }, newId);
  },
};

/** The import's own commands, never on the wire. */
export const IMPORT_WORK_DECIDERS: Record<string, Decider> = {
  /** Makes the bot through `bot.create`, once a source: a bot made before is given back. */
  "import.bot"(state, command, newId) {
    const source = textOf(command.payload, "source");
    const found = state.botOfSource(source);
    // A bot a newer build brought over on an agent this one doesn't offer takes nothing more.
    if (found !== undefined && !isOffered(state.bot(found)?.agent)) {
      return { refused: NOT_OFFERED_LINE };
    }
    if (found !== undefined) return { ...NOTHING, made: [found] };
    const { name, label, picture, product } = command.payload as {
      name: string;
      label?: string;
      picture?: unknown;
      /** Where an import brings it from; a moved bot has none, and keeps its label. */
      product?: Product;
    };
    // It was here as the import started, so nobody chose what a new one would run on.
    if (command.payload.wasHere === true) return { refused: REMOVED_SINCE };
    const { agent, reviewed } = importChoice(command.payload.agent);
    if (agent === "opencode" && reviewed === undefined && command.kind === "import.bot")
      return { refused: NOT_REVIEWED };
    // A bot brought over works as it did, without asking first; a moved one comes with its own.
    const payload = {
      name,
      label:
        (product === undefined ? undefined : labelBesideNamesake(state, product, name, label)) ??
        label ??
        null,
      job: "",
      agent,
      ...(reviewed && {
        ...{ subscription: reviewed.subscription, model: reviewed.model, effort: reviewed.effort },
      }),
      picture: picture ?? null,
      permissions: command.payload.permissions ?? reviewed?.permissions ?? "full",
    };
    // A bot comes in with its name, even one another bot has: its label tells them apart.
    const decided = createBot(state, { ...command, payload }, newId, true);
    if ("refused" in decided) return decided;
    const botId = decided.made?.[0] as string;
    const linked: NewEvent = { kind: "import.bot", payload: { botId, source } };
    return { ...decided, events: [...decided.events, linked] };
  },

  "import.files"(state, command) {
    const botId = textOf(command.payload, "botId");
    if (state.bot(botId) === undefined) return { refused: "That bot does not exist." };
    if (!isOffered(state.bot(botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    return { events: [{ kind: "import.files", payload: command.payload }], effects: [] };
  },

  /**
   * A finished task for one chat, once a source. The bot's main chat (`main`) is written into its
   * main task instead while that is still empty: it stays the bot's live conversation.
   */
  "import.task"(state, command, newId) {
    const source = textOf(command.payload, "source");
    const found = state.taskOfSource(source);
    const botId = textOf(command.payload, "botId");
    // A task brought over before is given back only when it is this bot's, and its bot can run here.
    if (found !== undefined) {
      const of = state.task(found)?.botId;
      if (of === undefined || !isOffered(state.bot(of)?.agent))
        return { refused: NOT_OFFERED_LINE };
      if (of !== botId)
        return { refused: "This chat was already brought over to a different bot." };
      return { ...NOTHING, made: [found] };
    }
    if (state.bot(botId)?.status !== "ready") return { refused: "That bot is not ready." };
    if (!isOffered(state.bot(botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    const main = command.payload.main === true ? state.mainTask(botId) : undefined;
    if (main !== undefined && state.messages(main.id).length === 0) {
      const claimed: NewEvent = { kind: "import.main", taskId: main.id, payload: { source } };
      // The move fills an existing main chat. Someone here may already have named it.
      const title = command.payload.title;
      const events = [claimed];
      if (command.payload.moving === true && !main.title && typeof title === "string" && title)
        events.push({ kind: "task.titled", taskId: main.id, payload: { title, source: "person" } });
      return { events, effects: [], made: [main.id] };
    }
    const taskId = newId();
    const { title, createdAt } = command.payload;
    return {
      events: [
        { kind: "task.created", taskId, payload: { botId, title } },
        { kind: "import.task", taskId, payload: { source, createdAt } },
      ],
      effects: [],
    };
  },

  /**
   * A page of a chat: each person's message starts a finished turn, and the bot's messages and
   * work items after it belong to that turn, as in a turn the engine ran. What the task already
   * has is left out, so a page written again adds nothing.
   */
  "import.messages"(state, command, newId) {
    const taskId = textOf(command.payload, "taskId");
    const task = state.task(taskId);
    if (task === undefined) return { refused: "That task does not exist." };
    // Into a task whose bot a newer build made on an agent this one doesn't offer: nothing.
    if (!isOffered(state.bot(task.botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    const carry = (command.payload.carry ?? {}) as Carry;
    // A moved chat's: the computer it is from, and whether others than its owner wrote in it.
    const from = command.payload.from as { computer?: string; others: boolean } | undefined;
    const shared = state.severalPeople();
    const { placed, end } = newEntries(
      state,
      taskId,
      command.payload.entries as ChatEntry[],
      carry,
    );
    if (placed.length === 0) return NOTHING;
    const turns: Payload[] = [];
    const messages: Payload[] = [];
    const items: Payload[] = [];
    const results: Payload[] = [];
    let ordinal = state.lastOrdinal(taskId);
    /** The turns this page starts, by their place's name. */
    const started = new Map<string, string>();
    /** The turns, by their place's name, that a reply belongs to, here or on the next page. */
    const replied = new Set(
      placed.flatMap(({ entry, turn }) => (entry.type === "message" ? [turn] : [])),
    );
    if (command.payload.replyComes === true && end.open !== undefined) replied.add(end.open);
    /** The calls of this page, by turn and id. */
    const called = new Set<string>();
    const turnOf = (place: string, at: number, messageId = newId()): string => {
      if (!place.startsWith(NEW_TURN)) return place;
      let id = started.get(place);
      if (id === undefined) {
        id = newId();
        started.set(place, id);
        turns.push({ id, messageId, at });
      }
      return id;
    };
    for (const { entry, turn: place, after } of placed) {
      if (entry.type === "message") {
        const id = newId();
        const person = entry.role === "person";
        const turn = turnOf(place, entry.at, id);
        const { source, role, text, at } = entry;
        const status = person ? "sent" : "whole";
        const by = entry.by as Writer | undefined;
        // With several people here, nobody is known to be the owner of another product's home.
        const told = from !== undefined || (by !== undefined && !(shared && by.who === "owner"));
        messages.push({
          id,
          source,
          role,
          text,
          at,
          status,
          ordinal: ++ordinal,
          turnId: person ? null : turn,
          ...(told && person && { writer: landedWriter(entry.by, from?.computer, shared) }),
        });
        continue;
      }
      // A page of the chat holds the turns of its messages, so one of steps alone needs one of them.
      // One with a reply is on that reply's page, and stands there, not at a question long before.
      const quiet = after !== undefined && !replied.has(place);
      const turnId = turnOf(place, entry.at, quiet ? state.messageOf(after) : undefined);
      const key = `${turnId}\n${entry.id}`;
      const item = { turnId, id: entry.id, title: entry.title, at: entry.at };
      if (entry.type === "call") {
        called.add(key);
        items.push(item);
        continue;
      }
      const status = entry.failed ? "failed" : "completed";
      // A result whose call is not in its turn comes over as a call of its own.
      if (!called.has(key) && state.itemOf(turnId, entry.id) === undefined) {
        called.add(key);
        items.push(item);
      }
      results.push({ turnId, id: entry.id, text: entry.text, status, at: entry.at });
    }
    // Where the next page goes on from, with the turn this page started as its id.
    const open = end.open?.startsWith(NEW_TURN) ? started.get(end.open) : end.open;
    const next: Carry = {
      ...(open === undefined ? {} : { open }),
      ...(end.known === undefined ? {} : { known: end.known }),
    };
    const others = from?.others === true && { others: true };
    const first = placed[0]!.entry;
    const unproven = from &&
      first.type === "message" &&
      first.readUnproven === true && { readUnproven: true };
    const payload = { turns, messages, items, results, carry: next, ...others, ...unproven };
    const events: NewEvent[] = [{ kind: "import.messages", taskId, payload }];
    // The page that ends a chat carries its line, in the same commit.
    const ends = command.payload.line as LineFor | undefined;
    if (ends !== undefined && wantsLine(state, taskId, ends, messages.length > 0)) {
      const own = messages.some(({ writer }) => writer && ownersOwn(writer as KeptWriter));
      events.push(lineEvent(state, taskId, ends, ordinal + 1, command.at, newId(), own));
    }
    return { events, effects: [] };
  },

  /**
   * After a chat was read to its end into its task, when its last page had nothing new: the line,
   * if the task holds an imported message after its last line.
   */
  "import.line"(state, command, newId) {
    const taskId = textOf(command.payload, "taskId");
    const given = {
      importId: textOf(command.payload, "importId"),
      product: textOf(command.payload, "product"),
    };
    const task = state.task(taskId);
    if (task === undefined) return { refused: "That task does not exist." };
    if (!isOffered(state.bot(task.botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    if (!wantsLine(state, taskId, given, false)) return NOTHING;
    const event = lineEvent(
      state,
      taskId,
      given,
      state.lastOrdinal(taskId) + 1,
      // A chat an engine brought over before its own task had a line: when it came, not now.
      (state.isImportedTask(taskId) ? state.broughtAt(taskId) : undefined) ?? command.at,
      newId(),
    );
    return { events: [event], effects: [] };
  },

  "import.progress"(state, command) {
    const importId = textOf(command.payload, "importId");
    if (state.importRow(importId)?.status !== "running") return NOTHING;
    return { events: [{ kind: "import.counted", payload: command.payload }], effects: [] };
  },

  /** A bot the import finished, kept as it landed: the start after a restart reads it back. */
  "import.land"(state, command) {
    const importId = textOf(command.payload, "importId");
    if (state.importRow(importId)?.status !== "running") return NOTHING;
    return { events: [{ kind: "import.landed", payload: command.payload }], effects: [] };
  },

  /** The import's report. Never refused, so the work is never run again. */
  "import.end"(state, command) {
    const importId = textOf(command.payload, "importId");
    if (state.importRow(importId)?.status !== "running") return NOTHING;
    return { events: [{ kind: "import.ended", payload: command.payload }], effects: [] };
  },

  /** At start: an import left running by a process that ended has stopped. */
  "import.check"(state) {
    const row = state.runningImport();
    if (row === undefined) return NOTHING;
    const payload = {
      importId: row.id,
      status: "stopped",
      ...(row.routineWarning && { routineWarning: row.routineWarning }),
      ...state.importLeftBy(row),
    };
    return { events: [{ kind: "import.ended", payload }], effects: [] };
  },
};

const countsJson = (payload: Payload): string =>
  JSON.stringify({
    progress: payload.progress,
    bots: payload.bots,
    routineWarning: payload.routineWarning,
  });

export const IMPORT_PROJECTORS: Record<string, Projector> = {
  "import.started"(db, event) {
    const { importId, home, product } = event.payload;
    db.prepare(
      `INSERT INTO imports (id, home, product, started_at, status) VALUES (?, ?, ?, ?, 'running')`,
    ).run(String(importId), String(home), String(product), event.occurredAt);
  },
  "import.stopping"(db, event) {
    db.prepare("UPDATE imports SET stop_requested = 1 WHERE id = ?").run(
      String(event.payload.importId),
    );
  },
  "import.counted"(db, event) {
    db.prepare("UPDATE imports SET counts_json = ? WHERE id = ?").run(
      countsJson(event.payload),
      String(event.payload.importId),
    );
  },
  /** Kept in the log alone, a bot at a time: `import.check` reads it there. */
  "import.landed"() {},
  "import.ended"(db, event) {
    const { importId, status, failure } = event.payload;
    db.prepare(
      `UPDATE imports SET status = ?, ended_at = ?, failure = ?, counts_json = ? WHERE id = ?`,
    ).run(
      String(status),
      event.occurredAt,
      typeof failure === "string" ? failure : null,
      countsJson(event.payload),
      String(importId),
    );
  },
  "import.bot"(db, event) {
    const botId = String(event.payload.botId);
    const source = String(event.payload.source);
    // A bot still holding the source is a removed one whose work has settled (the decider found no
    // holder): it gives the source up, with its chats' and its routines', so the bot made again
    // holds them alone. Put back later, it comes back without them.
    const held = "SELECT id FROM bots WHERE source = ? AND id <> ?";
    for (const row of db.prepare(held).all(source, botId))
      forgetLandingRoutineRemovals(db, String(row.id));
    db.prepare(`UPDATE tasks SET source = NULL WHERE bot_id IN (${held})`).run(source, botId);
    db.prepare(`UPDATE check_ins SET source_id = NULL WHERE bot_id IN (${held})`).run(
      source,
      botId,
    );
    db.prepare("UPDATE bots SET source = NULL WHERE source = ? AND id <> ?").run(source, botId);
    db.prepare("UPDATE bots SET source = ? WHERE id = ?").run(source, botId);
    // Hashes kept for a bot of this id that was deleted are not this one's.
    db.prepare("DELETE FROM imported_files WHERE bot_id = ?").run(botId);
  },
  "import.files"(db, event) {
    const botId = String(event.payload.botId);
    const write = db.prepare(
      `INSERT INTO imported_files (bot_id, name, hash) VALUES (?, ?, ?)
       ON CONFLICT (bot_id, name) DO UPDATE SET hash = excluded.hash`,
    );
    for (const [name, hash] of Object.entries(event.payload.files as Record<string, string>)) {
      write.run(botId, name, hash);
    }
  },
  "import.task"(db, event) {
    const at = Number(event.payload.createdAt);
    db.prepare(
      `UPDATE tasks SET imported = 1, source = ?, status = 'done', created_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(String(event.payload.source), at, at, event.taskId);
  },
  /** The bot's main task holds its main chat from now on; it stays a task the person talks in. */
  "import.main"(db, event) {
    db.prepare("UPDATE tasks SET source = ? WHERE id = ?").run(
      String(event.payload.source),
      event.taskId,
    );
  },
  "import.messages"(db, event) {
    const { turns, messages, items, results } = event.payload as Record<string, Payload[]>;
    const taskId = event.taskId;
    const turn = db.prepare(
      `INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, ended_at, read_unproven)
       VALUES (?, ?, ?, 'finished', ?, ?, ?, ?)`,
    );
    const ended = db.prepare("UPDATE turns SET ended_at = MAX(ended_at, ?) WHERE id = ?");
    // The completed history can require approval without restricting the next run's tools.
    const unproven = Number(event.payload.readUnproven === true);
    for (const each of turns ?? []) {
      const at = Number(each.at);
      turn.run(String(each.id), taskId, String(each.messageId), at, at, at, unproven);
    }
    const message = db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, turn_id, created_at, ordinal, source,
         line_json, person_id, allowed, unproven)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let others = event.payload.others === true;
    let last = 0;
    for (const each of messages ?? []) {
      const at = Number(each.at);
      const turnId = each.turnId === null ? null : String(each.turnId);
      const writer = each.writer as KeptWriter | undefined;
      const owners = writer?.by?.owners === true;
      if (writer !== undefined && !owners) others = true;
      message.run(
        String(each.id),
        taskId,
        String(each.role),
        String(each.text),
        String(each.status),
        turnId,
        at,
        Number(each.ordinal),
        String(each.source),
        writer === undefined ? null : JSON.stringify(writer),
        writer === undefined ? null : owners ? localPerson(db) : SEVERAL,
        // Any but the owner's is a Member's, whoever wrote it.
        writer === undefined || owners ? null : "operate",
        // Typed by the owner, with nobody else behind it.
        owners && writer.by?.in !== undefined ? 0 : null,
      );
      if (turnId !== null) ended.run(at, turnId);
      last = Math.max(last, at);
    }
    if (others) othersWrote(db, String(taskId));
    const item = db.prepare(
      `INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
       VALUES (?, ?, ?, 'tool_call', 'completed', ?, 'null',
         (SELECT COALESCE(MAX(ordinal), 0) + 1 FROM items WHERE turn_id = ?))`,
    );
    for (const each of items ?? []) {
      item.run(
        String(each.turnId),
        String(each.id),
        taskId,
        String(each.title),
        String(each.turnId),
      );
      ended.run(Number(each.at), String(each.turnId));
      last = Math.max(last, Number(each.at));
    }
    const result = db.prepare(
      "UPDATE items SET status = ?, detail_json = ? WHERE turn_id = ? AND id = ?",
    );
    for (const each of results ?? []) {
      result.run(
        String(each.status),
        JSON.stringify(each.text),
        String(each.turnId),
        String(each.id),
      );
      ended.run(Number(each.at), String(each.turnId));
      last = Math.max(last, Number(each.at));
    }
    const changed = db
      .prepare(
        `UPDATE tasks SET updated_at = MAX(updated_at, ?), last_sequence = ?,
           status = CASE WHEN EXISTS (
             SELECT 1 FROM turns
               JOIN messages ON messages.id = turns.message_id AND messages.source IS NULL
             WHERE turns.task_id = tasks.id) THEN status ELSE 'done' END
         WHERE id = ?`,
      )
      .run(last, event.sequence, taskId);
    if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
  },
};
