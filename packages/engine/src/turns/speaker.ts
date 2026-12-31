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
//
// With a team (`StateView.team`), the original owner's connected accounts and profile go only to
// words known to be theirs, in a chat nobody else wrote in. A message from Slack or Discord counts
// as `SEVERAL` whoever sent it (`WHOSE` in `state.ts`), so a chat that holds one follows that rule
// also with no team. Only in the turn it starts does one that may start real work (`chat/work.ts`)
// count as its sender's, and once anything else brought someone's words into that chat
// (`StateView.outside`), it follows the rule there too.
//
// A bot that asks reads a connected account with no card only where every word its chat was given
// is known to be from who connected it (`allFromConnector`). So what the engine carries for a
// person also says whether anything not known to be theirs is behind it (`unproven`).
import type { DatabaseSync } from "node:sqlite";
import type { Outside } from "../chat/tables.ts";
import { worksElsewhere } from "../bots/bot.ts";
import { localPerson } from "../connections/record.ts";
import { stillHere } from "../devices/writes.ts";
import { retriedTurns } from "../tools/tool.ts";
import { senderOf } from "./sender.ts";
import type { HandedSource } from "../briefs/state.ts";
import type { Command, NewEvent, StateView } from "../types.ts";
import type { ChatService, Message, Payload, Scope, TaskLine, Turn } from "../wire/frames.ts";

export type Allowed = "owner" | "manage" | "operate";

/**
 * `person_id` for words from more than one person, or not proven to be one's: a message's from
 * Slack or Discord counts as this. No person's reference is ever this.
 */
export const SEVERAL = "several";

/**
 * What a turn's `read_unproven` keeps of what it was given of other chats, over the 1 for anything
 * not known to be the owner's: with a team, someone else's words, or a Member's among them.
 */
export const READ_OTHERS = 2;
export const READ_MEMBERS = 3;

/** What each service a message can come through is called. */
export const SERVICE_NAMES: Readonly<Record<ChatService, string>> = {
  slack: "Slack",
  discord: "Discord",
};

export interface Speaker {
  /** A person's reference: the original owner's, one of a team's (`people`), `SEVERAL` or null. */
  person: string | null;
  allowed: Allowed | null;
  /** For words carried for `person`: others behind them aren't known to be theirs (`allFrom`). */
  unproven?: boolean;
  /** For a routine of several people's words: the person whose it is all the same (`forRoutine`). */
  of?: string;
}

/** What a client's connection says of who sent a command, as the server gives it. */
export interface From {
  allowed: Allowed;
  /** The owner's credential, or a device the owner marked as theirs. */
  owner: boolean;
  /** The device it came from; absent for the owner's own app. */
  device?: string;
  /** The person of the team the device belongs to, when it is not the owner's. */
  person?: string;
}

/**
 * Whether the message `id` names whoever asks as its sender, so that with a team they may have it
 * sent again. One that names nobody is the owner's only while the engine has no reference for them.
 */
export const isSendersOwn = (
  state: StateView,
  { owner, person }: { owner: boolean; person?: string | null },
  id: string,
): boolean => state.speakerOf(id).person === (owner ? state.ownerPerson() : (person ?? null));

/** What the people themselves said in a bot team's open chat, apart from the bots (`ownerOnly`). */
export interface SaidThere {
  /** All of it is the original owner's, sent from an app. */
  owners: boolean;
  /** The lowest right any of it was said with. */
  allowed: Allowed;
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
  const { person, allowed, unproven } = speaker;
  if (person === null && allowed === null) return undefined;
  const who =
    person === null
      ? {}
      : person === SEVERAL
        ? { several: true }
        : person === owner
          ? { owner: true }
          : { person };
  return {
    ...who,
    ...(allowed !== null && { allowed }),
    // Said only beside a known person: any other words are held as nobody's already.
    ...(unproven === true && person !== null && person !== SEVERAL && { unproven: true }),
  };
}

/**
 * Who sent a message, by its event's `speaker`: a device's id, or null for the owner's own app, as
 * `LiveCall.startedBy`. Undefined when it isn't kept: none of a client's, or from before it was.
 */
export function sentBy(speaker: Payload | undefined): string | null | undefined {
  if (typeof speaker?.device === "string") return speaker.device;
  return speaker?.owner === true ? null : undefined;
}

/** An event's `speaker`, as the columns `person_id`, `allowed` and `unproven` keep it. */
export function speakerColumns(
  db: DatabaseSync,
  value: unknown,
): [string | null, Allowed | null, 0 | 1] {
  const { owner, several, person, allowed, unproven } = (value ?? {}) as Record<string, unknown>;
  const who =
    owner === true
      ? localPerson(db)
      : several === true
        ? SEVERAL
        : typeof person === "string"
          ? person
          : null;
  return [who, isAllowed(allowed) ? allowed : null, unproven === true ? 1 : 0];
}

/**
 * Who gave a task its name, as `title_person` keeps it: `SEVERAL` for nobody the engine knows, and
 * null when no client did (`by`, the event's `titledBy`, is not there).
 */
export const titlePerson = (db: DatabaseSync, by: unknown): string | null =>
  by === undefined ? null : (speakerColumns(db, by)[0] ?? SEVERAL);

/**
 * What a row's words may still do, for SQL: once the person behind them is a Member, no more than a
 * Member's, whatever they were said with. Neither way back up: words said as a Member stay so.
 */
export const allowedNow = (table: string, person = `${table}.person_id`): string =>
  `CASE WHEN ${table}.allowed = 'manage' AND EXISTS (SELECT 1 FROM people
     WHERE people.id = ${person} AND people.role = 'member') THEN 'operate'
     ELSE ${table}.allowed END`;

/** A row's `person_id` and `allowed`, and its `unproven` where it was read: not kept counts as 1. */
export function speakerFrom(row: Record<string, unknown> | undefined): Speaker {
  const person = row?.person_id;
  const allowed = row?.allowed;
  return {
    person: typeof person === "string" ? person : null,
    allowed: isAllowed(allowed) ? allowed : null,
    ...(row !== undefined && "unproven" in row && row.unproven !== 0 && { unproven: true }),
  };
}

