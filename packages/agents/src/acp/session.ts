// One conversation with an ACP agent over one process of its program at a time.
//
// A setting the agent left unanswered may still be applied after a later one, in an order nothing
// proves: that process is retired at once (nothing it says reaches the session any more) and the
// same conversation is opened again on a new process, by load or resume, before anything else is
// written or prompted. Nothing is resent, and no new conversation is started in its place.
//
// A turn's events come only from updates that arrive while its prompt is in flight: a replay of
// the conversation while it loads, and anything said after a turn ended, belong to no turn and
// are dropped. Stop sends `session/cancel` and the turn ends when the agent answers its prompt,
// so its last updates land in the stopped turn and a next prompt is not sent before.

import type {
  AgentChoices,
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  TurnFailure,
  TurnInput,
} from "../adapter.ts";
import { UNHEARD_NOTICES } from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import { Secrets } from "../codex/scrub.ts";
import type { CodexProcess as AgentProcess } from "../codex/transport.ts";
import { turnText } from "../context.ts";
import { TOOL_SERVER_NAME } from "../engine-tools.ts";
import { guardMarks, mark } from "../marks.ts";
import { OpenWork } from "../settle.ts";
import type { ProgramExit } from "../transport.ts";
import { elicitationAsk, OpenAsks, permissionAsk, type AcpAsk } from "./asks.ts";
import {
  choicesOf,
  readSettings,
  settingRequest,
  type SessionSettings,
  type SettingName,
} from "./config.ts";
import type { AcpAgent } from "./launch.ts";
import {
  ACP_ERRORS,
  ACP_VERSIONS,
  isRecord,
  majorOf,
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
import { TurnUpdates } from "./updates.ts";

/** How long a stopped turn's agent has to answer its prompt before its program is ended. */
export const CANCEL_WAIT_MS = 15_000;

const INSTRUCTIONS = mark("bot-instructions");

interface Turn {
  readonly id: string;
  readonly updates: TurnUpdates;
  /** Its prompt was sent: updates from now on are its own. */
  dispatched: boolean;
  /** `session/cancel` was sent. */
  stopping: boolean;
  readonly ended: Promise<void>;
  readonly settle: () => void;
}

const newTurn = (id: string): Turn => {
  let settle = () => {};
  const ended = new Promise<void>((resolve) => (settle = resolve));
  return {
    id,
    updates: new TurnUpdates(id),
    dispatched: false,
    stopping: false,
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
  /** Starts the program again, for a retired process. */
  readonly #restart: (() => AgentProcess) | undefined;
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
  readonly #secrets: Secrets;
  #state: SessionEvent = { type: "session", status: "starting" };
  #capabilities: AgentCapabilitiesV1 = {};
  #sessionId: string | null = null;
  #settings: SessionSettings = {};
  /** The bot's instructions, still to go with this process's first prompt. */
  #instructions: string | undefined;
  /** The agent's settings as it last said them all, for what can be chosen. */
  #said: SessionSetup = {};
  /** The instructions the conversation holds, as they were given: given again only if they change. */
  #given: string | undefined;
  #turn: Turn | null = null;
  #unheard: AgentEvent[] = [];
  /** The settings being written, one after another: a later write waits for those before it. */
  #writing: Promise<unknown> = Promise.resolve();
  #inFlight = 0;
  /** How many `config_option_update`s arrived: an answer to a set they overtook is older. */
  #configUpdates = 0;
  /** The session's mode as the person chose it, set again before each prompt. */
  #mode: string | undefined;

  constructor(
    agent: AcpAgent,
    process: AgentProcess,
    input: OpenSessionInput,
    clock?: Clock,
    restart?: () => AgentProcess,
    heldTo?: string | null,
  ) {
    this.#agent = agent;
    this.#process = process;
    // A copy: a later change to the caller's object changes nothing here.
    this.#input = { ...input, env: { ...input.env } };
    this.#heldTo = heldTo;
    this.#clock = clock ?? SYSTEM_CLOCK;
    this.#restart = restart;
    this.#mode = input.mode;
    this.#secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    this.#rpc = this.#connect(process);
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

  /** What the agent offers to set, as it last said. */
  get settings(): SessionSettings {
    return this.#settings;
  }

  /** What can be chosen, with what the agent says is current, as it last said them all. */
  get choices(): AgentChoices {
    return choicesOf(this.#said);
  }

  /** The handshake, then a new, loaded or resumed conversation. */
  async open(version: string): Promise<void> {
    this.#version = version;
    try {
      await this.#handshake();
      const { setup, gone } = await this.#startConversation();
      const resumed = this.#input.resumeSessionId !== undefined && !gone;
      this.#given = resumed ? this.#input.instructionsGiven : undefined;
      this.#takeSetup(setup);
      this.#emit({
        type: "session",
        status: "ready",
        agentSessionId: this.#sessionId!,
        ...(gone ? { conversationGone: true as const } : {}),
        ...this.#readyFacts(),
      });
    } catch (error) {
      await this.close();
      throw this.#error(error);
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
    this.#checkVersion(init);
  }

  /** Refuses a program whose reported version this adapter was not proven on, before any context. */
  #checkVersion(init: InitializeResult) {
    const { majors, name } = this.#agent;
    if (majors === undefined) return;
    const version = isRecord(init.agentInfo) ? text(init.agentInfo.version) : undefined;
    const major = version === undefined ? undefined : majorOf(version);
    if (major !== undefined && majors.includes(major)) return;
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
    this.#rpc.detach();
    this.#process.stop();
    this.#forgetAll();
    this.#emit({ ...this.#state, status: "starting", retired: true });
    // Closed by a listener of that event: nothing is started again.
    if (this.#isClosed()) return;
    this.#restoring = this.#restore().finally(() => (this.#restoring = null));
  }

  /**
   * The same conversation on a new process, by load or resume as the new process offers, its
   * settings read afresh from that answer. When it cannot be, the session closes: no new
   * conversation is started, and nothing is resent.
   */
  async #restore(): Promise<void> {
    const sessionId = this.#sessionId;
    try {
      if (!this.#restart || !sessionId) throw new Error("nothing to open again");
      if (this.#isClosed()) throw new Error("the session was closed");
      this.#process = this.#restart();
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
      const setup = await this.#rpc.request<SessionSetup>(method, params);
      if (this.#isClosed()) throw new Error("the session was closed");
      // The same conversation: what it was given, it still holds.
      this.#takeSetup(setup);
      this.#emit({
        type: "session",
        status: "ready",
        agentSessionId: sessionId,
        retired: true,
        ...this.#readyFacts(),
      });
    } catch {
      this.#rpc.detach();
      this.#process.stop();
      if (this.#turn) this.#end(this.#turn, { failure: this.#notRestored() });
      this.#emit({ ...this.#state, status: "closed", retired: true });
    }
  }

  /** Read afresh: a listener may have closed the session during a call. */
  #isClosed(): boolean {
    return this.#state.status === "closed";
  }

  #notRestored(): TurnFailure {
    return {
      kind: "process_ended",
      message: `${this.#agent.name} was restarted after a setting went unanswered, and the conversation could not be opened again`,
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
    if (!this.#settings.mode) throw new Error(`${this.#agent.name} offers no mode to set`);
    this.#mode = value;
    if (this.#turn) return;
    await this.#serially(async () => {
      if (this.#restoring || this.#state.status === "closed") await this.#onCurrent();
      await this.#set("mode", value);
    });
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    for (const notice of this.#unheard.splice(0)) listener(notice);
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput): Promise<void> {
    // While a retired process is being replaced, a turn waits for the new one.
    const { status } = this.#state;
    const ready = status === "ready" || (status === "starting" && this.#restoring !== null);
    if (!ready || !this.#sessionId) throw new Error("the session is not ready");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    const turn = newTurn(input.turnId);
    this.#turn = turn;
    this.#emit({ type: "turn_started", turnId: turn.id });
    const plan = this.#wanted(input);
    if ("refused" in plan) return this.#end(turn, { failure: plan.refused });
    // A set left unanswered retires the process before this turn ends; the next turn waits for
    // its replacement.
    const failed = await this.#serially(() => this.#applyChoice(plan.wanted, turn));
    // Stopped, or closed, while it was being set up.
    if (this.#turn !== turn) return;
    if (failed !== undefined) return this.#end(turn, { failure: failed });
    // From here to the prompt's write nothing is awaited, so no update can come between them.
    const refused = this.#confirmed(plan.wanted);
    if (refused !== undefined) return this.#end(turn, { failure: refused });
    const prompt: TextBlock[] = [];
    const instructions = this.#instructions;
    if (instructions !== undefined) {
      const words = guardMarks(instructions);
      prompt.push({ type: "text", text: `${INSTRUCTIONS.open}${words}${INSTRUCTIONS.close}` });
      this.#instructions = undefined;
    }
    // Every file is named by its path, for the agent to read with its own tools.
    prompt.push({ type: "text", text: turnText(input, input.files) });
    turn.dispatched = true;
    this.#rpc.request<unknown>("session/prompt", { sessionId: this.#sessionId, prompt }).then(
      (answer) => {
        // The program took the prompt that carried them: the conversation holds them now.
        if (instructions !== undefined) {
          this.#given = this.#input.instructions;
          this.#emit({ ...this.#state, instructionsGiven: true });
        }
        this.#end(turn, this.#ending(answer));
      },
      (error: unknown) => {
        // A prompt the agent refused may not be in its history: the next one carries them again.
        this.#instructions ??= instructions;
        this.#end(turn, { failure: this.#failure(error) });
      },
    );
  }

  async steerTurn(): Promise<void> {
    throw new Error(`${this.#agent.name} cannot take words into a running turn`);
  }

  /** Resolves once the turn has ended: its agent answered, or was ended for not answering. */
  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    // Before its prompt is sent it ends now, and no further setting is written for it.
    if (!turn.dispatched) return this.#end(turn, { outcome: "stopped" });
    if (!turn.stopping) {
      turn.stopping = true;
      this.#rpc.notify("session/cancel", { sessionId: this.#sessionId });
      // The protocol has the client answer what it still asks as cancelled.
      for (const reply of this.#asks.cancel(turn.id)) this.#rpc.respond(reply.id, reply.result);
      void this.#clock.sleep(CANCEL_WAIT_MS).then(() => {
        if (this.#turn !== turn) return;
        this.#end(turn, { outcome: "stopped" });
        void this.close();
      });
    }
    return turn.ended;
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    const { event, reply } = this.#asks.answer(input.requestId, input.answer);
    this.#emit(event);
    if (reply) this.#rpc.respond(reply.id, reply.result);
  }

  async close(): Promise<void> {
    if (this.#state.status === "closed") return;
    // A restore under way finds the session closed and ends its new process.
    const turn = this.#turn;
    if (turn) {
      if (turn.dispatched) this.#rpc.notify("session/cancel", { sessionId: this.#sessionId });
      this.#end(turn, { outcome: "stopped" });
    }
    this.#rpc.detach();
    this.#process.stop();
    this.#emit({ ...this.#state, status: "closed" });
  }

  async #startConversation(): Promise<{ setup: SessionSetup; gone: boolean }> {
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
      try {
        const setup = await this.#rpc.request<SessionSetup>(method, {
          ...params,
          sessionId: resumeSessionId,
        });
        return { setup, gone: false };
      } catch (error) {
        if (!(error instanceof AcpRpcError) || error.code !== ACP_ERRORS.resourceNotFound)
          throw error;
      }
    }
    const setup = await this.#rpc.request<SessionSetup>("session/new", params);
    const sessionId = text(setup?.sessionId);
    if (!sessionId) throw new Error(`${this.#agent.name} started no conversation`);
    this.#sessionId = sessionId;
    return { setup, gone: Boolean(resumeSessionId) };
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
   * The bot's instructions as the program may get them, with no secret in them; none for a
   * process with no model chosen.
   */
  #givable(): string | undefined {
    const { instructions } = this.#input;
    if (!instructions || this.#heldTo === null) return undefined;
    return this.#secrets.text(instructions);
  }

  #withSession(): boolean {
    return this.#capabilities.sessionCapabilities?.systemPrompt != null;
  }

  /** The bot's instructions with the session, when the agent takes them that way. */
  #systemPrompt(): { systemPrompt?: { mode: "append"; content: TextBlock[] } } {
    const instructions = this.#givable();
    if (instructions === undefined || !this.#withSession()) return {};
    return { systemPrompt: { mode: "append", content: [{ type: "text", text: instructions }] } };
  }

  /**
   * What a started conversation's answer says: its settings, when it names any (settings the
   * program sent as updates while it loaded stay otherwise), and whether the instructions still
   * have to go ahead of a prompt: once a conversation, and again only when they change.
   */
  #takeSetup(setup: SessionSetup | undefined) {
    if (Array.isArray(setup?.configOptions) || isRecord(setup?.models)) {
      this.#said = { configOptions: setup.configOptions, models: setup.models };
      this.#take(readSettings(setup));
    }
    const givable = this.#givable();
    if (givable !== undefined && this.#withSession()) this.#given = this.#input.instructions;
    const changed = givable !== undefined && this.#given !== this.#input.instructions;
    this.#instructions = changed && !this.#withSession() ? givable : undefined;
  }

  /** What a ready session says of itself: its model, what it can do, and its instructions. */
  #readyFacts(): Pick<SessionEvent, "model" | "capabilities" | "instructionsGiven"> {
    const caps = this.#capabilities;
    const model = this.#settings.model?.current;
    const given = this.#given !== undefined && this.#given === this.#input.instructions;
    return {
      ...(model === undefined ? {} : { model }),
      capabilities: {
        resume:
          caps.loadSession === true
            ? "load"
            : caps.sessionCapabilities?.resume != null
              ? "resume"
              : "none",
        toolServer: caps.mcpCapabilities?.http === true && this.#heldTo !== null ? "http" : "none",
        instructions: this.#withSession() ? "with_session" : "first_prompt",
        permissionModes: [],
        reportsLimits: false,
        canSteer: false,
      },
      ...(given ? { instructionsGiven: true as const } : {}),
    };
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
    if (choice?.fast === true) return refused(`${agent} has no faster mode`);
    const held = this.#heldTo;
    if (held === null)
      return refused(
        `${agent} was started with no model chosen, so it only shows what can be chosen. Nothing was sent: a model needs a new session.`,
      );
    const model = choice?.model ?? held ?? this.#input.model;
    if (model === undefined) return refused(`No model is chosen for ${agent}, so nothing was sent`);
    if (held !== undefined && model !== held)
      return refused(
        `${agent} is held to "${held}" in this process: "${model}" needs a new session`,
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

  /** Sets what the turn runs on where the agent says otherwise; the refusal when it cannot. */
  async #applyChoice(wanted: Wanted, turn: Turn): Promise<TurnFailure | undefined> {
    try {
      if (this.#restoring || this.#state.status === "closed") await this.#onCurrent();
      await this.#setEach(wanted, turn);
      // An older agent's model list is not updated by a write: its model is known again only from
      // a new load. Once a turn, the conversation is opened again on a new process for it.
      const model = wanted.find(([name]) => name === "model")?.[1];
      const listed = this.#settings.model;
      if (model !== undefined && listed?.route === "model-list" && listed.current === undefined) {
        this.#retire();
        if (this.#restoring || this.#state.status === "closed") await this.#onCurrent();
        await this.#setEach(wanted, turn);
      }
    } catch (error) {
      const { message } = this.#error(error);
      if (error instanceof AcpNoAnswerError)
        return { kind: "no_answer", step: error.step, message };
      return { kind: "model_refused", message };
    }
    return undefined;
  }

  /**
   * Writes each wanted value the agent says otherwise of, in order, while the turn is the one. An
   * older agent's model list is never written: its model is checked before the prompt.
   */
  async #setEach(wanted: Wanted, turn: Turn): Promise<void> {
    for (const [name, value] of wanted) {
      if (this.#turn !== turn) return;
      if (name === "model" && this.#settings.model?.route === "model-list") continue;
      if (value !== undefined && value !== this.#settings[name]?.current)
        await this.#set(name, value);
    }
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
      if (setting?.route === "model-list" && setting.current !== value)
        return {
          kind: "model_refused",
          message:
            setting.current === undefined
              ? `${this.#agent.name} names its model only when a conversation opens, and changing its other settings left the model unconfirmed even after opening it again. Nothing was sent. Keep the mode it opens in to use it.`
              : `${this.#agent.name} cannot confirm a model chosen through its model list`,
        };
      if (setting?.current !== value)
        return { kind: "model_refused", message: this.#unconfirmed(name, value, setting?.current) };
      if (!setting.values.includes(value))
        return { kind: "model_refused", message: this.#unlisted(name, value) };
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
    try {
      answer = await this.#rpc.request<SessionSetup | null>(method, params);
    } catch (error) {
      // It may have taken the value without saying so, and a mode or an effort can move the
      // model: none of them is known until each is set again and confirmed.
      this.#forgetAll();
      // Unanswered, it may still be applied after a later write: the process is retired now,
      // before the caller hears of it.
      if (error instanceof AcpNoAnswerError) this.#retire();
      throw error;
    }
    if (
      this.#configUpdates === updatesBefore &&
      isRecord(answer) &&
      Array.isArray(answer.configOptions)
    )
      this.#take(readSettings(answer));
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
    return `${this.#agent.name} does not list the ${name} "${value}"`;
  }

  #unconfirmed(name: SettingName, value: string, current: string | undefined): string {
    const says = current === undefined ? "none" : `"${current}"`;
    return `${this.#agent.name} did not confirm the ${name} "${value}"; it says ${says}`;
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
    return { failure: { kind: "other", message } };
  }

  #failure(error: unknown): TurnFailure {
    const { message } = this.#error(error);
    if (error instanceof AcpRpcError && error.code === ACP_ERRORS.authRequired)
      return { kind: "not_signed_in", message };
    if (error instanceof AcpNoAnswerError) return { kind: "no_answer", step: error.step, message };
    return { kind: "other", message };
  }

  #onNotification(method: string, params: unknown) {
    if (method !== "session/update" || !isRecord(params)) return;
    // One session a process: another session's updates are not this one's.
    if (params.sessionId !== this.#sessionId) return;
    const update = params.update;
    if (!isRecord(update)) return;
    if (update.sessionUpdate === "config_option_update") {
      this.#configUpdates += 1;
      if (Array.isArray(update.configOptions))
        this.#said = { ...this.#said, configOptions: update.configOptions };
      this.#take(readSettings(update));
    }
    const turn = this.#turn;
    // Nothing said outside a prompt belongs to a turn: a late update after one ended, and what the
    // agent replays while it loads a conversation (no turn exists until it is loaded), are dropped.
    if (!turn?.dispatched) return;
    for (const event of turn.updates.apply(update)) this.#emit(event);
  }

  #onRequest(id: RpcId, method: string, params: unknown) {
    let ask: AcpAsk;
    if (method === "session/request_permission") ask = permissionAsk(params, this.#agent.name);
    else if (method === "elicitation/create")
      ask = elicitationAsk(params, this.#agent.name, this.#agent.questionForm);
    else return this.#rpc.respondError(id, ACP_ERRORS.methodNotFound, `${method} is not supported`);
    const turn = this.#turn;
    const sessionId = isRecord(params) ? params.sessionId : undefined;
    if (!turn?.dispatched || (sessionId !== undefined && sessionId !== this.#sessionId)) {
      // Nobody can answer it outside the running turn: declined at once, and said.
      this.#rpc.respond(id, ask.cancelled);
      const text = `${this.#agent.name} asked something outside a turn: "${ask.parts[0]!.prompt}". It was declined.`;
      return this.#emit({ type: "notice", notice: { kind: "warning", text } });
    }
    for (const event of this.#asks.add(id, ask, turn.id)) this.#emit(event);
    // A stopping turn's question is shown and answered as cancelled, as the protocol asks.
    if (turn.stopping)
      for (const reply of this.#asks.cancel(turn.id)) this.#rpc.respond(reply.id, reply.result);
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    if (this.#turn) {
      const message =
        exit.status === "success" ? undefined : `${this.#agent.name} stopped unexpectedly`;
      this.#end(this.#turn, {
        failure: { kind: "process_ended", ...(message ? { message } : {}) },
      });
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
    if (error instanceof AcpNoAnswerError || error instanceof UnsupportedVersionError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new Error(this.#secrets.text(message));
  }

  /** Nothing follows the session's closed event, and no event shows a secret, even in part. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    let shown = this.#secrets.value(event);
    if (shown.type === "message" && shown.streaming) {
      shown = { ...shown, text: this.#secrets.streamed(shown.text) };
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
