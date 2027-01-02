// One conversation with Claude Code: one `query` in streaming input mode, each turn a user message
// pushed into its input, a steer another one. Every user message carries a uuid this adapter makes,
// and Claude Code stamps the frames and results that answer it with that uuid, so output is bound
// to the turn that sent the message, and never to a later one.

import { readFileSync, statSync } from "node:fs";
import type {
  EffortLevel,
  HookInput,
  SDKControlInterruptResponse,
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKUserMessage,
  SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AgentEvent,
  AgentLimits,
  AgentSession,
  LimitWindow,
  NoticeEvent,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  SteerInput,
  TokensUsed,
  TurnChoice,
  TurnEndedEvent,
  TurnFailure,
  TurnFile,
  TurnInput,
} from "../adapter.ts";
import { refusalNow, STOP_TASKS_WAIT_MS, UNHEARD_NOTICES } from "../adapter.ts";
import { Secrets } from "../codex/scrub.ts";
import { agentCommands, KEPT_OWN_COMMANDS, type OfferedCommand } from "../commands.ts";
import { forConversation, turnText } from "../context.ts";
import { isPicture, withFiles, withPictureNames, withUnseenFiles } from "../files.ts";
import { homeOf } from "../paths.ts";
import { ruleKind } from "../rules.ts";
import { OpenWork } from "../settle.ts";
import { cleanText } from "../text.ts";
import { Untaken } from "../untaken.ts";
import { addTokens, NO_TOKENS } from "../usage.ts";
import { Asks } from "./asks.ts";
import { engineServer } from "../engine-tools.ts";
import { failureOf, limitWindow, stampOf, Translator, tryingAgain } from "./events.ts";
import {
  allowedWithTicket,
  CLAUDE_ENGINE_TICKETS,
  connectedAsks,
  limitedQueryOptions,
  queryOptions,
  refusedOption,
  startedKept,
  startedLimited,
  startsByVersion,
  ticketHookOutput,
  TOOL_SERVER_NAME,
  type QueryCallbacks,
  type QueryLike,
  type RunQuery,
} from "./launch.ts";
import { readClaudeLimits } from "./limits.ts";
import {
  folderChangedLine,
  folderLook,
  FolderSettingsError,
  type FolderSetup,
  folderSkillName,
  inWorktree,
  isFolderSkill,
  NOTHING_SET,
  startsAlike,
} from "./plain.ts";
import { AsyncQueue } from "./queue.ts";
import { isLookName, mayStartAnother } from "./looks-settings.ts";
import { TheirHooks } from "./their-hooks.ts";
import { asksEveryTimeOn, goodFor, skillCommandsOn, worktreesOn } from "./version.ts";
import { conversationUsed, loopUsed } from "./usage.ts";
import type { Clock } from "../clock.ts";

/** What Claude Code writes to standard error when a conversation to resume is gone. */
const NOT_FOUND = "No conversation found with session ID:";
/** How long Claude Code has to take a change of model, effort or speed before a turn. */
export const CHANGE_DEADLINE_MS = 30_000;
/**
 * How long Claude Code has to answer the start request before a turn is given to its session all the
 * same. The SDK may still hold the message there until that answer.
 */
export const START_ANSWER_MS = 30_000;
/**
 * How long a refused change waits to see whether the program is ending: a change that fails
 * because the program ended is its end, not a refusal.
 */
export const REFUSAL_SETTLE_MS = 200;
/** How long a look at the bot's folder may take, and then a change that holds the program. */
export const LOOK_MS = 5000;
/** How long a call waits for hooks set up in Claude Code of which one may run in the background. */
export const THEIR_HOOKS_WAIT_MS = 500;
/** What a turn ends with when its program can't go on as the bot's folder is now. */
const FOLDER_CHANGED: TurnFailure = {
  kind: "other",
  message: folderChangedLine(true),
  folderChanged: true,
};
/** The same when it can't be held to what the turn starts with. */
const UPDATE_TO_ASK: TurnFailure = {
  kind: "other",
  message: "Update Claude Code to use Ask before changes.",
};
/** The same where it works in a git worktree, which that program is too old for. */
const UPDATE_FOR_WORKTREE: TurnFailure = { ...UPDATE_TO_ASK, tooOldToAsk: true };
/** Said when a call of a bot that asks ran with no answer that lets it. */
const NOT_CHECKED: TurnFailure = {
  kind: "other",
  message:
    "Claude Code took a step without checking with Clawtrate first, so this run was stopped. Send your message again. If it happens again, update Claude Code.",
  notChecked: true,
};
/** The model Claude Code names on a message it made itself, such as its own error's. */
const OWN_MESSAGE_MODEL = "<synthetic>";
/** What a limited session's answer says in place of the account's address. */
const ADDRESS_LEFT_OUT = "(address left out)";
/** An address by its usual characters. Each part is bounded, so a long run of letters costs little. */
const ADDRESS = /[\p{L}\p{N}._%+'-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})+/gu;
/** How much of standard error is kept, only to look for known texts in. */
const STDERR_TAIL = 4096;
/**
 * A picture larger than this goes by its path like any other file: the model takes a picture of at
 * most 5 MB in base64.
 */
export const MAX_PICTURE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);

type Content = Exclude<SDKUserMessage["message"]["content"], string>;
type PictureBlock = Extract<Content[number], { type: "image" }>;

/** The file as a picture the message carries, or undefined for one named by its path instead. */
function pictureOf(file: TurnFile): PictureBlock | undefined {
  if (!isPicture(file)) return undefined;
  try {
    if (statSync(file.path).size > MAX_PICTURE_BYTES) return undefined;
    const data = readFileSync(file.path).toString("base64");
    const media_type = file.mimeType as Extract<
      PictureBlock["source"],
      { type: "base64" }
    >["media_type"];
    return { type: "image", source: { type: "base64", media_type, data } };
  } catch {
    return undefined;
  }
}

type Ending =
  | { readonly outcome: "finished" | "stopped" }
  | Pick<Extract<TurnEndedEvent, { outcome: "failed" }>, "outcome" | "failure">;

interface Turn {
  readonly id: string;
  /** The user messages pushed this turn, to push again into a fresh conversation. */
  readonly messages: SDKUserMessage[];
  /** Uuids of this turn's messages that no result has answered yet, in the order sent. */
  outstanding: string[];
  /** The steers Claude Code hasn't said it took, by their messages' uuids. */
  readonly untaken: Untaken;
  /** What the Stop left queued in Claude Code, by its receipt; undefined with none. */
  leftQueued: Set<string> | undefined;
  /** Claude Code reported a prompt of this turn as queued and has not started it yet. */
  queued: boolean;
  /** Claude Code has taken this turn's prompt, so a stop now reaches the turn. */
  begun: boolean;
  /** Claude Code said it asks the model again, and the model hasn't answered since. */
  tryingAgain: boolean;
  stopping: boolean;
  /** Claude Code is being told the turn's model, effort or speed; nothing is sent yet. */
  choosing: boolean;
  /** Stopping, Claude Code has answered for the turn itself: its result came, or it had nothing. */
  answered: boolean;
  /** Stopping, the tasks Claude Code was asked to end and has not said ended. */
  readonly ending: Set<string>;
  /** Stopping, `STOP_TASKS_WAIT_MS` has passed since the Stop. */
  late: boolean;
  /** What its results so far say its own model loop used (`loopUsed`). */
  used: TokensUsed;
  /** The model its last own reply came from; undefined before one, or once Claude Code left it. */
  model?: string | undefined;
  /** That model's replies began by replacing earlier messages, as they do after a fallback. */
  replaces?: boolean;
  /**
   * The turn's input and its message's uuid, when it went to a resumed conversation without the
   * conversation so far: should that conversation be gone, it is pushed again with it.
   */
  given?: { readonly uuid: string; readonly input: TurnInput } | undefined;
  readonly ended: Promise<void>;
  readonly end: () => void;
}

/**
 * A task Claude Code said it runs: a helper agent, a shell command, or work of another kind. Only a
 * shell command an earlier turn started is left running by a Stop; a task never seen starting in a
 * turn is not known to be an earlier one's.
 */
interface ProgramTask {
  /** A shell command (`local_bash`); anything else thinks, or is not known not to. */
  command: boolean;
  /** The turn that was running when Claude Code said it started; null when none was. */
  startedIn: string | null;
  /** Running in the background, out of any turn's tool call. */
  background: boolean;
  /** The call that started it, and the helper that made that call, when one did. */
  call: string | undefined;
  helper: string | undefined;
}

/** The version the program said it is, when it said one. */
interface Said {
  readonly said: string | undefined;
}

export interface SessionDeps {
  readonly executable: string;
  readonly run: RunQuery;
  readonly log: (line: string) => void;
  readonly newUuid: () => string;
  readonly clock: Clock;
  /**
   * How the program is started where the bot asks and its folder isn't plain (`plain.ts`), or
   * where it asks every time.
   */
  readonly strict?: FolderSetup;
  /** What the program said when it was asked its version for the first start; none when it wasn't. */
  readonly version?: Said;
  /** Asks the program its version now; none when it says none. */
  readonly readVersion: () => Promise<string | undefined>;
  /**
   * How it would be started now. Fails with `FolderSettingsError` when that can't be told.
   */
  readonly heldFolder?: () => Promise<FolderSetup>;
  /** Gives each call of the engine's tool its ticket; `CLAUDE_ENGINE_TICKETS` when not given. */
  readonly engineTickets?: boolean;
}

