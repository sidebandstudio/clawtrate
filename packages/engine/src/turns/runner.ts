import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { folderHolds } from "./retry.ts";
import { isAbsolute, sep } from "node:path";
import {
  cleanText,
  ProgramNotFoundError,
  SignInNeededError,
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type MessageEvent,
  type NoticeEvent,
  type PermissionMode,
  type EngineToolCard,
  type RequestAnswer,
  type SessionEvent,
  type ToolServer,
  type TurnChoice,
  type TurnFailure,
  type TurnLink,
} from "@clawtrate/agents";
import { entryFor, type KeptModel } from "../agents/models.ts";
import type { EngineRecord } from "../record.ts";
import { checkHome as homeChecked, homeChangedLine } from "../subscriptions/record.ts";
import { guardMark, usableTimeZone, type Situation, type Told } from "../situation.ts";
import type {
  CommitResult,
  FailureKind,
  Message,
  Payload,
  StateView,
  Task,
  TaskLink,
} from "../types.ts";
import { EngineClosingError, REPORT_ID_PREFIX, type EffectHandler } from "../worker.ts";
import { checkInText, fromBotText } from "../tools/record.ts";
import { missingFolderLine } from "../bots/record.ts";
import { shownName, type LeftSkill } from "../bots/index.ts";
import {
  AGENT_NAMES,
  CHOICE_NEEDED_LINE,
  isKnown,
  ITEM_INPUT_MAX_BYTES,
  LINE_TOOL_SERVER_CHARS,
  LINE_WARNING_CHARS,
  MODEL_TEXT_MAX_CHARS,
  signInNeededLine,
  SKILL_LINES_A_TURN,
  WARNING_LINES_A_TURN,
} from "../wire/frames.ts";
import { signedInBy } from "../agents/installers.ts";
import { withQuotes } from "./quotes.ts";
import { whyNotRunnable } from "./commands.ts";
import { commandsReported, runsCommand } from "../bots/agent-commands.ts";
import {
  changeNamer,
  fileChangeTitle,
  ITEM_CHANGES_MAX,
  parses,
  type ChangeNamer,
  type NamedReport,
} from "./changes.ts";
import type { ReplyFiles } from "../tools/reply-files.ts";
import type { TaskFiles } from "./files.ts";
import { briefHandoff, lateRepliesHandoff, taskHandoff } from "./handoff.ts";
import type { Live } from "./live.ts";

/** A task's agent session is closed after this long without a turn. */
export const SESSION_IDLE_MS = 10 * 60_000;
/**
 * `close()` waits this long for sessions still opening, then gives up on them. One that opens
 * after the close began is closed at once and its turn is not started.
 */
export const SESSION_OPEN_WAIT_MS = 10_000;
/**
 * While a turn runs, its age by the clock is checked against the engine's limit this often: a
 * timer does not count time the computer slept, the clock does.
 */
export const TURN_LIMIT_CHECK_MS = 5000;
/** While a reply streams, the record is written at most this often. */
export const STREAM_WRITE_MS = 2000;
/** A task's line when its agent's conversation could not go on and nothing could be carried over. */
export const FRESH_CONVERSATION_LINE =
  "The earlier conversation could not be continued, so this one starts fresh.";
const agentNames: Readonly<Record<string, string | undefined>> = AGENT_NAMES;
/** A task's line when its agent's new conversation was handed the conversation so far. */
export const carriedOnLine = (agent: string): string =>
  `Continued on ${agentNames[agent] ?? agent} with the conversation so far.`;
/** The most a failed turn keeps of the words of its failure, on one line. */
export const FAILURE_TEXT_MAX_CHARS = 300;
/** A path on this computer or another: from a root, a drive or a home folder, to its end. */
const PATH = /(?:[A-Za-z]:[\\/]|~[\\/]|(?<![\w.])\/)[^\s"'`<>|,;]+/gu;

/**
 * What a failed turn keeps of its failure's words, which can be a program's own: a path in them
 * named only as one, on one line, cut to `FAILURE_TEXT_MAX_CHARS`; null when nothing is left.
 */
function failureText(
  message: string | undefined,
  max: number = FAILURE_TEXT_MAX_CHARS,
): string | null {
  if (message === undefined) return null;
  const text = cleanText(message.replace(PATH, "[a path]"), max);
  return text === "" ? null : text;
}

/** A turn's failure when the agent's program would not run its model, effort or speed. */
export const MODEL_REFUSED_LINE =
  "The agent would not run this model or effort. Pick another one and send again.";

/** How many times a turn resolves its bot while the record keeps changing under it. */
export const RESOLVE_TRIES = 3;

/** Why a turn did not start: its bot's settings kept changing as it was about to. */
export const SETTINGS_CHANGED_LINE =
  "This bot's settings changed before it could start. Try again.";

/**
 * What a turn runs on as the record has it now, for a task: its bot's agent, subscription (its
 * agent's default when the one it names is not of its agent, as `resolveBot` takes it), model,
 * effort, speed, permissions and model choice, and the task's own model. Compared before and
 * after a bot is resolved, to tell whether any of them changed meanwhile.
 */
function settingsOf(state: StateView, taskId: string, botId: string): string {
  const row = state.bot(botId);
  const task = state.task(taskId);
  if (row === undefined || task === undefined) return "";
  const named = state.subscription(row.subscription);
  const subscription = named?.agent === row.agent ? row.subscription : row.agent;
  const { agent, model, effort, fast, permissions, modelSubscription } = row;
  return JSON.stringify([
    agent,
    subscription,
    model,
    effort,
    fast,
    permissions,
    modelSubscription,
    task.model,
  ]);
}

/** The settings of a bot as the record has them now, as the engine's resolver answers them. */
export type BotSettingsNow = Pick<
  BotSetup,
  "agent" | "subscription" | "home" | "model" | "effort" | "fast" | "permissions"
>;

/** Whether a resolved setup runs on exactly the settings the record has now. */
function sameSettings(resolved: BotSetup, now: BotSettingsNow | undefined): boolean {
  return (
    now !== undefined &&
    resolved.agent === now.agent &&
    (resolved.subscription ?? resolved.agent) === (now.subscription ?? now.agent) &&
    resolved.home === now.home &&
    resolved.model === now.model &&
    resolved.effort === now.effort &&
    (resolved.fast ?? false) === (now.fast ?? false) &&
    resolved.permissions === now.permissions
  );
}

/** How a bot runs: what `resolveBot` answers. */
export interface BotSetup {
  readonly folder: string;
  /** The agent kind, a key of `agents`. */
  readonly agent: string;
  /** The subscription it runs on; the agent's default when not given. */
  readonly subscription?: string;
  /** That subscription's home, which the agent's program is started with; none for a default. */
  readonly home?: string;
  readonly model?: string;
  readonly effort?: string;
  /** Its turns run in the agent's faster mode only when true. */
  readonly fast?: boolean;
  readonly permissions?: PermissionMode;
  /** The bot's own text. */
  readonly instructions: string;
  /** The engine's rules, which follow it. */
  readonly rules?: string;
  /** Values no event may show. */
  readonly secrets?: readonly string[];
}

/** The time and the timers the runner uses; tests pass one they move by hand. */
export interface TurnClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
  /** The time zone, by its name; the system's when unset. */
  readonly timeZone?: string;
}

export interface TurnRunnerOptions {
  record: EngineRecord;
  agents: ReadonlyMap<string, AgentAdapter>;
  /**
   * Undefined when the bot is gone. With `current`, the engine's own (`createBotResolver`): a
   * setup it resolved is held to the record's settings for the bot now before a turn begins.
   */
  resolveBot: ((botId: string) => Promise<BotSetup | undefined>) & {
    current?(botId: string): BotSettingsNow | undefined;
    missing?(botId: string): string | undefined;
  };
  live: Live;
  clock: TurnClock;
  /** The environment an agent's program runs with. */
  env?: Readonly<Record<string, string>>;
  /** Tells each session where its bot is; without it a session gets the bot's text and rules only. */
  situation?: Situation;
  /** The engine's tools for agents; without it a session is opened with none. */
  tools?: ToolGrants;
  /** Hands the agent the files a person's message carries; without it, a turn gets none. */
  files?: TaskFiles;
  /**
   * Hands the files a bot's whole reply links in its own folder (`tools/reply-files.ts`); without
   * it, a reply is kept as written.
   */
  replyFiles?: ReplyFiles;
  /**
   * Keeps a bot's own skills where its agent's program finds them: `link` before a session of the
   * bot opens and after each of its turns. It answers what it left as it was, which the turn's task
   * is told once. Without it nothing is linked.
   */
  skills?: BotSkills;
}

