// One conversation with pi over one process of its program, in its RPC mode (pi.dev/docs: rpc,
// rpc-commands, json).
//
// A turn is one prompt and the run it starts: what pi writes from the prompt on is the turn's, and
// the turn ends when pi says the run has settled (`agent_settled`), after which it does nothing more
// by itself. Before each prompt the turn's model and thinking level are set where pi says other
// ones, and read back. Words sent into a running turn go to pi's queue for that run (`steer`), which
// never begins a run, taken when its queue says so. A stop empties that queue, then
// aborts the run: the turn ends stopped once the run has settled. pi asks nothing of its own; an
// extension of the person's that asks is answered that it was dismissed, and the person told.

import { readFileSync, realpathSync, statSync } from "node:fs";
import type {
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  SteerInput,
  TurnFailure,
  TurnFile,
  TurnInput,
} from "../adapter.ts";
import { refusalNow, UnansweredError, UNHEARD_NOTICES } from "../adapter.ts";
import { WORDS_LEAD } from "../acp/launch.ts";
import { isRecord, text } from "../acp/protocol.ts";
import { shownId } from "../acp/session.ts";
import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import { Secrets } from "../codex/scrub.ts";
import { exitOf, LEAVE_MS, type CodexProcess } from "../codex/transport.ts";
import { forConversation, turnText } from "../context.ts";
import { TOOL_SERVER_NAME } from "../engine-tools.ts";
import { isPicture } from "../files.ts";
import { OpenWork } from "../settle.ts";
import { programEndedWords, type ProgramExit } from "../transport.ts";
import { PI_NAME, PI_THINKING_LEVELS, piModelOf } from "./launch.ts";
import { PiCommandError, PiEndedError, PiNoAnswerError, PiRpc, type PiAnswer } from "./rpc.ts";
import { PI_TOOLS_NOT_ADDED } from "./start.ts";
import { PiTurnEvents } from "./turn.ts";

/** How long pi has to answer its first command, as it loads what the person added to it. */
export const OPEN_DEADLINE_MS = 90_000;

/** How long a stopped turn's run has to settle before pi is ended. */
export const CANCEL_WAIT_MS = 15_000;

/** How long a close waits for pi to end: one still there after `LEAVE_MS` is ended. */
export const CLOSED_EXIT_MS = LEAVE_MS + 1_000;

/** A turn's failure when pi's last reply stopped at the model's output limit. */
export const PI_OUTPUT_LIMIT_LINE = `${PI_NAME}'s reply reached the model's output limit and was cut off`;

/**
 * How long pi has to answer words sent into a turn once that turn has ended, and how long the next
 * turn waits for that answer before its prompt.
 */
export const LATE_WORDS_WAIT_MS = 30_000;

/** Why words sent into a turn failed once pi said its queue held them after that turn's run. */
const RUN_ENDED_LINE = `${PI_NAME}'s run ended before it took the words`;

/**
 * A picture larger than this goes by its path like any other file: a model takes a picture of at
 * most 5 MB in base64.
 */
export const MAX_PICTURE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);

/** The extensions' requests that wait for an answer (pi.dev/docs: rpc-extension-ui). */
const DIALOGS: ReadonlySet<string> = new Set(["select", "confirm", "input", "editor"]);

