// This device's own mark on the desktop host (`host/owner-mark.ts`), answered as Paired devices are
// (`paired-device-commands.ts`): only for the app's own page, and always as a value.

import type { BridgeCommand, BridgeResultFor, OwnMarkEnd } from "@clawtrate/core";
import type { OwnMarkHost } from "../host/owner-mark.ts";

const KINDS = [
  "ownMark",
  "ownMarkCode",
  "ownMarkEnd",
  "ownMarkTerminal",
  "ownMarkAsk",
  "ownMarkPassword",
  "ownMarkStop",
  "ownMarkDrop",
] as const;
export type OwnMarkCommand = Extract<BridgeCommand, { type: (typeof KINDS)[number] }>;

export const isOwnMarkCommand = (command: BridgeCommand): command is OwnMarkCommand =>
  (KINDS as readonly string[]).includes(command.type);

export async function answerOwnMarkCommand<C extends OwnMarkCommand>(
  command: C,
  mark: OwnMarkHost,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  switch (command.type) {
    case "ownMark":
      return (await mark.read(caller)) as Answer;
    case "ownMarkCode":
      return (await mark.code(caller)) as Answer;
    case "ownMarkEnd": {
      const lost: OwnMarkEnd = "lost";
      const how = caller() ? await mark.ended(command.id) : lost;
      return (caller() ? how : lost) as Answer;
    }
    case "ownMarkTerminal":
      return (await mark.terminal(command.homeId, caller).catch(() => false)) as Answer;
    case "ownMarkAsk":
      return (await mark.ask(command.homeId, caller)) as Answer;
    case "ownMarkPassword":
      return (await mark.password(command.homeId, command.password, caller)) as Answer;
    case "ownMarkStop":
      if (caller()) mark.stop();
      return undefined as Answer;
    default:
      return (await mark.drop(caller)) as Answer;
  }
}
