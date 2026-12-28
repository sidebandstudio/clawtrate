// What the agent asks the person: a permission for a tool call, or a form of questions. Each is
// shown as request events, one a part, and replied to once every part has its answer. A request
// the adapter cannot read is still shown, with one way out, Decline; nothing is answered for the
// person and nothing is dropped.

import type { RequestAction, RequestAnswer, RequestEvent, RequestOption } from "../adapter.ts";
import { cleanText } from "../text.ts";
import { isRecord, text, type PermissionOption } from "./protocol.ts";
import type { RpcId } from "./rpc.ts";
import { toolItemId } from "./updates.ts";

/** The longest prompt a card shows. */
export const ASK_PROMPT_MAX_CHARS = 400;
/** The longest label an option shows. */
export const ASK_LABEL_MAX_CHARS = 80;
/** The option every request the adapter cannot read offers. */
export const DECLINE: RequestOption = { id: "decline", label: "Decline" };
/**
 * The id a card has for an agent's own choice whose id is that of `DECLINE`, when it isn't the no for
 * this once: closing the card sends `DECLINE`, and must never pick that choice.
 */
export const DECLINE_CHOICE = `${DECLINE.id}:choice`;
/** What a permission's one-time options are on its card, by their kind, as every program's are. */
const ONE_TIME: Readonly<Record<string, RequestOption>> = {
  allow_once: { id: "allow_once", label: "Allow once" },
  reject_once: { id: DECLINE.id, label: "Don't allow" },
};

export interface AskPart {
  readonly kind: "question" | "approval";
  readonly prompt: string;
  readonly options: readonly RequestOption[];
  /** It takes words of the person's own. */
  readonly freeText: boolean;
  readonly action?: RequestAction;
}

/** What a permission request is for, by its tool call; its card has the title without a `prompt`. */
export type AskedFor = Partial<Pick<AskPart, "prompt" | "action">>;

export interface AcpAsk {
  readonly parts: readonly AskPart[];
  /** The agent's reply once every part is answered, in the parts' order. */
  reply(answers: readonly RequestAnswer[]): unknown;
  /** The agent's reply when the turn stops or ends before the person answered. */
  readonly cancelled: unknown;
  /** The agent's id for the tool call it waits to run, when it names one. */
  readonly toolCallId?: string;
  /** The option that says no to a permission, this once. */
  readonly no?: string;
  /** The agent's reply when the person closed one of the parts without an answer. */
  readonly closed: unknown;
}

/** One question of an agent's own form, with the value each option sends. */
export interface FormQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly options: readonly RequestOption[];
  readonly freeText: boolean;
}

/** An agent's form, read: its questions, and the content an accepted form sends. */
export interface QuestionForm {
  readonly questions: readonly FormQuestion[];
  /** The content from each question's answer, in the questions' order. */
  content(answers: readonly RequestAnswer[]): Record<string, string>;
}

const shown = (value: unknown, max: number, fallback: string): string => {
  const cleaned = typeof value === "string" ? cleanText(value, max) : "";
  return cleaned === "" ? fallback : cleaned;
};

/**
 * A request the adapter cannot read: it says what the agent said, and offers Decline, which sends
 * `declined`; a turn that ends first sends `cancelled`.
 */
function unreadable(
  prompt: unknown,
  fallback: string,
  declined: unknown,
  cancelled: unknown,
): AcpAsk {
  return {
    parts: [
      {
        kind: "question",
        prompt: shown(prompt, ASK_PROMPT_MAX_CHARS, fallback),
        options: [DECLINE],
        freeText: false,
      },
    ],
    reply: () => declined,
    closed: declined,
    cancelled,
  };
}

const PERMISSION_CANCELLED = { outcome: { outcome: "cancelled" } };

/**
 * The options a card shows for the agent's `given` ones, in their order: a no, and at most one yes,
 * both for this once, are the same as every program's, whatever the agent calls them. Any others
 * are the agent's own.
 */
