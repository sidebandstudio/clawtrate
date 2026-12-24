// Who wrote each message of a moved chat (`move.ts`): how its computer says it, how its home keeps
// it on the message's row, and what an app and the bot are told, in the one name every app shows
// (`Message.from`).
import { cleanText } from "@clawtrate/agents";
import { SERVICE_NAMES } from "./turns/speaker.ts";
import type { Message, StateView } from "./types.ts";
import { DEVICE_NAME_MAX_CHARS, type ChatService } from "./wire/frames.ts";

/** Every label of a moved chat. */
const LABELS = {
  on: (who: string, computer = "another computer") => `${who}, on ${computer}`,
  from: (computer = "another computer") => `From ${computer}`,
  unknown: "Not known who",
  person: "Someone else",
  routine: (name?: string) => (name === undefined ? "A routine" : `Routine ${name}`),
  bot: "A bot",
  t3Code: "T3 Code",
  account: (whose: string, via: ChatService) => `${whose} ${SERVICE_NAMES[via]} account`,
};

const KINDS = ["owner", "person", "routine", "bot", "t3-code"] as const;
const NAME_CHARS = 80;
const KIND = "moved-writer";

/** Who wrote a message, as its computer says it. */
export interface Writer {
  who: (typeof KINDS)[number];
  name?: string;
  /** The service it came through. */
  via?: ChatService;
  /** That computer's owner wrote it, or it was sent for them. */
  owners?: true;
}

/** The same as the message's row keeps it, in `line_json`. With no `by`, it isn't known who. */
export interface KeptWriter {
  kind: typeof KIND;
  by?: Writer;
  /** The computer it moved from, as it was named then. */
  on?: string;
}

/** What a computer said of a message's writer, as the home takes it: undefined unless it knows it. */
function writerIn(value: unknown): Writer | undefined {
  const { who, name, via, owners } = (value ?? {}) as Record<string, unknown>;
  const known = KINDS.find((each) => each === who);
  if (known === undefined) return undefined;
  if (via !== undefined && !(typeof via === "string" && Object.hasOwn(SERVICE_NAMES, via)))
    return undefined;
  const called = typeof name === "string" ? cleanText(name, NAME_CHARS) : "";
  return {
    who: known,
    ...(called !== "" && { name: called }),
    ...(via !== undefined && { via: via as ChatService }),
    ...(owners === true && known !== "person" && via === undefined && { owners }),
  };
}

/**
 * A message's writer as its home keeps it. The owner there is the owner here only while one person
 * uses this engine: with several, nobody here is known to be them.
 */
export function landedWriter(value: unknown, on: string | undefined, shared: boolean): KeptWriter {
  const said = writerIn(value);
  const computer = cleanText(on ?? "", DEVICE_NAME_MAX_CHARS);
  const { owners: _, ...theirs } = said ?? {};
  const nobodys = said?.who === "owner" && said.via ? { ...theirs, who: "person" } : theirs;
  const by = said && shared ? (nobodys as Writer) : said;
  return { kind: KIND, ...(by && { by }), ...(computer !== "" && { on: computer }) };
}

/** What a row keeps of a moved message's writer; undefined for any other message. */
export function keptWriter(row: Record<string, unknown>): KeptWriter | undefined {
  if (row.line_json == null || row.source == null) return undefined;
  const kept = JSON.parse(String(row.line_json)) as KeptWriter;
  return kept.kind === KIND ? kept : undefined;
}

/** Whether a message is the owner's own, written in the app. */
export const ownersOwn = ({ by }: KeptWriter): boolean => by?.who === "owner" && by.owners === true;

/** Who wrote it, for whoever is told `owner` for the owner's; undefined for the owner's own. */
export function writerLabel(kept: KeptWriter, owner: string): string | undefined {
  const { by, on } = kept;
  if (by === undefined) return LABELS.on(LABELS.unknown, on);
  if (ownersOwn(kept)) return undefined;
  const { who, name, via } = by;
  if (via !== undefined) {
    const whose = who === "owner" ? owner : name === undefined ? "A" : `${name}'s`;
    return LABELS.on(LABELS.account(whose, via), on);
  }
  switch (who) {
    case "owner":
      return LABELS.from(on);
    case "routine":
      return LABELS.on(LABELS.routine(name), on);
    case "t3-code":
      return LABELS.on(LABELS.t3Code, on);
    default:
      return LABELS.on(name ?? LABELS[who], on);
  }
}

/** The same as the bot is told it: undefined for the owner's own, and for any chat's not moved here. */
export function writerTold(state: StateView, { id, from }: Message): string | undefined {
  const moved = from && state.writersOf([id]).get(id)?.moved;
  return moved && writerLabel(moved, "The person's");
}

/** On the computer a chat leaves: who wrote each message in the person's place, by its id. */
export function writersLeaving(
  state: StateView,
  taskId: string,
  messages: readonly Message[],
): ReadonlyMap<string, Writer | undefined> {
  const task = state.task(taskId);
  const writers = state.writersOf(messages.map(({ id }) => id));
  const nameOf = (botId: string) => state.bot(botId)?.name;
  return new Map(
    messages.map((message, index) => {
      const kept = writers.get(message.id);
      if (kept === undefined || kept.moved) return [message.id, kept?.moved?.by];
      const { sender, owners } = kept;
      const by = (who: Writer["who"], name?: string): Writer => ({
        who,
        ...(name !== undefined && { name }),
        ...(message.via !== undefined && { via: message.via }),
        ...(owners && { owners }),
      });
      if (message.t3Code !== undefined) return [message.id, by("t3-code")];
      if (message.checkInId !== null)
        return [message.id, by("routine", state.checkIn(message.checkInId)?.name)];
      if (message.fromBot !== null) return [message.id, by("bot", nameOf(message.fromBot))];
      // The brief a bot started its own task with, kept in the person's place.
      if (index === 0 && task?.startedBy != null && !state.sentByClient(message.id))
        return [message.id, by("bot", nameOf(task.startedBy.botId))];
      if (owners || (sender != null && sender === state.ownerPerson()))
        return [message.id, by("owner")];
      return [message.id, by("person", sender == null ? undefined : state.person(sender)?.name)];
    }),
  );
}
