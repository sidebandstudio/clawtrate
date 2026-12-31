// With several people on one engine, what a bot does with a connected account is shown to the person
// whose account it is, and to nobody else: the words of an email or a draft, and what its mail and
// calendar steps were given and found. Everyone else sees that the person is asked, and that the step
// happened. It is judged as each thing is sent to a device, so nothing kept says who may read it.
import { ACP_ASK, DECLINES, engineToolPrompt, TOOL_SERVER_NAME } from "@clawtrate/agents";
import { ACCOUNT_CARD, ALLOW_REQUEST, ANSWER_FIRST } from "../chat/work.ts";
import type { AgentRequest, StateView, StoredEvent, Turn } from "../types.ts";
import type { ConnectionCapability, Message, WorkItem } from "../wire/frames.ts";
import type { Viewer } from "./people.ts";

/** Each tool that uses a connected account, by its name, with what it uses the account for. */
export const ACCOUNT_TOOLS: Readonly<
  Record<string, Extract<ConnectionCapability, "calendar-read" | "read" | "draft" | "send">>
> = {
  read_calendar: "calendar-read",
  read_gmail: "read",
  save_gmail_draft: "draft",
  send_gmail: "send",
};

/** Whether the connected accounts are this viewer's: every one is the original owner's. */
export const ownsAccounts = (viewer: Pick<Viewer, "owner">): boolean => viewer.owner;

/** Whether `viewer` is kept from what bots do with the connected accounts: never with one person. */
export const accountsClosedTo = (state: StateView, viewer: Pick<Viewer, "owner">): boolean =>
  state.team() && !ownsAccounts(viewer);

/** A card's words for a call of the tool before what the call is given: "Read gmail". */
const cardHead = (tool: string): string => engineToolPrompt(tool, {}).split(",")[0]!;
const CARDS = Object.keys(ACCOUNT_TOOLS).map(
  (tool) => [tool, new RegExp(`^${cardHead(tool)}(?:$|: |, )`)] as const,
);

/** The tool of `ACCOUNT_TOOLS` a card's words, or the words alone, are of. */
const toolAsked = (prompt: unknown): string | undefined =>
  CARDS.find(([, words]) => words.test(String(prompt)))?.[0];

/** How a program names a call of one of the engine's own tools, before the engine knew it as one. */
const calls = (tools: string[]) =>
  new RegExp(`(?:^|[^a-z0-9])${TOOL_SERVER_NAME}[^a-z0-9]+(${tools.join("|")})(?![a-z0-9_])`, "i");

const CALLED = calls(Object.keys(ACCOUNT_TOOLS));
const WIDGETS = ["make_widget", "update_widget", "widget_guide"];
const WIDGET_CALL = calls(WIDGETS);

const calledIn = (title: unknown): string | undefined =>
  CALLED.exec(String(title))?.[1]?.toLowerCase();

/** The tool of `ACCOUNT_TOOLS` a step calls; undefined for any other step. */
function accountStep({ kind, engineTool, title }: Step): string | undefined {
  if (typeof engineTool === "string")
    return Object.hasOwn(ACCOUNT_TOOLS, engineTool) ? engineTool : undefined;
  return kind === "tool_call" ? calledIn(title) : undefined;
}

type Step = {
  id?: unknown;
  itemId?: unknown;
  kind?: unknown;
  turnId?: unknown;
  status?: unknown;
  engineTool?: unknown;
  title?: unknown;
};

/** The programs that name a call of the engine's own tool as `CALLED` reads it. */
const NAMES_CALLS: ReadonlySet<unknown> = new Set(["claude", "codex"]);

/**
 * Whether the step may be a call of `ACCOUNT_TOOLS` though nothing says so: on another program,
 * which titles its calls as it likes, once the engine knows any account. Never in a chat that began
 * with someone else's words: no run there may use one.
 */
function mayUseAccount(state: StateView, { kind, turnId, engineTool }: Step): boolean {
  if ((kind !== "tool_call" && kind !== "search") || engineTool !== undefined) return false;
  if (state.connections().length === 0) return false;
  const turn = state.turn(String(turnId));
  // A subscription that was removed was one of these programs': any other has its default alone.
  const agent =
    turn?.subscriptionId === undefined
      ? state.bot(state.task(turn?.taskId ?? "")?.botId ?? "")?.agent
      : (state.subscription(turn.subscriptionId)?.agent ?? "claude");
  return !NAMES_CALLS.has(agent) && !(turn !== undefined && state.begunByOther(turn.taskId));
}

type Asked = {
  id?: unknown;
  requestId?: unknown;
  turnId?: unknown;
  itemId?: unknown;
  kind?: unknown;
  action?: unknown;
  prompt?: unknown;
};

/** What the card is for that asks for an account itself, whatever tool needs it (`tools/work.ts`). */
const ACCOUNT = "account";

/** What a card is for whose program doesn't say so in a way the engine can go by. */
const ANY_TOOL = "tool";

