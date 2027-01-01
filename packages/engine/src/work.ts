// `clawtrate-engine work`: this computer as a machine another engine's bots work on. That engine is
// the home. This computer's rules are kept here and checked here, and the home can't change them:
// its switch, "Let ‹home› run bots here", checked before every session and acted on at once; the
// most a bot may do here, which starts at no limit; the folder each bot works in, under this
// computer's own bots folder and named by the bot's id; and this computer's own environment and
// sign-ins. It dials out to the home, so it needs no open port.
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { addAbortSignal, type Readable, type Writable } from "node:stream";
import { parseArgs } from "node:util";
import { WebSocket, type RawData } from "ws";
import {
  ASK_LABEL_MAX_CHARS,
  ASK_PROMPT_MAX_CHARS,
  asksNotYet,
  CantAskEveryTimeError,
  FolderSettingsError,
  type SettingsRefusal,
  checkAskFirst,
  checkRules,
  COMMAND_TEXT_MAX_CHARS,
  engineToolPrompt,
  OWN_SETTINGS_FOLDERS,
  OwnSettings,
  ProgramNeedsError,
  RulesNotHeldError,
  RulesNotTakenError,
  TOOL_SERVER_NAME,
  TOOLS_MAX,
  UntriedVersionError,
} from "@clawtrate/agents";
import type {
  AgentAdapter,
  BotRules,
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  PermissionMode,
  RequestAction,
  RequestAnswer,
  SteerInput,
  TurnChoice,
  TurnFile,
  TurnInput,
  TurnLink,
} from "@clawtrate/agents";
import { BOT_FOLDER } from "./bots/bot.ts";
import { partsInside, type DiskNames } from "./bots/index.ts";
import type { LocalWorkHome } from "@clawtrate/core";
import { shownComputer } from "./computer-name.ts";
import { hashText, isDeviceName as isWindowsDevice, readSteadyBytes, walk } from "./bots/files.ts";
import { RECEIVED_FOLDER, receiveFiles } from "./bots/received.ts";
import {
  areGivenReferences,
  referenceFiles,
  referencesText,
  type GivenReference,
} from "./bots/references.ts";
import {
  type CarriedFile,
  carriedFilesOf,
  NotCarriedError,
  receiveParts,
  type Receiving,
  writeFailed,
} from "./carry.ts";
import { asksNotYetLine, fullNotAllowedLine } from "./bots/ask-words.ts";
import { CANT_ASK_REFUSED, updateToAskLine } from "./devices/roles.ts";
import { HomeInUseError, prepareHome } from "./home.ts";
import { keyedSocket, keyUrl, pinnedSocket, showsKey } from "./key-check.ts";
import { PIN_PATTERN } from "./lan/key.ts";
import {
  MOVE_LOST,
  MOVE_NOT_JOINED,
  MOVE_NOT_LINKED,
  MOVE_TOO_OLD,
  isKey as isMoveKey,
  isTime as isMoveTime,
  leavingFor,
  moveOut,
  MoveRefused,
  type Moved,
  type OwnBots,
} from "./move.ts";
import { notOffered, type Offer, offerFile } from "./offer.ts";
import { type HomeLock, takeHomeLock } from "./record-switch.ts";
import { Refusal } from "./refusal.ts";
import { HARD_FRAME_BYTES, PING_INTERVAL_MS } from "./server.ts";
import { messagesOf, startToolProxy, type ToolAnswer, type ToolRequest } from "./tool-proxy.ts";
import { engineCard } from "./tools/message-bot.ts";
import { setEffort } from "./tools/run-settings.ts";
import { shellModels, type KeptModel } from "./agents/models.ts";
import { sendFile } from "./tools/send-file.ts";
import { processStartedAt } from "./update.ts";
import {
  AGENT_NAMES,
  type BotAgent,
  ENGINE_PROTOCOL,
  isDeviceName,
  isOffered,
  type Payload,
  type ShellMove,
} from "./wire/frames.ts";
import { MAX_CLIENT_FRAME_BYTES } from "./wire/protocol.ts";

/** This computer's switch and limit, in its home. */
export const WORK_FILE = "work.json";
/**
 * The home this computer joined. It is made only where none is, so of two joins at once one keeps
 * its home, and it is removed only for the session it names.
 */
export const JOINED_FILE = "joined.json";
/** Earlier app joins awaiting only a Leave acknowledgement. Never used to start work. */
const DEPARTURES_FILE = "departures.json";
/** Held by the one process changing these files; `work`, `work join` and `work leave` can overlap. */
export const LOCK_FILE = "work.lock";
/** A lock this old was left by a process that stopped while it held it. */
const LOCK_STALE_MS = 10_000;
/** How long a change waits for another process's before it is refused. */
const LOCK_WAIT_MS = 1_000;
export const BUSY = "Another clawtrate-engine work is changing this computer's place. Try again.";
/**
 * Names the one program keeping this computer's link to the home it joined, by its pid. Two would
 * each take the home's turns and moves on the same session.
 */
export const HOLDER_FILE = "work.pid";
/**
 * The lock that program holds until its link has closed, taken as the engine's own is
 * (`takeHomeLock`): the system lets it go when the program ends. `work.pid` stays beside it, for a
 * version that only looks there.
 */
export const LINK_LOCK_FILE = "link.lock";
export const WORK_HELD =
  "Another program on this computer, such as Clawtrate moving bots, is already working for the engine it joined. Try again once it stops.";
/** A dial, or an answer on it, that has not come by then is given up. */
export const DIAL_MS = 10_000;
/** A link that has heard nothing from the home this long, its pings included, is cut and dialled again. */
export const LINK_QUIET_MS = 2 * PING_INTERVAL_MS + DIAL_MS;
/** The wait before dialling again doubles from this, while the home can't be reached... */
export const RECONNECT_FIRST_MS = 1000;
/** ...to this at most. */
export const RECONNECT_MAX_MS = 60_000;

/** The engine's permission modes, the strictest first. */
const MODES: readonly PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];
/** This computer's own address, as an SSH forward ends on it: the only one dialled in plain text. */
const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

// The refusals of a session the home asked for are shown in its task there: they name this computer
// as the home's person knows it.
export const SWITCH_OFF =
  "The machine this bot works on doesn't let another engine run bots there now.";
export const NOT_JOINED = "The machine this bot works on hasn't joined another engine.";
const ADDRESS_LINE =
  "The home's address is wss:// with its host, or ws:// with this computer's own 127.0.0.1, localhost or [::1] and a port, as an SSH forward gives it.";
const NOT_THE_CODES =
  "That address answered as another engine than the code's. Nothing was joined.";
const JOINED_MEANWHILE = "This computer joined another engine meanwhile. Nothing else was joined.";
const NOT_THE_JOINED = "The engine there is not the one this computer joined; it was not linked.";
const LEAVE = JSON.stringify({ t: "leave" });
const PING = JSON.stringify({ t: "ping" });

/** The home this computer joined, and its session there. */
export interface Joined {
  /** The local app accepted this invitation and keeps its link open. */
  desktop?: true;
  address: string;
  /** The home's engine id, which every welcome must carry. */
  engineId: string;
  /** The home's key, for an address on the local network: the connection itself shows it there. */
  pin?: string;
  /**
   * The home's key, for any other address but this computer's own: checked at the home's `/key`.
   * None from a program before this, or for a home that shows none.
   */
  key?: string;
  id: string;
  token: string;
  /** Left here and not yet confirmed there: `work` tells the home when it next reaches it. */
  leaving?: true;
  /** The home's computer, as its engine named it in its welcome; none from an engine not told. */
  name?: string;
}

/** How the home is reached: its address, and its key where that is known. */
type Reached = Pick<Joined, "address" | "pin" | "key">;

export interface WorkState {
  /** "Let ‹home› run bots here". */
  on: boolean;
  /** "Most a bot may do here": null is no limit. */
  limit: PermissionMode | null;
  home?: Joined;
}

/** This computer's own home for this work when none is given: apart from `serve`'s. */
export const defaultWorkHome = (personHome: string): string => join(personHome, ".clawtrate-work");

const isMode = (value: unknown): value is PermissionMode => MODES.includes(value as PermissionMode);
/** An engine's and a session's id, as the home makes them: a UUID. */
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
/** A session's token, as the home makes it: 32 random bytes in base64url. */
const isToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);

