// What every agent adapter offers. Code above an adapter reads its capabilities and its events and
// never asks which agent it is.

import type { ProgramNeeds } from "./find.ts";
import type { Blocked, BotRules, ReadScope } from "./rules.ts";
import type { OwnSettings } from "./settings-files.ts";

/** A permission mode the agent enforces itself. An adapter never fakes one by answering for the person. */
export type PermissionMode = "read-only" | "ask" | "auto-edit" | "full-access";

/**
 * Whether the agent these are of offers no `ask` where it runs, though it takes permission modes
 * (`AsksNotYetError`). One that asks as its own settings say takes none, and isn't meant.
 */
export const asksNotYet = (capabilities: AgentCapabilities | undefined): boolean =>
  capabilities !== undefined &&
  capabilities.ownPermissions !== true &&
  capabilities.permissionModes.length > 0 &&
  !capabilities.permissionModes.includes("ask");

export interface AgentCapabilities {
  /** Text can be added to a turn while it runs. */
  readonly canSteer: boolean;
  /** A conversation can be resumed by its session id after the program restarts. */
  readonly canResumeAfterRestart: boolean;
  readonly permissionModes: readonly PermissionMode[];
  readonly hasSpeedOption: boolean;
  /**
   * A session runs on the model it was opened with and no other: a turn on another model needs
   * the session opened anew, carrying on its conversation. Not given: a turn can change it.
   */
  readonly modelPerSession?: boolean;
  /**
   * The agent asks as its own settings say: a session takes no permission mode, and one given a
   * mode is refused. Not given: `permissionModes` says which it takes.
   */
  readonly ownPermissions?: boolean;
  /**
   * The engine's answers to this agent's calls of its tools carry a receipt, which the adapter
   * gives back on the done item (`WorkItemEvent.engineReceipt`). Not given: no receipts.
   */
  readonly engineReceipts?: boolean;
  /**
   * This agent's calls of the engine's tools carry the ticket made for each
   * (`ToolServer.ticket`). Not given: they don't.
   */
  readonly engineTickets?: boolean;
  /**
   * A session can be held to answer from what it is given alone (`OpenSessionInput.answersOnly`),
   * by a program recent enough. Not given: it can't.
   */
  readonly answersOnly?: true;
  /**
   * A session in the `ask` mode can be held to ask before every change
   * (`OpenSessionInput.asksEveryTime`). Not given: it can't. Of a program whose
   * version decides it, as it was last looked at: "needs-update" where it can't because it is an
   * older version than one that can, and "unknown" before a look and once it has changed since,
   * when `asksEveryTimeNow` asks it.
   */
  readonly asksEveryTime?: boolean | "unknown" | "needs-update";
  /**
   * A session that asks every time can be kept to the bot's folder too
   * (`OpenSessionInput.ownFolderOnly`). Not given: it can't.
   */
  readonly ownFolderOnly?: true;
  /**
   * A session can be held to ask before each use of a connected tool
   * (`OpenSessionInput.askFirst`), by a program recent enough. Not given: it can't.
   */
  readonly askFirst?: true;
  /**
   * With `askFirst`, before running commands and going online too (`shell` and `web`). Not given, as
   * by a machine on an engine from before: it can't.
   */
  readonly asksShellAndWeb?: true;
}

export interface ToolServer {
  readonly url: string;
  readonly bearerToken: string;
  /**
   * A ticket for one call of the engine's tool, made for the work item `itemId` of the turn
   * `turnId` as the adapter reports it, to send with that call alone (`ENGINE_TICKET`). The engine
   * takes it once, at its handler, and marks that item as its own call. `within` is as on a
   * request (`RequestEvent.within`). None from an engine that marks no calls.
   */
  readonly ticket?: (turnId: string, itemId: string, within?: string) => string;
}

