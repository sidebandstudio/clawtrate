// What every agent adapter offers. Code above an adapter reads its capabilities and its events and
// never asks which agent it is.

/** A permission mode the agent enforces itself. An adapter never fakes one by answering for the person. */
export type PermissionMode = "read-only" | "ask" | "auto-edit" | "full-access";

export interface AgentCapabilities {
  /** Text can be added to a turn while it runs. */
  readonly canSteer: boolean;
  /** A conversation can be resumed by its session id after the program restarts. */
  readonly canResumeAfterRestart: boolean;
  readonly permissionModes: readonly PermissionMode[];
  readonly hasSpeedOption: boolean;
}

export interface ToolServer {
  readonly url: string;
  readonly bearerToken: string;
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
  /**
   * The instructions the conversation to resume already holds, as an earlier session reported it
   * gave them (`instructionsGiven`); not given when none were or it is not known.
   */
  readonly instructionsGiven?: string;
  /** Only true runs the program in its faster, costlier mode; otherwise it is told standard. */
  readonly fast?: boolean;
  readonly permissionMode?: PermissionMode;
  /**
   * The folder of the files handed to this task's turns, which the agent reads without asking in
   * every mode: a plain file below it, reached with no link on the way. Nothing wider.
   */
  readonly filesFolder?: string;
  /** Values no event may show, as the caller names them; a tool server's token is always one. */
  readonly secrets?: readonly string[];
  /**
   * With `toolServer`: the engine's own words for a card about a call of one of its tools, from
   * what only the engine knows, such as a bot's current name; undefined leaves the adapter's own.
   */
  readonly engineToolCard?: EngineToolCard;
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

export interface AgentAdapter {
  readonly kind: string;
  capabilities(): AgentCapabilities;
  openSession(input: OpenSessionInput): Promise<AgentSession>;
  /**
   * One short call of the agent's own program, with no tools, nothing saved and no tool server,
   * that resolves with a name for a task on one line. Rejects when it gives none in time or its
   * signal aborts; the error never carries the environment or what the program printed.
   */
  nameTask?(input: NameTaskInput): Promise<string>;
  /**
   * Whether the agent's program is on this computer, found as a session finds it, and signed in,
   * on `home` when one is given. Never rejects: a check that fails or is stopped could not look
   * (`COULD_NOT_LOOK`); only the program's own answer that it is signed out is not signed in.
   * Nothing the program printed is in the answer.
   */
  look?(input: LookInput): Promise<AgentLook>;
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
  deviceSignIn?(input: LookInput): Promise<DeviceSignInStart>;
  /**
   * What can be chosen for a session, read from a new, empty conversation of the program's: no
   * prompt, no tools, no instructions, in an empty folder of its own. The program's own current
   * values are there to show and are never a choice made.
   */
  discover?(input: DiscoverInput): Promise<AgentChoices>;
}

export interface DiscoverInput {
  readonly env: Readonly<Record<string, string>>;
  /** A subscription's home, passed as a session is given it; the program's own when not given. */
  readonly home?: string;
}

/** A value of a session setting, in the program's own words: data to show, never instructions. */
export interface AgentChoice {
  readonly id: string;
  readonly name?: string;
}

export interface AgentChoices {
  readonly models: readonly AgentChoice[];
  /** The model the program says it would run on: to show, never taken as chosen. */
  readonly reportedModel?: string;
  readonly modes: readonly AgentChoice[];
  readonly reportedMode?: string;
  readonly efforts: readonly AgentChoice[];
  readonly reportedEffort?: string;
}

/** What one session of the agent can do, as its program said when the session started. */
export interface SessionCapabilities {
  /** How a later session continues this conversation. */
  readonly resume: "load" | "resume" | "none";
  /** How the engine's tool server reaches the program. */
  readonly toolServer: "http" | "none";
  /** How the bot's instructions reach the program: with the session, or ahead of a prompt. */
  readonly instructions: "with_session" | "first_prompt";
  readonly permissionModes: readonly PermissionMode[];
  /** The program reports usage limits. */
  readonly reportsLimits: boolean;
  readonly canSteer: boolean;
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
}

export type DeviceSignInStart =
  | { readonly started: DeviceSignIn }
  | { readonly failed: "not-found" | "device-off" | "could-not-start" };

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
}

/** What a look found of the program before reading its models. */
export interface ProgramSeen {
  /** What the program says its version is, as it printed it. */
  readonly version?: string;
  readonly signedIn: boolean;
  /** The plan's short name, as the look shows it. */
  readonly plan?: string;
}

export type AgentLook =
  | { readonly found: false }
  /**
   * The program is there but could not be looked at: it did not start, ended badly or answered
   * nothing usable. It says nothing of the sign-in.
   */
  | { readonly found: true; readonly couldNotLook: true }
  /**
   * `plan` is the plan's short name, only when the program reports a known one. `models` is the
   * program's own list, as it gave it, only when it gave one. `signedOutBecause`, only when signed
   * out: `unreachable` when this session cannot reach where the program keeps its sign-in.
   */
  | {
      readonly found: true;
      readonly signedIn: boolean;
      readonly signedOutBecause?: "unreachable";
      readonly plan?: string;
      readonly models?: readonly AgentModel[];
    };

