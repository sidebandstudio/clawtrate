// The engine notifies this phone while the app is closed (docs/design/push.md, 4.1). The system's
// dialog shows the first time the person sends a message, never at launch or pairing, with nothing
// of the app's own before it. iOS asks only once, so after a No nothing asks again. Once allowed,
// the phone registers with the sender and gives the engine the address it answers, on every
// connection. Once refused or turned off, it clears it. Settings shows what iOS says (4.2), read
// again each time the app comes to the foreground. In a build with briefs, "Show what bots say",
// kept on this phone and off until turned on, gives the engine this install's key with the
// address, and the names the extension titles a notification with (option B).

import { createStore, type Store } from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import type { Permission, PushHost } from "./host/push.ts";
import type { ReadsStore } from "./reads.ts";

const SHOW_WORDS = "clawtrate.push.words";

export type Push = {
  /** The engine let this phone in again: it hears what iOS says now. */
  connected(): void;
  /** A message went: the first one asks. */
  sent(): void;
  /**
   * The app came back: Settings shows what iOS says now. With its socket still `open`, the engine
   * hears a change; else the new connection tells it.
   */
  foreground(open: boolean): void;
  /** "Not asked yet" was pressed: the system's dialog. */
  ask(): void;
  /** What iOS said last; null until it has answered. */
  permission: Store<Permission | null>;
  /** "Show what bots say": null in a build without briefs. */
  showWords: { on: Store<boolean>; set(on: boolean): void } | null;
};

export function createPush(
  { sender, system, briefs }: PushHost,
  engine: Pick<EngineClient, "call" | "store">,
  kept: Pick<ReadsStore, "get" | "set">,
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
  const permission = createStore<Permission | null>(null);
  const words = createStore(briefs !== null && kept.get(SHOW_WORDS) === "on");
  const tell = async (answer: Permission) => {
    if (answer === "granted") {
      const registered = await addressNow();
      const key = briefs && words.get() ? await briefs.key() : null;
      // Turned off while registering: the clear that followed stands, and so does the address
      // without its key.
      if (permission.get() === "granted")
        await engine.call("device.push.set", {
          address: registered,
          ...(key && words.get() && { key }),
        });
    }
    if (answer === "denied") await engine.call("device.push.clear", {});
  };
  // Nothing here is shown: a failure is tried again on the next connection.
  const quietly = (work: Promise<unknown>) => void work.catch(() => {});
  // The bots and engine last written, so a state change that leaves them as they were writes nothing.
  let named: [unknown, unknown] = [null, null];
  const writeNames = () => {
    const { connection, bots } = engine.store.get();
    const engineId = connection.gatewayId;
    if (!briefs || !words.get() || !engineId) return;
    if (named[0] === bots && named[1] === engineId) return;
    named = [bots, engineId];
    const names = Object.fromEntries(bots.map(({ id, name }) => [id, name]));
    // A failure is tried again at the next change.
    void briefs.names(JSON.stringify({ engineId, names })).catch(() => (named = [null, null]));
  };
  engine.store.subscribe(writeNames);
  writeNames();
  const read = (answer: Permission) => (permission.set(answer), answer);
  const now = () => system.permission().then(read);
  const ask = () => system.ask().then(read).then(tell);
  // The first send of a launch looks; two sends in a row ask once.
  let looked: Promise<unknown> | null = null;
  quietly(now());
  return {
    permission,
    showWords: briefs && {
      on: words,
      set: (on) => {
        words.set(on);
        kept.set(SHOW_WORDS, on ? "on" : "");
        named = [null, null];
        // Off: the key goes first, so a brief already on its way shows the fixed words.
        const changed = on ? Promise.resolve(writeNames()) : briefs.forget();
        quietly(changed.then(() => (permission.get() === "granted" ? tell("granted") : undefined)));
      },
    },
    connected: () => quietly(now().then(tell)),
    sent: () =>
      quietly((looked ??= now().then((answer) => (answer === "undetermined" ? ask() : undefined)))),
    foreground: (open) => {
      const before = permission.get();
      quietly(
        now().then((answer) =>
          open && before !== null && answer !== before ? tell(answer) : undefined,
        ),
      );
    },
    ask: () => quietly(ask()),
  };
}