export interface OpenSessionInput {
  /** The folder the agent works in. */
  readonly cwd: string;
  /** Appended to the agent's own instructions. */
  readonly instructions: string;
  /** The environment the agent's program runs with. */
  readonly env: Readonly<Record<string, string>>;
  /**
   * The folder the agent's program keeps its settings and sign-in in, when not its own default.
   * The adapter sets its program's variable for it on top of `env`; nothing reads inside it.
   */
  readonly home?: string;
  readonly toolServer?: ToolServer;
  /** The agent's own session id of a conversation to resume. */
  readonly resumeSessionId?: string;
  /** What the first turn runs on; each turn's `choice` then says its own. */
  readonly model?: string;
  readonly effort?: string;
  /**
   * The session's mode, by the value the agent lists for it, for an agent with modes; set again
   * and confirmed before each prompt, so a restored conversation runs in it too.
   */
  readonly mode?: string;
  /** Only true runs the program in its faster, costlier mode; otherwise it is told standard. */
  readonly fast?: boolean;
  readonly permissionMode?: PermissionMode;
  /**
   * The session answers from what it is given alone: `instructions` are all its instructions, and a
   * turn's text reaches it as written. A picture sent with a turn goes in its message; any other
   * file is named there and nothing more, never by its path. Its program gets no tool of any kind,
   * no tool server, skill or plugin, and nothing of the person's own hooks, settings, instructions
   * or memory, in `cwd`, an empty folder of the caller's. Hooks an administrator set for the
   * computer still run. It saves nothing, so the session says no id to resume. A turn is one
   * answer, and none is given where the program says it was started with more: that turn ends with
   * a failure marked `notLimited`. Only for an agent whose capabilities say `answersOnly`: opening
   * fails with `CantAnswerOnlyError` when its program, as it is then, can't be held to it.
   */
  readonly answersOnly?: true;
  /**
   * In the `ask` mode, every call is put to the person, whatever the program's own settings say, but
   * for the engine's own tools and those known only to read or keep notes. Nothing is left to run
   * later by the program itself, and the hooks set up there don't run. Only for an agent whose
   * capabilities say `asksEveryTime`: opening fails with `CantAskEveryTimeError` when its program,
   * as it is then, can't be held to it.
   */
  readonly asksEveryTime?: boolean;
  /**
   * With `asksEveryTime`: every web address and search is put to the person too, no file outside
   * `cwd` and no skill but the bot's own is read, only a file in `filesFolder`, and a turn's text
   * reaches the program as written. The person's own settings, instructions, memory and connectors
   * aren't there, nor any tool server but `toolServer`. Of the program's own tools it has those of
   * a fixed list alone, its helpers too. Only for an agent whose capabilities say `ownFolderOnly`:
   * opening fails with `CantAskEveryTimeError` when it can't be held to it, and a turn whose program
   * doesn't say it started with nothing more ends with a failure marked `notKept`.
   */
  readonly ownFolderOnly?: true;
  /**
   * The bot's rules, which the adapter holds in every mode or refuses to open the session: only an
   * agent whose kind `RULES_ENFORCED` lists the rules' kinds for is given them. One about the
   * engine's own tools can be given to any: the engine holds it (`heldByEngine`).
   */
  readonly rules?: BotRules;
  /**
   * The tools the bot asks about before each use (`checkAskFirst`), in every mode. The engine asks
   * about its own itself. For a connected one, a command or a call that goes online the adapter puts
   * each call to the person, or refuses to open the session.
   */
  readonly askFirst?: readonly string[];
  /** A working computer's own settings, checked before a request is shortened for display. */
  readonly workSettings?: OwnSettings;
  /**
   * The folder of the files handed to this task's turns, which the agent reads without asking in
   * every mode: a plain file below it, reached with no link on the way. Nothing wider.
   */
  readonly filesFolder?: string;
  /** Values no event may show, as the caller names them; a tool server's token is always one. */
  readonly secrets?: readonly string[];
  /**
   * Whether the program may act now, asked just before each start of a program and each prompt it
   * is given, after anything waited on before it: a throw says why not, and nothing starts or is
   * sent.
   */
  readonly beforeActing?: () => void;
  /**
   * Ends the opening: an adapter that hears it closes what it started, and `openSession` fails. It
   * says nothing of a session that has opened.
   */
  readonly signal?: AbortSignal;
  /**
   * With `toolServer`: the engine's own words for a card about a call of one of its tools, from
   * what only the engine knows, such as a bot's current name; undefined leaves the adapter's own.
   */
  readonly engineToolCard?: EngineToolCard;
  /** With `toolServer`: the calls of its tools the engine asks the person about itself. */
  readonly engineAsks?: EngineAsks;
}

/**
 * The calls the engine asks the person about itself, as each comes to it, so the adapter lets them
 * through. The adapter asks about any other as without this.
 */
export interface EngineAsks {
  /** The engine's own tools it does this for, each by its whole name. */
  readonly tools: readonly string[];
  /**
   * Whether the server the session's program has under the engine's server's name is the engine's
   * own, as known now. Read at each call: while it isn't, its tools are any other server's.
   */
  readonly own: () => boolean;
}

/** A card's words for a call of one of the engine's tools, given its name and input, or none. */
export type EngineToolCard = (tool: string, input: Record<string, unknown>) => string | undefined;

export interface NameTaskInput {
  /** What the task is named from. */
  readonly text: string;
  /** The environment the agent's program runs with: nothing else reaches it. */
  readonly env: Readonly<Record<string, string>>;
  /** The folder the program keeps its settings and sign-in in, as for a session; none for its own. */
  readonly home?: string;
  /** The folder the program runs in. */
  readonly cwd: string;
  /** The bot's rules: they decide which settings the program runs with, as in a session. */
  readonly rules?: BotRules;
  /** How long the program has to answer; `NAME_DEADLINE_MS` when not given. */
  readonly deadlineMs?: number;
  /** Ends the program the call started and rejects. */
  readonly signal?: AbortSignal;
  /** The name is cut to this many characters; `NAME_MAX_CHARS` when not given. */
  readonly maxChars?: number;
  /** The bot's own model; the program's default when not given. A task's own model is not it. */
  readonly model?: string;
  /** The program's list of models as last read; not given when none was read. */
  readonly models?: readonly Pick<AgentModel, "id" | "isDefault" | "efforts">[];
}

/** Only an inline picture from the program. Paths, tool text and model messages are never answers. */
export type Illustration =
  | { photo: string }
  | { kind: "image-access" | "image-setup" | "image-limit" | "image-empty" | "signed-out" };

/** One question asked of an agent's program outside any bot or task: `askOnce`'s input. */
export interface AskOnceInput {
  /** One text-only skill sample. Refuse if the program cannot be held to it. */
  readonly skillSample?: true;
  /** Local diagnostics for an illustration only. Fixed check and field names, never program text. */
  readonly onIllustrationIssue?: (line: string) => void;
  /** Ordered base64 PNG previews checked by the engine, without file names. */
  readonly images?: readonly string[];
  /** What is asked, as the person or the app wrote it: given to the program as words to answer. */
  readonly prompt: string;
  /** A JSON schema the answer must fit: the program is told it, and the caller checks the answer. */
  readonly schema?: Readonly<Record<string, unknown>>;
  /** The model the person chose: the call runs on it and on no other. */
  readonly model: string;
  /** A level the model lists. Omit it to leave the program's default in force. */
  readonly effort?: string;
  /** The environment the agent's program runs with: nothing else reaches it. */
  readonly env: Readonly<Record<string, string>>;
  /** The folder the program keeps its settings and sign-in in, as for a session; none for its own. */
  readonly home?: string;
  /** The folder the program runs in: an empty one of the caller's, with nothing to read. */
  readonly cwd: string;
  /** The engine owns the first-reply clock. Preparation before launch does not count. */
  readonly firstReplyMs?: number;
  readonly onProgramStart?: () => void;
  readonly onFirstOutput?: () => void;
  /** How long the program has to answer; `ASK_DEADLINE_MS` when not given. */
  readonly deadlineMs?: number;
  /** Ends the program the call started and rejects. */
  readonly signal?: AbortSignal;
}