/** What a look answers when the program is there but could not be looked at. */
export const COULD_NOT_LOOK: AgentLook = { found: true, couldNotLook: true };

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

/** A file the person sent with the turn, at an absolute path. */
export interface TurnFile {
  readonly path: string;
  readonly mimeType?: string;
  /** The person's name for it; the path's last part when not given. */
  readonly name?: string;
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
}

export interface TurnInput {
  readonly turnId: string;
  readonly text: string;
  readonly files: readonly TurnFile[];
  readonly links?: readonly TurnLink[];
  /** The application's note for this turn, not the person's words: it reaches the agent ahead of them. */
  readonly context?: string;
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

export type RequestAnswer = { readonly optionId: string } | { readonly text: string };

export interface AgentSession {
  /** A new listener first receives the session's current state. Returns the unsubscribe. */
  subscribe(listener: (event: AgentEvent) => void): () => void;
  startTurn(input: TurnInput): Promise<void>;
  /** Rejects when the adapter's capabilities say it cannot steer. */
  steerTurn(input: SteerInput): Promise<void>;
  interruptTurn(): Promise<void>;
  respond(input: { readonly requestId: string; readonly answer: RequestAnswer }): Promise<void>;
  close(): Promise<void>;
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
   * The program was ended on purpose, as its state could no longer be known (a setting it did not
   * answer). With `starting`, the same conversation is being opened again on a new process; with
   * `ready`, it was; with `closed`, it could not be.
   */
  readonly retired?: true;
  /** With `ready`: what this session can do, as its program said at its start. */
  readonly capabilities?: SessionCapabilities;
  /**
   * The conversation holds this session's instructions: given with it, or with a prompt the
   * program took. Kept, and passed back as `instructionsGiven` when it is resumed.
   */
  readonly instructionsGiven?: true;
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

export interface MessageEvent {
  readonly type: "message";
  readonly turnId: string;
  readonly id: string;
  /** The whole text so far. */
  readonly text: string;
  readonly streaming: boolean;
}

export type WorkItemKind =
  "command" | "file_change" | "search" | "tool_call" | "thinking" | "other";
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
  readonly detail?: string;
  /** The call as the program gave it: Claude Code's tool input, Codex's command and folder. */
  readonly input?: unknown;
  /**
   * A `file_change` item's files. Once it is completed they are what it did; before, the files it
   * is changing, a kind not known yet given as `changed`.
   */
  readonly changes?: readonly ChangedFile[];
  /** On a completed call of the engine's tool that started a task: that task's id. */
  readonly startedTaskId?: string;
}

export interface RequestOption {
  readonly id: string;
  readonly label: string;
}

/** `dismissed`: the turn ended before the request was answered. */
export type RequestStatus = "open" | "answered" | "dismissed";

export interface RequestEvent {
  readonly type: "request";
  readonly turnId: string;
  readonly id: string;
  readonly kind: "question" | "approval";
  readonly prompt: string;
  readonly options: readonly RequestOption[];
  readonly status: RequestStatus;
}

/** One window of a limit, with only what the program gave. */
export interface LimitWindow {
  /** Stable for the window, such as the five-hour or the weekly one. */
  readonly id: string;
  readonly usedPercent?: number;
  /** An ISO 8601 time. */
  readonly resetsAt?: string;
  readonly windowMinutes?: number;
}

export interface AgentLimits {
  readonly windows: readonly LimitWindow[];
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

export type TurnFailure =
  /** `resetsAt` is an ISO 8601 time, when the agent gives one. */
  | { readonly kind: "usage_limit"; readonly resetsAt?: string; readonly message?: string }
  /** `not_found`: the agent's program is not on this computer. */
  | {
      readonly kind: "not_found" | "not_signed_in" | "process_ended" | "other";
      readonly message?: string;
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
 * What the agent's program said of itself and not of a turn, in its own words: a warning, or that
 * a tool server of the session did not start. One said before anyone listened is given to the
 * first listener, at most `UNHEARD_NOTICES` of them.
 */
export interface NoticeEvent {
  readonly type: "notice";
  readonly notice:
    | { readonly kind: "warning"; readonly text: string }
    | { readonly kind: "tool_server_failed"; readonly name: string };
}

/** At most this many notices are kept for a session's first listener. */
export const UNHEARD_NOTICES = 16;

export type AgentEvent =
  | SessionEvent
  | TurnStartedEvent
  | MessageEvent
  | WorkItemEvent
  | RequestEvent
  | TurnEndedEvent
  | LimitsEvent
  | CommandsEvent
  | NoticeEvent;
