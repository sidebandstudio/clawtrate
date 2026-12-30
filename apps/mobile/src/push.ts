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
// address, and hears "Show what bots say". The phone keeps the address and gives it back at each
// launch, so the sender keeps it, and a computer it can't reach then still holds a live one. A
// computer removed without hearing it would keep sending to it, so the phone then moves to a new
// address, which the computers left are given. The Keychain refuses the address while the phone is
// locked: nothing registers then, and the app coming to the front tries again. An engine whose
// welcome says `pushBotCode` is asked to name the bot by a code only this phone can match (#6376),
// so the names go under each bot's code from this key, and under its id for an older engine.

import {
  createStore,
  inQuietHours,
  QUIET_HOURS_DEFAULT,
  stillOff,
  type OffForAWhile,
  type QuietHours,
  type Store,
} from "@clawtrate/core";
import { EngineRefusal, type EngineClient } from "@clawtrate/engine-client";
import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from "expo-crypto";
import { viewerZone } from "../../../packages/ui/src/routines/schedule.ts";
import type { Permission, PushHost, Tap } from "./host/push.ts";
import type { ReadsStore } from "./reads.ts";

const SHOW_WORDS = "clawtrate.push.words";
const CHOICES = "clawtrate.push.choices";
const DEVICE = "clawtrate.push.device";
const WAITING = "clawtrate.push.waiting";
const ADDRESS = "clawtrate.push.address";

/** How long a set the engine answered no to waits before it goes again: twice as long each time. */
export const PUSH_RETRY_MS = 5_000;
const PUSH_RETRY_MAX_MS = 5 * 60_000;

/** The engine's kinds of notification (`PushKind`). */
export type PushKind = "finished" | "question" | "approval" | "failed" | "routine";

/** What this phone switched off: every kind and every bot is on, and quiet hours off, until then. */
export type PushChoices = {
  offKinds: readonly PushKind[];
  off: readonly string[];
  bots?: OffForAWhile["bots"];
  quiet: QuietHours;
};

const NONE_OFF: PushChoices = { offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT };

/** The bot's code in a notification, as the engine's `botCodeOf` makes it from the key's `auth`. */
const botCodeOf = async (auth: string, engineId: string, botId: string) =>
  (
    await digestStringAsync(
      CryptoDigestAlgorithm.SHA256,
      ["clawtrate-bot-code-1", auth, engineId, botId].join(":"),
      { encoding: CryptoEncoding.BASE64 },
    )
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    // Base64url: the padding falls past the 22 characters kept.
    .slice(0, 22);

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
  device: Store<boolean | number>;
  waiting: Store<boolean>;
  setDevice(on: boolean | number): void;
  setBot(botId: string, on: boolean | number): void;
  allowsApprovalNote(notice: Tap): Promise<boolean>;
  setQuiet(quiet: QuietHours): void;
  /** This computer was removed without hearing it: the phone moves to a new address. */
  renew(): void;
};

const keptChoices = (json: string | null): PushChoices => {
  try {
    const {
      offKinds,
      off,
      bots,
      quiet = QUIET_HOURS_DEFAULT,
    } = JSON.parse(json ?? "") as PushChoices;
    if (!Array.isArray(offKinds) || !Array.isArray(off)) return NONE_OFF;
    const active = bots?.filter(
      (bot) =>
        typeof bot?.id === "string" &&
        Number.isSafeInteger(bot.until) &&
        stillOff(bot.until, Date.now()),
    );
    return { offKinds, off, quiet, ...(active?.length && { bots: active }) };
  } catch {
    return NONE_OFF;
  }
};

const turned = <T>(list: readonly T[], item: T, on: boolean) =>
  on ? list.filter((each) => each !== item) : list.includes(item) ? list : [...list, item];

// The sender keeps one address for this phone, and a registration replaces the last one, so every
// computer is given the one address (#5925). The extension has one key, so "Show what bots say" is
// one switch for every computer; `forgot` is that key going, which a computer waits for.
// `moved` is the address the phone moved to once a computer was removed without hearing it.
const phones = new WeakMap<
  PushHost,
  {
    address: Promise<string> | null;
    words: Store<boolean>;
    device: Store<boolean | number>;
    forgot: Promise<void>;
    moved: Store<string | null>;
  }