/** The windows an event names that count extra usage, in part or alone. */
const EXTRA_USAGE = ["overage", "seven_day_overage_included"];

export class ClaudeSession implements AgentSession {
  readonly #input: OpenSessionInput;
  readonly #deps: SessionDeps;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #asks: Asks;
  readonly #secrets: Secrets;
  #state: SessionEvent;
  #query: QueryLike | null = null;
  /** Settles once the current query's output has ended and the session has told it. */
  #queryEnded: Promise<void> = Promise.resolve();
  #initialized: Promise<void> | undefined;
  /** The program's next start, while what it goes by is looked at. */
  #restarting: Promise<void> | undefined;
  #prompts = new AsyncQueue<SDKUserMessage>();
  #translator: Translator;
  #limit: SDKRateLimitInfo | undefined;
  /** The last one told in a turn before, as Claude Code tells of a limit only when it changes. */
  #limitBefore: SDKRateLimitInfo | undefined;
  /** Each window Claude Code has told of, by its id, as last reported. */
  readonly #windows = new Map<string, LimitWindow>();
  #turn: Turn | null = null;
  /** Uuids of messages sent by turns that have ended: what answers them is dropped. */
  readonly #endedUuids = new Set<string>();
  /** Whose output the frames are now, by the last stamp: the running turn, or an ended one. */
  #answering: Turn | "ended" | null = null;
  #stderr = "";
  /** Opened on a stored conversation that Claude Code has not yet confirmed. */
  #resuming: boolean;
  #missing = false;
  /** Whether the program as it was last started has said anything. */
  #heard = false;
  /** Whether it has answered the start request; true for a stand-in that is asked none. */
  #answered = false;
  /** Claude Code says of each message when it takes it. */
  #saysTaken = false;
  /**
   * The time this start has to answer: `over` once it had it, given up once it isn't needed. `late`
   * resolves on either, so who waits for it looks again at how things are.
   */
  #startWait: { stop: AbortController; over: boolean; late: Promise<void> } | undefined;
  /** Why the program ended when it had said nothing, while and once it is asked its version. */
  #early: Promise<TurnFailure> | undefined;
  #earlyKnown = false;
  /** What the bot's folder sets up, as last looked at, and as it was when the program started. */
  #setup: FolderSetup;
  #started: FolderSetup = NOTHING_SET;
  /** What the program said its version is, asked for its last start; none when it wasn't asked. */
  #version: Said | undefined;
  /** What was last said of the folder's settings, as JSON. */
  #setupSaid: string | undefined;
  /** Opened on a stored conversation that has not turned out gone: it holds what was said. */
  #resumed: boolean;
  /** The model, effort and speed Claude Code was last told; a new start is given them. */
  #inForce: TurnChoice;
  /** What Claude Code said it offers, as it said it; see `#offered`. */
  #offers: Offers = { rows: null, changed: false, names: null, skills: [], terminal: [] };
  /** The list last reported, as JSON. */
  #reported: string | null = null;
  #toolsReported: string | null = null;
  /** Notices said before anyone listened, at most `UNHEARD_NOTICES`, for the first listener. */
  #unheard: AgentEvent[] = [];
  /** By agent session, the tool servers said not to have started: each is said once. */
  readonly #failedServers = new Map<string, Set<string>>();
  /** The agent sessions whose server under the engine's tool server's name was said to be up. */
  readonly #engineToolsSaid = new Set<string>();
  /** The agent sessions whose model has been said: none is said again. */
  readonly #modelSaid = new Set<string>();
  /**
   * The program of an `answersOnly` session, or of one kept to the bot's folder, said it started as
   * one: what it does may be taken.
   */
  #fits = false;
  /** The address of the account the program is signed in to, once it has said. */
  #address: string | undefined;
  /** What the hooks set up in the program say of the calls under way. */
  readonly #theirs = new TheirHooks();
  /** The calls the program said it makes, by their `tool_use_id`, until each has its result. */
  readonly #called = new Set<string>();
  /** The tasks this program said it runs and has not said ended, by Claude Code's own id. */
  readonly #tasks = new Map<string, ProgramTask>();
  /**
   * In a session kept to the bot's folder, the helpers that have ended, whose turn has, or that
   * started with none: nothing they ask or do is taken, on a later turn either.
   */
  readonly #pastHelpers = new Set<string>();
  /**
   * Task notices seen outside a begun turn and not yet paired with an untagged empty zero-turn
   * result or cleared when a turn starts.
   */
  #taskNotices = 0;

