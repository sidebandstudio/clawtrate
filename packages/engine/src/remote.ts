// The home's side of a turn on a machine bots work on (`docs/design/machines.md` §2). The runner
// opens a session with `adapter`, as with any agent; each call goes to the machine over its socket,
// and what the machine's program reports comes back as the session's events. Nothing sent there
// names a folder, an environment, a program home, a subscription's sign-in or a token: the machine
// runs its own program with its own sign-in (`work.ts`). The engine's tools reach this engine back
// through `tool` frames, which this side answers with the session's token, kept here.
import { isPlainlyShown } from "@clawtrate/agents/text";
import { createHash, randomUUID } from "node:crypto";
import { request } from "node:http";
import { isDeepStrictEqual } from "node:util";
import {
  asksNotYet,
  blockedBy,
  AsksNotYetError,
  CantAskEveryTimeError,
  RULES_NOT_TAKEN,
  RulesNotTakenError,
  CARD_TEXT_MAX_CHARS,
  ENGINE_PROOF_MAX_CHARS,
  ENGINE_TICKET,
  ASK_PARTS,
  FOLDER_PARTS,
  FolderSettingsError,
  isAboutOffers,
  settingsRefusalOf,
  ENGINE_TICKET_ARGUMENT,
  PROGRAM_NEEDS,
  ProgramNeedsError,
  TOOLS_MAX,
  untriedOf,
  UntriedVersionError,
  tokensUsed,
  usageCount,
} from "@clawtrate/agents";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentEvent,
  AgentModel,
  AgentSession,
  BotRules,
  OpenSessionInput,
  PermissionMode,
  RequestAction,
  SessionEvent,
  ToolServer,
  TurnFile,
} from "@clawtrate/agents";
import { shellModels, shownModels, withKnownPrices, type KeptModel } from "./agents/models.ts";
import { FOLLOW_LOOK_MS, LOOK_DEADLINE_MS } from "./agents/setup.ts";
import { PLAIN_NAME } from "./bots/files.ts";
import type { GivenReference } from "./bots/references.ts";
import {
  type FileToCarry,
  MAX_CARRY_BYTES,
  type NotCarried,
  NotCarriedError,
  notCarriedOf,
  sendParts,
} from "./carry.ts";
import {
  MOVE_BYTES_MAX,
  MOVE_NOT_ALLOWED,
  MOVE_NOT_TAKEN,
  MOVE_TOO_LARGE,
  MoveRefused,
  type ArrivingChats,
} from "./move.ts";
import {
  dailyCount,
  NotTakenError,
  type OfferedFile,
  offeredOf,
  TAKE_MS,
  takeParts,
} from "./offer.ts";
import { messagesOf, onlyDiscovery } from "./tool-proxy.ts";
import {
  CALL_ASKS_HEADER,
  CALL_OFFER_HEADER,
  CALL_TURN_HEADER,
  MAX_TOOL_REQUEST_BYTES,
  NAME_CHARS,
} from "./tools/server.ts";
import type { Payload } from "./types.ts";
import {
  isOffered,
  type AgentState,
  type AsksNotYetThere,
  type BotAgent,
  type MachineModels,
} from "./wire/frames.ts";

/** A machine's socket, as the server holds it: what it says, and its end. */
export interface MachineLink {
  receive(body: Payload): void;
  /** Its socket answered a ping, with the value that one had. */
  answered(value: string): void;
  close(): void;
}

/** What one remote session is opened for: the bot, its agent, and the turn's subscription. */
export interface RemoteFor {
  readonly botId: string;
  readonly agent: string;
  readonly subscription: string;
  readonly references?: readonly GivenReference[];
}

export interface MachineHub {
  /**
   * The server's: a machine's session said hello on a socket, which `send` writes to and `ping`
   * pings with a value.
   */
  link(
    machineId: string,
    send: (body: Payload) => void,
    ping?: (value: string) => void,
  ): MachineLink;
  /**
   * The runner's: the machine's agent, once the machine is linked and has said what its agents
   * can do; undefined until then.
   */
  adapter(machineId: string, asked: RemoteFor): AgentAdapter | undefined;
  /** Never while two computers have connected on its join, nor is it `connected` then. */
  linked(machineId: string): boolean;
  /** A session of the machine's is open, whether or not it has said what its agents can do yet. */
  connected(machineId: string): boolean;
  /**
   * Whether the machine offers a file its bot sends, as it last said, also while it is away: a bot
   * there is given `send_file` only then. Undefined for one that hasn't said since this engine started.
   */
  sendsFiles(machineId: string): boolean | undefined;
  /** Whether it last said it knows files another bot sent from ones the person sent. */
  takesBotFiles(machineId: string): boolean;
  /** The tool endpoint's: the file a call from a machine names, by the word it came with. */
  offered(word: string): OfferedFile | undefined;
  /**
   * The state of each agent's own sign-in there, by kind, as the machine last said it on a link
   * that is ready; undefined while none is, or while it has said none, as an older build. An
   * agent it said nothing of is left out.
   */
  signIns(machineId: string): Readonly<Record<string, SignInState>> | undefined;
  /**
   * The models `agent`'s program there lists, as the machine last said, also while it is away, held
   * to the limits of a program's list here (`shellModels`). Undefined for one that hasn't said since
   * this engine started, as an older build. With `thisLink`, only a list given on the current
   * link counts: the previous link's list must never clear a chat's choice.
   */
  models(machineId: string, agent: string, thisLink?: boolean): readonly KeptModel[] | undefined;
  /**
   * All it said of them, as an app shows them, with a mark that is another whenever they are.
   * Undefined while there is none.
   */
  allModels(machineId: string): MachineModels | undefined;
  /**
   * Asks a linked machine that says its sign-ins to look at them again, and settles once it has
   * said them, or after `LOOK_DEADLINE_MS`, or once its link is gone: what it said is then
   * `signIns`. At once for a machine not linked or that says none. True only when it said them.
   * `first` also waits for a machine's first report. `fresh` needs a check begun after the request.
   */
  look(machineId: string, wait?: "first" | "fresh"): Promise<boolean>;
  /** Which agents' bots can't ask before changes there yet, as it last said, also while it is away. */
  asksNotYet(machineId: string): AsksNotYetThere | undefined;
  /** Drops what a machine said, once it no longer works for this engine. */
  forget(machineId: string): void;
  /**
   * Whether the machine's program for `agent` can be held to ask before every change, as a turn
   * with a Member's words needs, by what it last said; one that doesn't say it tells its program
   * to (`asksWhenTold`), as one on an earlier version, can't. "needs-update": only a newer version
   * of that program can. Undefined while it isn't linked, when its turns wait and it is asked
   * before they run, and while it doesn't know.
   */
  canAskEveryTime(machineId: string, agent: string): boolean | "needs-update" | undefined;
  /**
   * The same, a machine that didn't say yes having looked at its program again first, as `look`
   * waits: it goes by the program's version. One that looked in the last `FOLLOW_LOOK_MS` isn't
   * asked again.
   */
  canAskEveryTimeNow(machineId: string, agent: string): Promise<void>;
  /**
   * A person's: lets the machine, on the link it has now, bring at most `bots` of its own engine's
   * bots here, for `MOVE_ALLOW_MS` from now and from each part that lands since, and never past
   * `MOVE_ALLOW_MAX_MS` from now. False when it isn't linked.
   */
  allowMoves(machineId: string, bots: number): boolean;
  /** The current connection and the number allowed on it, even before the first bot lands. */
  moveLink(machineId: string): { id: string; bots?: number } | undefined;
  /**
   * The machine brings its own engine's bots here now: a part has landed on the link it has now,
   * in an allowing that hasn't run out. It ends with the link, which a move closes once it ends or
   * stops, and with this engine.
   */
  bringing(machineId: string): boolean;
  /** Whether a machine's open link still brings messages of the task, while it is allowed to. */
  chatArriving(taskId: string): boolean;
  /** `listener` is called when an allowance or `bringing` may have changed. */
  subscribe(listener: () => void): () => void;
  /**
   * The runner's: the socket `session` was opened on closed while it was open, so how its turn
   * ended there can't be known, even when its machine has linked again since.
   */
  dropped(session: AgentSession): boolean;
  /**
   * Whether the session closed here while it ran no turn, as its machine had linked again on
   * another socket. Its own link may still be open, so this says nothing of a turn given to it: one
   * not given yet goes back to waiting for the machine.
   */
  cut(session: AgentSession): boolean;
  /**
   * The runner's: puts copies of the next turn's `files` in the bot's folder there, one message's
   * at a time on its machine's link, and resolves with them as that turn names them. All of them
   * or none, with a `FilesNotSentError` that says why. It ends with `signal`, and with the session,
   * and then nothing half sent is left there.
   */
  carry(
    session: AgentSession,
    files: readonly FileToCarry[],
    signal: AbortSignal,
    fromBot?: boolean,
  ): Promise<TurnFile[]>;
}

/** A sign-in's state on a machine, as its own look of its program found it. */
export type SignInState = Exclude<AgentState, "looking">;
const SIGN_IN_STATES: readonly string[] = [
  "ready",
  "needs-plan",
  "not-signed-in",
  "not-found",
  "unchecked",
  "unknown",
] satisfies SignInState[];

export { REMOTE_TURNS_OFF } from "./bots/bot.ts";
/** How long a person's allowing a machine to bring bots lasts, from it and from each part since. */
export const MOVE_ALLOW_MS = 15 * 60_000;
/** How long it lasts at most, however many parts land. */
export const MOVE_ALLOW_MAX_MS = 60 * 60_000;
/** The most bots one allowing lets a machine bring. */
export const MOVE_BOTS_MAX = 100;

