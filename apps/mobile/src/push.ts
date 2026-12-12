// The engine notifies this phone while the app is closed (docs/design/push.md, 4.1). The system's
// dialog shows the first time the person sends a message, never at launch or pairing, with nothing
// of the app's own before it. iOS asks only once, so after a No nothing asks again. Once allowed,
// the phone registers with the sender and gives the engine the address it answers, with this
// install's key for the briefs the engine seals, on every connection. Once refused or turned off,
// it clears it. It keeps the engine's bots' names where the notification service extension reads
// them.

import type { EngineClient } from "@clawtrate/engine-client";
import type { Permission, PushHost } from "./host/push.ts";

export type Push = {
  /** The engine let this phone in again: it hears what iOS says now. */
  connected(): void;
  /** A message went: the first one asks. */
  sent(): void;
  /** The engine's bots now: the extension names a notification's bot from them. */
  bots(engineId: string, bots: readonly { id: string; name: string }[]): void;
};

export function createPush(
  { sender, system, share }: PushHost,
  engine: Pick<EngineClient, "call">,
): Push {
  // shortcut: registers once per launch and keeps the address in memory; keep it across launches
  // once the sender replaces a known address's token (design 2.3).
  let address: Promise<string> | null = null;
  const register = async () => {
    const registration = await system.registration();
    if (registration === null) throw new Error("No APNs environment to register for.");
    const response = await fetch(`${sender.replace(/\/$/, "")}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(registration),
    });
    if (!response.ok) throw new Error(`The sender answered ${response.status}.`);
    const { address } = (await response.json()) as { address?: unknown };
    if (typeof address !== "string" || address === "")
      throw new Error("The sender sent no address.");
    return address;
  };
  const addressNow = () =>
    (address ??= register().catch((error: unknown) => {
      address = null;
      throw error;
    }));
  const tell = async (permission: Permission) => {
    if (permission === "granted")
      await engine.call("device.push.set", { address: await addressNow(), key: await share.key() });
    if (permission === "denied") await engine.call("device.push.clear", {});
  };
  // Nothing here is shown: a failure is tried again on the next connection.
  const quietly = (work: Promise<unknown>) => void work.catch(() => {});
  // The first send of a launch looks; two sends in a row ask once.
  let looked: Promise<unknown> | null = null;
  let named = "";
  return {
    bots(engineId, bots) {
      const names = Object.fromEntries(bots.map(({ id, name }) => [id, name]));
      const now = JSON.stringify([engineId, names]);
      if (now === named) return;
      named = now;
      quietly(
        share.setNames(engineId, names).catch((error: unknown) => {
          named = "";
          throw error;
        }),
      );
    },
    connected: () => quietly(system.permission().then(tell)),
    sent: () =>
      quietly(
        (looked ??= system
          .permission()
          .then((now) => (now === "undetermined" ? system.ask().then(tell) : undefined))),
      ),
  };
}
