// The engine notifies this phone while the app is closed (docs/design/push.md, 4.1). The system's
// dialog shows the first time the person sends a message, never at launch or pairing, with nothing
// of the app's own before it. iOS asks only once, so after a No nothing asks again. Once allowed,
// the phone registers with the sender and gives the engine the address it answers, on every
// connection. Once refused or turned off, it clears it. Settings shows what iOS says (4.2), read
// again each time the app comes to the foreground. In a build with briefs, "Show what bots say",
// kept on this phone and off until turned on, gives the engine this install's key with the
// address, and the names the extension titles a notification with (option B). The kinds and bots
// switched off, and quiet hours, are kept on this phone and sent with the address; a set replaces
// what the engine kept, so each one sends them all. Quiet hours go in the phone's time zone, again
// when the app comes back in another, so a person who travels keeps their nights. The kinds and
// quiet hours go only to an engine whose welcome says `pushKinds`: an older one refuses the whole
// set for a key it doesn't know, and the phone would get nothing. A set the engine answers no to
// goes again until one is taken, so a switch says what the engine does. The address and the key are
// the phone's, whichever computer a screen is on: every computer it is paired with gets the same
// address, and hears "Show what bots say".

import { createStore, QUIET_HOURS_DEFAULT, type QuietHours, type Store } from "@clawtrate/core";
import { EngineRefusal, type EngineClient } from "@clawtrate/engine-client";
import { viewerZone } from "../../../packages/ui/src/routines/schedule.ts";
import type { Permission, PushHost } from "./host/push.ts";
import type { ReadsStore } from "./reads.ts";

const SHOW_WORDS = "clawtrate.push.words";
const CHOICES = "clawtrate.push.choices";

/** How long a set the engine answered no to waits before it goes again: twice as long each time. */
export const PUSH_RETRY_MS = 5_000;
const PUSH_RETRY_MAX_MS = 5 * 60_000;

/** The engine's kinds of notification (`PushKind`). */
export type PushKind = "finished" | "question" | "approval" | "failed" | "routine";

/** What this phone switched off: every kind and every bot is on, and quiet hours off, until then. */
export type PushChoices = {
  offKinds: readonly PushKind[];
  off: readonly string[];
  quiet: QuietHours;
};

const NONE_OFF: PushChoices = { offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT };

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
  /** This engine was removed: its bots' names go from the extension, and none are written again. */
  forget(engineId: string): void;
  /** "Show what bots say": null in a build without briefs. */
  showWords: { on: Store<boolean>; set(on: boolean): void } | null;
  choices: Store<PushChoices>;
  setKind(kind: PushKind, on: boolean): void;
  setBot(botId: string, on: boolean): void;
  setQuiet(quiet: QuietHours): void;
};

const keptChoices = (json: string | null): PushChoices => {
  try {
    const { offKinds, off, quiet = QUIET_HOURS_DEFAULT } = JSON.parse(json ?? "") as PushChoices;
    return Array.isArray(offKinds) && Array.isArray(off) ? { offKinds, off, quiet } : NONE_OFF;
  } catch {
    return NONE_OFF;
  }
};

const turned = <T>(list: readonly T[], item: T, on: boolean) =>
  on ? list.filter((each) => each !== item) : list.includes(item) ? list : [...list, item];

// The sender keeps one address for this phone, and a registration replaces the last one, so every
// computer is given the one address (#5925). The extension has one key, so "Show what bots say" is
// one switch for every computer; `forgot` is that key going, which a computer waits for.
const phones = new WeakMap<
  PushHost,
  { address: Promise<string> | null; words: Store<boolean>; forgot: Promise<void> }
>();

