// The commands, reads and calls waiting for the engine's answer, each under its own id. The engine
// decides a command id once, so one whose answer a drop cut off is sent again, once, under the same
// id; a call writes outside the record, so it is never sent twice.
import {
  ENGINE_AWAY,
  refusedWeekLimit,
  type ConnectionState,
  type KeyMissing,
  type MarkMissing,
  type RefusedLinkState,
  type WeekLimitRefused,
} from "@clawtrate/core";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { MARK_WORDS } from "@clawtrate/engine/mark-words";
import {
  ASK_END_KINDS,
  FAULT_LINE,
  FAULT_UNKNOWN,
  isConnectionRefusal,
  LINK_ARCHIVED,
  LINK_GONE,
  type AppRecord,
  type AskEndKind,
  type BotEdit,
  type ClientFrame,
  type Payload,
  type RefusalKind,
  type ServerFrame,
} from "@clawtrate/engine/wire";
import { NotAvailable, OutcomeUnknownError, ReadCutOff } from "./errors.ts";

export const NOT_CONNECTED = ENGINE_AWAY;
/** A command sent once under its own id while one under that id still waits: it never goes. */
export const ALREADY_WAITING = "That is already waiting for the engine's answer.";

/**
 * The engine refused a command, a read or a call, in its own words; `taskId` when it was refused
 * for one task the command named (a link a message can't make), as the command named it, and with
 * it `linkState` when that task is archived or gone; `kind` when the engine said what the refusal
 * is about (`RefusalKind` for a command or an Undo, or `AskEndKind` for a question);
 * `connectionId` with a Google sign-in's `already-connected`, the account row the engine already
 * keeps; `weekLimit` when it was new work, refused at its bot's weekly limit; `oldest` with a page
 * of a task's history too large to send, the id of its oldest message.
 */
export class EngineRefusal extends Error {
  readonly reason: string;
  // Plain fields, not `declare`: the phone's bundler (Babel) refuses `declare` on a class field.
  readonly taskId: string | undefined;
  readonly linkState: RefusedLinkState | undefined;
  readonly kind: RefusalKind | AskEndKind | undefined;
  readonly connectionId: string | undefined;
  readonly weekLimit: WeekLimitRefused | undefined;
  readonly briefId: string | undefined;
  readonly oldest: string | undefined;
  /** With `oldest`, for a page read downwards: the place of the last message it would have had. */
  readonly through: number | undefined;
  /** With `app-record-changed`: the record that moved on, as it is now. */
  readonly record: { id: string; now: AppRecord | null } | undefined;

  constructor(
    reason: string,
    taskId?: string,
    linkState?: RefusedLinkState,
    kind?: RefusalKind | AskEndKind,
    connectionId?: string,
    weekLimit?: WeekLimitRefused,
    oldest?: string,
    record?: { id: string; now: AppRecord | null },
    through?: number,
    briefId?: string,
  ) {
    super(reason);
    this.name = "EngineRefusal";
    this.reason = reason;
    this.taskId = taskId;
    this.linkState = taskId === undefined ? undefined : linkState;
    this.kind = kind;
    this.connectionId = kind === "already-connected" ? connectionId : undefined;
    this.weekLimit = weekLimit;
    this.oldest = oldest;
    this.record = record;
    this.through = through;
    this.briefId = briefId;
  }
}

/** A result frame's `kind`, only one this client knows: a newer engine's other kinds are dropped. */
const kindOf = (kind: unknown): RefusalKind | undefined =>
  kind === "active-run" ||
  kind === "new-messages" ||
  kind === "bot-kept" ||
  kind === "undo-blocked" ||
  kind === "undo-rules-full" ||
  kind === "undo-unfinished" ||
  kind === "undo-unknown" ||
  kind === "group-unavailable" ||
  kind === "app-record-changed"
    ? kind
    : undefined;

/**
 * What the engine said of a request that failed. One from before `FAULT_LINE` says "failed" alone,
 * and may have kept a write all the same: only a read changed nothing.
 */