/** A picture as pi's prompt takes it. */
interface PiImage {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

/** The file as a picture the prompt carries, or undefined for one named by its path instead. */
function pictureOf(file: TurnFile): PiImage | undefined {
  if (!isPicture(file)) return undefined;
  try {
    if (statSync(file.path).size > MAX_PICTURE_BYTES) return undefined;
    return {
      type: "image",
      data: readFileSync(file.path).toString("base64"),
      mimeType: file.mimeType!,
    };
  } catch {
    return undefined;
  }
}

/** A program as one start of it gives it to a session. */
export interface PiStarted {
  readonly process: CodexProcess;
  /** The conversation's id it was started with. */
  readonly sessionId: string;
  /**
   * `resume`: it was asked to go on with a conversation of that id. `gone`: the one asked for has
   * an id pi doesn't take, so a new one was begun. `new`: none was asked for.
   */
  readonly asked: "new" | "resume" | "gone";
  /** The extension that gives it the engine's tools, by its path; none when it has none. */
  readonly tools?: string;
  /**
   * Whether `provider` has no sign-in, by pi's own check of it, which renews nothing; undefined
   * when that can't be told.
   */
  readonly signedOut?: (provider: string) => Promise<boolean | undefined>;
}

/** Words sent into a running turn, until pi takes them, or says it won't once the turn has ended. */
interface Steer {
  /** The words as pi's queue shows them. */
  readonly message: string;
  /** pi holds them: it answered that it queued them, or its queue showed them. */
  queued: boolean;
  /** pi's queue showed them. */
  shown: boolean;
  /** pi answered them. */
  answered: boolean;
  /** Says once that pi has the words. */
  readonly written: () => void;
  /** Says that pi took them into its run. */
  readonly taken: (() => void) | undefined;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

interface Turn {
  readonly id: string;
  readonly events: PiTurnEvents;
  /** Its prompt was sent. */
  dispatched: boolean;
  /** pi answered its prompt: its run started, or nothing was left to run. */
  started: boolean;
  /** Stop was asked once its prompt was sent: the run is being aborted. */
  stopping: boolean;
  /** The model the prompt went out on, as pi confirmed it then. */
  choice?: string;
  readonly steers: Steer[];
  /** Settles with whether its run started, once pi answers its prompt or the turn ends first. */
  readonly begun: Promise<boolean>;
  readonly begin: (started: boolean) => void;
  readonly ended: Promise<void>;
  readonly settle: () => void;
}

function newTurn(id: string): Turn {
  let settle = () => {};
  let begin = (_: boolean) => {};
  const ended = new Promise<void>((resolve) => (settle = resolve));
  const begun = new Promise<boolean>((resolve) => (begin = resolve));
  return {
    id,
    events: new PiTurnEvents(id),
    dispatched: false,
    started: false,
    stopping: false,
    steers: [],
    begun,
    begin,
    ended,
    settle,
  };
}

type Ending = { readonly outcome: "finished" | "stopped" } | { readonly failure: TurnFailure };

const finiteCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

/** A turn's words as pi gets them: read as words, never as one of pi's own commands. */
export function piMessage(words: string): string {
  // pi runs an extension's command, a prompt template or a skill only from text that begins with
  // "/", and an input handler of the person's sees every message: anything that doesn't begin
  // with a letter or a digit has a line ahead of it.
  return /^[\p{L}\p{N}]/u.test(words) ? words : `${WORDS_LEAD}${words}`;
}

export class PiSession implements AgentSession {
  readonly #process: CodexProcess;
  readonly #input: OpenSessionInput;
  readonly #clock: Clock;
  readonly #rpc: PiRpc;
  readonly #started: PiStarted;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #secrets: Secrets;
  /** The extension's path, as given and as the file system resolves it. */
  readonly #toolPaths: ReadonlySet<string>;
  #state: SessionEvent = { type: "session", status: "starting" };
  #sessionId: string;
  /** The conversation went on from the one it was asked to resume, not a new one. */
  #resumed = false;
  /** The model in force, `provider/id`, and its thinking level, as pi last said them. */
  #model: string | undefined;
  #effort: string | undefined;
  #turn: Turn | null = null;
  #unheard: AgentEvent[] = [];
  /** The session is closing: no turn starts from here. */
  #notReady = false;
  /** The end of the program this session stopped as it closed, or `CLOSED_EXIT_MS` of waiting. */
  #stopped: Promise<unknown> | undefined;
  /** That the engine's tool server could not be added was said. */
  #toolsFailed = false;
  /**
   * pi's emptying of its queue of words that came after a turn's run had settled: no prompt is sent
   * until it has, so no later run takes them.
   */
  #clearing: Promise<boolean> | undefined;
  /** Words sent into a turn that pi has not answered yet: they could still land in its queue. */
  readonly #unanswered = new Set<Promise<unknown>>();
  /**
   * The last turn's setting of its model and level, until pi has said what it set: a turn stopped
   * meanwhile leaves pi on what it was sent, which the next turn reads before it sets its own.
   */
  #choosing: Promise<unknown> = Promise.resolve();

