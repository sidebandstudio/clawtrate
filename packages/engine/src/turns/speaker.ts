// Who a message or a routine is from, and what that person was allowed when it was said. A
// client's message is stamped from its authenticated connection, never from what it sent. Words
// the engine carries (a bot's message to another bot, a task a bot starts, a reply coming back, a
// routine's run) take the person behind the words of the turn they come from, `SEVERAL` when two
// people spoke there, and that turn's lowest right, at most `manage`: only a client's own message
// is ever the owner's. So every person in a turn counts wherever its words go. Nulls where nothing
// was recorded, as for everything from before migration 85, and for the engine's own commands.
//
// An event that makes a message or a routine keeps it as `speaker`: what was allowed, and `owner`
// for the original owner, whose reference never enters an event (`localPerson`), `several`, or
// another person's reference; the projection writes the reference. A message's also names the
// device it came from, by which a call tells its own person's words (`sentBy`). No client is sent
// `speaker` (`older-view.ts`).
import type { DatabaseSync } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import { retriedTurns } from "../tools/tool.ts";
import type { NewEvent, StateView } from "../types.ts";
import type { Payload, Scope, Turn } from "../wire/frames.ts";

export type Allowed = "owner" | "manage" | "operate";

/** `person_id` for words from more than one person. No person's reference is ever this. */
export const SEVERAL = "several";

export interface Speaker {
  /** A person's reference: for now the original owner's, or `SEVERAL`; else null. */
  person: string | null;
  allowed: Allowed | null;
}

/** What a client's connection says of who sent a command, as the server gives it. */
export interface From {
  allowed: Allowed;
  /** The owner's credential, or a device the owner marked as theirs. */
  owner: boolean;
  /** The device it came from; absent for the owner's own app. */
  device?: string;
}

const RANK: Readonly<Record<Allowed, number>> = { operate: 0, manage: 1, owner: 2 };

const isAllowed = (value: unknown): value is Allowed =>
  typeof value === "string" && Object.hasOwn(RANK, value);

const lower = (a: Allowed, b: Allowed): Allowed => (RANK[a] <= RANK[b] ? a : b);

/** The most a connection's scopes allow a message, or undefined for one that sends none. */
export function allowedBy(scopes: readonly Scope[]): Allowed | undefined {
  if (scopes.includes("owner")) return "owner";
  if (scopes.includes("manage")) return "manage";
  if (scopes.includes("operate")) return "operate";
  return undefined;
}

/**
 * A speaker as an event keeps it, or undefined when nothing of it is known. `owner` is the original
 * owner's reference, which the event names only as `owner`.
 */
function speakerMark(speaker: Speaker, owner: string | null): Payload | undefined {
  const { person, allowed } = speaker;
  if (person === null && allowed === null) return undefined;
  const who =
    person === null
      ? {}
      : person === SEVERAL
        ? { several: true }
        : person === owner
          ? { owner: true }
          : { person };
  return { ...who, ...(allowed !== null && { allowed }) };
}

/**
 * Who sent a message, by its event's `speaker`: a device's id, or null for the owner's own app, as
 * `LiveCall.startedBy`. Undefined when it isn't kept: none of a client's, or from before it was.
 */
export function sentBy(speaker: Payload | undefined): string | null | undefined {
  if (typeof speaker?.device === "string") return speaker.device;
  return speaker?.owner === true ? null : undefined;
}

/** An event's `speaker`, as the columns `person_id` and `allowed` keep it. */
export function speakerColumns(db: DatabaseSync, value: unknown): [string | null, Allowed | null] {
  const { owner, several, person, allowed } = (value ?? {}) as Record<string, unknown>;
  const who =
    owner === true
      ? localPerson(db)
      : several === true
        ? SEVERAL
        : typeof person === "string"
          ? person
          : null;
  return [who, isAllowed(allowed) ? allowed : null];
}

/** A row's `person_id` and `allowed`. */
export function speakerFrom(row: Record<string, unknown> | undefined): Speaker {
  const person = row?.person_id;
  const allowed = row?.allowed;
  return {
    person: typeof person === "string" ? person : null,
    allowed: isAllowed(allowed) ? allowed : null,
  };
}

/**
 * The speaker a decider gives a change of a routine's words, its message, purpose or what a brief
 * reads, as it differs from what the routine has: whoever sent the command (`stamped`), nobody's
 * for the engine's own. A change of only its name, schedule or place gets none, so keeps who wrote
 * its words. Its place can be left out only while that is this chat, a new task or the phone, and
 * everyone on the engine sees every task: once a routine can go outside the engine, or into a task
 * only one person can open, a change of where it goes has to count too.
 */
export const SENDER: Payload = { sender: true };

const isSender = (value: unknown): boolean =>
  typeof value === "object" && value !== null && (value as Payload).sender === true;

/**
 * The events of a client's command, each message it sends, each routine it makes and each change
 * its decider gave `SENDER` stamped with who sent it, whatever the payload said. Any other
 * command's events are kept as made: the engine's own messages carry their speaker from where they
 * came.
 */