/**
 * The speaker a decider gives a change of a routine's words, its name, message, purpose or what a
 * brief reads, as it differs from what the routine has: whoever sent the command (`stamped`),
 * nobody's for the engine's own. With `rest`, its name or its message stays as it was, so whose
 * that is still counts (`unproven`); with `named` only its name changes, and it keeps who wrote its
 * message. A change of only its schedule or place gets none. Its place can be left out only while
 * that is this chat, a new task or the phone, and everyone on the engine sees every task: once a
 * routine can go outside the engine, or into a task only one person can open, a change of where it
 * goes has to count too.
 */
export const SENDER: Payload = { sender: true };

const isSender = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && (value as Payload).sender === true;

/** What a `SENDER` says beside itself, for whoever takes its place. */
export function besideSender(value: unknown): Payload {
  const { sender: _sender, ...beside } = isSender(value) ? value : {};
  return beside;
}

/** The events that keep only which person's command made them. */
const NAMES_WHO: ReadonlySet<string> = new Set([
  "request.answered",
  "file.put",
  "files.returned",
  "bot.changed",
]);

/** Those that, with a team, also keep who did what reads a chat (`tasks/marks.ts`), or reacted. */
const NAMES_WHO_READ: ReadonlySet<string> = new Set([
  "task.pinned",
  "task.archived",
  "task.restored",
  "message.unlinked",
  "message.reacted",
  "message.steered",
  "turn.stopping",
  "turn.cancelled",
  "turn.moved-first",
  "request.skipped",
]);

/**
 * The events of a client's command, each message it sends, each routine it makes and each change
 * its decider gave `SENDER` stamped with who sent it, whatever the payload said. A chat it makes,
 * a new bot's main one too, keeps the person who sent it (`chatFrom`), but for one a routine's run
 * makes, which is from who the routine is, and a bot's next main chat (`nextMain`). A chat's name
 * keeps who gave it (`titledBy`). An answer to a request keeps who gave it, and a file who put it
 * or took it back. With a team, so does what someone does in a chat, but not a run that ends as
 * people are changed: that reads no chat.
 * Any other command's events are kept as made: the engine's own messages carry their speaker from
 * where they came.
 */
export function stamped(
  kind: string,
  from: From | undefined,
  event: NewEvent,
  team: boolean,
): NewEvent {
  if (from === undefined) return event;
  const { allowed, person } = from;
  const who = senderOf({ from });
  if (event.kind === "task.titled")
    return { ...event, payload: { ...event.payload, titledBy: who } };
  if (kind === "task.main.new") return event;
  if (event.kind === "task.created" && !kind.startsWith("checkin.")) {
    const speaker = person === undefined ? {} : { speaker: { person } };
    const titled = event.payload.title === "" ? {} : { titledBy: who };
    return { ...event, payload: { ...event.payload, ...speaker, ...titled } };
  }
  const reads = team && NAMES_WHO_READ.has(event.kind) && !kind.startsWith("person.");
  if (reads || NAMES_WHO.has(event.kind))
    return { ...event, payload: { ...event.payload, speaker: who } };
  const message = event.kind === "message.sent" && event.payload.byClient === true;
  const routine =
    ((kind === "checkin.create" || kind === "checkin.team.create") &&
      event.kind === "checkin.created") ||
    (event.kind === "checkin.changed" && isSender(event.payload.speaker));
  if (!message && !routine) return event;
  const speaker = {
    allowed,
    ...who,
    ...(message && from.device !== undefined && { device: from.device }),
    ...(routine && besideSender(event.payload.speaker)),
  };
  return { ...event, payload: { ...event.payload, speaker } };
}

/**
 * A turn's words: its own message, every person's message in it, given or still waiting, and all
 * its bot was given late there: replies, however they came back, messages handed to another bot,
 * and answers an archive set aside. What was said in a bot team's open chat is one too, from
 * everyone who spoke there (`chatSpeaker`). A retry's are those of the turns it retries too: what
 * joined them is in what its agent is given.
 */
const wordsOf = (state: StateView, turn: Turn) =>
  state.wordsOf(turn, [...retriedTurns(state, turn), turn.id]);

/** Whose real work the turn is, for one a message from their private chat started (`chat/work.ts`). */
export const workIn = (state: StateView, turnId: string | undefined) => {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  return turn === undefined ? undefined : state.workOf(turn.messageId);
};

/**
 * Whether a yes or an answer of `person`'s is taken in the turn, as far as real work goes: in a run
 * of it only its own person's are, while their link lets it work and nobody stopped it.
 */
export function takenInWork(state: StateView, turnId: string, person: string | null): boolean {
  const work = workIn(state, turnId);
  const turn = state.turn(turnId);
  if (work === undefined || turn?.status !== "running") return true;
  return work.holds && !turn.stopRequested && person === work.person;
}

/** The words of the turn, or none when there is no such turn. */
const wordsIn = (state: StateView, turnId: string | undefined): ReturnType<typeof wordsOf> => {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  return turn === undefined ? [] : wordsOf(state, turn);
};

/**
 * The words that started and joined the running turn, oldest first: never what its bot only reads
 * there, a late reply included. None when it isn't running.
 */
const startedBy = (state: StateView, turnId: string) => {
  const turn = state.turn(turnId);
  return turn?.status === "running" ? wordsOf(state, turn).filter((each) => !each.late) : [];
};

/**
 * What the people said in the open chat the running turn is given: there they count as if they had
 * said it to this bot, so also where a late reply doesn't.
 */
const saidInChat = (state: StateView, turnId: string): SaidThere[] => {
  const turn = state.turn(turnId);
  if (turn?.status !== "running") return [];
  return wordsOf(state, turn).flatMap(({ said }) => said ?? []);
};

/**
 * Whether the running turn has only the original owner's own words (`sign_in_agent`), by who
 * started and joined it (`startedBy`) and who spoke in the open chat it is given (`saidInChat`).
 */