/** A frame's object, or undefined for anything that is not one. */
function frameOf(data: RawData | string): Record<string, unknown> | undefined {
  try {
    const frame: unknown = JSON.parse(String(data));
    return typeof frame === "object" && frame !== null && !Array.isArray(frame)
      ? (frame as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export const NO_SUCH_SUBSCRIPTION =
  "The machine this bot works on runs a bot only on its own sign-in of the bot's agent.";
/** What the home is told of a frame of its that isn't one this computer takes. */
const REFUSED = "The machine this bot works on didn't take that.";
/** What the home is told of a session that failed to open for a reason of the program's own. */
export const COULD_NOT_START = "The machine this bot works on couldn't start the bot's program.";
/** A program that hasn't opened in this long is taken as one that couldn't start. */
export const OPEN_WAIT_MS = 5 * 60_000;
/** Why a turn there ended when its program asked something too long to send home. */
export const ASKED_TOO_MUCH =
  "The bot asked something too long to send to the engine it works for, so its turn was stopped.";
/** Why a turn there ended when its program asked to change this computer's own work settings. */
export const CHANGES_WORK =
  "The machine stopped this run because it couldn't verify that the requested access was safe for its work settings. What a bot may do there is set on that computer with clawtrate-engine work limit.";
/** ...and of a turn, a steer or an answer its program wouldn't take. */
export const PROGRAM_REFUSED = "The bot's program on the machine it works on didn't take that.";
/** At most this many sessions run here for the home, on one link and in all. */
export const MAX_SESSIONS = 16;
export const TOO_MANY_SESSIONS = `The machine this bot works on runs at most ${MAX_SESSIONS} sessions for another engine at once.`;
/** The conversations this computer's own sessions reported, by bot: the only ones it resumes. */
export const CONVERSATIONS_FILE = "conversations.json";
/** Each bot's newest this many are kept. */
const CONVERSATIONS_KEPT = 64;
/**
 * The name each file sent with a message was given in its bot's `received/` here, by bot and file,
 * so one whose message is sent again finds its copy.
 */
export const PLACED_FILE = "placed.json";
/** Each bot's newest this many are kept: those of ten messages with the most files. */
const PLACED_KEPT = 100;
/** The folder of this home files come into from the home, a folder of its own for each message. */
export const INCOMING_FOLDER = "incoming";
/** How a value the agent's program was told to hide shows in what goes home. */
const HIDDEN = "[hidden]";

/**
 * A refusal in this file's own words, which the home may be told. Anything else, such as a
 * program's error naming a path here, reaches the home only as a fixed line.
 */
export class Said extends Error {
  unfinished?: ShellMove["unfinished"];
}
/** A refusal the home says in words of its own: these are for one from before it could. */
class SaidThere extends Said {
  readonly why:
    | { readonly cantAsk: true }
    | { readonly asksNotYet: true; readonly fullNotAllowed?: true }
    | { readonly folderSettings: SettingsRefusal };

  constructor(why: SaidThere["why"], message: string) {
    super(message);
    this.why = why;
  }
}
/** A frame to the home stays within what the home takes from a socket. */
const WORK_FRAME_BYTES = MAX_CLIENT_FRAME_BYTES;

/** One link's turns, as `serve` makes them, and a move's parts it sends. */
interface Served {
  receive(body: Record<string, unknown>): void;
  /** Sends the home a part of a move: its answer, or the home's refusal. */
  move(body: Record<string, unknown>): Promise<unknown>;
  close(): void;
}

/** A session the home opened on the link, and the turn it runs now, the only one its proxy takes. */
interface Serving {
  session?: AgentSession;
  readonly requests: Map<string, () => boolean>;
  turnId: string | undefined;
  /** The mode it opened at, held to the limit as it is now before each turn. */
  mode?: PermissionMode | undefined;
  /** Its bot's name, as the home sent it with its last turn; none from a home before that. */
  botName?: string;
  readonly botId: string;
  /** The bot's copies of the next turn's files, by the home's id for each. */
  files?: ReadonlyMap<string, TurnFile>;
  /** The files offered to the home with calls it hasn't answered yet, by the number of each offer. */
  readonly offers: Map<string, { turnId: string; offer: Offer }>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isNames = (value: unknown): value is { id: string; name: string }[] =>
  Array.isArray(value) &&
  value.every((each) => isObject(each) && isText(each.id) && isText(each.name));

/** The conversations this computer's sessions reported for each bot; none when unreadable. */
function reportedConversations(home: string): Record<string, string[]> {
  try {
    return (
      readKept<Record<string, string[]>>(join(home, CONVERSATIONS_FILE), (kept) =>
        Object.values(kept).every((ids) => Array.isArray(ids) && ids.every(isText)),
      ) ?? {}
    );
  } catch {
    return {};
  }
}

/** Keeps `id` as a conversation a session here reported for `botId`. */
function keepConversation(home: string, botId: string, id: string): void {
  try {
    locked(home, () => {
      const kept = reportedConversations(home);
      const ids = [...(kept[botId] ?? []).filter((each) => each !== id), id];
      writeKept(join(home, CONVERSATIONS_FILE), {
        ...kept,
        [botId]: ids.slice(-CONVERSATIONS_KEPT),
      });
    });
  } catch {
    // Busy or unwritable: that conversation starts afresh next time instead.
  }
}

/** The names kept for the files each bot was sent, as `[file, name]`; none when unreadable. */
function placedNames(home: string): Record<string, [string, string][]> {
  const isPlaced = (each: unknown) =>
    Array.isArray(each) &&
    each.length === 2 &&
    isText(each[0]) &&
    isText(each[1]) &&
    basename(each[1]) === each[1];
  try {
    return (
      readKept<Record<string, [string, string][]>>(join(home, PLACED_FILE), (kept) =>
        Object.values(kept).every((files) => Array.isArray(files) && files.every(isPlaced)),
      ) ?? {}
    );
  } catch {
    return {};
  }
}

/** Keeps `name` as the one the file `fileId` is given in the folder of the bot `whose`. */
function keepPlaced(home: string, whose: string, fileId: string, name: string): void {
  try {
    locked(home, () => {
      const kept = placedNames(home);
      const files = (kept[whose] ?? []).filter(([id]) => id !== fileId);
      files.push([fileId, name]);
      writeKept(join(home, PLACED_FILE), { ...kept, [whose]: files.slice(-PLACED_KEPT) });
    });
  } catch {
    // Busy or unwritable: the message still goes. Sent again after a cut link, the file gets a
    // second copy.
  }
}

const linksOf = (value: unknown): TurnLink[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Said(REFUSED);
  return value.map((link) => {
    if (!isObject(link) || !isText(link.taskId) || !isText(link.name)) throw new Said(REFUSED);
    return { taskId: link.taskId, name: link.name };
  });
};

const choiceOf = (value: unknown): TurnChoice => {
  if (!isObject(value) || typeof value.fast !== "boolean") throw new Said(REFUSED);
  const choice: { -readonly [K in keyof TurnChoice]: TurnChoice[K] } = { fast: value.fast };
  for (const key of ["model", "effort", "fastTier"] as const) {
    const given = value[key];
    if (given === undefined) continue;
    if (!isText(given)) throw new Said(REFUSED);
    choice[key] = given;
  }
  return choice;
};

/**
 * A turn as the home sends it, taken field by field. It names each of its files by the home's id
 * alone, one of `placed`, which this computer put in the bot's folder: a path is never the home's
 * to name.
 */
function turnInputOf(value: unknown, placed?: ReadonlyMap<string, TurnFile>): TurnInput {
  if (!isObject(value) || !isText(value.turnId) || !isText(value.text)) throw new Said(REFUSED);
  if (!Array.isArray(value.files)) throw new Said(REFUSED);
  const files = value.files.map((file: unknown) => {
    const found = isObject(file) && isText(file.id) ? placed?.get(file.id) : undefined;
    if (found === undefined) throw new Said(REFUSED);
    return found;
  });
  const { context, history, command, choice } = value;
  if (!(context === undefined || isText(context))) throw new Said(REFUSED);
  if (!(history === undefined || isText(history))) throw new Said(REFUSED);
  if (!(command === undefined || typeof command === "boolean")) throw new Said(REFUSED);
  const links = linksOf(value.links);
  return {
    turnId: value.turnId,
    text: value.text,
    files,
    ...(links.length > 0 && { links }),
    ...(context !== undefined && { context }),
    ...(history !== undefined && { history }),
    ...(command !== undefined && { command }),
    ...(choice !== undefined && { choice: choiceOf(choice) }),
  };
}

function steerInputOf(value: unknown): SteerInput {
  if (!isObject(value) || !isText(value.text) || value.files !== undefined) throw new Said(REFUSED);
  const links = linksOf(value.links);
  return { text: value.text, ...(links.length > 0 && { links }) };
}

function responseOf(value: unknown): { requestId: string; answer: RequestAnswer } {
  const answer = isObject(value) ? value.answer : undefined;
  if (!isObject(value) || !isText(value.requestId) || !isObject(answer)) throw new Said(REFUSED);
  if (isText(answer.optionId))
    return { requestId: value.requestId, answer: { optionId: answer.optionId } };
  if (isText(answer.text)) return { requestId: value.requestId, answer: { text: answer.text } };
  throw new Said(REFUSED);
}

const realFolder = (folder: string): string | undefined => {
  try {
    return realpathSync(folder);
  } catch {
    return undefined;
  }
};

/**
 * A grant with no targets, or only part of one, can't rule out a change to this computer. More
 * access names every place it lets the program write: none for network or reading alone.
 */
function changesWork(settings: OwnSettings, action: RequestAction | undefined): boolean {
  if (action === undefined || action.kind === "tool") return false;
  settings.refresh();
  if (action.kind === "command") {
    return (
      !action.command?.trim() || settings.command(action.command, [settings.folder]) !== "none"
    );
  }
  const { kind, paths } = action;
  if (paths === undefined || (kind !== "access" && paths.length === 0)) return true;
  return paths.some(
    (path) =>
      !path.trim() ||
      path.includes("…") ||
      (kind === "access" ? settings.covers(path) : settings.path(path)),
  );
}

/**
 * Makes an event as the home is sent it: a file a work item names inside the bot's folder here is
 * named from that folder, and the folder is "." in its detail, in a message, a question, a failed
 * turn's words, a warning, and what a command says of itself. A question's option keeps its id,
 * which the answer names. An approval stays exact, and so do a work item's title and input: they
 * are what ran. No path here names the home's.
 */
function outwardFrom(given: readonly (string | undefined)[]): (event: AgentEvent) => AgentEvent {
  // The longer first: one can end with the other.
  const folders = given
    .filter((folder) => folder !== undefined)
    .sort((one, other) => other.length - one.length);
  // Another bot's folder can go on from this one's name, in what a bot's id is made of.
  const without = (text: string): string =>
    folders.reduce(
      (said, folder) =>
        said.replaceAll(folder, (found, at: number) =>
          /[A-Za-z0-9-]/.test(said.charAt(at + folder.length)) ? found : ".",
        ),
      text,
    );
  /** The same of a text that may go on: an end that can be the folder's, or its start, is left out. */
  const soFar = (text: string): string => {
    const ends = folders.map((folder) => {
      let length = Math.min(folder.length, text.length);
      while (!text.endsWith(folder.slice(0, length))) length -= 1;
      return length;
    });
    return without(text.slice(0, text.length - Math.max(0, ...ends)));
  };
  /** One that a program's adapter cuts at `max` may be cut; its last space went with the cut. */
  const asked = (text: string, max: number): string =>
    text.length < max - 1 ? without(text) : soFar(text) || ".";
  const inside = (path: string): string => {
    if (!isAbsolute(path)) return path;
    for (const folder of folders) {
      const from = relative(folder, path);
      if (from !== "" && !from.startsWith("..") && !isAbsolute(from)) return from;
    }
    return path;
  };
  return (event) => {
    if (event.type === "message") {
      return { ...event, text: (event.streaming ? soFar : without)(event.text) };
    }
    if (event.type === "request" && event.kind === "question") {
      return {
        ...event,
        prompt: asked(event.prompt, ASK_PROMPT_MAX_CHARS),
        options: event.options.map((option) => ({
          ...option,
          label: asked(option.label, ASK_LABEL_MAX_CHARS),
          ...(option.description !== undefined && { description: without(option.description) }),
        })),
        ...(event.text !== undefined && { text: without(event.text) }),
      };
    }
    if (event.type === "turn_ended" && event.outcome === "failed") {
      const { message } = event.failure;
      if (message === undefined) return event;
      return { ...event, failure: { ...event.failure, message: without(message) } };
    }
    if (event.type === "notice" && event.notice.kind === "warning") {
      return { ...event, notice: { ...event.notice, text: without(event.notice.text) } };
    }
    if (event.type === "commands") {
      const said = (text: string) => asked(text, COMMAND_TEXT_MAX_CHARS);
      return {
        ...event,
        commands: event.commands.map((command) => ({
          ...command,
          ...(command.description !== undefined && { description: said(command.description) }),
          ...(command.hint !== undefined && { hint: said(command.hint) }),
        })),
      };
    }
    if (event.type !== "work_item") return event;
    // What it read is this computer's, and the home reads nothing of it.
    const { reads: _reads, ...rest } = event;
    const thought = event.kind === "thinking" && event.status === "running";
    return {
      ...rest,
      ...(rest.detail !== undefined && { detail: (thought ? soFar : without)(rest.detail) }),
      ...(event.changes && {
        changes: event.changes.map((change) => ({ ...change, path: inside(change.path) })),
      }),
    };
  };
}

/** A file this computer keeps, undefined when there is none; nothing in one is ever guessed at. */
function readKept<T>(
  path: string,
  fits: (kept: Record<string, unknown>) => boolean,
): T | undefined {
  let text: string;
  try {
    if (!lstatSync(path).isFile()) throw new Error("not a file");
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Refusal(`${path} cannot be read.`, "settings", { cause: error });
  }
  const kept = frameOf(text);
  if (kept === undefined || !fits(kept)) {
    throw new Refusal(`${path} cannot be understood; it is left as it is.`, "settings");
  }
  return kept as T;
}

/** Replaces the file whole: a stop part-way leaves the one before it, never half of either. */
function writeKept(path: string, value: object): void {
  const temporary = `${path}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(value)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
}

const waited = new Int32Array(new SharedArrayBuffer(4));

/** Runs `change`, which reads and writes this computer's files, while no other process does. */
function locked<T>(home: string, change: () => T): T {
  const lock = join(home, LOCK_FILE);
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const heldSince = statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    if (Date.now() - heldSince > LOCK_STALE_MS) rmSync(lock, { force: true });
    else if (Date.now() > until) throw new Error(BUSY);
    else Atomics.wait(waited, 0, 0, 10);
  }
  try {
    return change();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * Whether the holder still runs: process `pid`, asked with signal 0, which sends nothing (another
 * user's answers too), started when `startedAt` says. After a restart the system can give its pid
 * to another program, whose start differs. A holder that wrote no start, or one `ps` can't read,
 * is taken by its pid alone.
 */
function running(pid: number, startedAt: number | undefined): boolean {
  if (pid < 2) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const now = startedAt === undefined ? undefined : processStartedAt(pid);
  return now === undefined || Math.abs(now - startedAt!) <= 2_000;
}

/** This process's own links, by their work folder, each until it has closed or the next has it. */
const ownLinks = new Map<string, { lock: HomeLock; signal: AbortSignal; done: Promise<void> }>();

/**
 * Takes this computer's link for this process (`LINK_LOCK_FILE`, `HOLDER_FILE`) and keeps it while
 * `run` does: refused while another program holds it, or another `startWork` here that wasn't told
 * to stop. One here that is closing hands its lock on, and `run` waits until it has closed.
 */
function holdLink(home: string, signal: AbortSignal): (run: () => Promise<void>) => Promise<void> {
  const path = join(home, HOLDER_FILE);
  const holder = (): { pid: number; startedAt?: number } | undefined => {
    try {
      return readKept<{ pid: number; startedAt?: number }>(
        path,
        (kept) =>
          Number.isSafeInteger(kept.pid) &&
          (kept.startedAt === undefined || Number.isSafeInteger(kept.startedAt)),
      );
    } catch {
      return undefined;
    }
  };
  const before = ownLinks.get(home);
  if (before?.signal.aborted === false) throw new Said(WORK_HELD);
  let lock: HomeLock;
  try {
    lock = before?.lock ?? takeHomeLock(home, LINK_LOCK_FILE);
  } catch (error) {
    throw error instanceof HomeInUseError ? new Said(WORK_HELD) : error;
  }
  try {
    locked(home, () => {
      const held = holder();
      if (held !== undefined && held.pid !== process.pid && running(held.pid, held.startedAt))
        throw new Said(WORK_HELD);
      const startedAt = processStartedAt(process.pid);
      writeKept(path, { pid: process.pid, ...(startedAt !== undefined && { startedAt }) });
    });
  } catch (error) {
    if (before === undefined) lock.release();
    throw error;
  }
  return (run) => {
    const own = { lock, signal, done: Promise.resolve() };
    ownLinks.set(home, own);
    own.done = (before?.done ?? own.done)
      .catch(() => {})
      .then(run)
      .finally(() => {
        if (ownLinks.get(home) !== own) return;
        ownLinks.delete(home);
        try {
          locked(home, () => holder()?.pid === process.pid && rmSync(path, { force: true }));
        } catch {
          // Left for the next to take over, as one this process held or whose process ended.
        }
        lock.release();
      });
    return own.done;
  };
}

/** The engine's socket at a home's address; plain text only to this computer's own loopback. */
function socketUrl(address: string, pin?: string): string {
  let url: URL | undefined;
  try {
    url = new URL(address);
  } catch {
    url = undefined;
  }
  const fits =
    url?.protocol === "wss:" ||
    (url?.protocol === "ws:" && LOOPBACK.has(url.hostname) && url.port !== "" && pin === undefined);
  if (!fits) throw new Refusal(ADDRESS_LINE, "usage");
  return new URL("/ws", url).href;
}

const isPin = (value: unknown): value is string =>
  typeof value === "string" && PIN_PATTERN.test(value);

/**
 * An address as `work join` is given it, with the home's key after `#key=`. A program from before
 * the key reads the address alone, and keeps both.
 */
function withKey(given: string): { address: string; key?: string } {
  const [address = "", key] = given.split("#key=", 2);
  return { address, ...(key !== undefined && { key }) };
}

/** Whether an address is this computer's own, whose engine is known without its key. */
const isOwn = (address: string): boolean => LOOPBACK.has(new URL(address).hostname);

const isJoined = (kept: Record<string, unknown>): kept is Joined & Record<string, unknown> => {
  const { address, engineId, pin, key, id, token, leaving } = kept;
  if (typeof address !== "string" || !isId(engineId) || !isId(id) || !isToken(token)) return false;
  if ((pin !== undefined && !isPin(pin)) || (key !== undefined && !isPin(key))) return false;
  if (leaving !== undefined && leaving !== true) return false;
  try {
    socketUrl(address, pin);
    return true;
  } catch {
    return false;
  }
};

/** The same join: a link or a session made for one is never another's. */
const sameJoin = (a: Joined | undefined, b: Joined): boolean =>
  a?.id === b.id && a.engineId === b.engineId;

export const joinKey = (joined: Joined) => `${joined.engineId}/${joined.id}`;

const readSwitch = (home: string): Pick<WorkState, "on" | "limit"> => {
  const kept = readKept<WorkState>(
    join(home, WORK_FILE),
    ({ on, limit }) => typeof on === "boolean" && (limit === null || isMode(limit)),
  );
  return { on: kept?.on ?? false, limit: kept?.limit ?? null };
};

function readJoined(home: string): Joined | undefined {
  const kept = readKept<Joined>(join(home, JOINED_FILE), isJoined);
  if (kept === undefined) return undefined;
  // A name that doesn't read leaves the join as it is, unnamed.
  if (kept.name !== undefined && !isDeviceName(kept.name)) delete kept.name;
  const { address, key } = withKey(kept.address);
  const named = kept.pin === undefined && isPin(key) && !isOwn(address) ? { key } : {};
  return { ...named, ...kept, address };
}

/** Keeps what the home's engine says now, while the join kept is still `joined`. */
function keepSaid(home: string, joined: Joined, said: Pick<Joined, "name" | "key">): void {
  try {
    locked(home, () => {
      const kept = readJoined(home);
      if (kept === undefined || !sameJoin(kept, joined)) return;
      // A key is for the address it was shown at, and never takes another's place.
      if (said.key !== undefined && (kept.address !== joined.address || knownKey(kept))) return;
      writeKept(join(home, JOINED_FILE), { ...kept, ...said });
    });
  } catch {
    // Unreadable, or busy: the next welcome says it again.
  }
}

/** The key the home is checked against, on whichever way in; none while it isn't known. */
const knownKey = ({ pin, key }: { pin?: string; key?: string }): string | undefined => pin ?? key;

/** What this computer keeps; switched off, at no limit and joined to nothing when it keeps nothing. */
export function readWork(home: string): WorkState {
  const joined = readJoined(home);
  return { ...readSwitch(home), ...(joined && { home: joined }) };
}

/** Turns the switch on or off, or sets the limit: here, at once, whatever the home asks. */
export function setWork(home: string, change: Partial<Pick<WorkState, "on" | "limit">>): void {
  prepareHome(home);
  locked(home, () => writeKept(join(home, WORK_FILE), { ...readSwitch(home), ...change }));
}

/** Forgets the home, only while the join kept is still `joined`: a later join's is never lost. */
function forget(home: string, joined: Joined): void {
  try {
    locked(home, () => {
      if (sameJoin(readJoined(home), joined)) rmSync(join(home, JOINED_FILE));
    });
  } catch {
    // Unreadable, or busy: left as it is.
  }
}

/**
 * Whether a session opened at `mode` goes past this computer's limit now: none is the agent's own
 * default, which every limit is below.
 */
const pastLimit = (mode: PermissionMode | undefined, limit: PermissionMode | null): boolean =>
  limit !== null && (mode === undefined || MODES.indexOf(mode) > MODES.indexOf(limit));

/** Why a turn there didn't start: the machine's person lowered its limit below its session's. */
export const LIMIT_LOWERED =
  "The machine this bot works on now lets a bot do less there. Send the message again to run within that.";

/** The stricter of a bot's own setting and this computer's limit; none is no limit. */
export function stricter(
  asked: PermissionMode | undefined,
  limit: PermissionMode | null,
): PermissionMode | undefined {
  if (limit === null) return asked;
  if (asked === undefined) return limit;
  return MODES[Math.min(MODES.indexOf(asked), MODES.indexOf(limit))];
}

/**
 * A socket to the home. Where its key is known, the key the home shows is checked before anything is
 * sent, and another key ends the socket: with a pin, the one the connection itself shows; else the
 * one at the home's `/key`. `other` is called for another key there.
 */
function socketTo({ address, pin, key }: Reached, other?: () => void): WebSocket {
  const options = { handshakeTimeout: DIAL_MS, maxPayload: HARD_FRAME_BYTES };
  const url = socketUrl(address, pin);
  if (pin === undefined && key !== undefined) {
    const carrier = new WebSocket(keyUrl(url), options);
    return keyedSocket(carrier, key, (found) => found === "other" && other?.(), options);
  }
  if (pin !== undefined) return pinnedSocket(url, pin, undefined, options);
  const socket = new WebSocket(url, options);
  // Every failure also closes the socket, which is where each is handled.
  socket.on("error", () => {});
  return socket;
}

/** Whether a welcome is the home's: its engine, this protocol, and `work` alone. */
const fromHome = (frame: Record<string, unknown>, engineId: string): boolean =>
  frame.t === "welcome" &&
  frame.protocol === ENGINE_PROTOCOL &&
  frame.engineId === engineId &&
  Array.isArray(frame.scopes) &&
  frame.scopes.length === 1 &&
  frame.scopes[0] === "work";

/**
 * Whether the home says this computer's session there has ended: it names its own engine and that
 * session. Any other refusal ends only the link and leaves the join in place.
 */
function endedThere(frame: Record<string, unknown> | undefined, joined: Joined): boolean {
  const ended = frame?.ended as Record<string, unknown> | null | undefined;
  return (
    frame?.t === "refused" &&
    frame.reason === "revoked" &&
    typeof ended === "object" &&
    ended !== null &&
    ended.engineId === joined.engineId &&
    ended.machineId === joined.id
  );
}

/**
 * Dials the home and says `hello`; resolves with the open socket and the home's first answer. The
 * socket ends whenever `signal` aborts.
 */
function dial(
  at: Reached,
  hello: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ socket: WebSocket; answer: Record<string, unknown> }> {
  let said = "The home didn't answer.";
  const socket = socketTo(at, () => (said = NOT_THE_CODES));
  const stop = (): void => socket.terminate();
  signal?.addEventListener("abort", stop, { once: true });
  socket.once("close", () => signal?.removeEventListener("abort", stop));
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => socket.terminate(), DIAL_MS);
    socket.once("open", () => socket.send(JSON.stringify(hello)));
    socket.once("message", (data) => {
      clearTimeout(late);
      const answer = frameOf(data);
      if (answer !== undefined) return resolve({ socket, answer });
      socket.terminate();
      reject(new Error("The home's answer couldn't be read."));
    });
    socket.once("close", () => {
      clearTimeout(late);
      reject(signal?.aborted ? signal.reason : new Error(said));
    });
  });
}

/** Sends `frame` and resolves with the next answer, or undefined once the socket has closed. */
function told(socket: WebSocket, frame: string): Promise<Record<string, unknown> | undefined> {
  if (socket.readyState !== WebSocket.OPEN) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const late = setTimeout(() => socket.terminate(), DIAL_MS);
    const done = (answer?: Record<string, unknown>): void => {
      clearTimeout(late);
      socket.off("message", heard);
      socket.off("close", gone);
      resolve(answer);
    };
    const heard = (data: RawData): void => done(frameOf(data));
    const gone = (): void => done();
    socket.on("message", heard);
    socket.on("close", gone);
    socket.send(frame);
  });
}