/**
 * How one question ended: the program's answer as it gave it, untouched, which is data for the
 * caller and never an instruction; or the program's own failure, as a turn's would be told.
 */
export type AskOnceAnswer =
  | { readonly answer: string }
  | {
      readonly failure:
        | TurnFailure
        | { readonly kind: "program_limit" | "output_cut" | "answer_too_long" | "effort_refused" }
        // Keep only the trimmed length of text previously treated as an answer. The engine
        // uses it to keep the same refusal sentence and subscription marks for older clients.
        | { readonly kind: "declined" | "incomplete"; readonly answerChars?: number };
    };

/** Where an agent's program runs for a short question to the program itself. */
export type ProgramInput = Pick<OpenSessionInput, "env" | "cwd" | "home">;

export interface AgentAdapter {
  readonly kind: string;
  /** Only programs that can report when a reply starts can use the long wait. */
  readonly reportsFirstOutput?: boolean;
  /** This question call takes previews without enabling any tools. */
  readonly acceptsAskImages?: boolean;
  capabilities(): AgentCapabilities;
  /**
   * For an agent whose `asksEveryTime` goes by its program's version: whether it holds of the
   * program as it is now. Only a yes of the same file is answered without asking its version
   * again: one started through another program stays the same file when it is updated. Never
   * rejects.
   */
  asksEveryTimeNow?(input: ProgramInput): Promise<boolean>;
  openSession(input: OpenSessionInput): Promise<AgentSession>;
  /**
   * One short call of the agent's own program, with no tools, nothing saved and no tool server,
   * that resolves with a name for a task on one line, or undefined when the program says the
   * conversation has nothing to name yet. Rejects when it gives neither in time or its signal
   * aborts; the error never carries the environment or what the program printed.
   */
  nameTask?(input: NameTaskInput): Promise<string | undefined>;
  /**
   * One question asked of the agent's own program in one call, as `nameTask` asks: on the chosen
   * model, with no tools of any kind (no files, commands, network or tool servers), nothing saved
   * and no hooks, so it answers from the prompt alone. Resolves with its answer, or with the
   * failure it reported; rejects when it gives neither in time, its signal aborts or it ends
   * otherwise, and the error never carries the environment or what the program printed.
   */
  askOnce?(input: AskOnceInput): Promise<AskOnceAnswer>;
  /** A distinct opt-in call. The program must confirm a ChatGPT plan before seeing the brief. */
  illustrate?(input: AskOnceInput): Promise<Illustration>;
  /**
   * Whether the agent's program is on this computer, found as a session finds it, and signed in,
   * on `home` when one is given. Never rejects: a check that fails or is stopped could not look
   * (`COULD_NOT_LOOK`); only the program's own answer that it is signed out is not signed in.
   * Nothing the program printed is in the answer.
   */
  look?(input: LookInput): Promise<AgentLook>;
  /** A look can ask the program for its plan's limits (`LookInput.readLimits`). */
  readonly readsLimits?: true;
  /**
   * The agent program's own sign-in, with no flags, of the program a session would start, on
   * `home` when one is given; undefined when there is no program. It starts nothing. With `away`,
   * the sign-in for a person at another computer: it opens nothing here, prints its page's address
   * and takes the code that page shows on its standard input.
   */
  signInLaunch?(input: SignInInput): Promise<ProgramLaunch | undefined>;
  /**
   * The sign-in for a person at another computer by the device way, in the program a session
   * would start: a short code and a page's address to hand over, and nothing comes back.
   */
  deviceSignIn?(input: DeviceSignInInput): Promise<DeviceSignInStart>;
  /**
   * The kinds of account its `deviceSignIn` has to be told one of, as it can't be seen that its
   * page lets the person choose; none for any other.
   */
  readonly signInAccounts?: readonly SignInAccount[];
  /**
   * Whether the program has nowhere of this computer's to keep a sign-in, so that none can end
   * well here without a question it asks in a terminal. Not given: nothing is known of it.
   */
  lacksKeyStore?(input: LookInput): Promise<boolean>;
}

/** A kind of account a program can be told to sign in with. */
export type SignInAccount = "google" | "github" | "builder-id";

export interface DeviceSignInInput extends LookInput {
  /** One of the adapter's `signInAccounts`, for one that has them. */
  readonly account?: SignInAccount;
}

export interface SignInInput extends LookInput {
  readonly away?: boolean;
}

/** A device-way sign-in under way: its page, its short code, and its end. */
export interface DeviceSignIn {
  readonly url: string;
  readonly code: string;
  /**
   * Settles once: the program said this login completed (`completed`), that its code ran out
   * (`expired`), or it failed or the program ended (`failed`).
   */
  readonly ended: Promise<"completed" | "expired" | "failed">;
  /** Cancels the login while it is pending, then ends the program by its own handle. */
  stop(): Promise<void>;
  /** Settles once the program itself has exited. */
  readonly exited: Promise<void>;
}

/** `find-late`: the look for the program took too long, so nothing was started. */
export type DeviceSignInStart =
  | { readonly started: DeviceSignIn }
  | { readonly failed: "not-found" | "device-off" | "could-not-start" | "find-late" };