/** What the runner asks of the bots' folders about their skills. */
export interface BotSkills {
  link(botId: string): readonly LeftSkill[];
}

/** What the runner asks of the engine's tool endpoint. */
export interface ToolGrants {
  /**
   * A new token for one agent session of the bot's task, with the endpoint's address; undefined
   * when the endpoint has no address. `revoke` ends it.
   */
  grant(
    botId: string,
    taskId: string,
  ): { toolServer: ToolServer; revoke(): void; card?: EngineToolCard } | undefined;
  /** Gives a person's answer to a tool call waiting on that request; false when none waits. */
  answer(turnId: string, requestId: string, answer: RequestAnswer): boolean;
}

export interface TurnRunner {
  /** For the record's worker: `turn.start` and the effects of what a person sends during a turn. */
  readonly handlers: Record<string, EffectHandler>;
  /**
   * Closes every open agent session and opens no more; waits for those still opening up to
   * `SESSION_OPEN_WAIT_MS`.
   */
  close(): Promise<void>;
  /**
   * Closes the bot's open sessions, whose programs run in its folder; resolves once they have
   * closed. Windows refuses to move a folder a program is running in.
   */
  closeBot(botId: string): Promise<void>;
}

/**
 * How a turn ended badly: as its agent's program said, or the engine's own reason. `auth_required`
 * is the agent's typed answer that the model choice it tried (`choice`) needs signing in: about that
 * choice alone, never the subscription's sign-in.
 */
type Failure =
  | TurnFailure
  | { readonly kind: "home_changed" | "choice_needed"; readonly message?: string }
  | { readonly kind: "auth_required"; readonly choice?: string; readonly message?: string };

const FAILURE_KINDS: Record<Failure["kind"], FailureKind> = {
  home_changed: "home-changed",
  choice_needed: "choice-needed",
  auth_required: "auth-required",
  usage_limit: "usage-limit",
  not_found: "not-found",
  not_signed_in: "not-signed-in",
  process_ended: "process-ended",
  model_refused: "model-refused",
  no_answer: "other",
  other: "other",
};

/**
 * What the turn runs on: the task's choice over the bot's, field by field. Fast goes to the agent
 * only when the models its program last listed say the model can; `fastUnavailable` says it was
 * asked and could not be.
 */
function choiceFor(
  task: Task,
  bot: BotSetup,
  models: readonly KeptModel[] | null,
): { choice: TurnChoice; fastUnavailable: boolean } {
  const model = task.model ?? bot.model;
  const effort = task.effort ?? bot.effort;
  const asked = task.fast ?? bot.fast ?? false;
  const entry = entryFor(models, model);
  const fast = asked && entry?.fast === true;
  return {
    choice: {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      fast,
      ...(fast && entry?.fastTier !== undefined ? { fastTier: entry.fastTier } : {}),
    },
    fastUnavailable: asked && !fast,
  };
}

/**
 * The engine's line for a turn its agent refused for want of a sign-in, where the person signs in
 * to that agent in a terminal of their own: what to run. None for any other.
 */
function signInLine(agent: string, failure: Failure | undefined): string | undefined {
  if (failure?.kind !== "auth_required" || !isKnown(agent) || signedInBy(agent) !== "person")
    return undefined;
  return signInNeededLine(agent);
}

/** A choice that drops a model or effort the session has in force needs a session opened anew. */
const drops = (now: TurnChoice, next: TurnChoice): boolean =>
  (now.model !== undefined && next.model === undefined) ||
  (now.effort !== undefined && next.effort === undefined);

/** An ISO 8601 time that names its zone, in milliseconds; NaN for one that does not. */
const zonedTime = (text: string | undefined): number =>
  text !== undefined && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? Date.parse(text) : NaN;

/**
 * The other names a program may give the folder: with its links resolved, and on Windows the
 * system's own (long names, in their own case). One that cannot be told is left out.
 */
function otherNamesOf(folder: string): string[] {
  const resolvers =
    process.platform === "win32" ? [realpathSync, realpathSync.native] : [realpathSync];
  const names = new Set<string>();
  for (const real of resolvers) {
    try {
      names.add(real(folder));
    } catch {
      // Not to be told now.
    }
  }
  names.delete(folder);
  return [...names];
}

/** `text` as a pattern that finds it as it is. */
const exactly = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where a path in the bot's folder plainly ends: at the end of the text, a line break or tab, or
 * one to four closing marks or stops and then a space or the end. A space alone does not end one,
 * as a name can hold a space and go on past it. A longer name past a mark is in the folder too.
 */