/** Closes the socket and waits until it has: until then the home counts it connected. */
async function closed(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return;
  const shut = new Promise((resolve) => socket.once("close", resolve));
  socket.close();
  await shut;
}

/**
 * Where the home is, as its work code came: its address, with its key after `#key=`, the engine's
 * id, and the pin of its key on the local network.
 */
export interface HomeAddress {
  address: string;
  engineId: string;
  pin?: string;
}

/**
 * Whether the home, which has a new key and took a new code, still takes the session kept here too:
 * it then goes on with that key, in the place it had. One the home refuses, or a Leave that waited
 * and is told now, leaves the place to the session the code made.
 */
async function goesOn(
  home: string,
  joined: Joined,
  at: Reached,
  signal?: AbortSignal,
): Promise<boolean> {
  const hello = { t: "hello", protocol: ENGINE_PROTOCOL, credential: joined.token };
  const { socket, answer } = await dial(at, hello, signal);
  try {
    if (!fromHome(answer, joined.engineId)) return false;
    if (joined.leaving) {
      await told(socket, LEAVE);
      return false;
    }
    locked(home, () => {
      signal?.throwIfAborted();
      if (!readSwitch(home).on) throw new Error(SWITCH_OFF);
      const kept = readJoined(home);
      if (kept === undefined || !sameJoin(kept, joined)) throw new Error(JOINED_MEANWHILE);
      const { pin: _pin, key: _key, ...session } = kept;
      writeKept(join(home, JOINED_FILE), { ...session, ...at });
    });
    return true;
  } finally {
    await closed(socket);
  }
}