/** Why a turn with files doesn't run on a machine whose engine is from before it took them. */
export const NO_FILES_THERE = "Files can't go with a message to a bot on another machine yet.";
/** A computer bots work on whose name isn't known, where a sentence names it mid-way. */
const THAT_COMPUTER = "the computer this bot works on";
const MB = 1024 * 1024;
/** Files that didn't go with their turn to a machine: why, and the name of the one it was for. */
export class FilesNotSentError extends Error {
  readonly why: NotCarried | "too-old" | "too-large";
  readonly file: string;

  constructor(why: FilesNotSentError["why"], file = "") {
    super("The files did not go with the message.");
    this.why = why;
    this.file = file;
  }

  /** What the person is told, with the machine by its name. */
  line(machine = THAT_COMPUTER): string {
    switch (this.why) {
      case "too-old":
        return NO_FILES_THERE;
      case "too-large":
        return `These files are over ${MAX_CARRY_BYTES / MB} MB together. That's the most you can send at once to a bot on another computer.`;
      case "changed":
      case "not-whole":
        return `${this.file} didn't arrive whole on ${machine}. Send the message again.`;
      case "not-placed":
        return `${this.file} couldn't be saved in this bot's folder on ${machine}. Send the message again.`;
      case "no-room":
        return `There isn't enough free space on ${machine} for ${this.file}.`;
    }
  }
}
/** Why a call there ended without its answer. */
export const MACHINE_GONE = "The machine this bot works on disconnected.";
/** A call there that ended as its machine's link closed, before it was answered. */
export class MachineGoneError extends Error {
  constructor() {
    super(MACHINE_GONE);
  }
}
/**
 * A call there its machine refused for a rule of the bot's that its program there can't be held to:
 * its message is that machine's line, and `unheld` the tool servers it can't be held for. A machine
 * from before says the reason alone.
 */
export class RulesNotHeldThereError extends Error {
  readonly unheld: readonly string[];

  constructor(line: string, unheld: readonly string[] = []) {
    super(line);
    this.unheld = unheld;
  }
}
/** A machine bots work on whose name isn't known any more. */
export const ITS_MACHINE = "The machine this bot works on";
/**
 * Why a turn of `bot` there ended whose machine's socket closed before its end was known (#2532). It
 * may have done some or all of the work, so sent again it could do that twice.
 */
export const cutOffLine = (bot: string, machine = ITS_MACHINE): string =>
  `${machine} disconnected. We couldn't confirm how this run ended. ` +
  `Check what ${bot} did before you send it again.`;
/** Why a call there ended when the machine never answered it, such as one too old to run turns. */
export const NO_ANSWER_THERE = "The machine this bot works on didn't answer.";
/** Why a turn there failed that its machine said finished, never having said it took it. */
export const NEVER_STARTED =
  "The machine this bot works on said the run finished without starting it.";
/** Why a session's call ended when the session closed first. */
export const SESSION_CLOSED = "The bot's session on the machine it works on closed.";
/** A call the machine hasn't answered in this long ends: past any program's own start. */
export const CALL_WAIT_MS = 5 * 60_000;
/** Why a turn ended when its program asked for an approval too long to show here whole. */
export const ASK_UNSHOWN =
  "The bot asked something that can't be shown here, so its turn was stopped.";

const NO_CAPABILITIES: AgentCapabilities = {
  canSteer: false,
  canResumeAfterRestart: false,
  permissionModes: [],
  hasSpeedOption: false,
};
const MODES: readonly PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];
/** The headers of a tool request that reach this engine's endpoint; its own token is added here. */
const TOOL_HEADERS = ["content-type", "accept", "mcp-protocol-version"] as const;

/**
 * Hands a call to this engine's own endpoint, and waits as long as the answer takes: a call may wait
 * for a person, which `fetch` gives up on after five minutes.
 */
const askEndpoint = (
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
) =>
  new Promise<{ status: number; contentType: string | undefined; said: string }>((done, failed) => {
    const asked = request(url, { method: "POST", headers, signal, agent: false }, (answered) => {
      const parts: Buffer[] = [];
      answered.on("data", (part: Buffer) => parts.push(part));
      answered.on("error", failed);
      answered.on("end", () =>
        done({
          status: answered.statusCode!,
          contentType: answered.headers["content-type"],
          said: Buffer.concat(parts).toString("utf8"),
        }),
      );
    });
    asked.on("error", failed);
    asked.end(body);
  });
/** A session holds at most this many of the machine's tickets not yet used; the oldest go. */
const TICKETS_WAITING = 64;
/** At most this many events wait for a session's first listener. */
const UNHEARD_EVENTS = 64;
/** A line or a description a machine reports is at most this long, and an id or a name `NAME_CHARS`. */
export { NAME_CHARS };
export const LINE_CHARS = 4096;
/** An approval's prompt and command are shown whole up to this long, and refused past it. */
export const APPROVAL_CHARS = 32 * 1024;
/** A work item's detail is cut to this long. */
export const DETAIL_CHARS = 64 * 1024;
/** A message is at most this long, past the longest reply a program writes. */
export const MESSAGE_CHARS = 1024 * 1024;
/**
 * A turn takes at most this many messages, work items, approvals and questions, each counted once
 * however often it changes: one every 9 seconds for a whole day.
 */
export const SHOWN_A_TURN = 10_000;
/** At most this many of a turn's approvals and questions wait at once. */
export const OPEN_ASKS = 64;
/**
 * The runner writes at most this much of a turn to the record: what the machine sent, a streaming
 * reply each time it is written. A reply rewritten every 2 seconds as it streams counts each time,
 * so this sits far above what a turn's own words take.
 */
export const KEPT_A_TURN = 128 * 1024 * 1024;
/** Why a turn ended when its machine sent more than a turn takes, here or in the runner. */
export const SENT_TOO_MUCH =
  "The machine this bot works on sent more than a run can take, so the run was stopped.";
/** At most this many commands in one list, and options in one request. */
const MOST_COMMANDS = 512;
const MOST_OPTIONS = 16;
/** A request's action names at most this many files. */
const MOST_PATHS = 64;
/**
 * The record keeps what each of these says, whether a turn runs or not: a machine's link is heard
 * on at most this many of them a minute.
 */
const OUTSIDE_A_TURN = new Set(["commands", "tools", "notice", "limits"]);
export const OUTSIDE_A_TURN_A_MINUTE = 30;

const FAILURES = new Set([
  "usage_limit",
  "not_found",
  "not_signed_in",
  "process_ended",
  "busy",
  "other",
  "auth_required",
  "model_refused",
  "no_answer",
]);
const ITEM_KINDS = new Set(["command", "file_change", "search", "tool_call", "thinking", "other"]);
const ITEM_STATUSES = new Set(["running", "completed", "failed", "interrupted"]);

type Members = Record<string, unknown>;
const isObject = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isName = (value: unknown): value is string => isText(value) && value.length <= NAME_CHARS;
const isLine = (value: unknown): value is string => isText(value) && value.length <= LINE_CHARS;
const maybe = (value: unknown, fits: (value: unknown) => boolean): boolean =>
  value === undefined || fits(value);
const listOf = (value: unknown, fits: (each: Members) => boolean): boolean =>
  Array.isArray(value) && value.every((each) => isObject(each) && fits(each));