export function ownerOnly(state: StateView, turnId: string): boolean {
  const words = [...startedBy(state, turnId), ...saidInChat(state, turnId)];
  return words.length > 0 && words.every((each) => each.allowed === "owner");
}

/**
 * The message ids of the words that started and joined the running turn (`startedBy`), newest
 * first, when the original owner sent every one themselves from an app, by their credential or on a
 * device they marked as theirs. Undefined otherwise: a routine's run, another bot's message or
 * reply that starts one, and a task a bot started carry the owner as their person, but no app sent
 * them. So is a turn given an open chat anyone else spoke in (`saidInChat`).
 */
export function ownersWords(state: StateView, turnId: string): string[] | undefined {
  const owner = state.ownerPerson();
  const words = startedBy(state, turnId);
  if (owner === null || words.length === 0) return undefined;
  if (words.some((each) => each.person !== owner || !each.byClient)) return undefined;
  if (saidInChat(state, turnId).some(({ owners }) => !owners)) return undefined;
  return words.map((each) => each.id).reverse();
}

/**
 * The words that started and joined the running turn (`startedBy`), when a person sent every one
 * from an app; for what is each person's own. `others`: they aren't that person's alone to go by,
 * as someone else, or someone in Slack or Discord, wrote in the chat (`here`), or the turn read
 * such words in another one (`read`). It counts with no team too.
 */
export interface OwnWords {
  /** The messages' ids, newest first. */
  readonly ids: readonly string[];
  readonly others?: "here" | "read";
}

/** `OwnWords` of the turn; undefined for a routine's run, another bot's message and none running. */
export function ownWords(state: StateView, turnId: string): OwnWords | undefined {
  const turn = state.turn(turnId);
  const words = startedBy(state, turnId);
  if (turn === undefined || words.length === 0 || words.some((each) => !each.byClient))
    return undefined;
  const ids = words.map((each) => each.id).reverse();
  const owner = state.ownerPerson();
  const person = personOf([
    ...wordsOf(state, turn).map((each) => each.person ?? (each.unknown ? null : owner)),
    ...state.peopleIn(turn.taskId),
  ]);
  if (person === SEVERAL || (person === null && state.team())) return { ids, others: "here" };
  const read = readService(state, turn) || readOthers(state, turn) !== undefined;
  return read ? { ids, others: "read" } : { ids };
}

/**
 * Whether a device the owner hasn't marked as theirs is why the running turn's words aren't theirs
 * (`ownersWords`): a person's own message began the run, and one that began or joined it came from
 * such a device, or from someone else. Never for a run that words the engine carries began.
 */
export function fromUnmarked(state: StateView, turnId: string): boolean {
  const owner = state.ownerPerson();
  const words = startedBy(state, turnId);
  const began = state.turn(turnId)?.messageId;
  return (
    words.some((each) => each.id === began && each.byClient) &&
    words.some((each) => each.byClient && (owner === null || each.person !== owner))
  );
}

/**
 * Whether the turn, running or waiting, ends with this person: their message or their routine began
 * it, or a run that did started its task, and nobody else's words are in it. An option someone else
 * tapped on its question is none.
 */
export function begunBy(state: StateView, turn: Turn, person: string): boolean {
  const words = written(wordsOf(state, turn).filter((each) => !each.late));
  const others = words.filter((each) => each.person !== person);
  if (words.length > 0 && others.length === 0) return true;
  // What a bot wrote to start a task counts as several people's once others wrote in its chat.
  const handoff = state.handoffOf(turn.taskId);
  if (handoff?.turnId !== turn.id) return false;
  if (others.some((each) => each.byClient || each.id !== turn.messageId)) return false;
  const { sourceTurnId } = handoff;
  const source = sourceTurnId === null ? undefined : state.turn(sourceTurnId);
  return source !== undefined && begunBy(state, source, person);
}

/** Those of a turn's words that were written, or all of them when none was. */
function written<T extends { pressed: boolean }>(words: T[]): T[] {
  const typed = words.filter((each) => !each.pressed);
  return typed.length === 0 ? words : typed;
}

/** The person behind all of `said`: `SEVERAL` for two or more, null when one has none. */
function personOf(said: readonly (string | null)[]): string | null {
  const people = new Set(said);
  const unknown = people.delete(null);
  if (people.has(SEVERAL) || people.size > 1) return SEVERAL;
  return unknown ? null : ([...people][0] ?? null);
}

/**
 * Whether the message came from Slack or Discord and waits for its person's Start: until then its
 * words are given to nothing.
 */
export const waitsForStart = (state: StateView, { id, via }: Message): boolean =>
  via !== undefined && state.turnOfMessage(id) === undefined;

/** Whether it counts here who wrote what: with a team, or once a message came from a service. */
export const wordsCount = (state: StateView): boolean => state.team() || state.heardService();

/** Whether the chat holds words from Slack or Discord, or once a message came from there, several people's. */
export const holdsService = (state: StateView, taskId: string): boolean =>
  state.heardService() && state.peopleIn(taskId).includes(SEVERAL);

/**
 * Whether it counts who else wrote in the chat: with a team, or once it holds words that aren't
 * proven to be the owner's, which with no team came from Slack or Discord, here or elsewhere.
 */
export const chatCounts = (state: StateView, taskId: string | undefined): boolean =>
  state.team() || (taskId !== undefined && holdsService(state, taskId));

/** The chats a brief's sources come from. */
export const chatsOf = (state: StateView, sources: readonly HandedSource[]): string[] =>
  sources.flatMap(({ kind, id, turnId }) => {
    const taskId =
      kind === "task"
        ? id
        : kind === "request" && turnId !== undefined
          ? state.turn(turnId)?.taskId
          : undefined;
    return taskId === undefined ? [] : [taskId];
  });

/** The routines among a brief's sources, whose names it is given. */
export const routinesOf = (sources: readonly HandedSource[]): string[] =>
  sources.flatMap(({ kind, id }) => (kind === "routine" ? [id] : []));