export function stamped(kind: string, from: From | undefined, event: NewEvent): NewEvent {
  if (from === undefined) return event;
  const message = event.kind === "message.sent" && event.payload.byClient === true;
  const routine =
    (kind === "checkin.create" && event.kind === "checkin.created") ||
    (event.kind === "checkin.changed" && isSender(event.payload.speaker));
  if (!message && !routine) return event;
  const speaker = {
    allowed: from.allowed,
    ...(from.owner && { owner: true }),
    ...(message && from.device !== undefined && { device: from.device }),
  };
  return { ...event, payload: { ...event.payload, speaker } };
}

/**
 * A turn's words: its own message, every person's message in it, given or still waiting, and all
 * that was given late with it (`lateReplies`): replies, messages handed to another bot, and answers
 * an archive set aside. So are the words behind each answer its own calls to another bot waited
 * for. A retry's are those of the turns it retries too: what joined them is in
 * what its agent is given.
 */
function wordsOf(state: StateView, turn: Turn): (Speaker & { late: boolean })[] {
  const turns = [...retriedTurns(state, turn), turn.id];
  return [
    ...state.wordsOf(turn, turns),
    // An answer a call waited for counts as one that comes back later does. Whose the words of a
    // turn since deleted were isn't known, so they allow the least.
    ...state.answersGiven(turns).flatMap((id) => {
      const answered = state.turn(id);
      const words = answered && wordsOf(state, answered);
      return (words ?? [{ person: null, allowed: "operate" as const }]).map((each) => ({
        ...each,
        late: true,
      }));
    }),
  ];
}

/** The words of the turn, or none when there is no such turn. */
const wordsIn = (state: StateView, turnId: string | undefined): Speaker[] => {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  return turn === undefined ? [] : wordsOf(state, turn);
};

/**
 * Whether the running turn has only the original owner's own words (`sign_in_agent`). That goes by
 * who started and joined the turn, never by what its bot reads there, a late reply included.
 */
export function ownerOnly(state: StateView, turnId: string): boolean {
  const turn = state.turn(turnId);
  if (turn?.status !== "running") return false;
  const words = wordsOf(state, turn).filter((each) => !each.late);
  return words.length > 0 && words.every((each) => each.allowed === "owner");
}

/** The person behind all of `words`: `SEVERAL` for two or more, null when one has none. */
function personOf(words: readonly Speaker[]): string | null {
  const people = new Set(words.map((each) => each.person));
  people.delete(null);
  if (people.has(SEVERAL) || people.size > 1) return SEVERAL;
  if (words.some((each) => each.person === null)) return null;
  return [...people][0] ?? null;
}

/**
 * Whether a turn's words may use a connected account: none is from more than one person, or from
 * a known person other than `connector`, who connected it. `connector` is null when that is nobody
 * this engine knows. Otherwise true, also for words with no person, for a null `connector` and for
 * a call with no turn running.
 */
export function wordsMayUse(
  state: StateView,
  turnId: string | undefined,
  connector: string | null,
): boolean {
  const words = wordsIn(state, turnId);
  const people = new Set(words.map((each) => each.person));
  people.delete(null);
  if (people.has(SEVERAL) || people.size > 1) return false;
  return connector === null || people.size === 0 || people.has(connector);
}

/**
 * Whether a turn's words may change a bot's settings: none was said with less than `manage`. A
 * word with nothing recorded counts as `manage`, as does a call with no turn running.
 */
export function wordsMayManage(state: StateView, turnId: string | undefined): boolean {
  return wordsIn(state, turnId).every((words) => words.allowed !== "operate");
}

/**
 * Who the words the engine carries from a turn are from, as an event keeps it: the person behind
 * every word (`personOf`), and its lowest right, at most `manage`, a word with nothing recorded
 * counting as `manage`. Undefined when nothing of the turn was recorded, or there is no such turn.
 */
export function carriedFrom(state: StateView, turnId: string | undefined): Payload | undefined {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (turn === undefined) return undefined;
  const words = wordsOf(state, turn);
  const person = personOf(words);
  const owner = state.ownerPerson();
  if (words.every((each) => each.allowed === null))
    return speakerMark({ person, allowed: null }, owner);
  const allowed = words.reduce<Allowed>(
    (low, each) => lower(low, each.allowed ?? "manage"),
    "manage",
  );
  return speakerMark({ person, allowed }, owner);
}

/** A routine's speaker as an event keeps it to put it back: nobody's when nothing is known. */
export function keptSpeaker(state: StateView, speaker: Speaker): Payload {
  return speakerMark(speaker, state.ownerPerson()) ?? {};
}

/** A routine's speaker as its runs carry it: at most `manage`. */
export function carriedRoutine(state: StateView, speaker: Speaker): Payload | undefined {
  const { person, allowed } = speaker;
  const capped = allowed === null ? null : lower(allowed, "manage");
  return speakerMark({ person, allowed: capped }, state.ownerPerson());
}

/** `speaker` for a payload the engine makes from a turn's words, or nothing when none is known. */
export function carried(state: StateView, turnId: string | undefined): { speaker?: Payload } {
  const speaker = carriedFrom(state, turnId);
  return speaker === undefined ? {} : { speaker };
}
