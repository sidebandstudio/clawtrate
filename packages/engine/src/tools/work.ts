// What a session for real work from a person's private chat in Slack or Discord may call
// (`chat/work.ts`): a few of the engine's tools, and the connected accounts once the person allows
// them for the request. Any other tool isn't there to call. A session of another run in the same
// chat can't be used by one of these, nor theirs by another.
import { ACCOUNT_CARD, ALLOW_REQUEST, ANSWER_FIRST, CLOSED, WORK_OFF } from "../chat/work.ts";
import { DECLINE } from "../turns/commands.ts";
import { accountsClosedBy, SERVICE_NAMES, workIn } from "../turns/speaker.ts";
import type { StateView } from "../types.ts";
import { askQuestion } from "./ask-question.ts";
import { CHANGED, NotAllowed, NOT_ANSWERED, STOPPED } from "./asking.ts";
import { openFor } from "./google-send.ts";
import { calendarAsked, refusedAccess, usedFor } from "./google.ts";
import { MEMORY_TOOLS_ELSEWHERE } from "./memory.ts";
import { readTask } from "./read-task.ts";
import { sendFile } from "./send-file.ts";
import { goesOn, type Tool, type ToolContext, ToolRefusal } from "./tool.ts";

/** Its tools: a question, a file for the person, its own chat, its notes there and the accounts. */
export const workTools = (accounts: readonly Tool[]): readonly Tool[] => [
  askQuestion,
  sendFile,
  readTask,
  ...MEMORY_TOOLS_ELSEWHERE,
  ...accounts,
];

/** Those that change nothing, or ask by the account's own card (`allowedAccounts`). */
const NO_CARD = new Set(["ask_question", "read_calendar", "read_gmail", "read_task", "send_file"]);

/** Whether a call of the tool is put to the person there: every change is, its own notes too. */
export const asksInWork = (tool: Tool): boolean => tool.ownCard !== true && !NO_CARD.has(tool.name);

const NOT_ITS_SESSION = "This run can't use this session. Nothing was done.";

/**
 * Refuses a call unless its session and every turn it counts for (`turnIds`) are both for real work
 * or neither is, and a turn of real work may still go on.
 */
export function heldToItsWork(
  state: StateView,
  forWork: boolean,
  turnIds: readonly (string | undefined)[],
): void {
  const turns = turnIds.filter((id) => id !== undefined);
  if (forWork && turns.length === 0) throw new ToolRefusal(STOPPED);
  for (const id of turns) {
    const work = workIn(state, id);
    if ((work !== undefined) !== forWork) throw new ToolRefusal(NOT_ITS_SESSION);
    if (work?.holds === false) throw new ToolRefusal(WORK_OFF);
  }
}

/** The bot is told, once its chat is closed to the accounts, that the person was told too. */
const TOLD = "The person was told, and can start a new chat for it. Don't try it again here.";
const NOT_ALLOWED =
  "The person didn't allow this account for this request. Nothing was done. Answer without it, and " +
  "don't ask for it again in this request.";

/**
 * Refuses a use of the person's accounts once their chat is closed to them, and tells the person.
 * `shown`: the account its card names (`refusedAccess`).
 */
function heldToOpenChat(
  tool: Tool,
  input: Record<string, unknown>,
  { botId, commit, record }: ToolContext,
  turnId: string,
  shown?: string,
): void {
  const how = record.view((state) => accountsClosedBy(state, turnId));
  if (how === undefined) return;
  commit("chat.closed", { turnId }, `chat:closed:${turnId}`);
  refusedAccess(record, botId, tool.name, input, shown);
  throw new ToolRefusal(`${CLOSED[how]} ${TOLD}`);
}

/**
 * The same for a call that names no account, before it is asked which of several it means
 * (`withAccount`): in a closed chat it may use none of those open to the bot.
 */
export function closedToUnnamed(
  tool: Tool,
  input: Record<string, unknown>,
  context: ToolContext,
): void {
  const capability = usedFor(tool.name);
  const { record, turnId } = context;
  if (capability === undefined || input.account !== undefined || turnId === undefined) return;
  const open = openFor(context, capability);
  const theirs = record.view((state) =>
    open.some(({ id }) => state.connector(id) === workIn(state, turnId)?.person),
  );
  if (theirs) heldToOpenChat(tool, input, context, turnId);
}

