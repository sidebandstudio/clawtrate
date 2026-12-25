// A task's name from its bot's own agent: asked once a task is named from its first message, and
// again when a person asks. It never holds up the task's turns: the effect has a lane of its own.
import { randomUUID } from "node:crypto";
import type { AgentAdapter } from "@clawtrate/agents";
import type { KeptModel } from "../agents/models.ts";
import { googleRunRefused } from "../connections/google-models.ts";
import type { EngineRecord } from "../record.ts";
import { checkHome } from "../subscriptions/record.ts";
import type { BotSetup } from "../turns/runner.ts";
import type { Message, Payload, Task } from "../types.ts";
import { whyNotRunnable } from "../turns/commands.ts";
import { waitsForStart } from "../turns/speaker.ts";
import { isOffered, MAX_CALL_SUBJECT_CHARS } from "../wire/frames.ts";
import { REPORT_ID_PREFIX, type EffectHandler } from "../worker.ts";
import { cutAtWord, NAME_FROM_MESSAGES, ownMessages, TITLE_MAX_CHARS } from "./commands.ts";

/** At most this many name calls run at once, in a pool of their own; the rest wait in order. */
export const NAME_CALLS_AT_ONCE = 2;

/** The person's first message and the bot's first reply are each cut to this many characters. */
export const NAME_FROM_CHARS = 2000;

export type NameFailure = "empty" | "noModel" | "renamed" | "notSaved";
export type NameOutcome =
  | { status: "renamed" | "unchanged"; name: string }
  | { status: "failed"; reason: NameFailure };

export interface NamerOptions {
  record: EngineRecord;
  agents: ReadonlyMap<string, AgentAdapter>;
  /** Undefined when the bot is gone. */
  resolveBot(botId: string): Promise<BotSetup | undefined>;
  /** The environment an agent's program runs with. */
  env?: Readonly<Record<string, string>>;
  now?: () => number;
}

export interface Namer {
  /** `task.name`, which the first-message name queues, and `call.name`, which a call's end does. */
  readonly handlers: Record<string, EffectHandler>;
  /** The worker's pool for `task.name`, so slow calls never take a lane from anything else. */
  readonly pools: Readonly<Record<string, number>>;
  /** `task.name.again`, answered when its call ends; the signal ends it with nothing committed. */
  readonly callers: Record<string, (payload: Payload, signal?: AbortSignal) => Promise<NameAnswer>>;
  /** Ends every name call at once, without waiting; none touches the record after. */
  close(): void;
}

type NameAnswer = { value: NameOutcome } | { refused: string };

/** What asking a bot's agent for a name came to: its answer, or why there is none. */
type Asked = { name: string | undefined } | { not: "stopped" | "noModel" };
const STOPPED: Asked = { not: "stopped" };
const NO_MODEL: Asked = { not: "noModel" };

/**
 * What the agent names the task from: what the person asked in their first
 * `NAME_FROM_MESSAGES` messages, each with how the bot began its reply.
 */
function nameFrom(all: readonly Message[]): string | undefined {
  const messages = ownMessages(all);
  const asked = messages
    .filter((message) => message.role === "person")
    .slice(0, NAME_FROM_MESSAGES);
  const said = asked.flatMap((message, index) => {
    if (message.text.trim() === "") return [];
    const before = asked[index + 1]?.ordinal ?? Infinity;
    const reply = messages.find(
      (each) => each.role === "bot" && each.ordinal > message.ordinal && each.ordinal < before,
    );
    const wrote = `The person wrote:\n${cutAtWord(message.text.trim(), NAME_FROM_CHARS)}`;
    if (reply === undefined || reply.text.trim() === "") return [wrote];
    return [wrote, `The bot replied:\n${cutAtWord(reply.text.trim(), NAME_FROM_CHARS)}`];
  });
  return said.length === 0 ? undefined : said.join("\n\n");
}