function shownOptions(given: readonly PermissionOption[]): readonly RequestOption[] {
  const kinds = given.map(({ kind }) => kind ?? "");
  const plain =
    kinds.includes("reject_once") &&
    new Set(kinds).size === kinds.length &&
    kinds.every((kind) => Object.hasOwn(ONE_TIME, kind));
  return given.map(({ optionId, name, kind }) =>
    plain
      ? ONE_TIME[kind!]!
      : {
          id: optionId === DECLINE.id && kind !== "reject_once" ? DECLINE_CHOICE : optionId,
          label: name,
        },
  );
}

/**
 * `session/request_permission`: what `asked` reads in the tool call, whole, or else its title, and
 * the agent's options (`shownOptions`); with `kinds`, only its options of those kinds.
 */
export function permissionAsk(
  params: unknown,
  agentName: string,
  kinds?: readonly string[],
  asked?: (call: Record<string, unknown>) => AskedFor,
): AcpAsk {
  const fallback = `${agentName} asks to use a tool`;
  const call = isRecord(params) && isRecord(params.toolCall) ? params.toolCall : {};
  const given = isRecord(params) && Array.isArray(params.options) ? params.options : [];
  const options = given.flatMap((option): PermissionOption[] => {
    if (!isRecord(option)) return [];
    const kind = text(option.kind);
    if (kinds !== undefined && !kinds.includes(kind ?? "")) return [];
    const optionId = text(option.optionId);
    if (optionId === undefined || optionId === "") return [];
    const name = shown(option.name, ASK_LABEL_MAX_CHARS, optionId);
    return [{ optionId, name, ...(kind !== undefined && { kind }) }];
  });
  const { prompt: said, action } = asked?.(call) ?? {};
  const callId = text(call.toolCallId);
  const named = callId ? { toolCallId: callId } : {};
  // Two under one id: a no could reach the agent as its yes.
  const ids = new Set(options.map(({ optionId }) => optionId));
  if (options.length === 0 || ids.size < options.length)
    return {
      ...unreadable(said ?? call.title, fallback, PERMISSION_CANCELLED, PERMISSION_CANCELLED),
      ...named,
    };
  const offered = shownOptions(options);
  const no = offered[options.findIndex(({ kind }) => kind === "reject_once")];
  return {
    ...named,
    ...(no && { no: no.id }),
    parts: [
      {
        kind: "approval",
        prompt: said ?? shown(call.title, ASK_PROMPT_MAX_CHARS, fallback),
        options: offered,
        freeText: false,
        ...(action && { action }),
      },
    ],
    reply: ([answer]) => {
      const chosen =
        answer !== undefined && "optionId" in answer
          ? options[offered.findIndex(({ id }) => id === answer.optionId)]
          : undefined;
      return chosen
        ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
        : PERMISSION_CANCELLED;
    },
    closed: PERMISSION_CANCELLED,
    cancelled: PERMISSION_CANCELLED,
  };
}

const ELICITATION_CANCELLED = { action: "cancel" };
const ELICITATION_DECLINED = { action: "decline" };

/** `elicitation/create`: a form the agent's own reading knows, else one card with Decline. */
export function elicitationAsk(
  params: unknown,
  agentName: string,
  read: ((request: unknown) => QuestionForm | undefined) | undefined,
): AcpAsk {
  const message = isRecord(params) ? params.message : undefined;
  const form = isRecord(params) && params.mode === "form" ? read?.(params) : undefined;
  if (form === undefined || form.questions.length === 0)
    return unreadable(
      message,
      `${agentName} asks a question`,
      ELICITATION_DECLINED,
      ELICITATION_CANCELLED,
    );
  return {
    parts: form.questions.map((question) => ({
      kind: "question",
      prompt: shown(question.prompt, ASK_PROMPT_MAX_CHARS, `${agentName} asks a question`),
      options: question.options,
      freeText: question.freeText,
    })),
    reply: (answers) => ({ action: "accept", content: form.content(answers) }),
    closed: ELICITATION_DECLINED,
    cancelled: ELICITATION_CANCELLED,
  };
}

interface Asked {
  readonly rpcId: RpcId;
  readonly ask: AcpAsk;
  readonly turnId: string;
  readonly answers: (RequestAnswer | undefined)[];
  readonly events: readonly RequestEvent[];
}