/**
 * Joins the home with a work code its person made, once this computer's switch is on: both are
 * needed. The home must answer as the engine the code came from. A computer works for one home at a
 * time. An active join takes a code only from that home, and only with a new key of its.
 * The app may accept a fresh invitation while its previous Leave awaits confirmation.
 * Resolves with whether the home confirmed the session kept; unconfirmed, it stays kept, and `work`
 * links it, or forgets it once the home says it ended.
 */
export async function joinHome(
  home: string,
  at: HomeAddress,
  code: string,
  name: string,
  signal?: AbortSignal,
  /** Only a local confirmation may turn on work as part of a first join. */
  desktop = false,
): Promise<boolean> {
  const { engineId, pin } = at;
  const { address, key } = withKey(at.address);
  socketUrl(address, pin);
  if (!isId(engineId)) throw new Refusal("Give the home's engine id with --engine.", "usage");
  if ([pin, key].some((each) => each !== undefined && !isPin(each))) {
    throw new Refusal("That is not an engine's pin.", "usage");
  }
  const reached: Reached = {
    address,
    ...(pin !== undefined ? { pin } : key !== undefined && { key }),
  };
  // This computer's own address keeps no key: it is checked for the code alone.
  const kept: Reached = isOwn(address) && pin === undefined ? { address } : reached;
  // A fresh Off during a first join wins even when the switch was already off. Each
  // switch write replaces the file, so remember which one the person consented over.
  const switchVersion = () => statSync(join(home, WORK_FILE), { throwIfNoEntry: false })?.ino;
  const before = desktop ? switchVersion() : undefined;
  const state = readWork(home);
  const replacing = desktop && state.home?.desktop === true && state.home.leaving === true;
  const fresh = desktop && (!state.home || replacing);
  if (!state.on && !fresh)
    throw new Error(`${SWITCH_OFF} Turn it on first: clawtrate-engine work on`);
  if (state.home !== undefined && !replacing) {
    const known = knownKey(state.home);
    const given = knownKey(kept);
    const renewed = known !== undefined && given !== undefined && given !== known;
    if (state.home.engineId !== engineId || !renewed) {
      throw new Error("This computer works for another engine already. Leave it first.");
    }
  }
  const { socket, answer } = await dial(
    reached,
    { t: "hello", protocol: ENGINE_PROTOCOL, join: { code, name } },
    signal,
  );
  try {
    const machine = (answer.machine ?? {}) as Record<string, unknown>;
    if (!fromHome(answer, engineId) || !isId(machine.id) || !isToken(machine.token)) {
      // A session another engine gave is not kept there either.
      if (answer.t === "welcome") await told(socket, LEAVE);
      throw new Error(
        answer.t === "welcome"
          ? NOT_THE_CODES
          : "The home didn't take that code. A work code is good once, for 5 minutes.",
      );
    }
    const host = (answer.computer as Record<string, unknown> | undefined)?.host;
    const joined: Joined = {
      ...kept,
      ...(desktop && { desktop: true as const }),
      engineId,
      id: machine.id,
      token: machine.token,
      ...(isDeviceName(host) && { name: host }),
    };
    try {
      prepareHome(home);
      // The home showed the new key and took the code: the session the code made isn't needed.
      if (
        !replacing &&
        state.home !== undefined &&
        (await goesOn(home, state.home, kept, signal))
      ) {
        await told(socket, LEAVE);
        return true;
      }
      // Checked again as it is kept: the switch may have turned off, or another join been kept.
      locked(home, () => {
        const now = readWork(home);
        signal?.throwIfAborted();
        const enable = fresh && !state.on && before === switchVersion();
        if (!now.on && !enable) throw new Error(`${SWITCH_OFF} Nothing was joined.`);
        if (now.home !== undefined && !(state.home && sameJoin(now.home, state.home))) {
          throw new Error(JOINED_MEANWHILE);
        }
        if (replacing && now.home) {
          // Its Leave may already have arrived. Only set aside the exact departure still waiting.
          if (!now.home.leaving || now.home.desktop !== true || !knownKey(now.home))
            throw new Error(JOINED_MEANWHILE);
          writeKept(join(home, DEPARTURES_FILE), {
            ...departures(home),
            [joinKey(now.home)]: now.home,
          });
        }
        // Never turn on a previous join, even briefly. A refusal leaves the switch alone.
        writeKept(join(home, JOINED_FILE), joined);
        if (!now.on) {
          try {
            writeKept(join(home, WORK_FILE), { on: true, limit: now.limit });
          } catch (error) {
            if (now.home) writeKept(join(home, JOINED_FILE), now.home);
            else rmSync(join(home, JOINED_FILE));
            throw error;
          }
        }
      });
    } catch (error) {
      // The session the home gave is kept nowhere here, so it is ended there.
      await told(socket, LEAVE);
      throw error;
    }
    // Said once the token is kept: a session nothing is said on after its welcome ends in 10 minutes.
    const confirmed = await told(socket, PING);
    if (endedThere(confirmed, joined)) {
      forget(home, joined);
      throw new Error("The engine ended this computer's session as it joined. Nothing was joined.");
    }
    return confirmed?.t === "pong";
  } finally {
    await closed(socket);
  }
}

/** Whether the home confirms this computer's session there is over: on a `leave`, or before. */
async function toldLeft(joined: Joined, signal?: AbortSignal): Promise<boolean> {
  let socket: WebSocket;
  let answer: Record<string, unknown>;
  try {
    const hello = { t: "hello", protocol: ENGINE_PROTOCOL, credential: joined.token };
    ({ socket, answer } = await dial(joined, hello, signal));
  } catch {
    return false;
  }
  try {
    if (!fromHome(answer, joined.engineId)) return endedThere(answer, joined);
    return endedThere(await told(socket, LEAVE), joined);
  } finally {
    await closed(socket);
  }
}

function departures(home: string): Record<string, Joined> {
  return (
    readKept<Record<string, Joined>>(join(home, DEPARTURES_FILE), (entries) =>
      Object.entries(entries).every(
        ([id, old]) =>
          isObject(old) &&
          isJoined(old) &&
          old.desktop === true &&
          old.leaving === true &&
          (isPin(old.key) || isPin(old.pin)) &&
          id === joinKey(old),
      ),
    ) ?? {}
  );
}

/** A short, key-checked Leave exchange only. No work link, agents, or access to the new join. */
export async function tellDepartures(home: string, signal: AbortSignal): Promise<void> {
  for (const [id, old] of Object.entries(departures(home))) {
    if (signal.aborted) return;
    // A stop between saving the departure and replacing it leaves the original link responsible.
    if (sameJoin(readJoined(home), old) || !(await toldLeft(old, signal))) continue;
    locked(home, () => {
      const pending = departures(home);
      if (pending[id]?.token !== old.token) return;
      delete pending[id];
      if (Object.keys(pending).length) writeKept(join(home, DEPARTURES_FILE), pending);
      else rmSync(join(home, DEPARTURES_FILE));
    });
  }
}

/** The join this Mac accepted, including one switched off since. A pending departure takes no work. */
export function desktopHome(joined: Joined | undefined): LocalWorkHome | null {
  if (joined?.desktop !== true || joined.leaving) return null;
  return {
    id: joinKey(joined),
    name: shownComputer(joined.name ?? new URL(joined.address).hostname),
  };
}

/** The app confirms the exact join under the same lock as a new invitation. Its existing link
 * delivers the departure, including after a restart if the other computer is away. */
export function markLeaving(home: string, expected?: LocalWorkHome): Joined {
  return locked(home, () => {
    const kept = readJoined(home);
    if (kept === undefined) throw new Error(NOT_JOINED);
    if (expected !== undefined) {
      const current = desktopHome(kept);
      if (!current || current.id !== expected.id || current.name !== expected.name)
        throw new Error(JOINED_MEANWHILE);
      writeKept(join(home, WORK_FILE), { ...readSwitch(home), on: false });
    }
    if (kept.leaving !== true) writeKept(join(home, JOINED_FILE), { ...kept, leaving: true });
    return kept;
  });
}

/**
 * Leaves the home: no session here takes work for it from now, and the home is told. The home is
 * forgotten once it confirms; until then it is kept, marked, so `work` can tell it later. Resolves
 * with whether it confirmed.
 */
export async function leaveHome(home: string, signal?: AbortSignal): Promise<boolean> {
  if (readJoined(home) === undefined) throw new Error(NOT_JOINED);
  const joined = markLeaving(home);
  const left = await toldLeft(joined, signal);
  if (left) forget(home, joined);
  return left;
}

/** The timers the link waits with; tests pass one they move by hand. */
export interface WorkClock {
  after(ms: number, fn: () => void): () => void;
}

const SYSTEM_CLOCK: WorkClock = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** What the home asks a session for. Nothing in it names a folder, an environment or a sign-in. */
export interface WorkSessionAsked {
  botId: string;
  agent: string;
  instructions: string;
  references?: GivenReference[];
  /** The bot's own setting; none runs as the agent's program does by default. */
  permissionMode?: PermissionMode;
  /** Every change is asked about, whatever this computer's program is set to. */
  asksEveryTime?: boolean;
  /**
   * The subscription the turn was sent for. This computer runs only its own sign-in of each agent,
   * named by the agent's kind; any other is refused here, never swapped for one.
   */
  subscription?: string;
  resumeSessionId?: string;
  model?: string;
  effort?: string;
  fast?: boolean;
  /** The bot's rules: this computer's program holds them, or the session doesn't open. */
  rules?: BotRules;
  /** The tools the bot asks about before each use; the engine's own are asked about at its home. */
  askFirst?: string[];
  /** The engine's own tools its home asks about itself, while the bot asks before changes. */
  homeAsks?: string[];
}

/** What only this computer gives a session: its own tool proxy, and the secret no event may show. */
export type WorkSessionOwn = Pick<
  OpenSessionInput,
  "toolServer" | "secrets" | "engineToolCard" | "engineAsks"
>;

export interface WorkOptions {
  /** A link kept open by the app must never follow a later command-line join. */
  desktopOnly?: boolean;
  home: string;
  /** This computer's own agents' programs. */
  agents: ReadonlyMap<string, AgentAdapter>;
  /** This computer's own environment for them. */
  env: Readonly<Record<string, string>>;
  /** The work ends once it aborts. */
  signal: AbortSignal;
  clock?: WorkClock;
  log?: (line: string) => void;
  /** This computer's own engine, whose bots `move` takes to the home. */
  own?: OwnBots;
}

export interface Work {
  /** Apply a local change immediately, even where file watching is unavailable. */
  refresh(): void;
  /**
   * A session for one of the home's bots, by this computer's rules alone: refused unless it has
   * joined a home and its switch is on, in the bot's own folder here, with this computer's
   * environment and sign-in, and at the most its agent offers within the stricter of the bot's
   * setting and the limit. `limited` says it was lowered. Every session ends at once when the
   * switch turns off or the home is left.
   */
  open(
    asked: WorkSessionAsked,
    own?: WorkSessionOwn,
    /**
     * The link it is for: refused unless its join is still this computer's, and its program acts
     * only while the link is up.
     */
    link?: { joined: Joined; alive: () => boolean; held: Serving },
  ): Promise<{
    session: AgentSession;
    permissionMode?: PermissionMode;
    limited: boolean;
    /** The bot's folder here, which every turn starts in. */
    folder: string;
    workSettings: OwnSettings;
    /**
     * Keeps what the session says of itself: given each of its events by the one listener that
     * sends them home, so neither misses one the session held for its first.
     */
    heard(event: AgentEvent): void;
  }>;
  /**
   * Moves these of this computer's own engine's bots to the home it joined, over the link, one at a
   * time (`move.ts`). Refused before it has joined, while it leaves, and while the link is down.
   */
  move(botIds: readonly string[]): Promise<Moved[]>;
  /** The first of these bots that can't go there, and why, with nothing sent; refused as `move` is. */
  check(botIds: readonly string[]): Promise<{ botId: string; reason: string } | undefined>;
  /** Settles once the work has ended: aborted, or the home ended this computer's session there. */
  readonly done: Promise<void>;
}