/** What an approval says it is for: a tool of `ACCOUNT_TOOLS` or `ACCOUNT`; undefined for any other. */
export function accountAsked({ id, requestId, kind, action, prompt }: Asked): string | undefined {
  const { mail, draft, tool } = (action ?? {}) as Partial<NonNullable<AgentRequest["action"]>>;
  if (mail !== undefined) return "send_gmail";
  if (draft !== undefined) return "save_gmail_draft";
  if (kind !== "approval") return undefined;
  if (String(id ?? requestId).startsWith(ACCOUNT_CARD)) return ACCOUNT;
  // One its agent's program asks about itself is named as its steps are.
  return toolAsked(prompt) ?? calledIn(action === undefined ? prompt : tool);
}

/**
 * What of an account the request is about: what it says itself, or what its step may use one for, for
 * a card of a program that titles its calls as it likes. One with no step known counts as a tool's.
 */
export function cardAsked(state: StateView, request: Asked): string | undefined {
  const { id, requestId, turnId, itemId, kind } = request;
  const said = accountAsked(request);
  if (said !== undefined || kind !== "approval") return said;
  if (!String(id ?? requestId).startsWith(ACP_ASK)) return undefined;
  const step = state.item(String(turnId), String(itemId)) ?? { kind: "tool_call", turnId };
  return accountStep(step) ?? (mayUseAccount(state, step) ? ANY_TOOL : undefined);
}

/** What a card for the tool asks about, in its sentence for everyone else. */
const ABOUT: Readonly<Record<string, (bot: string) => string>> = {
  [ACCOUNT]: (bot) => `whether ${bot} may use a connected account`,
  [ANY_TOOL]: (bot) => `whether ${bot} may use a tool`,
  read_calendar: (bot) => `whether ${bot} may read the calendar`,
  read_gmail: (bot) => `whether ${bot} may read mail`,
  save_gmail_draft: () => "about a draft",
  send_gmail: () => "about an email",
};

/** What everyone but the person is told of a card for `tool`, asked by the bot of `turnId`. */
export function isAsked(state: StateView, tool: string, waits: boolean, turnId = ""): string {
  const task = state.task(state.turn(turnId)?.taskId ?? "");
  const bot = state.bot(task?.botId ?? "")?.name ?? "the bot";
  return `${state.ownerName() ?? "The owner"} ${waits ? "is" : "was"} asked ${ABOUT[tool]!(bot)}.`;
}

/**
 * A waiting card's words for a brief's list, which anyone of a team may read: what is asked, and
 * nothing of an account it is about.
 */
export function listedPrompt(state: StateView, request: AgentRequest): string {
  const tool = state.team() ? cardAsked(state, request) : undefined;
  if (tool === undefined) return request.prompt;
  if (tool === ACCOUNT) return "Use a connected account?";
  if (tool === ANY_TOOL) return "Use a tool?";
  return request.action?.mail === undefined ? cardHead(tool) : "Send this email?";
}

/** What of a card, or its `request.changed` payload, says nothing of what it is about. */
const KEPT = [
  "id",
  "turnId",
  "taskId",
  "requestId",
  "kind",
  "status",
  "createdAt",
  "answeredAt",
  "closedByRestart",
  "itemId",
  "unanswered",
  "ruleAsked",
] as const;

/** An answer as a plain yes or no, as everyone else's card says nothing of its own yeses. */
const plainAnswer = (answer: unknown): unknown =>
  ["send", ALLOW_REQUEST, ANSWER_FIRST].includes(
    String((answer as { optionId?: unknown } | null)?.optionId),
  )
    ? { optionId: "allow_once" }
    : answer;

/** The states of an email that everyone is told; any other that ended its wait is `not-sent`. */
const TOLD = ["sending", "sent", "unconfirmed"] as const;

/** What everyone else is told became of an email, once its card no longer waits. */
function mailEnded(request: AgentRequest | undefined): Pick<AgentRequest, "mailState"> {
  const mail = request?.action?.mail;
  if (mail === undefined || request?.status === "open") return {};
  return { mailState: TOLD.find((state) => state === mail.state) ?? "not-sent" };
}

/**
 * A card about someone else's account, or its `request.changed` payload: the no, for those who may
 * say it, and its state. `request` is what the record says now, as an older event is sent too. While
 * it waits it is a card for the owner alone (`byOwner`), so an app says who allows it.
 */
function closedCard<T extends Asked>(
  card: T & { turnId?: unknown; status?: unknown; options?: unknown; answer?: unknown },
  tool: string,
  request: AgentRequest | undefined,
  state: StateView,
): T {
  const status = request?.status ?? card.status;
  const rest = Object.fromEntries(
    KEPT.filter((key) => key in card).map((key) => [key, (card as Record<string, unknown>)[key]]),
  );
  return {
    ...rest,
    prompt: isAsked(state, tool, status === "open", String(card.turnId)),
    options: (card.options as AgentRequest["options"]).filter(({ id }) => DECLINES.has(id)),
    ...(status === "open" && {
      byOwner: true,
      settledPrompt: isAsked(state, tool, false, String(card.turnId)),
    }),
    ...("answer" in card && { answer: plainAnswer(card.answer) }),
    ...mailEnded(request),
  } as unknown as T;
}

