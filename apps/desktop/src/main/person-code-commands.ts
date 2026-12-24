// A code for a person of the engine in use, on the desktop host (`host/person-code.ts`). It lets a
// device in, so it is answered here and not by a window's session: only for the app's own page while
// it is still there (`caller`), and always as a value. Nothing is thrown out of the IPC handler.

import type { BridgeCommand, PersonCode } from "@clawtrate/core";
import type { DevicesOn } from "../host/paired-devices.ts";
import { personCode } from "../host/person-code.ts";

export type PersonCodeCommand = Extract<BridgeCommand, { type: "personCode" }>;

export const isPersonCodeCommand = (command: BridgeCommand): command is PersonCodeCommand =>
  command.type === "personCode";

export const answerPersonCodeCommand = (
  { person, instead }: PersonCodeCommand,
  on: DevicesOn | null,
  caller: () => boolean,
): Promise<PersonCode> => personCode(on, person, instead, caller).catch(() => ({ kind: "failed" }));
