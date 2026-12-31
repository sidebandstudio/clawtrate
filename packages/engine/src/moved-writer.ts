// Who wrote each message of a moved chat (`move.ts`), or of one brought over (`import/`):
// how it is said of it, how its home keeps it on the message's row, and what an app and the bot are
// told, in the one name every app shows (`Message.from`).
import { cleanText } from "@clawtrate/agents";
import type { OpenClawWriter } from "@clawtrate/import";
import type { ROUTINE_SKIPPED_LINE } from "./turns/run-limit.ts";
import { SERVICE_NAMES } from "./turns/speaker.ts";
import type { Message, StateView } from "./types.ts";
import { DEVICE_NAME_MAX_CHARS, type ChatService } from "./wire/frames.ts";

/** Every label of such a chat. */
const LABELS = {
  on: (who: string, computer = "another computer") => `${who}, on ${computer}`,
  from: (computer = "another computer") => `From ${computer}`,
  in: (who: string, product: string) => `${who}, in ${product}`,
  unknown: (place = "The other computer") => `${place} didn't keep the name`,
  person: "Someone else",
  routine: (name?: string) => (name === undefined ? "A routine" : `Routine ${name}`),
  bot: "A bot",
  t3Code: "T3 Code",
  webhook: (name?: string) => (name === undefined ? "A webhook" : `Webhook ${name}`),
  account: (whose: string, via: ChatService) => `${whose} ${SERVICE_NAMES[via]} account`,
};

const KINDS = ["owner", "person", "routine", "bot", "t3-code", "webhook"] as const;
export const PRODUCTS = { openclaw: "OpenClaw", hermes: "Hermes" };
const NAME_CHARS = 80;
/**
 * An engine from before this reads the kind as no line at all, so it still shows the message: an app
 * leaves out one with a line it doesn't know. No other message with a `source` has a line kept.
 */
const KIND: typeof ROUTINE_SKIPPED_LINE = "run-limit-routine-skipped";

/** Who wrote a message, as its computer, or the reader of another product's chat, says it. */
export interface Writer {
  who: (typeof KINDS)[number];
  name?: string;
  /** The service it came through. */
  via?: ChatService;
  /** That computer's owner wrote it, or it was sent for them. */
  owners?: true;
  /** The product it was written in, once its chat was brought over from there. */
  in?: keyof typeof PRODUCTS;
  /** The label over the message before it stands for this one too (`OpenClawWriter`). */
  same?: true;
}

/** The same as the message's row keeps it, in `line_json`. With no `by`, it isn't known who. */
export interface KeptWriter {
  kind: typeof KIND;
  by?: Writer;
  /** The computer it moved from, as it was named then. */
  on?: string;
}

/** Who wrote a message of a product's chat, as its reader says it (`import/`). */
export const writtenIn = (
  { who, name, same }: OpenClawWriter,
  product: keyof typeof PRODUCTS,
): Writer => ({
  who,
  ...(name !== undefined && { name }),
  ...(who === "owner" && { owners: true }),
  in: product,
  ...(same && { same }),
});

const isProduct = (value: unknown): value is keyof typeof PRODUCTS =>
  typeof value === "string" && Object.hasOwn(PRODUCTS, value);

/** What a computer said of a message's writer, as the home takes it: undefined unless it knows it. */
function writerIn(value: unknown): Writer | undefined {
  const { who, name, via, owners, in: product, same } = (value ?? {}) as Record<string, unknown>;
  const known = KINDS.find((each) => each === who);
  if (known === undefined) return undefined;
  if (via !== undefined && !(typeof via === "string" && Object.hasOwn(SERVICE_NAMES, via)))
    return undefined;
  const called = typeof name === "string" ? cleanText(name, NAME_CHARS) : "";
  const unnamed = known === "person" && called === "";
  return {
    who: known,
    ...(called !== "" && { name: called }),
    ...(via !== undefined && { via: via as ChatService }),
    ...(owners === true && known !== "person" && via === undefined && { owners }),
    ...(isProduct(product) && { in: product, ...(same === true && unnamed && { same }) }),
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

/** Whether it isn't known who wrote it. */
const isUnknown = ({ by }: KeptWriter): boolean =>
  by === undefined ||
  (by.in !== undefined && by.name === undefined && by.who !== "owner" && by.who !== "webhook");

/**
 * What an app is told of each message brought over in the person's place, whether or not a label
 * stands over it. With nothing kept of its writer, it isn't known who that was.
 */
export const broughtMarks = (
  kept: KeptWriter | undefined,
): Pick<Message, "writerUnknown" | "broughtOver"> => ({
  ...((kept === undefined || isUnknown(kept)) && { writerUnknown: true as const }),
  ...((kept === undefined || kept.by?.in !== undefined) && { broughtOver: true as const }),
});

/** A person's message row that `broughtMarks` marks `broughtOver`, as SQL. */
export const BROUGHT_OVER = `(role = 'person' AND source IS NOT NULL
  AND (line_json IS NULL OR json_extract(line_json, '$.by.in') IS NOT NULL))`;

/** Who wrote it, for whoever is told `owner` for the owner's; undefined for the owner's own. */
export function writerLabel(kept: KeptWriter, owner: string): string | undefined {
  const { by, on } = kept;
  if (by === undefined || isUnknown(kept))
    return LABELS.unknown(by?.in === undefined ? on : PRODUCTS[by.in]);
  if (ownersOwn(kept)) return undefined;
  if (by.in !== undefined) {
    const product = PRODUCTS[by.in];
    if (by.who === "owner") return LABELS.from(product);
    return LABELS.in(by.who === "webhook" ? LABELS.webhook(by.name) : by.name!, product);
  }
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
    case "webhook":
      return LABELS.on(LABELS.webhook(name), on);
    default:
      return LABELS.on(name ?? LABELS[who], on);
  }
}

/** The same to whoever isn't told the computer's name: a label then says "another computer". */
export const withoutComputer = ({ on: _, ...kept }: KeptWriter): KeptWriter => kept;

/** As a chat shows it, where one label may stand for several messages. */
export const labelShown = (kept: KeptWriter, owner: string): string | undefined =>
  kept.by?.same ? undefined : writerLabel(kept, owner);

/**
 * The same as the bot is told it, with no computer's name, as anyone here may read what it says:
 * undefined for the owner's own, and for any chat's not moved here. Where nothing was kept of who
 * wrote it, it says so too.
 */
export function writerTold(state: StateView, message: Message): string | undefined {
  const { id, role, taskId } = message;
  const moved = role === "person" ? state.writersOf([id]).get(id)?.moved : undefined;
  if (moved === undefined && message.writerUnknown) {
    const product = state.broughtFrom(taskId)?.product;
    return `Someone (${product ? LABELS.unknown(PRODUCTS[product]) : "the name wasn't kept"})`;
  }
  const label = moved && writerLabel(withoutComputer(moved), "The person's");
  return label !== undefined && isUnknown(moved!) ? `Someone (${label})` : label;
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
