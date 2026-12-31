// Try again on a run the person said more into: all of it goes once more, in order, as one new
// message with a run of its own (`message.send` with `again`, `message.at-reset`). What goes is what
// the record holds of each message now, so an older app, which sends the first one's words alone,
// has the same go.
import { runsCommand } from "../bots/agent-commands.ts";
import { MAX_CARRY_BYTES } from "../carry.ts";
import { messageFiles, type NamedFile } from "../tools/put.ts";
import type { Command, Message, StateView, Task, TaskLink } from "../types.ts";
import {
  MAX_MESSAGE_FILES,
  MAX_MESSAGE_LINKS,
  type MessageQuote,
  type MessageReply,
  firstSaidInto,
  saidInto,
} from "../wire/frames.ts";
import { answerBody } from "./commands.ts";
import { withQuotes, withRepliedPage } from "./quotes.ts";
import { wasInstruction } from "./repeats-answer.ts";

const STILL_GIVING =
  "Clawtrate is still finding out whether the bot got your last message. Try again in a moment.";
const TOO_MUCH_TO_CARRY = `A bot on another computer takes at most ${MAX_MESSAGE_FILES} files and ${MAX_CARRY_BYTES / 1024 / 1024} MB at once, and this run has more. Send them in parts.`;

/**
 * What whoever sends `command` said into the failed or stopped run the message `first` started: that
 * one alone where nothing more was, where it is another person's or where its run hasn't ended so.
 */
export function saidIntoRun(
  state: StateView,
  { from }: Pick<Command, "from">,
  first: Message,
): Message[] {
  const turns = state.turnsOfMessage(first.id);
  const status = turns.at(-1)?.status;
  // A routine's or another bot's message isn't sent again as a person's.
  if ((status !== "failed" && status !== "stopped") || first.commandId === null) return [first];
  const person = state.speakerOf(first.id).person;
  const team = state.team();
  if (team && from && (from.owner ? state.ownerPerson() : (from.person ?? null)) !== person)
    return [first];
  const all = saidInto(
    first,
    new Set(turns.map(({ id }) => id)),
    state.messages(first.taskId),
    (id) => state.sentAgain(id) !== undefined,
  );
  return team ? all.filter(({ id }) => state.speakerOf(id).person === person) : all;
}

/**
 * What whoever sends `command` said into the failed or stopped run that `message` went into, where a
 * routine or another bot began that run, and the message that did, which doesn't go. Undefined for
 * any other run and for someone else's message.
 */
export function saidIntoOthers(
  state: StateView,
  { from }: Pick<Command, "from">,
  message: Message,
): { said: Message[]; began: string } | undefined {
  const into = message.turnId === null ? undefined : state.turn(message.turnId);
  const began = into && state.message(into.messageId);
  if (began?.commandId !== null || began.via !== undefined) return undefined;
  const turns = state.turnsOfMessage(began.id);
  const status = turns.at(-1)?.status;
  if (status !== "failed" && status !== "stopped") return undefined;
  const sender = from?.owner ? state.ownerPerson() : (from?.person ?? null);
  const theirs = ({ id }: Message) => !state.team() || state.speakerOf(id).person === sender;
  const ids = new Set(turns.map(({ id }) => id));
  const messages = state.messages(message.taskId).filter(theirs);
  const first = firstSaidInto(ids, messages);
  if (first === undefined || !theirs(message)) return undefined;
  const went = (id: string) => state.sentAgain(id) !== undefined;
  return { said: saidInto(first, ids, messages, went), began: began.id };
}

/** Whether they go from the record: several, or one that was several and holds more than a message may. */
export const goesWhole = ([first, ...more]: readonly Message[]): boolean =>
  first !== undefined &&
  (more.length > 0 ||
    first.files.length > MAX_MESSAGE_FILES ||
    first.links.length > MAX_MESSAGE_LINKS);

/**
 * Those messages as one, or why they can't go. `app`: the app the new message is about. It replies
 * to what the last one did, as the run's answer goes where the person last wrote to it; a page or an
 * app another one was about is named in its words.
 */
export function asOne(
  state: StateView,
  task: Task,
  { from }: Pick<Command, "from">,
  said: readonly Message[],
  app: unknown,
):
  | {
      body: string;
      carries: { files?: NamedFile[]; links?: TaskLink[]; quotes?: MessageQuote[] };
      replyTo: MessageReply | undefined;
      instruction: boolean;
    }
  | { refused: string } {
  // Until that is known, one of them may still get a run of its own.
  const waiting = state.waitingMessages(task.id);
  const turns = new Set(said.map(({ turnId }) => turnId));
  if (
    said.some(({ id }) => waiting.has(id)) ||
    state.givingAtStop().some(({ turnId }) => turns.has(turnId))
  )
    return { refused: STILL_GIVING };
  const ids = said.flatMap(({ files }) => files.map(({ id }) => id));
  const named = messageFiles(state, task.id, ids, { from, again: true });
  if ("refused" in named) return named;
  const { files } = named;
  const bytes = files.reduce((sum, { size }) => sum + size, 0);
  if (
    state.bot(task.botId)?.worksOn != null &&
    (files.length > MAX_MESSAGE_FILES || bytes > MAX_CARRY_BYTES)
  )
    return { refused: TOO_MUCH_TO_CARRY };
  // A link taken back stays so, and one to a thread archived or gone since opens nothing.
  const links = new Map(
    said.flatMap((message) =>
      message.links
        .filter((link) => link.state === "open" && link.taskId !== task.id)
        .map((link) => [link.taskId, link] as const),
    ),
  );
  const first = said[0]!;
  // An answer to a question goes on in the thread of the run that asked.
  const { replyTo: last } = said.findLast(({ answers }) => answers === undefined) ?? first;
  const replyTo = last && state.message(last.messageId) ? last : undefined;
  const words = said.map((message) => {
    const { answers, quotes, text } = message;
    const asked = answers && state.request(answers.turnId, answers.requestId);
    // In the run that asked, or in one of its own, where it says that already.
    if (answers && asked && (message !== first || message.turnId === answers.turnId))
      return answerBody(asked, { text });
    // A command stands first or isn't one.
    if (message === first && runsCommand(state, task.botId, text)) return text;
    const { app: about, replyTo: replied, ...plain } = message;
    // The new message names its own app and the page it replies to by itself.
    const more: Message = {
      ...plain,
      ...(message !== first && about !== undefined && about !== app && { app: about }),
      ...(replied && replied.messageId !== replyTo?.messageId && { replyTo: replied }),
    };
    return withRepliedPage(state, more, message === first ? text : withQuotes(text, quotes));
  });
  return {
    body: words.filter((each) => each.trim() !== "").join("\n\n"),
    carries: {
      ...(files.length > 0 && { files }),
      ...(links.size > 0 && { links: [...links.values()] }),
      ...(first.quotes?.length && { quotes: first.quotes }),
    },
    replyTo,
    instruction: said.every(({ id }) => wasInstruction(state, task.id, id)),
  };
}