/** Whether a machine's event has the shape the runner reads: what doesn't is dropped. */
function fitsEvent(event: Members): boolean {
  const { turnId, id, responseId } = event;
  if (![turnId, id, responseId].every((each) => maybe(each, isName))) return false;
  switch (event.type) {
    case "session":
      return (
        ["starting", "ready", "closed"].includes(event.status as string) &&
        ["agentSessionId", "startupPhase", "model", "effort", "tier"].every((key) =>
          maybe(event[key], isName),
        )
      );
    case "turn_started":
      return isText(turnId);
    case "turn_settings":
      return isText(turnId) && maybe(event.model, isName) && maybe(event.effort, isName);
    case "message":
      return (
        isText(turnId) && isText(id) && isText(event.text) && typeof event.streaming === "boolean"
      );
    case "work_item":
      return (
        isText(turnId) &&
        isText(id) &&
        ITEM_KINDS.has(event.kind as string) &&
        ITEM_STATUSES.has(event.status as string) &&
        isText(event.title) &&
        maybe(event.within, isText) &&
        maybe(event.detail, isText) &&
        maybe(event.startedTaskId, isText) &&
        maybe(event.engineReceipt, isText) &&
        maybe(event.changes, (changes) =>
          listOf(
            changes,
            (change) =>
              isText(change.path) &&
              ["made", "changed", "removed"].includes(change.kind as string) &&
              maybe(change.applied, (applied) => applied === false),
          ),
        )
      );
    case "request":
      return (
        isText(turnId) &&
        isText(id) &&
        (event.kind === "question" || event.kind === "approval") &&
        isText(event.prompt) &&
        listOf(
          event.options,
          (option) =>
            isName(option.id) && isLine(option.label) && maybe(option.description, isText),
        ) &&
        (event.options as unknown[]).length <= MOST_OPTIONS &&
        ["open", "answered", "dismissed"].includes(event.status as string) &&
        maybe(event.itemId, isName) &&
        maybe(event.within, isText) &&
        maybe(event.text, (text) => isText(text) && text.length <= CARD_TEXT_MAX_CHARS) &&
        maybe(event.textCut, (cut) => cut === true) &&
        maybe(event.ruleAsked, (asked) => asked === true) &&
        maybe(event.secret, (secret) => secret === true) &&
        maybe(event.optionsOnly, (only) => only === true) &&
        maybe(event.several, (several) => several === true)
      );
    case "turn_ended": {
      if (!isText(turnId)) return false;
      if (event.outcome === "finished" || event.outcome === "stopped") return true;
      const { failure } = event;
      return (
        event.outcome === "failed" &&
        isObject(failure) &&
        FAILURES.has(failure.kind as string) &&
        ["message", "resetsAt", "choice", "step"].every((key) => maybe(failure[key], isText)) &&
        maybe(failure.requestLimit, (flag) => flag === true) &&
        maybe(failure.tooLong, (flag) => flag === true) &&
        maybe(failure.conversationGone, (flag) => flag === true) &&
        maybe(failure.acted, (flag) => flag === true) &&
        maybe(failure.rulesNotHeld, (flag) => flag === true) &&
        maybe(failure.folderChanged, (flag) => flag === true) &&
        maybe(failure.tooOldToAsk, (flag) => flag === true) &&
        maybe(failure.rulesNotTaken, (flag) => flag === true) &&
        maybe(failure.toolTwice, isName) &&
        maybe(failure.stillLoading, (flag) => flag === true) &&
        maybe(failure.rulesLeft, (flag) => flag === true) &&
        maybe(failure.rulesOverruled, (flag) => flag === true) &&
        maybe(failure.notChecked, (flag) => flag === true) &&
        maybe(failure.free, (flag) => flag === true) &&
        maybe(failure.tooOld, (flag) => flag === true) &&
        maybe(failure.withoutPlugins, (flag) => flag === true) &&
        (failure.kind !== "no_answer" || isText(failure.step))
      );
    }
    case "usage":
      return (
        isText(turnId) &&
        (event.of === "turn" || event.of === "conversation") &&
        usageCount(event.count) !== undefined &&
        maybe(event.atLeast, (tokens) => tokensUsed(tokens) !== undefined) &&
        maybe(event.covers, (covers) => covers === "whole" || covers === "part")
      );
    case "commands":
      return (
        listOf(
          event.commands,
          (command) =>
            isName(command.name) &&
            (command.kind === "command" || command.kind === "skill") &&
            maybe(command.description, isLine) &&
            maybe(command.hint, isLine),
        ) && (event.commands as unknown[]).length <= MOST_COMMANDS
      );
    case "tools":
      return [event.tools, event.unheld ?? [], event.unheldTools ?? []].every(
        (names) => Array.isArray(names) && names.length <= TOOLS_MAX && names.every(isName),
      );
    case "notice": {
      const { notice } = event;
      return (
        isObject(notice) &&
        ((notice.kind === "warning" && isLine(notice.text)) ||
          (notice.kind === "tool_server_failed" && isName(notice.name)) ||
          notice.kind === "folder_tools_off" ||
          notice.kind === "folder_asks_each" ||
          notice.kind === "file_unsaid" ||
          (notice.kind === "folder_settings_off" &&
            typeof notice.helpers === "boolean" &&
            isName(notice.mark) &&
            maybe(
              notice.missing,
              (missing) =>
                Array.isArray(missing) &&
                missing.length <= FOLDER_PARTS.length &&
                missing.every((part) => FOLDER_PARTS.includes(part)),
            ) &&
            maybe(notice.skills, (skills) => skills === "some" || skills === "all")) ||
          (notice.kind === "asks_without" &&
            Array.isArray(notice.parts) &&
            notice.parts.length > 0 &&
            notice.parts.length <= ASK_PARTS.length &&
            notice.parts.every((part) => ASK_PARTS.includes(part))) ||
          notice.kind === "engine_tools_ready")
      );
    }
    case "loading":
      return isText(turnId) && typeof event.loading === "boolean";
    case "limits":
      // The machine's own subscription's: the runner keeps none of it here.
      return isObject(event.limits);
    default:
      return false;
  }
}

/** `text` within `LINE_CHARS`: a longer one is cut between whole characters and ends with "…". */
const shortened = (text: string): string =>
  text.length <= LINE_CHARS
    ? text
    : `${text.slice(0, LINE_CHARS - 1).replace(/\p{Surrogate}$/u, "")}…`;

const ACTION_KINDS = new Set(["command", "file_change", "tool", "access"]);

/**
 * An approval's action, rebuilt from only what an adapter reports. Fields the engine's own cards
 * set, such as Mac access and installing the app, never come from a machine; undefined for one
 * that doesn't fit, which no card shows.
 */
function actionOf(value: unknown): RequestAction | undefined {
  if (!isObject(value) || !ACTION_KINDS.has(value.kind as string)) return undefined;
  const { command, paths, tool, reason, botReason, folder, place, exact, readScope } = value;
  const fits =
    maybe(command, (text) => isText(text) && text.length <= APPROVAL_CHARS) &&
    maybe(
      paths,
      (each) => Array.isArray(each) && each.length <= MOST_PATHS && each.every(isLine),
    ) &&
    maybe(tool, isName) &&
    maybe(reason, isText) &&
    maybe(botReason, (flag) => flag === true) &&
    maybe(folder, (path) => isText(path) && path.length <= APPROVAL_CHARS) &&
    maybe(
      place,
      (at) =>
        isObject(at) &&
        isLine(at.name) &&
        isLine(at.folder) &&
        maybe(at.search, (flag) => flag === true) &&
        maybe(at.asGiven, (flag) => flag === true),
    ) &&
    maybe(exact, (flag) => flag === true);
  if (!fits) return undefined;
  return {
    kind: value.kind as RequestAction["kind"],
    ...(command !== undefined && { command: command as string }),
    ...(paths !== undefined && { paths: [...(paths as string[])] }),
    ...(tool !== undefined && { tool: tool as string }),
    ...(value.kind === "tool" && isLine(value.server) && { server: value.server }),
    ...(reason !== undefined && { reason: shortened(reason as string) }),
    ...(reason !== undefined && botReason === true && { botReason }),
    ...(folder !== undefined && { folder: folder as string }),
    ...(place !== undefined && {
      place: only(place, ["name", "folder", "search", "asGiven"]) as unknown as NonNullable<
        RequestAction["place"]
      >,
    }),
    ...(tool === "Read" &&
      value.kind === "tool" &&
      exact !== true &&
      (readScope === "once"
        ? { readScope, ...(value.externalDisk === true && { externalDisk: true as const }) }
        : isObject(readScope) &&
          (readScope.kind === "read_file" || readScope.kind === "read_folder") &&
          isLine(readScope.path) &&
          isPlainlyShown(readScope.path) &&
          /^(?:[A-Za-z]:)?\/[^/]/u.test(readScope.path) &&
          !/(?:^|\/)\.{1,2}(?:\/|$)/u.test(readScope.path) && {
            readScope: { kind: readScope.kind, path: readScope.path },
            ...(readScope.kind === "read_folder" &&
              Array.isArray(value.readFolders) &&
              value.readFolders.length <= 128 &&
              value.readFolders.every(
                (id) => typeof id === "string" && /^-?[0-9]{1,20}:[1-9][0-9]{0,19}$/u.test(id),
              ) && { readFolders: value.readFolders }),
          })),
    // Reading what a tool server offers is never exact: its tool's name says nothing of the server.
    ...(exact === true && !(isText(tool) && isAboutOffers(tool)) && { exact: true }),
  };
}

const PHASES = ["commentary", "partial_answer", "final_answer"];
/** What the runner reads of each event as it came, by name, and what of it is only ever true. */
const FIELDS: Record<string, readonly string[]> = {
  session: ["status", "agentSessionId", "startupPhase", "model", "effort", "tier"],
  message: ["id", "text", "streaming", "responseId"],
  work_item: ["id", "kind", "status", "within", "input", "startedTaskId", "engineReceipt"],
  request: ["id", "kind", "status", "itemId", "within", "text"],
  turn_settings: ["model", "effort"],
  turn_ended: ["outcome"],
  failure: ["kind", "message", "resetsAt", "choice", "step", "toolTwice"],
  tools: ["tools", "unheld", "unheldTools"],
  loading: ["loading"],
};
const FLAGS: Record<string, readonly string[]> = {
  session: ["conversationGone", "retired", "compacted"],
  request: ["textCut", "ownerOnly", "ruleAsked", "secret", "optionsOnly", "several", "unanswered"],
  failure: [
    "requestLimit",
    "tooLong",
    "conversationGone",
    "acted",
    "rulesNotHeld",
    "folderChanged",
    "tooOldToAsk",
    "rulesNotTaken",
    "stillLoading",
    "rulesLeft",
    "rulesOverruled",
    "notChecked",
    "tooOld",
    "withoutPlugins",
  ],
};
/** Those of `keys` that `from` has and those of `flags` true in it, and nothing else of it. */
const only = (from: unknown, keys: readonly string[] = [], flags: readonly string[] = []) => {
  const had = Object.entries(from as Members);
  return Object.fromEntries(
    had.filter(([key, value]) => keys.includes(key) || (value === true && flags.includes(key))),
  );
};

