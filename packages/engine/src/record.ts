import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { RequestAnswer } from "@clawtrate/agents";
import { DECIDERS } from "./commands.ts";
import { REMOVED_THROUGH, TO_CLOSE, type Said } from "./earlier-answers.ts";
import { enqueueEffect, RUNNING_EFFECT, settle } from "./effects.ts";
import * as log from "./log.ts";
import { ENGINE_ID, openDatabase, readMeta, transaction, writeMeta } from "./schema.ts";
import { followAppWidgets, shellWidgets } from "./widgets.ts";
import { shellApps } from "./apps/apps.ts";
import { readApp, type AppReadFor } from "./apps/reads.ts";
import type { GivenReference } from "./bots/references.ts";
import { movedBefore } from "./bots/index.ts";
import { skillInventory, type InventoryAccess } from "./bots/inventory.ts";
import { macLevelOf } from "./bots/mac-access.ts";
import { markClientUse } from "./bots/make.ts";
import {
  markGoogleRead,
  markGoogleReadIn,
  markLoggedReads,
  passGoogleRead,
} from "./connections/google-models.ts";
import {
  forgetLastLook,
  forgetLateLooks,
  lastLookOf,
  lateLooksOf,
  listBotRows,
  toShellBot,
  withAsksWithout,
} from "./bots/record.ts";
import { keepLeadOnly } from "./bots/lead-only.ts";
import { withTeamChats } from "./bots/team-chat.ts";
import { heldForTeam, teamHoldsTask } from "./bots/team-stop.ts";
import { anyHelperPaused, shellBotTeams } from "./bots/teams.ts";
import * as access from "./connections/log.ts";
import {
  bindConnectionSubject,
  connectionHash,
  draftAccessEnded,
  localPerson,
  LOCAL_PERSON,
  shellConnections,
} from "./connections/record.ts";
import type { ConnectionCapability } from "./wire/frames.ts";
import { deviceRows, type DeviceRows } from "./devices/rows.ts";
import { memoryRows, type MemoryRows } from "./memory/rows.ts";
import { libraryRows, type LibraryRows } from "./library/rows.ts";
import { accountsClosedOn, cardsOverAccounts } from "./chat/work.ts";
import { beginAnew } from "./import/anew.ts";
import { broughtFrom, markLines, othersIn, shellImport, type Product } from "./import/record.ts";
import { endedCardFiles } from "./tools/put.ts";
import { CALL_SETTLED } from "./calls/record.ts";
import { SETTLED_LINE } from "./import/started.ts";
import type { AwakeTime } from "./turns/awake.ts";
import { keepAwakeAt } from "./turns/state.ts";
import { HIDDEN_QUESTION } from "./turns/still-asks.ts";
import { MESSAGE_SETTLED } from "./turns/settle.ts";
import { keepWriters } from "./import/writers.ts";
import { heldToSince } from "./changed-since.ts";
import { helperChanges } from "./checkins/helper.ts";
import { teamCreateHash } from "./checkins/team-create.ts";
import { withCheckIns } from "./checkins/state.ts";
import { readSettings } from "./settings.ts";
import { shellSubscriptions } from "./subscriptions/record.ts";
import { READERS } from "./reads.ts";
import { PROJECTORS, stateView } from "./state.ts";
import {
  afterValues,
  paging,
  shellTasks,
  type ShellTaskList,
  withArchivedTasks,
  withOwnModels,
} from "./tasks/state.ts";
import { settingsChanged } from "./bots/changes.ts";
import { botsDeleted, deletedSaid } from "./bots/deleted.ts";
import { inItsTurn } from "./bots/own-changes.ts";
import {
  accountsEnded,
  chatsStillUsing,
  sentUnmarked,
  stamped,
  untrueEnding,
} from "./turns/speaker.ts";
import { withLastUse } from "./turns/week-limit.ts";
import type {
  Command,
  CommitResult,
  Decider,
  FollowCursor,
  FollowResult,
  Message,
  ModelsThere,
  NewEvent,
  Payload,
  Projector,
  Reader,
  Receipt,
  Shell,
  Snapshot,
  StateView,
  StoredEvent,
} from "./types.ts";
import {
  createWorker,
  reportCommandId,
  type Worker,
  type WorkerOptions,
  REPORT_ID_PREFIX,
} from "./worker.ts";

const ANSWERS = `SELECT m.id AS messageId, m.task_id AS taskId, t.bot_id AS botId, m.text, t.title,
  CASE WHEN t.archived_at IS NOT NULL THEN t.title END AS archivedTitle
  FROM messages m JOIN tasks t ON t.id = m.task_id
  LEFT JOIN turns r ON r.id = m.turn_id AND r.task_id = t.id
  JOIN bots b ON b.id = t.bot_id AND b.status IN ('ready', 'failed')
    AND b.agent IN (SELECT value FROM json_each(?))
  WHERE m.role = 'bot' AND m.status = 'whole' AND m.progress IS NOT 1 AND m.text <> ''
    AND m.source IS NULL AND m.file_json IS NULL
    AND (r.status = 'finished' OR (m.turn_id IS NULL AND m.from_task IS NOT NULL))`;

export interface RecordOptions {
  botsRoot?: string;
  /** Added to the built-in deciders, by command kind. */
  deciders?: Record<string, Decider>;
  /** Added to the built-in projectors, by event kind. */
  projectors?: Record<string, Projector>;
  /** Makes event, effect and decider ids. */
  newId?: () => string;
  /** Nothing of the access log goes with its time before `expireAccess` is called. */
  holdsAccess?: true;
}

export type EventListener = (event: StoredEvent) => void;

/** Opens the record at `path`, creating it when it is not there. */
export function openRecord(path: string, options: RecordOptions = {}): EngineRecord {
  return new EngineRecord(openDatabase(path), options);
}

/** How long a write that must follow one that failed waits before each of its few tries. */
const RETRY_LATER_MS: readonly number[] = [1_000, 10_000, 60_000];

/** The meta key of the port kept between starts. */
const PORT = "port";
/** The meta keys of whether the local network is on ("1") and of its port, kept once it had one. */
const LAN_ON = "lan_on";
const COPIED_FROM = "copied-from";
/** Clawtrate's own links up to the engine they name (`reply-files.ts`, `thread-link.ts`, `chat-link.ts`). */
const OWN_LINK =
  "(clawtrate://(?:file/|thread/|chat\\?(?:(?:bot|task|text)=[A-Za-z0-9._~%-]*&)*gateway=))";
const LAN_PORT = "lan_port";
/** The meta key of the pin of the engine's own key. */
const KEY_PIN = "key_pin";
/** Before a new connection's id: its sign-in is being kept, and no account shows it yet. */
const SIGN_IN = "sign_in:";

/** What a settle writes under the id of a command that hasn't come: its receipt's kind and refusal. */
const SEALS: Readonly<Record<string, { kind: string; line: string }>> = {
  "import.settle": { kind: "import.settled", line: SETTLED_LINE },
  "call.settle": { kind: "call.settled", line: CALL_SETTLED },
  "message.settle": { kind: "message.settled", line: MESSAGE_SETTLED },
};