/**
 * Each offered agent's own sign-in on this computer, and the models its program lists, as a look of
 * it finds them, by kind: an agent whose adapter can't look is left out, and one that gave no list
 * has no `models`. A look never rejects.
 */
async function looksHere(
  agents: ReadonlyMap<string, AgentAdapter>,
  env: Readonly<Record<string, string>>,
  cwd: string,
  signal: AbortSignal,
): Promise<{ signIns: Record<string, string>; models: Record<string, KeptModel[]> }> {
  const looks = [...agents]
    .filter(([kind, adapter]) => isOffered(kind) && adapter.look !== undefined)
    .map(async ([kind, adapter]) => {
      const look = await adapter.look!({ env, cwd, signal });
      const state = !look.found
        ? "not-found"
        : "couldNotLook" in look
          ? "unchecked"
          : look.signedIn === true
            ? "ready"
            : look.signedIn === false
              ? "not-signed-in"
              : "unknown";
      return { kind, state, models: "models" in look ? shellModels(look.models) : null };
    });
  const seen = await Promise.all(looks);
  return {
    signIns: Object.fromEntries(seen.map(({ kind, state }) => [kind, state])),
    models: Object.fromEntries(
      seen.flatMap(({ kind, models }) => (models === null ? [] : [[kind, models]])),
    ),
  };
}

/**
 * Keeps this computer linked to the home it joined while its switch is on, dialling again by
 * itself whenever the link is lost, and tells the home of a Leave not yet confirmed. Its rules are
 * read again whenever its home folder changes, and on each of the home's pings. Throws `WORK_HELD`
 * while another program on this computer keeps the link.
 */
