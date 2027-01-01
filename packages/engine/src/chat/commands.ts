// What a message from Slack or Discord does to its bot's tasks (#4187): the engine's own commands,
// which no client may send. `Chat` decides whether a message is taken at all, and writes its own
// rows with them.
import type { Decider } from "../types.ts";
import { cancelRetriesForMessage } from "../turns/retry.ts";
import { namedBy, nextOrdinal, queueTurn, sendToTask } from "../turns/commands.ts";
import { messageFiles } from "../tools/put.ts";
import {
  accountsClosedBy,
  carriedRoutine,
  chatOfRoutine,
  SERVICE_NAMES,
  waitsForStart,
} from "../turns/speaker.ts";
import { pausedBy, reachedText } from "../turns/week-limit.ts";
import type { ChatService } from "../wire/frames.ts";
import { nameOf, saidNames } from "./file-names.ts";
import { CLOSED } from "./work.ts";

/** Removes a message that has no turn. */
const goes = ({ id, taskId }: { id: string; taskId: string }) => ({
  kind: "turn.cancelled",
  taskId,
  payload: { turnId: id, messageId: id },
});

const missingLine = (names: string, via: ChatService): string =>
  `Clawtrate couldn't get ${names} from ${SERVICE_NAMES[via]}.`;

/** The reply names each missing file once, including those the bot left out. */
export function withMissing(text: string, missing: readonly string[], via: ChatService): string {
  const names = new Set<string>();
  for (const name of missing) {
    const said = saidNames([name]);
    if (text.includes(said)) continue;
    if (name.trim() && (text.includes(name) || text.includes(nameOf(name)))) continue;
    names.add(said);
  }
  const rest = [...names];
  const last = rest.pop();
  if (last === undefined) return text;
  const list = rest.length ? `${rest.join(", ")} and ${last}` : last;
  return `${text}\n\n${missingLine(list, via)}`;
}

/** The words of a message without that line. */
export const withoutMissing = (text: string): string =>
  text.replace(/\s*\[Clawtrate couldn't get [^\n]* from (?:Slack|Discord)\.\]$/, "");

const GONE = { refused: "That message is gone." };

export const CHAT_DECIDERS: Record<string, Decider> = {
  /**
   * A message in its chat's task, `taskId`, or in a new one when there is none, or it is gone or
   * archived. It is from the person who linked the place, with `operate` at most, and starts its
   * turn, or with `waits` none until it is started. `work` is the number its link's switch was on
   * under, for one that may start real work (`work.ts`), and `others` says it holds someone else's
   * words.
   */
  "chat.message"(state, { payload, at }, newId) {
    const { botId, person, text, via, waits, work, others } = payload as {
      botId: string;
      person: string;
      text: string;
      via: ChatService;
      waits: boolean;
      work?: number;
      others?: boolean;
    };
    const bot = state.bot(botId);
    if (bot?.status !== "ready") return { refused: "That bot is not ready." };
    // New work, as a message sent in the app is. One taken before the limit was reached still runs.
    const limit = pausedBy(state, bot, at);
    if (limit !== undefined) return { refused: reachedText(bot, limit.tokens) };
    const known = typeof payload.taskId === "string" ? state.task(payload.taskId) : undefined;
    const open = known?.botId === botId && known.archivedAt === null ? known : undefined;
    const taskId = open?.id ?? newId();
    const made = { botId, title: "", ...chatOfRoutine(state, person) };
    const created = open ? [] : [{ kind: "task.created", taskId, payload: made }];
    const speaker = carriedRoutine(state, { person, allowed: "operate" });
    const from = {
      via,
      botId,
      ...(speaker && { speaker }),
      ...(work !== undefined && { work }),
      ...(others && { others }),
    };
    const task = open ?? { id: taskId, titleSource: null };
    const sent = sendToTask(state, taskId, text, newId, from, task);
    if (!waits) return { ...sent, events: [...created, ...sent.events] };
    // The same message, with no turn yet, and it names nothing.
    const events = sent.events
      .filter((event) => event.kind === "message.sent")
      .map((event) => {
        const { startsTurn: _, ...rest } = event.payload;
        return { ...event, payload: rest };
      });
    return { events: [...created, ...events], effects: [] };
  },

  /**
   * A request wanted an account its chat is closed to: the chat says so, and why, in one line.
   * `closed` names the turn to `Chat`, which offers its person a new chat.
   */
  "chat.closed"(state, { payload }, newId) {
    const turn = state.turn(String(payload.turnId));
    const how = turn && accountsClosedBy(state, turn.id);
    if (turn === undefined || how === undefined) return GONE;
    const line = {
      messageId: newId(),
      role: "system",
      text: CLOSED[how],
      status: "whole",
      ordinal: nextOrdinal(state, turn.taskId),
      closed: turn.id,
    };
    return { events: [{ kind: "message.sent", taskId: turn.taskId, payload: line }], effects: [] };
  },

  /**
   * A message that waited gets its turn, and names its task as any other does. One with files,
   * which came after it did, is sent again with them in its place, saying which didn't come.
   */
  "chat.start"(state, { payload }, newId) {
    const message = state.message(String(payload.messageId));
    if (message === undefined || !waitsForStart(state, message)) return GONE;
    const task = state.task(message.taskId);
    if (task === undefined || task.archivedAt !== null) return GONE;
    const { files: ids = [], missing = [] } = payload as { files?: string[]; missing?: string[] };
    if (ids.length > 0 || missing.length > 0) {
      const { botId, person, via, work } = payload as {
        botId: string;
        person: string;
        via: ChatService;
        work?: number;
      };
      const carried = messageFiles(state, task.id, ids);
      if ("refused" in carried) return carried;
      const text = [
        message.text.trim(),
        missing.length > 0 && `[${missingLine(saidNames(missing), via)}]`,
      ];
      const speaker = carriedRoutine(state, { person, allowed: "operate" });
      const from = {
        ...{ via, botId, files: carried.files },
        ...(speaker && { speaker }),
        ...(work !== undefined && { work }),
      };
      const said = text.filter(Boolean).join("\n\n");
      const sent = sendToTask(state, task.id, said, newId, from);
      const names = carried.files.map(({ name }) => name).join(", ");
      const naming = namedBy(state, task, message.id, message.text.trim() || names);
      return {
        events: [goes(message), ...sent.events, ...naming.events],
        effects: [...sent.effects, ...naming.effects],
      };
    }
    const retries = cancelRetriesForMessage(state, task.id);
    const queued = queueTurn(state, task.id, message.id, newId);
    const naming = namedBy(state, task, message.id, message.text);
    return {
      events: [...retries, ...queued.events, ...naming.events],
      effects: [...queued.effects, ...naming.effects],
    };
  },

  /**
   * A message that waited goes, as one cancelled before its bot had it does. With `alone` its task
   * goes too, as nothing else was ever in it: the next message there starts a new one.
   */
  "chat.dismiss"(state, { payload }) {
    const message = state.message(String(payload.messageId));
    if (message === undefined || !waitsForStart(state, message)) return GONE;
    const { botId } = state.task(message.taskId)!;
    const left = { kind: "task.deleted", taskId: message.taskId, payload: { botId } };
    return { events: [goes(message), ...(payload.alone === true ? [left] : [])], effects: [] };
  },
};