  constructor(started: PiStarted, input: OpenSessionInput, clock?: Clock) {
    this.#started = started;
    this.#process = started.process;
    // A copy: a later change to the caller's object changes nothing here.
    this.#input = { ...input, env: { ...input.env } };
    this.#clock = clock ?? SYSTEM_CLOCK;
    this.#sessionId = started.sessionId;
    const { toolServer, secrets } = this.#input;
    this.#secrets = new Secrets([toolServer?.bearerToken, ...(secrets ?? [])]);
    const tools = started.tools;
    const paths = new Set<string>();
    if (tools !== undefined) {
      paths.add(tools);
      try {
        paths.add(realpathSync(tools));
      } catch {
        // Its path as given is all there is to know it by.
      }
    }
    this.#toolPaths = paths;
    this.#rpc = new PiRpc(
      PI_NAME,
      started.process.transport,
      { event: (frame) => this.#onEvent(frame), exit: (exit) => this.#onExit(exit) },
      this.#clock,
    );
  }

  /** The conversation's own id. */
  get conversationId(): string {
    return this.#sessionId;
  }

  /** Whether pi wrote anything before it ended: none says it never started. */
  get heard(): boolean {
    return this.#rpc.heard;
  }

  /**
   * The conversation, once pi answers for it: one it was asked to go on with is gone, and pi has
   * begun a new one, unless pi names it by the id asked for and counts messages in it.
   */
  async open(): Promise<void> {
    try {
      const state = await this.#rpc.request<unknown>("get_state", {}, OPEN_DEADLINE_MS);
      if (this.#isClosed()) throw new Error("the session was closed");
      this.#take(state);
      const said = isRecord(state) ? text(state.sessionId) : undefined;
      if (said !== undefined && said !== "") this.#sessionId = said;
      const messages = isRecord(state) ? finiteCount(state.messageCount) : undefined;
      const { asked, sessionId } = this.#started;
      // Gone unless pi says it holds the conversation asked for, by its id, with messages in it.
      this.#resumed =
        asked === "resume" && said === sessionId && messages !== undefined && messages > 0;
      const gone = asked === "gone" || (asked === "resume" && !this.#resumed);
      this.#emit({
        type: "session",
        status: "ready",
        agentSessionId: this.#sessionId,
        ...(gone ? { conversationGone: true as const } : {}),
        ...(this.#model === undefined ? {} : { model: this.#model }),
        ...(this.#effort === undefined ? {} : { effort: this.#effort }),
      });
    } catch (error) {
      await this.close();
      throw this.#error(error);
    }
  }

  /** Reads what pi says of its state: the model in force and its thinking level. */
  #take(state: unknown) {
    if (!isRecord(state)) return;
    const model = isRecord(state.model) ? state.model : undefined;
    const provider = text(model?.provider);
    const id = text(model?.id);
    this.#model = provider && id ? `${provider}/${id}` : undefined;
    this.#effort = text(state.thinkingLevel) || undefined;
  }

  #isClosed(): boolean {
    return this.#state.status === "closed";
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    for (const notice of this.#unheard.splice(0)) listener(notice);
    return () => this.#listeners.delete(listener);
  }

  /** A turn's or a steer's words and pictures, as pi's prompt takes them. */
  #prompt(input: SteerInput & Pick<TurnInput, "context" | "history" | "command">): {
    readonly message: string;
    readonly images: readonly PiImage[];
  } {
    const images: PiImage[] = [];
    const others: TurnFile[] = [];
    for (const file of input.files ?? []) {
      const picture = pictureOf(file);
      if (picture === undefined) others.push(file);
      else images.push(picture);
    }
    return { message: piMessage(turnText(input, others)), images };
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#state.status !== "ready" || this.#notReady)
      throw new Error("the session is not ready");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    const turn = newTurn(input.turnId);
    this.#turn = turn;
    this.#emit({ type: "turn_started", turnId: turn.id });
    const { choice } = input;
    if ((choice === undefined ? this.#input.fast : choice.fast) === true)
      return this.#end(turn, {
        failure: { kind: "model_refused", message: `${PI_NAME} has no faster mode` },
      });
    const prompt = this.#prompt(forConversation(input, this.#resumed));
    // Words sent into the last turn are answered first, and those that came too late taken out.
    const unsettled = await this.#lateWords();
    if (this.#turn !== turn) return;
    if (unsettled !== undefined) {
      this.#end(turn, { failure: { kind: "other", message: unsettled } });
      return void (await this.close());
    }
    // What a stopped turn sent to be set is read back first, so the model pi says is its own.
    await this.#choosing;
    if (this.#turn !== turn) return;
    const choosing = this.#choose(
      choice?.model ?? this.#input.model,
      choice?.effort ?? this.#input.effort,
      turn,
    );
    this.#choosing = choosing;
    const failed = await choosing;
    // Stopped, or closed, while it was being set up.
    if (this.#turn !== turn) return;
    if (failed !== undefined) return this.#end(turn, { failure: failed });
    // Read after the settings it waited on.
    const may = refusalNow(this.#input);
    if (may !== undefined) {
      this.#end(turn, { failure: { kind: "other", message: may } });
      return void (await this.close());
    }
    if (this.#model !== undefined) {
      turn.choice = this.#model;
      this.#emit({
        type: "turn_settings",
        turnId: turn.id,
        model: this.#model,
        ...(this.#effort === undefined ? {} : { effort: this.#effort }),
      });
    }
    turn.dispatched = true;
    const { message, images } = prompt;
    const fields = { message, ...(images.length > 0 ? { images } : {}) };
    // Its answer is taken as it is read: the run's events can follow it in the same read.
    this.#rpc
      .request<unknown>("prompt", fields, undefined, (answer) => {
        if ("data" in answer) this.#promptAnswered(turn, answer.data);
      })
      .catch((error: unknown) => void this.#promptRefused(turn, error));
  }

  /**
   * Resolves once pi has answered the words sent into the last turn, and has emptied its queue of
   * those that came after that turn's run settled. Says why not when pi didn't answer them within
   * `LATE_WORDS_WAIT_MS`, as they could still join the next run, or didn't empty its queue within
   * `CANCEL_WAIT_MS`, or refused to.
   */
  async #lateWords(): Promise<string | undefined> {
    if (this.#unanswered.size > 0) {
      const answered = Promise.allSettled([...this.#unanswered]).then(() => true);
      const waited = this.#clock.sleep(LATE_WORDS_WAIT_MS).then(() => false);
      if (!(await Promise.race([answered, waited])))
        return `${PI_NAME} didn't answer words sent into the last turn`;
    }
    if (this.#clearing === undefined) return undefined;
    const cleared = await Promise.race([
      this.#clearing,
      this.#clock.sleep(CANCEL_WAIT_MS).then(() => false),
    ]);
    return cleared ? undefined : `${PI_NAME} didn't empty its queue of words that came too late`;
  }

  /**
   * Empties pi's queue of words no run of this session's will take, as no prompt has gone out since
   * they came: a later run would take them first. The next prompt waits for it.
   */
  #clearLeftWords() {
    if (this.#notReady || this.#turn?.dispatched === true) return;
    const cleared: Promise<boolean> = this.#rpc.request("clear_queue").then(
      () => true,
      () => false,
    );
    // Kept once refused, so the next prompt still knows.
    const waited: Promise<boolean> = cleared.then((done) => {
      if (done && this.#clearing === waited) this.#clearing = undefined;
      return done;
    });
    this.#clearing = waited;
  }

  /**
   * Sets the turn's model and thinking level where pi says others, and reads them back: the model
   * first, as a model of its own can change the level. Its failure when the model is not the one
   * pi then says; a level pi brought within what the model takes is the one the turn runs on. What
   * pi set is read back even once the turn has stopped; nothing more is set for a stopped turn.
   */
  async #choose(
    model: string | undefined,
    effort: string | undefined,
    turn: Turn,
  ): Promise<TurnFailure | undefined> {
    const refused = (message: string): TurnFailure => ({ kind: "model_refused", message });
    try {
      if (model !== undefined && model !== this.#model) {
        const named = piModelOf(model);
        if (named === undefined)
          return refused(`${PI_NAME} doesn't take the model ${shownId(model)}`);
        try {
          await this.#rpc.request("set_model", {
            provider: named.provider,
            modelId: named.modelId,
          });
        } catch (error) {
          if (!(error instanceof PiCommandError)) throw error;
          const { message } = this.#error(error);
          if ((await this.#started.signedOut?.(named.provider)) === true)
            return { kind: "auth_required", choice: model, message };
          return refused(message);
        }
        // pi answers each command as it is done, not in the order sent: read after its answer.
        this.#take(await this.#rpc.request<unknown>("get_state"));
      }
      if (this.#turn !== turn) return undefined;
      if (effort !== undefined && effort !== this.#effort) {
        if (!PI_THINKING_LEVELS.includes(effort))
          return refused(`${PI_NAME} has no thinking level ${shownId(effort)}`);
        await this.#rpc.request("set_thinking_level", { level: effort });
        this.#take(await this.#rpc.request<unknown>("get_state"));
        if (this.#turn !== turn) return undefined;
      }
      if (model !== undefined && this.#model !== model) {
        const says = this.#model === undefined ? "none" : shownId(this.#model);
        return refused(`${PI_NAME} did not confirm the model ${shownId(model)}; it says ${says}`);
      }
      return undefined;
    } catch (error) {
      const { message } = this.#error(error);
      if (error instanceof PiNoAnswerError) return { kind: "no_answer", step: error.step, message };
      return { kind: "other", message };
    }
  }

  /** pi took the prompt: its run started, or something of pi's own took the words. */
  #promptAnswered(turn: Turn, data: unknown) {
    if (this.#turn !== turn) return;
    turn.started = true;
    const disposition = isRecord(data) ? data.disposition : undefined;
    if (disposition === "handled") {
      turn.begin(false);
      return this.#end(turn, { outcome: turn.stopping ? "stopped" : "finished" });
    }
    turn.begin(true);
    // A stop that came while pi was getting ready found no run to abort: this one is.
    if (turn.stopping) void this.#abort(turn);
  }

  /** pi refused the prompt before any run: for want of a sign-in, by its own check, or other. */
  async #promptRefused(turn: Turn, error: unknown) {
    if (this.#turn !== turn || error instanceof PiEndedError) return;
    turn.begin(false);
    if (turn.stopping) return this.#end(turn, { outcome: "stopped" });
    const { message } = this.#error(error);
    if (error instanceof PiNoAnswerError)
      return this.#end(turn, { failure: { kind: "no_answer", step: error.step, message } });
    const provider = turn.choice === undefined ? undefined : piModelOf(turn.choice)?.provider;
    const signedOut =
      provider === undefined ? undefined : await this.#started.signedOut?.(provider);
    if (this.#turn !== turn) return;
    if (turn.stopping) return this.#end(turn, { outcome: "stopped" });
    const failure: TurnFailure =
      signedOut === true
        ? {
            kind: "auth_required",
            ...(turn.choice === undefined ? {} : { choice: turn.choice }),
            message,
          }
        : { kind: "other", message };
    this.#end(turn, { failure });
  }

  /**
   * Sends the words to pi's queue for the running turn, once its run has started: pi's own `steer`,
   * which never begins a run. Resolves once pi's queue says its run took them. Words pi queued once
   * the run had settled are taken out of its queue again, untaken.
   */
  async steerTurn(input: SteerInput): Promise<void> {
    const turn = this.#turn;
    const notRunning = () => new Error(`no run of ${PI_NAME}'s is under way to take the words`);
    if (turn === null || !turn.dispatched || turn.stopping) throw notRunning();
    if (!turn.started && !(await turn.begun)) throw notRunning();
    if (this.#turn !== turn || turn.stopping) throw notRunning();
    const { message, images } = this.#prompt(input);
    this.#input.beforeActing?.();
    return new Promise<void>((resolve, reject) => {
      let told = false;
      const written = () => {
        if (told) return;
        told = true;
        input.written?.();
      };
      // Settles once, and leaves the turn's open words then.
      let done = false;
      const settle = (how: () => void) => {
        if (done) return;
        done = true;
        const at = turn.steers.indexOf(steer);
        if (at !== -1) turn.steers.splice(at, 1);
        how();
      };
      const steer: Steer = {
        message,
        queued: false,
        shown: false,
        answered: false,
        written,
        taken: input.taken,
        resolve: () => settle(resolve),
        reject: (error) => settle(() => reject(error)),
      };
      turn.steers.push(steer);
      const fields = { message, ...(images.length > 0 ? { images } : {}) };
      // Taken as it is read: pi's queue can say it took the words in the same read.
      const answered = (answer: PiAnswer) => {
        if (!("data" in answer)) return;
        steer.answered = true;
        const { data } = answer;
        const disposition = isRecord(data) ? data.disposition : undefined;
        if (disposition === "queued") {
          // The run had settled as they came: they wait in pi's queue for whatever runs next, and
          // are taken out of it untaken.
          if (this.#turn !== turn) {
            this.#clearLeftWords();
            return steer.reject(new Error(RUN_ENDED_LINE));
          }
          steer.queued = true;
          return written();
        }
        // Something of pi's own took the words, and nothing reaches the model.
        steer.resolve();
      };
      const sent = this.#rpc.request<unknown>("steer", fields, undefined, answered);
      const heard = sent.catch((error: unknown) => {
        if (error instanceof PiEndedError)
          return steer.reject(
            new UnansweredError(`${PI_NAME} ended before it said it took the words`),
          );
        steer.reject(this.#error(error));
      });
      this.#unanswered.add(heard);
      void heard.finally(() => this.#unanswered.delete(heard));
    });
  }

  /**
   * Empties pi's queue, then aborts its run. Settles once pi answers the abort, which it does once
   * it has nothing running, or once it can't. pi's answer to the emptying lists the words it took
   * out: words its queue showed that are not among them, its run took.
   */
  #abort(turn: Turn): Promise<void> {
    const cleared = (answer: PiAnswer) => {
      if ("data" in answer && this.#turn === turn) this.#takenBeforeClear(turn, answer.data);
    };
    this.#rpc.request("clear_queue", {}, undefined, cleared).catch(() => undefined);
    return this.#rpc.request("abort", {}, undefined).then(
      () => undefined,
      () => undefined,
    );
  }

  /** Resolves once the turn has ended: its run settled, or pi was ended for not settling in time. */
  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    // Before its prompt is sent it ends now, and nothing more is sent for it.
    if (!turn.dispatched) return this.#end(turn, { outcome: "stopped" });
    if (!turn.stopping) {
      turn.stopping = true;
      void this.#abort(turn);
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
    throw new Error(`${PI_NAME} has no open request ${shownId(input.requestId)}`);
  }

  /**
   * Resolves once the program has ended too: until then it can hold the conversation and the bot's
   * folder. Another call waits for the same end.
   */
  async close(): Promise<void> {
    this.#close({ outcome: "stopped" });
    await this.#stopped;
  }

  /** Ends the running turn as `ending` says, then the program and the session. */
  #close(ending: Ending) {
    if (this.#state.status === "closed" || this.#notReady) return;
    this.#notReady = true;
    const turn = this.#turn;
    // A run under way is aborted, and pi's input closes once it says it has nothing running: it
    // ends by itself then.
    const answered = turn?.dispatched ? this.#abortBeforeLeaving() : undefined;
    if (turn) this.#end(turn, ending);
    this.#rpc.detach();
    this.#stopped = Promise.race([exitOf(this.#process), this.#clock.sleep(CLOSED_EXIT_MS)]);
    if (this.#process.leave) this.#process.leave(answered);
    else this.#process.stop();
    this.#emit({ ...this.#state, status: "closed" });
  }

  /**
   * Aborts the run as the session closes, and resolves once pi answers that abort or ends. The
   * process is ended `LEAVE_MS` after the close whether or not pi has answered by then.
   */
  #abortBeforeLeaving(): Promise<void> {
    const { transport } = this.#process;
    const id = "clawtrate-close";
    const answered = new Promise<void>((resolve) => {
      let offs: (() => unknown)[] = [];
      let ended = false;
      const done = () => {
        ended = true;
        for (const off of offs) off();
        resolve();
      };
      offs = [
        transport.onFrame((frame) => {
          if (isRecord(frame) && frame.type === "response" && frame.id === id) done();
        }),
        transport.onExit(done),
      ];
      // pi had already ended: its exit was said at once, before there was anything to take off.
      if (ended) for (const off of offs) off();
    });
    try {
      transport.send({ id: "clawtrate-close-queue", type: "clear_queue" });
      transport.send({ id, type: "abort" });
    } catch {
      return Promise.resolve();
    }
    return answered;
  }

  #onEvent(frame: Readonly<Record<string, unknown>>) {
    const { type } = frame;
    if (type === "extension_ui_request") return this.#uiRequest(frame);
    if (type === "extension_error") return this.#extensionError(frame);
    const turn = this.#turn;
    // Nothing said outside a turn's run belongs to it.
    if (!turn?.dispatched) return;
    // A stop empties pi's queue: what leaves it then was not taken.
    if (type === "queue_update") return turn.stopping ? undefined : this.#queueUpdate(turn, frame);
    if (type === "auto_retry_start") {
      const said = text(frame.errorMessage);
      const words = `${PI_NAME} is trying again${said ? ` after an error: ${said}` : ""}`;
      return this.#emit({ type: "notice", notice: { kind: "warning", text: words } });
    }
    if (type === "agent_settled") {
      // pi answers a prompt before its run's events, so a run that settles before it is not this one's.
      if (!turn.started) return;
      return this.#end(turn, this.#settled(turn, frame.aborted === true));
    }
    for (const event of turn.events.apply(frame)) this.#emit(event);
  }

  /** How the turn's run settled. */
  #settled(turn: Turn, aborted: boolean): Ending {
    if (turn.stopping) return { outcome: "stopped" };
    if (aborted)
      return {
        failure: { kind: "other", message: `${PI_NAME} stopped the run before it finished` },
      };
    const last = turn.events.last;
    if (last?.stopReason === "error" || last?.stopReason === "aborted") {
      const message = last.errorMessage ?? `${PI_NAME}'s model call failed`;
      return { failure: { kind: "other", message } };
    }
    // pi went no further after a reply cut off at the model's output limit.
    if (last?.stopReason === "length")
      return { failure: { kind: "other", message: PI_OUTPUT_LIMIT_LINE } };
    return { outcome: "finished" };
  }

  /**
   * pi's queue of words sent into its run, whole. pi says it after each change, one at a time, and
   * before it answers the words that changed it: a longer queue holds the next words sent, and a
   * shorter one took the first it held, in the order they came.
   */
  #queueUpdate(turn: Turn, frame: Readonly<Record<string, unknown>>) {
    if (!Array.isArray(frame.steering)) return;
    const shown = turn.steers.filter((steer) => steer.shown);
    let change = frame.steering.length - shown.length;
    for (const steer of turn.steers) {
      if (change <= 0) break;
      if (steer.shown) continue;
      change -= 1;
      steer.shown = true;
      steer.queued = true;
      steer.written();
    }
    for (const steer of shown) {
      if (change >= 0) break;
      change += 1;
      turn.steers.splice(turn.steers.indexOf(steer), 1);
      steer.taken?.();
      steer.resolve();
    }
  }

  /**
   * The words pi's queue showed before a stop that were no longer in it as the stop emptied it,
   * which pi's answer lists: its run took them, first come first.
   */
  #takenBeforeClear(turn: Turn, data: unknown) {
    if (!isRecord(data) || !Array.isArray(data.steering)) return;
    const left = data.steering.filter((words): words is string => typeof words === "string");
    for (const steer of turn.steers.filter((steer) => steer.shown)) {
      const at = left.indexOf(steer.message);
      if (at !== -1) {
        left.splice(at, 1);
        continue;
      }
      steer.taken?.();
      steer.resolve();
    }
  }

  /**
   * An extension's request. One that waits for an answer is answered as dismissed, as nobody can
   * answer it here, and the person is told; one that waits for none needs nothing.
   */
  #uiRequest(frame: Readonly<Record<string, unknown>>) {
    const id = text(frame.id);
    const method = text(frame.method);
    if (id === undefined || method === undefined || !DIALOGS.has(method)) return;
    this.#rpc.send({ type: "extension_ui_response", id, cancelled: true });
    const title = text(frame.title)?.trim();
    const asked = title ? ` "${title}"` : "";
    const words = `An extension of ${PI_NAME}'s asked${asked}, which a bot can't answer here. It was dismissed.`;
    this.#emit({ type: "notice", notice: { kind: "warning", text: words } });
  }

  /**
   * An extension's error: the engine's own, by its path or its own words, said once as its tool
   * server failing, or another's.
   */
  #extensionError(frame: Readonly<Record<string, unknown>>) {
    const path = text(frame.extensionPath);
    const said = text(frame.error);
    if ((path !== undefined && this.#toolPaths.has(path)) || said === PI_TOOLS_NOT_ADDED) {
      if (this.#toolsFailed) return;
      this.#toolsFailed = true;
      return this.#emit({
        type: "notice",
        notice: { kind: "tool_server_failed", name: TOOL_SERVER_NAME },
      });
    }
    if (said === undefined) return;
    const words = `An extension of ${PI_NAME}'s failed: ${said}`;
    this.#emit({ type: "notice", notice: { kind: "warning", text: words } });
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    // Before anything a listener hears: no turn starts from here.
    this.#notReady = true;
    const turn = this.#turn;
    if (turn) {
      const message = exit.status === "success" ? undefined : programEndedWords(PI_NAME, exit);
      const unsure = turn.dispatched && !turn.started;
      // A turn being stopped ends stopped, however pi ended.
      this.#end(
        turn,
        turn.dispatched && !turn.stopping
          ? {
              failure: {
                kind: "process_ended",
                ...(message ? { message } : {}),
                ...(unsure ? { unsure: true as const } : {}),
              },
            }
          : { outcome: "stopped" },
      );
    }
    this.#rpc.detach();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #end(turn: Turn, ending: Ending) {
    if (this.#turn !== turn) return;
    turn.begin(false);
    this.#turn = null;
    const finished = "outcome" in ending && ending.outcome === "finished";
    // A run that finished closes what it was saying. Any other end leaves it to be settled as
    // unfinished: a reply cut off by a stop, a failure or pi's end is not shown as whole.
    const closed = turn.events.finish();
    if (finished) for (const event of closed) this.#emit(event);
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    // Words pi still holds are taken out, so no later run takes them: its queue said which it took,
    // and a run can settle with words it never took. A stop's own emptying can come before words
    // sent just ahead of it land in the queue, so they are taken out again once the run settles.
    if (turn.steers.some((steer) => steer.queued)) this.#clearLeftWords();
    for (const steer of [...turn.steers]) {
      if (steer.shown) steer.reject(new Error(RUN_ENDED_LINE));
      // Only pi's queue says what it took: words it answered but never showed there may have been.
      else if (steer.answered)
        steer.reject(new UnansweredError(`${PI_NAME} never said whether it took the words`));
      else {
        // Not answered yet: pi's answer says whether they wait in its queue, untaken, unless it
        // ends or gives none in time.
        void this.#clock.sleep(LATE_WORDS_WAIT_MS).then(() => {
          steer.reject(new UnansweredError(`${PI_NAME} never said whether it took the words`));
        });
      }
    }
    turn.steers.splice(0);
    this.#emit(
      "failure" in ending
        ? { type: "turn_ended", turnId: turn.id, outcome: "failed", failure: ending.failure }
        : { type: "turn_ended", turnId: turn.id, outcome: ending.outcome },
    );
    turn.settle();
  }

  /** An error for the caller, without a secret. A missed deadline keeps its kind and step. */
  #error(error: unknown): Error {
    if (error instanceof PiNoAnswerError) return error;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof PiCommandError)
      return new PiCommandError(error.command, this.#secrets.text(message));
    return new Error(this.#secrets.text(message));
  }

  /** Nothing follows the session's closed event, and no event shows a secret, even in part. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    let shown: AgentEvent;
    if (event.type === "message" && event.streaming) {
      const key = `${event.turnId}\0${event.id}`;
      const words = this.#secrets.streamedFor(key, event.text);
      const turnId = this.#secrets.text(event.turnId);
      const id = this.#secrets.text(event.id);
      shown =
        words === event.text && turnId === event.turnId && id === event.id
          ? event
          : { ...event, turnId, id, text: words };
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