/** What the id of each request here starts with. */
export const ACP_ASK = "acp:";

/** The agent's requests waiting for the person. */
export class OpenAsks {
  readonly #byEvent = new Map<string, Asked>();

  /** The events that show the request, one a part. */
  add(rpcId: RpcId, ask: AcpAsk, turnId: string): readonly RequestEvent[] {
    const single = ask.parts.length === 1;
    const events = ask.parts.map((part, index): RequestEvent => ({
      type: "request",
      turnId,
      id: `${ACP_ASK}${rpcId}${single ? "" : `/${index + 1}`}`,
      kind: part.kind,
      prompt: part.prompt,
      options: part.options,
      status: "open",
      ...(part.action && { action: part.action }),
      ...(part.kind === "question" && !part.freeText && { optionsOnly: true as const }),
      // The tool call's own work item, as the turn's updates show it: it waits, not works.
      ...(ask.toolCallId === undefined ? {} : { itemId: toolItemId(turnId, ask.toolCallId) }),
    }));
    const asked: Asked = { rpcId, ask, turnId, answers: events.map(() => undefined), events };
    for (const event of events) this.#byEvent.set(event.id, asked);
    return events;
  }

  /** Whether a request about the call `toolCallId` still waits for its answer. */
  waitsOn(toolCallId: string): boolean {
    return [...this.#byEvent.values()].some(({ ask }) => ask.toolCallId === toolCallId);
  }

  /**
   * The answered event, and the agent's reply once the last part is answered; `refused` is the ask
   * it says no to. A request closed without an answer comes as `DECLINE`, offered or not: a
   * permission's own no then, and for a form the whole of it declined at once, with the parts still
   * open `dismissed`, as nothing said to them would reach the agent.
   */
  answer(
    requestId: string,
    given: RequestAnswer,
  ): {
    readonly event: RequestEvent;
    readonly dismissed?: readonly RequestEvent[];
    readonly reply?: { id: RpcId; result: unknown };
    readonly refused?: AcpAsk;
  } {
    const asked = this.#byEvent.get(requestId);
    if (!asked) throw new Error(`no open request ${requestId}`);
    const index = asked.events.findIndex((event) => event.id === requestId);
    const part = asked.ask.parts[index]!;
    const offers = (id: string) => part.options.some((option) => option.id === id);
    const closes = "optionId" in given && given.optionId === DECLINE.id && !offers(DECLINE.id);
    const { no } = asked.ask;
    if (closes && no === undefined) {
      const open = asked.events.filter(({ id }) => this.#byEvent.delete(id) && id !== requestId);
      return {
        event: { ...asked.events[index]!, status: "answered" },
        dismissed: open.map((event): RequestEvent => ({ ...event, status: "dismissed" })),
        reply: { id: asked.rpcId, result: asked.ask.closed },
      };
    }
    const answer = closes ? { optionId: no! } : given;
    const fits =
      "optionId" in answer
        ? offers(answer.optionId)
        : part.freeText && answer.text.trim() !== "";
    if (!fits) throw new Error(`request ${requestId} does not take that answer`);
    this.#byEvent.delete(requestId);
    asked.answers[index] = answer;
    const event: RequestEvent = { ...asked.events[index]!, status: "answered" };
    if (asked.answers.some((each) => each === undefined)) return { event };
    const result = asked.ask.reply(asked.answers as RequestAnswer[]);
    const refuses = "optionId" in answer && answer.optionId === no;
    return { event, reply: { id: asked.rpcId, result }, ...(refuses && { refused: asked.ask }) };
  }

  /**
   * The replies that tell the agent a turn's requests went unanswered; their events are settled
   * with the turn's other open work.
   */
  cancel(turnId: string): { id: RpcId; result: unknown }[] {
    const replies = new Map<RpcId, unknown>();
    for (const [id, asked] of this.#byEvent) {
      if (asked.turnId !== turnId) continue;
      this.#byEvent.delete(id);
      replies.set(asked.rpcId, asked.ask.cancelled);
    }
    return [...replies].map(([id, result]) => ({ id, result }));
  }
}
