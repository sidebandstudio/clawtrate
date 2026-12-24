// Bots on another computer in the fixture (`?other=`): the host is the desktop app on its engine and
// answers the sheet and the cards. `other` names what Connect ends in: `connected` (the default),
// `expired`, `used`, `unreachable` or `not-reached`; `lan-away` and `lan-held-back`, a computer on the
// same Wi-Fi that didn't answer, or that macOS holds the app back from; `waiting`, a wait for a yes
// until Cancel, or how one ended: `not-let-in-declined`, `-expired` or `-closed`. Every address and
// code here is made up for pictures.

import type {
  BridgeCommand,
  ClawtrateState,
  JoinWait,
  OtherComputerAnswer,
  OtherComputerPhoneCode,
  OtherComputerRead,
} from "@clawtrate/core";
import { withEngineTier } from "./engine-connection.ts";

/** The other computer the pictures show. */
export const OTHER_HOST = "studio.example.net";
export const OTHER_NAME = "studio";
const PICTURE_LINK = `clawtrate://pair?host=${OTHER_HOST}&code=PICTURESONLYABCDEFGH`;

/** A wait for a yes, as an engine with its administrator's command says it. */
export const PICTURE_WAIT: JoinWait = {
  expiresAt: 0,
  command: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
};
/** The same over SSH, or on this Mac itself. */
export const PICTURE_WAIT_HERE: JoinWait = { ...PICTURE_WAIT, way: "here" };
/** Ends the wait for a yes under way (`waiting`). */
let cancel: (() => void) | null = null;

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
      const [, host, pin, key] =
        /^clawtrate:\/\/pair\?host=([^&]+)&code=[A-Z2-7]{20}(&pin=[^&]+)?(&key=.+)?$/.exec(
          command.text,
        ) ?? [];
      const read: OtherComputerRead = host
        ? {
            kind: "read",
            host: decodeURIComponent(host),
            here: false,
            ...(pin ? { lan: true, asks: true } : key && { there: true }),
          }
        : { kind: command.text.startsWith("clawtrate://enroll?") ? "newer" : "invalid" };
      return { value: read };
    }
    case "otherComputerConnect": {
      const { by } = command;
      const setup = (join?: JoinWait) => {
        const { machine, ...connection } = state().connection;
        const { setup: _, ...kept } = machine ?? { kept: null, run: null };
        const next = { ...kept, ...(join && { setup: { ...(by && { by }), join } }) };
        set({ ...state(), connection: { ...connection, machine: next } });
      };
      if (other === "waiting" || other === "waiting-own-address") {
        setup({ ...PICTURE_WAIT, ...(other !== "waiting" && { way: "own-address" }) });
        const cancelled: Promise<OtherComputerAnswer> = new Promise((resolve) => {
          cancel = () => (setup(), resolve({ kind: "cancelled" }));
        });
        return { value: cancelled };
      }
      const ended = (["declined", "expired", "closed", "nobody"] as const).find(
        (each) => other === `not-let-in-${each}`,
      );
      const answer: OtherComputerAnswer = ended
        ? { kind: "not-let-in", ended }
        : other === "expired" || other === "used" || other === "not-reached"
          ? { kind: other }
          : other === "unreachable"
            ? { kind: "unreachable", name: OTHER_NAME }
            : other === "lan-away" || other === "lan-held-back"
              ? {
                  kind: "unreachable",
                  name: OTHER_NAME,
                  lan: true,
                  ...(other === "lan-held-back" && { heldBack: true }),
                }
              : { kind: "connected" };
      if (answer.kind === "connected") set(onOtherComputer(state(), true));
      return { value: answer };
    }
    case "otherComputerCancel": {
      const waits = state().connection.machine?.setup?.join !== undefined;
      cancel?.();
      cancel = null;
      return { value: waits };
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
