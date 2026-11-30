// A pasted setup code's three commands on the desktop host (F-508; docs/design/setup.md §13): read
// the code, connect with it, cancel. A setup code is a credential, so these are answered here and
// not by the bridge session: only for the app's own page while it is still there (`caller`, checked
// when a command arrives, by the client with no wait before each socket, the frame that carries the
// code and each write of the connect's pairing, and again before the answer goes back), and always
// as a value with a kind. Nothing is thrown out of the IPC
// handler, which the framework would log and hand back as text: no words of the gateway's or the
// engine's leave this function.

import type {
  BridgeCommand,
  BridgeResultFor,
  SetupCodeAnswer,
  SetupCodeRead,
} from "@clawtrate/core";

export type SetupCodeCommand = Extract<
  BridgeCommand,
  { type: "setupReadCode" | "setupConnectCode" | "setupCancelCode" }
>;

export const isSetupCodeCommand = (command: BridgeCommand): command is SetupCodeCommand =>
  command.type === "setupReadCode" ||
  command.type === "setupConnectCode" ||
  command.type === "setupCancelCode";

/** What the three need of the host: its controller, which holds the code. */
export type SetupCodeHost = {
  readCode(text: string, caller: () => boolean): Promise<SetupCodeRead>;
  connectCode(readId: string, caller: () => boolean): Promise<SetupCodeAnswer>;
  cancelCode(): Promise<SetupCodeAnswer>;
};

/**
 * One of the three, for the page `caller` says is still the app's own: `elsewhere` when it isn't
 * when the command arrives, `gone` when it went before the answer (a read's code is then dropped
 * at once), and whatever else goes wrong a kind (`failed`). Never rejects.
 */
export async function answerSetupCodeCommand<C extends SetupCodeCommand>(
  command: C,
  setup: SetupCodeHost,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  try {
    if (!caller()) return { kind: "elsewhere" } as Answer;
    let answer: SetupCodeRead | SetupCodeAnswer;
    switch (command.type) {
      case "setupReadCode":
        answer = await setup.readCode(command.text, caller);
        break;
      case "setupConnectCode":
        answer = await setup.connectCode(command.readId, caller);
        break;
      default:
        answer = await setup.cancelCode();
    }
    if (caller()) return answer as Answer;
    // A code read for a page that has gone isn't held for anyone else.
    if (command.type === "setupReadCode") await setup.cancelCode();
    return { kind: "gone" } as Answer;
  } catch {
    // Nothing of the error: its words may be the gateway's.
  }
  return { kind: "failed" } as Answer;
}