>();

export function createPush(
  host: PushHost,
  engine: Pick<EngineClient, "call" | "store" | "onShell">,
  kept: Pick<ReadsStore, "get" | "set">,
  engineId?: string,
): Push {
  const { sender, system, briefs, keychain } = host;
  const choicesKey = engineId ? `${CHOICES}.${engineId}` : CHOICES;
  const saved = kept.get(DEVICE);
  const phone = phones.get(host) ?? {
    address: null,
    device: createStore<boolean | number>(
      saved === "off" ? false : stillOff(Number(saved), Date.now()) ? Number(saved) : true,
    ),
    words: createStore(briefs !== null && kept.get(SHOW_WORDS) === "on"),
    forgot: Promise.resolve(),
    moved: createStore<string | null>(null),
  };
  phones.set(host, phone);
  const { words, device } = phone;
  // Once a launch. Given the address it kept, the sender keeps it with this launch's token; one it
  // doesn't know gets a new one.
  const register = async () => {
    const registration = await system.registration();
    const held = await keychain.get(ADDRESS);
    const response = await fetch(`${sender.replace(/\/$/, "")}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...registration, ...(held !== null && { address: held }) }),
    });
    if (!response.ok) throw new Error(`The sender answered ${response.status}.`);
    const { address } = (await response.json()) as { address?: unknown };
    if (typeof address !== "string" || address === "")
      throw new Error("The sender sent no address.");
    // The sender already moved to it, so the computers are given it even if the Keychain refused.
    if (address !== held) await keychain.set(ADDRESS, address).catch(() => {});
    return address;
  };
  const addressNow = () =>
    (phone.address ??= register().catch((error: unknown) => {
      phone.address = null;
      throw error;
    }));
  const permission = createStore<Permission | null>(null);
  const waitingKey = `${WAITING}.${engineId ?? ""}`;
  const waiting = createStore(typeof device.get() === "number" && kept.get(waitingKey) === "on");
  waiting.subscribe(() => kept.set(waitingKey, waiting.get() ? "on" : ""));
  const choices = createStore(keptChoices(kept.get(choicesKey)));
  // What this computer last took of the pause (`device`).
  let taken = waiting.get() ? null : device.get();
  // The zone quiet hours last went in, or null when none went.
  let zoneSent: string | null = null;
  const tell = async (answer: Permission) => {
    if (answer === "denied" || device.get() === false) {
      await engine.call("device.push.clear", {});
      return;
    }
    if (answer === "granted") {
      const registered = await addressNow();
      const key = briefs && words.get() ? await briefs.key() : null;
      const { offKinds, off, quiet, bots = [] } = choices.get();
      const on = device.get();
      const now = Date.now();
      const end = typeof on === "number" && stillOff(on, now) ? on : null;
      const active = bots.filter(({ until }) => stillOff(until, now));
      const { pushKinds: kinds, pushOffUntil, pushBotCode } = engine.store.get().connection;
      // Turned off while registering: the clear that followed stands, and so does the address
      // without its key.
      if (permission.get() === "granted" && on !== false) {
        zoneSent = quiet.on && kinds ? viewerZone() : null;
        await engine.call("device.push.set", {
          address: registered,
          ...(key && words.get() && { key }),
          ...(offKinds.length > 0 && kinds && { offKinds }),
          ...(off.length > 0 && { off }),
          ...(pushOffUntil &&
            (end !== null || active.length > 0) && { offUntil: { device: end, bots: active } }),
          ...(zoneSent && { quiet: { ...quiet, timeZone: zoneSent } }),
          ...(pushBotCode && { botCode: true }),
        });
        if (pushOffUntil) taken = on;
        if (pushOffUntil && on === device.get()) {
          waiting.set(false);
          kept.set(waitingKey, "");
        }
        // Written once an engine took the key: a computer let go of takes nothing.
        writeNames();
      }
    }
  };
  // Nothing here is shown. What never reached the engine goes with the next connection; what it
  // answered no to goes again here, unless a newer one went meanwhile.
  const quietly = (work: Promise<unknown>) => void work.catch(() => {});
  let retry: ReturnType<typeof setTimeout> | undefined;
  let tells = 0;
  // The last tell failed, so the app coming to the front tells again.
  let missed = false;
  const told = (answer: Permission, wait = PUSH_RETRY_MS): Promise<void> => {
    clearTimeout(retry);
    missed = false;
    const mine = ++tells;
    return tell(answer).catch((error: unknown) => {
      if (mine !== tells) throw error;
      missed = true;
      if (typeof device.get() === "number" && taken !== device.get()) waiting.set(true);
      if (error instanceof EngineRefusal) {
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
    const mine: typeof named = (named = [bots, engineId]);
    void (async () => {
      const { auth } = await briefs.key();
      const names: Record<string, string> = {};
      for (const { id, name } of bots) {
        names[id] = name;
        names[await botCodeOf(auth, engineId, id)] = name;
      }
      // Switched off, or on again with a new key, meanwhile: these codes are the old key's. A
      // computer let go of meanwhile takes nothing.
      if (named === mine && !forgotten)
        await briefs.names(engineId, JSON.stringify({ engineId, names }));
    })()
      // A failure is tried again at the next change.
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
  const stopDevice = device.subscribe(() => {
    const connected = engine.store.get().connection.status === "connected";
    waiting.set(!connected && typeof device.get() === "number");
    // The app may close before this computer answers.
    if (typeof device.get() === "number") kept.set(waitingKey, "on");
    if (connected && permission.get() === "granted") quietly(told("granted"));
  });
  // A computer not connected now is given the new address with its next connection.
  phone.moved.subscribe(() => {
    if (permission.get() === "granted" && engine.store.get().connection.status === "connected")
      quietly(told("granted"));
  });
  // A shell lists every bot the engine has: a bot switched off and since deleted is let go.
  engine.onShell(() => {
    const { off, bots: ends = [] } = choices.get();
    const bots = new Set(engine.store.get().bots.map(({ id }) => id));
    const left = off.filter((id) => bots.has(id));
    const active = ends.filter(({ id, until }) => bots.has(id) && stillOff(until, Date.now()));
    if (left.length < off.length || active.length < ends.length)
      keep({ ...choices.get(), off: left, bots: active });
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
    device,
    waiting,
    setDevice(on) {
      kept.set(DEVICE, typeof on === "number" ? String(on) : on ? "" : "off");
      device.set(on);
    },
    setBot(botId, on) {
      const current = choices.get();
      const bots = (current.bots ?? []).filter(
        ({ id, until }) => id !== botId && stillOff(until, Date.now()),
      );
      if (typeof on === "number") bots.push({ id: botId, until: on });
      choose({ ...current, off: turned(current.off, botId, on !== false), bots });
    },
    async allowsApprovalNote(notice) {
      const now = Date.now();
      const on = device.get();
      const { quiet, offKinds, off, bots = [] } = choices.get();
      if (
        on === false ||
        (typeof on === "number" && stillOff(on, now)) ||
        offKinds.includes("approval") ||
        inQuietHours(quiet, new Date(now))
      )
        return false;
      // The sender can name the bot by a code, even before the task list arrives.
      const muted = [
        ...off,
        ...bots.filter(({ until }) => stillOff(until, now)).map(({ id }) => id),
      ];
      if (!muted.length) return true;
      const { tasksByBot } = engine.store.get();
      if (
        muted.some(
          (id) => id === notice.botId || tasksByBot[id]?.some((task) => task.key === notice.taskId),
        )
      )
        return false;
      if (briefs && words.get()) {
        const { auth } = await briefs.key();
        for (const id of muted)
          if ((await botCodeOf(auth, notice.engineId, id)) === notice.botId) return false;
      }
      return true;
    },
    setQuiet: (quiet) => choose({ ...choices.get(), quiet }),
    forget: (engineId) => {
      forgotten = true;
      stopDevice();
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
          open && before !== null && (answer !== before || moved || missed)
            ? told(answer)
            : undefined,
        ),
      );
    },
    ask: () => quietly(ask()),
    // The kept address goes first, so a registration that fails now still moves at the next one.
    renew: () =>
      quietly(
        keychain.delete(ADDRESS).then(async () => {
          phone.address = null;
          if (permission.get() === "granted") phone.moved.set(await addressNow());
        }),
      ),
  };
}