const PATH_END = /(?=$|[\t\n\r]|[.,;:!?'"`)\]}>]{1,4}(?:$|\s))/.source;

/**
 * Where any other path, or the folder itself, surely ends: at the end of the text or a line break
 * or tab, after at most four closing marks or stops; on Windows also before a character no name
 * there holds. A name can hold a mark and a space, so a longer one past them can name a place
 * outside the folder.
 */
const SURE_END = (
  process.platform === "win32"
    ? /(?=[.,;:!?'"`)\]}>]{0,4}(?:$|[\t\n\r]|["*<>?|]))/
    : /(?=[.,;:!?'"`)\]}>]{0,4}(?:$|[\t\n\r]))/
).source;

/**
 * Where a path surely begins: at the start of the text or past a line break or tab, and on Windows
 * also past a character no name there holds. Past any other, a name can go on into it.
 */
const SURE_START = (process.platform === "win32" ? /(?<=^|[\t\n\r"*<>?|])/ : /(?<=^|[\t\n\r])/)
  .source;

/**
 * Where an absolute path plainly begins: where any path surely does (`SURE_START`), or past a space
 * or an opening mark. Past any other character it is the end of a longer path.
 */
const PATH_START = (process.platform === "win32" ? /(?<=^|[\s"'`([{<*>?|])/ : /(?<=^|[\s"'`([{<])/)
  .source;

/**
 * A pattern that finds the path `path` followed by `after`, as a whole path: an absolute one where
 * it plainly begins (`PATH_START`), any other only where it surely begins (`SURE_START`), as the
 * end of a longer name may be the same text. On Windows an absolute one is found with either
 * separator and its drive in either case, as Windows reads a path. It is found in another case
 * only where it surely ends (`SURE_END`): a folder that tells case apart can hold another entry by
 * that name, and a longer name past it would be that entry's.
 */
function pathPattern(path: string, after: string): RegExp {
  const start = isAbsolute(path) ? PATH_START : SURE_START;
  if (process.platform === "win32" && isAbsolute(path)) {
    const [drive = "", ...rest] = path.split(/[\\/]+/);
    const either = (letter: string) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`;
    const parts = [exactly(drive).replace(/^[A-Za-z](?=:$)/, either), ...rest.map(exactly)];
    return new RegExp(start + parts.join("[\\\\/]+") + after, after === SURE_END ? "giu" : "gu");
  }
  return new RegExp(start + exactly(path) + after, "gu");
}

/** How many of an item's reported paths are taken out of its detail. */
const DETAIL_PATHS = 50;
/** A file-change item's detail is shown with at most this many characters. */
const DETAIL_CHARS = 2000;
/** And at most this many of the agent's are read for it. */
const DETAIL_READ_CHARS = 64_000;
/** A file-change item's detail in place of one that may name a path `withoutPaths` cannot. */
export const DETAIL_PATH_LINE = "The agent's reason is not shown, as it may name a path.";
/** A path's separator. */
const SEPARATOR = sep === "\\" ? /[\\/]/ : /\//;
/**
 * A hunk's count, as in "Hunk 1/2 failed": "Hunk", a space and one `/` between digits, after a
 * space or the start, and before a space or the end, or one to four closing marks or stops and
 * then one.
 */
const HUNK_COUNT = /(?<=^|\s)Hunk \d+\/\d+(?=$|\s|[.,;:!?'"`)\]}>]{1,4}(?:$|\s))/g;
/** Stands for a name put in, in the text `withoutPaths` keeps; as no space, nothing ends at it. */
const PUT_IN = "\0";
/**
 * What any path surely ends before (`SURE_END`): a line break or tab, and on Windows also a
 * character no name there holds.
 */
const SURE_BREAK = process.platform === "win32" ? /[\t\n\r"*<>?|]/ : /[\t\n\r]/;
/**
 * On Windows, a drive with a name past it and no separator, as in `C:notes.md`, a path in that
 * drive's own folder: a letter past no letter or digit, a colon, and anything but a space.
 */
const DRIVE_PATH = process.platform === "win32" ? /(?<![\p{L}\p{N}])[A-Za-z]:(?=\S)/u : undefined;
/**
 * On POSIX, where a `\` is part of a name, a drive's root or a network path's as Windows writes
 * them with one, as in `C:\Users` or `\\server\share`: another path.
 */
const WINDOWS_ROOT = process.platform === "win32" ? undefined : /[A-Za-z]:\\|\\\\/;

/**
 * A pattern that finds a known path, the name shown for it, whether the path surely ends where it
 * is found, the folder's name it finds when it finds one, and what it found last.
 */
interface Finder {
  readonly pattern: RegExp;
  readonly name: string;
  readonly sure: boolean;
  readonly folder?: string;
  next?: RegExpExecArray | null;
}

/** A path a finder found: where it begins and ends, and what the finder gives for it. */
interface Found {
  readonly at: number;
  readonly end: number;
  readonly name: string;
  readonly sure: boolean;
  readonly folder: string | undefined;
}

/**
 * The first path the finders find in `text` at `from` or past it, and of two that begin together,
 * the longer. A finder looks again only once `from` has passed what it found, so each goes through
 * the text once, keeping only its next find.
 */
function firstFound(finders: readonly Finder[], text: string, from: number): Found | undefined {
  let first: Found | undefined;
  for (const finder of finders) {
    if (finder.next === undefined || (finder.next !== null && finder.next.index < from)) {
      finder.pattern.lastIndex = from;
      finder.next = finder.pattern.exec(text);
    }
    if (!finder.next) continue;
    const at = finder.next.index;
    const end = at + finder.next[0].length;
    if (first === undefined || at < first.at || (at === first.at && end > first.end)) {
      first = { at, end, name: finder.name, sure: finder.sure, folder: finder.folder };
    }
  }
  return first;
}

/**
 * A file-change item's detail (a failed change's reason) with each path it reported, and each of
 * the session's folder's names, given as the name the item shows instead; `named`, the item's
 * report (`ChangeNamer.report`), says where each path it named is, and whether a name of the
 * folder the detail gives still leads to it, told once in the report; nothing else is looked at
 * here. A path the report did not name, as one whose change it dropped, is given as nothing. A
 * path in the bot's folder is found where it plainly ends (`PATH_END`), and the folder before a
 * separator, each only as it is spelled and as a whole path (`pathPattern`); any other, and the
 * folder itself, only where it surely ends (`SURE_END`). A detail with any other path, as one not
 * reported or by a name of the folder that no longer leads to it, past the first `DETAIL_PATHS`,
 * one that does not parse (`parses`: the session keeps no such change, and its pattern may be too
 * large to run) or going on past one of those into a longer name, is `DETAIL_PATH_LINE`: a name
 * can hold a space or a mark, so where such a path ends cannot be told. A separator past either of
 * the first two, before what surely ends any path (`SURE_BREAK`), is taken for that path's however
 * it reads; any other, but one in a hunk's count (`HUNK_COUNT`), for another path's, and so is a
 * drive with a name past it (`DRIVE_PATH`), and on POSIX a root written with a `\`
 * (`WINDOWS_ROOT`). At most `DETAIL_READ_CHARS` are read, and none past what is shown.
 */
function withoutPaths(
  named: NamedReport,
  reported: readonly { path: string }[],
  detail: string | undefined,
): string | undefined {
  if (detail === undefined) return undefined;
  // Cut between characters, never inside one.
  const text = detail.slice(0, DETAIL_READ_CHARS).replace(/[\ud800-\udbff]$/, "");
  let cut = text.length < detail.length;
  const paths = new Set(
    reported.slice(0, DETAIL_PATHS).flatMap(({ path }) => (parses(path) ? [path] : [])),
  );
  const finders: Finder[] = [
    ...[...paths].map((path) => {
      const change = named.places.get(path);
      const inside = change !== undefined && change.outside !== true;
      return {
        pattern: pathPattern(path, inside ? PATH_END : SURE_END),
        name: change === undefined ? "" : shownName(change.path),
        sure: !inside,
      };
    }),
    ...named.folders.flatMap((folder) => [
      { pattern: pathPattern(`${folder}${sep}`, ""), name: "", sure: false, folder },
      { pattern: pathPattern(folder, SURE_END), name: "", sure: true, folder },
    ]),
  ];
  let kept = "";
  let shown = "";
  // Whether the text at `from` may go on a path found just before it.
  let goesOn = false;
  for (let from = 0; ;) {
    const found = firstFound(finders, text, from);
    const before = text.slice(from, found?.at);
    // Until it surely ends, a path found just before goes on: a separator there is its own.
    const stop = goesOn ? before.search(SURE_BREAK) : 0;
    if (SEPARATOR.test(before.slice(0, stop === -1 ? undefined : stop))) return DETAIL_PATH_LINE;
    // A name of the folder that no longer leads to it begins a path outside the folder.
    if (found?.folder !== undefined && !named.leads(found.folder)) return DETAIL_PATH_LINE;
    kept += before;
    shown += `${before}${found?.name ?? ""}`;
    if (found === undefined) break;
    kept += PUT_IN;
    goesOn = !found.sure;
    from = found.end;
    // Past here is more than is shown.
    if (shown.length > DETAIL_CHARS) {
      cut ||= from < text.length;
      break;
    }
  }
  // What was not read may go on a count where the reading stopped, so none ends there.
  if (cut) kept += PUT_IN;
  // A separator left outside the names put in, but in a hunk's count, is part of another path, as
  // is a drive with a name past it, or on POSIX a root Windows writes with a `\`.
  if (
    SEPARATOR.test(kept.replace(HUNK_COUNT, "")) ||
    DRIVE_PATH?.test(kept) ||
    WINDOWS_ROOT?.test(kept)
  ) {
    return DETAIL_PATH_LINE;
  }
  return shownName(`${shown}${cut ? "…" : ""}`.replace(/[\t\n]/g, " "), DETAIL_CHARS);
}

/**
 * A work item's call's input the first time it is reported, and nothing after. One past
 * `ITEM_INPUT_MAX_BYTES` is not kept, only that it was too long. A file change keeps none: its
 * input names the files' full paths and holds their whole contents.
 */
function inputOf(
  turn: Pick<Running, "inputs">,
  itemId: string,
  input: unknown,
): { input: unknown } | { inputCut: true } | Record<string, never> {
  if (input === undefined || input === null || turn.inputs.has(itemId)) return {};
  turn.inputs.add(itemId);
  const fits = Buffer.byteLength(JSON.stringify(input)) <= ITEM_INPUT_MAX_BYTES;
  return fits ? { input } : { inputCut: true };
}

/**
 * The linked tasks as the agent is given them: each one's id and name, not what the app shows of
 * it; one the person unlinked is left out.
 */
const turnLinks = (links: readonly TaskLink[]): TurnLink[] =>
  links.filter((link) => link.state !== "unlinked").map(({ taskId, name }) => ({ taskId, name }));

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A turn that could not start, in the engine's own line for the person, which is kept as it is. */
class LineError extends Error {}

/** A turn that did not start because its subscription's folder moved or changed. */
class HomeChangedError extends LineError {}

/** A turn that did not start because its agent needs a sign-in the person runs: what to run. */
class SignInLineError extends LineError {}

/**
 * A turn that could not run: its agent's program is not on this computer, its subscription's folder
 * changed, it needs a sign-in, or the error's words.
 */
const failureOf = (error: unknown): Failure =>
  error instanceof ProgramNotFoundError
    ? { kind: "not_found", message: error.message }
    : error instanceof HomeChangedError
      ? { kind: "home_changed" }
      : error instanceof SignInLineError
        ? { kind: "auth_required" }
        : { kind: "other", message: reason(error) };

/**
 * Whether a task's saved conversation goes on in the folder its subscription is confirmed on now
 * (`now`). On a default subscription, which has no folder of its own, it does, as it always has. On
 * a named one only when it was made in that same folder (`made`): one kept before folders were kept
 * with it proves nothing, and neither does one of another folder, so neither is carried on.
 */
export function conversationGoesOn(named: boolean, made: string | null, now: string | null) {
  if (!named) return true;
  return made !== null && now !== null && made === now;
}

/** A task's open agent session, kept for its later turns. */
interface Held {
  readonly session: AgentSession;
  /** For a named subscription, the folder it was confirmed on when this session was opened. */
  readonly home: string | null;
  /** The bot's setup it was opened with; a change opens a new one. */
  readonly key: string;
  readonly botId: string;
  /** The bot's agent it runs, which what it offers by name is about. */
  readonly agent: string;
  /** Names each change its agent reports, in the bot's folder it runs in. */
  readonly named: ChangeNamer;
  /** The subscription it was opened under, which what it reports is about. */
  readonly subscription: string;
  /** Opened fresh because its task's conversation was made under another subscription. */
  moved: boolean;
  /** Its conversation is new: no stored one was asked for. */
  fresh: boolean;
  /** The program said the conversation it was asked to resume is gone, and started a new one. */
  gone: boolean;
  /** The task's conversation so far, for its first turn; none once given, or when nothing was said. */
  history?: string | undefined;
  /** It was opened with the conversation so far to hand over. */
  readonly carries: boolean;
  /** Its conversation has not been handed the conversation so far: it is new, or was owed it. */
  owes: boolean;
  /** It goes on with a conversation that began new and was never handed it: it is given as a note. */
  readonly resumedOwing: boolean;
  /** An ordinary turn has taken the conversation so far. */
  tookHistory: boolean;
  /**
   * The new conversation the task's line about the conversation so far is still to be written for:
   * it is written once an ordinary turn has taken it, never before.
   */
  carriedTo?: string | undefined;
  sessionId: string | null;
  closeIdle?: (() => void) | undefined;
  /** What the session was last told of what can change; nothing yet when it resumed a conversation. */
  told?: Told | undefined;
  /** Ends the session's tool token. */
  revoke?: () => void;
  /** What its program was last told to run on. */
  choice: TurnChoice;
  /** Stands for its agent session's id in a report's id while the program has named none. */
  readonly unnamed: string;
}

/** A turn its handler is running. */
interface Running {
  readonly id: string;
  readonly taskId: string;
  /** Makes each report's command id. */
  count: number;
  session?: Held;
  /** The agent said it started: from then on it can be stopped or steered. */
  started: boolean;
  /** The agent has answered: its subscription is in use. */
  answered: boolean;
  /** What the session knows once the agent has taken this turn and its note. */
  told?: Told;
  readonly whenStarted: Promise<void>;
  readonly markStarted: () => void;
  stopRequested: boolean;
  ended: boolean;
  readonly whenEnded: Promise<void>;
  readonly markEnded: () => void;
  /** The agent's requests it is waiting on. */
  readonly asking: Set<string>;
  /** The lines about the bot's skills said so far this turn. */
  skillLines: number;
  /** The program's warnings this turn: those said in a line, those only counted, and its agent. */
  warnings: { said: number; more: number; agent?: string };
  /** When each streaming message was last written to the record. */
  readonly written: Map<string, number>;
  /** The items whose call's input has been reported: it goes once, in the first report. */
  readonly inputs: Set<string>;
  /** Messages stored whole: final, so later pieces for them are dropped. */
  readonly whole: Set<string>;
  /** The model it asked its agent for, once known: a refusal of it names it. */
  model?: string | undefined;
  /** When it began, by the runner's clock: its time limit counts from then. */
  startedAt?: number;
  /** Its stop at the engine's time limit has been asked for. */
  limitReached?: boolean;
}

function newRunning(id: string, taskId: string): Running {
  let markStarted!: () => void;
  let markEnded!: () => void;
  const whenStarted = new Promise<void>((resolve) => (markStarted = resolve));
  const whenEnded = new Promise<void>((resolve) => (markEnded = resolve));
  return {
    id,
    taskId,
    count: 0,
    started: false,
    answered: false,
    whenStarted,
    markStarted,
    stopRequested: false,
    ended: false,
    whenEnded,
    markEnded,
    asking: new Set(),
    skillLines: 0,
    warnings: { said: 0, more: 0 },
    written: new Map(),
    whole: new Set(),
    inputs: new Set(),
  };
}

/**
 * Runs each turn with the bot's agent, one open session a task, and commits what the agent reports
 * as it goes. At creation it stops what the last process left running.
 */
export function createTurnRunner(options: TurnRunnerOptions): TurnRunner {
  const {
    record,
    agents,
    resolveBot,
    live,
    clock,
    env = {},
    situation,
    tools,
    files,
    replyFiles,
    skills,
  } = options;
  const sessions = new Map<string, Held>();
  const active = new Map<string, Running>();
  /**
   * Tasks whose agent conversation began new and closed before an ordinary turn was handed the
   * conversation so far (its first turns ran a command, or never reached the program): the session
   * that goes on with it hands it over.
   */
  const owed = new Set<string>();
  /** The zone a handoff's times are told in, the situation's: checked once. */
  const timeZone = usableTimeZone(
    clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  /**
   * Each session being opened, until it is open (or, after a close began or its task was deleted,
   * closed again).
   */
  const opening = new Set<Promise<void>>();
  /** Each session closing, until it has closed: `close()` waits for them. */
  const ending = new Set<Promise<void>>();
  let closing = false;
  /**
   * A task deleted, by itself or with its purged bot, is gone from the record: nothing more is
   * reported of it, and a session of it still opening is closed. The record is asked, never a list
   * kept, so a bot made again with a purged bot's name runs at once.
   */
  const deleted = (taskId: string): boolean =>
    record.view((state) => state.task(taskId) === undefined);

  /**
   * Internal commands carry the worker's report prefix, which no client may send. One about a
   * deleted task is dropped before anything is written.
   */
  const commitAs = (
    taskId: string,
    id: string,
    kind: string,
    payload: Payload,
  ): CommitResult | undefined => {
    try {
      if (deleted(taskId)) return undefined;
      return record.commit({ id: `${REPORT_ID_PREFIX}${id}`, kind, payload, at: clock.now() });
    } catch {
      return undefined; // The record is closed: this process is ending.
    }
  };
  /**
   * For work that is not done until it is written: a failure, the engine closing included, is the
   * handler's. One about a deleted task is dropped, like a report.
   */
  const mustCommit = (
    taskId: string,
    id: string,
    kind: string,
    payload: Payload,
  ): CommitResult | undefined =>
    deleted(taskId)
      ? undefined
      : record.commit({ id: `${REPORT_ID_PREFIX}${id}`, kind, payload, at: clock.now() });
  const report = (turn: Running, kind: string, payload: Payload) =>
    commitAs(turn.taskId, `${turn.id}:${++turn.count}`, kind, { turnId: turn.id, ...payload });

  /**
   * Tells the turn's task what a step on the bot's skills left as it was, each thing once: what was
   * said before is left out first, then at most `SKILL_LINES_A_TURN` lines a turn are said, and one
   * line counts the rest, which later turns name.
   */
  const sayLeft = (turn: Running, botId: string, left: readonly LeftSkill[]): void => {
    const { taskId } = turn;
    const idOf = (each: LeftSkill) => `skill-left:${botId}:${each.reason}:${each.key}:${each.path}`;
    const said = record.decided(left.map((each) => `${REPORT_ID_PREFIX}${idOf(each)}`));
    const fresh = left
      .filter((each) => !said.has(`${REPORT_ID_PREFIX}${idOf(each)}`))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const room = Math.max(0, SKILL_LINES_A_TURN - turn.skillLines);
    for (const each of fresh.slice(0, room)) {
      const { reason, name, path } = each;
      const done = commitAs(taskId, idOf(each), "turn.skill.left", { taskId, reason, name, path });
      if (done?.committed === true && done.events.length > 0) turn.skillLines += 1;
    }
    const rest = fresh.slice(room);
    if (rest.length === 0) return;
    const digest = createHash("sha256").update(rest.map(idOf).join("\n")).digest("hex");
    commitAs(taskId, `skills-left:${botId}:${digest.slice(0, 32)}`, "turn.skill.left", {
      taskId,
      more: rest.length,
    });
  };

  /** Makes the links the bot's skills need; the turn's task is told what was left as it was. */
  const linkFor = (turn: Running, botId: string): void => {
    let left: readonly LeftSkill[];
    try {
      left = skills?.link(botId) ?? [];
    } catch {
      return; // The bot's folder could not be read now: the next step tries again.
    }
    sayLeft(turn, botId, left);
  };

  const closeSession = (taskId: string, held: Held): Promise<void> => {
    if (sessions.get(taskId) === held) sessions.delete(taskId);
    if (held.owes && held.history !== undefined && !deleted(taskId)) owed.add(taskId);
    held.closeIdle?.();
    held.revoke?.();
    const ended = held.session.close().catch(() => {});
    ending.add(ended);
    void ended.finally(() => ending.delete(ended));
    return ended;
  };

  const closeBot = async (botId: string): Promise<void> => {
    const closed = [...sessions].filter(([, held]) => held.botId === botId);
    await Promise.all(closed.map(([taskId, held]) => closeSession(taskId, held)));
  };

  const finish = (
    turn: Running,
    status: "finished" | "stopped" | "failed",
    failure?: Failure,
    line?: string,
  ): void => {
    if (turn.ended) return;
    turn.ended = true;
    // A time without its zone would be read in this computer's: it is taken as none.
    const resetsAt = failure?.kind === "usage_limit" ? zonedTime(failure.resetsAt) : NaN;
    // A refused model's own words, beside the engine's line, so a wrong reading of them shows.
    const detail = failure?.kind === "model_refused" ? failureText(failure.message) : null;
    // The model choice an authentication is asked for, or the one refused, one line.
    const choice =
      failure?.kind === "auth_required"
        ? failureText(failure.choice, MODEL_TEXT_MAX_CHARS)
        : failure?.kind === "model_refused"
          ? failureText(turn.model, MODEL_TEXT_MAX_CHARS)
          : null;
    const failed = failure && {
      failureKind: FAILURE_KINDS[failure.kind],
      failureMessage:
        line ??
        (failure.kind === "model_refused" ? MODEL_REFUSED_LINE : failureText(failure.message)),
      ...(detail === null ? {} : { failureDetail: detail }),
      ...(choice === null ? {} : { failureChoice: choice }),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    };
    if (turn.warnings.more > 0) {
      commitAs(turn.taskId, `${turn.id}:warnings`, "turn.notice", {
        taskId: turn.taskId,
        more: turn.warnings.more,
        agent: turn.warnings.agent,
      });
    }
    // Its open items and requests are settled in the same commit.
    report(turn, "turn.end", { status, ...failed });
    // A skill the agent wrote in one program's place gets its link in the other's.
    if (turn.session !== undefined) linkFor(turn, turn.session.botId);
    if (status === "finished") markAnswered(turn);
    // A usage limit is the subscription's: a bot on another one goes on.
    if (failure?.kind === "usage_limit" && turn.session !== undefined) {
      commitAs(turn.taskId, `${turn.id}:out`, "subscription.out", {
        subscriptionId: turn.session.subscription,
        until: failed?.resetsAt ?? null,
      });
    }
    if (active.get(turn.taskId) === turn) active.delete(turn.taskId);
    if (active.size === 0) stopLimitCheck();
    const held = turn.session;
    if (held !== undefined && sessions.get(turn.taskId) === held) {
      held.closeIdle = clock.after(SESSION_IDLE_MS, () => void closeSession(turn.taskId, held));
    }
    turn.markStarted(); // What waits for a start that will not come goes on.
    turn.markEnded();
  };

  /** A turn ended by an error: the engine's own line as it is, any other error's words cleaned. */
  const failed = (turn: Running, error: unknown): void =>
    finish(
      turn,
      "failed",
      failureOf(error),
      error instanceof LineError ? error.message : undefined,
    );

  /** Once a turn has an answer, a usage limit its subscription was marked with is over. */
  const markAnswered = (turn: Running): void => {
    if (turn.answered || turn.session === undefined) return;
    turn.answered = true;
    const subscriptionId = turn.session.subscription;
    // Read first, so a turn on a subscription in use writes nothing more.
    const marked = record.view((state) => state.subscriptionState(subscriptionId)?.outAt != null);
    if (marked) commitAs(turn.taskId, `${turn.id}:back`, "subscription.back", { subscriptionId });
  };

  /**
   * Before every turn, on a session open or not: the program never runs on a home that is no longer
   * the folder that was added. A home whose identity is not yet kept has it kept now.
   */
  /** Whether a retry's turn may still run in its subscription's folder; any other turn may. */
  const retryFolderHolds = (turnId: string): boolean =>
    record.view((state) => {
      const retryOf = state.turn(turnId)?.retryOf;
      const retry = retryOf === undefined ? undefined : state.retryOf(retryOf);
      return retry === undefined || folderHolds(state, retry);
    });

  /** The folder a named subscription is confirmed on now; null for a default one. */
  const confirmedOn = (subscription: string, named: boolean): string | null =>
    named ? (record.view((state) => state.subscription(subscription)?.homeIdentity) ?? null) : null;
  const confirmedHome = (bot: BotSetup) =>
    confirmedOn(bot.subscription ?? bot.agent, bot.home !== undefined);

  const checkHome = (turn: Running, bot: BotSetup): void => {
    if (bot.home === undefined) return;
    const subscription = record.view((state) => state.subscription(bot.subscription ?? bot.agent));
    const report = (payload: Payload) =>
      commitAs(turn.taskId, `${turn.id}:home`, "subscription.home", payload);
    if (subscription === undefined || !homeChecked(subscription, report)) {
      throw new HomeChangedError(homeChangedLine(subscription?.name ?? bot.agent, true));
    }
  };

  /** The files the message carries, as the turn's agent is handed them. */
  const given = (turn: Running, message: Message) =>
    files === undefined || message.files.length === 0
      ? []
      : files.give(
          turn.taskId,
          message.files.map((file) => file.id),
        );

  /**
   * Stops each running turn whose age by the clock is past the engine's limit as it is now: the
   * whole run from when it began, time waiting on a person's answer and time the computer slept
   * included.
   */
  const checkLimits = (): void => {
    const limit = record.view((state) => state.settings().turnLimitMinutes) * 60_000;
    for (const turn of [...active.values()]) {
      if (turn.ended || turn.limitReached || turn.startedAt === undefined) continue;
      if (clock.now() - turn.startedAt < limit) continue;
      turn.limitReached = true;
      commitAs(turn.taskId, `${turn.id}:limit`, "turn.limit", { turnId: turn.id });
    }
  };
  /**
   * The check, every `TURN_LIMIT_CHECK_MS` while a turn runs, as the check-in scheduler ticks: a
   * timer does not count time asleep, so the clock is read each time. It stops with the last
   * turn and lives only in this process.
   */
  let cancelLimitCheck: (() => void) | undefined;
  const watchLimits = (): void => {
    if (cancelLimitCheck !== undefined || closing) return;
    cancelLimitCheck = clock.after(TURN_LIMIT_CHECK_MS, () => {
      cancelLimitCheck = undefined;
      checkLimits();
      if (active.size > 0) watchLimits();
    });
  };
  const stopLimitCheck = (): void => {
    cancelLimitCheck?.();
    cancelLimitCheck = undefined;
  };

  const interrupt = (turn: Running): void => {
    void turn.session?.session.interruptTurn().catch(() => {});
  };

  const onMessage = (turn: Running, event: MessageEvent): void => {
    const messageId = `${turn.id}/${event.id}`;
    if (turn.whole.has(messageId)) return;
    if (event.streaming) {
      live.publish({ taskId: turn.taskId, turnId: turn.id, messageId, text: event.text });
      // Stored now and then, so the log grows with a reply's duration, not its pieces.
      const last = turn.written.get(messageId);
      if (last !== undefined && clock.now() - last < STREAM_WRITE_MS) return;
    }
    // A whole reply's links to files in the bot's folder point at those files, handed in the task
    // after it: its place is kept first, with its words as written.
    const text =
      event.streaming || replyFiles === undefined
        ? event.text
        : replyFiles.hand(
            turn.taskId,
            event.text,
            (kind, payload) => report(turn, kind, payload),
            () => {
              if (!turn.written.has(messageId))
                report(turn, "turn.message", { messageId, text: event.text, whole: false });
            },
          );
    turn.written.set(messageId, clock.now());
    if (!event.streaming) turn.whole.add(messageId);
    report(turn, "turn.message", { messageId, text, whole: !event.streaming });
  };

  const onSession = (taskId: string, held: Held, event: SessionEvent): void => {
    if (event.status === "closed") {
      if (sessions.get(taskId) === held) void closeSession(taskId, held);
      const turn = active.get(taskId);
      if (turn?.session === held) finish(turn, "failed", { kind: "process_ended" });
      return;
    }
    // Claude Code says it with no id, the new conversation's id following.
    if (event.conversationGone === true) {
      held.gone = true;
      held.owes = true;
    }
    const id = event.agentSessionId;
    if (id === undefined) return;
    // A session of a folder no longer confirmed: what it says of itself is not kept, and so never
    // as the new folder's. Checked here, and kept with the folder in the same write, nothing between.
    if (held.home !== confirmedOn(held.subscription, held.home !== null)) return;
    // The same session again tells only of a model: Claude Code says the one that answered with
    // its first reply. One report a session carries a model, whichever process says it first, so
    // the record keeps one through resumes and restarts.
    const again = id === held.sessionId;
    if (again && event.model === undefined) return;
    held.sessionId = id;
    const { model, effort, tier } = event;
    const key =
      model === undefined
        ? `session:${taskId}:${held.subscription}:${id}`
        : `session-model:${taskId}:${id}`;
    commitAs(taskId, key, "turn.session", {
      taskId,
      agentSessionId: id,
      subscriptionId: held.subscription,
      // The folder this session was opened in, kept with the id only while it is still the one
      // confirmed (the decider's check). It goes no further than this engine's own command.
      home: held.home,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(tier === undefined ? {} : { tier }),
    });
    // A new conversation where one was before: the task says whether what was said went with it,
    // that it did only once a turn has taken it.
    if (!again && (held.gone || held.moved || (held.fresh && held.carries))) {
      held.moved = false;
      held.gone = false;
      held.fresh = false;
      if (!held.carries) {
        commitAs(taskId, `fresh:${taskId}:${id}`, "turn.line", {
          taskId,
          text: FRESH_CONVERSATION_LINE,
        });
      } else {
        held.carriedTo = id;
        sayCarried(taskId, held);
      }
    }
  };

  /** The task's line that its new conversation has what was said, once a turn has taken it. */
  const sayCarried = (taskId: string, held: Held): void => {
    const id = held.carriedTo;
    if (id === undefined || !held.tookHistory) return;
    held.carriedTo = undefined;
    commitAs(taskId, `fresh:${taskId}:${id}`, "turn.line", {
      taskId,
      text: carriedOnLine(held.agent),
    });
  };

  /**
   * What the program said of itself, as a line in the task: a warning, at most
   * `WARNING_LINES_A_TURN` a turn and the rest counted at its end, and only while a turn of the
   * session runs; a tool server that did not start, once an agent session by its report's id, so a
   * resume or a restart does not say it again. Its words, a path in them named only as one, cut.
   */
  const onNotice = (taskId: string, held: Held, event: NoticeEvent): void => {
    const { notice } = event;
    if (notice.kind === "tool_server_failed") {
      const name = failureText(notice.name, LINE_TOOL_SERVER_CHARS);
      if (name === null) return;
      const session = held.sessionId ?? held.unnamed;
      commitAs(taskId, `tool-server:${taskId}:${session}:${name}`, "turn.notice", {
        taskId,
        toolServer: name,
      });
      return;
    }
    const turn = active.get(taskId);
    if (turn === undefined || turn.ended || (turn.session ?? held) !== held) return;
    turn.warnings.agent = held.agent;
    // One past the turn's lines is only counted: its words are never cleaned, however long.
    if (turn.warnings.said >= WARNING_LINES_A_TURN) {
      turn.warnings.more += 1;
      return;
    }
    const text = failureText(notice.text, LINE_WARNING_CHARS);
    if (text === null) return;
    turn.warnings.said += 1;
    commitAs(taskId, `${turn.id}:warning:${turn.warnings.said}`, "turn.notice", {
      taskId,
      agent: held.agent,
      warning: text,
    });
  };

  const onEvent = (taskId: string, held: Held, event: AgentEvent): void => {
    if (event.type === "session") return onSession(taskId, held, event);
    if (event.type === "notice") return onNotice(taskId, held, event);
    if (event.type === "limits") {
      // The record merges it into what it has, and keeps nothing when nothing changed.
      commitAs(taskId, `limits:${randomUUID()}`, "subscription.limits", {
        subscriptionId: held.subscription,
        limits: event.limits,
      });
      return;
    }
    if (event.type === "commands") {
      // The record keeps the bot's last list, when it is still the bot's agent and subscription;
      // a list it keeps already is not reported at all.
      const report = {
        botId: held.botId,
        agent: held.agent,
        subscription: held.subscription,
        commands: [...event.commands],
      };
      if (record.view((state) => commandsReported(state, report)) === undefined) return;
      commitAs(taskId, `commands:${randomUUID()}`, "bot.commands.report", report);
      return;
    }
    const turn = active.get(taskId);
    // Work that outlives its turn is not the next turn's.
    if (turn === undefined || turn.session !== held || event.turnId !== turn.id) return;
    switch (event.type) {
      case "turn_started":
        turn.started = true;
        if (turn.told !== undefined) held.told = turn.told;
        turn.markStarted();
        // A stop sent before the agent had the turn is given once it has it.
        if (turn.stopRequested) interrupt(turn);
        return;
      case "message":
        markAnswered(turn);
        return onMessage(turn, event);
      case "work_item": {
        markAnswered(turn);
        const { id: itemId, kind, status } = event;
        // Named in the bot's folder, so no full path is written. A file-change item is titled by
        // those names only, never by what the agent called it. A path the item reported through a
        // link stays outside for it.
        const item = `${turn.id}\0${itemId}`;
        // Each path is named once, so the title, the detail and the list say the same of it.
        const named = event.changes && held.named.report(event.changes, item);
        const changes = named?.changes;
        const files = kind === "file_change";
        const title = files ? fileChangeTitle(changes ?? []) : event.title;
        const detail = files
          ? withoutPaths(named ?? held.named.report([], item), event.changes ?? [], event.detail)
          : event.detail;
        const changed =
          changes === undefined
            ? {}
            : { changes: changes.slice(0, ITEM_CHANGES_MAX), changesTotal: changes.length };
        report(turn, "turn.item", {
          itemId,
          kind,
          status,
          title,
          detail: detail ?? null,
          ...inputOf(turn, itemId, files ? undefined : event.input),
          ...changed,
          ...(event.startedTaskId === undefined ? {} : { startedTaskId: event.startedTaskId }),
        });
        return;
      }
      case "request": {
        const { id: requestId, kind, prompt, options: choices, status, action } = event;
        if (status === "open") turn.asking.add(requestId);
        else turn.asking.delete(requestId);
        report(turn, "turn.request", {
          requestId,
          kind,
          prompt,
          options: [...choices],
          status,
          ...(action === undefined ? {} : { action }),
        });
        return;
      }
      case "turn_ended":
        return finish(
          turn,
          event.outcome,
          event.outcome === "failed" ? event.failure : undefined,
          event.outcome === "failed" ? signInLine(held.agent, event.failure) : undefined,
        );
    }
  };

  const sessionFor = async (
    task: Task,
    messages: readonly Message[],
    messageId: string,
    bot: BotSetup,
    adapter: AgentAdapter,
    choice: TurnChoice,
    turn: Running,
    reopened = false,
  ): Promise<Held> => {
    // A new model, effort or speed goes with the turn; only a dropped one opens the session anew.
    const { model: _model, effort: _effort, fast: _fast, ...setup } = bot;
    const key = JSON.stringify(setup);
    // A session belongs to the folder it was opened in: another confirmed in its place opens anew.
    const home = confirmedHome(bot);
    const kept = sessions.get(task.id);
    // An agent held to one model a session opens anew for another, carrying on the conversation.
    const remodel =
      adapter.capabilities().modelPerSession === true && kept?.choice.model !== choice.model;
    if (kept?.key === key && kept.home === home && !drops(kept.choice, choice) && !remodel) {
      kept.closeIdle?.();
      kept.closeIdle = undefined;
      return kept;
    }
    if (kept !== undefined) await closeSession(task.id, kept);
    if (closing) throw new EngineClosingError();
    // Read again after that wait, together and with nothing between them and the open: the folder
    // on disk, the folder confirmed now, and the conversation kept with the folder it was made in.
    // What was read before the wait may be of a folder replaced and confirmed meanwhile.
    checkHome(turn, bot);
    const openedIn = confirmedHome(bot);
    const saved = record.view((state) => ({
      id: state.task(task.id)?.agentSessionId ?? null,
      subscription: state.task(task.id)?.agentSubscription ?? null,
      made: state.agentHome(task.id),
    }));
    const subscription = bot.subscription ?? bot.agent;
    const earlier = adapter.capabilities().canResumeAfterRestart ? saved.id : null;
    // A conversation made under one home cannot be carried on under another, nor in another folder.
    const moved =
      earlier !== null &&
      (saved.subscription !== subscription ||
        !conversationGoesOn(bot.home !== undefined, saved.made, openedIn));
    const resume = moved ? null : earlier;
    linkFor(turn, task.botId);
    // An agent that asks as its own settings say is given no mode, and its start text names none.
    const ownPermissions = adapter.capabilities().ownPermissions === true;
    const { permissions: _permissions, ...unmoded } = bot;
    const start = situation?.start(task, messages, ownPermissions ? unmoded : bot);
    const ownAndRules = [bot.instructions, bot.rules ?? ""].filter((part) => part !== "");
    // The token is made here and lives only as long as this session.
    const granted = tools?.grant(task.botId, task.id);
    const secrets = [...(bot.secrets ?? []), ...(granted ? [granted.toolServer.bearerToken] : [])];
    // Its reports are named in the folder as it is before the program starts in it.
    const otherNames = otherNamesOf(bot.folder);
    const named = changeNamer(bot.folder, otherNames);
    // What was said before this turn's message, for a conversation that turns out new. A resumed
    // one holds it already, and its agent gives the program none of it.
    const history = taskHandoff(record, {
      taskId: task.id,
      before: messageId,
      timeZone,
      readTask: granted !== undefined,
    });
    const opened = adapter.openSession({
      cwd: bot.folder,
      instructions: start?.text ?? ownAndRules.join("\n"),
      env,
      ...(bot.home === undefined ? {} : { home: bot.home }),
      ...(resume ? { resumeSessionId: resume } : {}),
      ...choice,
      ...(bot.permissions === undefined || ownPermissions
        ? {}
        : { permissionMode: bot.permissions }),
      ...(files === undefined ? {} : { filesFolder: files.folder(task.id) }),
      ...(granted === undefined ? {} : { toolServer: granted.toolServer }),
      ...(granted?.card === undefined ? {} : { engineToolCard: granted.card }),
      ...(secrets.length === 0 ? {} : { secrets }),
    });
    const gone = () => closing || deleted(task.id);
    // Held the moment it opens, so a close or a delete from then on closes it with the others.
    let held: Held | undefined;
    // Another folder confirmed while it opened: it is given nothing, and opened once more.
    let replaced = false;
    const settled = opened.then(
      (session) => {
        if (gone()) {
          granted?.revoke();
          return session.close().catch(() => {});
        }
        if (confirmedHome(bot) !== openedIn) {
          replaced = true;
          granted?.revoke();
          return session.close().catch(() => {});
        }
        const sessionId = moved ? null : saved.id;
        const botId = task.botId;
        const owing = resume !== null && owed.has(task.id);
        const kept: Held = {
          session,
          home: openedIn,
          key,
          botId,
          agent: bot.agent,
          named,
          subscription,
          moved,
          fresh: resume === null,
          gone: false,
          history,
          carries: history !== undefined,
          owes: resume === null || owing,
          resumedOwing: owing,
          tookHistory: false,
          sessionId,
          choice,
          unnamed: randomUUID(),
        };
        if (granted !== undefined) kept.revoke = granted.revoke;
        // A resumed conversation keeps what it was told when it began: it is told everything again.
        if (!resume) kept.told = start?.told;
        held = kept;
        sessions.set(task.id, kept);
        session.subscribe((event) => onEvent(task.id, kept, event));
      },
      () => granted?.revoke(),
    );
    opening.add(settled);
    void settled.finally(() => opening.delete(settled));
    await opened.catch((error: unknown) => {
      // Refused for want of a sign-in the person runs: the line says what to run.
      const line =
        error instanceof SignInNeededError
          ? signInLine(bot.agent, { kind: "auth_required" })
          : undefined;
      throw line === undefined ? error : new SignInLineError(line);
    });
    // Closed already: the turn waits for the next start.
    if (closing) throw new EngineClosingError();
    if (replaced && !gone()) {
      if (reopened) throw new LineError(SETTINGS_CHANGED_LINE);
      checkHome(turn, bot);
      return sessionFor(task, messages, messageId, bot, adapter, choice, turn, true);
    }
    // Its task was deleted: the delete ended the turn.
    if (held === undefined || gone()) throw new Error("This task was deleted.");
    return held;
  };

  const run = async (turn: Running): Promise<void> => {
    const { task: queuedTask, messages, turns } = record.snapshot(turn.taskId);
    const queued = turns.find((each) => each.id === turn.id && each.status === "queued");
    const message = messages.find((each) => each.id === queued?.messageId);
    // Stopped or cancelled while it waited.
    if (queuedTask === undefined || message === undefined) return;
    // Sent for a machine bots work on: it runs there or nowhere, so here it stays queued.
    if (queued?.worksOn !== undefined) return;
    // The bot as resolved, and the record as it was when resolving began: when any setting it runs
    // on changed meanwhile, it is resolved again, at most `RESOLVE_TRIES` times, then the turn fails
    // and nothing starts. From here to its begin nothing waits, so the turn runs on one set of
    // values: the record's as they are now, the task's included.
    let task: Task = queuedTask;
    let bot: BotSetup | undefined;
    for (let tries = 1; ; tries++) {
      const botId = task.botId;
      const before = record.view((state) => settingsOf(state, task.id, botId));
      bot = await resolveBot(botId);
      if (bot === undefined) {
        const missing = record.view((state) => missingFolderLine(state.bot(botId)));
        const line = missing ?? resolveBot.missing?.(botId) ?? "This bot no longer exists.";
        return finish(turn, "failed", { kind: "other" }, line);
      }
      const resolved = bot;
      const fresh = record.view((state) => ({
        task: state.task(task.id),
        same: settingsOf(state, task.id, botId) === before,
      }));
      // The engine's own resolver's setup, held to the record's settings now as well: one that
      // answered settings the record doesn't hold is never run on.
      const now = resolveBot.current?.(botId);
      if (resolveBot.current !== undefined) fresh.same &&= sameSettings(resolved, now);
      if (fresh.task === undefined) return;
      task = fresh.task;
      if (fresh.same) break;
      if (tries >= RESOLVE_TRIES) {
        return finish(turn, "failed", { kind: "other" }, SETTINGS_CHANGED_LINE);
      }
    }
    // An agent this engine doesn't offer, or one that needs a chosen model and has none for this
    // subscription: never started, and never on another agent's program.
    const unrunnable = record.view((state) => whyNotRunnable(state, task));
    if (unrunnable === CHOICE_NEEDED_LINE) {
      return finish(turn, "failed", { kind: "choice_needed" }, CHOICE_NEEDED_LINE);
    }
    if (unrunnable !== undefined) return finish(turn, "failed", { kind: "other" }, unrunnable);
    const adapter = agents.get(bot.agent);
    if (adapter === undefined) {
      return finish(turn, "failed", {
        kind: "other",
        message: `No agent "${bot.agent}" is set up.`,
      });
    }
    const { canSteer } = adapter.capabilities();
    const subscription = bot.subscription ?? bot.agent;
    const models = record.view((state) => {
      const stored =
        state.subscriptionState(subscription)?.models ??
        state.subscriptionState(bot.agent)?.models ??
        null;
      return stored === null ? null : (JSON.parse(stored) as KeptModel[]);
    });
    const { choice, fastUnavailable } = choiceFor(task, bot, models);
    turn.model = choice.model;
    // The subscription is kept on the turn as it begins: what it reports, and how it ends, are
    // that subscription's, whatever the bot runs on later.
    const begun = mustCommit(turn.taskId, `${turn.id}:${++turn.count}`, "turn.begin", {
      turnId: turn.id,
      canSteer,
      fastUnavailable,
      subscriptionId: subscription,
    });
    // Begun only by its own `turn.began`: a retry cancelled at its begin is never run.
    const began = begun?.events.some(
      (event) => event.kind === "turn.began" && event.payload.turnId === turn.id,
    );
    if (began !== true) return;
    active.set(turn.taskId, turn);
    turn.startedAt = clock.now();
    watchLimits();
    try {
      checkHome(turn, bot);
      const held = (turn.session = await sessionFor(
        task,
        messages,
        message.id,
        bot,
        adapter,
        choice,
        turn,
      ));
      if (turn.stopRequested) return finish(turn, "stopped");
      // Checked again once its session is open, before the program is given anything: the folder
      // on disk, and for a retry the folder it may run in. A changed one gives it nothing, and the
      // session opened on it is not kept.
      try {
        checkHome(turn, bot);
        // The folder its session was opened in, still the one confirmed: else it is given nothing.
        if (held.home !== confirmedHome(bot)) throw new LineError(SETTINGS_CHANGED_LINE);
        if (!retryFolderHolds(turn.id)) {
          const id = bot.subscription ?? bot.agent;
          const name = record.view((state) => state.subscription(id)?.name) ?? bot.agent;
          throw new HomeChangedError(homeChangedLine(name, true));
        }
      } catch (error) {
        // Closed once its turn has ended with why, so its end is never taken for the program's.
        setImmediate(() => void closeSession(turn.taskId, held));
        throw error;
      }
      // A message a client sent that runs one of the agent's own commands reaches it as written,
      // with no note ahead: the program takes it as the command only at the start. How the message
      // came into the record decides, never how it reads: a task a bot started, a bot's message and
      // a check-in's run are never the person's command.
      const command =
        !message.quotes?.length &&
        record.view(
          (state) => state.sentByClient(message.id) && runsCommand(state, task.botId, message.text),
        );
      const note = command ? undefined : situation?.note(task, held.told);
      if (note !== undefined) turn.told = note.told;
      // A message another bot's agent sent says whose it is, even once that bot is gone; a run of
      // a check-in the bot scheduled is its own words from before.
      const from = record.shell().bots.find((each) => each.id === message.fromBot);
      const body = guardMark(withQuotes(message.text, message.quotes));
      const ownCheckIn = message.checkInId !== null && message.fromBot === task.botId;
      const checkIn = ownCheckIn
        ? record.view((state) => state.checkIn(message.checkInId as string))
        : undefined;
      // Written before the program is given the input, so a message it may have is never deleted.
      const told = (note?.unlinked ?? []).map(({ messageId, taskId }) => ({ messageId, taskId }));
      // Replies that came back after a wait ended, with no turn of their own: an ordinary turn
      // gives them, and they count as given from then on.
      const late = command
        ? []
        : record.view((state) => state.lateReplies(task.id, message.ordinal));
      const replies = late.map((each) => each.id);
      mustCommit(turn.taskId, `${turn.id}:handed`, "turn.hand", {
        turnId: turn.id,
        told,
        ...(replies.length === 0 ? {} : { replies }),
      });
      const links = turnLinks(message.links);
      // A command's turn gives the program its words first, so the next ordinary turn hands it
      // over. A conversation that goes on is given it only as a note: its agent gives it no history.
      const history = command ? undefined : held.history;
      const owing = history !== undefined && held.resumedOwing;
      // Another bot's brief, or its reply that came back, goes in a handoff of its own, ahead of
      // the note: never that bot's conversation.
      const brief = briefHandoff(record, {
        taskId: task.id,
        message,
        timeZone,
        readTask: held.revoke !== undefined,
      });
      const lateHandoff =
        late.length === 0 ? undefined : lateRepliesHandoff(record, { replies: late, timeZone });
      const context = [
        owing ? history : undefined,
        brief?.handoff,
        lateHandoff,
        note?.context,
      ].filter((part) => part);
      await held.session.startTurn({
        turnId: turn.id,
        text: ownCheckIn
          ? checkInText(checkIn?.name, body)
          : brief !== undefined
            ? brief.text
            : message.fromBot
              ? fromBotText(from?.name, body)
              : body,
        files: given(turn, message),
        ...(links.length > 0 && { links }),
        ...(context.length === 0 ? {} : { context: context.join("\n\n") }),
        ...(history !== undefined && !owing && { history }),
        ...(command && { command }),
        choice,
      });
      held.choice = choice;
      // Handed over once the program has the turn: one its agent ended unanswered as it started
      // (a model refused before the prompt was sent) leaves it for the next.
      if (history !== undefined && !(turn.ended && !turn.answered)) {
        held.history = undefined;
        held.owes = false;
        owed.delete(turn.taskId);
        held.tookHistory = true;
        // A conversation that began new and was owed it says so now, as one new here does.
        if (owing) held.carriedTo ??= held.sessionId ?? held.unnamed;
        sayCarried(turn.taskId, held);
      }
    } catch (error) {
      if (!(error instanceof EngineClosingError)) return failed(turn, error);
      finish(turn, "stopped");
      throw error;
    }
    await turn.whenEnded;
  };

  /**
   * Resolves once the turn has ended, however it ended. It throws only when the engine closed
   * before the agent had the turn: a retry would start it a second time, so its other errors end
   * the turn instead.
   */
  const startTurn: EffectHandler = async (effect) => {
    const turn = newRunning(String(effect.payload.turnId), effect.taskId ?? "");
    try {
      await run(turn);
    } catch (error) {
      if (error instanceof EngineClosingError) throw error;
      failed(turn, error);
    }
    return undefined;
  };

  /** The running turn the effect names, if this process is running it. */
  const runningFor = (payload: Payload): Running | undefined => {
    const turn = active.get(String(payload.taskId));
    return turn !== undefined && turn.id === payload.turnId && !turn.ended ? turn : undefined;
  };

  const handlers: Record<string, EffectHandler> = {
    "turn.start": startTurn,

    async "turn.interrupt"(effect) {
      const turn = runningFor(effect.payload);
      if (turn === undefined) return undefined;
      turn.stopRequested = true;
      if (turn.started) interrupt(turn);
      return undefined;
    },

    async "turn.steer"(effect) {
      const { messageId, text } = effect.payload as { messageId: string; text: string };
      const turn = runningFor(effect.payload);
      if (turn !== undefined) {
        await turn.whenStarted;
        try {
          if (!turn.ended && turn.session !== undefined) {
            // A steer carries its message's files and links into the turn: both agents take them
            // mid-turn.
            const message = record.view((state) => state.message(messageId));
            const steered = message === undefined ? [] : given(turn, message);
            const links = turnLinks(message?.links ?? []);
            const input = {
              text: guardMark(withQuotes(text, message?.quotes)),
              ...(steered.length > 0 && { files: steered }),
              ...(links.length > 0 && { links }),
            };
            // Written before the program is given the words: from then on the message is given,
            // whatever follows.
            mustCommit(turn.taskId, `${messageId}:handed`, "message.hand", { messageId });
            await turn.session.session.steerTurn(input);
            return undefined;
          }
        } catch {
          // The agent would not take it: the message gets a turn of its own.
        }
      }
      mustCommit(String(effect.payload.taskId), `${messageId}:requeue`, "message.requeue", {
        messageId,
      });
      return undefined;
    },

    async "request.respond"(effect) {
      const { turnId, requestId, answer } = effect.payload as {
        turnId: string;
        requestId: string;
        answer: RequestAnswer;
      };
      // A tool call that asked takes the answer itself.
      if (tools?.answer(turnId, requestId, answer) === true) return undefined;
      const turn = runningFor(effect.payload);
      const held = turn?.asking.has(requestId) ? turn.session : undefined;
      if (held !== undefined) {
        try {
          await held.session.respond({ requestId, answer });
          return undefined;
        } catch {
          // The agent stopped waiting.
        }
      }
      // An answer goes to the task as a new message; a skip needs none.
      const taskId = String(effect.payload.taskId);
      mustCommit(taskId, `${turnId}:${requestId}:forward`, "request.forward", {
        turnId,
        requestId,
      });
      return undefined;
    },
  };

  // A deleted task's turn ends here and its session closes at once; a purged bot's sessions too.
  const unsubscribe = record.subscribe((event) => {
    if (event.kind === "settings.changed") {
      checkLimits();
      return;
    }
    if (event.kind === "bot.purged") {
      void closeBot(String(event.payload.botId));
      return;
    }
    if (event.kind !== "task.deleted" || event.taskId === null) return;
    const { taskId } = event;
    const turn = active.get(taskId);
    if (turn !== undefined) finish(turn, "stopped");
    const held = sessions.get(taskId);
    if (held !== undefined) void closeSession(taskId, held);
  });

  record.commit({
    id: `${REPORT_ID_PREFIX}recover:${randomUUID()}`,
    kind: "turns.recover",
    payload: {},
    at: clock.now(),
  });

  return {
    handlers,
    closeBot,
    async close() {
      closing = true;
      unsubscribe();
      stopLimitCheck();
      let cancel = () => {};
      const giveUp = new Promise<void>(
        (resolve) => (cancel = clock.after(SESSION_OPEN_WAIT_MS, resolve)),
      );
      // A session a delete closed is closing already: it is waited for, not closed again.
      for (const [taskId, held] of [...sessions]) void closeSession(taskId, held);
      await Promise.all(ending);
      await Promise.race([Promise.all(opening), giveUp]);
      cancel();
    },
  };
}