/**
 * Whether the turn, or one it runs again, was given words from Slack or Discord of another chat: by
 * a tool, or in the list a brief's run was handed.
 */
export const readService = (state: StateView, turn: Turn): boolean =>
  [...retriedTurns(state, turn), turn.id].some((id) => state.readService(id));

/** `StateView.readOthers`, of the turn and those it runs again. */
export function readOthers(state: StateView, turn: Turn): "manage" | "operate" | undefined {
  const read = [...retriedTurns(state, turn), turn.id].map((id) => state.readOthers(id));
  return read.includes("operate") ? "operate" : read.find((each) => each !== undefined);
}

/**
 * The lowest right of someone else's words the turn read in another chat, with a team: with
 * `operate`, a Member's, it changes no bot settings and no bot's memory, and with any it changes
 * nothing of the owner's profile and nothing that is the owner's alone to ask for. What it changes
 * there lasts, as what it hands on does.
 */
export function readIn(
  state: StateView,
  turnId: string | undefined,
): "manage" | "operate" | undefined {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  return turn === undefined ? undefined : readOthers(state, turn);
}

/** With a team, what a turn given these chats keeps of whose words they hold; undefined for the owner's. */
export function othersRead(state: StateView, taskIds: readonly string[]): number | undefined {
  if (!state.team() || othersIn(state, taskIds) === undefined) return undefined;
  return memberIn(state, taskIds) === undefined ? READ_OTHERS : READ_MEMBERS;
}

/** Whether the turn, or one it runs again, used one of the owner's connected accounts. */
export function usedAccount(state: StateView, turnId: string): boolean {
  const turn = state.turn(turnId);
  return (
    turn !== undefined &&
    [...retriedTurns(state, turn), turn.id].some((id) => state.usedAccount(id))
  );
}

/**
 * Who `words`, a turn's, are from. Where it counts (`chatCounts`), everyone else who wrote in the
 * turn's chat is among them: what they wrote stays in what its agent is given. Its words with no
 * person from before the team began are then the original owner's, as `peopleIn` reads them.
 */
function peopleBehind(
  state: StateView,
  turn: Turn,
  words: readonly (Speaker & { unknown: boolean })[],
): string | null {
  const forWork = state.workOf(turn.messageId) !== undefined;
  if (!forWork && !chatCounts(state, turn.taskId))
    return personOf(words.map((each) => each.person));
  const owner = state.ownerPerson();
  const said = words.map((each) => each.person ?? (each.unknown ? null : owner));
  return personOf([...said, ...state.peopleIn(turn.taskId, forWork)]);
}

/**
 * Who a change a turn made to its bot is from: the one person behind every word of it and its
 * chat; undefined for several people's, for words with no person and for no such turn.
 */
export function turnSpeaker(state: StateView, turnId: string): Payload | undefined {
  const turn = state.turn(turnId);
  const person = turn === undefined ? null : peopleBehind(state, turn, wordsOf(state, turn));
  return person === null || person === SEVERAL
    ? undefined
    : speakerMark({ person, allowed: null }, state.ownerPerson());
}

/**
 * Whose a chat is as its `task.created` keeps it: only a person of the team. The original owner's
 * and one of nobody known keep nobody, and read as the original owner's.
 */
function chatFrom(state: StateView, person: string | null): { speaker?: Payload } {
  return person === null || person === SEVERAL || person === state.ownerPerson()
    ? {}
    : { speaker: { person } };
}

/**
 * The one person every word of a turn is from, null for the original owner, whose words with nobody
 * known are too. Undefined for several people's, for those of a person no longer in the team, and
 * for no words at all: they are nobody's, never the owner's.
 */
export function turnPerson(
  state: StateView,
  turnId: string | undefined,
): string | null | undefined {
  const owner = state.ownerPerson();
  const people = new Set(wordsIn(state, turnId).map((each) => each.person ?? owner));
  const [person] = people;
  if (people.size !== 1 || person === owner) return people.size === 1 ? null : undefined;
  return stillHere(state, person) ?? undefined;
}

/**
 * Whose a chat a bot starts is: the person's whose words the turn that started it has, or for
 * several people's, whose the chat of that turn is.
 */
export function chatOfTurn(state: StateView, turnId: string | undefined): { speaker?: Payload } {
  const person = turnPerson(state, turnId);
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (person !== undefined || turn === undefined) return chatFrom(state, person ?? null);
  return chatFrom(state, state.chatFrom(turn.taskId));
}

/**
 * Whose a bot's next main chat is: whose the `last` one is, whoever starts it. With no last one, or
 * once that person isn't in the team any more, it is the starter's. `said`: the line the chat
 * gets when somebody else starts it.
 */
export function nextMain(
  state: StateView,
  last: string | undefined,
  from: From | undefined,
): { whose: { speaker?: Payload }; said?: { text: string; line: TaskLine; speaker?: Payload } } {
  const person = last === undefined ? undefined : state.chatFrom(last);
  // Null is the original owner; undefined for a device that is nobody's.
  const starter = from?.owner ? null : from?.person;
  if (person === undefined || (person !== null && stillHere(state, person) === null))
    return { whose: chatFrom(state, starter ?? null) };
  const whose = chatFrom(state, person);
  if (starter === undefined || starter === person) return { whose };
  const name = starter === null ? state.ownerName() : state.person(starter)?.name;
  const line = {
    kind: "main-started" as const,
    ...(name !== undefined && { name }),
    ...(starter === null && { owner: true as const }),
  };
  const said = { text: `${name ?? "The owner"} started a new main chat.`, line };
  // Whose the line is, for `lineFor`, as in `stoppedBy`.
  return { whose, said: starter === null ? said : { ...said, speaker: { person: starter } } };
}

/** Whose a chat a routine's run starts is: whose the routine is. */
export const chatOfRoutine = (state: StateView, person: string | null): { speaker?: Payload } =>
  chatFrom(state, person);

