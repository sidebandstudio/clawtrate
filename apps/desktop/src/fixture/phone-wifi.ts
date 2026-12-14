// A phone on the same Wi-Fi in the fixture (`?wifi=`): the host is the desktop app on this Mac's
// engine, its owner. `wifi` names where the Wi-Fi starts and what Turn on ends in: `off` (the
// default) and a code; `on`, already on, its code at once and the Sharing card; `port-taken`,
// `no-network` or `failed`, Turn on refused that way; `joined`, a code, then the phone that joined
// with it; `expiring`, a code that expires as it is shown; `remove-fails`, as `joined` with its
// Remove refused; `sharing-off-fails`, on, with Turn off sharing refused; `not-listening`, on and
// not listening because another program holds its port. Every address, code and pin here is made
// up for pictures.

import type { BridgeCommand, ClawtrateState, PhoneWifiCode } from "@clawtrate/core";

/** A private address built from its parts, as the address check asks. */
const ADDRESS = [192, 168, 1, 20].join(".");
const PIN = "PICTURESONLY".padEnd(42, "x") + "A";
const PICTURE_LINK = `clawtrate://pair?host=${ADDRESS}%3A4791&code=PICTURESONLYABCDEFGH&pin=${PIN}`;
export const WIFI_CODE_ID = "code-pictures";
export const JOINED_PHONE = { deviceId: "device-iphone", name: "iPhone" };

/** The state on this Mac's own engine, as its owner, with the Wi-Fi on or off. */
export function onThisMac(state: ClawtrateState, wifi: string): ClawtrateState {
  const on = wifi === "on" || wifi === "sharing-off-fails";
  const lan =
    wifi === "not-listening"
      ? { on: true, listening: false, reason: "port-taken" as const, port: 4791 }
      : { on, listening: on };
  return {
    ...state,
    connection: {
      ...state.connection,
      engine: true,
      computer: "this Mac",
      gatewayName: "homelab",
      scopes: [...new Set([...state.connection.scopes, "owner", "manage"])],
      lan,
    },
  };
}

/** The answer to a Wi-Fi command, or undefined for any other command. */
export function phoneWifiAnswer(
  command: BridgeCommand,
  wifi: string,
  state: () => ClawtrateState,
  set: (next: ClawtrateState) => void,
  later: (ms: number, run: () => void) => void,
): { value: Promise<unknown> } | undefined {
  const answered = (value: unknown, after?: () => void) => ({
    value: new Promise((resolve) =>
      later(0, () => {
        resolve(value);
        after?.();
      }),
    ),
  });
  switch (command.type) {
    case "phoneWifiCode": {
      const refused: Record<string, PhoneWifiCode> = {
        "port-taken": { kind: "port-taken", port: 4791 },
        "no-network": { kind: "no-network" },
        failed: { kind: "failed" },
      };
      const answer: PhoneWifiCode = refused[wifi] ?? {
        kind: "made",
        link: PICTURE_LINK,
        expiresAtMs: Date.now() + (wifi === "expiring" ? 1 : 5 * 60_000),
        codeId: WIFI_CODE_ID,
      };
      return answered(answer, () => {
        if (answer.kind !== "made") return;
        const now = state();
        const connection = { ...now.connection, lan: { on: true, listening: true } };
        set({ ...now, connection });
        // The phone joins a moment after its code is shown, as the engine's notice says it.
        if (wifi === "joined" || wifi === "remove-fails")
          later(50, () =>
            set({
              ...state(),
              connection: {
                ...state().connection,
                joined: { codeId: WIFI_CODE_ID, ...JOINED_PHONE },
              },
            }),
          );
      });
    }
    case "phoneWifiOn":
      // The port stays taken: the shell still says why.
      return answered(
        wifi === "not-listening" ? { kind: "port-taken", port: 4791 } : { kind: "on" },
      );
    case "phoneAddressCode": {
      const host = new URL(command.address.trim()).host;
      return answered({
        kind: "made",
        link: `clawtrate://pair?host=${host}&code=PICTURESONLYABCDEFGH`,
        expiresAtMs: Date.now() + 5 * 60_000,
        codeId: WIFI_CODE_ID,
      });
    }
    case "phoneRemove":
      return answered({ kind: wifi === "remove-fails" ? "failed" : "removed" });
    case "sharingOff":
      if (wifi === "sharing-off-fails") return answered({ kind: "failed" });
      return answered({ kind: "off" }, () => {
        const now = state();
        set({ ...now, connection: { ...now.connection, lan: { on: false, listening: false } } });
      });
    default:
      return undefined;
  }
}
