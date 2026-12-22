// Who a message or a routine is from, and what that person was allowed when it was said. A
// client's message is stamped from its authenticated connection, never from what it sent. Words
// the engine carries (a bot's message to another bot, a task a bot starts, a reply coming back, a
// routine's run) take the person whose words started the turn they come from, and that turn's
// lowest right, at most `manage`: only a client's own message is ever the owner's. Nulls where
// nothing was recorded, as for everything from before migration 85, and for the engine's own
// commands.
//
// An event that makes a message or a routine keeps it as `speaker`: what was allowed, and `owner`
// for the original owner, whose reference never enters an event (`localPerson`); the projection
// writes the reference. No client is sent `speaker` (`older-view.ts`).
import type { DatabaseSync } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import { retriedTurns } from "../tools/tool.ts";
import type { NewEvent, StateView } from "../types.ts";
import type { Payload, Scope, Turn } from "../wire/frames.ts";

export type Allowed = "owner" | "manage" | "operate";

export interface Speaker {
  /** A person's reference: for now only the original owner's, else null. */
  person: string | null;
  allowed: Allowed | null;
}

/** What a client's connection says of who sent a command, as the server gives it. */
export interface From {
  allowed: Allowed;
  /** The owner's credential, or a device the owner marked as theirs. */
  owner: boolean;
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
 * A speaker as an event keeps it, or undefined when nothing of it is known. Only the original
 * owner has a reference yet.
 */
export function speakerMark(speaker: Speaker): Payload | undefined {
  if (speaker.person === null && speaker.allowed === null) return undefined;
  return {
    ...(speaker.person !== null && { owner: true }),
    ...(speaker.allowed !== null && { allowed: speaker.allowed }),
  };
}

/** An event's `speaker`, as the columns `person_id` and `allowed` keep it. */
export function speakerColumns(db: DatabaseSync, value: unknown): [string | null, Allowed | null] {
  const { owner, allowed } = (value ?? {}) as { owner?: unknown; allowed?: unknown };
  return [owner === true ? localPerson(db) : null, isAllowed(allowed) ? allowed : null];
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
 * The events of a client's command, each message it sends and each routine it makes or changes
 * stamped with who sent it, whatever the payload said. Any other command's events are kept as
 * made: the engine's own messages carry their speaker from where they came.
 */
export function stamped(kind: string, from: From | undefined, event: NewEvent): NewEvent {
  if (from === undefined) return event;
  const message = event.kind === "message.sent" && event.payload.byClient === true;
  const routine =
    (kind === "checkin.create" && event.kind === "checkin.created") ||
    (kind === "checkin.update" && event.kind === "checkin.changed");
  if (!message && !routine) return event;
  const speaker = { allowed: from.allowed, ...(from.owner && { owner: true }) };
  return { ...event, payload: { ...event.payload, speaker } };
}

/**
 * A turn's words: its own message, then every person's message in it, given or still waiting. A
 * retry's are those of the turns it retries too: what joined them is in what its agent is given.
 */
function wordsOf(state: StateView, turn: Turn): Speaker[] {
  const turns = new Set([...retriedTurns(state, turn), turn.id]);
  const joined = state
    .messages(turn.taskId)
    .filter(
      (message) =>
        message.role === "person" &&
        message.turnId !== null &&
        turns.has(message.turnId) &&
        message.id !== turn.messageId,
    );
  return [turn.messageId, ...joined.map((message) => message.id)].map((id) => state.speakerOf(id));
}

/** Whether the running turn has only the original owner's own words (`sign_in_agent`). */
export function ownerOnly(state: StateView, turnId: string): boolean {
  const turn = state.turn(turnId);
  if (turn?.status !== "running") return false;
  return wordsOf(state, turn).every((words) => words.allowed === "owner");
}

/**
 * Who the words the engine carries from a turn are from, as an event keeps it: the person whose
 * words started it, and its lowest right, at most `manage`, a word with nothing recorded counting
 * as `manage`. Nobody's when nothing of the turn was recorded, or there is no such turn.
 */
export function carriedFrom(state: StateView, turnId: string | undefined): Payload | undefined {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (turn === undefined) return undefined;
  const words = wordsOf(state, turn);
  const person = words[0]?.person ?? null;
  if (words.every((each) => each.allowed === null)) return speakerMark({ person, allowed: null });
  const allowed = words.reduce<Allowed>(
    (low, each) => lower(low, each.allowed ?? "manage"),
    "manage",
  );
  return speakerMark({ person, allowed });
}

/** A routine's speaker as its runs carry it: at most `manage`. */
export function carriedRoutine(speaker: Speaker): Payload | undefined {
  const { person, allowed } = speaker;
  return speakerMark({ person, allowed: allowed === null ? null : lower(allowed, "manage") });
}

/** `speaker` for a payload the engine makes from a turn's words, or nothing when none is known. */
export function carried(state: StateView, turnId: string | undefined): { speaker?: Payload } {
  const speaker = carriedFrom(state, turnId);
  return speaker === undefined ? {} : { speaker };
}