export interface LookInput {
  readonly env: Readonly<Record<string, string>>;
  /** A subscription's home, passed as a session is given it; the program's own when not given. */
  readonly home?: string;
  readonly cwd: string;
  /** Ends the look's checks; the look then answers that it could not look. */
  readonly signal: AbortSignal;
  /**
   * Asked once the version and the sign-in are known, by an adapter whose models need a program
   * the look would not otherwise start: whether to read them now. Not given: they are read.
   */
  readonly readModels?: (seen: ProgramSeen) => boolean;
  /**
   * Asked at most once, when the program is running and could be asked for its plan's limits:
   * whether to ask it now. Not given: it isn't asked.
   */
  readonly readLimits?: () => boolean;
}

/** What a look found of the program before reading its models. */
export interface ProgramSeen {
  /** What the program says its version is, as it printed it. */
  readonly version?: string;
  /** Left out when nothing the program gave says. */
  readonly signedIn?: boolean;
  /** The plan's short name, as the look shows it. */
  readonly plan?: string;
}

export type AgentLook =
  /**
   * `launcherRefused`: on Windows, a `.cmd` of the program's name is on the PATH, and it is none
   * Clawtrate starts (`notingLauncher`); or, with `brokenCopy`, the program is there and Windows doesn't
   * start its file.
   */
  | { readonly found: false; readonly launcherRefused?: true; readonly brokenCopy?: string }
  /**
   * The program is there but could not be looked at: it did not start, ended badly or answered
   * nothing usable. It says nothing of the sign-in. `brokenCopy`: it doesn't start, not even to say
   * its version. That tells its file apart from any put there since, and is never shown.
   */
  | { readonly found: true; readonly couldNotLook: true; readonly brokenCopy?: string }
  /**
   * `plan` is the plan's short name, only when the program reports a known one; `noPlanNamed` when it
   * named no paid one for the account it is signed in with. `models` is the
   * program's own list, as it gave it, only when it gave one. `signedOutBecause`, only when signed
   * out: `unreachable` when this session cannot reach where the program keeps its sign-in.
   * `signedIn` is left out when nothing the program gave says whether it is signed in.
   * `onlyFree` means it offers only its own models without a sign-in. `AgentModel.free` gives the price.
   * `needs` is what a newer version of the program is needed for: any bot (`runs`), or one that
   * asks before changes (`asks`), and `tooOld` is then the version it said; `version` when it
   * should have said one and didn't. `untried` is the first number of a version too new to have been
   * tried here: no bot runs on it, and nothing else of the program was looked at. `program` is the
   * file that was started, with `needs` on Windows, where an adapter gives it: for the engine alone.
   */
  | {
      readonly found: true;
      readonly needs?: ProgramNeeds;
      readonly tooOld?: string;
      readonly program?: string;
      readonly untried?: number;
      readonly signedIn?: boolean;
      readonly signedOutBecause?: "unreachable";
      readonly onlyFree?: true;
      readonly plan?: string;
      readonly noPlanNamed?: true;
      readonly models?: readonly AgentModel[];
      /** Only when `readLimits` said to ask and the program answered. */
      readonly limits?: AgentLimits;
    };

/** What a look answers when the program is there but could not be looked at. */
export const COULD_NOT_LOOK: AgentLook = { found: true, couldNotLook: true };

/**
 * What a look answers when the program is there and doesn't start; `refused`: Windows doesn't start
 * its file. `stamp`: what tells that file from another, empty when it can't be read.
 */
export const doesntStart = (refused: boolean, stamp = ""): AgentLook =>
  refused
    ? { found: false, launcherRefused: true, brokenCopy: stamp }
    : { found: true, couldNotLook: true, brokenCopy: stamp };

/** A model the agent's program offers, in its own words: data to show, never instructions. */
export interface AgentModel {
  /** What the program takes. */
  readonly id: string;
  /** What the program calls it. */
  readonly name: string;
  /** What the program says of it, when it says anything. */
  readonly description?: string;
  readonly isDefault: boolean;
  /** What the program takes for each effort, in its order; empty when the model takes none. */
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  /** The program says this model can run in its faster, costlier mode. */
  readonly fast: boolean;
  /** What the program takes to run this model in that mode, when it names it per model. */
  readonly fastTier?: string;
  /** Whether it is one of the program's own free models; not there when the program doesn't say. */
  readonly free?: boolean;
}

/**
 * What a turn runs on. A model or effort left out is the agent's own default; `fast` false runs it
 * at the program's standard speed, said so where the program can be told.
 */
export interface TurnChoice {
  readonly model?: string;
  readonly effort?: string;
  readonly fast: boolean;
  /** With `fast`, the model's own name for that mode from the program's list, when it has one. */
  readonly fastTier?: string;
}

/** A program and how it is started. */
export interface ProgramLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** The arguments are already quoted for `cmd.exe`. */
  readonly windowsVerbatimArguments?: true;
}

/** A file sent with the turn, by the person or by another bot, at an absolute path. */
export interface TurnFile {
  readonly path: string;
  readonly mimeType?: string;
  /** Its sender's name for it; the path's last part when not given. */
  readonly name?: string;
  /** Another bot sent it: the path is the bot's own copy, in its folder. */
  readonly fromBot?: true;
  /** The person sent it, and the path is the bot's own copy, in its folder. */
  readonly inBotFolder?: true;
}

/** A task of the application's that the person linked in the message, which the agent may read. */
export interface TurnLink {
  /** The id its tool for reading a task takes. */
  readonly taskId: string;
  readonly name: string;
}

/** What a person sends into a running turn. */
export interface SteerInput {
  readonly text: string;
  readonly files?: readonly TurnFile[];
  readonly links?: readonly TurnLink[];
  /** Called once the program has the words, which it may take only later. */
  readonly written?: () => void;
  /**
   * Called as the program says it took the words, before any it says after that. Never by a program
   * that doesn't say so, nor from another computer.
   */
  readonly taken?: () => void;
}

