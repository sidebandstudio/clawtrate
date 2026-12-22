// Bots on another computer in the fixture (`?other=`): the host is the desktop app on its engine and
// answers the sheet and the cards. `other` names what Connect ends in: `connected` (the default),
// `expired`, `used` or `unreachable`. Every address and code here is made up for pictures.

import type {
  BridgeCommand,
  ClawtrateState,
  OtherComputerAnswer,
  OtherComputerPhoneCode,
  OtherComputerRead,
} from "@clawtrate/core";
import { withEngineTier } from "./engine-connection.ts";

/** The other computer the pictures show. */
export const OTHER_HOST = "studio.example.net";
export const OTHER_NAME = "studio";
const PICTURE_LINK = `clawtrate://pair?host=${OTHER_HOST}&code=PICTURESONLYABCDEFGH`;

/** The state with the app on the other computer's bots, or back on this computer's. */
export function onOtherComputer(state: ClawtrateState, current: boolean): ClawtrateState {
  const here = state.connection.otherComputer?.here ?? state.connection.computer ?? "this Mac";
  return {
    ...state,
    connection: {
      ...withEngineTier(state.connection, current ? "manage" : "owner"),
      computer: current ? OTHER_NAME : here,
      otherComputer: { name: OTHER_NAME, host: OTHER_HOST, current, here },
    },
  };
}

/** The answer to an other-computer command, or undefined for any other command. */
export function otherComputerAnswer(
  command: BridgeCommand,
  other: string,
  state: () => ClawtrateState,
  set: (next: ClawtrateState) => void,
): { value: unknown } | undefined {
  switch (command.type) {
    case "otherComputerRead": {
      const host = /^clawtrate:\/\/pair\?host=([^&]+)&code=[A-Z2-7]{20}$/.exec(command.text)?.[1];
      const read: OtherComputerRead = host
        ? { kind: "read", host: decodeURIComponent(host), here: false }
        : { kind: command.text.startsWith("clawtrate://enroll?") ? "newer" : "invalid" };
      return { value: read };
    }
    case "otherComputerConnect": {
      const answer: OtherComputerAnswer =
        other === "expired" || other === "used"
          ? { kind: other }
          : other === "unreachable"
            ? { kind: "unreachable", name: OTHER_NAME }
            : { kind: "connected" };
      if (answer.kind === "connected") set(onOtherComputer(state(), true));
      return { value: answer };
    }
    case "otherComputerUse":
      set(onOtherComputer(state(), command.computer === "other"));
      return { value: undefined };
    case "otherComputerForget": {
      const { otherComputer, ...connection } = state().connection;
      set({
        ...state(),
        connection: { ...connection, computer: otherComputer?.here ?? "this Mac" },
      });
      return { value: { state: "removed" } };
    }
    case "otherComputerPhoneCode": {
      const made: OtherComputerPhoneCode = {
        kind: "made",
        link: PICTURE_LINK,
        expiresAtMs: Date.now() + 5 * 60_000,
      };
      return { value: made };
    }
    default:
      return undefined;
  }
}