/**
 * Whether a turn's words may use a connected account: none is from more than one person, or from
 * a known person other than `connector`, who connected it. `connector` is null when that is nobody
 * this engine knows. Otherwise true, also for words with no person and for a null `connector`. A call
 * with no turn running has no words to go by: true only while it counts nowhere who wrote what
 * (`wordsCount`), as its session may have read a chat that isn't the owner's before its turn ended.
 *
 * Where the chat counts (`chatCounts`), true only when every word of the turn and of its chat is
 * `connector`'s: never for a word with no person or a null `connector`. A press without words by
 * someone else, on a card or one of a question's options, counts for the rest of its turn alone.
 * The chat always counts for real work (`workIn`), which uses nothing once it may not go on.
 */
export function wordsMayUse(
  state: StateView,
  turnId: string | undefined,
  connector: string | null,
): boolean {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (turn === undefined) return !wordsCount(state);
  const words = wordsOf(state, turn);
  const work = state.workOf(turn.messageId);
  if (work?.holds === false) return false;
  if (work !== undefined || chatCounts(state, turn.taskId))
    return (
      connector !== null &&
      peopleBehind(state, turn, words) === connector &&
      state
        .decidedBy([...retriedTurns(state, turn), turn.id])
        .every((person) => person === connector)
    );
  const people = new Set(words.map((each) => each.person));
  people.delete(null);
  if (people.has(SEVERAL) || people.size > 1) return false;
  return connector === null || people.size === 0 || people.has(connector);
}

/**
 * Whether all the running and given turns of the task were given is known to be from `connector`,
 * who connected an account: every message its chat holds, and all its runs read of other chats. A
 * chat's agent goes on with what came before, so one word by anyone else, or by nobody the engine
 * knows, counts in each later turn. Held beside `wordsMayUse`, never in its place.
 */
export function allFromConnector(
  state: StateView,
  taskId: string,
  turnId: string | undefined,
  connector: string | null,
): boolean {
  const turns = [state.runningTurn(taskId), turnId === undefined ? undefined : state.turn(turnId)];
  return (
    connector !== null &&
    turns.every((turn) => turn !== undefined) &&
    state.allFrom(taskId, connector)
  );
}

/**
 * Whether a turn's words may read, change or be given the original owner's profile: any may where
 * its chat doesn't count (`chatCounts`), else only those that may use an account the owner connected.
 * A call with no turn running is held as `wordsMayUse` holds it.
 * Real work has no tool that asks this (`tools/work.ts`).
 */
export function wordsMayUseProfile(state: StateView, turnId: string | undefined): boolean {
  const taskId = turnId === undefined ? undefined : state.turn(turnId)?.taskId;
  return (
    (taskId !== undefined && !chatCounts(state, taskId)) ||
    wordsMayUse(state, turnId, state.ownerPerson())
  );
}

/**
 * Whether the task's next session may be given the original owner's profile: every turn running or
 * waiting there may use it, and nobody else wrote in the task. With a team, never for no task.
 */
export function chatMayUseProfile(state: StateView, taskId: string | undefined): boolean {
  if (!chatCounts(state, taskId)) return true;
  if (taskId === undefined) return false;
  const owner = state.ownerPerson();
  return (
    state.activeTurns(taskId).every((turn) => wordsMayUse(state, turn.id, owner)) &&
    state.peopleIn(taskId).every((person) => person === owner)
  );
}

/** Whether the bot is given the original owner's profile at all: it uses it, and works on this computer. */
export function botGetsProfile(state: StateView, botId: string): boolean {
  const bot = state.bot(botId);
  return bot?.usesProfile === true && !worksElsewhere(bot.worksOn);
}

/** Whether the bot's next turn in the task is given the profile. */
export const turnGetsProfile = (
  state: StateView,
  botId: string,
  taskId: string | undefined,
): boolean => botGetsProfile(state, botId) && chatMayUseProfile(state, taskId);

/**
 * Whether a turn's words may change a bot's settings: none was said with less than `manage`. A
 * word with nothing recorded counts as `manage`, as does a call with no turn running.
 */
export function wordsMayManage(state: StateView, turnId: string | undefined): boolean {
  return wordsIn(state, turnId).every((words) => words.allowed !== "operate");
}

/**
 * Whether the turn asks before every change, whatever its bot's own setting: real work from a private
 * chat (`workIn`), and with a team one that holds words said with less than `manage`, a Member's.
 */
export const asksForWords = (state: StateView, turnId: string | undefined): boolean =>
  workIn(state, turnId) !== undefined || (state.team() && !wordsMayManage(state, turnId));

/** Whether a turn of the bot's asks before changes: as its bot is set, or for its words. */
export const turnAsks = (state: StateView, botId: string, turnId: string | undefined): boolean =>
  state.bot(botId)?.permissions === "ask" || asksForWords(state, turnId);

/** Whether a message holds a Member's words, with a team. */
const saidAsMember = (state: StateView, { id }: Pick<Message, "id">): boolean =>
  state.team() && state.speakerOf(id).allowed === "operate";

/** `asksForWords` of a turn about to begin: the late replies its bot is given with it count too. */
export const willAskForWords = (state: StateView, turnId: string): boolean =>
  asksForWords(state, turnId) ||
  (state.team() && state.lateReplies(turnId).some((reply) => saidAsMember(state, reply)));

/**
 * The late replies the turn gives its bot, in a session that asks for such words or not (`asks`).
 * One with a Member's words that came since a session that doesn't was opened waits for the next turn.
 */
export const repliesGiven = (state: StateView, turnId: string, asks: boolean): Message[] =>
  state.lateReplies(turnId).filter((reply) => asks || !saidAsMember(state, reply));

/**
 * Whether the person's own words started the turn, said as a Member, so that it asks before every
 * change (`asksForWords`): also one a bot started from theirs. A Member answers in no other.
 */
export function startedAsMember(state: StateView, turnId: string, person: string | null): boolean {
  const from = state.speakerOf(state.turn(turnId)?.messageId ?? "");
  return person !== null && from.person === person && from.allowed === "operate";
}

/**
 * Whether the turn began with several people's words held as a Member's, so that it asks before every
 * change as one a Member started does.
 */