/**
 * Lets a call of a tool that uses a connected account through once the person allowed that account
 * for this request: the first such call puts up its one card, and every other waits for its answer.
 * Sending has a card of its own for each email, so it only needs no "Don't allow" here. A call its
 * tool refuses anyway, for the bot's own grants or an account of someone else, asks nobody.
 * `held` throws why the call can't run for a reason other than the account.
 */
export async function allowedAccounts(
  tool: Tool,
  input: Record<string, unknown>,
  context: ToolContext,
  held: () => void,
): Promise<void> {
  const capability = usedFor(tool.name);
  const { botId, record, turnId } = context;
  if (capability === undefined || turnId === undefined) return;
  const sends = capability === "send";
  const address = String(input.account).trim();
  const id = record.view((state) => state.connectionFor(address)?.id);
  const mayAsk =
    id !== undefined &&
    record.view(
      (state) =>
        state.connector(id) === workIn(state, turnId)?.person &&
        state.grantUse(id, botId, capability) === (sends ? "ask" : "allow"),
    );
  /** In the history of the account the card names, whatever that one's address is by now. */
  const refuse = (error: ToolRefusal): never => {
    refusedAccess(record, botId, tool.name, input, id);
    throw error;
  };
  const stillOpen = () => heldToOpenChat(tool, input, context, turnId, id);
  const requestId = `${ACCOUNT_CARD}${id}`;
  const card = () => record.view((state) => state.request(turnId, requestId));
  if (!mayAsk) return;
  stillOpen();
  // Times that name no days: the tool says so, and nobody's yes would change it.
  const days = () => record.view((state) => calendarAsked(state, tool.name, input));
  if (card() === undefined && capability === "calendar-read" && days() === undefined) return;
  if (sends && card()?.status !== "answered" && card()?.status !== "skipped") return;
  if (card() === undefined) {
    // The account as the record names it, never as the bot wrote it.
    const { name, named, service } = record.view((state) => ({
      name: state.bot(botId)?.name ?? "Your bot",
      named: state.connection(id!)!.address,
      service: SERVICE_NAMES[workIn(state, turnId)!.service],
    }));
    const request = {
      turnId,
      requestId,
      kind: "approval",
      prompt: `Can ${name} use ${named} for this request from ${service}?`,
      options: [
        { id: ALLOW_REQUEST, label: "Allow for this request" },
        { id: ANSWER_FIRST, label: "Show me the answer first" },
        { id: DECLINE, label: "Don't allow" },
      ],
      status: "open",
      action: { kind: "access" },
      ...(context.itemId !== undefined && { itemId: context.itemId }),
    };
    // Waits as long as its turn, not this call: another call may still wait on the same card.
    context
      .awaitAnswer(
        turnId,
        requestId,
        () => context.commit("turn.request", request).events.length > 0,
        new AbortController().signal,
      )
      .catch(() => {});
  }
  while (card()?.status === "open" && goesOn(context)) {
    const event = await context.nextEvent(
      ({ kind, payload }) =>
        payload.turnId === turnId && (kind.startsWith("turn.") || kind.startsWith("request.")),
    );
    if (event === undefined) return refuse(new NotAllowed(NOT_ANSWERED));
  }
  if (!goesOn(context)) return refuse(new NotAllowed(STOPPED));
  // The accounts were closed while it waited, and the card with them.
  if (card()?.status === "closed") stillOpen();
  const { optionId } = (card()?.answer ?? {}) as { optionId?: unknown };
  if (optionId !== ALLOW_REQUEST && optionId !== ANSWER_FIRST)
    return refuse(new NotAllowed(NOT_ALLOWED));
  if (record.view((state) => state.connectionFor(address)?.id) !== id)
    return refuse(new NotAllowed(CHANGED));
  // Anything can have changed while the card waited: a web page read meanwhile closes the accounts.
  held();
  stillOpen();
}