/** Settles as `work` does, or with "stopped" once `signal` aborts, whichever is first. */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T | "stopped"> {
  if (signal.aborted) return Promise.resolve("stopped");
  let stop = (): void => {};
  const stopped = new Promise<"stopped">((resolve) => {
    stop = () => resolve("stopped");
    signal.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", stop));
}

export function createNamer(options: NamerOptions): Namer {
  const { record, agents, resolveBot, env = {}, now = Date.now } = options;
  /** The call each task has in hand: a task's calls run one at a time. */
  const calls = new Map<string, Promise<unknown>>();
  /** How many names a person has typed for each task while this process runs. */
  const typed = new Map<string, number>();
  /** Each name call being asked of an agent, with what ends it. */
  const asking = new Set<{ taskId: string; botId: string; stop: AbortController }>();
  /** Set once the engine closes: no call is begun, and none touches the record again. */
  let closed = false;

  const stopWhere = (match: (call: { taskId: string; botId: string }) => boolean): void => {
    for (const call of asking) if (match(call)) call.stop.abort();
  };

  const unsubscribe = record.subscribe((event) => {
    const taskId = event.taskId ?? "";
    if (event.kind === "task.titled" && event.payload.source === "person") {
      typed.set(taskId, (typed.get(taskId) ?? 0) + 1);
    } else if (event.kind === "task.deleted") {
      typed.delete(taskId);
      stopWhere((call) => call.taskId === taskId);
    } else if (event.kind === "bot.purged") {
      stopWhere((call) => call.botId === event.payload.botId);
    }
  });

  const oneAtATime = <T>(taskId: string, work: () => Promise<T>): Promise<T> => {
    const before = calls.get(taskId) ?? Promise.resolve();
    const run = before.then(work, work);
    const held = run.catch(() => {});
    calls.set(taskId, held);
    void held.then(() => {
      if (calls.get(taskId) === held) calls.delete(taskId);
    });
    return run;
  };

  /**
   * Asks the task's bot's own agent for a name of at most `maxChars` from `from`, as the bot's
   * sessions run: its subscription, its folder and its model. `{ name }`, the agent's answer, which
   * may be none; or `{ not }`: "stopped" when it was ended (by `given`, the task's deletion, its
   * bot's purge or the engine's close), "noModel" when no agent here can be asked. A name is never
   * taken for either, whatever it says.
   */
  const askAgent = async (
    task: Task,
    from: string,
    maxChars: number,
    given?: AbortSignal,
  ): Promise<Asked> => {
    const taskId = task.id;
    const call = { taskId, botId: task.botId, stop: new AbortController() };
    const { signal } = call.stop;
    const stop = (): void => call.stop.abort();
    given?.addEventListener("abort", stop, { once: true });
    asking.add(call);
    try {
      const bot = await unlessStopped(resolveBot(task.botId), signal);
      if (bot === "stopped") return STOPPED;
      // Never a bot the record has on an agent this engine doesn't offer, whatever adapter there is.
      // Nor one that needs a chosen model and has none: no model is picked for it in its place.
      // Nor from a task with a message sent for another machine: this engine's agent never reads
      // what was meant for that machine. A task with a message from Slack or Discord is named only by
      // an agent that can be held to only answering, as its runs are.
      const heard = record.view((state) =>
        state.messages(taskId).some((message) => message.via !== undefined),
      );
      const offered = record.view(
        (state) =>
          isOffered(state.bot(task.botId)?.agent) &&
          whyNotRunnable(state, task) === undefined &&
          state
            .messages(taskId)
            .every((message) => state.turnOfMessage(message.id)?.worksOn === undefined),
      );
      const adapter = bot === undefined || !offered ? undefined : agents.get(bot.agent);
      if (bot === undefined || adapter?.nameTask === undefined) return NO_MODEL;
      if (heard && adapter.capabilities().answersOnly !== true) return NO_MODEL;
      // Under the bot's subscription, as its sessions run; never on a folder that moved or changed.
      const subscription = record.view((state) =>
        state.subscription(bot.subscription ?? bot.agent),
      );
      // The list a turn of the bot's goes by, so the agent can pick a light model from it.
      const models = record.view((state) => {
        const stored =
          state.subscriptionState(bot.subscription ?? bot.agent)?.models ??
          state.subscriptionState(bot.agent)?.models ??
          null;
        return stored === null ? undefined : (JSON.parse(stored) as KeptModel[]);
      });
      // The task's words go to that model, as a run's do.
      const held = record.view((state) =>
        googleRunRefused(state, task.botId, bot.agent, bot.model, models ?? null),
      );
      if (held !== undefined) return NO_MODEL;
      const report = (payload: Payload) =>
        record.commit({
          id: `${REPORT_ID_PREFIX}home:${randomUUID()}`,
          kind: "subscription.home",
          payload,
          at: now(),
        });
      if (
        bot.home !== undefined &&
        (subscription === undefined || !checkHome(subscription, report))
      ) {
        return NO_MODEL;
      }
      const asked = adapter.nameTask({
        text: from,
        env,
        ...(bot.home === undefined ? {} : { home: bot.home }),
        cwd: bot.folder,
        ...(bot.botRules === undefined ? {} : { rules: bot.botRules }),
        signal,
        maxChars,
        ...(bot.model === undefined ? {} : { model: bot.model }),
        ...(models === undefined ? {} : { models }),
      });
      // Wrapped before the race, so an answer that reads "stopped" is never taken for a stop.
      const answer = await unlessStopped(
        asked.then((name): Asked => ({ name })),
        signal,
      );
      return answer === "stopped" || signal.aborted ? STOPPED : answer;
    } catch {
      return signal.aborted ? STOPPED : NO_MODEL;
    } finally {
      asking.delete(call);
      given?.removeEventListener("abort", stop);
    }
  };

  const NOT_SAVED: NameOutcome = { status: "failed", reason: "notSaved" };

  /**
   * Asks the bot's agent and commits its name. A press (`typedAt`: how many names the person had
   * typed when it was pressed) replaces a name typed before it and yields to one typed since. The
   * automatic call (no press) names only a task still called by its first message, checked when
   * it begins and again before it commits. `given` ends the call; so do the task's deletion, its
   * bot's purge and the engine's close, and a call ended so commits nothing.
   */
  const name = async (
    taskId: string,
    press: { typedAt: number } | undefined,
    given?: AbortSignal,
  ): Promise<NameOutcome> => {
    if (closed || given?.aborted === true) return NOT_SAVED;
    const found = record.view((state) => {
      const task = state.task(taskId);
      const messages = state.messages(taskId).filter((each) => !waitsForStart(state, each));
      return task && { task, from: nameFrom(messages) };
    });
    if (found === undefined) return NOT_SAVED;
    if (press === undefined && found.task.titleSource !== "first-message") {
      return { status: "failed", reason: "renamed" };
    }
    if (found.from === undefined) return { status: "failed", reason: "empty" };
    const asked = await askAgent(found.task, found.from, TITLE_MAX_CHARS, given);
    if ("not" in asked && asked.not === "noModel") return { status: "failed", reason: "noModel" };
    // Ended: by the engine's close, after which the record is not touched, or with nothing to save.
    if ("not" in asked || closed) return NOT_SAVED;
    // Nothing to name yet: the first-message name stays, and the person's next message asks again.
    if (asked.name === undefined) return { status: "failed", reason: "empty" };
    const title = cutAtWord(asked.name, TITLE_MAX_CHARS);
    // From here to the commit nothing is awaited, so no name can be typed in between.
    if (press !== undefined && (typed.get(taskId) ?? 0) !== press.typedAt) {
      return { status: "failed", reason: "renamed" };
    }
    const task = record.view((state) => state.task(taskId));
    if (task === undefined) return NOT_SAVED;
    if (press === undefined && task.titleSource !== "first-message") {
      return { status: "failed", reason: "renamed" };
    }
    if (task.title === title) return { status: "unchanged", name: title };
    try {
      const { receipt } = record.commit({
        id: `${REPORT_ID_PREFIX}name:${randomUUID()}`,
        kind: "task.named",
        payload: { taskId, title, overPerson: press !== undefined },
        at: now(),
      });
      if (receipt.status !== "accepted") return NOT_SAVED;
    } catch {
      // Refused while the engine closes, too: the call is not run again.
      return NOT_SAVED;
    }
    return { status: "renamed", name: title };
  };

  /**
   * A call's subject, asked of its bot's agent once the call has ended (`call.name`), from what
   * was said in it and how the bot replied, and kept with `call.subject`. Nothing is kept when no
   * agent can be asked or none answers: an app shows the call's first words meanwhile
   * (`callSubjectFloor`).
   */
  const nameCall = async (callId: string): Promise<void> => {
    if (closed) return;
    const found = record.view((state) => {
      const call = state.call(callId);
      const task = call && state.task(call.taskId);
      if (call === undefined || task === undefined || call.subject !== null) return undefined;
      const said = state.messages(call.taskId).filter((message) => message.call?.id === callId);
      return { task, from: nameFrom(said) };
    });
    if (found?.from === undefined) return;
    const asked = await askAgent(found.task, found.from, MAX_CALL_SUBJECT_CHARS);
    if ("not" in asked || asked.name === undefined || closed) return;
    try {
      record.commit({
        id: `${REPORT_ID_PREFIX}call-subject:${callId}`,
        kind: "call.subject",
        payload: { callId, subject: cutAtWord(asked.name, MAX_CALL_SUBJECT_CHARS) },
        at: now(),
      });
    } catch {
      // Refused while the engine closes: the call keeps its first words.
    }
  };

  return {
    pools: { "task.name": NAME_CALLS_AT_ONCE, "call.name": NAME_CALLS_AT_ONCE },
    handlers: {
      // Whatever the outcome, nothing is shown: a failure leaves the call's first words.
      async "call.name"(effect) {
        const callId = String(effect.payload.callId);
        await nameCall(callId);
        return undefined;
      },
      // Whatever the outcome, nothing is shown: a failure leaves the first-message name.
      async "task.name"(effect) {
        const taskId = String(effect.payload.taskId);
        await oneAtATime(taskId, () => name(taskId, undefined));
        return undefined;
      },
    },
    callers: {
      async "task.name.again"(payload, signal) {
        const taskId = typeof payload.taskId === "string" ? payload.taskId : "";
        if (record.view((state) => state.task(taskId)) === undefined) {
          return { refused: "That task does not exist." };
        }
        // A name typed after this press, even while it waits behind another call, wins.
        const press = { typedAt: typed.get(taskId) ?? 0 };
        try {
          return { value: await oneAtATime(taskId, () => name(taskId, press, signal)) };
        } catch {
          return { value: NOT_SAVED };
        }
      },
    },
    close() {
      closed = true;
      unsubscribe();
      stopWhere(() => true);
    },
  };
}