export interface TurnInput {
  readonly turnId: string;
  readonly text: string;
  readonly files: readonly TurnFile[];
  readonly links?: readonly TurnLink[];
  /** The application's note for this turn, not the person's words: it reaches the agent ahead of them. */
  readonly context?: string;
  /**
   * The task's conversation so far, from the application's record, given with a session's first
   * turn. It reaches the program ahead of the note only when the session's conversation is new: one
   * that goes on from the conversation it was asked to resume already holds it.
   */
  readonly history?: string;
  /**
   * The person's words run one of the commands the program offers by name: they reach it first, as
   * written, and the files and tasks named with them after.
   */
  readonly command?: boolean;
  /**
   * What this turn runs on; what the session was opened with when not given. A choice that drops
   * a model or effort the session has in force may not take effect: open a new session for that.
   */
  readonly choice?: TurnChoice;
}

/** What a program said of input after its time to answer was over; `why` is its refusal's words. */
export type LateAnswer = { readonly took: true } | { readonly took: false; readonly why: string };

/**
 * Input went to the agent's program, which never said whether it took it: it ended first, its
 * session was closed, or, with `later`, it runs and didn't answer in time. `later` is its answer,
 * if one still comes, and undefined once none can.
 */
export class UnansweredError extends Error {
  readonly later: Promise<LateAnswer | undefined> | undefined;
  constructor(message: string, later?: Promise<LateAnswer | undefined>) {
    super(message);
    this.name = "UnansweredError";
    this.later = later;
  }
}

/** An answer the program was handed nothing of: its request is open there still, for another. */
export class NotTakenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotTakenError";
  }
}

export type RequestAnswer = { readonly optionId: string } | { readonly text: string };

export interface AgentSession {
  /** A new listener first receives the session's current state. Returns the unsubscribe. */
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /**
   * Resolves once the program has shown that it started, or has ended, and never rejects. Only for a
   * session handed over before that is known. A program that ends before this resolves was given
   * nothing: the session is closed by then, or its next turn says why.
   */
  started?(): Promise<void>;
  /**
   * Whether nothing may be given to it yet: its program still has to show that it started, is
   * started again, or ended and it isn't known yet why. `started` can have resolved for a program
   * that is gone by now, so this is asked right before an input counts as given.
   */
  starting?(): boolean;
  startTurn(input: TurnInput): Promise<void>;
  /**
   * Resolves once the agent took the input, which can be long after it was `written`: a program takes
   * it as it next asks its model. One that never says so took it when its turn finishes. Rejects
   * when the adapter's capabilities say it cannot steer. An `UnansweredError` says that the agent may
   * have the input all the same; any other rejection, that it hasn't taken it and won't.
   */
  steerTurn(input: SteerInput): Promise<void>;
  interruptTurn(): Promise<void>;
  /**
   * Resolves once the program has been handed the answer. A program that takes the answers to what it
   * asked together at once says which requests' it was handed by now: none while it still waits for
   * another. One that says nothing was handed this one. Throws `NotTakenError` only where the
   * request is known to wait still; after any other throw the program may have the answer.
   */
  respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<readonly string[] | void>;
  close(): Promise<void>;
  /**
   * Asks the running program for its plan's limits, sending nothing to a model. Undefined when it
   * gives none, refuses or is slow; it never rejects and never disturbs a turn.
   */
  readLimits?(): Promise<AgentLimits | undefined>;
}

export type SessionStatus = "starting" | "ready" | "closed";

export interface SessionEvent {
  readonly type: "session";
  readonly status: SessionStatus;
  /** The agent's own session id, once known. */
  readonly agentSessionId?: string;
  /** Only when the agent's protocol reports which startup step it is on; never guessed. */
  readonly startupPhase?: string;
  /** The conversation asked to resume no longer exists, so a new one was started in its place. */
  readonly conversationGone?: true;
  /**
   * With the agent's session id: the program put a summary in place of the conversation's messages,
   * and goes on from the instructions this session was opened with.
   */
  readonly compacted?: true;
  /**
   * The program was ended on purpose, as its state could no longer be known (a setting it did not
   * answer). With `starting`, the same conversation is being opened again on a new process; with
   * `ready`, it was; with `closed`, it could not be.
   */
  readonly retired?: true;
  /** With `closed`, when no turn went on that could say it: why the program ended, when known. */
  readonly failure?: TurnFailure;
  /**
   * With the agent's session id: the model, effort and speed tier the program said it started the
   * session on, as it said them; each left out when it said none.
   */
  readonly model?: string;
  readonly effort?: string;
  readonly tier?: string;
}

export interface TurnStartedEvent {
  readonly type: "turn_started";
  readonly turnId: string;
}

/**
 * Settings the program confirmed for this turn alone, after any per-turn changes: at dispatch, or
 * later when another model answers. The last one said is the turn's.
 */
export interface TurnSettingsEvent {
  readonly type: "turn_settings";
  readonly turnId: string;
  /** Left out when the program changed it without saying to which. */
  readonly model?: string;
  readonly effort?: string;
}

export interface MessageEvent {
  readonly type: "message";
  readonly turnId: string;
  readonly id: string;
  /** The whole text so far. */
  readonly text: string;
  readonly streaming: boolean;
  /** The turn ended with this stream still open. Its last piece stays in the chat. */
  readonly unfinished?: true;
  /** When the program distinguishes progress from parts of its answer. */
  readonly phase?: "commentary" | "partial_answer" | "final_answer";
  /** When one response comes as several whole text blocks, their common id. */
  readonly responseId?: string;
}

export type WorkItemKind =
  | "command"
  | "file_change"
  | "search"
  | "tool_call"
  | "thinking"
  | "other";
/** `interrupted`: the turn ended while the item was still running. */
export type WorkItemStatus = "running" | "completed" | "failed" | "interrupted";

/** A file a work item made, changed or removed, at the path the program named: absolute, or relative to the session's folder. */
export interface ChangedFile {
  readonly path: string;
  readonly kind: "made" | "changed" | "removed";
  /** False when it did not happen: the change failed, was declined or is held for review. */
  readonly applied?: false;
}

