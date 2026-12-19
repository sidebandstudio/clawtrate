// Bots on another computer's commands on the desktop host. A setup link is a credential, so these
// are answered here and not by a window's session: only for the app's own page while it is still
// there (`caller`), and always as a value. Nothing is thrown out of the IPC handler.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";
import { computerOf, engineLink, isEngineLink, parseEngineLink } from "@clawtrate/engine-client";
import type { OtherComputerRuntime } from "../host/other-computer.ts";

export type OtherComputerCommand = Extract<
  BridgeCommand,
  {
    type:
      | "otherComputerRead"
      | "otherComputerConnect"
      | "otherComputerUse"
      | "otherComputerForget"
      | "otherComputerPhoneCode";
  }
>;

/** The machine a pasted link leads to, by its address; "that machine" for text that isn't one. */
const nameOf = (text: string) => {
  const link = parseEngineLink(text);
  return link === null ? "that machine" : computerOf(link.host);
};

/**
 * What Paste in Connect to another computer gets of the clipboard: a setup link, as the host writes
 * it again, and nothing else, so the page never reads anything else the clipboard holds.
 */
export function pastedSetupLink(clipboard: string): string | null {
  const link = isEngineLink(clipboard) ? parseEngineLink(clipboard) : null;
  return link === null ? null : engineLink(link.host, link.code);
}

export const isOtherComputerCommand = (command: BridgeCommand): command is OtherComputerCommand =>
  command.type.startsWith("otherComputer");

/** One of them, for the page `caller` says is still the app's own; refused on a host without the engine. */
export async function answerOtherComputerCommand<C extends OtherComputerCommand>(
  command: C,
  computers: OtherComputerRuntime | null,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  // Refused, as a value of the command's own kind.
  const refused = () =>
    (command.type === "otherComputerRead"
      ? { kind: "invalid" }
      : command.type === "otherComputerConnect"
        ? { kind: "failed", name: nameOf(command.text) }
        : command.type === "otherComputerPhoneCode" || command.type === "otherComputerForget"
          ? { kind: "failed" }
          : undefined) as Answer;
  try {
    if (computers === null || !caller()) return refused();
    switch (command.type) {
      case "otherComputerRead":
        return computers.read(command.text) as Answer;
      case "otherComputerConnect":
        return (await computers.connect(command.text)) as Answer;
      case "otherComputerUse":
        return (await computers.use(command.computer)) as Answer;
      case "otherComputerForget":
        await computers.forget();
        return { kind: "removed" } as Answer;
      default:
        return (await computers.phoneCode(command.retry === true)) as Answer;
    }
  } catch {
    // Nothing of the error: its words may be the engine's.
    return refused();
  }
}