const saidOf = (reason: string, t: Request["t"]): string =>
  reason !== "failed" ? reason : t === "read" ? FAULT_LINE : FAULT_UNKNOWN;

/** What has become of a task a link is refused for, by the engine's own sentence for it. */
export const linkStateOf = (reason: string): RefusedLinkState | undefined =>
  reason === LINK_ARCHIVED ? "archived" : reason === LINK_GONE ? "gone" : undefined;

/** What a refusal says of the engine's own key, by the engine's own sentence; undefined for any other. */
export function keyMissing(error: unknown): KeyMissing | undefined {
  const reason = error instanceof EngineRefusal ? error.reason : undefined;
  if (reason === KEY_GONE) return { kind: "no-key", why: "gone" };
  return reason === KEY_UNREADABLE ? { kind: "no-key", why: "unreadable" } : undefined;
}

/** Why no device can be marked as the owner's there, by the engine's own sentence, as above. */
export function markMissing(error: unknown): MarkMissing | undefined {
  const reason = error instanceof EngineRefusal ? error.reason : undefined;
  if (reason === MARK_WORDS.unconfirmable) return { kind: "no-mark", why: "unconfirmable" };
  return reason === MARK_WORDS.notAdministrator
    ? { kind: "no-mark", why: "not-administrator" }
    : undefined;
}

/** A request's id, and how many times it went out: what its caller knows of where it is. */
export type Went = { id: string | null; sends: number };

/**
 * A command the engine took: the sequence it reached, the ids it made, in order, and when it took
 * it (`at`, none from an engine before it). `committed` false: it had taken one under this id
 * before, and this is that one's answer. `runOutcome`: what a `checkin.run` did, when the engine
 * said one this client knows.
 */
export type Committed = {
  sequence: number;
  made: string[];
  at?: number;
  committed?: false;
  runOutcome?: "sent" | "skipped-busy";
};

type Request = Extract<ClientFrame, { t: "command" | "read" | "call" }>;

/**
 * A command or call longer than this can take a slow connection seconds to carry: over four at
 * 30 kbit/s. What is sent behind it, and its answer, wait for it.
 */
export const LARGE_FRAME_CHARS = 16 * 1024;

type Support = Pick<
  ConnectionState,
  | "replyQuotes"
  | "briefs"
  | "briefRoutines"
  | "routineGuards"
  | "routineFiles"
  | "routineSkip"
  | "proposalReceipts"
  | "botTeamProposals"
  | "botTeamPause"
  | "botEdits"
  | "queueSends"
  | "sendsAsRun"
  | "copySource"
  | "retryTargets"
> & { repeatsSince?: boolean };

/** Commands that set something to what was pressed, whatever it is by the time they arrive. */
const SETTINGS = new Set([
  ...["bot.update", "bot.relocate", "settings.set", "owner.name.set", "person.role.set"],
  ...["checkin.enable", "checkin.disable", "checkin.update"],
  ...["task.archive", "task.restore", "task.rename", "task.pin", "task.model.set"],
  ...["app.rename", "app.pin", "app.access.set", "app.version.use", "app.remove", "app.restore"],
  ...["botTeam.remove", "botTeam.restore", "subscription.rename", "subscription.default.set"],
]);
/** Fields that already hold a command to what the person saw. */
const HELD = ["effortWas", "labelWas", "was", "seen", "ifChange", "removedAt"];

/**
 * Whether it could put back an old choice. A list's `edit` changes only what was pressed in it, but
 * for the folders a bot may write in, which it gives whole.
 */
const overwrites = ({ kind, payload }: Pick<Request, "kind" | "payload">): boolean => {
  const edit = payload.edit as BotEdit | undefined;
  return SETTINGS.has(kind) && (edit === undefined || edit.rules?.writeOnly !== undefined);
};