/** What the runner reads of an event that fits: a field not named here never reaches it. */
function namedFields(event: Members, rules: BotRules | undefined): Members {
  const type = event.type as string;
  const named = { type, ...only(event, ["turnId", ...(FIELDS[type] ?? [])], FLAGS[type]) };
  const each = (list: unknown, ...keys: string[]) =>
    (list as Members[]).map((one) => only(one, keys));
  switch (type) {
    case "message":
      return PHASES.includes(event.phase as string) ? { ...named, phase: event.phase } : named;
    case "work_item": {
      const { blocked, changes, detail, title } = event;
      const row = isObject(blocked) ? blockedBy(rules, blocked.rule) : undefined;
      return {
        ...named,
        title: (title as string).slice(0, LINE_CHARS),
        ...(isText(detail) && { detail: detail.slice(0, DETAIL_CHARS) }),
        ...(changes !== undefined && { changes: each(changes, "path", "kind", "applied") }),
        ...(row && { blocked: row }),
      };
    }
    case "request":
      return {
        ...named,
        options: each(event.options, "id", "label", "description").map((option) =>
          isText(option.description)
            ? { ...option, description: shortened(option.description) }
            : option,
        ),
      };
    case "turn_ended":
      if (event.outcome !== "failed") return named;
      return { ...named, failure: only(event.failure, FIELDS.failure, FLAGS.failure) };
    case "commands":
      return { ...named, commands: each(event.commands, "name", "kind", "description", "hint") };
    case "notice": {
      const { kind } = event.notice as Members;
      const said = {
        warning: ["text"],
        tool_server_failed: ["name"],
        folder_settings_off: ["helpers", "mark", "missing", "skills"],
        asks_without: ["parts"],
      }[kind as string];
      return { ...named, notice: only(event.notice, ["kind", ...(said ?? [])]) };
    }
    default:
      return named;
  }
}

/**
 * A machine's event as the runner is given it: undefined for one that doesn't fit, and for an
 * approval that can't be shown whole, which a person must never approve from a part of it.
 */
function heardEvent(event: Members, rules: BotRules | undefined): AgentEvent | undefined {
  if (!fitsEvent(event)) return undefined;
  if (event.type === "usage") {
    // The record keeps it: the counts alone, and nothing sent along with them.
    const { type, turnId, of, count, atLeast, covers } = event;
    const said = { type, turnId, of, count: usageCount(count), covers };
    return {
      ...said,
      ...(atLeast !== undefined && { atLeast: tokensUsed(atLeast) }),
    } as unknown as AgentEvent;
  }
  const heard = namedFields(event, rules);
  // Older machines also stop streaming when a turn cuts a message short.
  if (event.type === "message" && !event.streaming && event.whole !== true)
    return { ...heard, unfinished: true } as unknown as AgentEvent;
  if (event.type !== "request") return heard as unknown as AgentEvent;
  const action = event.action === undefined ? undefined : actionOf(event.action);
  const prompt = event.prompt as string;
  if (
    event.kind === "approval" &&
    (prompt.length > APPROVAL_CHARS || (event.action !== undefined && action === undefined))
  ) {
    return undefined;
  }
  return {
    ...heard,
    prompt: event.kind === "approval" ? prompt : prompt.slice(0, LINE_CHARS),
    ...(action && { action }),
  } as unknown as AgentEvent;
}

/** The turn a session runs now, as this side holds it. */
interface Turn {
  readonly id: string;
  readonly calls: AbortController;
  taken: boolean;
  /** What it has taken of the machine's, by kind and id, and the approvals and questions open. */
  readonly shown: Set<string>;
  readonly open: Set<string>;
}

/**
 * Whether `event` takes `turn` past what a turn takes (`MESSAGE_CHARS`, `SHOWN_A_TURN`,
 * `OPEN_ASKS`); what it doesn't is counted. Another turn's goes on to the runner, which drops it.
 */
function pastLimits(turn: Turn | undefined, event: AgentEvent): boolean {
  if (event.type !== "message" && event.type !== "work_item" && event.type !== "request") {
    return false;
  }
  if (event.turnId !== turn?.id) return false;
  if (event.type === "message" && event.text.length > MESSAGE_CHARS) return true;
  const key = `${event.type}:${event.id}`;
  if (!turn.shown.has(key)) {
    if (turn.shown.size >= SHOWN_A_TURN) return true;
    turn.shown.add(key);
  }
  if (event.type !== "request") return false;
  if (event.status !== "open") return (turn.open.delete(event.id), false);
  if (!turn.open.has(event.id) && turn.open.size >= OPEN_ASKS) return true;
  turn.open.add(event.id);
  return false;
}

/** A machine's capabilities for one agent, as it said them; none that don't fit. */
function capabilitiesOf(value: unknown): AgentCapabilities | undefined {
  if (!isObject(value)) return undefined;
  const { canSteer, canResumeAfterRestart, permissionModes, hasSpeedOption } = value;
  const flags = [canSteer, canResumeAfterRestart, hasSpeedOption];
  if (!flags.every((flag) => typeof flag === "boolean")) return undefined;
  if (!Array.isArray(permissionModes)) return undefined;
  if (!permissionModes.every((mode) => MODES.includes(mode as PermissionMode))) return undefined;
  return value as unknown as AgentCapabilities;
}

interface Call {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** A session opened on the machine, as this side holds it. */
interface Remote {
  /**
   * The turn it runs now: only a tool call for it reaches this engine, and its calls in flight end
   * with it.
   */
  turn: Turn | undefined;
  /** The last turn the machine said ended. */
  ran?: string;
  readonly toolServer: ToolServer | undefined;
  /** The bot's rules it was opened with. */
  readonly rules: BotRules | undefined;
  /** Ends its tool calls in flight. */
  readonly calls: AbortController;
  /**
   * The machine's ticket for each call of the engine's tool its program is about to make, and this
   * engine's own ticket made for the same work item, which replaces it in the call.
   */
  readonly tickets: Map<string, string>;
  emit(event: AgentEvent): void;
  retire(): void;
  /**
   * Ends `turnId`, the turn it runs now, failed in `message`, and the session, there as here: its
   * program asked something that can't be shown, or not whole, or sent more than a turn takes.
   */
  stop(turnId: unknown, message: string): void;
}

interface Link {
  readonly moveId: string;
  readonly machineId: string;
  readonly send: (body: Payload) => void;
  readonly ping: ((value: string) => void) | undefined;
  /** The value it was pinged with once a newer link was ready (`askOlder`). */
  asked?: string;
  /** What its agents can do, as the machine said once linked. */
  agents: Record<string, AgentCapabilities>;
  /** Each of those agents' own sign-in there, once the machine has looked; an older one never says. */
  signIns: Record<string, SignInState> | undefined;
  /** Which programs gave a model list in this link's last look. */
  readonly listed: Set<string>;
  /** A machine checks one request at a time. A copy needs a check begun after it was requested. */
  checking?: { batch: Set<(said: boolean) => void>; earlier: number };
  /** Upper bound on replies still in flight, including checks that timed out here. */
  unanswered: number;
  lookPing?: string;
  looks: Set<(said: boolean) => void>;
  /** When it last said them. */
  lookedAt: number;
  /** A look for `canAskEveryTimeNow`, which others asking meanwhile share. */
  asking?: Promise<unknown>;
  /** The machine has said what its agents can do: only then do turns run on it. */
  ready: boolean;
  /** It said there that it takes the files of a message; one from before doesn't. */
  takesFiles: boolean;
  takesBotFiles: boolean;
  /** It checks given files in its own folder before naming them to the bot. */
  checksReferences: boolean;
  /** And takes their names in any language: one from before refuses a session with such a name. */
  givenNames: boolean;
  /** And that it closes one link before it dials the next. */
  oneLink: boolean;
  /** Settles once no files wait to go or come on it: one message's, or one file from there, at a time. */
  carrying: Promise<unknown>;
  /** Aborts once the machine links again: no file comes on this socket from then. */
  readonly replaced: AbortController;
  readonly sessions: Map<string, Remote>;
  readonly calls: Map<string, Call>;
  closed: boolean;
  /**
   * Until when a person here lets the machine bring bots on this link, the latest that can be,
   * how many bots, and the bots, parts and bytes taken since.
   */
  moves?: {
    until: number;
    ends: number;
    bots: number;
    sources: Set<string>;
    parts: Set<string>;
    bytes: number;
    /** A part has landed in it: the machine brings bots now. */
    landed?: true;
    /** Says the allowance ended, even when no part has landed. */
    lapse?: ReturnType<typeof setTimeout>;
  };
  /** The chats of the bots it brings whose messages aren't all here yet. */
  readonly arriving: ArrivingChats;
}

export interface MachineHubOptions {
  /**
   * The id and name now of each bot `botId` can message: a session given the engine's tools is
   * sent them for its cards, and no others.
   */
  names(botId: string, machineId: string): readonly { id: string; name: string }[];
  /**
   * Lands a part of a move the machine sends (`move.ts`): its answer, or a `MoveRefused`.
   * `mayBring` counts each source once, even if the allowance changed between parts.
   * `once` is false for a part already named in this allowance.
   */
  land?(
    machineId: string,
    body: Members,
    agents: readonly string[],
    mayBring: (source: string) => boolean,
    once: (part: string) => boolean,
    arriving: ArrivingChats,
  ): Promise<Payload>;
  /** A link is ready, its machine having said what its agents can do: once a link. */
  back?(machineId: string): void;
  /** The machine's newest link closed. */
  lost?(machineId: string): void;
  /** A linked machine said its agents' sign-ins, the first time or again. */
  saidSignIns?(machineId: string): void;
  /** Whether two computers have connected on this join: nothing new starts there then. */
  twoConnected?(machineId: string): boolean;
  /** Keeps that they have. */
  foundTwo?(machineId: string): void;
  /** What is kept of which agents' bots can't ask before changes there yet. */
  asksNotYet?(machineId: string): AsksNotYetThere | undefined;
  /** Keeps what it says of that now, which replaces what it said before. */
  keepAsksNotYet?(machineId: string, said: AsksNotYetThere | undefined): void;
  /** The bot's own name now, for a card of its own settings: sent with each turn that has tools. */
  name?(botId: string): string | undefined;
  /** What a person here calls the machine. */
  machineName?(machineId: string): string | undefined;
  /** The bytes free for the files that come from machines. */
  free?(): number;
}

const unanswered = (error: unknown): boolean =>
  error instanceof Error && error.message === NO_ANSWER_THERE;

type Carry = (
  files: Parameters<MachineHub["carry"]>[1],
  signal: AbortSignal,
  fromBot?: boolean,
) => ReturnType<MachineHub["carry"]>;

/** Waits for `before`, or rejects as soon as `ended` aborts. */
const untilEnded = (before: Promise<unknown>, ended: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const stop = () => reject(new Error(SESSION_CLOSED));
    if (ended.aborted) return stop();
    ended.addEventListener("abort", stop, { once: true });
    void before.then(() => {
      ended.removeEventListener("abort", stop);
      resolve();
    });
  });