export function startWork(options: WorkOptions): Work {
  const { home, agents, env, signal, clock = SYSTEM_CLOCK, log } = options;
  const { botsRoot } = prepareHome(home);
  const workFiles = [
    home,
    ...[
      ...[WORK_FILE, JOINED_FILE, DEPARTURES_FILE, LOCK_FILE, HOLDER_FILE, LINK_LOCK_FILE],
      ...[CONVERSATIONS_FILE, PLACED_FILE],
    ].map((name) => join(home, name)),
  ];
  const holding = holdLink(home, signal);
  try {
    // What an earlier process was sent and didn't finish: the home sends it again from the start.
    rmSync(join(home, INCOMING_FOLDER), { recursive: true, force: true });
  } catch {
    // Tried again at the next start: each message's files come into a folder of their own.
  }
  /** Every session open here, until it closes, with the mode it opened at. */
  const sessions = new Map<AgentSession, PermissionMode | undefined>();
  /** Sessions still opening, for any link: each holds its place among the most there may be. */
  let opening = 0;
  /** The link, once the home has welcomed it. */
  let link:
    | {
        socket: WebSocket;
        joined: Joined;
        leaving: boolean;
        served: Served;
        /** The home said in its welcome that it takes a move of this computer's bots. */
        moves: boolean;
        /** The home said there too that a bot moved to it keeps its weekly limit. */
        movesWeekLimit: boolean;
        routineFiles: boolean;
        /** And that a bot moved to it goes on asking before each use of a tool. */
        askFirst: boolean;
        /** Which of `MOVED_LIMITS` it said a bot moved to it arrives with. */
        movesLimits: readonly unknown[];
        /** And which names of files its disk holds. */
        names: DiskNames;
        /** The home's version, as its welcome said it. */
        version?: string;
        /** Tells the home of this computer's programs, and of whether its limit leaves out full access. */
        says?: () => void;
        /** Whether it does, as the home was last told. */
        fullNotAllowed?: boolean;
      }
    | undefined;
  let wake = (): void => {};

  /**
   * Serves one link: each session the home opens on it, by the home's id for it, its calls, its
   * events back, and its tool requests through this computer's proxy. Every session it opened ends
   * with the link.
   */
  const serve = (out: (body: object) => void, joined: Joined, homeTakesFiles: boolean): Served => {
    const opened = new Map<string, Serving>();
    const toolCalls = new Map<string, { sid: string; resolve: (answer: ToolAnswer) => void }>();
    const moving = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
    /** The files of a message coming in now, for the session its turn starts in: one at a time. */
    let incoming:
      | { held: Serving; files: readonly CarriedFile[]; parts: Receiving; fromBot: boolean }
      | undefined;
    /** Removes what has come of a message's files: `held`'s, or any. */
    const dropIncoming = (held = incoming?.held): void => {
      if (incoming === undefined || incoming.held !== held) return;
      incoming.parts.drop();
      incoming = undefined;
    };
    let ended = false;
    /**
     * A session's own frames, either way, pass only while it may act: the switch on and its mode
     * within the limit. Any other ends with what `check` ends.
     */
    const acts = (sid: unknown): boolean => {
      const held = isText(sid) ? opened.get(sid) : undefined;
      if (held === undefined || refusal(joined, held) === undefined) return true;
      check();
      return false;
    };
    const send = (body: Record<string, unknown>): void => {
      if (!ended && acts(body.sid)) out(body);
    };
    const answer = (id: string, run: () => Promise<object | undefined>, otherwise: string): void =>
      void run().then(
        (value) => send({ kind: "answer", id, ok: true, ...(value && { value }) }),
        (error: unknown) =>
          send({
            kind: "answer",
            id,
            ok: false,
            reason:
              error instanceof Said ||
              error instanceof RulesNotHeldError ||
              error instanceof RulesNotTakenError ||
              error instanceof ProgramNeedsError ||
              error instanceof UntriedVersionError
                ? error.message
                : otherwise,
            // Beside the reason, which a home from before reads.
            ...(error instanceof SaidThere && error.why),
            ...(error instanceof NotCarriedError && {
              notCarried: { why: error.why, fileId: error.fileId },
            }),
            // Beside the same reason, which a home from before reads as it always did.
            ...(error instanceof RulesNotHeldError && {
              rulesNotHeld: true,
              unheld: error.unheld,
            }),
            ...(error instanceof RulesNotTakenError && { [error.why]: true }),
            ...(error instanceof ProgramNeedsError && { programNeeds: error.needs }),
            ...(error instanceof UntriedVersionError && { programUntried: error.untried }),
          }),
      );
    const forward = (sid: string, request: ToolRequest): Promise<ToolAnswer> =>
      new Promise((resolve) => {
        if (ended) return resolve({ status: 502, body: "" });
        if (!acts(sid)) return resolve({ status: 403, body: "" });
        const id = randomUUID();
        toolCalls.set(id, { sid, resolve });
        out({ kind: "tool", id, sid, ...request });
      });

    /**
     * Offers the file a call of `send_file` names (`offer.ts`), for the turn it was made in; or says
     * why there is none. Undefined for any other request.
     */
    const offerIn = (held: Serving, { turnId, body }: ToolRequest) => {
      const [call, ...more] = messagesOf(body) ?? [];
      const { name, arguments: given } = isObject(call?.params) ? call.params : {};
      if (call?.method !== "tools/call" || more.length > 0 || name !== sendFile.name)
        return undefined;
      const path = isObject(given) && isText(given.path) ? given.path : "";
      try {
        const offer = offerFile(botsRoot, [joined.engineId, held.botId, ...partsInside(path)]);
        held.offers.set(offer.file.id, { turnId: turnId!, offer });
        return { said: offer.file, id: offer.file.id };
      } catch (error) {
        return { said: { why: notOffered(error) } };
      }
    };
    /** The next part of a file on offer, by its number: only in the turn it was offered in. */
    const partOffered = (held: Serving, input: unknown) => {
      const { id, offset } = isObject(input) ? input : {};
      const found = isText(id) ? held.offers.get(id) : undefined;
      if (found === undefined || found.turnId !== held.turnId) throw new Said(REFUSED);
      // Once a part isn't given, the number is good for nothing more.
      held.offers.delete(found.offer.file.id);
      const bytes = Buffer.from(found.offer.part(offset)).toString("base64");
      held.offers.set(found.offer.file.id, found);
      return { bytes };
    };

    /** Whether `held` is sent a message's files now, whose turn starts next. */
    const takes = (held: Serving): boolean => incoming?.held === held;
    /** Makes room for another session: the oldest that runs no turn is closed. */
    const closeOldestIdle = async (): Promise<void> => {
      const idle = [...opened].find(
        ([, each]) =>
          each.session && each.turnId === undefined && each.files === undefined && !takes(each),
      );
      if (idle === undefined) return;
      const [sid, { session }] = idle;
      opened.delete(sid);
      await session!.close().catch(() => {});
    };

    const openFor = async (sid: string, body: Record<string, unknown>) => {
      const { botId, agent, subscription, instructions, names } = body;
      if (opened.has(sid) || !isText(botId) || !isText(agent) || !isText(subscription)) {
        throw new Said(REFUSED);
      }
      if (opened.size >= MAX_SESSIONS) await closeOldestIdle();
      // Asked again with its id while that close waited: the first takes it.
      if (opened.has(sid)) throw new Said(REFUSED);
      if (opened.size >= MAX_SESSIONS) throw new Said(TOO_MANY_SESSIONS);
      if (!isText(instructions) || !(names === undefined || isNames(names))) {
        throw new Said(REFUSED);
      }
      const asked: WorkSessionAsked = { botId, agent, subscription, instructions };
      if (body.references !== undefined) {
        if (!areGivenReferences(body.references)) throw new Said(REFUSED);
        asked.references = body.references;
      }
      for (const key of ["resumeSessionId", "model", "effort"] as const) {
        const value = body[key];
        if (value === undefined) continue;
        if (!isText(value)) throw new Said(REFUSED);
        asked[key] = value;
      }
      if (body.fast !== undefined) {
        if (typeof body.fast !== "boolean") throw new Said(REFUSED);
        asked.fast = body.fast;
      }
      if (body.asksEveryTime !== undefined) {
        if (typeof body.asksEveryTime !== "boolean") throw new Said(REFUSED);
        asked.asksEveryTime = body.asksEveryTime;
      }
      if (body.permissionMode !== undefined) {
        if (!isMode(body.permissionMode)) throw new Said(REFUSED);
        asked.permissionMode = body.permissionMode;
      }
      const rules = checkRules(body.rules);
      if (rules !== null && "refused" in rules) throw new Said(REFUSED);
      if (rules !== null) asked.rules = rules;
      if (body.askFirst !== undefined) {
        const askFirst = checkAskFirst(body.askFirst);
        if ("refused" in askFirst) throw new Said(REFUSED);
        asked.askFirst = askFirst;
      }
      const { homeAsks } = body;
      if (homeAsks !== undefined) {
        if (!Array.isArray(homeAsks) || homeAsks.length > TOOLS_MAX || !homeAsks.every(isText)) {
          throw new Said(REFUSED);
        }
        asked.homeAsks = homeAsks;
      }
      // Its id is taken before anything waits, so a second open with it is refused.
      const held: Serving = { turnId: undefined, requests: new Map(), botId, offers: new Map() };
      opened.set(sid, held);
      let proxy: Awaited<ReturnType<typeof startToolProxy>> | undefined;
      // Its program reached this proxy, and hasn't another server under the engine's name: until
      // then a call by that name is asked about here, as it may never come to the home.
      let reached = false;
      let shadowed = false;
      // The engine's own tools the home asks about: those it named, and those on the bot's list.
      const own = `mcp__${TOOL_SERVER_NAME}__`;
      const listed = (asked.askFirst ?? [])
        .filter((pattern) => pattern.startsWith(own))
        .map((pattern) => pattern.slice(own.length));
      const atHome = [...new Set([...(asked.homeAsks ?? []), ...listed])];
      // Its bot may be set not to ask while its program still leaves these to the home. A limit here
      // below full access holds all the same, so each call says so.
      const limitAsks = () =>
        asked.homeAsks !== undefined && pastLimit("full-access", now()?.limit ?? null);
      let made: Awaited<ReturnType<Work["open"]>>;
      try {
        // The engine's tools only when the home gave the session them, through a proxy made here.
        if (names !== undefined) {
          proxy = await startToolProxy(
            async (request) => {
              reached = true;
              const offer = homeTakesFiles ? offerIn(held, request) : undefined;
              const asks = limitAsks() && { asks: true as const };
              try {
                return await forward(sid, {
                  ...request,
                  ...asks,
                  ...(offer && { offer: offer.said }),
                });
              } finally {
                if (offer?.id !== undefined) held.offers.delete(offer.id);
              }
            },
            () => held.turnId,
          );
        }
        if (ended) throw new Said(REFUSED);
        made = await work.open(
          asked,
          proxy && {
            toolServer: {
              ...proxy.server,
              // The home makes its own ticket for the same work item, and puts it in this one's place.
              ticket(turnId, itemId, within) {
                const ticket = randomBytes(24).toString("base64url");
                send({ kind: "ticket", sid, ticket, turnId, itemId, within });
                return ticket;
              },
            },
            secrets: [proxy.server.bearerToken],
            // A change to the bot's own effort names it, as at home (`card` in `tools/server.ts`).
            engineToolCard: (tool, input) =>
              tool === setEffort.name
                ? held.botName === undefined
                  ? undefined
                  : engineToolPrompt(tool, input, { botName: held.botName })
                : engineCard(names!, tool, input),
            ...(atHome.length > 0 && {
              engineAsks: { tools: atHome, own: () => reached && !shadowed },
            }),
          },
          { joined, alive: () => !ended, held },
        );
      } catch (error) {
        proxy?.close();
        opened.delete(sid);
        throw error;
      }
      const { session, folder, workSettings } = made;
      held.session = session;
      const outward = outwardFrom([folder, realFolder(folder)]);
      const secret = proxy?.server.bearerToken;
      // Its program waits on what the home never heard: the turn ends, and the session with it.
      const stopFor = (turnId: string, message: string): void => {
        delete held.session;
        held.turnId = undefined;
        held.requests.clear();
        const failure = { kind: "other" as const, message };
        send({
          kind: "event",
          sid,
          event: { type: "turn_ended", turnId, outcome: "failed", failure },
        });
        void session.close().catch(() => {});
      };
      // Hidden here too, whatever the program does with it: the secret never goes home.
      const hide = (event: AgentEvent): AgentEvent =>
        secret === undefined
          ? event
          : (JSON.parse(JSON.stringify(event).replaceAll(secret, HIDDEN)) as AgentEvent);
      session.subscribe((event) => {
        made.heard(event);
        if (event.type === "notice" && event.notice.kind === "engine_tools_ready" && !reached) {
          shadowed = true;
        }
        if (event.type === "turn_ended" && event.turnId === held.turnId) {
          held.turnId = undefined;
          held.requests.clear();
        }
        if (event.type === "session" && event.status === "closed") {
          proxy?.close();
          dropIncoming(held);
          opened.delete(sid);
          // The home needs the close even when the session may no longer send its details.
          return send({ kind: "event", sid, event: { type: "session", status: "closed" } });
        }
        if (held.session === undefined) return;
        // No home reads it yet.
        if (event.type === "trying_again") return;
        if (event.type === "request") {
          if (event.status === "open") {
            // A link can change while the home decides. Check again before taking its answer.
            const allowed = () => {
              if (!changesWork(workSettings, event.action)) return true;
              stopFor(event.turnId, CHANGES_WORK);
              return false;
            };
            if (!allowed()) return;
            held.requests.set(event.id, allowed);
          } else held.requests.delete(event.id);
        }
        if (sendEvent(sid, hide(outward(event))) || event.type !== "request") return;
        stopFor(event.turnId, ASKED_TOO_MUCH);
      });
      // The link ended while it opened.
      if (ended) void session.close().catch(() => {});
      const { permissionMode, limited } = made;
      return { ...(permissionMode && { permissionMode }), limited };
    };

    /** Measured as the frame the home reads: a larger one ends the link. */
    const fits = (body: object): boolean =>
      Buffer.byteLength(JSON.stringify({ t: "work", body })) <= WORK_FRAME_BYTES;
    /** Whether the event went home, whole or with less of it. */
    const sendEvent = (sid: string, event: AgentEvent): boolean => {
      const whole = event.type === "message" && !event.streaming && !event.unfinished;
      const body = { kind: "event", sid, event: whole ? { ...event, whole: true } : event };
      if (fits(body)) return (send(body), true);
      // What can't go whole goes without its call's input and detail, or its text cut.
      let less: AgentEvent = event;
      if (event.type === "work_item") {
        const { input: _input, detail: _detail, ...bare } = event;
        less = bare;
      } else if (event.type === "message") {
        less = { ...event, text: event.text.slice(0, WORK_FRAME_BYTES / 8) };
      }
      const smaller = { kind: "event", sid, event: less };
      if (!fits(smaller)) return false;
      send(smaller);
      return true;
    };

    /**
     * The files that came, put in their bot's `received/` as copies of its own (`receiveFiles`):
     * this computer names them. Each is read back, and its hash goes to the home.
     */
    const place = (): { id: string; hash: string }[] => {
      const { held, files, parts, fromBot } = incoming!;
      /** The file being placed or read back: the one it is about when that fails. */
      let about = files[0]!.id;
      try {
        const read = parts.whole();
        const whose = `${joined.engineId}/${held.botId}`;
        const names = new Map(placedNames(home)[whose]);
        const coming = files.map((file) => ({
          ...file,
          from: () => read((about = file.id)),
          placed: names.get(file.id),
        }));
        const within = [joined.engineId, held.botId];
        const folder = walk(botsRoot, within, false)!.at(-1)!.path;
        // Whole copies an earlier try put there stay: only this one's go when it fails.
        const at = receiveFiles(folder, coming, true, ({ id }, name) =>
          keepPlaced(home, whose, id, name),
        );
        const received = walk(botsRoot, [...within, RECEIVED_FOLDER], false)!;
        const placed = files.map(({ id, size }, n) => {
          about = id;
          const bytes = readSteadyBytes(received, basename(at[n]!), size);
          return { id, hash: bytes === undefined ? "" : hashText(bytes) };
        });
        held.files = new Map(
          files.map(({ id, name, type }, n) => [
            id,
            {
              path: at[n]!,
              name,
              mimeType: type,
              ...(fromBot ? { fromBot: true as const } : { inBotFolder: true as const }),
            },
          ]),
        );
        return placed;
      } catch (error) {
        throw writeFailed(error, "not-placed", about);
      }
    };

    /** A message's files, ahead of the turn they go with. Nothing here waits: each is in order. */
    const takeFiles = (held: Serving, call: string, input: unknown): unknown => {
      const said = isObject(input) ? input : {};
      if (call === "files") {
        const files = carriedFilesOf(said.files);
        const free = held.turnId === undefined && (incoming === undefined || takes(held));
        if (files === undefined || !free) throw new Said(REFUSED);
        dropIncoming(held);
        delete held.files;
        try {
          const folders = walk(home, [INCOMING_FOLDER, randomUUID()], true)!;
          const parts = receiveParts(folders, files);
          incoming = { held, files, parts, fromBot: said.fromBot === true };
        } catch (error) {
          throw writeFailed(error, "not-placed", files[0]!.id);
        }
        return undefined;
      }
      if (incoming === undefined || !takes(held)) throw new Said(REFUSED);
      try {
        if (call === "files.part") return incoming.parts.part(said.id, said.offset, said.bytes);
        const placed = place();
        dropIncoming(held);
        return placed;
      } catch (error) {
        dropIncoming(held);
        throw error;
      }
    };

    const callFor = async (held: Serving, call: unknown, input: unknown) => {
      const { session } = held;
      if (session === undefined) throw new Said(REFUSED);
      // A turn, a steer or an answer only while this computer lets the home run bots here.
      const stopping = call === "interrupt" || call === "close" || call === "files.drop";
      const state = stopping ? undefined : now();
      if (!stopping && state?.on !== true) {
        dropIncoming(held);
        throw new Said(SWITCH_OFF);
      }
      // Read as each turn, steer or answer comes, whether or not the folder was watched.
      if (state !== undefined && pastLimit(held.mode, state.limit)) {
        dropIncoming(held);
        void session.close().catch(() => {});
        throw new Said(LIMIT_LOWERED);
      }
      switch (call) {
        case "files":
        case "files.part":
        case "files.end":
          return takeFiles(held, call, input);
        case "files.drop":
          delete held.files;
          return dropIncoming(held);
        case "file.part":
          return partOffered(held, input);
        case "start": {
          const turn = turnInputOf(input, held.files);
          delete held.files;
          held.turnId = turn.turnId;
          const { botName } = input as Record<string, unknown>;
          if (isText(botName)) held.botName = botName;
          try {
            await session.startTurn(turn);
          } catch (error) {
            // Only its own: a later turn may run in the session by now.
            if (held.turnId === turn.turnId) held.turnId = undefined;
            throw error;
          }
          return;
        }
        case "steer":
          // Answered once the program has the words: the home doesn't wait until they are taken.
          return new Promise<void>((written, refused) => {
            session.steerTurn({ ...steerInputOf(input), written }).then(written, refused);
          });
        case "interrupt":
          return session.interruptTurn();
        case "respond": {
          const response = responseOf(input);
          if (!held.requests.get(response.requestId)?.()) throw new Said(REFUSED);
          const given = await session.respond(response);
          return { given: given || [response.requestId] };
        }
        case "close":
          dropIncoming(held);
          return session.close();
        default:
          throw new Said(REFUSED);
      }
    };

    return {
      move: (body) =>
        new Promise((resolve, reject) => {
          if (ended) return reject(new Said(MOVE_LOST));
          const id = randomUUID();
          const cancel = clock.after(OPEN_WAIT_MS, () => {
            if (moving.delete(id)) reject(new Said(MOVE_LOST));
          });
          moving.set(id, {
            resolve: (value) => (cancel(), resolve(value)),
            reject: (error) => (cancel(), reject(error)),
          });
          out({ ...body, kind: "move", id });
        }),
      receive(body) {
        // Nothing more is taken once the link has ended, whatever its socket still gives.
        if (ended) return;
        const { kind, id, sid } = body;
        if (kind === "move.answer") {
          const waiting = isText(id) ? moving.get(id) : undefined;
          if (waiting === undefined) return;
          moving.delete(id as string);
          if (body.ok === true) return waiting.resolve(body.value);
          const { reason, unfinishedBot, unfinishedCreatedAt } = body;
          const refusal = new Said(isText(reason) ? reason.slice(0, 500) : MOVE_LOST);
          // The destination is the engine on this link, never an id supplied in a refusal.
          if (isText(reason) && isMoveKey(unfinishedBot) && isMoveTime(unfinishedCreatedAt))
            refusal.unfinished = {
              engineId: joined.engineId,
              botId: unfinishedBot,
              createdAt: unfinishedCreatedAt,
            };
          return waiting.reject(refusal);
        }
        if (kind === "tool.answer") {
          const waiting = isText(id) ? toolCalls.get(id) : undefined;
          if (waiting === undefined) return;
          toolCalls.delete(id as string);
          const { resolve } = waiting;
          if (!acts(waiting.sid)) return resolve({ status: 403, body: "" });
          const { status, contentType, body: said } = body;
          const fits =
            Number.isInteger(status) && (status as number) >= 200 && (status as number) < 600;
          return resolve({
            status: fits ? (status as number) : 502,
            ...(isText(contentType) && { contentType }),
            body: isText(said) ? said : "",
          });
        }
        if (!isText(id) || !isText(sid)) return;
        if (kind === "open") return answer(id, () => openFor(sid, body), COULD_NOT_START);
        if (kind === "call") {
          const held = opened.get(sid);
          return answer(
            id,
            async () => {
              if (held === undefined) throw new Said(REFUSED);
              const value = await callFor(held, body.call, body.input);
              return isObject(value) || Array.isArray(value) ? value : undefined;
            },
            PROGRAM_REFUSED,
          );
        }
      },
      close() {
        ended = true;
        dropIncoming();
        for (const { resolve } of toolCalls.values()) resolve({ status: 502, body: "" });
        toolCalls.clear();
        for (const { reject } of moving.values()) reject(new Said(MOVE_LOST));
        moving.clear();
        // A turn the home can no longer hear is never left running here.
        for (const { session } of opened.values()) void session?.close().catch(() => {});
      },
    };
  };

  /** Sends the home a `work` frame on `socket`, while it is open. */
  const sendWork = (socket: WebSocket, body: object): void => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "work", body }));
  };

  const closeSessions = (): void => {
    for (const session of sessions.keys()) void session.close().catch(() => {});
    sessions.clear();
  };
  const now = (): WorkState | undefined => {
    try {
      const state = readWork(home);
      if (options.desktopOnly && state.home?.desktop !== true)
        return { on: false, limit: state.limit };
      return state;
    } catch {
      return undefined;
    }
  };

  /**
   * Why work for `joined` may not go on now, or undefined when it may: read from the files each
   * time, never left to the watcher. A link carries work only while its join is the one kept and
   * not being left; a session acts only while, too, the switch is on and its mode is within the
   * limit.
   */
  const refusal = (
    joined: Joined,
    session?: { mode?: PermissionMode | undefined },
  ): string | undefined => {
    const state = now();
    const kept = state?.home;
    if (!sameJoin(kept, joined) || kept?.leaving === true) return NOT_JOINED;
    if (session === undefined) return undefined;
    if (state?.on !== true) return SWITCH_OFF;
    return pastLimit(session.mode, state.limit) ? LIMIT_LOWERED : undefined;
  };

  /** Acts on this computer's rules as they are now. */
  const check = (): void => {
    wake();
    const state = now();
    const joined = state?.home;
    const on = state?.on === true;
    // Switched off, left, unreadable or joined elsewhere: every session ends at once.
    if (!on || joined === undefined || joined.leaving === true) closeSessions();
    // A lowered limit ends every session opened past it.
    for (const [session, mode] of sessions) {
      if (!pastLimit(mode, state?.limit ?? null)) continue;
      sessions.delete(session);
      void session.close().catch(() => {});
    }
    if (link === undefined) return;
    if (
      joined === undefined ||
      !sameJoin(joined, link.joined) ||
      !(on || joined.leaving === true)
    ) {
      return link.socket.terminate();
    }
    if (joined.leaving === true && !link.leaving) {
      link.leaving = true;
      link.socket.send(LEAVE);
      return;
    }
    if (link.fullNotAllowed === undefined || link.leaving) return;
    if (pastLimit("full-access", state?.limit ?? null) !== link.fullNotAllowed) link.says?.();
  };

  /**
   * Waits `ms`, or less if this computer's rules change or the work aborts. Gives whether it waited
   * all of it.
   */
  const pause = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      let cancel = (): void => {};
      const done = (all: boolean): void => {
        cancel();
        signal.removeEventListener("abort", early);
        wake = () => {};
        resolve(all);
      };
      const early = (): void => done(false);
      cancel = clock.after(ms, () => done(true));
      signal.addEventListener("abort", early, { once: true });
      wake = early;
    });

  /**
   * Keeps the key the home's welcome named, for a computer that joined before it was told: only
   * once a second connection at the same address, which says nothing, shows that key.
   */
  const learnKey = async (joined: Joined, key: string): Promise<void> => {
    const socket = socketTo({ address: joined.address, key });
    const stop = (): void => socket.terminate();
    signal.addEventListener("abort", stop, { once: true });
    const shows = await showsKey(socket);
    signal.removeEventListener("abort", stop);
    if (shows && !signal.aborted) keepSaid(home, joined, { key });
  };

  /** One link: `ended` when the home ended this computer's session, `lost` for any other close. */
  const linkTo = (joined: Joined, welcomed: () => void): Promise<"ended" | "lost"> =>
    new Promise((resolve) => {
      let socket: WebSocket;
      try {
        socket = socketTo(joined, () => log?.(NOT_THE_JOINED));
      } catch {
        return resolve("lost");
      }
      let refused: "ended" | "lost" | undefined;
      let serving: Served | undefined;
      let look = (): void => {};
      const unlink = (): void => {
        if (link?.socket === socket) link = undefined;
        serving?.close();
        serving = undefined;
      };
      let cancel = (): void => {};
      const heard = (): void => {
        cancel();
        cancel = clock.after(LINK_QUIET_MS, () => socket.terminate());
      };
      const stop = (): void => socket.terminate();
      signal.addEventListener("abort", stop, { once: true });
      heard();
      socket.on("open", () => {
        socket.send(
          JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: joined.token }),
        );
      });
      socket.on("ping", () => {
        heard();
        // Said on the session, so the home counts it in use while it is connected.
        if (link?.socket === socket) socket.send(PING);
        check();
      });
      socket.on("message", (data) => {
        if (refused !== undefined) return;
        heard();
        const frame = frameOf(data);
        if (frame?.t === "refused") {
          refused = endedThere(frame, joined) ? "ended" : "lost";
          unlink();
          return socket.terminate();
        }
        // Every frame on the link is an object with its kind: anything else ends the link.
        if (link?.socket === socket) {
          if (typeof frame?.t !== "string") socket.terminate();
          else if (frame.t === "work" && isObject(frame.body)) {
            if (refusal(joined) !== undefined) check();
            else if (frame.body.kind === "look") look();
            else serving?.receive(frame.body);
          }
          return;
        }
        // Its first answer must be the home's, as it was when this computer joined.
        if (frame === undefined || !fromHome(frame, joined.engineId)) {
          log?.(NOT_THE_JOINED);
          return socket.terminate();
        }
        // Every frame of work out passes here, as every one in passes above.
        const out = (body: object): void =>
          refusal(joined) === undefined ? sendWork(socket, body) : check();
        const host = (frame.computer as Record<string, unknown> | undefined)?.host;
        if (isDeviceName(host) && host !== joined.name) keepSaid(home, joined, { name: host });
        if (knownKey(joined) === undefined && isPin(frame.key) && !isOwn(joined.address))
          learnKey(joined, frame.key).catch(() => {});
        serving = serve(out, joined, frame.takesFiles === true);
        link = {
          socket,
          joined,
          leaving: false,
          served: serving,
          moves: frame.moves === true,
          movesWeekLimit: frame.movesWeekLimit === true,
          routineFiles: frame.routineFiles === true,
          askFirst: typeof frame.askFirst === "object",
          movesLimits: Array.isArray(frame.movesLimits) ? frame.movesLimits : [],
          names: {
            takesNames: frame.takesNames === true,
            ...(frame.takesWindowsNames === true && { takesWindowsNames: true }),
            ...(frame.givenNames === true && { givenNames: true }),
            tellsCaseApart: frame.tellsCaseApart === true,
            tellsAccentsApart: frame.tellsAccentsApart === true,
          },
          ...(typeof frame.version === "string" && { version: frame.version }),
        };
        // Reconnecting to deliver a pending departure needs no agent or sign-in lookup.
        if (refusal(joined) !== undefined) return check();
        // Read each time it is said: what a program can be held to goes by its last look.
        const offered = () =>
          Object.fromEntries(
            [...agents]
              .filter(([kind]) => isOffered(kind))
              .map(([kind, adapter]) => [kind, adapter.capabilities()]),
          );
        // This computer tells its program to ask when the home's `open` says so (`asksEveryTime`).
        // It takes the files of a message (`takeFiles`), and offers a file its bot sends (`offerIn`).
        // It closes one link before it dials the next, whichever program here does (`holdLink`).
        const does = {
          asksWhenTold: true,
          takesFiles: true,
          takesBotFiles: true,
          sendsFiles: true,
          checksReferences: true,
          givenNames: true,
          oneLink: true,
        };
        /** Its programs, and whether its limit leaves out full access: said again once that changes. */
        const says = (more: object = {}) => {
          const fullNotAllowed = pastLimit("full-access", now()?.limit ?? null);
          if (link?.socket === socket) link.fullNotAllowed = fullNotAllowed;
          const limited = fullNotAllowed && { fullNotAllowed };
          out({ kind: "agents", agents: offered(), ...does, ...limited, ...more });
        };
        link.says = says;
        says();
        // Then what each one's own sign-in here is, once looked at, and again whenever the home
        // asks: it moves a bot here only onto one signed in (#2534). With them the models each
        // lists, which a bot here is held to. One look at a time.
        let looking = false;
        look = () => {
          if (looking) return;
          looking = true;
          void looksHere(agents, env, home, signal).then(({ signIns, models }) => {
            looking = false;
            if (link?.socket === socket && Object.keys(signIns).length > 0)
              says({ signIns, models });
          });
        };
        look();
        welcomed();
        check();
      });
      socket.on("close", () => {
        cancel();
        signal.removeEventListener("abort", stop);
        unlink();
        resolve(refused ?? "lost");
      });
    });

  const run = async (): Promise<void> => {
    let wait = RECONNECT_FIRST_MS;
    while (!signal.aborted) {
      const state = now();
      const joined = state?.home;
      if (state !== undefined && joined === undefined) return;
      // Off, or unreadable: nothing is linked until that changes, except to tell a Leave. Looked
      // at again each minute too, in case a change went unseen.
      if (joined === undefined || !(state?.on === true || joined.leaving === true)) {
        await pause(RECONNECT_MAX_MS);
        continue;
      }
      const how = await linkTo(joined, () => {
        wait = RECONNECT_FIRST_MS;
        log?.("Connected to the engine this computer joined.");
      });
      if (how === "ended") {
        forget(home, joined);
        closeSessions();
        log?.("The engine this computer joined has ended its place there.");
        // A join made meanwhile is linked next; with none, or that session still kept, it ends.
        if (!sameJoin(now()?.home, joined)) continue;
        return;
      }
      if (signal.aborted) return;
      // A change here is dialled at once, and leaves the next wait as long as this one.
      if (await pause(wait)) wait = Math.min(wait * 2, RECONNECT_MAX_MS);
    }
  };

  let watcher: ReturnType<typeof watch> | undefined;
  try {
    watcher = watch(home, check);
    watcher.on("error", () => {});
  } catch {
    // Read again on each of the home's pings instead.
  }
  const done = holding(() =>
    run().finally(() => {
      watcher?.close();
      closeSessions();
    }),
  );

  /** This engine's bots, the home they move to and the link they go on, or why none can now. */
  const movingTo = () => {
    signal.throwIfAborted();
    if (options.own === undefined) throw new Said(MOVE_NOT_JOINED);
    const joined = now()?.home;
    if (joined === undefined || refusal(joined) !== undefined) throw new Said(MOVE_NOT_JOINED);
    const linked = link;
    if (linked === undefined || !sameJoin(linked.joined, joined)) throw new Said(MOVE_NOT_LINKED);
    // A home from before moves would leave every part unanswered.
    if (!linked.moves) throw new Said(MOVE_TOO_OLD);
    // Where this computer runs the home's bots, as `open` names each one's folder.
    const parent = walk(botsRoot, [joined.engineId], true)!.at(-1)!.path;
    const { movesWeekLimit, askFirst, movesLimits, names } = linked;
    const takes = [
      movesWeekLimit,
      askFirst,
      movesLimits,
      names,
      signal,
      linked.routineFiles,
    ] as const;
    return { own: options.own, linked, parent, key: joinKey(joined), takes };
  };

  const work: Work = {
    done,
    refresh: check,
    async move(botIds) {
      const { own, linked, parent, key, takes } = movingTo();
      const ask = (body: Payload) => linked.served.move(body);
      try {
        return await moveOut(own, ask, parent, key, botIds, linked.version, ...takes);
      } catch (error) {
        if (!(error instanceof MoveRefused) || !error.unfinishedBot) throw error;
        const { id: botId, createdAt } = error.unfinishedBot;
        const refusal = new Said(error.message);
        refusal.unfinished = { engineId: linked.joined.engineId, botId, createdAt };
        throw refusal;
      }
    },
    async check(botIds) {
      const { own, parent, key, takes } = movingTo();
      for (const botId of botIds) {
        try {
          await leavingFor(own, parent, key, botId, ...takes);
        } catch (error) {
          if (error instanceof MoveRefused) return { botId, reason: error.message };
          throw error;
        }
      }
      return undefined;
    },
    async open(asked, own = {}, link) {
      const state = readWork(home);
      if (state.home === undefined || state.home.leaving === true) throw new Said(NOT_JOINED);
      if (link !== undefined && !sameJoin(state.home, link.joined)) throw new Said(NOT_JOINED);
      if (!state.on) throw new Said(SWITCH_OFF);
      if (!BOT_FOLDER.test(asked.botId) || isWindowsDevice(asked.botId)) {
        throw new Said("That is not a bot's id.");
      }
      // Only an agent this build offers: one still in the making never runs for a home.
      const adapter = isOffered(asked.agent) ? agents.get(asked.agent) : undefined;
      if (adapter === undefined)
        throw new Said(`No agent "${asked.agent}" is set up on the machine this bot works on.`);
      if (sessions.size + opening >= MAX_SESSIONS) throw new Said(TOO_MANY_SESSIONS);
      // Each home's bots apart: a bot of another home with the same id never shares its folder or
      // its conversations. The engine's id is a UUID, which a folder's name takes as it is.
      const { engineId } = state.home;
      const cwd = walk(botsRoot, [engineId, asked.botId], true)!.at(-1)!.path;
      const whose = `${engineId}/${asked.botId}`;
      const most = stricter(asked.permissionMode, state.limit);
      const says = adapter.capabilities();
      if (asksNotYet(says)) {
        const program = AGENT_NAMES[asked.agent as BotAgent];
        // Whatever the bot is set to: only full access would do, and this computer doesn't allow it.
        if (pastLimit("full-access", state.limit))
          throw new SaidThere(
            { asksNotYet: true, fullNotAllowed: true },
            fullNotAllowedLine(program),
          );
        if (most === "ask") throw new SaidThere({ asksNotYet: true }, asksNotYetLine(program));
      }
      // The most the agent offers within it: an agent is never given a mode it doesn't enforce.
      const offered = says.permissionModes;
      const permissionMode =
        most && MODES.slice(0, MODES.indexOf(most) + 1).findLast((mode) => offered.includes(mode));
      if (most !== undefined && permissionMode === undefined) {
        throw new Said(
          `"${asked.agent}" on the machine this bot works on offers no mode within ${most}.`,
        );
      }
      // The folders listed whole only for a bot that asks first.
      const folders = permissionMode === "ask" ? OWN_SETTINGS_FOLDERS : [];
      const workSettings = new OwnSettings(cwd, undefined, workFiles, env.HOME, folders);
      const { subscription, resumeSessionId, model, effort, fast, rules, askFirst } = asked;
      if (subscription !== undefined && subscription !== asked.agent) {
        throw new Said(NO_SUCH_SUBSCRIPTION);
      }
      // Only a conversation a session here reported for this bot: the home names none of its own.
      const resumes =
        resumeSessionId !== undefined &&
        reportedConversations(home)[whose]?.includes(resumeSessionId) === true;
      // Read as its program starts and as it is given each prompt, after anything it waited on,
      // and once it has opened: the switch may turn off, the limit drop, the home be left or the
      // link end meanwhile.
      const refused = (): string | undefined =>
        signal.aborted || link?.alive() === false
          ? SWITCH_OFF
          : refusal(state.home!, { mode: permissionMode });
      if (link) link.held.mode = permissionMode;
      opening += 1;
      let session: AgentSession;
      try {
        let timedOut = false;
        const given =
          asked.references === undefined
            ? undefined
            : referencesText(referenceFiles(cwd, asked.references), true, true);
        const pending = adapter.openSession({
          cwd,
          instructions:
            given === undefined ? asked.instructions : `${asked.instructions}\n\n${given}`,
          env: { ...env },
          ...(permissionMode && { permissionMode }),
          ...(asked.asksEveryTime === true && { asksEveryTime: true }),
          ...(resumes && { resumeSessionId }),
          ...(model !== undefined && { model }),
          ...(effort !== undefined && { effort }),
          ...(fast !== undefined && { fast }),
          ...(rules !== undefined && { rules }),
          ...(askFirst !== undefined && { askFirst }),
          ...own,
          workSettings,
          beforeActing: () => {
            if (timedOut) throw new Said(COULD_NOT_START);
            const why = refused();
            if (why !== undefined) throw new Said(why);
          },
        });
        // Its place is held until it opens, fails or has waited past any program's start; one that
        // opens after that is closed as it comes, and runs nothing.
        session = await new Promise<AgentSession>((resolve, reject) => {
          const cancel = clock.after(OPEN_WAIT_MS, () => {
            timedOut = true;
            reject(new Said(COULD_NOT_START));
            void pending.then(
              (late) => late.close().catch(() => {}),
              () => {},
            );
          });
          pending.then(
            (value) => (cancel(), resolve(value)),
            (error: unknown) => {
              cancel();
              if (error instanceof FolderSettingsError)
                return reject(new SaidThere({ folderSettings: error.refusal }, error.message));
              const cant = error instanceof CantAskEveryTimeError;
              reject(
                cant
                  ? asked.asksEveryTime === true
                    ? new Said(CANT_ASK_REFUSED)
                    : new SaidThere(
                        { cantAsk: true },
                        updateToAskLine(
                          AGENT_NAMES[asked.agent as BotAgent],
                          "the computer it works on",
                        ),
                      )
                  : error,
              );
            },
          );
        });
        const why = refused();
        if (why !== undefined) {
          await session.close();
          throw new Said(why);
        }
        sessions.set(session, permissionMode);
      } finally {
        opening -= 1;
      }
      let reported: string | undefined;
      const heard = (event: AgentEvent): void => {
        if (event.type !== "session") return;
        if (event.status === "closed") sessions.delete(session);
        const id = event.agentSessionId;
        if (id !== undefined && id !== reported) keepConversation(home, whose, (reported = id));
      };
      const limited = permissionMode !== asked.permissionMode;
      return {
        session,
        ...(permissionMode && { permissionMode }),
        limited,
        folder: cwd,
        workSettings,
        heard,
      };
    },
  };
  return work;
}

