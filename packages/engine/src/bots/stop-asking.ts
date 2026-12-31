// A bot asks to turn its own Ask before changes off (#4144): one card in the chat, and only a
// person who may change the bot's settings turns it off there, with the write its switch makes.
// The card is the engine's own request (`AgentRequest.stopAsking`), which no agent's program can
// make, and it stands for the setting as it was when the bot asked: any change to it closes the
// card in that change's own commit. The press, the setting and the line in the chat are one commit.
import { settingRefusal } from "../setting-refusal.ts";
import type { AgentRequest } from "../types.ts";
import type { Command, Decision, NewEvent, Payload, StateView, Turn } from "../types.ts";
import type { TaskLine } from "../wire/frames.ts";
import { permissionsTo } from "./own-settings.ts";

/** The card's option that turns asking off; `decline` is its other, as on every approval. */
export const STOP_ASKING = "stop_asking";
const KEEP_ASKING = "decline";

/** What the bot's refused call is told where only the switch turns it off. */
const USE_THE_SWITCH =
  "This run can't ask to turn off Ask before changes. Only the person can turn it off. Nothing was changed.";

/** Every word of the engine's for this: the card's, the line's and what the bot is told. */
export const STOP_ASKING_WORDS = {
  /** The whole card in one text: an app from before it shows this with the two options. */
  prompt: (name: string) =>
    `Let ${name} work without asking you first? From its next run, ${name} changes things and ` +
    "runs commands without asking you. This run still asks. You can turn Ask before changes back " +
    `on in ${name}'s settings.`,
  allow: "Allow",
  deny: "Don't allow",
  line: (name: string, by: Pick<AskingTurnedOff, "by" | "device">) => {
    const start = `It starts with ${name}'s next run.`;
    if (by.by === "owner") return `The owner turned off Ask before changes for ${name}. ${start}`;
    const where = by.device === undefined ? "" : ` on “${by.device}”`;
    return `Ask before changes for ${name} was turned off${where}. ${start}`;
  },
  useTheSwitch: USE_THE_SWITCH,
  turnedOff:
    "The person turned Ask before changes off. It starts with your next run. This run still asks.",
  kept:
    "The person kept Ask before changes on. Nothing was changed. Don't ask again in this task " +
    "until they write to you here again.",
  saidNo:
    "The person already said no to this. Don't ask again in this task until they write to you " +
    "here again. Nothing was changed.",
  waiting: "A card asking for this is already waiting for the person. Nothing was changed.",
  changed: (on: boolean) =>
    "Ask before changes was changed somewhere else while the card was waiting, so the card " +
    `closed. It is ${on ? "on" : "off"} now.`,
  stopped: "This run was stopped or ended before the person answered. Nothing was changed.",
  notAnswered: "This call ended before the person answered. Nothing was changed.",
} as const;

export type AskingTurnedOff = Extract<TaskLine, { kind: "asking-turned-off" }>;

const NOT_OPEN = { refused: "That question is no longer open." };

/** Whether a person started the turn by writing to its bot: not a routine, a bot or a press. */
export function personWroteTurn(state: StateView, turn: Turn): boolean {
  const { messageId } = turn;
  return (
    state.sentByClient(messageId) &&
    state.personWrote(messageId) &&
    state.message(messageId)?.answers === undefined
  );
}

/** Whether the turn's run is going and nobody asked it to stop, in a task and of a bot in use. */
export function goesOn(state: StateView, turn: Turn | undefined): turn is Turn {
  if (turn?.status !== "running" || turn.stopRequested) return false;
  const task = state.task(turn.taskId);
  return task?.archivedAt === null && state.bot(task.botId)?.status === "ready";
}

/** Why the turn's bot can't put this card up now; undefined when it can. */
export function stopAskingRefusal(
  state: StateView,
  turn: Turn,
): { refused: string; refusedDetail?: Payload } | undefined {
  if (!goesOn(state, turn)) return { refused: STOP_ASKING_WORDS.stopped };
  const botId = state.task(turn.taskId)!.botId;
  if (state.bot(botId)?.permissions !== "ask") return { refused: STOP_ASKING_WORDS.changed(false) };
  if (!personWroteTurn(state, turn))
    return settingRefusal(STOP_ASKING_WORDS.useTheSwitch, { part: "ask-first" });
  if (state.stopAskingCard(botId) !== undefined) return { refused: STOP_ASKING_WORDS.waiting };
  if (state.stopAskingRefused(turn.taskId)) return { refused: STOP_ASKING_WORDS.saidNo };
  return undefined;
}

/** The card's request, for `turn.request`. */
export const stopAskingRequest = (turnId: string, requestId: string, name: string) => ({
  turnId,
  requestId,
  kind: "approval",
  prompt: STOP_ASKING_WORDS.prompt(name),
  options: [
    { id: STOP_ASKING, label: STOP_ASKING_WORDS.allow },
    { id: KEEP_ASKING, label: STOP_ASKING_WORDS.deny },
  ],
  status: "open",
  stopAsking: "asked",
});

/** The bot's open card, closed by a change to the setting it stands for. */
export function closedByChange(state: StateView, botId: string): NewEvent[] {
  const card = state.stopAskingCard(botId);
  if (card === undefined) return [];
  const { taskId, turnId, id: requestId, kind, prompt, options } = card;
  const payload = { turnId, requestId, kind, prompt, options };
  return [
    {
      kind: "request.changed",
      taskId,
      payload: { ...payload, status: "dismissed", stopAsking: "changed" },
    },
  ];
}

/** Whether `answer` turns asking off: any other keeps it on. */
export const turnsOff = (answer: unknown): boolean =>
  (answer as { optionId?: unknown } | null)?.optionId === STOP_ASKING;

/** Who pressed, for the line: the owner, or the device the server says it came from. */
function presser(command: Command): Pick<AskingTurnedOff, "by" | "device"> {
  if (command.from?.owner === true) return { by: "owner" };
  const { device } = command.payload;
  return typeof device === "string" ? { by: "device", device } : { by: "device" };
}

/**
 * The person's answer to an open card. Off is the bot's own `bot.update`, so whatever refuses the
 * switch refuses this, in one commit with the answer and its line. The server lets only whoever may
 * send `bot.update` press it. Refused once the card's run is being stopped.
 */
export function answerStopAsking(
  state: StateView,
  command: Command,
  request: AgentRequest,
  answer: Payload,
  newId: () => string,
): Exclude<Decision, { refused: string }> | { refused: string } {
  const { taskId, turnId, id: requestId } = request;
  if (!goesOn(state, state.turn(turnId))) return NOT_OPEN;
  const answered: NewEvent = {
    kind: "request.answered",
    taskId,
    payload: { turnId, requestId, answer },
  };
  if (!turnsOff(answer)) return { events: [answered], effects: [] };
  const bot = state.bot(state.task(taskId)!.botId)!;
  if (bot.permissions !== "ask") return NOT_OPEN;
  const updated = permissionsTo(state, command, bot.id, "full", newId);
  if ("refused" in updated) return updated;
  const by = presser(command);
  const line: AskingTurnedOff = { kind: "asking-turned-off", botId: bot.id, ...by };
  const said: NewEvent = {
    kind: "message.sent",
    taskId,
    payload: {
      messageId: newId(),
      role: "system",
      text: STOP_ASKING_WORDS.line(bot.name, by),
      status: "whole",
      ordinal: (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1,
      line,
    },
  };
  // This card is answered, not closed by the change it makes.
  const changed = updated.events.filter(({ kind }) => kind !== "request.changed");
  return { events: [answered, ...changed, said], effects: updated.effects };
}
