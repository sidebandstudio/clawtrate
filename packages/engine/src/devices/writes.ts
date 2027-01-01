// Who writes in a chat, with a team: everyone reads every chat, and each person writes only in
// their own. A chat is the person's whose words started it, and a routine is the person's its words
// are from. What has nobody known, or somebody who is no longer in the team, is the original
// owner's, and so is everything from before the team. With no team nothing here applies.
import { noDeviceMarkWords } from "@clawtrate/core";
import type { CheckIn } from "../checkins/state.ts";
import type { StateView } from "../types.ts";
import type { PersonShown } from "../wire/frames.ts";

/** Who asks: the original owner, a person of the team, or with neither a device that is nobody's. */
export interface Writer {
  owner: boolean;
  person?: string | null;
}

/** `person` while they are in the team, else null, the original owner. */
export function stillHere(state: StateView, person: string | null | undefined): string | null {
  const known = person == null ? undefined : state.person(person);
  return known === undefined || known.removed ? null : person!;
}

/**
 * Whether what is `whose`, null for the original owner's, is the writer's. A device that is nobody's
 * has nothing.
 */
export const isTheirs = ({ owner, person }: Writer, whose: string | null): boolean =>
  whose === null ? owner : !owner && person === whose;

/** Whose the chat is; null for the original owner's. */
export const chatPerson = (state: StateView, taskId: string): string | null =>
  stillHere(state, state.chatFrom(taskId));

/** Whose the routine is; null for the original owner's. */
export const routinePerson = (state: StateView, { id }: Pick<CheckIn, "id">): string | null =>
  stillHere(state, state.checkInFrom(id));

/** Whether the writer may write in the chat. */
export const writesIn = (state: StateView, writer: Writer, taskId: string): boolean =>
  !state.team() || isTheirs(writer, chatPerson(state, taskId));

/** Whether a routine's runs may go on in the chat: only while both are the same person's. */
export const runsIn = (state: StateView, checkIn: Pick<CheckIn, "id">, taskId: string): boolean =>
  !state.team() || routinePerson(state, checkIn) === chatPerson(state, taskId);

const nameOf = (whose: PersonShown | undefined): string | undefined =>
  whose?.name ?? (whose?.owner ? "the owner" : undefined);

/** Why someone else's words are refused in a chat. */
export function notTheirChat(whose: PersonShown | undefined): string {
  const name = nameOf(whose) ?? "someone else";
  return `This is ${name}'s chat. Only ${name} can write here.`;
}
/** Why someone else's new words for a routine, or Run now, are refused. */
export const notTheirRoutine = (whose: PersonShown | undefined): string =>
  `Only ${nameOf(whose) ?? "someone else"} can change what this routine says or run it now.`;
const unmarked =
  (what: string) =>
  (computer: string | undefined, noDeviceMark = false): string =>
    `This device isn't marked as yours, so it can't ${what}. ` +
    (noDeviceMark
      ? noDeviceMarkWords(computer)
      : `Mark it in Settings › Computers on ${computer?.trim() || "the bots' computer"}.`);
/** Why a device that is nobody's writes nowhere, with the name of the bots' computer. */
export const unmarkedWrites = unmarked("write here");
/** Why it changes nothing of the engine's computer, programs, subscriptions and own settings. */
export const unmarkedChanges = unmarked("change this");
/** Why a run's bot changes nothing that lasts, once it read a chat someone else wrote in. */
export const RUN_READ_OTHERS =
  "This run read a chat someone else wrote in, so it can't make this change. Ask again in a new message.";
/** Why a run's bot doesn't for words of somebody who may not, or is no longer in the team. */
export const NOT_MANAGING =
  "Someone whose words you were given can't change bot settings, so you can't make this change here.";
/** Why a Member's answer isn't taken in their own chat by a run that began with other rights. */
export const RUN_TAKES_NO_ANSWER =
  "This run can't take your answer. Stop it and send your message again.";