/** What joining means for this computer, said before its code is asked for. */
export const JOIN_MEANS =
  "Whoever controls that computer can then do anything on this one that you can.";

/** The first line of `stdin`, where a work code is given: never an argument, which others may see. */
async function firstLine(stdin: Readable): Promise<string> {
  let text = "";
  for await (const chunk of stdin) {
    text += String(chunk);
    if (text.includes("\n")) break;
  }
  return text.split("\n")[0]!.trim();
}

export interface WorkCommandOptions {
  /** The arguments after `work`. */
  argv: readonly string[];
  personHome: string;
  /** This computer's own agents' programs and their environment, for the sessions it opens. */
  agents: ReadonlyMap<string, AgentAdapter>;
  env: Readonly<Record<string, string>>;
  stdin: Readable;
  stdout: Writable;
  /** `work` itself runs until it aborts; a join or a Leave still waiting ends. */
  signal: AbortSignal;
}

const USAGE =
  "Use: clawtrate-engine work [on | off | limit MODE | join | leave] [--home <folder>]. MODE is read-only, ask, auto-edit, full-access or none. join takes --address and --engine, with --pin for the local network and --name, and the work code on standard input.";

/**
 * `work`: keeps this computer linked to its home. `work on` and `work off`: its switch. `work limit`:
 * the most a bot may do here, one of the engine's permission modes, or `none`. `work join`: joins
 * the home at `--address`, the engine `--engine`, with the work code on standard input. `work
 * leave`: leaves it.
 */