export function heldAsMembers(state: StateView, turnId: string): boolean {
  const from = state.speakerOf(state.turn(turnId)?.messageId ?? "");
  return state.team() && from.person === SEVERAL && from.allowed === "operate";
}

/**
 * Whether the turn's words can be the original owner's own, for what is theirs alone to ask for or
 * to allow: with a team, every one is theirs; with none, no word came from Slack or Discord, or from
 * more than one person once such a message came here. A message that starts real work (`workIn`) is
 * its sender's here too. It goes by the turn alone: what its bot may be given goes by its chat too
 * (`wordsMayUse`).
 */
export function ownersTurn(state: StateView, turnId: string): boolean {
  if (!wordsCount(state)) return true;
  const words = wordsIn(state, turnId);
  if (!state.team()) return words.every((each) => each.person !== SEVERAL);
  const owner = state.ownerPerson();
  return owner !== null && words.length > 0 && words.every((each) => each.person === owner);
}

/**
 * Whose message or routine a turn is for, as a card says it to the owner: "Sam's message", or "a
 * chat Sam wrote in" where someone else started it. Undefined when no one but the owner is known to
 * have a word in it.
 */
export function askedBy(state: StateView, turnId: string): string | undefined {
  const others = new Set(written(wordsIn(state, turnId)).map((each) => each.person));
  others.delete(null);
  others.delete(state.ownerPerson());
  if (others.size === 0) return undefined;
  const message = state.message(state.turn(turnId)?.messageId ?? "");
  const starter = message === undefined ? null : state.speakerOf(message.id).person;
  const nameOf = (person: string) => state.person(person)?.name ?? "someone else";
  if (starter !== null && starter !== SEVERAL && others.has(starter))
    return `${nameOf(starter)}'s ${message?.checkInId == null ? "message" : "routine"}`;
  return `a chat ${others.size === 1 ? nameOf([...others][0]!) : "someone else"} wrote in`;
}

/** The turn's own words, without the replies and results its bot was given there. */
const saidIn = (state: StateView, turnId: string): Speaker[] =>
  wordsIn(state, turnId).filter((each) => !each.late);

/**
 * Whether a person's message may join the running turn, else it waits for a turn of its own. With
 * a team, only a turn all of that person's own words, and one of a person allowed less now than when
 * they started it waits too. `said` is who sent the message, or the turn it waits in; the engine's
 * own command has none.
 */
export function wordsMayJoin(
  state: StateView,
  running: string,
  said: From | { turnId: string } | undefined,
): boolean {
  if (!state.team()) return true;
  const own: Speaker[] =
    said === undefined
      ? [{ person: null, allowed: null }]
      : "turnId" in said
        ? saidIn(state, said.turnId)
        : [
            {
              person: said.owner ? state.ownerPerson() : (said.person ?? null),
              allowed: said.allowed,
            },
          ];
  const there = saidIn(state, running);
  const [mine, theirs] = [own, there].map((words) => personOf(words.map((each) => each.person)));
  const less = (words: Speaker[]) => words.some((each) => each.allowed === "operate");
  return mine !== SEVERAL && mine === theirs && (!less(own) || less(there));
}

/**
 * Who the words the engine carries from a turn are from, as an event keeps it: the person behind
 * every word (`peopleBehind`), and its lowest right, at most `manage`, a word with nothing recorded
 * counting as `manage`. Undefined when nothing of the turn was recorded, or there is no such turn.
 * What a turn hands on after it was given words from Slack or Discord (`readService`) can hold them,
 * so it is from `SEVERAL` too, with what such a message is allowed; so it is after it read a chat
 * someone else wrote in (`readOthers`), with no more than those words were allowed. Where the turn's chat holds
 * anything not known to be that person's (`allFrom`), a press on a question's option among it, what
 * it hands on says so (`unproven`).
 */
export function carriedFrom(state: StateView, turnId: string | undefined): Payload | undefined {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (turn === undefined) return undefined;
  const owner = state.ownerPerson();
  if (readService(state, turn)) return speakerMark({ person: SEVERAL, allowed: "operate" }, owner);
  const words = wordsOf(state, turn);
  const read = readOthers(state, turn);
  const person = read === undefined ? peopleBehind(state, turn, written(words)) : SEVERAL;
  const unproven = person !== null && !state.allFrom(turn.taskId, person);
  if (read === undefined && words.every((each) => each.allowed === null))
    return speakerMark({ person, allowed: null, unproven }, owner);
  const allowed = words.reduce<Allowed>(
    (low, each) => lower(low, each.allowed ?? "manage"),
    read ?? "manage",
  );
  return speakerMark({ person, allowed, unproven }, owner);
}

/**
 * With a team, whether the task's bot may use the owner's connected accounts there, so that the
 * first words of anyone else in it end that.
 */
export function chatUsesOwners(state: StateView, taskId: string): boolean {
  const owner = state.ownerPerson();
  return (
    state.team() &&
    owner !== null &&
    state.usesOwnersAccounts(state.task(taskId)?.botId ?? "") &&
    state.peopleIn(taskId).every((person) => person === owner)
  );
}

/**
 * Who a bot team's open chat is from, for the note a bot is given of it (`turns/chat-note.ts`), but
 * for the messages there that no bot was given (`ungiven`): everyone who spoke in it, `SEVERAL` for
 * two or more, and the lowest right any of it was said with, at most `manage`. All else in the chat
 * counts, also what the note leaves out for its size, as the bots' answers in it were given with all
 * of that read. A word with no person counts as in `peopleBehind`. Where the chat holds anything not
 * known to be that person's (`allFrom`), or what the note calls it (`called`) isn't, the note says so
 * (`unproven`).
 */