function checkSignIns(link: Link): void {
  if (link.checking || !link.looks.size) return;
  link.checking = { batch: link.looks, earlier: link.unanswered };
  link.looks = new Set();
  sendLook(link);
}

function sendLook(link: Link): void {
  link.unanswered++;
  link.send({ kind: "look" });
  if (link.unanswered > 1) link.ping?.((link.lookPing = randomUUID()));
}

function finishLook(link: Link, said: boolean): void {
  // Reports have no request id. A busy machine may have ignored our retry, so ask again
  // after each report that could have been on its way before this batch started.
  if (link.unanswered) link.unanswered--;
  if (said && link.checking && link.checking.earlier > 0) {
    link.checking.earlier--;
    return sendLook(link);
  }
  for (const settle of link.checking?.batch ?? []) settle(said);
  delete link.checking;
  if (said) checkSignIns(link);
  else for (const settle of link.looks) settle(false);
}

/** Asks a linked machine to look at its programs again, and settles as `MachineHub.look` says. */
const looked = (link: Link, fresh = false): Promise<boolean> =>
  new Promise((resolve) => {
    const batch = !fresh && link.checking ? link.checking.batch : link.looks;
    const timer = setTimeout(() => {
      settle(false);
      if (link.checking?.batch === batch && !batch.size) {
        delete link.checking;
        checkSignIns(link);
      }
    }, LOOK_DEADLINE_MS);
    function settle(said: boolean): void {
      clearTimeout(timer);
      batch.delete(settle);
      resolve(said);
    }
    batch.add(settle);
    checkSignIns(link);
  });

