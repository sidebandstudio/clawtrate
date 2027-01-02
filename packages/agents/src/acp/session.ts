// One conversation with an ACP agent over one process of its program at a time.
//
// A setting the agent left unanswered may still be applied after a later one, in an order nothing
// proves: that process is retired at once (nothing it says reaches the session any more) and the
// same conversation is opened again on a new process, by load or resume, before anything else is
// written or prompted. Nothing is resent, and no new conversation is started in its place.
//
// A turn's events come only from updates that arrive while its prompt is in flight: a replay of
// the conversation while it loads, and anything said after a turn ended, belong to no turn and
// are dropped. Behind its answer only a finished turn's words, and the end of a step it shows, are
// still its own; the rest shows nowhere, but still counts for the checks. Stop sends
// `session/cancel` and the turn ends when the agent answers its prompt, so its last updates land in
// the stopped turn and a next prompt is not sent before.

import type {
  AgentEvent,
  AgentSession,
  AskPart,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  TurnFailure,
  TurnInput,
} from "../adapter.ts";
import { refusalNow, UNHEARD_NOTICES } from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import { Secrets } from "../codex/scrub.ts";
import { exitOf, LEAVE_MS, type CodexProcess as AgentProcess } from "../codex/transport.ts";
import { forConversation, turnText } from "../context.ts";
import { TOOL_SERVER_NAME } from "../engine-tools.ts";
import { guardMarks, mark } from "../marks.ts";
import { OpenWork } from "../settle.ts";
import { ProgramEndedError, programEndedWords, type ProgramExit } from "../transport.ts";
import { majorOf, refuseUntried, UntriedVersionError } from "../tried.ts";
import { elicitationAsk, OpenAsks, permissionAsk, type AcpAsk } from "./asks.ts";
import { readSettings, settingRequest, type SessionSettings, type SettingName } from "./config.ts";
import {
  commandsSent,
  readsWords,
  WORDS_LEAD,
  type AcpAgent,
  type FreeLimit,
  type SaidFailure,
} from "./launch.ts";
import {
  ACP_ERRORS,
  ACP_VERSIONS,
  isRecord,
  negotiatedVersion,
  UnsupportedVersionError,
  text,
  type AgentCapabilitiesV1,
  type InitializeResult,
  type McpServerHttp,
  type SessionSetup,
  type TextBlock,
} from "./protocol.ts";
import { AcpNoAnswerError, AcpRpc, AcpRpcError, type RpcId } from "./rpc.ts";
import { TurnUpdates, type QuestionChunk } from "./updates.ts";

/** How long a stopped turn's agent has to answer its prompt before its program is ended. */
export const CANCEL_WAIT_MS = 15_000;

/**
 * How long a turn on the agent's own free models is quiet before its program is asked whether they
 * are used up (`AcpAgent.freeLimit`), and how long until it is asked again.
 */
export const LIMIT_ASK_MS = 5_000;

/** How often a program that doesn't answer is asked by which rules it runs, or in which folder. */
export const RULES_TRIES = 3;

/**
 * How long a turn waits for its program to load what the person added to it. OpenCode may first wait
 * a minute for another start of it that was cut off, looking again every 2 seconds; the rest is for
 * the loading itself.
 */
export const LOADING_MS = 90_000;

/** How long it has waited for that before it says so. */
export const LOADING_SAID_MS = 5_000;

/** It doesn't run by its rules, with why where that is known: the person's own tool, or it still loads. */
type RulesNotKept = false | { readonly toolTwice: string } | { readonly stillLoading: true };

/** A program as one start of it gives it to a session. */
export interface StartedProgram {
  readonly process: AgentProcess;
  /** What only this start of it was given, never to be shown. */
  readonly secret?: string;
  /** Told the version it reports as it starts, before anything else is sent: a throw refuses it. */
  readonly reports?: (version: string) => void;
  /** Whether the agent's own free models are used up for the conversation `id`, as it says now. */
  readonly freeLimit?: (id: string) => Promise<FreeLimit | undefined>;
  /**
   * Whether it runs the conversation `id` by the rules it was started with, as it says now
   * (`AcpAgent.rulesInForce`), and then what the bot does without. "again": not until it is started
   * once more, which then has them. `toolTwice`: it can't, for this tool. `stillLoading`: it
   * hadn't loaded yet what the person added to it when `inTime`, which gives an answer that comes
   * while the turn waits for one, gave none.
   */
  readonly rulesInForce?: (
    id: string,
    inTime: (answer: Promise<unknown>) => Promise<{ readonly answer: unknown } | undefined>,
  ) => Promise<readonly AskPart[] | RulesNotKept | "again" | undefined>;
  /** Whether it goes on with the conversation `id` in another folder (`AcpAgent.otherFolder`). */
  readonly otherFolder?: (id: string) => Promise<boolean | undefined>;
  /** Whether it says it doesn't have the conversation `id` (`AcpAgent.gone`). */
  readonly gone?: (id: string) => Promise<boolean>;
  /**
   * What its open question about the call `callId` says it is for (`AcpAgent.openQuestion`); none
   * once it was refused there, with the bot told why.
   */
  readonly openQuestion?: (id: string, callId: string) => Promise<string | undefined>;
  /**
   * Tells it that the person said no to the call `callId`, with the reason that lets it go on
   * (`AcpAgent.saysNo`). The ordinary no follows, also when it fails.
   */
  readonly refuse?: (id: string, callId: string) => Promise<void>;
}

/**
 * How long a retired program has to end before its replacement would start. One program on a
 * conversation at a time: past this, none is started, and the session closes.
 */
export const RETIRED_EXIT_MS = 10_000;

/** How long a close waits for its program to end: one still there after `LEAVE_MS` is ended. */
export const CLOSED_EXIT_MS = LEAVE_MS + 1_000;

/**
 * A setting written to a process that was retired before it answered: it may have taken effect
 * there, and is set again and confirmed on the new process before the next prompt.
 */
export class AcpRestartedError extends Error {
  override readonly name = "AcpRestartedError";
}

/** The mode whose rules the program was started with could not be set. */
class ModeNotTakenError extends Error {
  override readonly name = "ModeNotTakenError";
}

/** The effort a turn wanted could not be set; its message is the refusal's own. */
class EffortNotTakenError extends Error {
  override readonly name = "EffortNotTakenError";
}

/** What marks a refusal as one of the effort, which a question tells from one of its model. */
const EFFORT_REFUSED = { effort: true } as const;

/** The mark of a refusal that came as `error`: the effort's, or none. */
const refusedOf = (error: unknown) => (error instanceof EffortNotTakenError ? EFFORT_REFUSED : {});

const isRulesNotTaken = (
  failure: TurnFailure | undefined,
): failure is Extract<TurnFailure, { kind: "other" }> =>
  failure?.kind === "other" && failure.rulesNotTaken === true;

/** An id as error text shows it: quoted, any control character or line break escaped, kept short. */
export const shownId = (id: string): string =>
  JSON.stringify(id.length > 80 ? `${id.slice(0, 80)}…` : id);

const INSTRUCTIONS = mark("bot-instructions");

/** A conversation id no program gives: loaded only to learn whether the program is signed in. */
export const NO_CONVERSATION = "00000000-0000-4000-8000-000000000000";

/**
 * The command a turn's text would run in a program that reads its own commands from a prompt
 * (`OwnCommands`): the word after a "/" it starts with, space before it allowed, in lower case.
 * A path, with a "/" of its own in that word, is not one.
 */
export const ownCommandIn = (words: string): string | undefined =>
  /^\s*\/([^\s/]+)(?=\s|$)/u.exec(words)?.[1]?.toLowerCase();

interface Turn {
  readonly id: string;
  readonly updates: TurnUpdates;
  /** The calls whose question isn't shown: it is being looked up, or came behind the answer. */
  readonly lookingUp: Set<string>;
  /** Its prompt was sent: updates from now on are its own. */
  dispatched: boolean;
  /** How its prompt was answered: of what the program sends then, little may still be its own. */
  answered: "finished" | "over" | undefined;
  /** The read with its answer is over: what the conversation has cost by now isn't its own. */
  costKept: boolean;
  /** `session/cancel` was sent. */
  stopping: boolean;
  /** Stop was asked before its prompt was sent: nothing more is written or sent for it. */
  stopWanted: boolean;
  /** How often its program was heard from since its prompt was sent. */
  heard: number;
  /** The model confirmed when its prompt was sent, as it was then. */
  choice?: string;
  /** Why its program said it can't go on, while it hasn't; `echo` came as the update `echoed`. */
  failing?: SaidFailure & { echoed?: Record<string, unknown> };
  readonly ended: Promise<void>;
  readonly settle: () => void;
}

