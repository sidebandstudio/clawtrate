// What an app says where a chat or a routine is another person's on an engine several share, or
// where this device is nobody's yet: in the engine's own words (`packages/engine/src/devices/writes.ts`).
import { noDeviceMarkWords, type ConnectionState, type Routine, type Task } from "@clawtrate/core";
import { machineName } from "./format.ts";

type Whose = Task["whose"];
type On = Pick<ConnectionState, "computer" | "noDeviceMark">;

export const nameOf = (whose: NonNullable<Whose>): string =>
  whose.name ?? (whose.owner ? "the owner" : "someone else");

const unmarked = (what: string) => `This device isn't marked as yours, so it can't ${what}.`;
const markIt = (connection: On) =>
  connection.noDeviceMark
    ? noDeviceMarkWords(connection.computer)
    : `Mark it in Settings › Computers on ${machineName(connection)}.`;

/**
 * Whose chat it is and that only they write in it, or that this device is nobody's yet: and where to
 * mark it, unless a button for that stands beside it (`button`).
 */
export function othersChatWords(whose: Whose, connection: On, button = false): string {
  if (whose === undefined)
    return button ? unmarked("write here") : `${unmarked("write here")} ${markIt(connection)}`;
  const name = nameOf(whose);
  return `This is ${name}'s chat. Only ${name} can write here.`;
}

/** Why a setting is only read on such a device. */
export const unmarkedChangeWords = (connection: On): string =>
  `${unmarked("change this")} ${markIt(connection)}`;

/** Why the paired devices aren't listed on such a device. */
export const unmarkedListWords = (connection: On): string =>
  `${unmarked("show these")} ${markIt(connection)}`;

/** Why such a device can't allow what a bot asks to change of its own settings. */
export const unmarkedAllowWords = (connection: On): string =>
  `${unmarked("allow this")} ${markIt(connection)}`;

/** What opens a routine's editor: on a device that is nobody's yet it is only read. */
export const editorEntry = (routine: Pick<Routine, "cantReword" | "whose">): string =>
  routine.cantReword && routine.whose === undefined ? "Open routine" : "Edit routine";

/** Why a routine's words can't be changed here, nor the routine run now (`Routine.cantReword`). */
export function othersRoutineWords(whose: Whose, connection: On): string {
  if (whose === undefined) return unmarkedChangeWords(connection);
  return `Only ${nameOf(whose)} can change what this routine says or run it now.`;
}