  constructor(input: OpenSessionInput, deps: SessionDeps) {
    this.#input = input;
    this.#deps = deps;
    this.#setup = deps.strict ?? NOTHING_SET;
    this.#version = deps.version;
    this.#secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    this.#translator = new Translator(this.#secrets, engineServer(input)?.name, (id) =>
      this.#asks.blocked(id),
    );
    this.#asks = new Asks(
      (event) => this.#emit(event),
      input.permissionMode === "ask",
      input.filesFolder,
      input.cwd,
      engineServer(input),
      input.rules,
      input.workSettings,
      input.asksEveryTime,
      input.ownFolderOnly,
      connectedAsks(input),
      asksBeforeChanges(input) || asksForAll(input)
        ? {
            look: (cwd) => this.#inTime(folderLook(input.cwd, input.env, cwd), "late"),
            skillName: (name) => folderSkillName(name, this.#started.skills),
            isOwnSkill: (name) => this.#inTime(isFolderSkill(input.cwd, input.env, name), false),
            hold: () => this.#hold(),
            holds: () => this.#fitsFolder(),
            worktrees: () => this.#worktrees(),
            needsNewer: (cwd) => this.#needsNewer(cwd),
            answeredElsewhere: () => this.#answeredElsewhere(),
            startsAnother: (programs, cwd) => this.#startsAnother(programs, cwd),
            theirs: (signal) => this.#theirs.of(signal, () => this.#waitedForTheirs()),
          }
        : undefined,
      deps.strict !== undefined,
      homeOf(input.env),
    );
    const resumed = input.resumeSessionId;
    this.#resuming = resumed !== undefined;
    this.#resumed = resumed !== undefined;
    this.#inForce = {
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      fast: input.fast === true,
    };
    this.#state = {
      type: "session",
      status: "ready",
      ...(resumed ? { agentSessionId: resumed } : {}),
    };
    this.#start(resumed);
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    for (const notice of this.#unheard.splice(0)) listener(notice);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Resolves once a start of the program has answered the start request or had `START_ANSWER_MS` to,
   * or none is to come. One in a new conversation, its old one gone, has that time of its own.
   */
  async started(): Promise<void> {
    while (this.#state.status !== "closed") {
      const query = this.#query;
      if (query === null) {
        // It ended: closed once it is known why, `VERSION_READ_MS` at most, or started again.
        if (this.#restarting === undefined) return void (await this.#early);
        await this.#restarting;
        continue;
      }
      if (!this.starting()) return;
      const ended = this.#queryEnded;
      const late = this.#answerTime();
      await Promise.race([this.#initialized, ended, late]);
      if (this.#query === query && !this.starting()) return;
      // A start request that failed is the program's end, which its output tells next.
      await Promise.race([ended, late]);
    }
  }

  starting(): boolean {
    if (this.#state.status === "closed") return false;
    if (this.#query !== null) return !this.#answered && this.#startWait?.over !== true;
    return this.#restarting !== undefined || (this.#early !== undefined && !this.#earlyKnown);
  }

  /** This start's time to answer, counted once however often it is asked for. */
  #answerTime(): Promise<void> {
    if (this.#startWait === undefined) {
      const stop = new AbortController();
      const late = this.#deps.clock.sleep(START_ANSWER_MS, stop.signal);
      const givenUp = new Promise<void>((resolve) =>
        stop.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      const over = late.then(() => void (wait.over = true));
      const wait = { stop, over: false, late: Promise.race([over, givenUp]) };
      this.#startWait = wait;
    }
    return this.#startWait.late;
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#state.status === "closed") throw new Error("the session is closed");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const turn: Turn = {
      id: input.turnId,
      messages: [],
      outstanding: [],
      untaken: new Untaken(),
      leftQueued: undefined,
      queued: false,
      begun: false,
      tryingAgain: false,
      stopping: false,
      choosing: false,
      answered: false,
      ending: new Set(),
      late: false,
      used: NO_TOKENS,
      ended,
      end,
    };
    this.#turn = turn;
    this.#limitBefore = this.#limit ?? this.#limitBefore;
    this.#limit = undefined;
    this.#translator.lastError = undefined;
    this.#emit({ type: "turn_started", turnId: turn.id });
    if (this.#early !== undefined) {
      const failure = await this.#early;
      return this.#turn === turn ? this.#over(failure) : undefined;
    }
    if (asksBeforeChanges(this.#input) || asksForAll(this.#input)) {
      turn.choosing = true;
      const refused = await this.#fitFolder(turn, input);
      turn.choosing = false;
      if (this.#turn !== turn) return;
      if (turn.stopping || this.#early !== undefined) return turn.ended;
      if (refused !== undefined) return this.#folderChanged(turn, refused);
    }
    if (input.choice !== undefined) {
      turn.choosing = true;
      const changed = await this.#change(input.choice, turn);
      turn.choosing = false;
      // Stopped, closed or ended by the program's end meanwhile.
      if (this.#turn !== turn) return;
      // Its prompt never goes: this returns once the turn has ended, as for one stopped at once.
      if (turn.stopping || this.#early !== undefined) return turn.ended;
      if (changed === "refused") {
        // Claude Code would not take it; its words are not passed on.
        return this.#endTurn(turn, { outcome: "failed", failure: { kind: "model_refused" } });
      }
      if (changed === "late") {
        const step = "a change of model";
        const message = "Claude Code did not take the change of model in time.";
        return this.#endTurn(turn, {
          outcome: "failed",
          failure: { kind: "no_answer", step, message },
        });
      }
    }
    // Read after any change it waited on.
    if (!this.#maySend(turn)) return;
    const message = this.#message(forConversation(input, this.#resumed));
    if (this.#resumed && input.history !== undefined) turn.given = { uuid: message.uuid!, input };
    this.#push(turn, message);
  }

  /** Whether Claude Code says `/name` runs one of its own commands (see `#offered`). */
  async #isProgramsOwn(name: string, turn: Turn): Promise<boolean> {
    if (!KEPT_OWN_COMMANDS.claude!.includes(name)) return false;
    const late = this.#deps.clock.sleep(CHANGE_DEADLINE_MS);
    await Promise.race([this.#initialized, this.#queryEnded, turn.ended, late]);
    const { rows, names, skills } = this.#offers;
    const named = (rows ?? []).filter((row) => row?.name === name);
    const own =
      named.length > 0 ? named : (rows ?? []).filter((row) => row?.aliases?.includes(name));
    // Of two rows with one name, Claude Code runs the one it marks.
    if (rows?.some((row) => row?.builtin === true)) return own.some((row) => row.builtin === true);
    return (own.length === 1 || names?.includes(name) === true) && !skills.includes(name);
  }

  /** What `looked` says, or `late` when it takes too long. */
  #inTime<T>(looked: Promise<T>, late: T): Promise<T> {
    return Promise.race([looked, this.#deps.clock.sleep(LOOK_MS).then(() => late)]);
  }

  /**
   * Looks at the bot's folder for a turn that begins, and starts the program again in the same
   * conversation when it is to be started otherwise now. Gives why the bot can't work, if it can't.
   */
  async #fitFolder(turn: Turn, input: TurnInput): Promise<TurnFailure | undefined> {
    let starts = true;
    let held = true;
    if (asksBeforeChanges(this.#input)) {
      const name = input.command === true ? /^\s*\/(\S+)/u.exec(input.text)?.[1] : undefined;
      starts =
        name === undefined ||
        (await this.#isProgramsOwn(name, turn)) ||
        (await this.#asks.startsWith(name));
      held = await this.#asks.held(this.#input.cwd);
    }
    const again = await this.#lookAgain();
    if (typeof again === "object") return again;
    if (this.#turn !== turn || turn.stopping) return undefined;
    if (again) this.#startAgain(turn);
    else if (!starts) return UPDATE_TO_ASK;
    else if (!held) return this.#cantHold();
    if (this.#turn === turn) this.#saySetup();
    return undefined;
  }

  /** Whether the program is to be started again for what the folder sets up now, or why it can't. */
  async #lookAgain(): Promise<boolean | TurnFailure> {
    if (!this.#holdsFolder()) return false;
    try {
      this.#setup = (await this.#deps.heldFolder?.()) ?? NOTHING_SET;
    } catch (error) {
      return error instanceof FolderSettingsError
        ? { kind: "other", message: error.message }
        : FOLDER_CHANGED;
    }
    if (startsAlike(this.#setup, this.#started)) return false;
    return asksEveryTimeOn(await this.#readVersion()) || (await this.#cantHold());
  }

  /** Why the program can't go on in the bot's folder. */
  async #cantHold(): Promise<TurnFailure> {
    return (await this.#needsNewer(this.#input.cwd)) ? UPDATE_FOR_WORKTREE : FOLDER_CHANGED;
  }

  /** Whether a call in `cwd` runs in a git worktree, on a program known to be too old for that. */
  async #needsNewer(cwd: string): Promise<boolean> {
    const { cwd: folder, env } = this.#input;
    const looked = inWorktree(folder, env, cwd).catch(() => false);
    if (!(await this.#inTime(looked, false))) return false;
    const version = await this.#deps.readVersion();
    return goodFor(version) !== undefined && !worktreesOn(version);
  }

  /** Whether the program that runs is new enough to work in a git worktree. */
  async #worktrees(): Promise<boolean> {
    return worktreesOn(this.#version?.said ?? (await this.#deps.readVersion()));
  }

  /** Asks the program its version, right before a start that goes by it. */
  async #readVersion(): Promise<string | undefined> {
    this.#version = { said: await this.#deps.readVersion() };
    return this.#version.said;
  }

  /** Whether what the bot's folder sets up is looked at, and only the person's answers count. */
  #holdsFolder(): boolean {
    return this.#asks.strict || asksForAll(this.#input);
  }

  /** Whether the running program has nothing of the bot's folder that can't be held to an answer. */
  async #fitsFolder(): Promise<boolean | "late"> {
    try {
      const { without } = (await this.#deps.heldFolder?.()) ?? NOTHING_SET;
      return without.every((source) => this.#started.without.includes(source));
    } catch (error) {
      return error instanceof FolderSettingsError && error.refusal === "unchecked" && "late";
    }
  }

  /** Says once what the folder's settings mean for the bot: the one thing that matters most. */
  #saySetup() {
    if (asksForAll(this.#input)) return;
    const { missing, skillsOut: skills, servers } = this.#setup;
    const mark = [...(missing ?? []), ...(skills ? [`${skills}-skills`] : [])].join() || "none";
    const notice: NoticeEvent["notice"] | undefined =
      missing !== undefined
        ? { kind: "folder_settings_off", helpers: false, mark, missing, ...(skills && { skills }) }
        : this.#asks.strict && servers.length > 0
          ? { kind: "folder_tools_off" }
          : this.#asks.folderAsks
            ? { kind: "folder_asks_each" }
            : undefined;
    const said = JSON.stringify(notice);
    if (notice === undefined || said === this.#setupSaid) return;
    this.#setupSaid = said;
    this.#emit({ type: "notice", notice });
  }

  /** Starts the program again for the folder as last looked at, in the same conversation. */
  #startAgain(turn: Turn) {
    const query = this.#query;
    const conversation = this.#state.agentSessionId;
    this.#query = null;
    this.#prompts.end();
    query?.close();
    this.#resuming = conversation !== undefined;
    this.#resumed = conversation !== undefined;
    this.#fits = false;
    if (asksBeforeChanges(this.#input)) this.#asks.startedStrict();
    try {
      this.#start(conversation);
    } catch {
      return this.#finish();
    }
    // What was steered in meanwhile.
    turn.queued = false;
    turn.outstanding = [];
    for (const message of turn.messages.splice(0)) this.#push(turn, message);
  }

  /** Has only the person's answers count in the program, running or not yet; whether that holds. */
  async #hold(): Promise<boolean | "late"> {
    if (!asksEveryTimeOn(await this.#deps.readVersion())) return false;
    const taken = this.#query?.applyFlagSettings({ disableAllHooks: true }).then(
      () => true,
      () => false,
    );
    // First that, whatever the look says. Without a program yet, it is started so (`queryOptions`).
    const held = taken === undefined || (await this.#inTime(taken, false));
    const fits = await this.#fitsFolder();
    return fits === true ? held : fits;
  }

  /**
   * Whether a hook set up in Claude Code may answer what it asks here. Asked for each call, as a
   * setting can change while the program runs. Yes when it doesn't say, or not in time.
   */
  async #answeredElsewhere(): Promise<boolean> {
    // None of them runs there (`queryOptions`).
    if (connectedAsks(this.#input).length > 0) return false;
    const hooks = await this.#hooksThere();
    return hooks?.some((hook) => hook?.event === "PermissionRequest") ?? true;
  }

  /** The hooks set up in the program; undefined when it doesn't list them in time. */
  async #hooksThere() {
    const listing = this.#query?.getHooksListing?.().catch(() => undefined);
    const hooks = listing && (await this.#inTime(listing, undefined))?.hooks;
    return Array.isArray(hooks) ? hooks : undefined;
  }

  /**
   * How long a call waits for the hooks set up in the program: until each has ended, unless one of
   * them may run in the background, which may never end and which the program doesn't wait for.
   */
  async #waitedForTheirs(): Promise<void> {
    const hooks = await this.#hooksThere();
    const passing = (hook: NonNullable<typeof hooks>[number]) =>
      hook?.event === "PreToolUse" && hook.runsInBackground === true;
    if (hooks !== undefined && !hooks.some(passing)) return new Promise(() => {});
    await this.#deps.clock.sleep(THEIR_HOOKS_WAIT_MS);
  }

  /** Whether one of `programs` may start another for a look. Yes when that isn't known in time. */
  async #startsAnother(programs: ReadonlySet<string>, cwd: string): Promise<boolean> {
    if (!programs.has("git") && !programs.has("rg")) return false;
    // A command has what Claude Code's settings add to the environment, as they are now.
    const asked = this.#query?.getSettings?.().catch(() => undefined);
    const settings = asked && (await this.#inTime(asked, undefined));
    if (settings?.effective === undefined) return true;
    const env = Object.fromEntries(
      [this.#input.env, settings.effective.env ?? {}]
        .flatMap((each) => Object.entries(each))
        .filter(([name]) => isLookName(name)),
    );
    return this.#inTime(mayStartAnother(programs, env, cwd), true);
  }

  /**
   * Whether every call of a bot that asks which now gave its result had been let through here. The
   * run ends at the first that hadn't, with whatever else the program does, and says so.
   */
  #checked(message: SDKMessage): boolean {
    if (this.#input.permissionMode !== "ask" || this.#input.answersOnly === true) return true;
    if (message.type === "assistant") {
      for (const block of message.message.content)
        if (block.type === "tool_use") this.#called.add(block.id);
      return true;
    }
    if (message.type !== "user" || !Array.isArray(message.message.content)) return true;
    return message.message.content.every(
      (block) =>
        block.type !== "tool_result" ||
        this.#gaveResult(block.tool_use_id) ||
        !this.#called.delete(block.tool_use_id) ||
        // Refused, called off or failed: what didn't run has no answer to wait for.
        !(this.#asks.ranUnasked(block.tool_use_id) && block.is_error !== true),
    );
  }

  #gaveResult(toolUseId: string): void {
    this.#theirs.ended(
      toolUseId,
      [...this.#called].some((id) => id !== toolUseId),
    );
  }

  /** Ends the turn and the program: the next turn opens one for the bot's folder as it is then. */
  #folderChanged(turn: Turn | null, failure = FOLDER_CHANGED) {
    this.#stopRun(turn, failure);
  }

  #stopRun(turn: Turn | null, failure: TurnFailure) {
    if (turn) this.#endTurn(turn, { outcome: "failed", failure });
    void this.close();
  }

  /**
   * The change `choice` asks for, within `CHANGE_DEADLINE_MS`. A rejection is Claude Code's refusal
   * only while its program goes on: one that ends meanwhile ends the turn as its end does. A turn
   * stopped or closed meanwhile is not waited for.
   */
  async #change(choice: TurnChoice, turn: Turn): Promise<"done" | "refused" | "late" | "ended"> {
    const { clock } = this.#deps;
    const ended = Promise.race([this.#queryEnded, turn.ended]).then(() => "ended" as const);
    const late = clock.sleep(CHANGE_DEADLINE_MS).then(() => "late" as const);
    try {
      return await Promise.race([this.#choose(choice).then(() => "done" as const), late, ended]);
    } catch {
      const settled = clock.sleep(REFUSAL_SETTLE_MS).then(() => "refused" as const);
      return Promise.race([ended, settled]);
    }
  }

  /**
   * Tells the live session what differs in `choice`: the model by `setModel`, the effort and the
   * speed by the flag-tier settings. An effort left out keeps the one in force.
   */
  async #choose(choice: TurnChoice) {
    const query = this.#query;
    const now = this.#inForce;
    if (query === null) return;
    if (choice.model !== now.model) {
      await query.setModel(choice.model);
      const { model: _model, ...rest } = this.#inForce;
      this.#inForce = choice.model === undefined ? rest : { ...rest, model: choice.model };
    }
    const effort = choice.effort !== undefined && choice.effort !== now.effort;
    const fast = choice.fast !== now.fast;
    if (!effort && !fast) return;
    await query.applyFlagSettings({
      ...(effort ? { effortLevel: choice.effort as EffortLevel } : {}),
      ...(fast ? { fastMode: choice.fast } : {}),
    });
    this.#inForce = {
      ...this.#inForce,
      ...(effort ? { effort: choice.effort } : {}),
      fast: choice.fast,
    };
  }

  async steerTurn(input: SteerInput): Promise<void> {
    const turn = this.#turn;
    if (!turn) throw new Error("no turn is running");
    // Its program has ended, and the turn only waits to hear why: nothing would take this.
    if (this.#early !== undefined) throw new Error("Claude Code has ended");
    // Sent now, it could run after the Stop.
    if (turn.stopping) throw new Error("the turn is being stopped");
    this.#input.beforeActing?.();
    const message = { ...this.#message(input), priority: "next" as const };
    const taken = turn.untaken.wait(message.uuid!, input.taken);
    this.#push(turn, message);
    input.written?.();
    return taken;
  }

  /**
   * Resolves once the turn has ended. A stop asked before Claude Code has taken the turn's prompt
   * waits until it has, then is sent. Every task Claude Code runs is asked to end with it, but a
   * shell command an earlier turn started; the turn ends once Claude Code says each has ended, or
   * once the program is ended for not saying so within `STOP_TASKS_WAIT_MS` of the Stop.
   */
  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.stopping) {
      turn.stopping = true;
      // Counted from the Stop: what is still not said ended then goes with the program.
      void this.#deps.clock.sleep(STOP_TASKS_WAIT_MS).then(() => {
        turn.late = true;
        this.#settle(turn);
      });
      for (const [id, task] of this.#tasks) {
        if (task.command && task.startedIn !== null && task.startedIn !== turn.id) continue;
        this.#endTask(turn, id);
      }
      // Nothing reached Claude Code yet: it has nothing to answer for the turn.
      if (turn.choosing || this.#early !== undefined) {
        turn.answered = true;
        this.#settle(turn);
      } else if (turn.begun) this.#interrupt();
    }
    await turn.ended;
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    this.#asks.answer(input.requestId, input.answer);
  }

  async readLimits(): Promise<AgentLimits | undefined> {
    const query = this.#query;
    if (query === null) return undefined;
    return this.#secrets.value(await readClaudeLimits(query, this.#deps.clock));
  }

  async close(): Promise<void> {
    if (this.#state.status === "closed") return;
    if (this.#turn) this.#endTurn(this.#turn, { outcome: "stopped" });
    const query = this.#query;
    this.#query = null;
    this.#prompts.end();
    query?.close();
    this.#emit({ type: "session", status: "closed" });
  }

  #start(resumeSessionId: string | undefined) {
    this.#input.beforeActing?.();
    const { resumeSessionId: _stored, model: _model, effort: _effort, ...fresh } = this.#input;
    const chosen = { ...fresh, ...this.#inForce };
    const input = resumeSessionId === undefined ? chosen : { ...chosen, resumeSessionId };
    const stderr = (data: string) => {
      this.#stderr = (this.#stderr + data).slice(-STDERR_TAIL);
    };
    const callbacks: QueryCallbacks = {
      canUseTool: async (toolName, toolInput, options) => {
        // What still asks once the turn is being stopped is declined, with no card.
        const turnId = this.#turnOf(options.agentID);
        const within = this.#within(options.agentID);
        const answer = await this.#asks.decide(turnId, toolName, toolInput, options, within);
        if (answer.behavior === "deny") return answer;
        // A helper can have ended while its card waited.
        if (refusalNow(input) !== undefined || this.#turnOf(options.agentID) !== turnId) {
          return {
            behavior: "deny",
            message: "The session can no longer act.",
            toolUseID: options.toolUseID,
          };
        }
        const tickets = (this.#deps.engineTickets ?? CLAUDE_ENGINE_TICKETS) && input.toolServer;
        return tickets
          ? allowedWithTicket(tickets, turnId, toolName, options.toolUseID, answer, within)
          : answer;
      },
      beforeTool: async (hookInput, _id, { signal }) => {
        const turnId = this.#turnOf(hookInput.agent_id);
        const within = this.#within(hookInput.agent_id);
        if (hookInput.hook_event_name === "PreToolUse") this.#theirs.starts(hookInput.tool_use_id);
        const answer = await this.#asks.beforeTool(
          input.ownFolderOnly === true ? turnId : (this.#turn?.id ?? null),
          hookInput,
          { turnId, within, signal },
        );
        if (this.#asks.needsNewer) this.#stopRun(this.#turn, UPDATE_FOR_WORKTREE);
        return answer;
      },
      beforeAsking: async (hookInput) => this.#asks.beforeAsking(hookInput),
      // The bot's folder is looked at before the next call, as a call can have changed it.
      ...(asksBeforeChanges(input) && {
        afterTool: async (hookInput: HookInput) => {
          if ("tool_use_id" in hookInput && hookInput.tool_use_id !== undefined)
            this.#gaveResult(hookInput.tool_use_id);
          if (this.#asks.ranOther(hookInput)) this.#stopRun(this.#turn, NOT_CHECKED);
          await this.#asks.held(hookInput.cwd).catch(() => {});
          return {};
        },
      }),
      ...((this.#deps.engineTickets ?? CLAUDE_ENGINE_TICKETS) && input.toolServer?.ticket
        ? {
            ticketTool: async (hookInput: HookInput) =>
              ticketHookOutput(
                input.toolServer,
                this.#turn?.id ?? null,
                hookInput,
                this.#within(hookInput.agent_id),
              ),
          }
        : {}),
      stderr,
    };
    const { executable } = this.#deps;
    const strict = this.#holdsFolder() ? this.#setup : undefined;
    this.#started = strict ?? NOTHING_SET;
    const options =
      input.answersOnly === true
        ? limitedQueryOptions(input, executable, stderr)
        : queryOptions(input, executable, callbacks, strict, skillCommandsOn(this.#version?.said));
    this.#limit = undefined;
    this.#limitBefore = undefined;
    this.#prompts = new AsyncQueue<SDKUserMessage>();
    this.#translator = new Translator(this.#secrets, engineServer(input)?.name, (id) =>
      this.#asks.blocked(id),
    );
    this.#answering = null;
    this.#stderr = "";
    this.#heard = false;
    this.#early = undefined;
    this.#startWait?.stop.abort();
    this.#startWait = undefined;
    // What a program runs ends with it; a new one says what it runs from its start.
    this.#tasks.clear();
    this.#theirs.clear();
    this.#taskNotices = 0;
    const waits = input.beforeActing !== undefined || input.answersOnly === true;
    const prompt = waits ? this.#deliver(this.#prompts) : this.#prompts;
    const query = this.#deps.run({ prompt, options });
    this.#query = query;
    this.#offers = { rows: null, changed: false, names: null, skills: [], terminal: [] };
    this.#queryEnded = this.#read(query);
    // The SDK keeps the answer to the start request it already sent: nothing more is asked.
    this.#answered = query.initializationResult === undefined;
    this.#initialized = query.initializationResult?.().then(
      (result) => {
        if (this.#query !== query) return;
        this.#answered = true;
        this.#startWait?.stop.abort();
        this.#address = result?.account?.email?.trim() || undefined;
        if (this.#offers.changed) return;
        if (!Array.isArray(result?.commands)) return;
        this.#offers.rows = result.commands;
        this.#offered();
      },
      () => {
        if (waits && this.#query === query) {
          query.close();
          this.#ended();
        }
      },
    );
  }

  /**
   * The turn a call belongs to, the bot's own or by its `agent_id` a helper's; null once that turn
   * is stopped or over. Claude Code names a helper as the task it runs it as.
   */
  #turnOf(helper: string | undefined): string | null {
    const past = helper !== undefined && this.#pastHelpers.has(helper);
    return this.#turn?.stopping === false && !past ? this.#turn.id : null;
  }

  /**
   * The call shown that waits for `helper`: the one that started it, or, as Claude Code shows none
   * of the calls a helper's helper makes, the nearest one out from it. None for a helper in the
   * background, which no call waits for.
   */
  #within(helper: string | undefined): string | undefined {
    for (let id = helper; id !== undefined;) {
      const task = this.#tasks.get(id);
      if (task === undefined || task.background) return undefined;
      if (task.call !== undefined && this.#translator.underWay(task.call)) return task.call;
      id = task.helper;
    }
    return undefined;
  }

  // The SDK can take messages before it finishes starting and send them later without asking us.
  async *#deliver(prompts: AsyncQueue<SDKUserMessage>) {
    for await (const message of prompts) {
      await this.#initialized;
      if (this.#prompts !== prompts || !this.#query) return;
      if (!this.#turn?.outstanding.includes(message.uuid!)) continue;
      if (!this.#maySend(this.#turn)) return;
      yield message;
    }
  }

  #maySend(turn: Turn): boolean {
    const refused = refusalNow(this.#input);
    if (refused === undefined) return true;
    this.#endTurn(turn, { outcome: "failed", failure: { kind: "other", message: refused } });
    void this.close();
    return false;
  }

  async #read(query: QueryLike) {
    try {
      for await (const message of query) {
        if (this.#query !== query) return;
        this.#heard = true;
        this.#handle(message);
      }
    } catch {
      // The SDK's error carries standard error's tail, which is never passed on.
    }
    if (this.#query === query) this.#ended();
  }

  #handle(given: SDKMessage) {
    const message = this.#input.answersOnly === true ? this.#withoutAddress(given) : given;
    const stamp = stampOf(message);
    if (stamp.length > 0) this.#answering = this.#owner(stamp);
    const turn = this.#turn;
    this.#saysTaken ||= saysTaken(message);
    for (const uuid of stamp) turn?.untaken.took(uuid);
    if (turn && !turn.begun && this.#queued(turn, message)) turn.queued = true;
    if (turn && !turn.begun && this.#took(turn, message)) {
      turn.begun = true;
      turn.queued = false;
      this.#taskNotices = 0;
      if (turn.stopping) this.#interrupt();
    }
    if (this.#withholds(message, stamp)) return;
    this.#theirs.took(message);
    if (!this.#checked(message)) return this.#stopRun(this.#turn, NOT_CHECKED);
    if (message.type === "system" && message.subtype === "init") {
      this.#resuming = false;
      const servers = toolServersOf(message.mcp_servers);
      if (this.#holdsFolder() && this.#folderServerOn(servers)) return this.#folderChanged(turn);
      const server = servers.find((entry) => entry.name === TOOL_SERVER_NAME);
      if (server?.status === "failed") {
        this.#deps.log(`Claude Code could not reach tool server "${TOOL_SERVER_NAME}"`);
      }
      if (message.session_id !== this.#state.agentSessionId) {
        // Its fast mode's state as its tier. Not its model: this frame names the model it was
        // asked for before trying it, and the session's model is said by its first reply.
        const { fast_mode_state: tier } = message as { fast_mode_state?: unknown };
        this.#emit({
          type: "session",
          status: "ready",
          agentSessionId: message.session_id,
          ...(typeof tier === "string" && tier !== "" ? { tier } : {}),
        });
      }
      this.#toolServers(message.session_id, servers);
      this.#tools(message.tools, servers);
      const listed = (value: unknown) => (Array.isArray(value) ? (value as string[]) : null);
      this.#offers.names = listed(message.slash_commands);
      this.#offers.skills = listed(message.skills) ?? [];
      this.#offers.terminal = listed(message.terminal_slash_commands) ?? [];
      this.#offered();
      return;
    }
    if (message.type === "system" && message.subtype === "commands_changed") {
      this.#offers.rows = Array.isArray(message.commands) ? message.commands : [];
      this.#offers.changed = true;
      this.#offered();
      return;
    }
    if (message.type === "system" && message.subtype === "compact_boundary") {
      const agentSessionId = message.session_id;
      this.#emit({ type: "session", status: "ready", agentSessionId, compacted: true });
      return;
    }
    if (message.type === "system" && this.#tracked(message)) return;
    const answers = this.#answering !== "ended" && !turn?.queued ? turn : null;
    if (message.type === "system" && message.subtype === "api_retry") {
      const trying = tryingAgain(message);
      if (!answers?.begun || answers.stopping || trying === undefined) return;
      // It doesn't say whose request it was. While the turn waits for a call of its own it asks its
      // model nothing: the request is a helper's.
      if (this.#translator.ownCallRuns(answers.id)) return;
      answers.tryingAgain = true;
      this.#emit({ type: "trying_again", turnId: answers.id, trying });
      return;
    }
    if (
      answers?.tryingAgain &&
      (message.type === "stream_event" || message.type === "assistant") &&
      message.parent_tool_use_id === null
    ) {
      answers.tryingAgain = false;
      this.#emit({ type: "trying_again", turnId: answers.id, trying: null });
    }
    if (message.type === "rate_limit_event") {
      this.#limit = message.rate_limit_info;
      this.#learnLimits(message.rate_limit_info);
      return;
    }
    if (message.type === "result") return this.#result(message, stamp);
    if (answers) {
      const turn = answers;
      if (message.type === "assistant") this.#answeredBy(message, turn);
      if (message.type === "system" && message.subtype === "model_refusal_fallback") {
        // The turn goes on with another model, which its next reply names, unless that one came
        // before this notice. A helper's own change is not the turn's.
        const { model, replaces } = turn;
        const named =
          model === message.fallback_model || (replaces && model !== message.original_model);
        if (message.scope !== "local" && !named) this.#turnModel(turn, undefined);
      }
      for (const event of this.#translator.events(message, turn.id)) this.#emit(event);
    }
  }

  /**
   * The message with the account's address left out. Claude Code tells the model that address in
   * every session and has no switch for it, and an answer of a limited one goes where others can
   * read it. One the bot was given anyway, in its instructions or the turn's words, stays. Not
   * every sign-in says its address: without it, every address the bot wasn't given is left out.
   */
  #withoutAddress(message: SDKMessage): SDKMessage {
    const said = JSON.stringify(message);
    if (!said.includes("@")) return message;
    const given = JSON.stringify([this.#input.instructions, this.#turn?.messages]).toLowerCase();
    const own = this.#address?.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
    const address = own === undefined ? ADDRESS : new RegExp(own, "giu");
    return JSON.parse(said, (_key, value: unknown) =>
      typeof value === "string"
        ? value.replaceAll(address, (each) =>
            given.includes(each.toLowerCase()) ? each : ADDRESS_LEFT_OUT,
          )
        : value,
    ) as SDKMessage;
  }

  /**
   * Of a limited session, takes the first frame itself: nothing in it is the bot's to show or the
   * engine's to resume. When that frame says the program has something to act with, or an answer
   * comes before it, the turn ends with none and the program is ended. So it is in a session kept to
   * the bot's folder when that frame, of a later turn too, says it has a tool that isn't on its list
   * nor the engine's own; one that fits goes on to the engine.
   */
  #withholds(message: SDKMessage, stamp: readonly string[]): boolean {
    const limited = this.#input.answersOnly === true;
    if (!limited && this.#input.ownFolderOnly !== true) return false;
    if (message.type === "system" && message.subtype === "init") {
      this.#fits = limited
        ? startedLimited(message, this.#offers.rows ?? [])
        : startedKept(message, engineServer(this.#input)?.name);
      if (this.#fits) return limited;
    } else {
      const ignored =
        message.type === "result" && this.#unrelatedResult(this.#turn, message, stamp) !== false;
      const answers =
        message.type === "assistant" ||
        message.type === "stream_event" ||
        (message.type === "result" && !message.is_error && !ignored);
      if (this.#fits || !answers) return false;
    }
    if (this.#turn) {
      const failure = limited
        ? ({ kind: "other", notLimited: true } as const)
        : ({ kind: "other", notKept: true } as const);
      this.#endTurn(this.#turn, { outcome: "failed", failure });
    }
    void this.close();
    return true;
  }

  /**
   * Reports what Claude Code offers, from its first frame on, when it differs from the last
   * report: its full rows (from the start request's answer, then from each change) or, until it
   * has given them, the names that frame lists. A name the frame lists among its skills is a
   * skill; one it says only works in its own terminal is left out. A row marked `builtin` is
   * Claude Code's own, a skill too; a row without it is the person's, the bot's, a plugin's or a
   * tool server's, but only when some row in the list is marked: a list that marks none (names
   * alone, or a Claude Code that does not mark) counts every command in it, though no skill and
   * no plugin's `plugin:name`, as Claude Code's own. Of its own, only the names
   * `KEPT_OWN_COMMANDS` gives are kept.
   */
  #offered() {
    const { rows, names } = this.#offers;
    if (names === null) return;
    const skills = new Set(this.#offers.skills);
    const terminal = new Set(this.#offers.terminal);
    const given: readonly Pick<
      SlashCommand,
      "name" | "description" | "argumentHint" | "builtin"
    >[] = rows ?? names.map((name) => ({ name, description: "", argumentHint: "" }));
    const marked = given.some((row) => row?.builtin === true);
    const entries: OfferedCommand[] = given.flatMap((row) =>
      typeof row !== "object" || row === null || terminal.has(row.name)
        ? []
        : [
            {
              // Of a skill of the folder's the name it has there, however it was given.
              name: this.#nameThere(row.name),
              kind: skills.has(row.name) ? "skill" : "command",
              description: row.description,
              hint: row.argumentHint,
              builtin: marked
                ? row.builtin === true
                : !skills.has(row.name) && !row.name.includes(":"),
            },
          ],
    );
    const commands = agentCommands(entries, KEPT_OWN_COMMANDS.claude);
    const shown = JSON.stringify(commands);
    if (shown === this.#reported) return;
    this.#reported = shown;
    this.#emit({ type: "commands", commands });
  }

  /** `name`, without the plugin's before it for a skill of the folder's that was given as one. */
  #nameThere(name: string): string {
    const plugin = folderSkillName(name, this.#started.skills);
    return plugin === name ? name : name.slice(name.indexOf(":") + 1);
  }

  /** Whether a tool server the bot's folder brings started, where they stay off. */
  #folderServerOn(servers: readonly ToolServer[]): boolean {
    return servers.some(
      ({ name, status, source }) =>
        status !== "disabled" &&
        (source === undefined ? this.#setup.servers.includes(name) : source === "project"),
    );
  }

  /** Reports the tools the first frame lists and its tool servers, when they differ from the last report. */
  #tools(given: unknown, servers: readonly ToolServer[]) {
    // A frame that lists none says nothing of them.
    if (!Array.isArray(given)) return;
    const engine = engineServer(this.#input)?.name;
    const own = (name: string) => engine !== undefined && name.startsWith(`mcp__${engine}__`);
    const names = given.filter((name) => typeof name === "string");
    const tools = [
      ...new Set([
        ...names.filter((name) => !own(name)),
        // One with two underscores in its name would read as a tool of another server.
        ...servers
          .filter(({ name }) => name !== engine && ruleKind(`mcp__${name}`) === "server")
          .map(({ name }) => `mcp__${name}`),
      ]),
    ];
    const shown = JSON.stringify(tools);
    if (shown === this.#toolsReported) return;
    this.#toolsReported = shown;
    this.#emit({ type: "tools", tools });
  }

  /**
   * Says each tool server the first frame gives as `failed`, once per name in an agent session; not
   * one that needs a sign-in or is still starting. A resumed session says its own like any other:
   * the engine's record keeps a name from being said twice for one session. For a session given
   * the engine's tool server, says once an agent session that the server under its name is
   * connected: the engine knows whether that server is its own.
   */
  #toolServers(sessionId: string, servers: readonly ToolServer[]) {
    const engine = engineServer(this.#input)?.name;
    const up = servers.some(({ name, status }) => name === engine && status === "connected");
    if (up && !this.#engineToolsSaid.has(sessionId)) {
      this.#engineToolsSaid.add(sessionId);
      this.#emit({ type: "notice", notice: { kind: "engine_tools_ready" } });
    }
    const said = this.#failedServers.get(sessionId) ?? new Set<string>();
    this.#failedServers.set(sessionId, said);
    for (const { name, status } of servers) {
      if (status !== "failed" || name === "" || said.has(name)) continue;
      said.add(name);
      this.#emit({ type: "notice", notice: { kind: "tool_server_failed", name } });
    }
  }

  /**
   * Says the model that answered `turn`, each time another one does, and the session's model once,
   * from its first reply. Neither a subagent's reply nor a message Claude Code made itself names
   * one. A resumed session says its model again; the engine's record keeps one for a session.
   */
  #answeredBy(message: Extract<SDKMessage, { type: "assistant" }>, turn: Turn) {
    const { agentSessionId: id, status, tier } = this.#state;
    if (id === undefined || message.session_id !== id) return;
    if (message.parent_tool_use_id !== null) return;
    const model: unknown = message.message?.model;
    if (!isModelId(model) || model === OWN_MESSAGE_MODEL) return;
    if (!this.#modelSaid.has(id)) {
      this.#modelSaid.add(id);
      this.#emit({
        type: "session",
        status,
        agentSessionId: id,
        model,
        ...(tier === undefined ? {} : { tier }),
      });
    }
    // Only the first part of a reply may say it.
    turn.replaces =
      (message.supersedes?.length ?? 0) > 0 || (turn.replaces === true && turn.model === model);
    this.#turnModel(turn, model);
  }

  #turnModel(turn: Turn, model: string | undefined) {
    if (turn.model === model) return;
    turn.model = model;
    this.#emit({ type: "turn_settings", turnId: turn.id, ...(model !== undefined && { model }) });
  }

  /**
   * Reports the one window the event tells of, when it is new or a value in it changed. One with no
   * share used is no reading, and one of extra usage is not the plan's: neither is reported.
   */
  #learnLimits(info: SDKRateLimitInfo) {
    const window = limitWindow(info);
    if (window?.usedPercent === undefined || EXTRA_USAGE.includes(window.id)) return;
    const known = this.#windows.get(window.id);
    if (known !== undefined && JSON.stringify(known) === JSON.stringify(window)) return;
    this.#windows.set(window.id, window);
    this.#emit({ type: "limits", limits: { windows: [window] } });
  }

  /** The turn a stamp's uuids belong to; a stamp naming none of the running turn's is not its. */
  #owner(stamp: readonly string[]): Turn | "ended" {
    const turn = this.#turn;
    if (turn && stamp.some((uuid) => turn.outstanding.includes(uuid))) return turn;
    return "ended";
  }

  /** Whether Claude Code reports one of `turn`'s messages as queued before starting it. */
  #queued(turn: Turn, message: SDKMessage): boolean {
    const queued = queuedUuidOf(message);
    return queued !== undefined && turn.outstanding.includes(queued);
  }

  /**
   * Whether this frame shows Claude Code has taken the turn's prompt: a frame stamped with one of
   * its uuids, or, from a Claude Code that stamps nothing, the first reply from the model. A hook's
   * message or what is left of an earlier turn shows nothing.
   */
  #took(turn: Turn, message: SDKMessage): boolean {
    if (this.#answering === turn) return true;
    if (this.#answering !== null || turn.queued) return false;
    return message.type === "assistant" || message.type === "stream_event";
  }

  /**
   * Whether an unstamped result is not for `turn`: an empty zero-turn result from an earlier task
   * notice before `turn` began, a non-human origin result that folded no user message in, a success
   * result while `turn`'s prompt is still queued, or a success result before `turn` began while
   * user work is still queued (`queued_turn_count > 0`).
   */
  #unrelatedResult(
    turn: Turn | null,
    result: SDKResultMessage,
    stamp: readonly string[],
  ): "task_notice" | "other" | false {
    if (stamp.length > 0 || this.#answering === "ended") return false;
    if ((!turn || !turn.begun) && this.#taskNotices > 0 && isEmptyZeroTurnSuccess(result)) {
      return "task_notice";
    }
    if (
      result.origin !== undefined &&
      result.origin.kind !== "human" &&
      result.origin.kind !== "unclassified"
    ) {
      return "other";
    }
    if (!turn || result.subtype !== "success" || result.is_error) return false;
    if (!turn.begun && turn.queued) return "other";
    if (!turn.begun && hasQueuedTurns(result)) return "other";
    return false;
  }

  /**
   * A turn ends when the results have answered every message it sent. A result names the
   * messages it answers in `user_message_uuids` (by the SDK's types: every message the turn
   * consumed, a steer folded in between tool rounds included), but leaves them out on a zeroed or
   * failed-delivery result and from older Claude Codes. Such a result, with several messages
   * outstanding, is counted for one only when it is `error_during_execution`, the result of a
   * turn cut short, after which the next message runs as a turn of its own with its own result,
   * or when `queued_turn_count` says another user turn still waits. Any other kind ends the turn:
   * a steer folded into a turn gets no result of its own, and waiting for one would wait for ever.
   */
  #result(result: SDKResultMessage, stamp: readonly string[]) {
    if (this.#resuming && isNotFound(result)) {
      // Claude Code ends this query; `#ended` starts a fresh one.
      this.#missing = true;
      // With no turn yet it is over now: until its output ends it would still count as started.
      if (this.#turn === null) {
        this.#query?.close();
        this.#ended();
      }
      return;
    }
    const answering = this.#answering;
    const turn = this.#turn;
    const unrelated = this.#unrelatedResult(turn, result, stamp);
    if (unrelated !== false) {
      if (unrelated === "task_notice") this.#taskNotices -= 1;
      return;
    }
    this.#answering = null;
    if (!turn) return;
    // The result of a message of an ended turn, such as a steer that ran after a stop.
    if (stamp.length > 0 ? answering !== turn : answering === "ended") {
      if (stamp.length === 0 && this.#taskNotices > 0 && isEmptyZeroTurnSuccess(result)) {
        this.#taskNotices -= 1;
      }
      return;
    }
    this.#used(turn, result);
    if (turn.stopping) {
      // First what ends with the turn: past the wait, one of those still counted would end the program.
      this.#foregroundEnded();
      turn.answered = true;
      return this.#settle(turn);
    }
    const moreQueued = result.subtype === "success" && !result.is_error && hasQueuedTurns(result);
    if (stamp.length > 0) {
      turn.outstanding = turn.outstanding.filter((uuid) => !stamp.includes(uuid));
    } else if (
      (result.subtype === "error_during_execution" || moreQueued) &&
      turn.outstanding.length > 1
    ) {
      turn.outstanding.shift();
    } else if (moreQueued) {
      return;
    } else {
      turn.outstanding = [];
    }
    if (turn.outstanding.length > 0) return;
    if (result.subtype === "success" && !result.is_error) {
      return this.#endTurn(turn, { outcome: "finished" });
    }
    const failure = failureOf(result, this.#translator.lastError, this.#limit, this.#limitBefore);
    this.#endTurn(turn, { outcome: "failed", failure });
  }

  /** Says the conversation's running total, when the turn's result gives one. */
  #used(turn: Turn, result: SDKResultMessage) {
    turn.used = addTokens(turn.used, loopUsed(result));
    const count = conversationUsed(result);
    if (count === undefined) return;
    this.#emit({
      type: "usage",
      turnId: turn.id,
      of: "conversation",
      count,
      atLeast: turn.used,
      covers: "whole",
    });
  }

  /** The query ended: Claude Code's program is gone. */
  #ended() {
    this.#query = null;
    this.#startWait?.stop.abort();
    const turn = this.#turn;
    // A fresh conversation only while the program may still act: otherwise it ends as any end does.
    const missing = this.#missing || (this.#resuming && this.#stderr.includes(NOT_FOUND));
    if (missing && refusalNow(this.#input) === undefined) {
      this.#missing = false;
      this.#resuming = false;
      this.#resumed = false;
      this.#emit({ type: "session", status: "ready", conversationGone: true });
      this.#prompts.end();
      if (this.#state.status === "closed") return;
      const looks = asksBeforeChanges(this.#input) || asksForAll(this.#input);
      if (looks || startsByVersion(this.#input)) {
        const restarting = this.#lookThenStart(turn);
        this.#restarting = restarting;
        const over = () => {
          if (this.#restarting === restarting) this.#restarting = undefined;
        };
        void restarting.then(over, over);
      } else this.#startAnew(turn);
      return;
    }
    this.#finish();
  }

  /** Starts the program again, once what its start goes by is looked at: its folder, its version. */
  async #lookThenStart(turn: Turn | null) {
    if (turn) turn.choosing = true;
    const held = !asksBeforeChanges(this.#input) || (await this.#asks.held(this.#input.cwd));
    const again = await this.#lookAgain();
    // Asked already where the folder has it start otherwise.
    if (again === false && startsByVersion(this.#input)) await this.#readVersion();
    const unheld = again === false && !held ? await this.#cantHold() : undefined;
    if (turn) turn.choosing = false;
    if (this.#state.status === "closed") return;
    if (typeof again === "object") return this.#folderChanged(this.#turn, again);
    if (unheld !== undefined) return this.#folderChanged(this.#turn, unheld);
    if (again && asksBeforeChanges(this.#input)) this.#asks.startedStrict();
    this.#startAnew(this.#turn);
  }

  /** Starts the program on a conversation that begins, with the messages `turn` had sent. */
  #startAnew(turn: Turn | null) {
    try {
      this.#start(undefined);
    } catch {
      return this.#finish();
    }
    if (turn) {
      turn.begun = false;
      turn.queued = false;
      turn.outstanding = [];
      // The turn's own message, now with the conversation so far, which the new one holds none
      // of; still under its uuid, as it was never answered.
      const { given } = turn;
      turn.given = undefined;
      const messages = turn.messages
        .splice(0)
        .map((each) =>
          given !== undefined && each.uuid === given.uuid
            ? { ...this.#message(given.input), uuid: each.uuid }
            : each,
        );
      for (const message of messages) this.#push(turn, message);
    }
  }

  #finish() {
    this.#prompts.end();
    this.#tasks.clear();
    if (refusedOption(this.#stderr)) return this.#over({ kind: "model_refused" });
    // It may have said something of its own, as a hook does, and still not have started.
    const unsure = this.#turn !== null && !this.#turn.begun && !this.#answered;
    if (this.#heard || this.#turn?.stopping || refusalNow(this.#input) !== undefined)
      return this.#over({ kind: "process_ended", ...(unsure && { unsure }) });
    // Nothing reached the model. An old one ends so, and only then is a version asked that the start
    // didn't go by.
    const ended = (version: string | undefined): TurnFailure => ({
      kind: "process_ended",
      ...(goodFor(version) === "nothing" ? { tooOld: true } : unsure && { unsure }),
    });
    if (this.#version !== undefined) return this.#over(ended(this.#version.said));
    const early = this.#deps.readVersion().then(ended);
    this.#early = early;
    this.#earlyKnown = false;
    void early.then((failure) => {
      if (this.#early === early) this.#earlyKnown = true;
      // Too old with no turn yet: the next one says so.
      const waits = this.#turn === null && "tooOld" in failure;
      if (this.#early === early && !waits) this.#over(failure);
    });
  }

  /**
   * Ends the turn with `failure`, and the session, which says why when no turn goes on: all the
   * program said is read.
   */
  #over(failure: TurnFailure) {
    const turn = this.#turn;
    const ending: Ending = turn?.stopping ? { outcome: "stopped" } : { outcome: "failed", failure };
    if (turn) this.#endTurn(turn, ending, true);
    const isKnown = failure.kind !== "process_ended" || failure.tooOld === true;
    this.#emit({
      ...{ type: "session", status: "closed" },
      ...(turn === null && isKnown && { failure }),
    });
  }

  /**
   * The note first, then any file that is not sent as a picture named in a marked line, then the
   * tasks the person linked in another marked line, then the person's words (a command's words
   * first, those lines after); each picture ahead of them all, as a picture. Words that start with
   * "/" but are not one of the commands kept are sent with `client_composed`, which Claude Code
   * delivers as written, with no command run (nor an `@path` expanded) for that message.
   */
  #message(input: SteerInput & Pick<TurnInput, "context" | "history" | "command">): SDKUserMessage {
    const pictures: PictureBlock[] = [];
    const pictureFiles: TurnFile[] = [];
    const others: TurnFile[] = [];
    for (const file of input.files ?? []) {
      const picture = pictureOf(file);
      if (picture === undefined) others.push(file);
      else {
        pictures.push(picture);
        pictureFiles.push(file);
      }
    }
    const limited = this.#input.answersOnly === true;
    const text = turnText(
      { ...input, text: withPictureNames(input.text, pictureFiles, input.command) },
      others,
      limited ? withUnseenFiles : withFiles,
    );
    const content: SDKUserMessage["message"]["content"] =
      pictures.length === 0 ? text : [...pictures, { type: "text", text }];
    const uuid = this.#deps.newUuid() as NonNullable<SDKUserMessage["uuid"]>;
    const plain = input.command !== true && /^\s*\//u.test(text);
    return {
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      uuid,
      ...(plain ? { client_composed: true as const } : {}),
    };
  }

  #push(turn: Turn, message: SDKUserMessage) {
    turn.messages.push(message);
    turn.outstanding.push(message.uuid!);
    this.#prompts.push(message);
  }

  /**
   * Stops the running turn and cancels what is queued behind it, so a steer sent before the stop
   * never runs after it. A Claude Code that cannot cancel with the stop lists what survives in its
   * receipt; this session's survivors are then cancelled one by one, and whatever still runs
   * answers a message of an ended turn, so its output is dropped. The stop waits until the SDK has
   * taken every message pushed, so a steer sent just before it reaches Claude Code ahead of it.
   */
  #interrupt() {
    const query = this.#query;
    if (!query) return;
    void this.#prompts.handled().then(() => {
      if (this.#query === query) this.#stop(query);
    });
  }

  #stop(query: QueryLike) {
    const turn = this.#turn;
    const survivors = (receipt: SDKControlInterruptResponse | undefined) => {
      const left = receipt?.still_queued;
      if (turn && left) turn.leftQueued = new Set(left);
      for (const uuid of left ?? []) {
        if (!this.#sent(uuid)) continue;
        const cancelled = query.cancelAsyncMessage?.(uuid).catch(() => false);
        void cancelled?.then((gone) => gone && turn?.leftQueued?.delete(uuid));
      }
    };
    query.interrupt({ cancelQueued: true }).then(survivors, () => {});
  }

  /**
   * Keeps what Claude Code says of the tasks it runs; true for a frame that says only that. A task
   * started while a turn stops is asked to end at once.
   */
  #tracked(message: Extract<SDKMessage, { type: "system" }>): boolean {
    const turn = this.#turn;
    switch (message.subtype) {
      case "task_started": {
        const { task_id: id, task_type: type, is_backgrounded: background } = message;
        const known = this.#tasks.get(id);
        this.#tasks.set(id, {
          command: type === undefined ? known?.command === true : type === "local_bash",
          startedIn: turn?.id ?? null,
          background: background === true || known?.background === true,
          call: message.tool_use_id,
          helper: message.parent_task_id,
        });
        if (turn?.stopping) this.#endTask(turn, id);
        if (turn === null) this.#endHelpers();
        return true;
      }
      case "task_updated": {
        const { status, is_backgrounded: background } = message.patch;
        if (status === "completed" || status === "failed" || status === "killed") {
          this.#taskEnded(message.task_id);
          return true;
        }
        const known = this.#tasks.get(message.task_id);
        if (known !== undefined && background !== undefined) known.background = background;
        return true;
      }
      case "task_notification":
        if (turn === null || !turn.begun) this.#taskNotices += 1;
        this.#taskEnded(message.task_id);
        return true;
      case "background_tasks_changed": {
        // The whole set of what runs in the background: one left out has ended; one never seen
        // starting is not known to be an earlier turn's.
        const listed = new Map(message.tasks.map((task) => [task.task_id, task]));
        for (const [id, task] of this.#tasks) {
          if (task.background && !listed.has(id)) this.#taskEnded(id);
        }
        for (const [id, task] of listed) {
          const known = this.#tasks.get(id);
          if (known !== undefined) {
            known.background = true;
            continue;
          }
          this.#tasks.set(id, {
            command: task.task_type === "local_bash",
            startedIn: null,
            background: true,
            call: undefined,
            helper: undefined,
          });
          if (turn?.stopping) this.#endTask(turn, id);
        }
        return true;
      }
      default:
        return false;
    }
  }

  /** Asks Claude Code to end one task, for the stopping `turn`, which then waits for it. */
  #endTask(turn: Turn, id: string) {
    if (turn.ending.has(id)) return;
    turn.ending.add(id);
    void this.#query?.stopTask?.(id).catch(() => {});
  }

  /**
   * In a session kept to the bot's folder, a helper ends with the turn it worked for: its calls are
   * refused from here on, so Claude Code is asked to end it.
   */
  #endHelpers() {
    if (this.#input.ownFolderOnly !== true) return;
    for (const [id, task] of this.#tasks) {
      if (task.command || this.#pastHelpers.has(id)) continue;
      this.#pastHelpers.add(id);
      void this.#query?.stopTask?.(id).catch(() => {});
    }
  }

  /** Work a tool call waited on ends with its turn, said or not. */
  #foregroundEnded() {
    for (const [id, task] of this.#tasks) if (!task.background) this.#taskEnded(id);
  }

  #taskEnded(id: string) {
    if (this.#input.ownFolderOnly === true && this.#tasks.get(id)?.command === false)
      this.#pastHelpers.add(id);
    this.#tasks.delete(id);
    const turn = this.#turn;
    if (turn?.ending.delete(id)) this.#settle(turn);
  }

  /**
   * The stopping turn ends once Claude Code has answered for it and said every task it was asked to
   * end has ended; or, answered past `STOP_TASKS_WAIT_MS`, by ending the program. One that never
   * answers for the turn is the engine's to close.
   */
  #settle(turn: Turn) {
    if (this.#turn !== turn || !turn.answered) return;
    if (turn.ending.size === 0) return this.#endTurn(turn, { outcome: "stopped" });
    if (!turn.late) return;
    // Not said ended in time: the program is ended, and everything it runs with it; the turn reads
    // stopped, as Claude Code answered for it.
    void this.close();
  }

  #sent(uuid: string): boolean {
    return (
      this.#endedUuids.has(uuid) || (this.#turn?.messages.some((m) => m.uuid === uuid) ?? false)
    );
  }

  /** `gone`: Claude Code has ended and all it said is read, so what it never said it took, it didn't. */
  #endTurn(turn: Turn, ending: Ending, gone = false) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    turn.untaken.over(ending.outcome === "finished", (uuid) => {
      // The SDK hasn't read it yet.
      if (turn.messages.some((each) => each.uuid === uuid && this.#prompts.holds(each)))
        return true;
      if (gone) return this.#saysTaken || !this.#heard;
      // Answered, the Stop took away all that was queued but what its receipt names.
      return this.#saysTaken && turn.answered && turn.leftQueued?.has(uuid) === false;
    });
    this.#taskNotices = 0;
    this.#endHelpers();
    this.#foregroundEnded();
    for (const message of turn.messages) this.#endedUuids.add(message.uuid!);
    if (this.#answering === turn) this.#answering = "ended";
    this.#asks.forget(turn.id);
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit({ type: "turn_ended", turnId: turn.id, ...ending } as TurnEndedEvent);
    turn.end();
    // Its calls were refused for the folder as it is now: the next turn opens the program anew.
    if (this.#asks.unheld) void this.close();
  }

  /** Every string a person reads has the secrets taken out. Nothing follows the closed event. */
  #emit(raw: AgentEvent) {
    if (this.#state.status === "closed") return;
    const event = this.#secrets.value(raw);
    this.#open.track(event);
    if (event.type === "session") this.#state = event;
    if (this.#state.status === "closed") this.#startWait?.stop.abort();
    if (event.type === "notice" && this.#listeners.size === 0) {
      if (this.#unheard.length < UNHEARD_NOTICES) this.#unheard.push(event);
      return;
    }
    for (const listener of [...this.#listeners]) listener(event);
  }
}

interface ToolServer {
  readonly name: string;
  readonly status?: unknown;
  readonly source?: unknown;
}

/** Whether the bot asks before changes of its own setting, and isn't held to more than that. */
export const asksBeforeChanges = (input: OpenSessionInput): boolean =>
  input.permissionMode === "ask" && input.asksEveryTime !== true && input.answersOnly !== true;

/** Whether it asks before each thing it does, for work that came from elsewhere. */
export const asksForAll = (input: OpenSessionInput): boolean =>
  input.permissionMode === "ask" && input.asksEveryTime === true && input.answersOnly !== true;

/** The first frame's tool servers, each an object with a name; anything else is left out. */
function toolServersOf(given: unknown): ToolServer[] {
  if (!Array.isArray(given)) return [];
  return (given as unknown[]).filter(
    (entry): entry is ToolServer =>
      typeof entry === "object" && entry !== null && typeof (entry as ToolServer).name === "string",
  );
}

/** A model id as the engine takes one: text that cleaning leaves as it is. */
const isModelId = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && cleanText(value, value.length) === value;

/**
 * What Claude Code said it offers: `rows` from the start request's answer or its last change
 * (`changed` once a change came, which the start's answer never overrides), and from its first
 * frame the names it lists, those that are skills, and those that only work in its own terminal.
 */
interface Offers {
  rows: readonly SlashCommand[] | null;
  changed: boolean;
  names: readonly string[] | null;
  skills: readonly string[];
  terminal: readonly string[];
}

function isNotFound(result: SDKResultMessage): boolean {
  if (result.subtype === "success") return false;
  return (
    result.startup_failure_reason === "resume_target_not_found" ||
    result.errors.some((error) => error.startsWith(NOT_FOUND))
  );
}

/** Whether this frame shows that Claude Code says of each message when it takes it. */
const saysTaken = (message: SDKMessage): boolean =>
  (message as unknown as Record<string, unknown>).type === "command_lifecycle";

function queuedUuidOf(message: SDKMessage): string | undefined {
  const frame = message as unknown as Record<string, unknown>;
  return frame.type === "command_lifecycle" &&
    frame.state === "queued" &&
    typeof frame.command_uuid === "string"
    ? frame.command_uuid
    : undefined;
}

function isEmptyZeroTurnSuccess(result: SDKResultMessage): boolean {
  return (
    result.subtype === "success" &&
    !result.is_error &&
    result.num_turns === 0 &&
    result.result === "" &&
    result.local_command === undefined
  );
}

function hasQueuedTurns(result: SDKResultMessage): boolean {
  return typeof result.queued_turn_count === "number" && result.queued_turn_count > 0;
}