export function chatSpeaker(
  state: StateView,
  taskId: string,
  ungiven: readonly string[],
  called: string,
): { speaker?: Payload; said: SaidThere } {
  const words = state.wordsInChat(taskId, ungiven);
  const owner = state.ownerPerson();
  const team = state.team();
  const person = personOf(
    words.map((each) => each.person ?? (each.unknown || !team ? null : owner)),
  );
  const lowest = (among: typeof words, most: Allowed) =>
    among.reduce<Allowed>((low, each) => lower(low, each.allowed ?? "manage"), most);
  const known = words.some((each) => each.allowed !== null);
  const allowed = known ? lowest(words, "manage") : null;
  // As `carriedFrom` says of what a turn hands on: all of it is known to be that person's, or not.
  // So must the name be: where the chat isn't called as its team is, nobody the record names gave it.
  const named = called === state.task(taskId)?.title;
  const unproven =
    person !== null && !(named && state.namedFrom(taskId, person) && state.allFrom(taskId, person));
  const speaker = speakerMark({ person, allowed, unproven }, owner);
  const own = words.filter((each) => each.own);
  return {
    ...(speaker && { speaker }),
    said: {
      owners: own.every((each) => each.byClient && each.person !== null && each.person === owner),
      allowed: lowest(own, "owner"),
    },
  };
}

/** The events that can bring someone's words into a chat. */
const BRINGS_WORDS: ReadonlySet<string> = new Set(["message.sent", "file.sent", "handoff.target"]);

/** Whether these events' words were written on a device nobody marked, and not only carried by it. */
export const sentUnmarked = (
  { from, deviceId }: Pick<Command, "from" | "deviceId">,
  events: readonly NewEvent[],
): boolean =>
  deviceId !== undefined &&
  from !== undefined &&
  !from.owner &&
  from.person === undefined &&
  events.some(({ kind, payload }) => kind === "message.sent" && payload.byClient === true);

/**
 * The one device nobody marked that all the words in a chat that aren't the owner's came from, and
 * its name now; undefined when anyone else's are there too, or it isn't paired any more.
 */
function onlyDevice(state: StateView, taskId: string): { id: string; name: string } | undefined {
  const owner = state.ownerPerson();
  if (state.peopleIn(taskId).some((each) => each !== null && each !== owner)) return undefined;
  const [id, ...more] = state.unknownFrom(taskId);
  const name = id == null || more.length > 0 ? undefined : state.deviceName(id);
  return name === undefined ? undefined : { id: id!, name };
}

/**
 * The chats these events may bring words into, while each still uses the owner's accounts: for
 * `accountsEnded` once they are written. One someone else started and nobody wrote in isn't among
 * them, as its first words take nothing from the owner. One the command makes is among them only
 * when it came from a device nobody marked (`unmarked`), which may well be the owner's.
 */
export function chatsStillUsing(
  state: StateView,
  events: readonly NewEvent[],
  unmarked: boolean,
): string[] {
  const brought = events.flatMap(({ kind, taskId }) =>
    BRINGS_WORDS.has(kind) && taskId != null ? [taskId] : [],
  );
  if (brought.length === 0 || !state.team()) return [];
  const uses = (taskId: string) =>
    chatUsesOwners(state, taskId) &&
    (state.chatFrom(taskId) === null || state.peopleIn(taskId).length > 0);
  const made = (taskId: string) =>
    unmarked &&
    events.some(
      (each) =>
        each.kind === "task.created" &&
        each.taskId === taskId &&
        state.usesOwnersAccounts(String(each.payload.botId)),
    );
  return [...new Set(brought)].filter((taskId) => uses(taskId) || made(taskId));
}

/**
 * The line a chat of `chatsStillUsing` gets, once, when someone else's words there ended the use of
 * the owner's connected accounts: a message, a typed answer, someone's routine, or what a bot
 * brought there from another chat. Undefined while nothing ended it.
 */
export function accountsEnded(
  state: StateView,
  taskId: string,
  answered: boolean,
): { text: string; line: TaskLine; speaker?: Payload } | undefined {
  const owner = state.ownerPerson();
  const others = state.peopleIn(taskId).filter((each) => each !== owner);
  if (others.length === 0) return undefined;
  const [only] = others;
  const name = others.length === 1 && only != null ? state.person(only)?.name : undefined;
  const from = onlyDevice(state, taskId);
  return {
    text: `${name ?? "Someone else"} ${answered ? "answered" : "wrote"} here, so this chat can't use the owner's connected accounts any more. A new chat can.`,
    line: {
      kind: "accounts-ended",
      ...(name !== undefined && { name }),
      ...(from !== undefined && { device: from.name }),
      ...(answered && { answered: true as const }),
    },
    // Whose words it is about, for `untrueEnding`, or for `lineFor` the device they came from. No
    // app is sent it.
    ...(name !== undefined && { speaker: { person: only } }),
    ...(from !== undefined && { speaker: { person: from.id } }),
  };
}

/**
 * That line's id once the words it speaks of were taken back while they waited: nobody else's are
 * in the chat now, or not those of the person it is about, whatever their name is now. One that
 * names a device goes too once anyone else wrote there.
 */
export function untrueEnding(state: StateView, taskId: string): string | undefined {
  const said = state.messages(taskId).find(({ line }) => line?.kind === "accounts-ended");
  if (said?.line?.kind !== "accounts-ended") return undefined;
  const { person } = state.speakerOf(said.id);
  const owner = state.ownerPerson();
  const others = state.peopleIn(taskId).filter((each) => each !== owner);
  const holds =
    said.line.device !== undefined
      ? onlyDevice(state, taskId)?.id === person
      : person === null
        ? others.length > 0
        : others.includes(person);
  return holds ? undefined : said.id;
}

/** What a run is given of the record beside its own chat, each by its id. */
export interface Given {
  /** The chats whose words it is given, with their names. */
  chats?: readonly string[];
  /** Those it is given only the name of. */
  names?: readonly string[];
  /** Routines whose name or message it is given. */
  routines?: readonly string[];
}

/** Whether any of it isn't known to be the original owner's (`allFrom`). */
export function notAllOwners(state: StateView, given: Given): boolean {
  const { chats = [], names = [], routines = [] } = given;
  const owner = state.ownerPerson();
  if (owner === null) return chats.length + names.length + routines.length > 0;
  return (
    chats.some((id) => !state.allFrom(id, owner)) ||
    [...chats, ...names].some((id) => !state.namedFrom(id, owner)) ||
    routines.some((id) => {
      const { person, unproven } = state.checkInSpeaker(id);
      return person !== owner || unproven === true;
    })
  );
}