/** A command may already have taken effect. Never try it again where its fields would be ignored. */
export function canRepeat(
  {
    frame: { kind, payload },
    sentWithBriefRoutines,
  }: Pick<Pending, "sentWithBriefRoutines"> & {
    frame: Pick<Request, "kind" | "payload">;
  },
  now: Support,
): boolean {
  // Sent again, any of these would also end a run that started since.
  if (kind === "botTeam.stop" || kind === "bot.make.undo") return false;
  if (kind === "task.archive" && payload.stop === true) return false;
  // The engine alone can tell whether it was changed since, in the write itself (#8480).
  if (
    overwrites({ kind, payload }) &&
    now.repeatsSince !== true &&
    HELD.every((field) => payload[field] === undefined)
  )
    return false;
  if (payload.copySource !== undefined && now.copySource !== true) return false;
  // A message asked to wait would steer on an engine that ignores `queue`.
  if (kind === "message.send" && payload.queue === true && now.queueSends !== true) return false;
  // One held to its failed run's plan and computer would run wherever its bot is now.
  if (kind === "message.send" && payload.retryOn !== undefined && now.retryTargets !== true)
    return false;
  if (kind === "message.send" && payload.asRun !== undefined && now.sendsAsRun !== true)
    return false;
  if (kind === "message.send" && Array.isArray(payload.quotes) && payload.quotes.length)
    return now.replyQuotes === true;
  if (kind === "bot.update" && payload.edit !== undefined) return now.botEdits === true;
  if (kind === "checkin.skip") return now.routineSkip === true;
  if (
    (kind === "checkin.update" || kind === "checkin.remove") &&
    payload.ifChange !== undefined &&
    now.routineGuards !== true
  )
    return false;
  if (kind === "botTeam.pause") return now.botTeamPause === true;
  // A bot team saved from its card goes only where the card's receipt is written with it.
  if (kind === "botTeam.create" || kind === "botTeam.update")
    return payload.proposal === undefined || now.botTeamProposals === true;
  if (kind !== "checkin.create" && kind !== "checkin.update") return true;
  // A press on a proposal's card goes only where its receipt is written with it.
  if (payload.proposal !== undefined && now.proposalReceipts !== true) return false;
  // An engine that doesn't keep a routine's files would save it without them.
  if (payload.files !== undefined && now.routineFiles !== true) return false;
  const { purpose, reads, deliver, taskId } = payload;
  if (purpose !== "brief" && reads === undefined && deliver === undefined) return true;
  if (now.briefs !== true) return false;
  if (now.briefRoutines === true) return true;
  if (taskId !== undefined) return false;
  // Older engines can keep a delivery choice without honouring it. A retry must not lose
  // the promise that this brief stays off the phone.
  const quiet =
    typeof deliver === "object" &&
    deliver !== null &&
    "phone" in deliver &&
    deliver.phone === false;
  return !quiet || sentWithBriefRoutines === false;
}

