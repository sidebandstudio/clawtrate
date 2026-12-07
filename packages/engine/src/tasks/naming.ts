// A task's name from its bot's own agent: asked once a task is named from its first message, and
// again when a person asks. It never holds up the task's turns: the effect has a lane of its own.
import { randomUUID } from "node:crypto";
import type { AgentAdapter } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import type { BotSetup } from "../turns/runner.ts";
import type { Message, Payload } from "../types.ts";
import { EngineClosingError, REPORT_ID_PREFIX, type EffectHandler } from "../worker.ts";
import { cutAtWord, TITLE_MAX_CHARS } from "./commands.ts";

/** The person's first message and the bot's first reply are each cut to this many characters. */
export const NAME_FROM_CHARS = 2000;

export type NameFailure = "empty" | "noModel" | "renamed" | "notSaved";
export type NameOutcome =
  { status: "renamed" | "unchanged"; name: string } | { status: "failed"; reason: NameFailure };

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
  /** `task.name`, which the first-message name queues. */
  readonly handlers: Record<string, EffectHandler>;
  /** `task.name.again`, answered when its call ends. */
  readonly callers: Record<string, (payload: Payload) => Promise<NameAnswer>>;
  close(): void;
}

type NameAnswer = { value: NameOutcome } | { refused: string };

/** What the agent names the task from: what the person asked and how the bot began. */
function nameFrom(messages: readonly Message[]): string | undefined {
  const asked = messages.find((message) => message.role === "person");
  if (asked === undefined || asked.text.trim() === "") return undefined;
  const reply = messages.find(
    (message) => message.role === "bot" && message.ordinal > asked.ordinal,
  );
  const said = `The person wrote:\n${cutAtWord(asked.text.trim(), NAME_FROM_CHARS)}`;
  if (reply === undefined || reply.text.trim() === "") return said;
  return `${said}\n\nThe bot replied:\n${cutAtWord(reply.text.trim(), NAME_FROM_CHARS)}`;
}

export function createNamer(options: NamerOptions): Namer {
  const { record, agents, resolveBot, env = {}, now = Date.now } = options;
  /** The call each task has in hand: a task's calls run one at a time. */
  const calls = new Map<string, Promise<unknown>>();
  /** How many names a person has typed for each task while this process runs. */
  const typed = new Map<string, number>();

  const unsubscribe = record.subscribe((event) => {
    if (event.kind !== "task.titled" || event.payload.source !== "person") return;
    const taskId = event.taskId ?? "";
    typed.set(taskId, (typed.get(taskId) ?? 0) + 1);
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
   * Asks the bot's agent and commits its name. `overPerson`: a name the person typed before now
   * is replaced; one typed while the agent was asked always wins.
   */
  const name = async (taskId: string, overPerson: boolean): Promise<NameOutcome> => {
    const typedBefore = typed.get(taskId) ?? 0;
    const found = record.view((state) => {
      const task = state.task(taskId);
      return task && { task, from: nameFrom(state.messages(taskId)) };
    });
    if (found === undefined) return { status: "failed", reason: "notSaved" };
    if (found.from === undefined) return { status: "failed", reason: "empty" };
    const bot = await resolveBot(found.task.botId);
    const adapter = bot === undefined ? undefined : agents.get(bot.agent);
    if (bot === undefined || adapter?.nameTask === undefined) {
      return { status: "failed", reason: "noModel" };
    }
    let given: string;
    try {
      given = await adapter.nameTask({ text: found.from, env, cwd: bot.folder });
    } catch {
      return { status: "failed", reason: "noModel" };
    }
    const title = cutAtWord(given, TITLE_MAX_CHARS);
    // From here to the commit nothing is awaited, so no name can be typed in between.
    if ((typed.get(taskId) ?? 0) !== typedBefore) return { status: "failed", reason: "renamed" };
    const task = record.view((state) => state.task(taskId));
    if (task === undefined) return { status: "failed", reason: "notSaved" };
    if (!overPerson && task.titleSource === "person") {
      return { status: "failed", reason: "renamed" };
    }
    if (task.title === title) return { status: "unchanged", name: title };
    try {
      const { receipt } = record.commit({
        id: `${REPORT_ID_PREFIX}name:${randomUUID()}`,
        kind: "task.named",
        payload: { taskId, title, overPerson },
        at: now(),
      });
      if (receipt.status !== "accepted") return { status: "failed", reason: "notSaved" };
    } catch (error) {
      if (error instanceof EngineClosingError) throw error;
      return { status: "failed", reason: "notSaved" };
    }
    return { status: "renamed", name: title };
  };

  return {
    handlers: {
      // Whatever the outcome, nothing is shown: a failure leaves the first-message name.
      async "task.name"(effect) {
        const taskId = String(effect.payload.taskId);
        await oneAtATime(taskId, () => name(taskId, false));
        return undefined;
      },
    },
    callers: {
      async "task.name.again"(payload) {
        const taskId = typeof payload.taskId === "string" ? payload.taskId : "";
        if (record.view((state) => state.task(taskId)) === undefined) {
          return { refused: "That task does not exist." };
        }
        try {
          return { value: await oneAtATime(taskId, () => name(taskId, true)) };
        } catch {
          return { value: { status: "failed", reason: "notSaved" } };
        }
      },
    },
    close: unsubscribe,
  };
}