/**
 * What someone else's words in the chat of `turnId`, real work, came with, which its accounts are
 * closed by from then on; undefined while the chat is its person's alone.
 */
export function accountsClosedBy(state: StateView, turnId: string): Outside | undefined {
  const turn = state.turn(turnId);
  const work = workIn(state, turnId);
  if (turn === undefined || work === undefined) return undefined;
  return accountsClosedIn(state, turn.taskId, work.person);
}

/** The same of a chat, for real work from `person` in it, whatever ran there last. */
export function accountsClosedIn(
  state: StateView,
  taskId: string,
  person: string | null,
): Outside | undefined {
  const others = state.peopleIn(taskId, true).some((each) => each !== person);
  return state.outside(taskId) ?? (others ? "words" : undefined);
}

/**
 * While several people use the engine, the line a chat gets when one of them stops its run; undefined
 * for nobody's device.
 */
export function stoppedBy(
  state: StateView,
  turnId: string,
  from: From | undefined,
): { text: string; line: TaskLine; speaker?: Payload } | undefined {
  if (from === undefined || !state.severalPeople()) return undefined;
  const line = { kind: "run-stopped" as const, turnId };
  if (from.owner) return { text: "The owner stopped this.", line: { ...line, owner: true } };
  const name = from.person === undefined ? undefined : state.person(from.person)?.name;
  return name === undefined
    ? undefined
    : // Whose it is, for `lineFor`: their own devices are told so by it. No app is sent it.
      {
        text: `${name} stopped this.`,
        line: { ...line, name },
        speaker: { person: from.person },
      };
}

/** Who else wrote in the first of the chats that isn't the owner's alone; undefined for none. */
export function othersIn(state: StateView, taskIds: readonly string[]): string | undefined {
  const owner = state.ownerPerson();
  for (const taskId of taskIds) {
    const others = state.peopleIn(taskId).filter((each) => each === null || each !== owner);
    if (others.length > 0) return nameOf(state, others, taskId);
  }
  return undefined;
}

/**
 * The one person's name, "someone in Slack" where a message came from there, or "someone else" for
 * several, or one the engine doesn't know.
 */
const nameOf = (state: StateView, people: readonly (string | null)[], taskId: string): string => {
  const [only] = people;
  if (people.length > 1 || only == null) return "someone else";
  const service = only === SEVERAL ? state.chatService(taskId) : undefined;
  if (service !== undefined) return `someone in ${SERVICE_NAMES[service]}`;
  return state.person(only)?.name ?? "someone else";
};

/**
 * Whose words the first of the chats that holds a Member's has; undefined for none. With no team,
 * only those from Slack or Discord are said with less than the owner's rights. `butStopped` is as in
 * `StateView.membersIn`.
 */
export function memberIn(
  state: StateView,
  taskIds: readonly string[],
  butStopped = false,
): string | undefined {
  if (!wordsCount(state)) return undefined;
  const team = state.team();
  for (const taskId of taskIds) {
    const there = state.membersIn(taskId, butStopped).filter((each) => team || each === SEVERAL);
    if (there.length > 0) return nameOf(state, there, taskId);
  }
  return undefined;
}

/** Whether the turn's words could use an account now if the bot's settings file could be opened. */
export const missesAccounts = (state: StateView, botId: string, turnId: string): boolean =>
  state
    .connections()
    .some(
      ({ id, grants }) =>
        grants.some(
          (each) => each.botId === botId && state.grantUse(id, botId, each.capability) === "held",
        ) && wordsMayUse(state, turnId, state.connector(id)),
    );

/**
 * What a run of the owner's routine is told in a chat it stays in, once someone else's words there
 * ended the use of the owner's accounts; undefined while nothing ended it.
 */
export function accountsLeftOut(state: StateView, routineId: string, taskId: string) {
  const owner = state.ownerPerson();
  if (!chatCounts(state, taskId) || owner === null) return undefined;
  if (state.checkInSpeaker(routineId).person !== owner) return undefined;
  if (!state.usesOwnersAccounts(state.task(taskId)?.botId ?? "")) return undefined;
  const who = othersIn(state, [taskId]);
  return (
    who &&
    `This chat can't use the owner's connected accounts any more, because ${who} wrote in it. If ` +
      "this routine needs them, say in your reply what you left out, and that a new chat brings it back."
  );
}

/**
 * A routine's speaker as an event keeps it to put it back: nobody's when nothing is known. It always
 * says `unproven`: one kept without it is from before that was known.
 */
export function keptSpeaker(state: StateView, speaker: Speaker): Payload {
  const mark = speakerMark(speaker, state.ownerPerson()) ?? {};
  const { of } = speaker;
  return { ...mark, ...(of !== undefined && { of }), unproven: speaker.unproven === true };
}

/** A routine's speaker as its runs carry it: at most `manage`. */
export function carriedRoutine(state: StateView, speaker: Speaker): Payload | undefined {
  const { allowed } = speaker;
  const capped = allowed === null ? null : lower(allowed, "manage");
  return speakerMark({ ...speaker, allowed: capped }, state.ownerPerson());
}

/**
 * Who the words a turn gives a routine are from (`carriedFrom`). With a team, one of several people's
 * is the person's all the same whose words the turn itself has (`of`).
 */
export function forRoutine(state: StateView, turnId: string | undefined): Payload | undefined {
  const speaker = carriedFrom(state, turnId);
  const person = speaker?.several === true && state.team() ? turnPerson(state, turnId) : undefined;
  return person == null ? speaker : { ...speaker, of: person };
}

/** `speaker` for a payload the engine makes from a turn's words, or nothing when none is known. */
export function carried(state: StateView, turnId: string | undefined): { speaker?: Payload } {
  const speaker = carriedFrom(state, turnId);
  return speaker === undefined ? {} : { speaker };
}