const toReceipt = (row: Record<string, unknown>): Receipt => ({
  commandId: String(row.command_id),
  kind: String(row.kind),
  acceptedAt: Number(row.accepted_at),
  resultSequence: Number(row.result_sequence),
  status: row.status === "refused" ? "refused" : "accepted",
  error: row.error === null ? null : String(row.error),
  made: JSON.parse(String(row.made_json)) as string[],
  refusedFor: row.refused_for == null ? null : String(row.refused_for),
  // Only a kind this engine knows: anything else in the column answers with no kind.
  refusedKind:
    row.refused_kind === "active-run" ||
    row.refused_kind === "new-messages" ||
    row.refused_kind === "bot-kept" ||
    row.refused_kind === "undo-blocked" ||
    row.refused_kind === "undo-rules-full" ||
    row.refused_kind === "undo-unfinished" ||
    row.refused_kind === "group-unavailable" ||
    row.refused_kind === "week-limit" ||
    row.refused_kind === "app-record-changed"
      ? row.refused_kind
      : null,
  refusedDetail:
    row.refused_detail_json == null
      ? null
      : (JSON.parse(String(row.refused_detail_json)) as Payload),
});

/**
 * Keeps on a turn that it was given words from Slack or Discord, or ones not known to be the
 * owner's, or used an account; or takes it back.
 */
export type MarkTurn = (
  turnId: string,
  what: "read_service" | "read_unproven" | "used_account",
  on?: boolean | number,
) => void;

/** A private answer on its way to the turn its effect names. */
export type PrivateAnswer = { effectId: string; payload: Payload; answer: RequestAnswer };

export class EngineRecord {
  /** The runner's: keeps a private answer for its running turn, before the worker wakes for it. */
  holdPrivateAnswer: ((given: PrivateAnswer) => void) | undefined;
  /** A stopped move keeps its arrival join for a retry, but must let the bot use apps again. */
  readonly movingBots = new Set<string>();
  /** Only while a send call lives. No connection or device identity on the card or in its answer. */
  readonly pendingMail = new Map<
    string,
    {
      turnId: string;
      digest: string;
      connectionId: string;
      approvedBy?: "owner" | (() => boolean);
      /** Looks whether the bot's settings file can't be opened now (`bots/look-at-folder.ts`). */
      held?: () => boolean;
      /** Ends the call's wait once the record closed its card: see `googleAccounts`. */
      stop?: () => void;
    }
  >();
  /** The bot and account of each draft whose card a live call waits on, by its request's id. */
  readonly pendingDrafts = new Map<
    string,
    { turnId: string; botId: string; connectionId: string; held?: () => boolean }
  >();
  /** The models an agent's program lists on another computer (`MachineHub.models`). */
  modelsThere: ModelsThere = () => undefined;
  /** How long this computer was awake: what the runner and a restart hold a run's time limit to. */
  awake: AwakeTime | undefined;
  /** The chat service checks current links, rights and expiry inside the archive decision. */
  serviceChoices?: StateView["serviceChoices"];
  /** Set where computers can bring bots: only their open links know it. */
  chatArriving?: StateView["chatArriving"];
  /** Available only on a record opened with its own bots folder. */
  readonly inventory?: (
    payload: Payload,
    access: InventoryAccess,
  ) => ReturnType<typeof skillInventory>;
  readonly #db: DatabaseSync;
  readonly #botsRoot: string | undefined;
  readonly #deciders: Record<string, Decider>;
  readonly #projectors: Record<string, Projector>;
  readonly #accessExpiry: ReturnType<typeof access.expireAccess>;
  readonly #retries = new Set<NodeJS.Timeout>();
  readonly #newId: () => string;
  readonly #thinned: log.ThinnedReplies = new Map();
  readonly #listeners = new Set<EventListener>();
  readonly #filesListeners = new Set<(botId: string | null) => void>();
  readonly #wakers = new Set<() => void>();
  readonly #outbox: StoredEvent[] = [];
  /** The rows the server last read for its list. A write here without an event drops them. */
  readonly taskList: ShellTaskList = {};
  #delivering = false;
  #worker: Worker | undefined;
  #engineId: string;

  constructor(db: DatabaseSync, options: RecordOptions) {
    this.#db = db;
    this.#accessExpiry = access.expireAccess(db, options.holdsAccess);
    transaction(db, () => keepLeadOnly(db));
    this.#botsRoot = options.botsRoot;
    const { botsRoot } = options;
    if (botsRoot !== undefined) {
      this.inventory = (payload, access) =>
        transaction(
          db,
          () => skillInventory(db, botsRoot, this.engineId, payload, access),
          "DEFERRED",
        );
    }
    this.#deciders = { ...DECIDERS, ...options.deciders };
    this.#projectors = { ...PROJECTORS, ...options.projectors };
    this.#newId = options.newId ?? randomUUID;
    this.#engineId = readMeta(db, ENGINE_ID) ?? "";
  }

  /** Made when the record was created and kept with it; a copy of it takes one of its own. */
  get engineId(): string {
    return this.#engineId;
  }