export function createPush(
  host: PushHost,
  engine: Pick<EngineClient, "call" | "store" | "onShell">,
  kept: Pick<ReadsStore, "get" | "set">,
  engineId?: string,
): Push {
  const { sender, system, briefs } = host;
  const choicesKey = engineId ? `${CHOICES}.${engineId}` : CHOICES;
  const phone = phones.get(host) ?? {
    address: null,
    words: createStore(briefs !== null && kept.get(SHOW_WORDS) === "on"),
    forgot: Promise.resolve(),
  };
  phones.set(host, phone);
  const { words } = phone;
  // shortcut: registers once per launch and keeps the address in memory; keep it across launches
  // once the sender replaces a known address's token (design 2.3).
  const register = async () => {
    const registration = await system.registration();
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
    (phone.address ??= register().catch((error: unknown) => {
      phone.address = null;
      throw error;
    }));
  const permission = createStore<Permission | null>(null);
  const choices = createStore(keptChoices(kept.get(choicesKey)));
  // The zone quiet hours last went in, or null when none went.
  let zoneSent: string | null = null;
  const tell = async (answer: Permission) => {
    if (answer === "granted") {
      const registered = await addressNow();
      const key = briefs && words.get() ? await briefs.key() : null;
      const { offKinds, off, quiet } = choices.get();
      const kinds = engine.store.get().connection.pushKinds;
      // Turned off while registering: the clear that followed stands, and so does the address
      // without its key.
      if (permission.get() === "granted") {
        zoneSent = quiet.on && kinds ? viewerZone() : null;
        await engine.call("device.push.set", {
          address: registered,
          ...(key && words.get() && { key }),
          ...(offKinds.length > 0 && kinds && { offKinds }),
          ...(off.length > 0 && { off }),
          ...(zoneSent && { quiet: { ...quiet, timeZone: zoneSent } }),
        });
        // Written once an engine took the key: a computer let go of takes nothing.
        writeNames();
      }
    }
    if (answer === "denied") await engine.call("device.push.clear", {});
  };
  // Nothing here is shown. What never reached the engine goes with the next connection; what it
  // answered no to goes again here, unless a newer one went meanwhile.
  const quietly = (work: Promise<unknown>) => void work.catch(() => {});
  let retry: ReturnType<typeof setTimeout> | undefined;
  let tells = 0;
  const told = (answer: Permission, wait = PUSH_RETRY_MS): Promise<void> => {
    clearTimeout(retry);
    const mine = ++tells;
    return tell(answer).catch((error: unknown) => {
      if (mine === tells && error instanceof EngineRefusal) {
        const next = Math.min(wait * 2, PUSH_RETRY_MAX_MS);
        retry = setTimeout(() => quietly(told(permission.get() ?? answer, next)), wait);
      }
      throw error;
    });
  };
  // The bots and engine last written, so a state change that leaves them as they were writes nothing.
  let named: [unknown, unknown] = [null, null];
  let forgotten = false;
  const writeNames = () => {
    const { connection, bots } = engine.store.get();
    const engineId = connection.gatewayId;
    if (forgotten || !briefs || !words.get() || !engineId) return;
    if (named[0] === bots && named[1] === engineId) return;
    named = [bots, engineId];
    const names = Object.fromEntries(bots.map(({ id, name }) => [id, name]));
    // A failure is tried again at the next change.
    void briefs
      .names(engineId, JSON.stringify({ engineId, names }))
      .catch(() => (named = [null, null]));
  };
  engine.store.subscribe(writeNames);
  writeNames();
  const keep = (next: PushChoices) => {
    choices.set(next);
    kept.set(choicesKey, JSON.stringify(next));
  };
  const choose = (next: PushChoices) => {
    keep(next);
    if (permission.get() === "granted") quietly(told("granted"));
  };
  // Off: the key goes first, so a brief already on its way shows the fixed words. One the phone
  // couldn't let go of goes from the engine all the same.
  words.subscribe(() => {
    named = [null, null];
    quietly(
      phone.forgot
        .catch(() => {})
        .then(() => (permission.get() === "granted" ? told("granted") : writeNames())),
    );
  });
  // A shell lists every bot the engine has: a bot switched off and since deleted is let go.
  engine.onShell(() => {
    const { off } = choices.get();
    const bots = new Set(engine.store.get().bots.map(({ id }) => id));
    const left = off.filter((id) => bots.has(id));
    if (left.length < off.length) keep({ ...choices.get(), off: left });
  });
  const read = (answer: Permission) => (permission.set(answer), answer);
  const now = () => system.permission().then(read);
  const ask = () => system.ask().then(read).then(told);
  // The first send of a launch looks; two sends in a row ask once.
  let looked: Promise<unknown> | null = null;
  quietly(now());
  return {
    permission,
    choices,
    setKind: (kind, on) =>
      choose({ ...choices.get(), offKinds: turned(choices.get().offKinds, kind, on) }),
    setBot: (botId, on) => choose({ ...choices.get(), off: turned(choices.get().off, botId, on) }),
    setQuiet: (quiet) => choose({ ...choices.get(), quiet }),
    forget: (engineId) => {
      forgotten = true;
      if (briefs) quietly(briefs.forgetNames(engineId));
    },
    showWords: briefs && {
      on: words,
      set: (on) => {
        kept.set(SHOW_WORDS, on ? "on" : "");
        phone.forgot = on ? Promise.resolve() : briefs.forget();
        words.set(on);
      },
    },
    connected: () => quietly(now().then(told)),
    sent: () =>
      quietly((looked ??= now().then((answer) => (answer === "undetermined" ? ask() : undefined)))),
    foreground: (open) => {
      const before = permission.get();
      const moved = zoneSent !== null && zoneSent !== viewerZone();
      quietly(
        now().then((answer) =>
          open && before !== null && (answer !== before || moved) ? told(answer) : undefined,
        ),
      );
    },
    ask: () => quietly(ask()),
  };
}