export function createMachineHub(options: MachineHubOptions): MachineHub {
  /** Each machine's newest socket: the only one sessions open on. */
  const links = new Map<string, Link>();
  /** Each machine's open sockets, the oldest first. */
  const sockets = new Map<string, Set<Link>>();
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const bringing = (link: Link | undefined): boolean =>
    link?.moves?.landed === true && link.moves.until >= Date.now();
  const twoConnected = (machineId: string): boolean => options.twoConnected?.(machineId) === true;
  /** Keeps which agents' bots can't ask first there yet, written only once that changes. */
  const keepAsksNotYet = (
    machineId: string,
    says: Readonly<Record<string, AgentCapabilities>>,
    limited: boolean,
  ): void => {
    const agents = Object.keys(says)
      .filter(isOffered)
      .filter((agent) => asksNotYet(says[agent]))
      .toSorted();
    const said =
      agents.length === 0 ? undefined : { agents, ...(limited && { limited: true as const }) };
    if (isDeepStrictEqual(said, options.asksNotYet?.(machineId))) return;
    options.keepAsksNotYet?.(machineId, said);
  };
  /**
   * Each computer joins with a code of its own, and its `work` closes one link before it dials the
   * next. So an older link that answers a ping sent once a newer one is ready is another computer's.
   * Only links that listed their agents count, which a Join's or a Leave's own connection never
   * does, and only one whose computer says it has one at a time (`holdLink` in `work.ts`).
   */
  const askOlder = (machineId: string): void => {
    if (twoConnected(machineId)) return;
    const ready = [...(sockets.get(machineId) ?? [])].filter((each) => each.ready && each.oneLink);
    for (const older of ready.slice(0, -1)) {
      if (older.asked === undefined) older.ping?.((older.asked = randomUUID()));
    }
  };
  /** Ends an allowing, and says so when the machine was bringing bots in it. */
  const endMoves = (link: Link): void => {
    const was = bringing(link);
    clearTimeout(link.moves?.lapse);
    delete link.moves;
    if (was) changed();
  };
  const canAskEveryTime: MachineHub["canAskEveryTime"] = (machineId, agent) => {
    const link = links.get(machineId);
    const says = link?.agents[agent]?.asksEveryTime;
    if (link?.ready !== true || says === "unknown") return undefined;
    return says === "needs-update" ? says : says === true;
  };
  /** Counts what each machine sends here in a day, whatever its socket. */
  const mayCome = dailyCount();
  /** What each machine last said of the files it sends and takes, also while it is away. */
  const fileSupport = new Map<string, { sendsFiles: boolean; takesBotFiles: boolean }>();
  /** What each machine last said of `MachineHub.models`, by agent. */
  const listed = new Map<string, Map<string, readonly KeptModel[]>>();
  /** The same, as `MachineHub.allModels` gives it: made once for each time a machine says it. */
  const shownLists = new Map<string, MachineModels>();
  /** The file each call now at this engine's endpoint names, by a word made here for that call. */
  const offers = new Map<string, OfferedFile>();
  /** When each machine was heard on outside a turn within the past minute, whatever its socket. */
  const heardOutside = new Map<string, number[]>();
  /** A part of a move the machine sends, landed only while a person here allows it. */
  const move = async (machineId: string, link: Link, body: Members): Promise<void> => {
    const { id } = body;
    if (!isText(id)) return;
    const answer = (
      reply:
        | { value: Payload }
        | { reason: string; unfinishedBot?: string; unfinishedCreatedAt?: number },
    ): void => {
      // A refused part ends its move, also while the link stays up. Once the time ran out nothing
      // is held, and the list stays: if a person allows more, the rest comes only held again.
      if ("reason" in reply && reply.reason !== MOVE_NOT_ALLOWED) link.arriving.clear();
      if (!link.closed) link.send({ kind: "move.answer", id, ok: "value" in reply, ...reply });
    };
    const { land } = options;
    const allowed = link.moves;
    if (land === undefined || allowed === undefined || allowed.until < Date.now()) {
      return answer({ reason: MOVE_NOT_ALLOWED });
    }
    allowed.bytes += Buffer.byteLength(JSON.stringify(body));
    if (allowed.bytes > MOVE_BYTES_MAX) return answer({ reason: MOVE_TOO_LARGE });
    const mayBring = (source: string): boolean => {
      // A part under way when the link closed lands nothing more.
      if (link.closed) return false;
      if (allowed.sources.has(source)) return true;
      if (allowed.sources.size === allowed.bots) return false;
      allowed.sources.add(source);
      return true;
    };
    const once = (part: string): boolean => {
      if (allowed.parts.has(part)) return false;
      allowed.parts.add(part);
      return true;
    };
    try {
      const value = await land(
        machineId,
        body,
        Object.keys(link.agents),
        mayBring,
        once,
        link.arriving,
      );
      // Only a part that lands keeps it open: a machine can't hold it open with refused ones.
      const was = bringing(link);
      allowed.until = Math.min(Date.now() + MOVE_ALLOW_MS, allowed.ends);
      if (link.moves === allowed) {
        allowed.landed = true;
        clearTimeout(allowed.lapse);
        allowed.lapse = setTimeout(changed, allowed.until - Date.now() + 1);
        allowed.lapse.unref?.();
        if (!was) changed();
      }
      answer({ value });
    } catch (error) {
      // Only the move's own words reach the machine.
      if (!(error instanceof MoveRefused)) return answer({ reason: MOVE_NOT_TAKEN });
      const { message: reason, unfinishedBot } = error;
      answer({
        reason,
        ...(unfinishedBot && {
          unfinishedBot: unfinishedBot.id,
          unfinishedCreatedAt: unfinishedBot.createdAt,
        }),
      });
    }
  };

  /** Of each session opened there: its link, whether it was `cut`, and how its files are put there. */
  const opened = new WeakMap<AgentSession, { link: Link; cut(): boolean; carry: Carry }>();

  /**
   * `late`: what an answer that comes after the wait does, such as closing a session the machine
   * opened after all. `ended`: a session's, whose close ends the call at once, so nothing here
   * waits on a session that is gone. `answered`: run as a yes is heard, before anything heard
   * after it.
   */
  const call = (
    link: Link,
    body: Payload,
    wait = CALL_WAIT_MS,
    late?: () => void,
    ended?: AbortSignal,
    answered?: () => void,
  ): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (link.closed) return reject(new MachineGoneError());
      if (ended?.aborted) return reject(new Error(SESSION_CLOSED));
      const id = randomUUID();
      const stopWaiting = (reason: string) => {
        if (!link.calls.delete(id)) return;
        settle();
        if (late !== undefined) link.calls.set(id, { resolve: late, reject: () => {} });
        reject(new Error(reason));
      };
      const closed = () => stopWaiting(SESSION_CLOSED);
      const timer = setTimeout(() => stopWaiting(NO_ANSWER_THERE), wait);
      ended?.addEventListener("abort", closed, { once: true });
      const settle = () => {
        clearTimeout(timer);
        ended?.removeEventListener("abort", closed);
      };
      link.calls.set(id, {
        resolve: (value) => (settle(), answered?.(), resolve(value)),
        reject: (error) => (settle(), reject(error)),
      });
      link.send({ ...body, id });
    });

  /**
   * A tool request the machine's proxy took: answered by this engine's own endpoint with the
   * session's token, only for the turn the session runs now.
   */
  const tool = async (link: Link, body: Members): Promise<void> => {
    const { id, sid, turnId, headers, body: text } = body;
    if (!isText(id)) return;
    const answer = (status: number, contentType?: string | null, said = ""): void =>
      link.send({
        kind: "tool.answer",
        id,
        status,
        ...(contentType && { contentType }),
        body: said,
      });
    const remote = isText(sid) ? link.sessions.get(sid) : undefined;
    const server = remote?.toolServer;
    if (remote === undefined || server === undefined) return answer(401);
    if (!isText(text) || Buffer.byteLength(text) > MAX_TOOL_REQUEST_BYTES) return answer(413);
    // Starting the tool server and listing its tools are taken while the session opens; anything
    // else only for the turn it runs now, and it ends with that turn.
    const { turn } = remote;
    const discovery = onlyDiscovery(text);
    if (!discovery && (turn === undefined || turnId !== turn.id)) return answer(403);
    const given = discovery ? text : withOurTickets(remote, text);
    const sent: Record<string, string> = { authorization: `Bearer ${server.bearerToken}` };
    for (const name of TOOL_HEADERS) {
      const value = isObject(headers) ? headers[name] : undefined;
      if (isText(value)) sent[name] = value;
    }
    // The endpoint runs a call only while this turn still runs, and only this side says it: a
    // machine's own headers never reach the endpoint (`TOOL_HEADERS`).
    if (!discovery && turn !== undefined) sent[CALL_TURN_HEADER] = turn.id;
    // It can only add a card.
    if (body.asks === true) sent[CALL_ASKS_HEADER] = "yes";
    const signal =
      discovery || turn === undefined
        ? remote.calls.signal
        : AbortSignal.any([remote.calls.signal, turn.calls.signal]);
    const offered = !discovery && turn && isText(sid) ? offeredOf(body.offer) : undefined;
    const word = randomUUID();
    if (offered !== undefined) {
      const ended = [signal, link.replaced.signal];
      offers.set(word, offeredFile(link, sid as string, ended, offered));
      sent[CALL_OFFER_HEADER] = word;
    }
    try {
      const { status, contentType, said } = await askEndpoint(server.url, sent, given, signal);
      answer(status, contentType, said);
    } catch {
      answer(502);
    } finally {
      offers.delete(word);
    }
  };

  /** A file the machine offered with a call of the session `sid`, whose bytes come while none of `ended` aborts. */
  const offeredFile = (
    link: Link,
    sid: string,
    ended: readonly AbortSignal[],
    file: OfferedFile["file"],
  ): OfferedFile => {
    const from = options.machineName?.(link.machineId) ?? THAT_COMPUTER;
    let asked = false;
    /** Throws where the day or the disk has no room for `size` more; counts it only with `count`. */
    const fits = (name: string, size: number, count: boolean): void => {
      if (!mayCome(link.machineId, size, count)) throw new NotTakenError("too-many", name, from);
      if ((options.free?.() ?? Infinity) < 2 * size) throw new NotTakenError("no-room", name, from);
    };
    return {
      from,
      file,
      look() {
        if (typeof file !== "string") fits(file.name, file.size, false);
      },
      take(signal) {
        if (typeof file === "string" || asked) return Promise.reject(new Error("No file to take."));
        asked = true;
        const { id, name, size } = file;
        const before = link.carrying;
        const coming = (async () => {
          const over = AbortSignal.any([signal, ...ended]);
          await untilEnded(before, over);
          fits(name, size, true);
          const late = AbortSignal.timeout(TAKE_MS);
          const until = AbortSignal.any([over, late]);
          const part = (offset: number) =>
            call(
              link,
              { kind: "call", sid, call: "file.part", input: { id, offset } },
              CALL_WAIT_MS,
              undefined,
              until,
            );
          try {
            return await takeParts(file, part);
          } catch (error) {
            if (error instanceof NotCarriedError) throw new NotTakenError(error.why, name, from);
            if ((late.aborted && !over.aborted) || unanswered(error)) {
              throw new NotTakenError("too-slow", name, from);
            }
            throw error;
          }
        })();
        link.carrying = Promise.allSettled([before, coming]).then(() => {});
        return coming;
      },
    };
  };

  /**
   * A call's body with the machine's ticket, where its program put one in a call of a tool, swapped
   * for this engine's own for the same work item. Nothing else in it changes.
   */
  const withOurTickets = (remote: Remote, text: string): string => {
    const messages = messagesOf(text);
    if (messages === undefined) return text;
    let swapped = false;
    for (const message of messages) {
      const { params } = message;
      if (message.method !== "tools/call" || !isObject(params)) continue;
      for (const [holder, key] of [
        [params._meta, ENGINE_TICKET],
        [params.arguments, ENGINE_TICKET_ARGUMENT],
      ] as const) {
        const theirs = isObject(holder) ? holder[key] : undefined;
        const ours = isText(theirs) ? remote.tickets.get(theirs) : undefined;
        if (ours === undefined) continue;
        (holder as Members)[key] = ours;
        remote.tickets.delete(theirs as string);
        swapped = true;
      }
    }
    if (!swapped) return text;
    const parsed: unknown = JSON.parse(text);
    return JSON.stringify(Array.isArray(parsed) ? messages : messages[0]);
  };

  const open = async (link: Link, asked: RemoteFor, input: OpenSessionInput) => {
    const sid = randomUUID();
    const listeners = new Set<(event: AgentEvent) => void>();
    const unheard: AgentEvent[] = [];
    let state: SessionEvent = { type: "session", status: "starting" };
    /**
     * The one conversation the session says it is: a different one later is not heard, but for one
     * new conversation after the program said the one it was asked to resume is gone.
     */
    let conversation: string | undefined;
    let replaced = false;
    let retiring = false;
    /** `MachineHub.cut`. */
    let cut = false;
    const endTurn = (): void => {
      remote.turn?.calls.abort();
      remote.turn = undefined;
      remote.tickets.clear();
    };
    const remote: Remote = {
      turn: undefined,
      toolServer: input.toolServer,
      rules: input.rules,
      calls: new AbortController(),
      tickets: new Map(),
      emit(event) {
        if (state.status === "closed") return;
        if (event.type === "session") {
          if (event.conversationGone === true && !replaced) {
            replaced = true;
            conversation = undefined;
          }
          if (event.agentSessionId !== undefined && event.agentSessionId !== conversation) {
            if (conversation === undefined) conversation = event.agentSessionId;
            else {
              const { agentSessionId: _other, ...rest } = event;
              event = rest;
            }
          }
          state = event;
          if (event.status === "closed") {
            link.sessions.delete(sid);
            endTurn();
            remote.calls.abort();
          }
        }
        if (event.type === "turn_started" && event.turnId === remote.turn?.id) {
          remote.turn.taken = true;
        }
        if (event.type === "turn_ended" && event.turnId === remote.turn?.id) {
          // A turn finished that its machine never said it took, by its start or its answer, is
          // not taken as done.
          if (event.outcome === "finished" && !remote.turn.taken) {
            const failure = { kind: "other" as const, message: NEVER_STARTED };
            event = { ...event, outcome: "failed", failure };
          }
          remote.ran = event.turnId;
          endTurn();
        }
        if (event.type !== "session" && listeners.size === 0) {
          if (unheard.length < UNHEARD_EVENTS) unheard.push(event);
          return;
        }
        for (const listener of [...listeners]) listener(event);
        if (retiring && event.type === "turn_ended") remote.retire();
      },
      retire() {
        // A run already sent can still finish on its own socket. No later run may reuse it.
        retiring = true;
        if (remote.turn !== undefined || state.status === "closed") return;
        cut = true;
        closeThere();
        remote.emit({ type: "session", status: "closed" });
      },
      stop(turnId, message) {
        if (!isText(turnId) || turnId !== remote.turn?.id) return;
        const failure = { kind: "other" as const, message };
        remote.emit({ type: "turn_ended", turnId, outcome: "failed", failure });
        remote.retire();
      },
    };
    /** Asks the machine to close the session, whether or not it answers. */
    const closeThere = (): void => {
      if (!link.closed) link.send({ kind: "call", id: randomUUID(), sid, call: "close" });
    };
    link.sessions.set(sid, remote);
    const { instructions, resumeSessionId, model, effort, mode, fast, permissionMode, rules } =
      input;
    const { askFirst } = input;
    const { references, ...bot } = asked;
    const checks =
      link.checksReferences &&
      (link.givenNames || references?.every(({ name }) => PLAIN_NAME.test(name)));
    try {
      await call(
        link,
        {
          kind: "open",
          sid,
          ...bot,
          instructions:
            references?.length && !checks
              ? `${instructions}\n\nYou were given files, but it's not known whether they're on this computer. Don't say you checked a file you haven't opened.`
              : instructions,
          ...(checks && references !== undefined && { references }),
          ...(resumeSessionId !== undefined && { resumeSessionId }),
          ...(model !== undefined && { model }),
          ...(effort !== undefined && { effort }),
          ...(mode !== undefined && { mode }),
          ...(fast !== undefined && { fast }),
          ...(permissionMode !== undefined && { permissionMode }),
          // Only a machine that says its program can is opened such a session (`runner.ts`).
          ...(input.asksEveryTime === true && { asksEveryTime: true }),
          // Held there by that machine's own program, as here: a bot never runs without its rules.
          ...(rules !== undefined && { rules }),
          ...(askFirst !== undefined && { askFirst }),
          // An older machine doesn't read it, and asks about these as well.
          ...(input.engineAsks !== undefined && { homeAsks: input.engineAsks.tools }),
          // The cards' words come from these there; the token stays here.
          ...(input.toolServer !== undefined && {
            names: options.names(asked.botId, link.machineId),
          }),
        },
        CALL_WAIT_MS,
        // Opened there after this side stopped waiting: nothing here runs it.
        closeThere,
        AbortSignal.any([remote.calls.signal, ...(input.signal ? [input.signal] : [])]),
      );
    } catch (error) {
      link.sessions.delete(sid);
      if (retiring) throw new MachineGoneError();
      if (unanswered(error)) closeThere();
      throw error;
    }
    /**
     * A call of the session's. One the machine never answers leaves the session in a state this
     * side can't know, such as a turn running there, so it ends here and is closed there.
     */
    /** `ended`: the session's, or for a turn's start that turn's, which the session's end ends too. */
    const ask = (
      name: string,
      given?: object,
      ended = remote.calls.signal,
      answered?: () => void,
    ) =>
      call(
        link,
        { kind: "call", sid, call: name, ...(given && { input: given }) },
        CALL_WAIT_MS,
        undefined,
        ended,
        answered,
      ).then(
        (value) => value,
        (error: unknown) => {
          if (unanswered(error)) {
            closeThere();
            remote.emit({ type: "session", status: "closed" });
          }
          throw error;
        },
      );
    /** The files put there for the next turn, by the home's ids. */
    let carried: ReadonlySet<string> = new Set();
    const carry: Carry = (files, signal, fromBot) => {
      const ended = AbortSignal.any([signal, remote.calls.signal]);
      const tell = (name: string, more: object) =>
        call(link, { kind: "call", sid, call: name, input: more }, CALL_WAIT_MS, undefined, ended);
      const nameOf = (id: string) => (files.find((file) => file.id === id) ?? files[0]!).name;
      const before = link.carrying;
      const sending = (async () => {
        if (!link.takesFiles || (fromBot && !link.takesBotFiles))
          throw new FilesNotSentError("too-old");
        if (files.reduce((sum, { size }) => sum + size, 0) > MAX_CARRY_BYTES) {
          throw new FilesNotSentError("too-large");
        }
        await untilEnded(before, ended);
        try {
          const named = files.map(({ id, name, type, size, hash }) => ({
            ...{ id, name, type, size, hash },
          }));
          await tell("files", { files: named, ...(fromBot && { fromBot }) });
          for (const file of files) {
            const part = (offset: number, bytes: string) =>
              tell("files.part", { id: file.id, offset, bytes });
            await sendParts(file, part, ended);
          }
          // Taken as arrived only by what each copy there now holds.
          const placed = await tell("files.end", {});
          for (const { id, hash } of files) {
            const there =
              Array.isArray(placed) && placed.find((each) => isObject(each) && each.id === id);
            if (!there || there.hash !== hash) throw new NotCarriedError("not-whole", id);
          }
        } catch (error) {
          if (unanswered(error)) {
            closeThere();
            remote.emit({ type: "session", status: "closed" });
          } else if (!link.closed) {
            link.send({ kind: "call", id: randomUUID(), sid, call: "files.drop" });
          }
          if (error instanceof NotCarriedError) {
            throw new FilesNotSentError(error.why, nameOf(error.fileId));
          }
          throw error;
        }
        carried = new Set(files.map(({ id }) => id));
        return files.map(({ id, name, type }) => ({ path: id, name, mimeType: type }));
      })();
      // Its results let go of, or each would keep the one before for as long as the link lives.
      link.carrying = Promise.allSettled([before, sending]).then(() => {});
      return sending;
    };
    const session: AgentSession = {
      subscribe(listener) {
        listeners.add(listener);
        listener(state);
        for (const event of unheard.splice(0)) listener(event);
        return () => listeners.delete(listener);
      },
      async startTurn(turn) {
        if (retiring) throw new MachineGoneError();
        // Only files `carry` put there, by their ids: a path here is never sent.
        if (turn.files.some(({ path }) => !carried.has(path))) throw new Error(NO_FILES_THERE);
        const files = turn.files.map(({ path }) => ({ id: path }));
        endTurn();
        const calls = new AbortController();
        remote.turn = {
          id: turn.turnId,
          calls,
          taken: false,
          shown: new Set(),
          open: new Set(),
        };
        // Its start ends with the turn, or the session: one the machine ran to its end took it,
        // answered or not.
        // Taken as its answer is heard: its end may come in the same moment.
        const taken = () => {
          if (remote.turn?.id === turn.turnId) remote.turn.taken = true;
        };
        const ended = AbortSignal.any([remote.calls.signal, calls.signal]);
        // A machine from before the name takes the turn without it.
        const botName = remote.toolServer && options.name?.(asked.botId);
        const given = { ...turn, files, ...(botName !== undefined && { botName }) };
        await ask("start", given, ended, taken).catch((error: unknown) => {
          if (remote.ran === turn.turnId) return;
          endTurn();
          // Let the runner record the refusal before it hears that the session closed.
          if (retiring) setImmediate(() => remote.retire());
          throw error;
        });
      },
      async steerTurn(steer) {
        if ((steer.files?.length ?? 0) > 0) throw new Error(NO_FILES_THERE);
        await ask("steer", steer);
      },
      // Not `ask`: a Stop's own wait is the runner's, which ends the turn in its own words.
      interruptTurn: () =>
        call(
          link,
          { kind: "call", sid, call: "interrupt" },
          CALL_WAIT_MS,
          undefined,
          remote.calls.signal,
        ).then(() => {}),
      respond: async (answer) => {
        // A machine from before it says which answers its program has says nothing.
        const { given } = ((await ask("respond", answer)) ?? {}) as { given?: unknown };
        return Array.isArray(given) ? given.filter(isText) : undefined;
      },
      async close() {
        if (state.status === "closed") return;
        // Its turn and tool calls end here at once, whatever the machine answers.
        remote.emit({ type: "session", status: "closed" });
        // Not `ask`: its session has closed here, and the machine is still to hear of it.
        await call(link, { kind: "call", sid, call: "close" }).catch(() => {});
      },
    };
    opened.set(session, { link, cut: () => cut, carry });
    return session;
  };

  return {
    link(machineId, send, ping) {
      const link: Link = {
        moveId: randomUUID(),
        machineId,
        send,
        ping,
        agents: {},
        signIns: undefined,
        checking: { batch: new Set(), earlier: 0 },
        unanswered: 1,
        looks: new Set(),
        listed: new Set(),
        lookedAt: Number.NEGATIVE_INFINITY,
        ready: false,
        takesFiles: false,
        takesBotFiles: false,
        checksReferences: false,
        givenNames: false,
        oneLink: false,
        replaced: new AbortController(),
        carrying: Promise.resolve(),
        sessions: new Map(),
        calls: new Map(),
        closed: false,
        arriving: new Map(),
      };
      const heard = heardOutside.get(machineId) ?? [];
      heardOutside.set(machineId, heard);
      const heardNow = (): boolean => {
        const now = Date.now();
        while (heard.length > 0 && heard[0]! <= now - 60_000) heard.shift();
        if (heard.length >= OUTSIDE_A_TURN_A_MINUTE) return false;
        heard.push(now);
        return true;
      };
      const previous = links.get(machineId);
      links.set(machineId, link);
      sockets.set(machineId, (sockets.get(machineId) ?? new Set()).add(link));
      previous?.replaced.abort();
      if (previous) {
        for (const remote of previous.sessions.values()) remote.retire();
        // What this one says can't confirm a check asked of the other: two computers may share a join.
        finishLook(previous, false);
      }
      return {
        answered(value) {
          // A pong follows every report already sent. At most one look is still running:
          // a busy machine ignored the others, so don't keep waiting for them on later checks.
          if (value === link.lookPing) {
            delete link.lookPing;
            link.unanswered = Math.min(link.unanswered, 1);
            if (link.checking) link.checking.earlier = Math.min(link.checking.earlier, 1);
            return;
          }
          if (link.closed || value !== link.asked || twoConnected(machineId)) return;
          options.foundTwo?.(machineId);
          // What runs already may end, and a bot already on its way may arrive: nothing else.
          for (const each of sockets.get(machineId) ?? []) {
            if (each.moves?.sources.size === 0) endMoves(each);
            else if (each.moves !== undefined) each.moves.bots = each.moves.sources.size;
            for (const remote of each.sessions.values()) remote.retire();
          }
          changed();
        },
        receive(body) {
          if (link.closed) return;
          switch (body.kind) {
            case "agents": {
              // Counted as a list is: what it says goes to every app that follows the shell.
              if (link.ready && !heardNow()) {
                if (isObject(body.signIns)) finishLook(link, false);
                return;
              }
              link.takesFiles = body.takesFiles === true;
              link.takesBotFiles = link.takesFiles && body.takesBotFiles === true;
              link.checksReferences = body.checksReferences === true;
              link.givenNames = body.givenNames === true;
              link.oneLink = body.oneLink === true;
              if (links.get(machineId) === link) {
                fileSupport.set(machineId, {
                  sendsFiles: body.sendsFiles === true,
                  takesBotFiles: link.takesBotFiles,
                });
              }
              const said = isObject(body.agents) ? body.agents : {};
              link.agents = Object.fromEntries(
                Object.entries(said).flatMap(([agent, value]) => {
                  const capabilities = capabilitiesOf(value);
                  if (capabilities === undefined) return [];
                  if (body.asksWhenTold === true) return [[agent, capabilities]];
                  // Its program may be able to, but nobody there would tell it to.
                  const { asksEveryTime: _, ...able } = capabilities;
                  return [[agent, able]];
                }),
              );
              if (links.get(machineId) === link) {
                keepAsksNotYet(machineId, link.agents, body.fullNotAllowed === true);
                const lists = listed.get(machineId) ?? new Map<string, readonly KeptModel[]>();
                if (isObject(body.signIns) || isObject(body.models)) link.listed.clear();
                const given = isObject(body.models) ? body.models : {};
                const looked = isObject(body.signIns) ? body.signIns : {};
                for (const agent of Object.keys(link.agents).filter(isOffered)) {
                  const list = Object.hasOwn(given, agent) ? given[agent] : undefined;
                  const models = shellModels(list as readonly AgentModel[] | undefined);
                  // Prices that didn't come with it are as they last were, as here.
                  if (models !== null) {
                    lists.set(agent, withKnownPrices(models, lists.get(agent)));
                    link.listed.add(agent);
                  }
                  // A look that finished without a list clears the last one, as here. The first
                  // word of a link has no sign-ins yet, and clears nothing.
                  else if (Object.hasOwn(looked, agent) && looked[agent] !== "unchecked")
                    lists.delete(agent);
                }
                listed.set(machineId, lists);
                const agents = [...lists]
                  .sort(([a], [b]) => (a < b ? -1 : 1))
                  .map(([agent, models]) => ({
                    agent: agent as BotAgent,
                    models: shownModels(models, agent),
                  }));
                const mark = createHash("sha256").update(JSON.stringify(agents)).digest("hex");
                if (agents.length === 0) shownLists.delete(machineId);
                else shownLists.set(machineId, { mark: mark.slice(0, 16), agents });
              }
              if (isObject(body.signIns)) {
                link.signIns = Object.fromEntries(
                  Object.entries(body.signIns).filter(
                    ([agent, state]) =>
                      Object.hasOwn(link.agents, agent) && SIGN_IN_STATES.includes(state as string),
                  ),
                ) as Record<string, SignInState>;
                link.lookedAt = Date.now();
                finishLook(link, true);
              }
              const saidSignIns = () => {
                if (isObject(body.signIns)) options.saidSignIns?.(machineId);
              };
              // What waits for it is started once a link is ready: another list only says it again.
              if (link.ready) return saidSignIns();
              link.ready = true;
              askOlder(machineId);
              if (!twoConnected(machineId)) options.back?.(machineId);
              return saidSignIns();
            }
            case "answer": {
              const waiting = isText(body.id) ? link.calls.get(body.id) : undefined;
              if (waiting === undefined) return;
              link.calls.delete(body.id as string);
              if (body.ok === true) return waiting.resolve(body.value);
              const reason = isText(body.reason) ? body.reason : "The machine refused.";
              const refusal = settingsRefusalOf(body.folderSettings);
              const needs = PROGRAM_NEEDS.find((each) => each === body.programNeeds);
              const untried = untriedOf(body.programUntried);
              const notTaken = RULES_NOT_TAKEN.find((each) => body[each] === true);
              waiting.reject(
                body.rulesNotHeld === true
                  ? new RulesNotHeldThereError(
                      reason,
                      Array.isArray(body.unheld) ? body.unheld.filter(isText) : [],
                    )
                  : body.cantAsk === true
                    ? new CantAskEveryTimeError()
                    : body.asksNotYet === true
                      ? new AsksNotYetError(reason, body.fullNotAllowed === true)
                      : notTaken !== undefined
                        ? new RulesNotTakenError(notTaken, reason)
                        : refusal !== undefined
                          ? new FolderSettingsError(refusal)
                          : (notCarriedOf(body.notCarried) ??
                            (needs !== undefined
                              ? new ProgramNeedsError(reason, needs)
                              : untried !== undefined
                                ? new UntriedVersionError(reason, untried)
                                : new Error(reason))),
              );
              return;
            }
            case "event": {
              // Only a session this engine opened on this machine, and only what the runner reads.
              const remote = isText(body.sid) ? link.sessions.get(body.sid) : undefined;
              if (remote === undefined || !isObject(body.event)) return;
              const event = heardEvent(body.event, remote.rules);
              if (event === undefined) {
                const { type, turnId } = body.event;
                // Its program waits on an answer to what nobody here can see.
                if (type === "request") remote.stop(turnId, ASK_UNSHOWN);
                return;
              }
              if (OUTSIDE_A_TURN.has(event.type) && !heardNow()) return;
              if (pastLimits(remote.turn, event)) {
                return remote.stop(body.event.turnId, SENT_TOO_MUCH);
              }
              remote.emit(event);
              return;
            }
            case "ticket": {
              // A ticket only for the turn its session runs now, as this engine's own makes one.
              const { sid, ticket, turnId, itemId, within } = body;
              const remote = isText(sid) ? link.sessions.get(sid) : undefined;
              const make = remote?.toolServer?.ticket;
              if (make === undefined || !isText(turnId) || turnId !== remote?.turn?.id) return;
              if (!isText(ticket) || ticket.length < 16 || ticket.length > ENGINE_PROOF_MAX_CHARS)
                return;
              if (!isName(itemId)) return;
              if (remote.tickets.size >= TICKETS_WAITING) {
                remote.tickets.delete(remote.tickets.keys().next().value!);
              }
              remote.tickets.set(ticket, make(turnId, itemId, isText(within) ? within : undefined));
              return;
            }
            case "tool":
              return void tool(link, body);
            case "move":
              return void move(machineId, link, body);
          }
        },
        close() {
          if (link.closed) return;
          link.closed = true;
          sockets.get(machineId)?.delete(link);
          finishLook(link, false);
          endMoves(link);
          if (links.get(machineId) === link) {
            links.delete(machineId);
            options.lost?.(machineId);
          }
          for (const waiting of link.calls.values()) waiting.reject(new MachineGoneError());
          link.calls.clear();
          for (const remote of [...link.sessions.values()]) {
            remote.emit({ type: "session", status: "closed" });
          }
        },
      };
    },
    linked: (machineId) => links.get(machineId)?.ready === true && !twoConnected(machineId),
    connected: (machineId) => links.has(machineId) && !twoConnected(machineId),
    sendsFiles: (machineId) => fileSupport.get(machineId)?.sendsFiles,
    takesBotFiles: (machineId) => fileSupport.get(machineId)?.takesBotFiles === true,
    offered: (word) => offers.get(word),
    signIns(machineId) {
      const link = links.get(machineId);
      return link?.ready === true ? link.signIns : undefined;
    },
    models: (machineId, agent, thisLink) =>
      thisLink && !links.get(machineId)?.listed.has(agent)
        ? undefined
        : listed.get(machineId)?.get(agent),
    allModels: (machineId) => shownLists.get(machineId),
    asksNotYet: (machineId) => options.asksNotYet?.(machineId),
    look(machineId, wait) {
      const link = links.get(machineId);
      if (link?.ready !== true || (link.signIns === undefined && wait !== "first"))
        return Promise.resolve(false);
      return looked(link, wait === "fresh");
    },
    forget(machineId) {
      for (const said of [fileSupport, listed, shownLists]) said.delete(machineId);
    },
    canAskEveryTime,
    async canAskEveryTimeNow(machineId, agent) {
      const link = links.get(machineId);
      const says = link?.agents[agent]?.asksEveryTime;
      const waits = link?.ready === true && says !== undefined && says !== true;
      if (waits && Date.now() - link.lookedAt >= FOLLOW_LOOK_MS)
        await (link.asking ??= looked(link).finally(() => delete link.asking));
    },
    moveLink(machineId) {
      const link = links.get(machineId);
      if (!link || twoConnected(machineId)) return;
      const allowed = link.moves;
      return {
        id: link.moveId,
        ...(allowed && allowed.until >= Date.now() && { bots: allowed.bots }),
      };
    },
    allowMoves(machineId, bots) {
      const link = links.get(machineId);
      if (link?.ready !== true || twoConnected(machineId)) return false;
      const now = Date.now();
      const ends = now + MOVE_ALLOW_MAX_MS;
      endMoves(link);
      const until = now + MOVE_ALLOW_MS;
      const lapse = setTimeout(changed, MOVE_ALLOW_MS + 1);
      lapse.unref?.();
      link.moves = { until, ends, bots, sources: new Set(), parts: new Set(), bytes: 0, lapse };
      changed();
      return true;
    },
    bringing: (machineId) => bringing(links.get(machineId)),
    chatArriving: (taskId) =>
      [...sockets.values()]
        .flatMap((open) => [...open])
        .filter(({ moves }) => moves !== undefined && moves.until >= Date.now())
        .flatMap(({ arriving }) => [...arriving.values()])
        .some((chats) => [...chats.values()].includes(taskId)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dropped: (session) => opened.get(session)?.link.closed === true,
    cut: (session) => opened.get(session)?.cut() === true,
    carry: (session, files, signal, fromBot) =>
      opened.get(session)?.carry(files, signal, fromBot) ?? Promise.reject(new MachineGoneError()),
    adapter(machineId, asked) {
      const link = links.get(machineId);
      if (link?.ready !== true || twoConnected(machineId)) return undefined;
      return {
        kind: asked.agent,
        capabilities: () => link.agents[asked.agent] ?? NO_CAPABILITIES,
        openSession: (input) =>
          links.get(machineId) === link && !twoConnected(machineId)
            ? open(link, asked, input)
            : Promise.reject(new MachineGoneError()),
      };
    },
  };
}
