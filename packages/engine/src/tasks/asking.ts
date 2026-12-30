// One question asked of a person's own agent, outside any bot or task: the app names a subscription
// and a model, gives a prompt and, if it wants one, the shape of the answer, and gets one answer or
// one plain refusal. It starts no task and writes no conversation. The agent is started as a task's
// name is asked of it (`AgentAdapter.askOnce`, beside `nameTask`), with no tools and no access.
import { randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { ASK_DEADLINE_MS, type AgentAdapter, type AskOnceAnswer } from "@clawtrate/agents";
import { z } from "zod";
import { entryFor, isId, type KeptModel } from "../agents/models.ts";
import type { EngineRecord } from "../record.ts";
import type { DirectCall } from "../server.ts";
import {
  checkHome,
  homeChangedLine,
  subscriptionName,
  type Subscription,
} from "../subscriptions/record.ts";
import type { Payload } from "../types.ts";
import {
  MODEL_TEXT_MAX_CHARS,
  isOffered,
  type AgentAskAnswer,
  type AgentAskStop,
  type AgentAskSubscriptions,
  type AskEndKind,
} from "../wire/frames.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { questionFolder, removeQuestionFolder } from "./question-folders.ts";

export { ASK_DEADLINE_MS };

/** How many questions the engine can answer at once, across all connections. */
const ASK_CONCURRENCY_LIMIT = 3;
const FIRST_REPLY_MS = 10 * 60_000;
const LONG_TOTAL_MS = 60 * 60_000;
const BACKSTOP_MARGIN_MS = 30_000;
/** The longest prompt a question may have. */
export const ASK_PROMPT_MAX_CHARS = 32_000;
/** The longest answer shape, as JSON. */
export const ASK_SCHEMA_MAX_CHARS = 16_000;
/** The longest answer kept: one longer is refused, never cut. */
export const ASK_ANSWER_MAX_CHARS = 32_000;
/** The longest model id a question may name. */
const MODEL_MAX_CHARS = 200;

const ASK_FIELDS = new Set([
  "skillSample",
  "questionId",
  "subscription",
  "model",
  "prompt",
  "schema",
  "effort",
  "wait",
  "images",
  "illustration",
]);
/** Check the PNG structure and limits. Studio redraws its pictures. The engine forwards the bytes. */
const PREVIEW_CHARS = 960 * 1024 - 512;
function previews(value: unknown): value is string[] {
  if (!Array.isArray(value) || !value.length || value.length > 4) return false;
  const limit = Math.floor(PREVIEW_CHARS / value.length);
  return value.every((data) => {
    if (
      typeof data !== "string" ||
      data.length > limit ||
      data.length % 4 ||
      !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(data)
    )
      return false;
    const bytes = Buffer.from(data, "base64");
    if (
      bytes.length < 57 ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.toString("latin1", 12, 16) !== "IHDR"
    )
      return false;
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    if (!width || !height || width > 960 || height > 960) return false;
    let pixels = false;
    for (let at = 8; at + 12 <= bytes.length;) {
      const size = bytes.readUInt32BE(at);
      const end = at + 8 + size;
      if (end + 4 > bytes.length || crc32(bytes.subarray(at + 4, end)) !== bytes.readUInt32BE(end))
        return false;
      const kind = bytes.toString("latin1", at + 4, at + 8);
      if (kind === "IEND") return pixels && !size && end + 4 === bytes.length;
      if (kind === "IDAT" && size) pixels = true;
      if (kind === "acTL" || (kind === "IHDR" && at !== 8)) return false;
      at = end + 4;
    }
    return false;
  });
}

const ASK_UNSUPPORTED = "Update the engine to use this.";
const ASK_EFFORT_NOT_OFFERED = "That model doesn't offer this quality level. Choose another level.";

export const ASK_CLOSING = "The engine is closing.";
export const ASK_BUSY = "A question is already being answered here. Wait for it, or stop it.";
export const ASK_STOPPED = "The question was stopped.";
export const ASK_NO_SUBSCRIPTION = "That subscription does not exist.";
export const ASK_NOT_A_QUESTION = "Write a question to ask.";
export const ASK_TOO_LONG = "That question is too long.";
export const ASK_NO_MODEL = "Choose a model to ask.";
export const ASK_BAD_SHAPE = "That answer shape can't be checked.";
export const ASK_ANSWER_TOO_LONG = "The answer was too long.";
export const ASK_WRONG_SHAPE = "The answer wasn't in the shape asked for.";

function duration(ms: number): string {
  const [value, unit] =
    ms % 3_600_000 === 0
      ? [ms / 3_600_000, "hour"]
      : ms % 60_000 === 0
        ? [ms / 60_000, "minute"]
        : [ms / 1000, "second"];
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

/** The plain line for each way a subscription can't answer, naming it as a person knows it. */
export const askLines = {
  cannotAnswer: (who: string) => `${who} can't answer a question here yet.`,
  signedOut: (who: string) => `${who} is signed out. Sign in to it in Settings.`,
  usedUp: (who: string) => `${who} has reached its usage limit. Try again once it resets.`,
  noModels: (who: string) => `${who} has no models listed yet. Look again in Settings.`,
  notOffered: (who: string) => `${who} doesn't offer that model.`,
  late: (who: string) => `${who} didn't answer in time.`,
  lateStart: (who: string, ms: number) => `${who} didn't start a reply within ${duration(ms)}.`,
  lateFinish: (who: string, ms: number) =>
    `${who} was stopped after ${duration(ms)} without an answer.`,
  noAnswer: (who: string) => `${who} gave no answer.`,
};

export interface AskerOptions {
  /** The locked engine home, separate from every subscription home. */
  home: string;
  log?: (line: string) => void;
  record: EngineRecord;
  agents: ReadonlyMap<string, AgentAdapter>;
  /** The environment an agent's program runs with. */
  env?: Readonly<Record<string, string>>;
  now?: () => number;
  /** How long a question has; `ASK_DEADLINE_MS` when not given. */
  deadlineMs?: number;
  /** Long waits can be shortened in tests. */
  firstReplyMs?: number;
  longTotalMs?: number;
  /** Tests can advance the two question timers independently of the rest of the engine. */
  after?: (ms: number, run: () => void) => () => void;
  /** Tests can exercise the engine-wide limit with fewer connections. */
  concurrencyLimit?: number;
}

/** The wait this program can actually honour. Only the engine sets the limits. */
function waitFor(adapter: AgentAdapter, wait: "short" | "long" | undefined, options: AskerOptions) {
  return wait === "long" && adapter.reportsFirstOutput
    ? {
        wait: "long" as const,
        firstReplyMs: options.firstReplyMs ?? FIRST_REPLY_MS,
        totalMs: options.longTotalMs ?? LONG_TOTAL_MS,
      }
    : { wait: "short" as const, totalMs: options.deadlineMs ?? ASK_DEADLINE_MS };
}

export interface Asker {
  /** `agent.ask`, `agent.ask.stop` and `agent.ask.subscriptions`. */
  readonly callers: Record<string, DirectCall>;
  /** Ends every question at once, without waiting; none touches the record after. */
  close(): void;
}

type Refusal = { refused: string; kind: AskEndKind };

type Answered = { value: AgentAskAnswer | AgentAskStop | AgentAskSubscriptions } | Refusal;

/** An ISO 8601 time that names its zone, in milliseconds; null for one that does not. */
function zonedTime(text: string | undefined): number | null {
  if (text === undefined || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return null;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : at;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The shape's checker, or undefined when it is not a JSON schema this engine can check. */
function shapeOf(schema: Record<string, unknown>): z.ZodType | undefined {
  try {
    return z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return undefined;
  }
}

/** The JSON value an answer holds: alone, or alone in one code fence. Undefined when none. */
function jsonOf(text: string): { value: unknown } | undefined {
  const fenced = /^```[a-z]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  try {
    return { value: JSON.parse(fenced?.[1] ?? text) as unknown };
  } catch {
    return undefined;
  }
}

/** Settles as `work` does, or with "stopped" once `signal` aborts, whichever is first. */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T | "stopped"> {
  let stop = (): void => {};
  const stopped = new Promise<"stopped">((resolve) => {
    stop = () => resolve("stopped");
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", stop));
}

function afterMs(ms: number, run: () => void) {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export function createAsker(options: AskerOptions): Asker {
  const {
    record,
    agents,
    env = {},
    now = Date.now,
    after = afterMs,
    concurrencyLimit = ASK_CONCURRENCY_LIMIT,
  } = options;
  /**
   * The question each connection has in hand, by the signal its server gives every call of that
   * connection, which aborts when it goes: one question at a time on a connection.
   */
  const asking = new Map<AbortSignal, { stop: AbortController; questionId: string | undefined }>();
  /** Set once the engine closes: no question is begun, and none touches the record again. */
  let closed = false;

  /** The adapter that answers questions on `subscription`'s agent, when this engine offers it. */
  const answererOf = (subscription: Subscription): AgentAdapter | undefined => {
    if (!isOffered(subscription.agent)) return undefined;
    const adapter = agents.get(subscription.agent);
    return adapter?.askOnce === undefined ? undefined : adapter;
  };

  const commit = (kind: string, payload: Payload): void => {
    if (closed) return;
    try {
      record.commit({ id: `${REPORT_ID_PREFIX}ask:${randomUUID()}`, kind, payload, at: now() });
    } catch {
      // Refused while the engine closes: the answer stands without it.
    }
  };

  /** A subscription as Settings names it, at a sentence's start. */
  /** Why `subscription` can't answer on `model` now, from what the record keeps; or none. */
  const whyNot = (
    subscription: Subscription,
    model: string,
    effort: string | undefined,
  ): Refusal | undefined => {
    const who = subscriptionName(subscription);
    if (answererOf(subscription) === undefined)
      return { refused: askLines.cannotAnswer(who), kind: "cannot-answer" };
    if (subscription.homeChanged)
      return { refused: homeChangedLine(subscriptionName(subscription)), kind: "home-changed" };
    const { id, agent } = subscription;
    return record.view((state) => {
      const own = state.subscriptionState(id);
      const seen = own?.modelsSeen == null ? null : (JSON.parse(own.modelsSeen) as Payload);
      if (seen?.signedIn === false) return { refused: askLines.signedOut(who), kind: "signed-out" };
      if (own?.outAt != null && own.outUntil !== null && own.outUntil > now()) {
        return { refused: askLines.usedUp(who), kind: "usage-limit" };
      }
      // The list a turn on it goes by: its own, else its agent's.
      const stored = own?.models ?? state.subscriptionState(agent)?.models ?? null;
      if (stored === null) return { refused: askLines.noModels(who), kind: "no-models" };
      const entry = entryFor(JSON.parse(stored) as KeptModel[], model);
      if (!entry) return { refused: askLines.notOffered(who), kind: "model-not-offered" };
      if (effort !== undefined && !entry.efforts.includes(effort))
        return { refused: ASK_EFFORT_NOT_OFFERED, kind: "effort-not-offered" };
      return undefined;
    });
  };

  /** What became of a call that ended with `ended`: the answer, checked, or a plain refusal. */
  const settle = (
    subscription: Subscription,
    ended: AskOnceAnswer,
    shape: z.ZodType | undefined,
  ): Answered => {
    const who = subscriptionName(subscription);
    const subscriptionId = subscription.id;
    // A result with text cleared a past usage limit even if the answer failed its checks.
    if (
      ("answer" in ended || "answerChars" in ended.failure) &&
      record.view((state) => state.subscriptionState(subscriptionId)?.outAt != null)
    ) {
      commit("subscription.back", { subscriptionId });
    }
    if ("failure" in ended) {
      const { failure } = ended;
      if (failure.kind === "other" && failure.notLimited)
        return {
          refused: "Claude Code didn’t confirm a protected start. Your sample wasn’t sent.",
          kind: "unsupported",
        };
      switch (failure.kind) {
        case "usage_limit":
          // Marked as a turn that stopped on its limit marks it.
          commit("subscription.out", { subscriptionId, until: zonedTime(failure.resetsAt) });
          return { refused: askLines.usedUp(who), kind: "usage-limit" };
        case "not_signed_in":
        case "auth_required":
          return { refused: askLines.signedOut(who), kind: "signed-out" };
        case "model_refused":
          return { refused: askLines.notOffered(who), kind: "model-not-offered" };
        case "effort_refused":
          return { refused: ASK_EFFORT_NOT_OFFERED, kind: "effort-not-offered" };
        case "program_limit":
          return { refused: askLines.noAnswer(who), kind: "program-limit" };
        case "answer_too_long":
          return { refused: ASK_ANSWER_TOO_LONG, kind: "answer-too-long" };
        case "output_cut":
          // The cut JSON used to be unreadable, unlike a complete but overlong answer.
          return { refused: askLines.noAnswer(who), kind: "answer-too-long" };
        case "declined":
        case "incomplete": {
          const chars = failure.answerChars ?? 0;
          if (chars > ASK_ANSWER_MAX_CHARS)
            return { refused: ASK_ANSWER_TOO_LONG, kind: failure.kind };
          return {
            refused: chars > 0 && shape !== undefined ? ASK_WRONG_SHAPE : askLines.noAnswer(who),
            kind: failure.kind,
          };
        }
        default:
          return { refused: askLines.noAnswer(who), kind: "failed" };
      }
    }
    const text = ended.answer.trim();
    if (text === "") return { refused: askLines.noAnswer(who), kind: "no-answer" };
    if (text.length > ASK_ANSWER_MAX_CHARS)
      return { refused: ASK_ANSWER_TOO_LONG, kind: "answer-too-long" };
    if (shape === undefined) return { value: { answer: text } };
    const json = jsonOf(text);
    if (json === undefined || !shape.safeParse(json.value).success) {
      return { refused: ASK_WRONG_SHAPE, kind: "wrong-shape" };
    }
    return { value: { answer: json.value } };
  };

  const ask: DirectCall = async (payload, gone): Promise<Answered> => {
    const arrived = now();
    if (closed) return { refused: ASK_CLOSING, kind: "closing" };
    if (gone.aborted) return { refused: ASK_STOPPED, kind: "stopped" };
    if (asking.has(gone)) return { refused: ASK_BUSY, kind: "busy" };
    if (asking.size >= concurrencyLimit) {
      const requests = concurrencyLimit === 1 ? "request" : "requests";
      return {
        refused: `The engine is busy with ${concurrencyLimit} other ${requests}. Try again when one finishes.`,
        kind: "engine-busy",
      };
    }
    const { wait, images, illustration, skillSample, questionId } = payload;
    if (
      questionId !== undefined &&
      (typeof questionId !== "string" || !questionId || questionId.length > 128)
    )
      return { refused: ASK_UNSUPPORTED, kind: "unsupported" };
    if (
      skillSample !== undefined &&
      (skillSample !== true ||
        !questionId ||
        env.CLAWTRATE_SKILL_SAMPLES !== "1" ||
        images !== undefined ||
        illustration !== undefined ||
        wait !== undefined)
    )
      return { refused: ASK_UNSUPPORTED, kind: "unsupported" };
    if (
      illustration !== undefined &&
      (illustration !== true ||
        payload.schema !== undefined ||
        wait !== "long" ||
        typeof payload.prompt !== "string" ||
        payload.prompt.length > 4800)
    )
      return { refused: "Choose a shorter artwork brief.", kind: "bad-request" };
    if (images !== undefined && !previews(images))
      return { refused: "Choose up to four readable image previews.", kind: "bad-request" };
    if (
      Object.keys(payload).some((key) => !ASK_FIELDS.has(key)) ||
      (wait !== undefined && wait !== "short" && wait !== "long")
    )
      return { refused: ASK_UNSUPPORTED, kind: "unsupported" };
    const { subscription: subscriptionId, model, prompt, schema, effort } = payload;
    if (typeof prompt !== "string" || prompt.trim() === "")
      return { refused: ASK_NOT_A_QUESTION, kind: "bad-request" };
    if (prompt.length > ASK_PROMPT_MAX_CHARS)
      return { refused: ASK_TOO_LONG, kind: "question-too-long" };
    if (typeof model !== "string" || model.trim() === "" || model.length > MODEL_MAX_CHARS) {
      return { refused: ASK_NO_MODEL, kind: "bad-request" };
    }
    // Bound the input before cleaning it. A listed id can take two UTF-16 units per code point.
    if (
      effort !== undefined &&
      (typeof effort !== "string" || effort.length > 2 * MODEL_TEXT_MAX_CHARS || !isId(effort))
    ) {
      return { refused: ASK_EFFORT_NOT_OFFERED, kind: "effort-not-offered" };
    }
    let shape: z.ZodType | undefined;
    if (schema !== undefined) {
      if (!isPlainObject(schema) || JSON.stringify(schema).length > ASK_SCHEMA_MAX_CHARS) {
        return { refused: ASK_BAD_SHAPE, kind: "bad-request" };
      }
      shape = shapeOf(schema);
      if (shape === undefined) return { refused: ASK_BAD_SHAPE, kind: "bad-request" };
    }
    const subscription =
      typeof subscriptionId === "string"
        ? record.view((state) => state.subscription(subscriptionId))
        : undefined;
    if (subscription === undefined)
      return { refused: ASK_NO_SUBSCRIPTION, kind: "no-subscription" };
    if (skillSample && subscription.agent !== "claude" && subscription.agent !== "codex")
      return { refused: ASK_UNSUPPORTED, kind: "unsupported" };
    const why = whyNot(subscription, model, effort);
    if (why !== undefined) return why;
    // Never on a folder that moved or changed, as for a turn or a name.
    if (!checkHome(subscription, (report) => commit("subscription.home", report))) {
      return { refused: homeChangedLine(subscriptionName(subscription)), kind: "home-changed" };
    }
    const adapter = answererOf(subscription)!;
    if (
      illustration &&
      (subscription.agent !== "codex" ||
        !adapter.illustrate ||
        !adapter.acceptsAskImages ||
        !adapter.reportsFirstOutput)
    )
      return { refused: "This subscription doesn't offer illustrations.", kind: "unsupported" };
    if (images && !adapter.acceptsAskImages)
      return {
        refused:
          "This subscription can’t receive image references. Choose another model or remove the images.",
        kind: "unsupported",
      };
    const stop = new AbortController();
    const end = (): void => stop.abort();
    gone.addEventListener("abort", end, { once: true });
    // Reserve the connection and its place in the engine before the first await. The same
    // finally releases both, including when the folder or the program could not be started.
    asking.set(gone, { stop, questionId });
    const limits = waitFor(adapter, wait, options);
    const who = subscriptionName(subscription);
    let late: Refusal | undefined;
    const expire = (refusal: Refusal) => {
      if (stop.signal.aborted) return;
      late = refusal;
      stop.abort();
    };
    const stopped = (): Refusal =>
      closed
        ? { refused: ASK_CLOSING, kind: "closing" }
        : (late ?? { refused: ASK_STOPPED, kind: "stopped" });
    const cancelTotal = after(Math.max(0, limits.totalMs - (now() - arrived)), () =>
      expire({
        kind: "timed-out",
        refused:
          limits.wait === "long" ? askLines.lateFinish(who, limits.totalMs) : askLines.late(who),
      }),
    );
    let cancelFirst: (() => void) | undefined;
    let waiting = true;
    const progress =
      limits.wait === "long"
        ? {
            firstReplyMs: limits.firstReplyMs,
            onProgramStart() {
              if (!waiting || cancelFirst || stop.signal.aborted) return;
              cancelFirst = after(limits.firstReplyMs, () =>
                expire({
                  kind: "timed-out-first-reply",
                  refused: askLines.lateStart(who, limits.firstReplyMs),
                }),
              );
            },
            onFirstOutput() {
              waiting = false;
              cancelFirst?.();
            },
          }
        : {};
    let folder: string | undefined;
    try {
      // A fresh folder for this question alone, including any temporary image files.
      try {
        folder = await questionFolder(options.home, images !== undefined);
      } catch {
        if (stop.signal.aborted) return stopped();
        return { refused: askLines.noAnswer(who), kind: "failed" };
      }
      if (stop.signal.aborted) return stopped();
      let ended: AskOnceAnswer | "stopped";
      try {
        const input = {
          prompt,
          ...(skillSample && { skillSample: true as const }),
          ...(images ? { images } : {}),
          ...(schema === undefined ? {} : { schema: schema as Record<string, unknown> }),
          model,
          ...(effort === undefined ? {} : { effort }),
          env,
          ...(subscription.home === null ? {} : { home: subscription.home }),
          cwd: folder,
          deadlineMs: limits.totalMs + BACKSTOP_MARGIN_MS,
          ...progress,
          signal: stop.signal,
        };
        if (illustration) {
          const result = await unlessStopped(
            adapter.illustrate!({
              ...input,
              onIllustrationIssue(line) {
                try {
                  options.log?.("Studio illustration: " + line);
                } catch {
                  // A broken local log must not change the refusal or strand a question.
                }
              },
            }),
            stop.signal,
          );
          if (result === "stopped" || stop.signal.aborted) return stopped();
          if ("kind" in result) {
            const messages = {
              "image-setup":
                "Studio couldn’t verify the ChatGPT connection for images. Your theme is unchanged.",
              "image-access":
                "GPT Image isn’t available on this plan. Set Use GPT Image Gen to No to continue.",
              "image-limit":
                "Your ChatGPT image allowance is used up. Try later or set Use GPT Image Gen to No.",
              "image-empty":
                "ChatGPT didn’t return an illustration. Your draft is here. Try again or set Use GPT Image Gen to No.",
              "signed-out": askLines.signedOut(who),
            };
            return { refused: messages[result.kind], kind: result.kind };
          }
          const answer = { route: "chatgpt", model: "gpt-image", photo: result.photo };
          if (
            JSON.stringify(answer).length > 3 * 1024 * 1024 ||
            !/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.photo)
          )
            return { refused: "The illustration could not be read.", kind: "image-empty" };
          return { value: { answer } };
        }
        ended = await unlessStopped(adapter.askOnce!(input), stop.signal);
      } catch {
        if (stop.signal.aborted) return stopped();
        return { refused: askLines.noAnswer(who), kind: "failed" };
      }
      if (ended === "stopped" || stop.signal.aborted) return stopped();
      return settle(subscription, ended, shape);
    } finally {
      waiting = false;
      cancelFirst?.();
      cancelTotal();
      gone.removeEventListener("abort", end);
      if (asking.get(gone)?.stop === stop) asking.delete(gone);
      // Only the folder made above, which the program had for this one call.
      if (folder !== undefined) await removeQuestionFolder(folder, options.log);
    }
  };

  return {
    callers: {
      "agent.ask": ask,
      async "agent.ask.stop"({ questionId }, gone) {
        const going = asking.get(gone);
        if (!going || going.questionId !== questionId)
          return { value: { result: "none" } satisfies AgentAskStop };
        going.stop.abort();
        return { value: { result: "stopped" } satisfies AgentAskStop };
      },
      async "agent.ask.subscriptions"() {
        if (closed) return { refused: ASK_CLOSING };
        const subscriptions: string[] = [];
        const asks: NonNullable<AgentAskSubscriptions["asks"]> = {};
        for (const subscription of record.view((state) => state.subscriptions())) {
          const adapter = answererOf(subscription);
          if (!adapter) continue;
          subscriptions.push(subscription.id);
          const limits = waitFor(adapter, "long", options);
          asks[subscription.agent] = {
            effort: true,
            ...(adapter.acceptsAskImages ? { images: true } : {}),
            ...(subscription.agent === "codex" &&
            adapter.illustrate &&
            adapter.acceptsAskImages &&
            limits.wait === "long"
              ? { illustration: true }
              : {}),
            ...(limits.wait === "long"
              ? { long: { firstReplyMs: limits.firstReplyMs, totalMs: limits.totalMs } }
              : {}),
          };
        }
        return { value: { subscriptions, asks } satisfies AgentAskSubscriptions };
      },
    },
    close() {
      closed = true;
      for (const { stop } of asking.values()) stop.abort();
    },
  };
}
