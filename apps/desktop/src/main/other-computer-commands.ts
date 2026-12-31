// Bots on another computer's commands on the desktop host. A setup link is a credential, so these
// are answered here and not by a window's session: only for the app's own page while it is still
// there (`caller`), and always as a value. Nothing is thrown out of the IPC handler.

import { readWorkInvitation, type BridgeCommand, type BridgeResultFor } from "@clawtrate/core";
import {
  computerOf,
  engineLink,
  isEngineLink,
  isNewerLink,
  NEWER_LINK,
  parseEngineLink,
} from "@clawtrate/engine-client";
import { isOnItself, pinOn, type OtherComputerRuntime } from "../host/other-computer.ts";

export type OtherComputerCommand = Extract<
  BridgeCommand,
  {
    type:
      | "useBotHome"
      | "retryBotHome"
      | "otherComputerRead"
      | "otherComputerConnect"
      | "otherComputerCancel"
      | "otherComputerUse"
      | "otherComputerForget"
      | "otherComputerSave"
      | "otherComputerRename"
      | "otherComputerPhoneCode"
      | "otherComputerLocalNetwork";
  }
>;

/** The machine a pasted link leads to, by its address; "that machine" for text that isn't one. */
const nameOf = (text: string) => {
  const link = parseEngineLink(text);
  return link === null ? "that machine" : computerOf(link.host);
};

/**
 * What Connect to another computer gets of `text`, the clipboard at Paste or a link the system
 * opened: a setup link, as the host writes it again, and nothing else, so the page never reads
 * anything else the clipboard holds. Of a link for a newer Clawtrate it gets the start alone, which
 * says so.
 */
export function givenSetupLink(text: string): string | null {
  if (isNewerLink(text)) return NEWER_LINK;
  const link = isEngineLink(text) ? parseEngineLink(text) : null;
  // The key goes along where it is what says which computer the link is for, and the pin of a code
  // for the same Wi-Fi, without which nothing is said there.
  return link === null
    ? null
    : engineLink(link.host, link.code, pinOn(link), isOnItself(link) ? link.key : undefined);
}

/** Only an explicit Paste takes a work invitation. OS links still use givenSetupLink alone. */
export function pastedSetupCode(text: string): string | null {
  return readWorkInvitation(text) ? text.trim() : givenSetupLink(text);
}

/**
 * Local Network in System Settings › Privacy & Security. A macOS that doesn't know the page's name
 * opens Privacy & Security, where it is listed.
 */
export const LOCAL_NETWORK_SETTINGS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

export const isOtherComputerCommand = (command: BridgeCommand): command is OtherComputerCommand =>
  command.type.startsWith("otherComputer") ||
  command.type === "useBotHome" ||
  command.type === "retryBotHome";

/** One of them, for the page `caller` says is still the app's own; refused on a host without the engine. */
export async function answerOtherComputerCommand<C extends OtherComputerCommand>(
  command: C,
  computers: OtherComputerRuntime | null,
  caller: () => boolean,
  /** On a Mac: opens an address of System Settings. */
  openSettings?: (url: string) => Promise<void>,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  // Refused, as a value of the command's own kind.
  const refused = () =>
    (command.type === "useBotHome" ||
    command.type === "otherComputerCancel" ||
    command.type === "otherComputerSave"
      ? false
      : command.type === "otherComputerRead"
        ? { kind: "invalid" }
        : command.type === "otherComputerConnect"
          ? { kind: "failed", name: nameOf(command.text) }
          : command.type === "otherComputerPhoneCode"
            ? { kind: "failed" }
            : command.type === "otherComputerForget" || command.type === "otherComputerRename"
              ? { state: "unconfirmed" }
              : undefined) as Answer;
  if (computers === null || !caller()) return refused();
  try {
    switch (command.type) {
      case "useBotHome":
        return computers.useBotHome(command.homeId) as Answer;
      case "retryBotHome":
        return (await computers.retryBotHome(command.homeId)) as Answer;
      case "otherComputerRead":
        return computers.read(command.text) as Answer;
      case "otherComputerConnect":
        return (await computers.connect(command.text, command.by, command.homeId)) as Answer;
      case "otherComputerCancel":
        return (await computers.setup.cancel()) as Answer;
      case "otherComputerUse":
        return (await computers.use(command.computer)) as Answer;
      case "otherComputerForget":
        return (await computers.forget(command.homeId)) as Answer;
      case "otherComputerSave":
        return (await computers.savePairing(command.homeId)) as Answer;
      case "otherComputerRename":
        return (await computers.rename(command.homeId, command.name)) as Answer;
      case "otherComputerLocalNetwork":
        return (await openSettings?.(LOCAL_NETWORK_SETTINGS)) as Answer;
      default:
        return (await computers.phoneCode(command.retry === true)) as Answer;
    }
  } catch {
    // Nothing of the error: its words may be the engine's.
    return refused();
  }
}