const newTurn = (id: string, question?: QuestionChunk): Turn => {
  let settle = () => {};
  const ended = new Promise<void>((resolve) => (settle = resolve));
  return {
    id,
    updates: new TurnUpdates(id, question),
    lookingUp: new Set(),
    dispatched: false,
    answered: undefined,
    costKept: false,
    stopping: false,
    stopWanted: false,
    heard: 0,
    ended,
    settle,
  };
};

type Ending = { outcome: "finished" | "stopped" } | { failure: TurnFailure };

/** What a turn runs on, setting by setting; a value left out is not asked for. */
type Wanted = readonly (readonly [SettingName, string | undefined])[];

export class AcpSession implements AgentSession {
  readonly #agent: AcpAgent;
  #process: AgentProcess;
  readonly #input: OpenSessionInput;
  readonly #clock: Clock;
  #rpc: AcpRpc;
  /** Makes the program's next start ready, for a retired process, then starts it when called. */
  readonly #restart: (() => Promise<() => StartedProgram>) | undefined;
  #reports: StartedProgram["reports"];
  #freeLimit: StartedProgram["freeLimit"];
  #rulesInForce: StartedProgram["rulesInForce"];
  #openQuestion: StartedProgram["openQuestion"];
  #refuse: StartedProgram["refuse"];
  /** What the bot does without while it asks first, as its program said last. */
  #without: readonly AskPart[] = [];
  /** Asked once, as the first program takes up the conversation. */
  readonly #otherFolder: StartedProgram["otherFolder"];
  #gone: StartedProgram["gone"];
  #version = "";
  /**
   * The model the program was started held to, as it was then: undefined for an agent that is
   * not held to one; null when none was chosen, and the process only shows what can be chosen.
   */
  readonly #heldTo: string | null | undefined;
  /** The opening of the conversation on a new process, while the old one is retired. */
  #restoring: Promise<void> | null = null;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #asks = new OpenAsks();
  #secrets: Secrets;
  #state: SessionEvent = { type: "session", status: "starting" };
  #capabilities: AgentCapabilitiesV1 = {};
  #sessionId: string | null = null;
  /** The conversation went on from the one it was asked to resume, not a new one. */
  #resumed = false;
  #settings: SessionSettings = {};
  /** Told once a model setting is heard, while a conversation that opened without one waits. */
  #modelHeard: (() => void) | null = null;
  /** The bot's instructions, still to go with this process's first prompt. */
  #instructions: string | undefined;
  #turn: Turn | null = null;
  #unheard: AgentEvent[] = [];
  /** The settings being written, one after another: a later write waits for those before it. */
  #writing: Promise<unknown> = Promise.resolve();
  #inFlight = 0;
  /** Which process is current: a write belongs to the process it went to, and counts only there. */
  #generation = 0;
  /** Settings written to the current process and not answered yet. */
  #writes = 0;
  /** How many modes were chosen: a write's outcome is the mode only if none was chosen since. */
  #modeChoices = 0;
  /** A mode chosen while a turn ran, told to its caller only once a later write confirms it. */
  #modeWaiting: {
    readonly value: string;
    readonly before: string | undefined;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  } | null = null;
  /** The session is closing, or a restore failed: no turn starts from here. */
  #notReady = false;
  /** The end of the program this session stopped as it closed, or `CLOSED_EXIT_MS` of waiting. */
  #stopped: Promise<unknown> | undefined;
  /** How many `config_option_update`s arrived: an answer to a set they overtook is older. */
  #configUpdates = 0;
  /** The session's mode as the person chose it, set again before each prompt. */
  #mode: string | undefined;

  constructor(
    agent: AcpAgent,
    started: StartedProgram,
    input: OpenSessionInput,
    clock?: Clock,
    restart?: () => Promise<() => StartedProgram>,
    heldTo?: string | null,
  ) {
    this.#agent = agent;
    this.#process = started.process;
    // A copy: a later change to the caller's object changes nothing here.
    this.#input = { ...input, env: { ...input.env } };
    this.#heldTo = heldTo;
    this.#clock = clock ?? SYSTEM_CLOCK;
    this.#restart = restart;
    this.#mode = input.mode;
    this.#reports = started.reports;
    this.#freeLimit = started.freeLimit;
    this.#rulesInForce = started.rulesInForce;
    this.#openQuestion = started.openQuestion;
    this.#refuse = started.refuse;
    this.#otherFolder = started.otherFolder;
    this.#gone = started.gone;
    this.#secrets = this.#secretsWith(started.secret);
    this.#rpc = this.#connect(started.process);
  }

  #secretsWith(own: string | undefined): Secrets {
    const { toolServer, secrets } = this.#input;
    return new Secrets([toolServer?.bearerToken, own, ...(secrets ?? [])]);
  }

  /** The protocol over `process`; it reaches the session only while it is the current one. */
  #connect(process: AgentProcess): AcpRpc {
    return new AcpRpc(
      this.#agent.name,
      process.transport,
      {
        notification: (method, params) => this.#onNotification(method, params),
        request: (id, method, params) => this.#onRequest(id, method, params),
        exit: (exit) => this.#onExit(exit),
      },
      this.#clock,
    );
  }

  /** The conversation's own id, once one is open. */
  get conversationId(): string | undefined {
    return this.#sessionId ?? undefined;
  }

  /** What the agent offers to set, as it last said. */
  get settings(): SessionSettings {
    return this.#settings;
  }

  /** The handshake, then a new, loaded or resumed conversation. */
  async open(version: string): Promise<void> {
    this.#version = version;
    try {
      await this.#handshake();
      const { gone } = await this.#startConversation();
      this.#resumed = Boolean(this.#input.resumeSessionId) && !gone;
      await this.#lateModel();
      if (this.#isClosed()) throw new ProgramEndedError("the session was closed");
      const model = this.#settings.model?.current;
      this.#emit({
        type: "session",
        status: "ready",
        agentSessionId: this.#sessionId!,
        ...(gone ? { conversationGone: true as const } : {}),
        ...(model === undefined ? {} : { model }),
      });
    } catch (error) {
      await this.close();
      const safe = this.#error(error);
      throw error instanceof ProgramEndedError ? new ProgramEndedError(safe.message) : safe;
    }
  }

  /**
   * Whether the program is signed in, as its answer to loading a conversation that can't exist
   * says (`signInByLoad`): refused for want of a sign-in, it is not; not found, it is. Nothing is
   * opened, sent or kept, and the process ends after. Undefined for any other answer.
   */
  async signedIn(version: string): Promise<boolean | undefined> {
    this.#version = version;
    try {
      await this.#handshake();
      if (this.#capabilities.loadSession !== true) return undefined;
      const params = { sessionId: NO_CONVERSATION, cwd: this.#input.cwd, mcpServers: [] };
      this.#input.beforeActing?.();
      await this.#rpc.request<unknown>("session/load", params);
      return undefined;
    } catch (error) {
      if (!(error instanceof AcpRpcError)) return undefined;
      if (error.code === ACP_ERRORS.authRequired) return false;
      return error.code === ACP_ERRORS.resourceNotFound ? true : undefined;
    } finally {
      await this.close();
    }
  }

  /** `initialize`, and the agent's capabilities, on the current process. */
  async #handshake(): Promise<void> {
    const init = await this.#rpc.request<InitializeResult>("initialize", {
      protocolVersion: Math.max(...ACP_VERSIONS),
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...(this.#agent.questionForm ? { elicitation: { form: {} } } : {}),
        ...(this.#agent.failureEvent && { _meta: this.#agent.failureEvent.subscribe }),
      },
      clientInfo: { name: "clawtrate", title: "Clawtrate", version: this.#version },
    });
    if (negotiatedVersion(init?.protocolVersion) === undefined) {
      const said = JSON.stringify(init?.protocolVersion ?? null);
      throw new Error(
        `${this.#agent.name} answered with ACP version ${said}; Clawtrate speaks version ${ACP_VERSIONS.join(", ")}`,
      );
    }
    this.#capabilities = isRecord(init.agentCapabilities) ? init.agentCapabilities : {};
    this.#checkName(init);
    this.#checkVersion(init);
  }

  /** Refuses a program that gives itself another name than the agent's own (`handshakeName`). */
  #checkName(init: InitializeResult) {
    const { handshakeName, name, program } = this.#agent;
    if (handshakeName === undefined) return;
    const said = isRecord(init.agentInfo) ? text(init.agentInfo.name) : undefined;
    if (said === handshakeName) return;
    throw new Error(
      `The \`${program}\` started for ${name} didn't answer as ${name}, so nothing more was sent to it`,
    );
  }

  /** Refuses a program whose reported version this adapter was not proven on, before any context. */
  #checkVersion(init: InitializeResult) {
    const { majors, name } = this.#agent;
    if (majors === undefined) return;
    const version = isRecord(init.agentInfo) ? text(init.agentInfo.version) : undefined;
    const major = version === undefined ? undefined : majorOf(version);
    if (major !== undefined && majors.includes(major)) return this.#reports?.(version!);
    if (version !== undefined) refuseUntried(name, version, majors, false);
    const proven = majors.map((each) => `${each}.x`).join(" or ");
    const said = version === undefined ? "no version it can be read by" : `version ${version}`;
    throw new UnsupportedVersionError(
      `${name} reports ${said}; only ${name} ${proven} is supported here, so nothing was sent to it`,
      version,
    );
  }

  /**
   * Ends the current process for good, before anything else happens: nothing it says reaches the
   * session again, and no setting it reported counts. The same conversation is then opened on a
   * new process; once, as nothing loops.
   */
  #retire() {
    if (this.#restoring || this.#state.status === "closed") return;
    const old = this.#process;
    // Heard from before it is asked to stop: an exit can come at once.
    const ended = exitOf(old);
    this.#generation += 1;
    this.#writes = 0;
    this.#rpc.detach();
    old.stop();
    this.#forgetAll();
    // In place before anything is heard, so a turn started from the event below waits for it. The
    // new process starts a moment later, so a close from what follows (a turn's end) still wins.
    this.#restoring = Promise.resolve()
      .then(() => this.#restore(ended))
      .finally(() => (this.#restoring = null));
    this.#emit(this.#retiredEvent("starting"));
  }

  /**
   * The same conversation on a new process, by load or resume as the new process offers, its
   * settings read afresh from that answer. When it cannot be, the session closes: no new
   * conversation is started, and nothing is resent.
   */
  async #restore(ended: Promise<true>): Promise<void> {
    const sessionId = this.#sessionId;
    let why: "exit" | undefined;
    try {
      if (!this.#restart || !sessionId) throw new Error("nothing to open again");
      if (this.#isClosed()) throw new Error("the session was closed");
      // One program on the conversation at a time: the old one has ended, within its time.
      const gone = await Promise.race([
        ended,
        this.#clock.sleep(RETIRED_EXIT_MS).then(() => false as const),
      ]);
      if (!gone) {
        why = "exit";
        throw new Error("the retired program did not end");
      }
      const start = await this.#restart();
      if (this.#isClosed()) throw new Error("the session was closed");
      const started = start();
      const { process, secret, reports, freeLimit, rulesInForce, openQuestion } = started;
      this.#process = process;
      this.#gone = started.gone;
      this.#reports = reports;
      this.#freeLimit = freeLimit;
      this.#rulesInForce = rulesInForce;
      this.#openQuestion = openQuestion;
      this.#refuse = started.refuse;
      this.#secrets = this.#secretsWith(secret);
      this.#rpc = this.#connect(this.#process);
      await this.#handshake();
      const caps = this.#capabilities;
      const method =
        caps.loadSession === true
          ? "session/load"
          : caps.sessionCapabilities?.resume != null
            ? "session/resume"
            : undefined;
      if (method === undefined) throw new Error("it no longer offers to load or resume");
      const { cwd } = this.#input;
      const params = { cwd, mcpServers: this.#toolServers(), ...this.#systemPrompt(), sessionId };
      this.#input.beforeActing?.();
      await this.#requestSetup(method, params);
      if (this.#isClosed()) throw new Error("the session was closed");
      await this.#lateModel();
      if (this.#isClosed()) throw new Error("the session was closed");
      const model = this.#settings.model?.current;
      this.#emit({
        type: "session",
        status: "ready",
        agentSessionId: sessionId,
        retired: true,
        ...(model === undefined ? {} : { model }),
      });
    } catch {
      this.#rpc.detach();
      this.#stop();
      // No turn may start from here: the one waiting ends, and the session closes.
      this.#notReady = true;
      this.#dropModeWaiting();
      if (this.#turn) this.#end(this.#turn, { failure: this.#notRestored(why) });
      this.#emit(this.#retiredEvent("closed"));
    }
  }

  /** Read afresh: a listener may have closed the session during a call. */
  #isClosed(): boolean {
    return this.#state.status === "closed";
  }

  #notRestored(why?: "exit"): TurnFailure {
    const agent = this.#agent.name;
    return {
      kind: "process_ended",
      message:
        why === "exit"
          ? `${agent} was restarted because its settings could not be confirmed, and the conversation was not opened again: its earlier program did not end in time`
          : `${agent} was restarted because its settings could not be confirmed, and the conversation could not be opened again`,
    };
  }

  /**
   * Record the session and its settings as the answer is read. A model update can follow in
   * the same read, before the request promise runs, and must see this id and win over this answer.
   */
  #requestSetup(method: "session/new" | "session/load" | "session/resume", params: unknown) {
    const updatesBefore = this.#configUpdates;
    return this.#rpc.request<SessionSetup>(method, params, (answer) => {
      const setup = isRecord(answer) ? answer : undefined;
      if (method === "session/new") this.#sessionId = text(setup?.sessionId) ?? null;
      // A load with no settings keeps only updates heard while opening, never the old process's.
      if (method === "session/new" || Array.isArray(setup?.configOptions) || setup?.models != null)
        this.#settings = readSettings(setup, this.#agent.settingIds);
      else if (this.#configUpdates === updatesBefore) this.#settings = {};
    });
  }

  /**
   * For an agent whose model setting can come after its conversation opens
   * (`modelSettingWaitMs`): waits that long at most for a `config_option_update` that gives one,
   * once the conversation opened without it.
   */
  async #lateModel(): Promise<void> {
    const wait = this.#agent.modelSettingWaitMs;
    if (wait === undefined || this.#settings.model !== undefined) return;
    await Promise.race([
      new Promise<void>((resolve) => (this.#modelHeard = resolve)),
      this.#clock.sleep(wait),
    ]);
    this.#modelHeard = null;
  }

  /** A retired process's session event: what is known now, and nothing of the old process. */
  #retiredEvent(status: "starting" | "closed"): SessionEvent {
    const sessionId = this.#sessionId;
    return {
      type: "session",
      status,
      retired: true,
      ...(sessionId === null ? {} : { agentSessionId: sessionId }),
    };
  }

  /**
   * Waits for a retired process's replacement, and only then: with none under way nothing is
   * awaited, so a check made after it still sees what arrives before the prompt. Fails when the
   * session is closed.
   */
  async #onCurrent(): Promise<void> {
    if (this.#restoring) await this.#restoring;
    if (this.#state.status === "closed") throw new Error("the session is closed");
  }

  /**
   * Sets the session's mode, as one of the values its mode setting lists. While a turn is starting
   * or running it is only kept, and the next turn sets and confirms it before its prompt.
   */
  async setMode(value: string): Promise<void> {
    const mode = this.#settings.mode;
    if (!mode) throw new Error(`${this.#agent.name} offers no mode to set`);
    if (!mode.values.includes(value)) throw new Error(this.#unlisted("mode", value));
    const choice = ++this.#modeChoices;
    // A choice made while a turn ran and not yet confirmed is replaced, and its caller told so.
    const earlier = this.#modeWaiting;
    this.#modeWaiting = null;
    earlier?.reject(
      new Error(
        `Another mode was chosen before ${this.#agent.name} confirmed the mode ${shownId(earlier.value)}`,
      ),
    );
    // While a turn is under way the mode is kept for the next one, which sets and confirms it;
    // the caller is told then, and never before.
    if (this.#turn) {
      const before = earlier ? earlier.before : this.#mode;
      this.#mode = value;
      return new Promise((resolve, reject) => {
        this.#modeWaiting = { value, before, resolve, reject };
      });
    }
    try {
      await this.#serially(async () => {
        if (this.#restoring || this.#state.status === "closed") await this.#onCurrent();
        await this.#set("mode", value);
      });
    } catch (error) {
      // Unanswered, or cut off by a restart, it may have taken effect: kept while still the latest
      // choice, and set again and confirmed before a prompt. Refused, it is not kept.
      const unknown = error instanceof AcpNoAnswerError || error instanceof AcpRestartedError;
      if (unknown && choice === this.#modeChoices) this.#mode = value;
      throw error;
    }
    // A choice made since it was written stays the one asked for.
    if (choice === this.#modeChoices) this.#mode = value;
  }

  /**
   * The mode chosen while a turn ran, as a later turn's write of it went: confirmed, its caller is
   * told so; refused, the choice is dropped (the mode chosen before is asked for again) and its
   * caller told why; unanswered or cut off, it is kept and its caller told it isn't confirmed.
   */
  #modeHeard(value: string | undefined, error?: unknown) {
    const waiting = this.#modeWaiting;
    if (waiting === null || waiting.value !== value) return;
    this.#modeWaiting = null;
    if (error === undefined) return waiting.resolve();
    const unknown = error instanceof AcpNoAnswerError || error instanceof AcpRestartedError;
    if (!unknown && this.#mode === value) this.#mode = waiting.before;
    waiting.reject(error instanceof Error ? error : new Error(String(error)));
  }

  /** A mode chosen while a turn ran, never confirmed: the session closed. */
  #dropModeWaiting() {
    const waiting = this.#modeWaiting;
    this.#modeWaiting = null;
    waiting?.reject(new Error("the session is closed"));
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    for (const notice of this.#unheard.splice(0)) listener(notice);
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput, question?: QuestionChunk): Promise<void> {
    // While a retired process is being replaced, a turn waits for the new one.
    const { status } = this.#state;
    const restoring = status === "starting" && this.#restoring !== null;
    const ready = !this.#notReady && (status === "ready" || restoring);
    if (!ready || !this.#sessionId) throw new Error("the session is not ready");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    const turn = newTurn(input.turnId, question);
    this.#turn = turn;
    this.#emit({ type: "turn_started", turnId: turn.id });
    // A command of the program's own could change what it does without asking: only one it names
    // as harmless is sent.
    const words = turnText(forConversation(input, this.#resumed), input.files);
    const allowed = commandsSent(this.#agent);
    const command = allowed === undefined ? undefined : ownCommandIn(words);
    if (command !== undefined && !allowed!.includes(command)) {
      const message = `${this.#agent.name} would run ${shownId(`/${command}`)} as one of its own commands, which a bot here doesn't run. Nothing was sent.`;
      return this.#end(turn, { failure: { kind: "other", message } });
    }
    const plan = this.#wanted(input);
    if ("refused" in plan) return this.#end(turn, { failure: plan.refused });
    // A set left unanswered retires the process before this turn ends; the next turn waits for
    // its replacement.
    const failed = await this.#serially(() => this.#applyChoice(plan.wanted, turn));
    // Stopped, or closed, while it was being set up.
    if (this.#turn !== turn) return;
    if (turn.stopWanted) return this.#end(turn, { outcome: "stopped" });
    // The next turn starts it anew: it reads its settings only then. One still loading goes on.
    if (isRulesNotTaken(failed) && !failed.stillLoading) {
      // Without the conversation it says no rules of it either.
      if (this.#asksGone(turn, failed) && (await this.#endedAsGone(turn, failed))) return;
      return this.#close({ failure: failed });
    }
    if (failed !== undefined) return this.#end(turn, { failure: failed });
    // Read after the settings it waited on.
    const may = refusalNow(this.#input);
    if (may !== undefined) {
      this.#end(turn, { failure: { kind: "other", message: may } });
      return void (await this.close());
    }
    // From here to the prompt's write nothing is awaited, so no update can come between them.
    const refused = this.#confirmed(plan.wanted);
    const mode = plan.wanted.find(([name]) => name === "mode")?.[1];
    if (refused !== undefined) {
      this.#modeHeard(mode, new Error(refused.message ?? "the mode could not be confirmed"));
      if (isRulesNotTaken(refused)) return this.#close({ failure: refused });
      return this.#end(turn, { failure: refused });
    }
    // In force as the prompt goes out: a mode chosen while the last turn ran is confirmed.
    this.#modeHeard(mode);
    // The model this prompt goes out on, kept as a value: what any later answer is about.
    const choice = plan.wanted.find(([name]) => name === "model")?.[1];
    if (choice !== undefined) turn.choice = choice;
    const prompt: TextBlock[] = [];
    const instructions = this.#instructions;
    if (instructions) {
      const words = guardMarks(instructions);
      prompt.push({ type: "text", text: `${INSTRUCTIONS.open}${words}${INSTRUCTIONS.close}` });
      this.#instructions = undefined;
    }
    // Every file is named by its path, for the agent to read with its own tools.
    prompt.push({ type: "text", text: words });
    // Looked at as it goes out, whoever wrote it and whatever stands before their words.
    const [first] = prompt;
    const plain = /^[\p{L}\p{N}]/u.test(prompt.map(({ text }) => text).join(""));
    if (readsWords(this.#agent) && !plain)
      prompt[0] = { ...first!, text: `${WORDS_LEAD}${first!.text}` };
    turn.dispatched = true;
    const params = { sessionId: this.#sessionId, prompt };
    // Whether Stop was sent before the answer was read: then the run is stopped, whatever end the
    // program names, as OpenCode can name an ordinary one. An error still says what went wrong.
    let stopped = false;
    const answered = (answer?: unknown) => {
      const ending = this.#ending(answer);
      const finished = "outcome" in ending && ending.outcome === "finished";
      turn.answered = finished ? "finished" : "over";
      stopped = turn.stopping;
    };
    // Opening settings can differ from the prompt's. Read the confirmed values before
    // any later update, and report them only for this prompt.
    const model = this.#settings.model?.current;
    const effort = this.#settings.effort?.current;
    // A question asked once has no run to show: a step behind its answer fails it as any other.
    const asked = this.#rpc.request<unknown>(
      "session/prompt",
      params,
      question ? undefined : answered,
    );
    if (model !== undefined) {
      this.#emit({
        type: "turn_settings",
        turnId: turn.id,
        model,
        ...(effort !== undefined && { effort }),
      });
    }
    asked.then(
      async (answer) => {
        turn.costKept = true;
        const ending: Ending = stopped
          ? { outcome: "stopped" }
          : this.#endingOf(turn, this.#ending(answer));
        // An older OpenCode ends the turn of a conversation it doesn't have like any other.
        if (turn.heard === 0 && "outcome" in ending && ending.outcome === "finished") {
          const message = `${this.#agent.name} doesn't have this conversation any more. Send your message again to go on with what's in this chat.`;
          const failure = { kind: "other", message } as const;
          if (this.#asksGone(turn, failure) && (await this.#endedAsGone(turn, failure))) return;
        }
        this.#end(turn, ending);
      },
      async (error: unknown) => {
        turn.costKept = true;
        // A prompt the agent refused may not be in its history: the next one carries them again.
        this.#instructions ??= instructions;
        const failure = turn.failing?.failure ?? this.#failure(error, turn.choice);
        if (error instanceof AcpRpcError && this.#asksGone(turn, failure)) {
          if (await this.#endedAsGone(turn, failure)) return;
        }
        this.#end(turn, { failure });
      },
    );
    void this.#watchLimit(turn);
  }

  /** Whether the program is asked if it still has the conversation, as `turn` ends in `failure`. */
  #asksGone(turn: Turn, { kind }: TurnFailure): boolean {
    return this.#gone !== undefined && !turn.stopping && kind !== "auth_required";
  }

  /**
   * Whether `turn`, which failed, is over: stopped meanwhile, or ended with the session, as the
   * program says it doesn't have the conversation any more. The next turn is another session's then.
   */
  async #endedAsGone(turn: Turn, failure: TurnFailure): Promise<boolean> {
    const gone = (await this.#gone?.(this.#sessionId!)) === true;
    if (this.#turn !== turn) return true;
    if (turn.stopWanted || turn.stopping) {
      this.#end(turn, { outcome: "stopped" });
      return true;
    }
    if (!gone) return false;
    const { message } = failure;
    this.#close({
      failure: {
        ...(failure.kind === "other" ? failure : { kind: "other", ...(message && { message }) }),
        conversationGone: true,
        ...(turn.heard > 0 && { acted: true }),
      },
    });
    return true;
  }

  /**
   * Ends `turn` once its program says the agent's own free models are used up: it would wait for
   * them in silence, for hours, and then go on by itself, so it is ended too. It is asked only
   * while the turn runs and has been quiet since the last look; no answer changes nothing.
   */
  async #watchLimit(turn: Turn): Promise<void> {
    const ask = this.#freeLimit;
    if (ask === undefined) return;
    const runs = () => this.#turn === turn && !turn.stopping;
    while (runs()) {
      const { heard } = turn;
      await this.#clock.sleep(LIMIT_ASK_MS);
      if (!runs()) return;
      if (turn.heard !== heard) continue;
      const limit = await ask(this.#sessionId!);
      if (limit === undefined || !runs() || turn.heard !== heard) continue;
      const { until } = limit;
      const failure: TurnFailure = {
        kind: "usage_limit",
        ...(until === undefined ? {} : { resetsAt: new Date(until).toISOString() }),
        free: true,
        message: `${this.#agent.name}'s free models are used up for now.`,
      };
      return this.#close({ failure });
    }
  }

  async steerTurn(): Promise<void> {
    throw new Error(`${this.#agent.name} cannot take words into a running turn`);
  }

  /** Resolves once the turn has ended: its agent answered, or was ended for not answering. */
  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.dispatched) turn.stopWanted = true;
    if (!turn.dispatched && this.#writes > 0) {
      // What has already arrived is read first: a write answered by now was answered.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.#turn !== turn) return;
      // A write still unanswered may be applied later, in an order nothing proves: the process
      // is retired before the turn is said to have stopped.
      if (!turn.dispatched && this.#writes > 0) this.#retire();
    }
    // Before its prompt is sent it ends now, and no further setting is written for it.
    if (!turn.dispatched) return this.#end(turn, { outcome: "stopped" });
    if (!turn.stopping) {
      turn.stopping = true;
      this.#rpc.notify("session/cancel", { sessionId: this.#sessionId });
      // The protocol has the client answer what it still asks as cancelled.
      for (const reply of this.#asks.cancel(turn.id)) this.#rpc.respond(reply.id, reply.result);
      void this.#clock.sleep(CANCEL_WAIT_MS).then(() => {
        if (this.#turn === turn) this.#close({ outcome: "stopped" });
      });
    }
    return turn.ended;
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    this.#input.beforeActing?.();
    const { event, dismissed, reply, refused } = this.#asks.answer(input.requestId, input.answer);
    const turn = this.#turn;
    const callId = refused?.toolCallId;
    // What it writes on after a no is a message of its own, so the record says when it began.
    if (refused && turn) for (const each of turn.updates.finish()) this.#emit(each);
    if (reply && refused && turn && callId !== undefined && this.#refuse) {
      // Taken for good from here: it shows at once, and nothing below makes it another answer.
      this.#emit(event);
      return this.#sayNo(turn, reply, refused, callId, this.#refuse);
    }
    if (reply) this.#rpc.respond(reply.id, reply.result);
    this.#emit(event);
    for (const each of dismissed ?? []) this.#emit(each);
  }

  /** The person's no: with its reason over the program's own port first, then the ordinary one. */
  async #sayNo(
    turn: Turn,
    reply: { readonly id: RpcId; readonly result: unknown },
    ask: AcpAsk,
    callId: string,
    refuse: NonNullable<StartedProgram["refuse"]>,
  ): Promise<void> {
    const rpc = this.#rpc;
    // Until the program has it, its call may no more run than while the question was open.
    turn.lookingUp.add(callId);
    try {
      await refuse(this.#sessionId!, callId);
    } catch {
      // The reason didn't get there. The no itself still does.
    }
    turn.lookingUp.delete(callId);
    rpc.respond(reply.id, turn.stopping ? ask.cancelled : reply.result);
  }

  /**
   * Deletes the conversation from the agent's own list, where the agent offers that
   * (`sessionCapabilities.delete`); does nothing otherwise. For a conversation opened only to
   * read what it offers, before it is closed.
   */
  async remove(): Promise<void> {
    const id = this.#sessionId;
    if (id === null || this.#capabilities.sessionCapabilities?.delete == null) return;
    await this.#rpc.request("session/delete", { sessionId: id });
  }

  /**
   * Resolves once the program has ended too: until then it can hold the conversation and the bot's
   * folder. Another call waits for the same end.
   */
  async close(): Promise<void> {
    this.#close({ outcome: "stopped" });
    await this.#stopped;
  }

  /** Lets the program end by itself, once `answered` settles; one still there after that is ended. */
  #stop(answered?: Promise<unknown>) {
    const program = this.#process;
    // Heard from before it is asked to end: an exit can come at once.
    this.#stopped = Promise.race([exitOf(program), this.#clock.sleep(CLOSED_EXIT_MS)]);
    if (program.leave) program.leave(answered);
    else program.stop();
  }

  /** Ends the running turn as `ending` says, then the program and the session. */
  #close(ending: Ending) {
    if (this.#state.status === "closed" || this.#notReady) return;
    // Before anything a listener hears: no turn starts from here, and a restore under way finds
    // the session closed and ends its new process.
    this.#notReady = true;
    this.#dropModeWaiting();
    const turn = this.#turn;
    // It answers a cancelled prompt once it has ended what the turn's work runs.
    const answered = turn?.dispatched && this.#rpc.waiting ? answerOf(this.#process) : undefined;
    if (turn) {
      if (turn.dispatched && !turn.stopping)
        this.#rpc.notify("session/cancel", { sessionId: this.#sessionId });
      this.#end(turn, ending);
    }
    this.#rpc.detach();
    this.#stop(answered);
    this.#emit({ ...this.#state, status: "closed" });
  }

  async #startConversation(): Promise<{ gone: boolean }> {
    const { cwd, resumeSessionId } = this.#input;
    const caps = this.#capabilities;
    const params = { cwd, mcpServers: this.#toolServers(), ...this.#systemPrompt() };
    if (resumeSessionId) {
      this.#sessionId = resumeSessionId;
      const method =
        caps.loadSession === true
          ? "session/load"
          : caps.sessionCapabilities?.resume != null
            ? "session/resume"
            : undefined;
      if (method === undefined)
        throw new Error(`${this.#agent.name} does not offer to load or resume a conversation`);
      this.#input.beforeActing?.();
      try {
        await this.#requestSetup(method, {
          ...params,
          sessionId: resumeSessionId,
        });
        // One the program goes on with in another folder is left as it is, for a new one in this.
        if (!(await this.#isElsewhere(resumeSessionId))) return { gone: false };
      } catch (error) {
        if (!(error instanceof AcpRpcError)) throw error;
        // Any other error is one only while the program doesn't say itself that it has none.
        if (error.code !== ACP_ERRORS.resourceNotFound && !(await this.#gone?.(resumeSessionId)))
          throw error;
      }
    }
    this.#input.beforeActing?.();
    await this.#requestSetup("session/new", params);
    if (!this.#sessionId) throw new Error(`${this.#agent.name} started no conversation`);
    return { gone: Boolean(resumeSessionId) };
  }

  /** Whether the program goes on with the conversation `id` in another folder, as far as it says. */
  async #isElsewhere(id: string): Promise<boolean> {
    if (this.#otherFolder === undefined) return false;
    for (let tries = 0; tries < RULES_TRIES; tries += 1) {
      const other = await this.#otherFolder(id);
      if (other !== undefined) return other;
    }
    return false;
  }

  /** The engine's tools, over HTTP when the agent takes that; none otherwise, said in a notice. */
  #toolServers(): McpServerHttp[] {
    const server = this.#input.toolServer;
    // A process with no model chosen gets no tools.
    if (!server || this.#heldTo === null) return [];
    if (this.#capabilities.mcpCapabilities?.http !== true) {
      this.#emit({
        type: "notice",
        notice: { kind: "tool_server_failed", name: TOOL_SERVER_NAME },
      });
      return [];
    }
    const authorization = { name: "Authorization", value: `Bearer ${server.bearerToken}` };
    return [{ type: "http", name: TOOL_SERVER_NAME, url: server.url, headers: [authorization] }];
  }

  /**
   * The bot's instructions with the session, when the agent takes them; otherwise they go ahead
   * of this process's first prompt, as the protocol has no other way to give them.
   */
  #systemPrompt(): { systemPrompt?: { mode: "append"; content: TextBlock[] } } {
    const { instructions } = this.#input;
    // A process with no model chosen gets no instructions either.
    if (!instructions || this.#heldTo === null) return {};
    if (this.#capabilities.sessionCapabilities?.systemPrompt == null) {
      this.#instructions = instructions;
      return {};
    }
    return { systemPrompt: { mode: "append", content: [{ type: "text", text: instructions }] } };
  }

  /**
   * What a turn runs on, or why it cannot run: the session's mode; the turn's model, else the
   * session's (a bound agent runs on the session's alone, as its process is held to it); the
   * turn's effort, else the session's. With no model anywhere, nothing is sent.
   */
  #wanted(input: TurnInput): { wanted: Wanted } | { refused: TurnFailure } {
    const agent = this.#agent.name;
    const refused = (message: string) => ({ refused: { kind: "model_refused" as const, message } });
    const { choice } = input;
    const fast = choice === undefined ? this.#input.fast : choice.fast;
    if (fast === true) return refused(`${agent} has no faster mode`);
    const held = this.#heldTo;
    if (held === null)
      return refused(
        `${agent} was started with no model chosen, so it only shows what can be chosen. Nothing was sent: a model needs a new session.`,
      );
    const model = choice?.model ?? held ?? this.#input.model;
    if (model === undefined) return refused(`No model is chosen for ${agent}, so nothing was sent`);
    if (held !== undefined && model !== held)
      return refused(
        `${agent} is held to ${shownId(held)} in this process: ${shownId(model)} needs a new session`,
      );
    // The mode first: a mode, like an effort, can change the model.
    return {
      wanted: [
        ["mode", this.#mode],
        ["model", model],
        ["effort", choice?.effort ?? this.#input.effort],
      ],
    };
  }

  /**
   * What the bot does without, once the program says it runs by the rules it was started with, or
   * that it doesn't. Asked again when it doesn't answer, while the turn is the one. Once a turn it is
   * started again for them. While it is loading the turn waits `LOADING_MS` in all.
   */
  async #byItsRules(wanted: Wanted, turn: Turn): Promise<readonly AskPart[] | RulesNotKept> {
    if (this.#rulesInForce === undefined) return [];
    let over: Promise<void> | undefined;
    const inTime = async (answer: Promise<unknown>) => {
      over ??= Promise.race([this.#clock.sleep(LOADING_MS), turn.ended]);
      let waits = true;
      let said = false;
      const says = (loading: boolean) => {
        if (this.#turn !== turn) return;
        said = loading;
        this.#emit({ type: "loading", turnId: turn.id, loading });
      };
      void this.#clock.sleep(LOADING_SAID_MS).then(() => waits && says(true));
      const loaded = answer.then((given) => ({ answer: given }));
      const inTheEnd = await Promise.race([loaded, over.then(() => undefined)]);
      waits = false;
      if (said) says(false);
      return inTheEnd;
    };
    let again = false;
    for (let tries = 0; tries < RULES_TRIES; tries += 1) {
      if (this.#turn !== turn || turn.stopWanted) return [];
      const inForce = await this.#rulesInForce(this.#sessionId!, inTime);
      if (inForce === "again") {
        if (this.#turn !== turn || turn.stopWanted) return [];
        if (again) return false;
        again = true;
        tries = -1;
        this.#retire();
        await this.#onCurrent();
        await this.#setEach(wanted, turn);
        continue;
      }
      if (inForce !== undefined) return inForce;
    }
    return false;
  }

  #rulesNotTaken(why?: RulesNotKept): TurnFailure {
    const message = `${this.#agent.name} didn't take the rules for Ask before changes, so nothing was sent. Try again.`;
    return { kind: "other", rulesNotTaken: true, ...why, message };
  }

  /** Sets what the turn runs on where the agent says otherwise; the refusal when it cannot. */
  async #applyChoice(wanted: Wanted, turn: Turn): Promise<TurnFailure | undefined> {
    try {
      if (this.#restoring || this.#state.status === "closed") await this.#onCurrent();
      await this.#setEach(wanted, turn);
      // An older agent's model list is not updated by a write: its model is known again only from
      // a new load. Once a turn, the conversation is opened again on a new process for it.
      const model = wanted.find(([name]) => name === "model")?.[1];
      const listed = this.#settings.model;
      const unknown = listed?.route === "model-list" && listed.current === undefined;
      // Only for the turn still under way: a stopped one starts nothing.
      if (this.#turn === turn && !turn.stopWanted && model !== undefined && unknown) {
        this.#retire();
        if (this.#restoring || this.#state.status === "closed") await this.#onCurrent();
        await this.#setEach(wanted, turn);
      }
      const parts = await this.#byItsRules(wanted, turn);
      if (!(parts instanceof Array)) return this.#rulesNotTaken(parts);
      this.#without = parts;
      // Said before each prompt; the engine's chat says it once (`turn.asks-without`).
      if (parts.length > 0) this.#emit({ type: "notice", notice: { kind: "asks_without", parts } });
    } catch (error) {
      const { message } = this.#error(error);
      if (error instanceof AcpNoAnswerError)
        return { kind: "no_answer", step: error.step, message };
      if (error instanceof ModeNotTakenError) return this.#rulesNotTaken();
      return { kind: "model_refused", message, ...refusedOf(error) };
    }
    return undefined;
  }

  /**
   * Writes each wanted value the agent says otherwise of, in order, while the turn is the one. An
   * older agent's model list is never written: its model is checked before the prompt.
   */
  async #setEach(wanted: Wanted, turn: Turn): Promise<void> {
    for (const [name, chosen] of wanted) {
      if (this.#turn !== turn || turn.stopWanted) return;
      const value = chosen ?? (name === "mode" ? this.#insteadOfGone() : undefined);
      if (name === "model" && this.#settings.model?.route === "model-list") continue;
      if (value === undefined || value === this.#settings[name]?.current) continue;
      try {
        await this.#set(name, value);
      } catch (error) {
        if (name === "mode") this.#modeHeard(value, error);
        const unknown = error instanceof AcpNoAnswerError || error instanceof AcpRestartedError;
        if (name === "mode" && this.#rulesInForce !== undefined && !unknown)
          throw new ModeNotTakenError();
        if (name === "effort" && !unknown)
          throw new EffortNotTakenError(error instanceof Error ? error.message : String(error));
        throw error;
      }
      if (name === "mode") this.#modeHeard(value);
    }
  }

  /**
   * The mode a conversation goes on in when the one it is in is gone, for a program that has a
   * mode of its own for one permission mode and not for another: the first it offers.
   */
  #insteadOfGone(): string | undefined {
    const { mode } = this.#settings;
    if (this.#agent.sessionModes === undefined || mode?.current === undefined) return undefined;
    return mode.values.includes(mode.current) ? undefined : mode.values[0];
  }

  /**
   * Whether each wanted value is in force and still listed, as the agent last said: a later
   * setting can change an earlier one, as an effort can reset the model, and a value in force can
   * stop being offered. Called with nothing awaited between it and the prompt's write.
   */
  #confirmed(wanted: Wanted): TurnFailure | undefined {
    for (const [name, value] of wanted) {
      if (value === undefined) continue;
      const setting = this.#settings[name];
      const inForce = setting?.current === value && setting.values.includes(value);
      if (name === "mode" && this.#rulesInForce !== undefined && !inForce)
        return this.#rulesNotTaken();
      if (setting?.route === "model-list" && setting.current !== value)
        return {
          kind: "model_refused",
          message:
            setting.current === undefined
              ? `${this.#agent.name} names its model only when a conversation opens, and changing its other settings left the model unconfirmed even after opening it again. Nothing was sent. Keep the mode it opens in to use it.`
              : `${this.#agent.name} cannot confirm a model chosen through its model list`,
        };
      const of = name === "effort" ? EFFORT_REFUSED : {};
      if (setting?.current !== value)
        return {
          kind: "model_refused",
          message: this.#unconfirmed(name, value, setting?.current),
          ...of,
        };
      if (!setting.values.includes(value))
        return { kind: "model_refused", message: this.#unlisted(name, value), ...of };
    }
    return undefined;
  }

  /**
   * Sets one setting, and takes it as set only when the agent says so: in its answer, or in a
   * `config_option_update`. An answer that an update overtook is older than it and is not read.
   */
  async #set(name: SettingName, value: string): Promise<void> {
    const setting = this.#settings[name];
    const agent = this.#agent.name;
    if (!setting) throw new Error(`${agent} offers no ${name} to set`);
    if (setting.route === "model-list")
      throw new Error(`${agent} cannot confirm a ${name} chosen through its model list`);
    if (!setting.values.includes(value)) throw new Error(this.#unlisted(name, value));
    const { method, params } = settingRequest(this.#sessionId!, setting.route.configId, value);
    const updatesBefore = this.#configUpdates;
    // Nothing updates an older agent's model list: once any setting is sent, its model is unknown.
    this.#forget(this.#settings.model?.route === "model-list" ? "model" : undefined);
    let answer: SessionSetup | null;
    const generation = this.#generation;
    const restarted = () =>
      new AcpRestartedError(
        `${agent} was restarted before it confirmed the ${name} ${shownId(value)}; it is set again and confirmed before the next prompt`,
      );
    this.#writes += 1;
    try {
      answer = await this.#rpc.request<SessionSetup | null>(method, params);
    } catch (error) {
      // Its process was retired while it waited (a Stop, or another write): not confirmed.
      if (generation !== this.#generation) throw restarted();
      // It may have taken the value without saying so, and a mode or an effort can move the
      // model: none of them is known until each is set again and confirmed.
      this.#forgetAll();
      // Unanswered, it may still be applied after a later write: the process is retired now,
      // before the caller hears of it.
      if (error instanceof AcpNoAnswerError) this.#retire();
      throw error;
    } finally {
      // Only its own process's count: a retired process's writes are no longer counted.
      if (generation === this.#generation) this.#writes -= 1;
    }
    if (generation !== this.#generation) throw restarted();
    if (
      this.#configUpdates === updatesBefore &&
      isRecord(answer) &&
      Array.isArray(answer.configOptions)
    )
      this.#take(readSettings(answer, this.#agent.settingIds));
    const current = this.#settings[name]?.current;
    if (current !== value) {
      this.#forgetAll();
      throw new Error(this.#unconfirmed(name, value, current));
    }
  }

  /** Runs `write` once every setting written before it is answered; at once when none is. */
  #serially<T>(write: () => Promise<T>): Promise<T> {
    const run = this.#inFlight === 0 ? write() : this.#writing.then(write);
    this.#inFlight += 1;
    this.#writing = run.then(
      () => void (this.#inFlight -= 1),
      () => void (this.#inFlight -= 1),
    );
    return run;
  }

  /** Takes what the agent says of its settings; a config option list says nothing of a model list. */
  #take(told: SessionSettings) {
    const listed = this.#settings.model?.route === "model-list" ? this.#settings.model : undefined;
    this.#settings = listed && !told.model ? { ...told, model: listed } : told;
  }

  #forgetAll() {
    for (const name of ["mode", "model", "effort"] as const) this.#forget(name);
  }

  /** The setting's value is no longer known: the next turn sets it again and confirms it. */
  #forget(name: SettingName | undefined) {
    const setting = name === undefined ? undefined : this.#settings[name];
    if (!setting || setting.current === undefined) return;
    const { current: _, ...unknown } = setting;
    this.#settings = { ...this.#settings, [name!]: unknown };
  }

  #unlisted(name: SettingName, value: string): string {
    return `${this.#agent.name} does not list the ${name} ${shownId(value)}`;
  }

  #unconfirmed(name: SettingName, value: string, current: string | undefined): string {
    const says = current === undefined ? "none" : shownId(current);
    return `${this.#agent.name} did not confirm the ${name} ${shownId(value)}; it says ${says}`;
  }

  /** How `turn` ends by its program's own doing: once it said why it can't go on, that is why. */
  #endingOf({ failing }: Turn, ending: Ending): Ending {
    return failing === undefined ? ending : { failure: failing.failure };
  }

  #ending(answer: unknown): Ending {
    const reason = isRecord(answer) ? answer.stopReason : undefined;
    if (reason === "end_turn") return { outcome: "finished" };
    if (reason === "cancelled") return { outcome: "stopped" };
    const said = typeof reason === "string" ? reason : "no reason";
    const message =
      reason === "refusal"
        ? `${this.#agent.name} refused to go on`
        : `${this.#agent.name} ended the turn early (${said})`;
    if (reason === "max_turn_requests")
      return { failure: { kind: "other", message, requestLimit: true } };
    return { failure: { kind: "other", message } };
  }

  /**
   * A refused prompt as a turn's failure. Only the protocol's own code says a sign-in is needed,
   * and then for the model the prompt went out on, `choice`; words alone never say it.
   */
  #failure(error: unknown, choice?: string): TurnFailure {
    const { message } = this.#error(error);
    if (error instanceof AcpRpcError && error.code === ACP_ERRORS.authRequired)
      return {
        kind: "auth_required",
        ...(choice === undefined ? {} : { choice }),
        message,
        ...(this.#without.includes("plugins") && { withoutPlugins: true }),
      };
    if (error instanceof AcpNoAnswerError) return { kind: "no_answer", step: error.step, message };
    return { kind: "other", message };
  }

  #onNotification(method: string, params: unknown) {
    if (!isRecord(params)) return;
    // One session a process: another session's updates are not this one's.
    if (params.sessionId !== this.#sessionId) return;
    const { failureEvent } = this.#agent;
    if (method === failureEvent?.method && this.#turn?.dispatched) {
      const said = failureEvent.read(params);
      if (said !== undefined) this.#turn.failing = { ...said };
      return;
    }
    if (method !== "session/update") return;
    const update = params.update;
    if (!isRecord(update)) return;
    if (update.sessionUpdate === "config_option_update") {
      this.#configUpdates += 1;
      this.#take(readSettings(update, this.#agent.settingIds));
      if (this.#settings.model !== undefined) this.#modelHeard?.();
    }
    // It left its mode by itself: the next turn sets it again and confirms it before its prompt.
    // One held to a mode's rules doesn't go on in another (below).
    if (update.sessionUpdate === "current_mode_update") {
      const { mode } = this.#settings;
      const current = text(update.currentModeId);
      this.#forget("mode");
      if (mode && current !== undefined)
        this.#settings = { ...this.#settings, mode: { ...mode, current } };
    }
    const turn = this.#turn;
    // Nothing said outside a prompt belongs to a turn: a late update after one ended, and what the
    // agent replays while it loads a conversation (no turn exists until it is loaded), are dropped.
    if (!turn?.dispatched) return;
    if (this.#rulesInForce !== undefined && this.#settings.mode?.current !== this.#input.mode) {
      const message = `${this.#agent.name} stopped following the rules for Ask before changes, so this run ended. Send your message again.`;
      return this.#close({ failure: { kind: "other", rulesLeft: true, message } });
    }
    turn.heard += 1;
    const { failing } = turn;
    if (failing !== undefined && WORK_UPDATES.has(update.sessionUpdate)) {
      const { echo, echoed } = failing;
      // The failure is said as one: not in the reply too.
      if (echo !== undefined && chunkText(update)?.trim() === echo.trim()) {
        failing.echoed = update;
        return;
      }
      // Before the answer it went on after all, so what it said stands as it came. Behind it,
      // nothing goes on, and a late word leaves the failure as it is.
      if (turn.answered === undefined) {
        delete turn.failing;
        if (echoed) for (const event of this.#shown(turn, echoed)) this.#emit(event);
      }
    }
    for (const event of this.#shown(turn, update)) this.#emit(event);
    const ran = this.#agent.waitsForAnswer ? ranCall(update) : undefined;
    if (ran === undefined || this.#turn !== turn) return;
    if (!this.#asks.waitsOn(ran) && !turn.lookingUp.has(ran)) return;
    const message = `${this.#agent.name}'s question could no longer be answered, so its run ended.`;
    this.#close({ failure: { kind: "other", message } });
  }

  /**
   * What `update` shows in `turn`: all of it before the answer. Behind it, what the conversation has
   * cost so far, in the same read, and of a finished turn its words and how a step that shows
   * already ended. OpenCode before 1.19 can answer before its own last words are out, and the end
   * of a reply lost is worse than a few words too many. A cost that comes later is in the next
   * turn's.
   *
   * Once the next prompt is out, late words and steps join its turn: an update doesn't say which
   * prompt it is of. A message's id would tell some apart, but it is optional, and a program that
   * used one twice would lose a whole reply. The protocol has all of it sent before the answer.
   */
  #shown(turn: Turn, update: Record<string, unknown>): AgentEvent[] {
    const { answered, updates } = turn;
    if (answered === undefined) return updates.apply(update);
    if (update.sessionUpdate === "usage_update") return turn.costKept ? [] : updates.apply(update);
    if (answered !== "finished" || turn.stopping) return [];
    if (update.sessionUpdate === "agent_message_chunk") return updates.apply(update);
    return updates.endOf(update);
  }

  #onRequest(id: RpcId, method: string, params: unknown) {
    let ask: AcpAsk;
    if (method === "session/request_permission") {
      const { name, permissionKinds, askedFor } = this.#agent;
      ask = permissionAsk(params, name, permissionKinds, askedFor);
    } else if (method === "elicitation/create")
      ask = elicitationAsk(params, this.#agent.name, this.#agent.questionForm);
    else return this.#rpc.respondError(id, ACP_ERRORS.methodNotFound, `${method} is not supported`);
    const turn = this.#turn;
    const sessionId = isRecord(params) ? params.sessionId : undefined;
    // Nobody can answer it outside the running turn: declined at once, and said.
    const outside = () => {
      this.#rpc.respond(id, ask.cancelled);
      const text = `${this.#agent.name} asked something outside a turn: "${ask.parts[0]!.prompt}". It was declined.`;
      this.#emit({ type: "notice", notice: { kind: "warning", text } });
    };
    if (!turn?.dispatched || (sessionId !== undefined && sessionId !== this.#sessionId))
      return outside();
    // ACP's display title and optional locations can't establish what a grant would cover.
    if (method === "session/request_permission" && this.#input.workSettings !== undefined) {
      this.#rpc.respond(id, ask.cancelled);
      const text = `This computer couldn't check the access ${this.#agent.name} requested, so it declined.`;
      return this.#emit({ type: "notice", notice: { kind: "warning", text } });
    }
    const call = isRecord(params) && isRecord(params.toolCall) ? params.toolCall : undefined;
    const looks =
      call && this.#input.permissionMode === "ask" && this.#agent.openQuestion?.needed(call);
    if (turn.answered) {
      // It is no card, so nothing else says that the program had begun.
      turn.heard += 1;
      // Its call that runs all the same still ends the program, as while its question was open. A
      // stopping turn's is cancelled at once, unless it is one to look up.
      if (ask.toolCallId !== undefined && (looks || !turn.stopping))
        turn.lookingUp.add(ask.toolCallId);
      return outside();
    }
    if (looks) return void this.#lookUp(id, ask, turn, sessionId === undefined ? undefined : call);
    this.#show(id, ask, turn);
  }

  #show(id: RpcId, ask: AcpAsk, turn: Turn) {
    for (const event of this.#asks.add(id, ask, turn.id)) this.#emit(event);
    // A stopping turn's question is shown and answered as cancelled, as the protocol asks.
    if (turn.stopping)
      for (const reply of this.#asks.cancel(turn.id)) this.#rpc.respond(reply.id, reply.result);
  }

  /**
   * Shows a question about a file by what the program's own port says of it (`openQuestion`). One
   * whose file isn't told there is refused, and the bot and the person are told.
   */
  async #lookUp(id: RpcId, ask: AcpAsk, turn: Turn, call: Record<string, unknown> | undefined) {
    const rpc = this.#rpc;
    const callId = text(call?.toolCallId);
    if (callId !== undefined) turn.lookingUp.add(callId);
    const prompt =
      callId === undefined ? undefined : await this.#openQuestion?.(this.#sessionId!, callId);
    if (callId !== undefined) turn.lookingUp.delete(callId);
    if (this.#turn !== turn || turn.stopping) return rpc.respond(id, ask.cancelled);
    if (prompt !== undefined)
      return this.#show(id, { ...ask, parts: [{ ...ask.parts[0]!, prompt }] }, turn);
    this.#emit({ type: "notice", notice: { kind: "file_unsaid" } });
    // Refused here too: with no answer from the program's port, this is the no it hears.
    rpc.respond(id, ask.cancelled);
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    // Before anything a listener hears: no turn starts from here.
    this.#notReady = true;
    this.#dropModeWaiting();
    const turn = this.#turn;
    if (turn) {
      const message =
        exit.status === "success" ? undefined : programEndedWords(this.#agent.name, exit);
      // A turn the person stopped before its prompt went out ends as stopped, as asked.
      const ending: Ending =
        turn.stopWanted && !turn.dispatched
          ? { outcome: "stopped" }
          : { failure: { kind: "process_ended", ...(message ? { message } : {}) } };
      this.#end(turn, this.#endingOf(turn, ending));
    }
    this.#rpc.detach();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #end(turn: Turn, ending: Ending) {
    if (this.#turn !== turn) return;
    for (const reply of this.#asks.cancel(turn.id)) this.#rpc.respond(reply.id, reply.result);
    for (const event of turn.updates.finish()) this.#emit(event);
    this.#turn = null;
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit(
      "failure" in ending
        ? { type: "turn_ended", turnId: turn.id, outcome: "failed", failure: ending.failure }
        : { type: "turn_ended", turnId: turn.id, outcome: ending.outcome },
    );
    turn.settle();
  }

  /** An error for the caller, without a secret. A missed deadline keeps its kind and step. */
  #error(error: unknown): Error {
    if (error instanceof AcpNoAnswerError || error instanceof UntriedVersionError) return error;
    // Its type kept, and both its words and the version it quotes without a secret.
    if (error instanceof UnsupportedVersionError)
      return new UnsupportedVersionError(
        this.#secrets.text(error.message),
        error.version === undefined ? undefined : this.#secrets.text(error.version),
      );
    const message = error instanceof Error ? error.message : String(error);
    // A sign-in the agent says it needs keeps the protocol's code, which alone says so.
    if (error instanceof AcpRpcError && error.code === ACP_ERRORS.authRequired)
      return new AcpRpcError(error.code, this.#secrets.text(message));
    return new Error(this.#secrets.text(message));
  }

  /** Nothing follows the session's closed event, and no event shows a secret, even in part. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    let shown: AgentEvent;
    if (event.type === "message" && event.streaming) {
      const key = `${event.turnId}\0${event.id}`;
      const text = this.#secrets.streamedFor(key, event.text);
      const turnId = this.#secrets.text(event.turnId);
      const id = this.#secrets.text(event.id);
      shown =
        text === event.text && turnId === event.turnId && id === event.id
          ? event
          : { ...event, turnId, id, text };
    } else {
      if (event.type === "message") this.#secrets.endStream(`${event.turnId}\0${event.id}`);
      shown = this.#secrets.value(event);
    }
    this.#open.track(shown);
    if (shown.type === "session") this.#state = shown;
    if (shown.type === "notice" && this.#listeners.size === 0) {
      if (this.#unheard.length < UNHEARD_NOTICES) this.#unheard.push(shown);
      return;
    }
    for (const listener of [...this.#listeners]) listener(shown);
  }
}

/** The updates that say an agent works on. */
const WORK_UPDATES: ReadonlySet<unknown> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
]);

/** The words a piece of the reply adds; undefined for any other update. */
function chunkText({ sessionUpdate, content }: Record<string, unknown>): string | undefined {
  if (sessionUpdate !== "agent_message_chunk" || !isRecord(content)) return undefined;
  return content.type === "text" ? text(content.text) : undefined;
}

/** The id of the call `update` says has run, or shows the output of. */
function ranCall(update: Record<string, unknown>): string | undefined {
  if (update.sessionUpdate !== "tool_call_update") return undefined;
  const { status, content } = update;
  const shows = status === "in_progress" && Array.isArray(content) && content.length > 0;
  return status === "completed" || shows ? text(update.toolCallId) : undefined;
}

/** Resolves with the next answer `process` gives to a request of ours. */
const answerOf = (process: AgentProcess): Promise<void> =>
  new Promise((resolve) => {
    const off = process.transport.onFrame((frame) => {
      if (!isRecord(frame) || frame.id === undefined || frame.method !== undefined) return;
      off();
      resolve();
    });
  });