export interface WorkItemEvent {
  readonly type: "work_item";
  readonly turnId: string;
  readonly id: string;
  readonly kind: WorkItemKind;
  readonly status: WorkItemStatus;
  readonly title: string;
  /** The work item it was made in, by its id: a helper's own call names the call that started it. */
  readonly within?: string;
  readonly detail?: string;
  /** The call as the program gave it: Claude Code's tool input, Codex's command and folder. */
  readonly input?: unknown;
  /**
   * A `file_change` item's files. Once it is completed they are what it did; before, the files it
   * is changing, a kind not known yet given as `changed`.
   */
  readonly changes?: readonly ChangedFile[];
  /**
   * The files the item reads, by the paths its program named, and only those it says are read: once
   * the item is completed, it read them. A program need not report every read.
   */
  readonly reads?: readonly string[];
  /**
   * On a command that ended well: its program says all it did was read, list or search. It decides
   * only whether a routine's unread runs are mentioned (`checkins/unread.ts` in the engine), never
   * what a bot may do: a program reads it out of the command's words, which proves nothing.
   */
  readonly onlyReads?: true;
  /** On a completed call of the engine's tool that started a task: that task's id. */
  readonly startedTaskId?: string;
  /**
   * On a call that is done, the receipt the engine's answer carried (`ENGINE_RECEIPT`), from an
   * adapter whose agent can only tell a call of the engine's tool once it is done
   * (`AgentCapabilities.engineReceipts`). The engine takes it once, to mark the item as its own.
   */
  readonly engineReceipt?: string;
  /** On a failed call the bot's rules refused: what it would have done and the rule that refused it. */
  readonly blocked?: Blocked;
}

export interface RequestOption {
  readonly id: string;
  readonly label: string;
  /** What the program says of a question's choice, for the person to choose by. */
  readonly description?: string;
}

/** `dismissed`: the turn ended before the request was answered. */
export type RequestStatus = "open" | "answered" | "dismissed";

/**
 * One place on the computer a call runs on: where it really is, links followed, when the call was
 * asked about.
 */
export interface AskedPlace {
  /** Its own name: "june.pdf". */
  readonly name: string;
  /** The folder it is in, whole, in short from the user's own folder: "~/Documents". */
  readonly folder: string;
  readonly search?: true;
  /** The path the call gave is this place's own, whole: no link, and nothing left out of it. */
  readonly asGiven?: true;
}

/**
 * What an approval asks to do, taken from the call itself: a command and its text, a change and
 * its files, a tool and its name, or more access. None where the call shows no such thing.
 */
export interface RequestAction {
  /** For Read in place of exact. "once" still honors an existing grant for every file. */
  readonly readScope?: ReadScope | "once";
  readonly externalDisk?: true;
  /** Fresh folder identities, nearest first, stopping at the edge of the file's disk. */
  readonly readFolders?: readonly string[];
  readonly kind: "command" | "file_change" | "tool" | "access";
  readonly command?: string;
  /** The files a change makes; for more access, every place it would let the program write. */
  readonly paths?: readonly string[];
  readonly tool?: string;
  /** The server when the agent supplies it separately from the tool. */
  readonly server?: string;
  /**
   * Why the program says it asks, in its own words: Codex gives one with a command or a change,
   * Claude Code a command's description. Or the engine's words in their place (`botReason`).
   */
  readonly reason?: string;
  /** `reason` is the program's own words, none of the engine's. */
  readonly botReason?: true;
  /**
   * On a command that starts in the bot's folder: that folder, where the command names it, else "."
   * with a `botReason`. Left out where it starts elsewhere, or where that isn't known.
   */
  readonly folder?: string;
  /**
   * On a tool that reads: the one file it reads, or with `search` the one folder or file it
   * searches. Left out where the call doesn't come down to one place, or not for sure.
   */
  readonly place?: AskedPlace;
  /**
   * Its command, its one path or its tool's name tells this call apart from every other, uncut: a
   * person may allow it for good (`allowedOf`). A path is the bot's folder's.
   */
  readonly exact?: true;
}

export interface RequestEvent {
  readonly type: "request";
  readonly turnId: string;
  readonly id: string;
  readonly kind: "question" | "approval";
  readonly prompt: string;
  readonly options: readonly RequestOption[];
  readonly status: RequestStatus;
  readonly action?: RequestAction;
  /**
   * The work item an approval is for, by the id its `work_item` events carry, when the program
   * names it: Codex's command or file change, Claude Code's tool call.
   */
  readonly itemId?: string;
  /**
   * The work item a helper's own call was made in. A program may show no item for the call of a
   * helper's helper: this is then the nearest one shown that waits for it.
   */
  readonly within?: string;
  /**
   * The whole of the text the prompt shows only the first words of, exactly as the call gives it,
   * up to `CARD_TEXT_MAX_CHARS`; `textCut` when the call's is longer.
   */
  readonly text?: string;
  readonly textCut?: true;
  /** An approval of one of the engine's tools that only the engine's owner may allow. */
  readonly ownerOnly?: true;
  /** An approval of a tool the bot asks about before each use (`OpenSessionInput.askFirst`). */
  readonly ruleAsked?: true;
  /** A question the program says is answered with a secret, such as a key. */
  readonly secret?: true;
  /** A question the program says takes one of its options alone, never words of the person's own. */
  readonly optionsOnly?: true;
  /** A question the program says takes several of its options: answered with their labels as one text. */
  readonly several?: true;
  /**
   * An approval its turn's end closed, so what it asked for never ran. None on one the program
   * took back itself: it may have settled that another way.
   */
  readonly unanswered?: true;
}

/** The most usage windows kept for a subscription, including before a session has a listener. */
export const MAX_SUBSCRIPTION_WINDOWS = 64;

