// Connect a phone's three commands on the desktop host (F-506; docs/design/setup.md §12): make a
// code, read what became of it, remove the device it let in. A setup code is a credential, so
// these are answered here and not by the bridge session: only for the app's own page while it is
// still there (`caller`, checked again by the client at the moment each request leaves), and
// always as a value with a kind. Nothing is thrown out of the IPC handler, which the framework
// would log and hand back as text: no words of the gateway's or the engine's leave this function.

import type {
  BridgeCommand,
  BridgeResultFor,
  ClawtrateClient,
  PhoneCodeAnswer,
  PhoneStamp,
} from "@clawtrate/core";

export type PhoneCommand = Extract<
  BridgeCommand,
  { type: "makePhoneCode" | "readPhoneCodeUse" | "removePhoneCodeDevice" }
>;

export const isPhoneCommand = (command: BridgeCommand): command is PhoneCommand =>
  command.type === "makePhoneCode" ||
  command.type === "readPhoneCodeUse" ||
  command.type === "removePhoneCodeDevice";

/** What the three need of the host: its client, and its controller with its own dialog. */
export type PhoneCommandHost = {
  client: Pick<ClawtrateClient, "readPhoneCodeUse" | "removePhoneCodeDevice">;
  setup: { phoneCode(stamp: PhoneStamp, caller: () => boolean): Promise<PhoneCodeAnswer> };
};

/**
 * One of the three, for the page `caller` says is still the app's own: `elsewhere` when it isn't
 * when the command arrives, and whatever else goes wrong a kind (`failed`). Never rejects.
 */
export async function answerPhoneCommand<C extends PhoneCommand>(
  command: C,
  host: PhoneCommandHost,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  try {
    if (!caller()) return { kind: "elsewhere" } as Answer;
    switch (command.type) {
      case "makePhoneCode":
        return (await host.setup.phoneCode(command.stamp, caller)) as Answer;
      case "readPhoneCodeUse":
        return (await host.client.readPhoneCodeUse(
          command.setupId,
          command.stamp,
          caller,
        )) as Answer;
      case "removePhoneCodeDevice":
        return (await host.client.removePhoneCodeDevice(
          command.setupId,
          command.deviceId,
          command.stamp,
          caller,
        )) as Answer;
    }
  } catch {
    // Nothing of the error: its words may be the gateway's.
  }
  return { kind: "failed" } as Answer;
}