interface Pending {
  frame: Request;
  /** The last sequence the shell had as it was asked. */
  since?: number;
  /** The first welcome at send time. A change of address can reset the connection before retry. */
  sentWithBriefRoutines?: boolean | undefined;
  /** Its id, and how many times it went out. */
  went: Went;
  /** A read sent once: never kept for a later connection, and never sent again. */
  once: boolean;
  /**
   * A command sent once under its caller's id (`addOnce`, `addMessage`): never kept for a later connection and
   * never sent again; once it went, any end of its connection leaves its outcome unknown.
   */
  oneShot?: true;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

export function createRequests(
  prefix: string,
  support: () => Support = () => ({}),
  seen: () => number = () => 0,
) {
  const pending = new Map<string, Pending>();
  let count = 0;

  /**
   * Every request `keep` does not take fails: one that went out may have taken effect. A read sent
   * once is cut off, whatever `keep` says: it is never sent again.
   */
  const fail = (keep: (entry: Pending) => boolean = () => false) => {
    for (const [id, entry] of pending) {
      if (!entry.once && entry.oneShot !== true && keep(entry)) continue;
      pending.delete(id);
      entry.reject(
        entry.once
          ? new ReadCutOff()
          : entry.went.sends > 0
            ? new OutcomeUnknownError()
            : new Error(NOT_CONNECTED),
      );
    }
  };

  return {
    /**
     * A new request; `send` gives it to the socket when one is ready. A read the socket didn't take
     * waits for the next connection. A command or call it didn't take fails at once, not
     * connected, and is never kept to go later: nothing changes on an engine without a press made
     * while it is there. `went`, when given, is kept up to date with its id and how many times it
     * went out. A read `once` goes now or not at all: one the socket didn't take fails at once, not
     * connected, and one that went is never sent again.
     */
    add(
      t: Request["t"],
      kind: string,
      payload: Payload,
      send: ((frame: Request) => boolean) | null,
      went: Went = { id: null, sends: 0 },
      once = false,
    ) {
      return new Promise<unknown>((resolve, reject) => {
        if (send === null) return reject(new Error(NOT_CONNECTED));
        const frame = { t, id: went.id ?? `${prefix}:${++count}`, kind, payload };
        went.id = frame.id;
        const entry: Pending = {
          frame,
          since: seen(),
          went,
          once,
          resolve,
          reject,
          sentWithBriefRoutines: support().briefRoutines,
        };
        pending.set(frame.id, entry);
        let taken: boolean;
        try {
          taken = send(frame);
        } catch {
          taken = false;
          if (t === "read") {
            pending.delete(frame.id);
            return reject(new Error(NOT_CONNECTED));
          }
        }
        if (taken) went.sends = 1;
        else if (t !== "read" || once) {
          pending.delete(frame.id);
          reject(new Error(NOT_CONNECTED));
        }
      });
    },
    /**
     * A command that goes now, once, under its caller's own `id`: one the socket didn't take, or
     * whose id still waits, fails at once and never goes. One that went is never sent again, here
     * or on a later connection: any end of its connection before its answer, a silence, another
     * engine or the end of the client, leaves its outcome unknown.
     */
    addOnce(
      kind: string,
      payload: Payload,
      id: string,
      send: ((frame: Request) => boolean) | null,
      signal?: AbortSignal,
    ) {
      let detach: (() => void) | undefined;
      const asked = new Promise<unknown>((resolve, reject) => {
        if (signal?.aborted) return reject(new OutcomeUnknownError());
        if (send === null) return reject(new Error(NOT_CONNECTED));
        if (pending.has(id)) return reject(new Error(ALREADY_WAITING));
        const frame: Request = { t: "command", id, kind, payload };
        const went: Went = { id, sends: 0 };
        pending.set(id, { frame, went, once: false, oneShot: true, resolve, reject });
        if (signal) {
          const stop = () => {
            if (pending.get(id)?.went !== went) return;
            pending.delete(id);
            reject(new OutcomeUnknownError());
          };
          signal.addEventListener("abort", stop, { once: true });
          detach = () => signal.removeEventListener("abort", stop);
        }
        let taken: boolean;
        try {
          taken = send(frame);
        } catch {
          taken = false;
        }
        if (taken) went.sends = 1;
        else {
          pending.delete(id);
          reject(new Error(NOT_CONNECTED));
        }
      });
      return detach ? asked.finally(detach) : asked;
    },
    /**
     * A person's message, under its own id: it goes now, and any end of its connection ends it here
     * with its outcome unknown. Its sender sends the same command again, once it knows that it may.
     */
    addMessage(
      kind: string,
      payload: Payload,
      went: { id: string; sends: number },
      send: ((frame: Request) => boolean) | null,
    ) {
      return new Promise<unknown>((resolve, reject) => {
        if (send === null) return reject(new Error(NOT_CONNECTED));
        const frame: Request = { t: "command", id: went.id, kind, payload };
        pending.set(frame.id, { frame, went, once: false, oneShot: true, resolve, reject });
        let taken: boolean;
        try {
          taken = send(frame);
        } catch {
          taken = false;
        }
        if (taken) went.sends += 1;
        else {
          pending.delete(frame.id);
          reject(new Error(NOT_CONNECTED));
        }
      });
    },
    /** On a new connection, repeat only requests that still mean the same thing. */
    resend(send: (frame: Request) => void, now: Support) {
      for (const entry of pending.values()) {
        if (entry.once || entry.oneShot === true) continue;
        if (!canRepeat(entry, now)) {
          pending.delete(entry.frame.id);
          entry.reject(new OutcomeUnknownError());
          continue;
        }
        const { frame, since } = entry;
        const held = now.repeatsSince === true && overwrites(frame);
        send(held ? ({ ...frame, since } as Request) : frame);
        entry.went.sends += 1;
      }
    },
    /** After a drop: what went twice, or a call that went at all, will never be known. */
    dropped: () => fail((entry) => entry.went.sends < (entry.frame.t === "call" ? 1 : 2)),
    /**
     * After the engine went silent (#2576): a command or call that went is never known and never
     * goes again, under any id, since the engine may have taken it before it stopped answering; a
     * read that went once may go once more.
     */
    silenced: () => fail((entry) => entry.frame.t === "read" && entry.went.sends < 2),
    /**
     * Whether a large command or call, or a piece of a file, went out and has no answer yet: the
     * connection may be slow. A piece counts whatever its size, as it is smaller the slower it goes.
     */
    carriesLarge: () =>
      [...pending.values()].some(
        ({ frame, went }) =>
          went.sends > 0 &&
          frame.t !== "read" &&
          (frame.kind === "file.put.piece" || JSON.stringify(frame).length > LARGE_FRAME_CHARS),
      ),
    /** Whether a read went out and has no answer yet. */
    reads: () =>
      [...pending.values()].some(({ frame, went }) => went.sends > 0 && frame.t === "read"),
    /** The connection ended for good. */
    fail: () => fail(),
    /** Another engine answers: nothing meant for the old one is sent, whether it went or not. */
    forget() {
      for (const entry of pending.values())
        entry.reject(entry.once ? new ReadCutOff() : new OutcomeUnknownError());
      pending.clear();
    },
    settle(frame: Extract<ServerFrame, { t: "result" | "answer" }>) {
      const entry = pending.get(frame.id);
      if (entry === undefined) return;
      pending.delete(frame.id);
      if (!frame.ok) {
        const unknown = frame.reason === `unknown ${entry.frame.t}`;
        if (unknown) return entry.reject(new NotAvailable());
        if (frame.t === "result" && frame.kind === "unconfirmed")
          return entry.reject(new OutcomeUnknownError());
        const taskId = frame.t === "result" ? frame.taskId : undefined;
        const kind =
          frame.t === "result"
            ? kindOf(frame.kind)
            : isConnectionRefusal(frame.kind) && entry.frame.kind.startsWith("connection.")
              ? frame.kind
              : frame.kind === "undo-unfinished" || frame.kind === "own-skill"
                ? frame.kind
                : ASK_END_KINDS.find((known) => known === frame.kind);
        const connectionId =
          frame.t === "answer" && typeof frame.connectionId === "string"
            ? frame.connectionId
            : undefined;
        const oldest =
          frame.t === "answer" && typeof frame.oldest === "string" ? frame.oldest : undefined;
        const weekLimit =
          frame.t === "result" && frame.kind === "week-limit" ? refusedWeekLimit(frame) : null;
        return entry.reject(
          new EngineRefusal(
            saidOf(frame.reason, entry.frame.t),
            taskId,
            linkStateOf(frame.reason),
            kind,
            connectionId,
            weekLimit ?? undefined,
            oldest,
            frame.t === "result" && frame.recordId !== undefined && frame.record !== undefined
              ? { id: frame.recordId, now: frame.record }
              : undefined,
            frame.t === "answer" && typeof frame.through === "number" ? frame.through : undefined,
            frame.t === "result" && typeof frame.briefId === "string" ? frame.briefId : undefined,
          ),
        );
      }
      if (frame.t === "answer") return entry.resolve(frame.value);
      const { sequence, made, at, committed, runOutcome } = frame;
      entry.resolve({
        ...(at === undefined ? { sequence, made } : { sequence, made, at }),
        ...(committed === false && { committed }),
        ...((runOutcome === "sent" || runOutcome === "skipped-busy") && { runOutcome }),
      });
    },
  };
}