/** One window of a limit, with only what the program gave. */
export interface LimitWindow {
  /** Stable for the window, such as the five-hour or the weekly one. */
  readonly id: string;
  readonly usedPercent?: number;
  /** An ISO 8601 time. */
  readonly resetsAt?: string;
  readonly windowMinutes?: number;
  /** What the program calls it, for a window of one model. */
  readonly name?: string;
}

export interface AgentLimits {
  readonly windows: readonly LimitWindow[];
  /** The program gives no plan limits for this sign-in; the plan can still have some. */
  readonly none?: true;
  /** In an answer to being asked: these are all the windows it has, so any other is over. */
  readonly whole?: true;
  /** The plan's name, when the program says it. */
  readonly plan?: string;
}

/** The program's limits, when it first reports them and whenever a value in them changes. */
export interface LimitsEvent {
  readonly type: "limits";
  readonly limits: AgentLimits;
}

/**
 * Something the agent's program runs when a message starts with its name after a "/", in the
 * program's own words: data to show, never instructions.
 */
export interface AgentCommand {
  readonly name: string;
  /** A skill is one the program says is a skill; every other entry is a command. */
  readonly kind: "command" | "skill";
  readonly description?: string;
  /** What the program says the entry takes after its name. */
  readonly hint?: string;
}

/**
 * The commands and skills the program offers, whole, when a session first learns them and whenever
 * the program says they changed; each report replaces the one before.
 */
export interface CommandsEvent {
  readonly type: "commands";
  readonly commands: readonly AgentCommand[];
}

/**
 * The tools a session of the program has, by the program's own names (`Bash`, `mcp__mail__send`,
 * and `mcp__<server>` for each tool server it names), whole, when the session learns them; each
 * report replaces the one before. The engine's own tool server is left out, and so is each tool
 * server of `unheld`: those the session has that a rule could not take away, as `mcp__<server>`.
 */
export interface ToolsEvent {
  readonly type: "tools";
  readonly tools: readonly string[];
  /** There, even if empty, from an agent whose program can hold a rule for some servers only. */
  readonly unheld?: readonly string[];
  /** Tools of its servers no rule can take away alone, each in `serverForm`; left out for none. */
  readonly unheldTools?: readonly string[];
}

export type TurnFailure =
  /**
   * `resetsAt` is an ISO 8601 time, when the agent gives one. `free`: what is used up is the
   * agent's own free models, whatever else it can run.
   */
  | {
      readonly kind: "usage_limit";
      readonly resetsAt?: string;
      readonly free?: true;
      /** The weekly window Claude Code explicitly rejected, when it named one model. */
      readonly choice?: "seven_day_opus" | "seven_day_sonnet";
      readonly message?: string;
    }
  /** `not_found`: the agent's program is not on this computer. */
  | {
      readonly kind: "not_found" | "not_signed_in" | "busy";
      readonly message?: string;
    }
  /**
   * `tooOld`: the program ended before it said anything, and its version is older than any its bots
   * run on. A mark, so an engine from before it takes a machine's failure as it always did.
   * `unsure`: it never showed that it started, so whether it has the turn's message isn't known.
   */
  | {
      readonly kind: "process_ended";
      readonly message?: string;
      readonly tooOld?: true;
      readonly unsure?: true;
    }
  /**
   * `tooLong`: the program said its conversation no longer fits its model. A mark on `other`, not a
   * kind of its own, so an engine from before it takes a machine's failure as it always did.
   * `acted`, beside it: the program did something in the turn that none of the turn's events show.
   * `conversationGone`: it doesn't have the conversation any more, and the session closes. `acted`,
   * beside it: it had begun with the turn.
   * `rulesNotHeld`: the program can't be held to a rule of the bot's, or couldn't be asked, and
   * `message` is the line for the person (`RulesNotHeldError`). A mark for the same reason.
   * `rulesNotTaken`: the program doesn't say it runs by the rules of the bot's permission mode, so
   * nothing was sent. The next turn starts it anew. `toolTwice`, beside it: the person's own tool
   * under this name of the program's own can't be left out. `stillLoading`, beside it: the program
   * was still loading what the person added to it, and the next turn goes on with it.
   * `rulesLeft`: it left them in the turn.
   * `rulesOverruled`: an administrator's settings are stronger than those rules. `notChecked`: it did
   * something for a bot that asks before changes that was never put to the engine.
   * `notKept`: the program didn't say it started with no tool but those an `ownFolderOnly` session has.
   * `notLimited`: it didn't say it started with nothing to act with, as an `answersOnly` one has to.
   * `folderChanged`: the program can't go on as its folder is now, and starts anew with the next turn.
   * Who began the turn decides the line for the person (`folderChangedLine`). `message` is a person's,
   * for an engine from before the mark.
   * `tooOldToAsk`: the program is too old for a bot that asks before changes to go on where it works.
   */
  | {
      readonly kind: "other";
      readonly message?: string;
      readonly requestLimit?: true;
      readonly tooLong?: true;
      readonly conversationGone?: true;
      readonly acted?: true;
      readonly rulesNotHeld?: true;
      readonly rulesNotTaken?: true;
      readonly toolTwice?: string;
      readonly stillLoading?: true;
      readonly rulesLeft?: true;
      readonly rulesOverruled?: true;
      readonly notChecked?: true;
      readonly notKept?: true;
      readonly notLimited?: true;
      readonly folderChanged?: true;
      readonly tooOldToAsk?: true;
    }
  /**
   * The program said this attempt needs a sign-in for the model it was made on, `choice`, the
   * exact one confirmed when the prompt was sent: that attempt's, not a sign-out of the program.
   * `withoutPlugins`: the bot works without the person's plugins, which can bring a sign-in.
   */
  | {
      readonly kind: "auth_required";
      readonly choice?: string;
      readonly message?: string;
      readonly withoutPlugins?: true;
    }
  /** The program would not run the turn's model, effort or speed; `message`, its own words. */
  | { readonly kind: "model_refused"; readonly message?: string }
  /** The agent did not answer this step of the protocol in time. */
  | { readonly kind: "no_answer"; readonly step: string; readonly message?: string };