export async function runWorkCommand(options: WorkCommandOptions): Promise<void> {
  const { personHome, stdout } = options;
  const [first] = options.argv;
  const named = first !== undefined && !first.startsWith("--");
  const verb = named ? first : "";
  const rest = named ? options.argv.slice(1) : options.argv;
  const joining = {
    address: { type: "string" },
    engine: { type: "string" },
    pin: { type: "string" },
    name: { type: "string" },
  } as const;
  const { values, positionals } = parseArgs({
    args: rest,
    options: { home: { type: "string" }, ...(verb === "join" && joining) },
    strict: true,
    allowPositionals: verb === "limit",
  });
  if (values.home === "") throw new Refusal("--home takes a folder.", "usage");
  const home = values.home ?? defaultWorkHome(personHome);
  const say = (line: string): void => void stdout.write(`${line}\n`);
  if (verb === "") {
    if (readWork(home).home === undefined) {
      throw new Error(`${NOT_JOINED} Join one with: clawtrate-engine work join`);
    }
    const { agents, env, signal } = options;
    return startWork({ home, agents, env, signal, log: say }).done;
  }
  if (verb === "on" || verb === "off") {
    setWork(home, { on: verb === "on" });
    return say(
      verb === "on"
        ? "The engine this computer joins may run bots here."
        : "No other engine runs bots here now. This computer keeps its place: turn it on again with clawtrate-engine work on",
    );
  }
  if (verb === "limit" && positionals.length === 1) {
    const [mode] = positionals as [string];
    if (mode !== "none" && !isMode(mode)) throw new Refusal(USAGE, "usage");
    setWork(home, { limit: mode === "none" ? null : mode });
    if (mode === "none") return say("A bot here may do as its own setting says.");
    say(`The most a bot may do here: ${mode}.`);
    if (mode === "ask" || mode === "auto-edit")
      say("A command you allow can still change anything on this computer.");
    return;
  }
  if (verb === "join") {
    const given = values as Partial<Record<keyof typeof joining, string>>;
    const { address, engine, pin, name = hostname() } = given;
    if (address === undefined || engine === undefined) throw new Refusal(USAGE, "usage");
    if (!isDeviceName(name)) throw new Refusal("Give this computer a name with --name.", "usage");
    say(JOIN_MEANS);
    const code = await firstLine(addAbortSignal(options.signal, options.stdin));
    if (code === "") throw new Refusal("Give the work code on standard input.", "usage");
    const confirmed = await joinHome(
      home,
      { address, engineId: engine, ...(pin !== undefined && { pin }) },
      code,
      name,
      options.signal,
    );
    return say(
      confirmed
        ? "This computer joined the engine. Keep it connected with: clawtrate-engine work"
        : "The engine didn't confirm this computer joined it. clawtrate-engine work links it once the engine answers, or forgets it if the engine ended it.",
    );
  }
  if (verb === "leave") {
    const left = await leaveHome(home, options.signal);
    return say(
      left
        ? "This computer left the engine it worked for."
        : "This computer works for that engine no more, but couldn't tell it yet. clawtrate-engine work tells it once it can be reached.",
    );
  }
  throw new Refusal(USAGE, "usage");
}