/** Even without a team, only a device marked as the owner's can see widget contents. */
const widgetStep = (step: Step): string | undefined =>
  typeof step.engineTool === "string"
    ? WIDGETS.find((name) => name === step.engineTool)
    : step.kind === "tool_call"
      ? WIDGET_CALL.exec(String(step.title))?.[1]?.toLowerCase()
      : undefined;

/** Whether the step says something of an account or a widget, which `closedStep` leaves out. */
export const isClosedStep = (step: Step, state: StateView, team = state.team()): boolean =>
  widgetStep(step) !== undefined ||
  (team && (accountStep(step) !== undefined || mayUseAccount(state, step)));

/**
 * A step, or its `item.changed` payload, with nothing of what someone else's account was used for. A
 * failed draft says that it may be there where the record keeps who it is to (`WorkItem.engineTitle`),
 * which one report of the call may say and the next leave out.
 */
function closedStep<T extends Step>(step: T, state: StateView, team = state.team()): T {
  if (!isClosedStep(step, state, team)) return step;
  const tool = widgetStep(step) ?? accountStep(step);
  const {
    input: _input,
    inputCut: _cut,
    engineTitle: _title,
    service: _service,
    does: _does,
    ...rest
  } = step as T & Record<"input" | "inputCut" | "engineTitle" | "service" | "does", unknown>;
  const title = tool === undefined ? "Tool call" : `mcp__${TOOL_SERVER_NAME}__${tool}`;
  const mayBeSaved =
    tool === "save_gmail_draft" &&
    step.status === "failed" &&
    state.item(String(step.turnId), String(step.id ?? step.itemId))?.engineTitle !== undefined;
  return {
    ...rest,
    ...{ kind: "tool_call", title, detail: null },
    ...(mayBeSaved && { mayBeSaved }),
  } as unknown as T;
}

const SAYS = new Set(["item.changed", "request.changed", "request.answered"]);
/** Whether an event can say what a bot does with a connected account (`closedEvent`). */
export const saysAccounts = ({ kind }: StoredEvent): boolean => SAYS.has(kind);

/** An event of a chat as someone whose accounts these aren't is sent it. */
export function closedEvent(event: StoredEvent, state: StateView): StoredEvent {
  const { kind, payload } = event;
  if (!saysAccounts(event)) return event;
  if (kind === "item.changed") return { ...event, payload: closedStep(payload, state) };
  const request = state.request(String(payload.turnId), String(payload.requestId));
  if (kind === "request.answered") {
    if (request === undefined || cardAsked(state, request) === undefined) return event;
    return { ...event, payload: { ...payload, answer: plainAnswer(payload.answer) } };
  }
  const tool = cardAsked(state, payload);
  if (tool === undefined) return event;
  return { ...event, payload: closedCard(payload, tool, request, state) };
}

/** A snapshot or a page of history as someone whose accounts these aren't is sent it. */
export function closedHeld<
  T extends { messages: Message[]; turns: Turn[]; requests?: AgentRequest[]; items?: WorkItem[] },
>(held: T, view: StateView): T {
  // How a chat began is looked up once, not for each of its steps.
  const begun = new Map<string, boolean>();
  const begunByOther = (taskId: string): boolean => {
    const known = begun.get(taskId) ?? view.begunByOther(taskId);
    begun.set(taskId, known);
    return known;
  };
  const state: StateView = { ...view, begunByOther };
  const team = state.team();
  return {
    ...held,
    ...(held.items && { items: held.items.map((item) => closedStep(item, state, team)) }),
    ...(team &&
      held.requests && {
        requests: held.requests.map((request) => {
          const tool = cardAsked(state, request);
          return tool === undefined ? request : closedCard(request, tool, request, state);
        }),
      }),
  };
}

const SETTLES = new Set([
  "request.changed",
  "request.answered",
  "request.skipped",
  "request.closed",
]);

/**
 * Whether the event ended the wait of a card about a connected account. An app keeps a card's words
 * as it first had them, so whoever these cards are closed to is sent the chat anew then.
 */
export function settlesAccounts(state: StateView, { kind, payload }: StoredEvent): boolean {
  const turnId = String(payload.turnId);
  if (kind === "turn.ended")
    return state
      .requestsOf(turnId)
      .some((each) => each.status === "closed" && cardAsked(state, each) !== undefined);
  if (!SETTLES.has(kind)) return false;
  // What becomes of an email after its answer is in the event itself (`mailState`).
  if (kind === "request.changed" && payload.status !== "dismissed") return false;
  const request = state.request(turnId, String(payload.requestId));
  return request !== undefined && cardAsked(state, request) !== undefined;
}

/** `task.item`'s answer as someone whose accounts these aren't is sent it. */
export function closedItem<T extends { item: WorkItem }>(answer: T, state: StateView): T {
  const item = closedStep(answer.item, state);
  return item === answer.item ? answer : ({ item, cut: false } as unknown as T);
}