export type TurnEndedEvent =
  | {
      readonly type: "turn_ended";
      readonly turnId: string;
      readonly outcome: "finished" | "stopped";
    }
  | {
      readonly type: "turn_ended";
      readonly turnId: string;
      readonly outcome: "failed";
      readonly failure: TurnFailure;
    };

/**
 * Tokens by what they were: read new, those written to the prompt's cache included; read again
 * from that cache; and written.
 */
export interface TokensUsed {
  readonly read: number;
  readonly reread: number;
  readonly written: number;
}

/** What a program says was used: only the parts it gives. */
export interface UsageCount {
  readonly tokens?: TokensUsed;
  /** Its own reckoning of the cost, in a currency's code or a unit of its own. */
  readonly cost?: { readonly amount: number; readonly unit: string };
}

/**
 * What the program says was used so far, while a turn runs and before its `turn_ended`: each
 * report replaces the one before. A program that says nothing has none.
 */
export interface UsageEvent {
  readonly type: "usage";
  readonly turnId: string;
  /** `turn`: this turn's own. `conversation`: the program's running total, earlier turns included. */
  readonly of: "turn" | "conversation";
  readonly count: UsageCount;
  /**
   * With a conversation's total, what of it this turn is known to have used at least: a total that
   * grew by less was begun again from nothing.
   */
  readonly atLeast?: TokensUsed;
  /**
   * `whole`: a call cut short is counted too. `part`: some of the turn's work isn't in it, such as
   * a helper's. Not there: every call that had come back.
   */
  readonly covers?: "whole" | "part";
}

/**
 * The turn waits for the program to load the tools the person added to it, before its message goes:
 * said once that has taken `LOADING_SAID_MS`, and again when the wait is over but by the turn's end.
 */
export interface LoadingEvent {
  readonly type: "loading";
  readonly turnId: string;
  readonly loading: boolean;
}

/**
 * The model didn't answer, and the program asks it again by itself: which attempt this is, and of
 * how many. `reason` is one of these words and never the program's own; none when it is another.
 */
export interface TryingAgain {
  readonly attempt: number;
  readonly of: number;
  readonly reason?: "rate_limit" | "busy" | "connection";
}

/**
 * The turn's own model is asked again (`trying`), or answers again (null). Null comes before the
 * first of what it answered, and only for that: what a helper says or a call gives back meanwhile
 * ends nothing. The turn's end ends it with no null.
 */
export interface TryingAgainEvent {
  readonly type: "trying_again";
  readonly turnId: string;
  readonly trying: TryingAgain | null;
}

/** What a bot can do without of its folder, in the order it is said. */
export const FOLDER_PARTS = ["helpers", "commands", "tools", "plugins"] as const;
export type FolderPart = (typeof FOLDER_PARTS)[number];

/** What a bot can do without on its program while it asks first, wherever it works. */
export const ASK_PARTS = ["helpers", "agent", "tools", "plugins"] as const;
export type AskPart = (typeof ASK_PARTS)[number];

/**
 * What the agent's program said of itself and not of a turn, in its own words: a warning, that a
 * tool server of the session did not start, that the tool servers the bot's folder brings stay off
 * because the bot asks first (`folder_tools_off`), that it asks about each thing for its folder's
 * own settings (`folder_asks_each`) or works without them (`folder_settings_off`: `missing`, the
 * other parts of it the bot does without, and `skills`, whether some or all of its skills are left
 * out; `mark` is another once those are; `helpers` is for an engine from before `missing`), what it does
 * without in any folder while it asks first (`asks_without`), that a file wasn't read because its
 * question didn't say which it is (`file_unsaid`), or, for a session given the engine's `toolServer`,
 * that the server it has under that server's name is up (`engine_tools_ready`). Whether that
 * server is the engine's is the engine's to know: it heard from the session, or it did not. One
 * said before anyone listened is given to the first listener, at most `UNHEARD_NOTICES` of them.
 */
export interface NoticeEvent {
  readonly type: "notice";
  readonly notice:
    | { readonly kind: "warning"; readonly text: string }
    | { readonly kind: "tool_server_failed"; readonly name: string }
    | { readonly kind: "folder_tools_off" }
    | { readonly kind: "folder_asks_each" }
    | {
        readonly kind: "folder_settings_off";
        readonly helpers: boolean;
        readonly mark: string;
        readonly missing?: readonly FolderPart[];
        readonly skills?: "some" | "all";
      }
    | { readonly kind: "asks_without"; readonly parts: readonly AskPart[] }
    | { readonly kind: "file_unsaid" }
    | { readonly kind: "engine_tools_ready" };
}

/** At most this many notices are kept for a session's first listener. */
export const UNHEARD_NOTICES = 16;

/**
 * How long a Stop waits for the program to say that the helpers and commands it was asked to end
 * have ended. Past it, the session's program is ended, and they with it.
 */
export const STOP_TASKS_WAIT_MS = 15_000;

export type AgentEvent =
  | SessionEvent
  | TurnStartedEvent
  | TurnSettingsEvent
  | MessageEvent
  | WorkItemEvent
  | RequestEvent
  | TurnEndedEvent
  | UsageEvent
  | LoadingEvent
  | TryingAgainEvent
  | LimitsEvent
  | CommandsEvent
  | ToolsEvent
  | NoticeEvent;

/** Why `beforeActing` says the program may not act now, or undefined when it may. */
export function refusalNow(input: Pick<OpenSessionInput, "beforeActing">): string | undefined {
  try {
    input.beforeActing?.();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