  /**
   * This record is a copy of another engine's (`copied.ts`): it is an engine of its own from now on,
   * with a new key to make, a port to pick and no device that knows it. A link in a message to one of
   * its own files or chats goes on leading there; other words that have the id stay as they were
   * written. `meta` is kept in the same write.
   */
  takeOwnId(meta: Readonly<Record<string, string>>): void {
    const [before, own] = [this.#engineId, randomUUID()];
    transaction(this.#db, () => {
      writeMeta(this.#db, ENGINE_ID, own);
      for (const key of [KEY_PIN, LAN_ON, LAN_PORT, PORT])
        this.#db.prepare("DELETE FROM meta WHERE key = ?").run(key);
      const link = new RegExp(`${OWN_LINK}${before}(?![0-9A-Za-z-])`, "g");
      this.#db.function("relinked", (text) => String(text).replace(link, `$1${own}`));
      this.#db
        .prepare("UPDATE messages SET text = relinked(text) WHERE instr(text, ?) > 0")
        .run(before);
      writeMeta(this.#db, COPIED_FROM, before);
      for (const [key, value] of Object.entries(meta)) writeMeta(this.#db, key, value);
    });
    this.#engineId = own;
  }

  /** The id of the engine this one is a copy of, by which its own app kept things until then. */
  copiedFrom(): string | undefined {
    return readMeta(this.#db, COPIED_FROM);
  }

  /**
   * `view`, for a call that may give a turn words from Slack or Discord of another chat, or use an
   * account in it: `mark` keeps that on the turn, in the same transaction. One it can't keep throws,
   * so the call does neither.
   */
  viewMarking<T>(read: (state: StateView, mark: MarkTurn) => T): T {
    return this.view((state) =>
      read(state, (turnId, what, on = true) => {
        const value = what === "read_unproven" ? "MAX(read_unproven, ?)" : "?";
        this.#db
          .prepare(`UPDATE turns SET ${what} = ${value} WHERE id = ?`)
          .run(Number(on), turnId);
      }),
    );
  }

  /**
   * Decides the command and, in one transaction, writes its receipt, its events, the state rows
   * they change and its effects. A command id already decided writes nothing and returns the
   * earlier result. Reusing an account or grant command id for another operation gives a conflict instead.
   * Subscribers hear the events after the commit.
   */
  commit(command: Command): CommitResult {
    return this.#commit(command, () => {});
  }

  /** `commit`, with `alsoInside` in the same transaction: whatever it throws undoes both. */
  commitWith(command: Command, alsoInside: (result: CommitResult) => void): CommitResult {
    return this.#commit(command, alsoInside);
  }

  /** Which of `commandIds` were decided already, read in one query a few hundred at a time. */
  decided(commandIds: readonly string[]): Set<string> {
    const found = new Set<string>();
    for (let from = 0; from < commandIds.length; from += 500) {
      const ids = commandIds.slice(from, from + 500);
      const rows = this.#db
        .prepare(
          `SELECT command_id FROM receipts WHERE command_id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(...ids);
      for (const row of rows) found.add(String(row.command_id));
    }
    return found;
  }

  get sequence(): number {
    return log.headSequence(this.#db);
  }

  eventsAfter(sequence: number, options: { taskId?: string } = {}): StoredEvent[] {
    return log.eventsAfter(this.#db, sequence, options);
  }

  /** The task whole, or with only its newest `limit` messages. */
  snapshot(taskId: string, limit?: number): Snapshot {
    return transaction(this.#db, () => log.snapshot(this.#db, taskId, limit), "DEFERRED");
  }

  /** A single message under the same rules as a page, for continuing a long read. */
  givenMessage(taskId: string, id: string): Message | undefined {
    return transaction(this.#db, () => log.givenMessage(this.#db, taskId, id), "DEFERRED");
  }

  /** What was brought over into the task from the message `id` on (`log.broughtSince`). */
  broughtSince(taskId: string, id: string, limit: number): Message[] {
    return transaction(this.#db, () => log.broughtSince(this.#db, taskId, id, limit), "DEFERRED");
  }

  /**
   * What a bot reads of a task: the newest `limit` messages its agent's program was given, before
   * the message `before` when named, and whether there are earlier ones. Undefined when `before`
   * is not a message of the task.
   */
  givenMessages(
    taskId: string,
    limit: number,
    before?: string,
  ): { messages: Message[]; earlier: boolean } | undefined {
    const db = this.#db;
    return transaction(
      db,
      () => {
        const from =
          before === undefined
            ? undefined
            : db
                .prepare("SELECT ordinal FROM messages WHERE id = ? AND task_id = ?")
                .get(before, taskId);
        if (before !== undefined && from === undefined) return undefined;
        const at = from === undefined ? {} : { before: Number(from.ordinal) };
        const { messages, earlier } = log.page(db, taskId, { limit, ...at, given: true });
        return { messages, earlier };
      },
      "DEFERRED",
    );
  }

  /**
   * The same for a new conversation of the task's agent: the newest `limit` messages said in the task
   * here and, past those, the first one. Where its bot goes on from a chat brought over, `brought` has
   * the newest of that chat, but none while anything said here is left out. Elsewhere what was brought
   * over is in neither, whenever it came.
   */
  history(
    taskId: string,
    limit: number,
  ): {
    here: { messages: Message[]; earlier: boolean };
    opening?: Message | undefined;
    brought?: {
      messages: Message[];
      earlier: boolean;
      product: Product;
      others?: { count: number; since: number } | undefined;
    };
  } {
    const db = this.#db;
    const read = () => {
      const from = broughtFrom(db, taskId);
      const part = from && "here";
      const here = log.page(db, taskId, { limit, given: part ?? true });
      const opening = here.earlier ? log.opening(db, taskId, part) : undefined;
      if (!from?.goesOn) return { here, opening };
      const brought = here.earlier
        ? { messages: [], earlier: true }
        : log.page(db, taskId, { limit, given: "brought" });
      const others = othersIn(db, taskId);
      return { here, opening, brought: { ...brought, product: from.product, others } };
    };
    return transaction(db, read, "DEFERRED");
  }

  /**
   * `at`, the time now, leaves out a usage limit whose reset has passed. With several people,
   * `teamChats` takes the matching chats for each team so the server can pick each person's.
   */
  shell(
    at = Date.now(),
    computer = false,
    apps = false,
    widgets = false,
    teamChats?: Map<string, string[]>,
    taskList?: ShellTaskList,
  ): Shell {
    const state = this.#state(this.#db);
    return transaction(
      this.#db,
      () => ({
        sequence: this.sequence,
        tasks: withTeamChats(this.#db, state, shellTasks(this.#db, computer, taskList)),
        bots: withLastUse(
          this.#db,
          withArchivedTasks(
            this.#db,
            withCheckIns(
              this.#db,
              withAsksWithout(
                this.#db,
                withOwnModels(this.#db, listBotRows(this.#db, this.#botsRoot)).map((bot) => ({
                  ...toShellBot(bot),
                  ...(bot.ownModels && { ownModels: bot.ownModels }),
                  ...(computer &&
                    bot.worksOn === null && {
                      canUseMac: bot.canUseMac,
                      macLevel: macLevelOf(bot),
                    }),
                })),
              ),
            ),
            computer,
          ),
        ),
        botTeams: shellBotTeams(this.#db, teamChats && state.team() ? teamChats : undefined),
        ...(apps && shellApps(this.#db)),
        ...(widgets && { widgets: shellWidgets(this.#db) }),
        ...shellImport(this.#db),
        connections: shellConnections(this.#db),
        subscriptions: shellSubscriptions(this.#db, at),
        settings: readSettings(this.#db),
      }),
      "DEFERRED",
    );
  }

  /** The reads the record answers itself, one a read kind. */
  readers(): Record<string, (payload: Payload) => ReturnType<Reader>> {
    return Object.fromEntries(
      Object.entries(READERS).map(([kind, reader]) => [
        kind,
        (payload: Payload) =>
          transaction(this.#db, () => reader(this.#db, payload, this.#state(this.#db)), "DEFERRED"),
      ]),
    );
  }

  /** The hash of every stored file a chat or a routine holds. */
  usedFiles(): Set<string> {
    const rows = this.#db
      .prepare("SELECT hash FROM files UNION ALL SELECT hash FROM check_in_files")
      .all();
    return new Set(rows.map((row) => String(row.hash)));
  }

  /** A read of apps (`apps/reads.ts`), which goes by who asks. */
  readApp(kind: string, payload: Payload, who: AppReadFor): ReturnType<Reader> {
    const db = this.#db;
    return transaction(db, () => readApp(db, this.#state(db), kind, payload, who), "DEFERRED");
  }

  // These marks never enter the events or receipts that another device can follow.
  saveAnswer(
    person: string | null,
    kinds: ReadonlySet<string>,
    { messageId, saved, saveId }: Payload,
    at: number,
  ) {
    if (typeof messageId !== "string" || typeof saved !== "boolean")
      return { refused: "Bad request." };
    const db = this.#db;
    return transaction(db, () => {
      const who = person ?? localPerson(db);
      if (!saved) {
        if (typeof saveId !== "string") return { refused: "Bad request." };
        // A second device may already have removed and saved the same answer again.
        const removed = db
          .prepare(
            "DELETE FROM saved_answers WHERE message_id = ? AND person_id = ? AND save_id = ?",
          )
          .run(messageId, who, saveId);
        if (
          !removed.changes &&
          db
            .prepare("SELECT 1 FROM saved_answers WHERE message_id = ? AND person_id = ?")
            .get(messageId, who)
        )
          return { refused: "This answer was saved again." };
      } else {
        const answer = db
          .prepare(`SELECT 1 FROM (${ANSWERS}) WHERE messageId = ?`)
          .get(JSON.stringify([...kinds]), messageId);
        if (!answer) return { refused: "No such answer." };
        db.prepare(
          "INSERT OR IGNORE INTO saved_answers (person_id, message_id, saved_at, save_id) VALUES (?, ?, ?, ?)",
        ).run(who, messageId, at, this.#newId());
      }
      return { value: { saved } };
    });
  }

  savedAnswers(person: string | null, kinds: ReadonlySet<string>, payload: Payload) {
    const pages = paging(payload);
    const { messageId, offset = 0 } = payload;
    const detail = messageId !== undefined;
    if (
      !pages ||
      (detail ? typeof messageId !== "string" || pages.after : payload.offset !== undefined) ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 0x7fffffff
    )
      return { refused: "Bad read." };
    // Even fully escaped text must fit the web bridge. SQLite's text substr stops at NUL,
    // so take enough bytes for whole code points, plus one to tell if more follow.
    const chars = detail ? 32768 : 200;
    const who = person ?? readMeta(this.#db, LOCAL_PERSON) ?? null;
    const rows = this.#db
      .prepare(
        `SELECT a.messageId, a.taskId, a.botId, a.title, a.archivedTitle, s.saved_at AS savedAt, s.save_id AS saveId,
                substr(CAST(a.text AS BLOB), ?, ?) AS chunk
         FROM saved_answers s JOIN (${ANSWERS}) a ON a.messageId = s.message_id
         WHERE s.person_id = ? ${detail ? "AND s.message_id = ?" : ""}
           AND (? IS NULL OR s.saved_at < ? OR (s.saved_at = ? AND s.message_id < ?))
         ORDER BY s.saved_at DESC, s.message_id DESC LIMIT ?`,
      )
      .all(
        offset + 1,
        4 * chars + 1,
        JSON.stringify([...kinds]),
        who,
        ...(detail ? [String(messageId)] : []),
        ...afterValues(pages.after),
        pages.limit + 1,
      );
    // Inside a character, the words and every later offset would come out wrong.
    if (offset && ((rows[0]?.chunk as Uint8Array | undefined)?.[0] ?? 0) >> 6 === 0b10)
      return { refused: "Bad read." };
    const answers = rows.slice(0, pages.limit).map((row) => {
      const chunk = row.chunk as Uint8Array;
      const text = Array.from(Buffer.from(chunk).toString("utf8")).slice(0, chars).join("");
      const size = Buffer.byteLength(text);
      return {
        messageId: String(row.messageId),
        taskId: String(row.taskId),
        botId: String(row.botId),
        savedAt: Number(row.savedAt),
        saveId: String(row.saveId),
        title: String(row.title),
        ...(row.archivedTitle !== null && { archivedTitle: String(row.archivedTitle) }),
        text,
        ...(size < chunk.byteLength && { nextOffset: offset + size }),
      };
    });
    const last = answers.at(-1);
    const next =
      rows.length > pages.limit && last ? { at: last.savedAt, id: last.messageId } : null;
    return { value: { answers, next } };
  }

  /** Capture the actor now. Only the returned function can finish this attempt. */
  beginConnectionAccess(target: access.AccessTarget) {
    const finish = transaction(this.#db, () => access.beginAccess(this.#db, target));
    this.#accessExpiry.schedule();
    return finish;
  }

  /** Counts and marks a calendar read about to go to Google; false once the account has had the day's. */
  countCalendarRead(connectionId: string, botId: string, taskId?: string): boolean {
    return transaction(this.#db, () =>
      access.countCalendarRead(this.#db, connectionId, botId, taskId),
    );
  }

  /** The bot is about to read Gmail in this chat (`connections/google-models.ts`). */
  markGmailRead(botId: string, taskId?: string): void {
    transaction(this.#db, () => {
      markGoogleRead(this.#db, botId, ["mail"]);
      if (taskId !== undefined) markGoogleReadIn(this.#db, taskId, ["mail"]);
    });
  }

  /** A call in the chat `taskId` is given something of these chats (`connections/google-models.ts`). */
  passGoogleRead(from: readonly string[], taskId: string): void {
    transaction(this.#db, () => {
      for (const each of from) passGoogleRead(this.#db, each, taskId);
    });
  }

  /** From now on the access log's entries go with their time, those past it at once. */
  expireAccess(): void {
    this.#accessExpiry.begin();
  }

  /** At a start: the bots whose reads only the access log holds have their mark. */
  markLoggedReads(): void {
    transaction(this.#db, () => markLoggedReads(this.#db));
  }

  /** Someone's refused press on an email's Send, one entry for each email and device. */
  logRefusedPress(press: access.RefusedPress): void {
    transaction(this.#db, () => access.logPress(this.#db, press));
    this.#accessExpiry.schedule();
  }

  /** Whether an email's entry in the access log is still under way (`mail.restarted` ends it). */
  sendsPending(): boolean {
    return access.sendsPending(this.#db);
  }

  /** A bot's refused try on an account that isn't connected (`connections/log.ts`). */
  logUnknownAccount(botId: string, capability: ConnectionCapability): void {
    transaction(this.#db, () => access.logUnknown(this.#db, botId, capability));
    this.#accessExpiry.schedule();
  }

  /**
   * The device sessions and the sharing switch, which no command or event touches; a mark is
   * written with what it turns off (`markDevice`), and a person who joins with their first device.
   */
  deviceRows(): DeviceRows {
    const rows = deviceRows(this.#db);
    return {
      ...rows,
      setOwnerDevice: (id, mine) => this.markDevice(id, mine),
      insert: (row, joins) => {
        if (joins === undefined) return rows.insert(row);
        const refused = new Error("They can't join.");
        const { id, personId, createdAt: at } = row;
        const payload = { personId, ...joins };
        try {
          this.#commit({ id: `person-join:${id}`, kind: "person.join", payload, at }, (result) => {
            if (result.receipt.status !== "accepted") throw refused;
            rows.insert(row);
          });
        } catch (error) {
          if (error === refused) return false;
          throw error;
        }
        return true;
      },
    };
  }

  /**
   * The one way a device is marked as the owner's own, or with `ownerDevice` false no longer: its
   * row, every bot's Send turned off with a mark (`device.mark`), and a line in each account's access
   * log, in one commit. False for no such device, and then nothing is written.
   */
  markDevice(id: string, ownerDevice: boolean): boolean {
    const db = this.#db;
    const noDevice = new Error("No such device.");
    const command = {
      id: `device-mark:${randomUUID()}`,
      kind: "device.mark",
      payload: { deviceId: id, ownerDevice },
      at: Date.now(),
    };
    try {
      this.#commit(command, ({ receipt }) => {
        const marked = db
          .prepare("UPDATE devices SET owner_device = ? WHERE id = ?")
          .run(ownerDevice ? 1 : 0, id);
        if (receipt.status !== "accepted" || marked.changes !== 1) throw noDevice;
        access.logMark(db, id, ownerDevice);
      });
    } catch (error) {
      if (error === noDevice) return false;
      throw error;
    }
    return true;
  }

  /** The devices marked as the owner's own since `at`, from the accounts' access log. */
  devicesMarkedSince(at: number): string[] {
    return access.markedSince(this.#db, at);
  }

  /** Who saved each memory item and when, which no command or event touches either. */
  memoryRows(): MemoryRows {
    return memoryRows(this.#db, (file) =>
      this.filesChanged(file === "profile" ? null : file.split("/")[1]!),
    );
  }

  /** The shared skills' record (`library/rows.ts`). */
  libraryRows(): LibraryRows {
    return libraryRows(this.#db);
  }

  /**
   * Whether a turn is running or queued that the engine's restart would stop. A hidden question,
   * an approval or an email card holds the restart. Ordinary questions stay open, a turn queued
   * for a linked computer goes there afterwards and one asking where to go (`turn.held`) keeps
   * asking. `but` leaves out one turn to see whether another holds the restart.
   */
  turnsRunning(but = ""): boolean {
    const turns = this.#db.prepare(
      `SELECT task_id FROM turns WHERE status IN ('queued', 'running') AND id <> ?
             AND NOT (status = 'queued' AND (works_on IS NOT NULL
               OR EXISTS (SELECT 1 FROM meta WHERE key = 'asks-turn:' || turns.id)))
             AND NOT (
               EXISTS (SELECT 1 FROM requests WHERE turn_id = turns.id AND status = 'open'
                 AND kind = 'question')
               AND NOT EXISTS (SELECT 1 FROM requests WHERE turn_id = turns.id AND status = 'open'
                 AND (kind <> 'question' OR ${HIDDEN_QUESTION})))`,
    );
    if (!anyHelperPaused(this.#db)) return turns.get(but) !== undefined;
    // A held start and the messages behind it all survive the restart.
    const state = this.#state(this.#db);
    for (const row of turns.iterate(but))
      if (!teamHoldsTask(state, String(row.task_id))) return true;
    return false;
  }

  /**
   * Whether a run on `agent`'s program is running on this computer. One that only asks a question
   * counts here: its program stays open meanwhile. A queued one has none open.
   */
  agentAtWork(agent: string): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM turns JOIN tasks ON tasks.id = turns.task_id
             JOIN bots ON bots.id = tasks.bot_id
           WHERE turns.status = 'running' AND turns.works_on IS NULL
             AND COALESCE((SELECT agent FROM subscriptions WHERE id = turns.subscription_id),
               turns.subscription_id, bots.agent) = ?
           LIMIT 1`,
        )
        .get(agent) !== undefined
    );
  }

  /**
   * Keeps the look at its bot's files a turn began with, or lets it go: on the turn's row alone, as
   * an event would stay in the log.
   */
  keepLook(turnId: string, look: string | null): void {
    this.#db.prepare("UPDATE turns SET files_before = ? WHERE id = ?").run(look, turnId);
  }

  /** Up to `limit` of a task's changes whose check had no answer, before the row `before`, newest first. */
  uncheckedChanges(taskId: string, before: number, limit: number): Record<string, unknown>[] {
    return this.#db
      .prepare(
        `SELECT id, path, unchecked, (SELECT bot_id FROM tasks WHERE id = task_id) AS bot_id
         FROM task_changes WHERE task_id = ? AND id < ? AND unchecked IS NOT NULL
         ORDER BY id DESC LIMIT ?`,
      )
      .all(taskId, before, limit);
  }

  /** A check found the very files these rows of a task's changes were reported with. */
  changesChecked(rows: readonly number[]): void {
    const settle = this.#db.prepare("UPDATE task_changes SET unchecked = NULL WHERE id = ?");
    transaction(this.#db, () => {
      for (const id of rows) settle.run(id);
    });
  }

  /** The look at its bot's files kept with the turn. */
  lookOf(turnId: string): string | undefined {
    const row = this.#db.prepare("SELECT files_before FROM turns WHERE id = ?").get(turnId);
    return row?.files_before == null ? undefined : String(row.files_before);
  }

  /** The looks kept with turns that run, or that a restart cut off, in the order they were sent. */
  looksKept(): { turnId: string; look: string }[] {
    return this.#db
      .prepare("SELECT id, files_before FROM turns WHERE files_before IS NOT NULL ORDER BY rowid")
      .all()
      .map((row) => ({ turnId: String(row.id), look: String(row.files_before) }));
  }

  /**
   * The last look at a bot's files outside its runs, or as one ended, to tell what changed outside
   * them since; null drops it.
   */
  lastLook(botId: string): string | undefined {
    return readMeta(this.#db, lastLookOf(botId));
  }
  keepLastLook(botId: string, look: string | null): void {
    if (look === null) forgetLastLook(this.#db, botId);
    else writeMeta(this.#db, lastLookOf(botId), look);
  }

  /** Keeps how long this computer had been awake as the running turn first began. */
  keepAwakeAt(turnId: string, at: number): void {
    keepAwakeAt(this.#db, turnId, at);
  }

  /** What couldn't be looked at of a bot's files, to be looked at again (`finishLate`); null for none. */
  lateLooks(botId: string): string | undefined {
    return readMeta(this.#db, lateLooksOf(botId));
  }
  keepLateLooks(botId: string, late: string | null): void {
    if (late === null) forgetLateLooks(this.#db, botId);
    else writeMeta(this.#db, lateLooksOf(botId), late);
  }

  /** The owner was told of these deleted bots (`bots/deleted.ts`). */
  deletedSaid(ids: readonly number[]): void {
    transaction(this.#db, () => deletedSaid(this.#db, ids));
  }

  /** Whether a turn of the bot is running that keeps the look it began with. */
  runsWithLook(botId: string): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM turns JOIN tasks ON tasks.id = turns.task_id
           WHERE tasks.bot_id = ? AND turns.status = 'running' AND files_before IS NOT NULL LIMIT 1`,
        )
        .get(botId) !== undefined
    );
  }

  /** Whether a turn of one of the bot's tasks is running. */
  turnRunningFor(botId: string): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM turns JOIN tasks ON tasks.id = turns.task_id
           WHERE tasks.bot_id = ? AND turns.status = 'running' LIMIT 1`,
        )
        .get(botId) !== undefined
    );
  }

  /**
   * The files a person gave the bot to use (#3857) and hasn't taken back, by name, with the hash
   * and size of what they gave and when each was given, oldest first. Of what is in its
   * `references/`, only a file of one of these names that still matches is theirs.
   */
  referencesGiven(botId: string): GivenReference[] {
    return this.#db
      .prepare(
        `SELECT name, added_at, hash, size, imported FROM bot_references
         WHERE bot_id = ? AND removed_at IS NULL ORDER BY added_at, name`,
      )
      .all(botId)
      .map((row) => ({
        name: String(row.name),
        addedAt: Number(row.added_at),
        hash: String(row.hash),
        size: Number(row.size),
        ...(row.imported === 1 && { imported: true as const }),
      }));
  }

  /** Whether the file `name` with `hash` came to the bot with an import, taken back since or not. */
  cameWithImport(botId: string, name: string, hash: string): boolean {
    return (
      this.#db
        .prepare(
          "SELECT 1 FROM bot_references WHERE bot_id = ? AND name = ? AND hash = ? AND imported = 1",
        )
        .get(botId, name, hash) !== undefined
    );
  }

  /** Whether the person ever gave the bot a file, taken back since or not. */
  everGivenReferences(botId: string): boolean {
    return (
      this.#db.prepare("SELECT 1 FROM bot_references WHERE bot_id = ? LIMIT 1").get(botId) !==
      undefined
    );
  }

  /**
   * The person gave the bot the file `name`, now in its `references/` with `hash` and `size`. It
   * takes the place of any row of that name, taken back or not, always with a later time, so the
   * two are told apart when given in the same millisecond, and `dropped` leave the record:
   * rows of a name the folder takes as the same, and a missing one whose place it takes.
   * `imported`: it came with an imported bot; given again by the person, it is theirs.
   */
  giveReference(
    botId: string,
    name: string,
    at: number,
    hash: string,
    size: number,
    dropped: readonly string[] = [],
    imported = false,
  ): void {
    transaction(this.#db, () => {
      const drop = this.#db.prepare("DELETE FROM bot_references WHERE bot_id = ? AND name = ?");
      for (const each of dropped) drop.run(botId, each);
      this.#db
        .prepare(
          `INSERT INTO bot_references (bot_id, name, added_at, hash, size, imported, removed_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (bot_id, name) DO UPDATE SET added_at = max(excluded.added_at, added_at + 1),
             hash = excluded.hash, size = excluded.size, imported = excluded.imported,
             removed_at = NULL`,
        )
        .run(botId, name, at, hash, size, imported ? 1 : 0);
    });
  }

  /**
   * The person took the file `name` back: it is no longer theirs, and the row says when. Only the
   * one given at `addedAt`, where that is known. `remove` takes the file itself out: when it throws,
   * or the engine stops before it is done, the row stays as it was.
   */
  takeReference(
    botId: string,
    name: string,
    addedAt: number | undefined,
    at: number,
    remove: () => void,
  ): void {
    transaction(this.#db, () => {
      this.#db
        .prepare(
          `UPDATE bot_references SET removed_at = ?
           WHERE bot_id = ? AND name = ? AND added_at = ifnull(?, added_at) AND removed_at IS NULL`,
        )
        .run(at, botId, name, addedAt ?? null);
      remove();
    });
  }

  /** The machines some bot works on, or was allowed something for good on, by their sessions' ids. */
  machinesWorkedOn(): string[] {
    return this.#db
      .prepare(
        `SELECT works_on AS id FROM bots WHERE works_on IS NOT NULL
         UNION
         SELECT json_extract(value, '$.on') FROM bots, json_each(bots.allowed_json)
         WHERE json_extract(value, '$.on') IS NOT NULL
         UNION
         SELECT json_extract(item.value, '$.action.on') FROM bots
         JOIN meta ON meta.key = 'allowed-reads:' || bots.bot_sequence || ':' || bots.created_at || ':' || bots.id,
         json_each(meta.value) AS item WHERE json_extract(item.value, '$.action.on') IS NOT NULL`,
      )
      .all()
      .map((row) => String(row.id));
  }

  /** The port the engine keeps between starts, once a device or a tunnel points at it. */
  rememberedPort(): number | undefined {
    const port = Number(readMeta(this.#db, PORT));
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
  }

  rememberPort(port: number): void {
    if (this.rememberedPort() !== port) writeMeta(this.#db, PORT, port);
  }

  /** Nothing points at the engine's port any more: the next start picks one as before. */
  forgetPort(): void {
    this.#db.prepare("DELETE FROM meta WHERE key = ?").run(PORT);
  }

  /** Whether the engine listens on the local network, and the port it keeps there, never moved. */
  lanKept(): { on: boolean; port: number | undefined } {
    const port = Number(readMeta(this.#db, LAN_PORT));
    const valid = Number.isInteger(port) && port > 0 && port <= 65_535;
    return { on: readMeta(this.#db, LAN_ON) === "1", port: valid ? port : undefined };
  }

  /**
   * The pin of the engine's own key (`lan/key.ts`), and whether it ever had one. Before every engine
   * made one, only one that had listened on the local network did: it keeps that port, and no pin.
   */
  keyKept(): { had: boolean; pin: string | undefined } {
    const pin = readMeta(this.#db, KEY_PIN);
    return { had: pin !== undefined || this.lanKept().port !== undefined, pin };
  }

  keepKey(pin: string): void {
    if (readMeta(this.#db, KEY_PIN) !== pin) writeMeta(this.#db, KEY_PIN, pin);
  }

  /** Keeps whether the local network is on, and its port when one is given. */
  keepLan(on: boolean, port?: number): void {
    transaction(this.#db, () => {
      writeMeta(this.#db, LAN_ON, on ? "1" : "0");
      if (port !== undefined) writeMeta(this.#db, LAN_PORT, port);
    });
  }

  /**
   * Names the keychain entry a new account's sign-in is about to write: the keychain can't list
   * its entries, and the engine may stop before the record has the account. `signInEnded` once it
   * does, or once the entry is deleted.
   */
  signInStarted(connectionId: string): void {
    writeMeta(this.#db, SIGN_IN + connectionId, 1);
  }

  signInEnded(connectionId: string): void {
    this.#db.prepare("DELETE FROM meta WHERE key = ?").run(SIGN_IN + connectionId);
  }

  /** The connections whose sign-in started and never ended. */
  signInsUnfinished(): string[] {
    return this.#db
      .prepare("SELECT key FROM meta WHERE key GLOB ? ORDER BY key")
      .all(`${SIGN_IN}*`)
      .map((row) => String(row.key).slice(SIGN_IN.length));
  }

  /** Reads the state as a decider sees it, in one read. */
  view<T>(read: (state: StateView) => T): T {
    return transaction(this.#db, () => read(this.#state(this.#db)), "DEFERRED");
  }

  /**
   * Why `command` would be refused if it were committed now, by its own decider; undefined when it
   * would not be. A decider is pure, so this only reads: nothing is written, and the ids it makes
   * are thrown away. The commit still decides, as the state can change before it.
   */
  refusal(command: Command): string | undefined {
    return this.refusalOf(command)?.refused;
  }

  /** The full refusal for a caller that needs the same detail before asking as after a commit. */
  refusalOf(command: Command) {
    const decide = this.#deciders[command.kind];
    if (decide === undefined) throw new Error(`No decider for ${command.kind}`);
    return this.view((state) => {
      const decision = decide(state, command, randomUUID);
      return "refused" in decision ? decision : undefined;
    });
  }

  follow(cursor: FollowCursor): FollowResult {
    return transaction(this.#db, () => log.follow(this.#db, cursor), "DEFERRED");
  }

  /** Calls `listener` with each committed event, in sequence order, one at a time. */
  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * The memory, the skills or the given files of the bot `botId` changed, or, for null, the person's
   * profile. The files stay the truth and no event says it: the server tells the apps to read again.
   */
  filesChanged(botId: string | null): void {
    for (const listener of this.#filesListeners) listener(botId);
  }

  /** Calls `listener` with each `filesChanged`, as it happens. */
  onFilesChanged(listener: (botId: string | null) => void): () => void {
    this.#filesListeners.add(listener);
    return () => this.#filesListeners.delete(listener);
  }

  thin(now: number): boolean {
    return transaction(
      this.#db,
      () => log.clearPurged(this.#db) || log.thin(this.#db, now, this.#thinned),
    );
  }

  /**
   * Prunes expired account access and returns the number of events deleted. Receipts stay. Nothing
   * calls this today: a chat's `accounts-ended` line learns the device of a message that waits from
   * its event (`unknownFrom`), so whatever prunes has to keep the device elsewhere first.
   */
  prune(now: number): number {
    return transaction(this.#db, () => {
      access.pruneAccess(this.#db, now);
      return log.prune(this.#db, now);
    });
  }

  /**
   * Closes what still waits to go to a bot of the answers that now say "Answered". Ended before its
   * list goes, it is done again and finds nothing more.
   */
  closeEarlierAnswers(at: number): void {
    const messages = readMeta(this.#db, TO_CLOSE);
    if (messages === undefined) return;
    this.commit({
      ...{ id: `${REPORT_ID_PREFIX}answers-close:${randomUUID()}`, kind: "answers.close", at },
      payload: { messages: JSON.parse(messages) as Said[] },
    });
    this.#db.prepare("DELETE FROM meta WHERE key = ?").run(TO_CLOSE);
  }

  /** The last event when private answers were changed to "Answered", if any were. */
  wordsRemoved(): number | undefined {
    const through = readMeta(this.#db, REMOVED_THROUGH);
    return through === undefined ? undefined : Number(through);
  }

  /**
   * Keeps who wrote what in the chats brought over before (`import/writers.ts`), and which of them
   * their bots go on from.
   */
  keepWriters(): number {
    delete this.taskList.previous;
    const failed = keepWriters(this.#db);
    markLines(this.#db);
    return failed;
  }

  /** Has the chats of an older home that `import/anew.ts` names begin a new conversation. */
  beginAnew(): void {
    delete this.taskList.previous;
    beginAnew(this.#db);
  }

  /** Undo waits for its own folder move. On a repeat, answer from that move's report. */
  afterImportRemoval(id: string, signal: AbortSignal, answer: (removed: boolean) => void): void {
    const move = this.#db
      .prepare(
        "SELECT effect_id, status, payload_json FROM effects WHERE command_id = ? AND kind = 'bot.remove'",
      )
      .get(id);
    // No move: the original was already gone.
    if (!move) return answer(true);
    const removed = (payload: Payload) =>
      payload.status === "removed" || payload.alreadyRemoved === true;
    const report = reportCommandId(String(move.effect_id));
    if (move.status !== "pending" && move.status !== "running") {
      const settled = log.eventsOfCommand(this.#db, report);
      return answer(
        settled.some((event) => event.kind === "bot.settled" && removed(event.payload)),
      );
    }
    const { botId, removalSequence } = JSON.parse(String(move.payload_json)) as Payload;
    if (this.view((state) => state.bot(String(botId))?.botSequence) !== removalSequence)
      return answer(true);
    const stop = this.subscribe((event) => {
      const purged = event.kind === "bot.purged" && event.payload.botId === botId;
      if (!purged && (event.kind !== "bot.settled" || event.commandId !== report)) return;
      stop();
      signal.removeEventListener("abort", stop);
      answer(purged || removed(event.payload));
    });
    signal.addEventListener("abort", stop, { once: true });
  }

  /** Finish moves before any other file work can mistake a removed folder for a missing one. */
  recoverRemovals(root: string, at: number): void {
    if (this.#worker) return;
    const running = this.#db
      .prepare(
        `SELECT effect_id, payload_json FROM effects WHERE kind = 'bot.remove' AND ${RUNNING_EFFECT}`,
      )
      .all();
    for (const effect of running) {
      const { botId, at: when, ...asked } = JSON.parse(String(effect.payload_json)) as Payload;
      const bot = this.view((state) => state.bot(String(botId)));
      const { removalSequence } = asked;
      if (removalSequence !== undefined && bot?.botSequence !== removalSequence) {
        settle(this.#db, String(effect.effect_id), "failed", at, "The bot was replaced.");
        continue;
      }
      if (!bot) continue;
      const result = movedBefore(root, bot.id, Number(when), bot.createdAt);
      if (!result) continue;
      const id = String(effect.effect_id);
      // As the work's own report carries them (`report` in `bots/work.ts`).
      const { removedBy, by, makeId, requestId, deletedBy } = asked;
      const said = { removedBy, by, makeId, requestId, deletedBy, removalSequence };
      const payload = { botId, work: "remove", ...result, ...said };
      this.#commit({ id: reportCommandId(id), kind: "bot.settle", payload, at }, () => {
        settle(this.#db, id, result.ok ? "succeeded" : "failed", at, result.failure);
      });
    }
  }

  /** Starts the one worker that runs this record's effects. */
  startWorker(options: WorkerOptions): Worker {
    if (this.#worker !== undefined) throw new Error("This record already has a worker.");
    this.#worker = createWorker(
      {
        db: this.#db,
        commitInside: (command, alsoInside) => this.#commit(command, alsoInside),
        // Avoid walking task ancestry when no helper is paused. Rechecked just before turn.begin.
        held: (effect) =>
          effect.kind === "turn.start" &&
          anyHelperPaused(this.#db) &&
          this.view((state) => heldForTeam(state, String(effect.payload.turnId))),
        onQueued: (wake) => {
          this.#wakers.add(wake);
          return () => this.#wakers.delete(wake);
        },
      },
      options,
    );
    followAppWidgets(this, this.#db, options.now);
    return this.#worker;
  }

  /**
   * A write that must follow one that failed, such as what became of an email: tried again after
   * each of `delays` until it takes, and never waited for. Its tries end when the record closes.
   */
  retryLater(write: () => void, delays: readonly number[] = RETRY_LATER_MS): void {
    const [delay, ...rest] = delays;
    if (delay === undefined || !this.#db.isOpen) return;
    const timer = setTimeout(() => {
      this.#retries.delete(timer);
      if (!this.#db.isOpen) return;
      try {
        write();
      } catch {
        this.retryLater(write, rest);
      }
    }, delay).unref();
    this.#retries.add(timer);
  }

  /** Whether its database can still be read: not once `close` was called. */
  get isOpen(): boolean {
    return this.#db.isOpen;
  }

  /** Stops the worker, without waiting for a handler in flight, then closes the database. */
  close(): void {
    this.#accessExpiry.close();
    for (const timer of this.#retries) clearTimeout(timer);
    this.#retries.clear();
    void this.#worker?.stop();
    if (this.#db.isOpen) this.#db.close();
  }

  /** The rows of `db` to read, with what only a running engine knows. */
  #state(db: DatabaseSync): StateView {
    const state = stateView(
      db,
      this.#botsRoot,
      this.pendingMail,
      this.modelsThere,
      this.pendingDrafts,
      this.movingBots,
      this.awake,
    );
    if (this.serviceChoices) state.serviceChoices = this.serviceChoices;
    if (this.chatArriving) state.chatArriving = this.chatArriving;
    return state;
  }

  #commit(command: Command, alsoInside: (result: CommitResult) => void): CommitResult {
    const { result, queued, privateAnswer } = transaction(this.#db, () => {
      const written = this.#write(command);
      alsoInside(written.result);
      return written;
    });
    if (command.kind === "bot.settle" && command.payload.work === "remove")
      this.#accessExpiry.schedule();
    if (privateAnswer) this.holdPrivateAnswer?.(privateAnswer);
    if (result.committed) this.#announce(result.events);
    // Resume releases a pending effect without enqueuing another. Stop can remove the last one.
    if (
      queued ||
      result.events.some(({ kind }) => kind === "botTeam.pauseChanged" || kind === "turn.cancelled")
    )
      for (const wake of [...this.#wakers]) wake();
    return result;
  }

  #write(command: Command): {
    result: CommitResult;
    queued: boolean;
    privateAnswer?: PrivateAnswer;
  } {
    const db = this.#db;
    const fingerprint =
      command.kind === "checkin.confirmTeam" ||
      command.kind === "checkin.team.create" ||
      command.kind === "checkin.run.reviewed"
        ? teamCreateHash(command)
        : connectionHash(command.kind, command.payload);
    const reserved = db
      .prepare(
        `INSERT INTO receipts (command_id, kind, accepted_at, result_sequence, status, connection_hash)
         VALUES (?, ?, ?, 0, 'accepted', ?) ON CONFLICT (command_id) DO NOTHING`,
      )
      .run(command.id, command.kind, command.at, fingerprint);
    if (reserved.changes === 0) {
      const prior = db.prepare("SELECT * FROM receipts WHERE command_id = ?").get(command.id)!;
      if (prior.connection_hash !== fingerprint) {
        // Never report another operation's success or reveal its refusal to a different caller.
        const receipt: Receipt = {
          commandId: command.id,
          kind: command.kind,
          acceptedAt: command.at,
          resultSequence: log.headSequence(db),
          status: "refused",
          error: "Command id conflict.",
          made: [],
          refusedFor: null,
          refusedKind: null,
          refusedDetail: null,
        };
        return { result: { committed: false, receipt, events: [] }, queued: false };
      }
      const receipt = toReceipt(prior);
      const events = log.eventsOfCommand(db, command.id);
      return { result: { committed: false, receipt, events }, queued: false };
    }
    const decide = this.#deciders[command.kind];
    if (decide === undefined) throw new Error(`No decider for ${command.kind}`);
    // The ids the decider made are kept on the receipt, so a repeat can answer with them after pruning.
    const made: string[] = [];
    const state = this.#state(db);
    const decided = decide(state, command, () => {
      const id = this.#newId();
      made.push(id);
      return id;
    });
    const decision = heldToSince(db, state, command, decided);
    const settle = db.prepare(
      `UPDATE receipts SET status = ?, error = ?, result_sequence = ?, made_json = ?,
         refused_for = ?, refused_kind = ?, refused_detail_json = ? WHERE command_id = ?`,
    );
    if ("refused" in decision) {
      const { refused, refusedFor = null, refusedKind = null, refusedDetail } = decision;
      const head = log.headSequence(db);
      const detail = refusedDetail === undefined ? null : JSON.stringify(refusedDetail);
      settle.run("refused", refused, head, "[]", refusedFor, refusedKind, detail, command.id);
      return {
        result: { committed: true, receipt: this.#receipt(command.id), events: [] },
        queued: false,
      };
    }
    made.unshift(...(decision.made ?? []));
    if (decision.seal !== undefined) {
      const sealed = SEALS[command.kind];
      if (sealed === undefined) throw new Error(`${command.kind} can't settle a command`);
      // Settled before it came: a command under that id, arriving later, is given this refusal.
      db.prepare(
        `INSERT INTO receipts (command_id, kind, accepted_at, result_sequence, status, error)
         VALUES (?, ?, ?, ?, 'refused', ?)`,
      ).run(decision.seal, sealed.kind, command.at, log.headSequence(db), sealed.line);
    }
    const helpers = helperChanges(db, state, decision.events, command, this.#newId);
    if (helpers) {
      decision.events.push(...helpers.events);
      decision.effects.push(...helpers.effects);
    }
    const unmarked = sentUnmarked(command, decision.events);
    const using = chatsStillUsing(state, decision.events, unmarked);
    const cards = cardsOverAccounts(state, decision.events);
    const changed = [
      ...settingsChanged(state, command, decision.events),
      ...botsDeleted(state, command, decision.events),
    ];
    // Who sent a client's messages and routines is the server's word, never the payload's.
    const team = state.team();
    const events = [...decision.events, ...changed].map((event) =>
      this.#append(
        command,
        inItsTurn(state, command, stamped(command.kind, command.from, event, team)),
      ),
    );
    for (const event of helpers?.restored() ?? []) events.push(this.#append(command, event));
    // A line about words taken back goes as a waiting message does, so every app drops it.
    for (const { kind, taskId } of decision.events) {
      if (kind !== "turn.cancelled" || taskId == null || !state.team()) continue;
      const lineId = untrueEnding(state, taskId);
      if (lineId === undefined) continue;
      const payload = { turnId: lineId, messageId: lineId };
      events.push(this.#append(command, { kind, taskId, payload }));
      if (state.usesOwnersAccounts(state.task(taskId)?.botId ?? "")) using.push(taskId);
    }
    for (const taskId of using) {
      const ended = accountsEnded(state, taskId, command.kind === "request.answer");
      if (ended === undefined) continue;
      const ordinal = (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1;
      const said = { messageId: this.#newId(), role: "system", status: "whole", ordinal, ...ended };
      events.push(this.#append(command, { kind: "message.sent", taskId, payload: said }));
    }
    events.push(...accountsClosedOn(state, cards).map((event) => this.#append(command, event)));
    // Whatever ended a bot's access to save drafts closes the cards that wait on it, in the same
    // commit: no yes is taken from here, whatever is granted later. One answered already is not open.
    events.push(
      ...state.draftsWithoutAccess().map((card) => this.#append(command, draftAccessEnded(card))),
    );
    // An email's card that ended without its email going keeps no files, in the same commit.
    events.push(...endedCardFiles(db, events).map((event) => this.#append(command, event)));
    if (command.kind === "connection.record") bindConnectionSubject(db, command.payload);
    // The access log's own entries follow the cards this settled, in the same commit.
    if (command.kind === "mail.restarted") access.settleSends(db);
    markClientUse(db, command, events);
    let privateAnswer: PrivateAnswer | undefined;
    for (const effect of decision.effects) {
      if (effect.kind === "bot.remove") effect.payload.removedBy = command.deviceId ?? "owner";
      const effectId = this.#newId();
      enqueueEffect(db, effectId, command.id, effect, command.at);
      const { payload, privateAnswer: answer } = effect;
      if (answer !== undefined) privateAnswer = { effectId, payload, answer };
    }
    settle.run(
      "accepted",
      null,
      log.headSequence(db),
      JSON.stringify(made),
      null,
      null,
      null,
      command.id,
    );
    return {
      result: { committed: true, receipt: this.#receipt(command.id), events },
      queued: decision.effects.length > 0,
      ...(privateAnswer && { privateAnswer }),
    };
  }

  #append(command: Command, event: NewEvent): StoredEvent {
    const project = this.#projectors[event.kind];
    if (project === undefined) throw new Error(`No projector for ${event.kind}`);
    const row = this.#db
      .prepare(
        `INSERT INTO events (event_id, command_id, task_id, kind, occurred_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        this.#newId(),
        command.id,
        event.taskId ?? null,
        event.kind,
        command.at,
        JSON.stringify(event.payload),
      );
    if (row === undefined) throw new Error("The event was not stored.");
    const stored = log.toEvent(row);
    // Capture the affected accounts before the projector clears their grants.
    if (event.kind === "bot.settled" && event.payload.status === "removed")
      access.logRemoval(
        this.#db,
        String(event.payload.botId),
        String(command.payload.removedBy ?? "owner"),
      );
    if (event.kind === "task.deleted") access.keepMayHaveGone(this.#db, String(event.taskId));
    project(this.#db, stored, event.beside ?? {});
    return stored;
  }

  #receipt(commandId: string): Receipt {
    const row = this.#db.prepare("SELECT * FROM receipts WHERE command_id = ?").get(commandId);
    if (row === undefined) throw new Error(`No receipt for ${commandId}`);
    return toReceipt(row);
  }

  /** Delivers in sequence order, one at a time, even when a listener commits in turn. */
  #announce(events: StoredEvent[]): void {
    this.#outbox.push(...events);
    if (this.#delivering) return;
    this.#delivering = true;
    try {
      for (let event = this.#outbox.shift(); event; event = this.#outbox.shift()) {
        for (const listener of [...this.#listeners]) {
          try {
            listener(event);
          } catch (error) {
            // The commit stands; a listener's failure is reported, not returned as the commit's.
            queueMicrotask(() => {
              throw error;
            });
          }
        }
      }
    } finally {
      this.#delivering = false;
    }
  }
}
