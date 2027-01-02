// Each paired computer follows its own engine. Only the focused client answers a window's
// commands and supplies its conversation, even when two engines use the same task keys.

import {
  COMPUTERS_BUSY,
  connectionEnded,
  createStore,
  GIVE_UP_MS,
  initialState,
  type BotHome,
  QUIET_RETRY_MS,
  removalLimitWords,
  type BackgroundEngine,
  type BridgePolicy,
  type BridgeSession,
  type ClawtrateState,
  type ConnectionError,
  type JoinWait,
  type MachineResult,
  type MachineWait,
  type OtherComputer,
  type OtherComputerAnswer,
  type OtherComputerPhoneCode,
  type OtherComputerRead,
  type Store,
  WHILE_OPEN,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import {
  computerOf,
  createEngineClient,
  createStartRecovery,
  DEVICE_NAME_INVALID,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  engineLink,
  EngineRefusal,
  keyMissing,
  markMissing,
  engineUrl,
  handedForSave,
  isLoopback,
  isNewerLink,
  savedEngineUrl,
  PAIR_CODE_REFUSED,
  PIN_PATTERN,
  parseEngineLink,
  wayOf,
  type EngineClient,
  type EngineClientOptions,
  type EngineLink,
  type EngineSocket,
  type PairedDevice,
  type StartRecovery,
  workFileForSave,
} from "@clawtrate/engine-client";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { isDeviceName, NO_PHONE_HOST, NO_SUCH_DEVICE } from "@clawtrate/engine/wire";
import { createHash } from "node:crypto";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { cancelledDevices, revokeCancelled } from "./cancelled-devices.ts";
import { asksForLan } from "./held-back.ts";
import { showsKey } from "./key-way.ts";
import { lanSocket, waysIn, type LanWays, type Missed } from "./lan-way.ts";
import { pairingId, savedBot, savedTask } from "./saved-view.ts";
import { windowSession } from "./engine-runtime.ts";
import type { DevicesOn } from "./paired-devices.ts";
import { takenPort } from "./phone-wifi.ts";
import type { EngineHostRuntime } from "./runtime.ts";
import type { RunsHere } from "./same-computer.ts";

/**
 * How many copies of a file that couldn't be opened wait beside it. At this many, nothing is
 * removed: a file that couldn't be opened stays where it is, and saves are kept only while the app
 * runs, as without secure storage.
 */
export const UNOPENED_COPIES = 8;
/** A code lasts five minutes from when its computer made it: one held longer has surely expired. */
export const ENGINE_CODE_MS = 5 * 60_000;
/** How long a pairing waits for the hello to go, and then for the engine's welcome. */
export const JOIN_WAIT_MS = 20_000;
/**
 * How long a join goes on once the engine says it waits for a yes, in place of `JOIN_WAIT_MS`. The
 * engine ends the wait itself after 10 minutes; this is for one whose end never comes. Counted here
 * from its start, never to `expiresAt`: the two computers' clocks may differ.
 */
export const YES_WAIT_MS = 11 * 60_000;
/**
 * How long a launch waits for a list it kept, so the app opens on the computer that was in use.
 * Past it, as while the system asks the person before it opens the list, the app goes on without.
 */
export const LIST_WAIT_MS = 2_000;
/** How many pasted codes the host remembers when it first saw. */
export const SEEN_CODES = 8;
/** How long Forget waits for the other engine, to be let in and to take the revoke. */
export const REVOKE_WAIT_MS = 5_000;

/**
 * What is kept of the other computer: its address, this device's session there, and its name. One
 * whose session there ended is kept with an empty token, not in use, until a new code or a removal.
 */
export type KeptComputer = {
  host: string;
  device: PairedDevice;
  /** The name its engine reported, once it has. */
  name: string | null;
  /** The person's own name for it, shown in place of that one. */
  called?: string;
  current: boolean;
  engineId?: string;
  /** Its engine's key, checked at every connection: from its setup code, or learned (`learnKey`). */
  key?: string;
  /**
   * Its session is for the local network, whose listener alone lets it in: `host` is then the way
   * that last worked. Its `pin` is `key`, shown by the connection itself.
   */
  lan?: LanWays;
  /** Its bot home's id, once a new code took an earlier session's place; else its pairing's. */
  id?: string;
  /** Its session ended because another engine answered at its address (`BotHome.replaced`). */
  replaced?: true;
  /**
   * Its earlier sessions there, by their device ids, each let in until this one ends it: when the
   * two next connect, after a quit too.
   */
  toEnd?: string[];
};

export type Computers = KeptComputer & { others?: KeptComputer[] };

/** Where the kept computer lives between starts. */
export interface ComputerStore {
  cancelled?: ReturnType<typeof cancelledDevices>;
  load(): Promise<Computers | null>;
  /**
   * Whether it is kept as this store keeps anything: false when a store that keeps a file couldn't
   * write it now. With requireSave, a failed write leaves the in-memory list alone too.
   * A store with no secure storage keeps nothing past the run, so it says true.
   */
  save(kept: Computers | null, requireSave?: boolean): Promise<boolean>;
}

const isLanWays = (value: unknown): value is LanWays => {
  const { pin, hosts } = (value ?? {}) as Partial<LanWays>;
  return (
    typeof pin === "string" &&
    PIN_PATTERN.test(pin) &&
    Array.isArray(hosts) &&
    hosts.every((host) => typeof host === "string" && savedEngineUrl(host, false) !== null)
  );
};

const isKept = (value: unknown): value is KeptComputer => {
  const kept = value as Partial<KeptComputer> | null;
  return (
    typeof kept?.host === "string" &&
    // Checked again at every start, as a new link's host is; a loopback engine is this Mac's own.
    savedEngineUrl(kept.host, true) !== null &&
    typeof kept.device?.id === "string" &&
    typeof kept.device.token === "string" &&
    (kept.name === null || typeof kept.name === "string") &&
    (kept.called === undefined || typeof kept.called === "string") &&
    (kept.engineId === undefined || typeof kept.engineId === "string") &&
    (kept.key === undefined || typeof kept.key === "string") &&
    (kept.lan === undefined || isLanWays(kept.lan)) &&
    (kept.id === undefined || typeof kept.id === "string") &&
    (kept.replaced === undefined || kept.replaced === true) &&
    (kept.toEnd === undefined ||
      (Array.isArray(kept.toEnd) && kept.toEnd.every((id) => typeof id === "string"))) &&
    typeof kept.current === "boolean"
  );
};

/** Its bot home's id: the id it was kept with, else its pairing's. */
export const idOf = (kept: KeptComputer) =>
  kept.id ?? pairingId({ kind: "computer", device: kept.device.id });

/** The entry once its session there ended: kept, not connected and not in use. */
export const endedOf = (kept: KeptComputer): KeptComputer => ({
  ...kept,
  device: { id: kept.device.id, token: "" },
  current: false,
});

/**
 * A sealed list as it was saved, its first entry with the others under `others`, each read on its
 * own: the ones `usable` takes, in order, and the ones it doesn't, set aside as they were. A list
 * with no first entry, only `others`, holds only those.
 */
function entriesOf<T>(
  saved: unknown,
  usable: (value: unknown) => value is T,
): { kept: T[]; aside: unknown[] } {
  const kept: T[] = [];
  const aside: unknown[] = [];
  if (typeof saved !== "object" || saved === null) return { kept, aside };
  const { others, ...first } = saved as { others?: unknown };
  const all = [
    ...(Object.keys(first).length === 0 && others !== undefined ? [] : [first]),
    ...(Array.isArray(others) ? others : others === undefined ? [] : [others]),
  ];
  for (const each of all) (usable(each) ? kept : aside).push(each);
  return { kept, aside };
}

/**
 * What a sealed list saves: `entries` in order, the first with the others under it, then the
 * entries set aside at load, each unchanged under `others`, so none is ever lost, even with no
 * entry left to use. Null when there is nothing at all.
 */
function savedOf(entries: object[], aside: readonly unknown[]): object | null {
  const [first, ...others] = entries;
  const rest = [...others, ...aside];
  if (first === undefined) return rest.length === 0 ? null : { others: rest };
  return { ...first, ...(rest.length === 0 ? {} : { others: rest }) };
}

/**
 * What a sealed list says of the copies whose computers are in it: each by a hash of its bytes. It
 * is kept as an entry no build takes for a computer, so an earlier build saves it back as it was.
 */
const isUsedCopies = (value: unknown): value is { usedCopies: string[] } => {
  const used = (value as { usedCopies?: unknown } | null)?.usedCopies;
  return Array.isArray(used) && used.every((each) => typeof each === "string");
};

/** A list as its store hands it over: the first entry, with the others under it. */
type Listed<T> = T & { others?: T[] };

/** The entries kept, the first and then the others. */
export const listOf = <T extends object>(kept: Listed<T> | null): T[] => {
  if (kept === null) return [];
  const { others = [], ...first } = kept;
  return [first as unknown as T, ...others];
};

/**
 * The kept computers of one kind, sealed by the system's secure storage in one file of the app's
 * data folder, never in plain text. Without secure storage they are kept only while the app runs.
 * An entry that can't be used is set aside and saved back as it was. A file a launch passed over,
 * secure storage not available then, is read at the first write once it is, and the computers in it
 * are kept, none of them in use. A file that is there but couldn't be opened is moved aside, exactly
 * as it was, to a copy's name beside it, by the write that takes its place. Each copy is tried once
 * a run, when secure storage first answers: the computers of one that opens come back, none of them
 * in use, in the list the first load reads, or kept as that passed-over file's are. The copy goes
 * once a write lands after that, and that write says which copies it used: one still there at a
 * later launch adds nothing. `marks`: what says two entries are the same computer, any one of
 * them. `fields`: only what is kept of an entry this run saves.
 */
export function sealedListStore<T extends { current: boolean }>(
  path: string,
  box: SecretBox | null,
  {
    usable,
    marks,
    fields = (kept) => kept,
  }: {
    usable: (value: unknown) => value is T;
    marks: (kept: T) => string[];
    fields?: (kept: T) => T;
  },
): {
  load(): Promise<Listed<T> | null>;
  save(kept: Listed<T> | null, requireSave?: boolean): Promise<boolean>;
  beforeRemoval(ssh: boolean): Promise<T[] | null>;
} {
  let held: Listed<T> | null = null;
  let writes: Promise<void> = Promise.resolve();
  // Bound: the entries the file held that couldn't be used, read once at load.
  let aside: unknown[] = [];
  /** The first load takes the list for the run; a later one, such as Try now's, only looks. */
  let firstLoad: Promise<boolean> | undefined;
  let opening: Promise<Listed<T> | null> | undefined;
  /** That first load passed over the file, and no write has read it since. */
  let skipped = false;
  // Bound: the computers that file held, none of them this run's; each one saved here drops one.
  let carried: T[] = [];
  // Bound: the marks of each computer this run saved, on disk or, with no secure storage, for the
  // run: none of them is carried back. A save that failed saved nothing, and adds none.
  const saves = new Set<string>();
  /** The file is there and couldn't be opened: the write that takes its place moves it aside. */
  let unopened = false;
  // Bound: the copies that opened this run, or that the list says were used, each with the hash of
  // its bytes; a write that lands removes them, and one that can't be removed yet stays here.
  let opened: { at: string; hash: string }[] = [];
  // Bound: the computers the first load found in copies; a write that lands empties it.
  let restored: T[] = [];
  const sealed = async () => box !== null && (await box.available().catch(() => false));
  const prefix = `${basename(path)}.unopened-`;
  const copyAt = (n: number) => `${path}.unopened-${n}`;
  /** The numbers of the copies beside the file, newest first; null if the folder can't be listed. */
  const copies = async () => {
    const names = await readdir(dirname(path)).catch(() => null);
    return (
      names
        ?.filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
        .map((name) => Number(name.slice(prefix.length)))
        .sort((a, b) => b - a) ?? null
    );
  };
  /** The bytes of the file at `at`: null when none is there, undefined when it can't be read. */
  const bytesAt = (at: string) =>
    readFile(at).catch((error: NodeJS.ErrnoException) =>
      // Only "not found" says no file is there; any other error is a file that couldn't be opened.
      error.code === "ENOENT" ? null : undefined,
    );
  const hashOf = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  /**
   * The entries sealed in `data`, the usable ones and the ones set aside, and the copies it says
   * were used; null when it couldn't be opened.
   */
  const unseal = async (data: Buffer) => {
    try {
      const { kept, aside } = entriesOf(JSON.parse(await box!.decrypt(data)), usable);
      return {
        kept,
        aside: aside.filter((each) => !isUsedCopies(each)),
        used: aside.filter(isUsedCopies).flatMap((each) => each.usedCopies),
      };
    } catch {
      return null;
    }
  };
  /** What the file itself holds: nothing when it isn't there, null when it couldn't be opened. */
  const unsealFile = async () => {
    const data = await bytesAt(path);
    if (data === null) return { kept: [], aside: [], used: [] };
    return data === undefined ? null : unseal(data);
  };
  /**
   * Tries each copy once, newest first: the computers of those that open, none of them in use, but
   * none with a mark of one in `known` or of one before it. What they can't use is set aside.
   * A copy in `used`, or that a newer copy says was used, isn't opened: it only waits to be removed.
   */
  const openCopies = async (known: readonly T[], used: readonly string[]) => {
    const found: T[] = [];
    const seen = new Set(known.flatMap(marks));
    const spent = new Set(used);
    for (const n of (await copies()) ?? []) {
      const at = copyAt(n);
      const data = await bytesAt(at);
      if (!data) continue;
      const hash = hashOf(data);
      const read = spent.has(hash) ? { kept: [], aside: [], used: [] } : await unseal(data);
      if (read === null) continue;
      opened.push({ at, hash });
      for (const each of read.used) spent.add(each);
      for (const each of read.kept) {
        if (marks(each).some((mark) => seen.has(mark))) continue;
        for (const mark of marks(each)) seen.add(mark);
        found.push({ ...each, current: false });
      }
      aside.push(...read.aside);
    }
    return found;
  };
  const readList = async (first: boolean) => {
    // With no secure storage there is nothing to unseal: kept only while the app runs.
    if (box === null) return held;
    // Nothing held and no file saved: nothing to unseal, so secure storage is not asked, as it
    // can wait on the person. A file there, or one that cannot be looked at, is read as before.
    if (held === null) {
      // Only "not found" says no file is there; any other error is no answer, and is read on.
      const missing = await stat(path).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === "ENOENT",
      );
      // A copy waiting at the first load is there to be tried.
      if (missing && !(first && (await copies())?.length)) return null;
    }
    if (!(await sealed())) {
      if (first) skipped = true;
      return held;
    }
    const read = await unsealFile();
    if (first) {
      aside = read?.aside ?? [];
      unopened = read === null;
      restored = await openCopies(read?.kept ?? [], read?.used ?? []);
    }
    const [one, ...others] = [...(read?.kept ?? []), ...restored];
    if (one === undefined) return null;
    const found = { ...one, ...(others.length === 0 ? {} : { others }) } as Listed<T>;
    if (first) held = found;
    return found;
  };
  return {
    load() {
      // A cancelled retry can leave the first read still opening a copy for startup.
      if (opening) return opening;
      if (firstLoad) return readList(false);
      opening = readList(true).finally(() => (opening = undefined));
      firstLoad = opening.then(
        () => true,
        () => false,
      );
      return opening;
    },
    // The background engine retries at startup, before the app has opened the list.
    async beforeRemoval(ssh) {
      await writes;
      if (!firstLoad) await this.load();
      if (!(await firstLoad)) return null;
      // A write after a locked launch can still restore devices from copies. Until the
      // store has accounted for each copy, the primary file alone cannot rule a device out.
      // Each SSH pairing gets a new device from the engine. Only the machine list can
      // save it. A missing origin could also mean a setup code, even without a host.
      if (box && !ssh) {
        const numbers = await copies();
        if (!numbers || numbers.some((n) => !opened.some(({ at }) => at === copyAt(n))))
          return null;
      }
      if (unopened || skipped) {
        const read = (await sealed()) && (await unsealFile());
        if (read) return [...listOf(held), ...read.kept, ...restored, ...carried];
        if (!ssh) return null;
      }
      return [...listOf(held), ...carried];
    },
    // One write at a time, in the order asked: a later one is never overtaken by an earlier.
    save(kept, requireSave = false) {
      const here = listOf(kept);
      const mine = here.flatMap(marks);
      /** Kept only while the app runs: the host lists them all the same, so they are saved here. */
      const forTheRun = () => {
        if (requireSave) return false;
        for (const mark of mine) saves.add(mark);
        return false;
      };
      const write = async () => {
        // Kept only while the app runs, as always without secure storage: no file to protect.
        if (box === null) return true;
        if (!(await sealed())) return forTheRun();
        if (skipped) {
          // Read as a launch reads it: what it can't use is set aside, and kept as it was.
          const read = await unsealFile();
          carried = (read?.kept ?? []).map((each) => ({ ...each, current: false }));
          aside = read?.aside ?? [];
          unopened = read === null;
          skipped = false;
          carried.push(...(await openCopies(carried, read?.used ?? [])));
        }
        let copy: string | null = null;
        if (unopened) {
          // Not known which names are taken: moving the file could replace a copy.
          const numbers = await copies();
          if (numbers === null) return forTheRun();
          // One this run opened isn't waiting: this write removes it.
          const waiting = numbers.filter((n) => !opened.some(({ at }) => at === copyAt(n)));
          if (waiting.length >= UNOPENED_COPIES) return forTheRun();
          copy = copyAt((numbers[0] ?? 0) + 1);
        }
        // One this run saved takes the place of a carried one that is the same computer for good,
        // even when it was since forgotten. Any other stays, and so does one whose new pairing is
        // only in this write until the write has landed.
        const taken = new Set([...saves, ...mine]);
        const others = carried.filter((each) => !marks(each).some((mark) => taken.has(mark)));
        const list = savedOf([...here.map(fields), ...others], aside);
        // The copies whose computers are in this list are said in it: one that can't be removed, or
        // that a quit leaves, is known as used at the next launch.
        const usedCopies = [...new Set(opened.map(({ hash }) => hash))];
        const saved =
          usedCopies.length === 0
            ? list
            : savedOf([...here.map(fields), ...others], [...aside, { usedCopies }]);
        let sealedList: Uint8Array | null = null;
        if (saved !== null) {
          try {
            sealedList = await box!.encrypt(JSON.stringify(saved));
          } catch (error) {
            // Secure storage went away since it was asked: kept for the run, as when it was away
            // from the start, never rolled back.
            if (!(await sealed())) return forTheRun();
            throw error;
          }
        }
        const next = `${path}.next`;
        if (sealedList !== null) await writeFile(next, sealedList, { mode: 0o600 });
        // Moved only now that the new list is ready beside it, so a write that fails before this
        // leaves the file as it was. One list never has two names.
        if (copy !== null) {
          await rename(path, copy);
          unopened = false;
        }
        if (saved !== null) await rename(next, path);
        else if (copy === null) await rm(path, { force: true });
        for (const mark of mine) saves.add(mark);
        carried = others;
        // The computers of the copies that opened are in the file now, those still kept: they go.
        // One that can't be removed is tried again after the next write, and adds nothing kept.
        restored = [];
        const left: typeof opened = [];
        for (const each of opened)
          await rm(each.at, { force: true }).catch(() => void left.push(each));
        opened = left;
        // Nothing is kept, and no copy is left for the file to speak of.
        if (list === null && saved !== null && left.length === 0)
          await rm(path, { force: true }).catch(() => {});
        return true;
      };
      const written = writes.then(async () => {
        const saved = await write();
        if (saved || !requireSave) held = kept;
        return saved;
      });
      writes = written.then(
        () => {},
        () => {},
      );
      return written;
    },
  };
}

/**
 * The computers paired by code, sealed. Two entries are the same computer by their id, by their
 * pairing, or by their engine at the same address: an engine id alone, or an address alone, doesn't
 * say so.
 */
export const sealedComputerStore = (
  path: string,
  box: SecretBox | null,
  cancelled = cancelledDevices(path, box),
): ComputerStore => {
  const store = sealedListStore<KeptComputer>(path, box, {
    usable: isKept,
    marks: (kept) => [
      `id ${idOf(kept)}`,
      `device ${kept.device.id}`,
      ...(kept.engineId === undefined
        ? []
        : [`engine ${JSON.stringify([kept.host, kept.engineId])}`]),
    ],
  });
  cancelled.protect((ssh) => store.beforeRemoval(ssh));
  return {
    load: store.load,
    async save(kept, requireSave) {
      const saved = await store.save(kept, requireSave);
      if (saved || !requireSave) cancelled.saved(listOf(kept));
      return saved;
    },
    cancelled,
  };
};

/** The name this device gives the other engine: the computer's own, else the app's. */
export function deviceNameOf(hostname: string): string {
  const name = shownComputer(hostname);
  return isDeviceName(name) ? name : "Clawtrate Desktop";
}

/**
 * A socket with the browser's shape. `kept`: the computer whose session goes over it, and none when
 * only a code does. `key`: the key its engine has to show first, in place of the kept one's; `found`:
 * told what an engine elsewhere showed in place of it, null for nothing, and `held-back` where macOS
 * held the app back from one on the local network.
 */
export type Dial = (
  url: string,
  kept?: Pick<KeptComputer, "engineId" | "key" | "lan">,
  key?: string,
  found?: (what: Missed) => void,
) => EngineSocket;

/**
 * A kept list read at launch beside the app's start. `take` puts it in place, `late` once the start
 * went on without it. A quit that comes first gives it up: nothing takes it, or writes over it.
 */
export function listAtLaunch<T>(
  load: () => Promise<T[]>,
  take: (list: T[], late: boolean) => void,
) {
  let here = false;
  let late = false;
  let quit = false;
  const gaveUp = Promise.withResolvers<never>();
  const read = load().then((list) => {
    if (quit) return;
    take(list, late);
    here = true;
  });
  const ready = Promise.race([read, gaveUp.promise]);
  // Nobody may be waiting for it when it fails; whoever asks later still hears so.
  ready.catch(() => {});
  return {
    /** Whether the list is in place. */
    get here() {
      return here;
    },
    /** Once it is in place; rejects when it couldn't be read, or the app quit first. */
    ready,
    /** Waits `waitMs` at most for it; rejects when it couldn't be read by then. */
    async within(waitMs: number) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const passed = new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)));
      await Promise.race([read, passed]).finally(() => clearTimeout(timer));
      late = true;
    },
    giveUp() {
      if (here) return;
      quit = true;
      gaveUp.reject(new Error("The app quit before its kept list was read."));
    },
  };
}
/** What another list, or a view of either, asks of one read at launch. */
export type ListAtLaunch = Pick<ReturnType<typeof listAtLaunch>, "here" | "ready">;

export type OtherComputerOptions = {
  /** This computer's engine, as the host started it. */
  local: EngineHostRuntime;
  store: ComputerStore;
  open: Dial;
  /** Where this app runs (`runsBeside`, for the folder `open` checks); without it nothing is said. */
  runsHere?: RunsHere;
  /** The name this device gives the other engine. */
  deviceName: string;
  /**
   * Told of each computer the person removed here (`here`), and of each whose engine ended this
   * device's session there (`there`).
   */
  left?: (kept: KeptComputer, by: "here" | "there") => void;
  /**
   * This Mac's background engine (`this-mac.ts`), while the app looks for it: what the windows are
   * told of it, and its id, which names the computer listed with it This Mac.
   */
  background?: {
    shown(): BackgroundEngine | undefined;
    readonly engineId: string | null;
    follow(told: () => void): void;
    /** The background engine made this code for the app itself, without tying it to a port. */
    madeForHere?(code: string): boolean;
    /** Whether this Mac retries a removal tied to this exact address. */
    retriesHere?(via: string): boolean;
    /** Joins it by a link it made, for an app that runs on it (`ThisMac.enter`). */
    enter?(link: EngineLink, waits: Waits, isPast: () => boolean): Promise<OtherComputerAnswer>;
  };
  now?: () => number;
  joinWaitMs?: number;
  revokeWaitMs?: number;
  /** How long the start waits for the kept list; `LIST_WAIT_MS` unless a test changes it. */
  listWaitMs?: number;
  /** How long its client keeps reconnecting while its tries fail; `GIVE_UP_MS` unless a test shortens it. */
  giveUpMs?: number;
  /** Whether the system may ask the person before the app reaches the local network (`asksForLan`). */
  asksForLan?: boolean;
  /** How often its client tries quietly once it gave up; `QUIET_RETRY_MS` unless a test shortens it. */
  quietRetryMs?: number;
};

/**
 * What a removal says: done; nothing ran because a change was under way (`busy`); no computer of
 * that id is listed (`not-found`); or the list couldn't be written, and nothing changed
 * (`save-failed`).
 */
export const REMOVED: MachineResult = { state: "removed" };
export const BUSY: MachineResult = { state: "busy" };
export const NOT_FOUND: MachineResult = { state: "not-found" };
export const SAVE_FAILED: MachineResult = { state: "save-failed" };
export const RENAMED: MachineResult = { state: "renamed" };
export const NAME_CHANGED: MachineResult = { state: "changed" };
/** Whether a rename to `name` that is only for the name `was` may be made: one already made may. */
export const nameStands = (
  { called = null }: { called?: string | null },
  name: string | null,
  was: string | null | undefined,
) => was === undefined || called === was || called === name;

/**
 * `kept` with the person's own name for it: `name`, or none when that is null or its own (`own`).
 * One that is its own in full stays theirs where a screen would shorten it.
 */
export function calledBy<T extends { called?: string }>(
  kept: T,
  name: string | null,
  own: string,
): T {
  const next = { ...kept };
  if (name === null || (name === own && shownComputer(own) === own)) delete next.called;
  else next.called = name;
  return next;
}

/** What a setup code answers while another change runs: `homeId`, the page it was pasted on. */
export const codeBusy = (name: string, homeId: string | undefined): OtherComputerAnswer =>
  homeId === undefined ? { kind: "failed", name, reason: COMPUTERS_BUSY } : { kind: "busy" };

/**
 * The one change to the computers that runs at a time across the app: an add of either kind,
 * Connect again, or a removal.
 */
export type Setup = {
  /**
   * Starts `operation` now, as the change the window `by` pressed (`removal`: a removal): null, and
   * it never runs, while another runs. `operation` may call `free` once what it shows has ended.
   */
  run<T>(
    by: string | undefined,
    operation: (free: () => void) => Promise<T>,
    removal?: boolean,
  ): Promise<T> | null;
  /** The window whose change runs ("" when it named none), or null while none runs. */
  readonly by: string | null;
  /** Whether the change that runs is a removal. */
  readonly removal: boolean;
  /** The wait for a yes that the change that runs is in, if it is in one. */
  readonly join: JoinWait | null;
  /**
   * Whether the change that runs has waited for one: a yes may come at any time, so what it adds is
   * listed then, and the app stays where the person is.
   */
  readonly waited: boolean;
  waits: Waits;
  /**
   * Ends that wait, if there is one: the change then ends with nothing added. Answers whether there
   * was one, once that change is over.
   */
  cancel(): Promise<boolean>;
  /** The window that pressed for the change that runs is gone: ends its wait, now or once it has one. */
  leave(): void;
};

/** Told of a pairing's wait for a yes as it starts, with what ends it, and null once it is over. */
export type Waits = (wait: { join: JoinWait; cancel(): void } | null) => void;

/** The runtime the windows use, and what only the host's own page may ask of it. */
export type OtherComputerRuntime = EngineHostRuntime & {
  read(text: string): OtherComputerRead;
  /** Whether this computer's own background engine is the one that made `link`: it shows its key. */
  madeHere(link: EngineLink): Promise<boolean>;
  /** Whether this app has known `link` for longer than its code lasts. */
  isPast(link: EngineLink): boolean;
  /**
   * Adds the computer a setup code is for, beside the others, then switches to it as Switch does,
   * unless it waited for a yes (`Setup.waited`).
   * `by`: the window that pressed it. `homeId`: the listed computer whose page the code was pasted
   * on, to connect it again where it is, in use or not as it was; `addCode` says the rest. `busy`,
   * with nothing done and the code dropped, while another change runs. `waits`: told of its wait for
   * a yes in place of the setup.
   */
  connect(text: string, by?: string, homeId?: string, waits?: Waits): Promise<OtherComputerAnswer>;
  use(computer: "this" | "other"): Promise<void>;
  /**
   * Removes it from this Mac, in the one change at a time: `removed`; `busy`, with nothing done,
   * while another change runs; `not-found`; or `save-failed`, with nothing changed.
   */
  forget(homeId?: string): Promise<MachineResult>;
  savePairing(homeId: string): Promise<boolean>;
  /**
   * Calls the computer `homeId` `name` here, or by its own name again (null, or that name): nothing
   * of it is told to that computer. `renamed`; `not-found`; or `save-failed`, with nothing changed.
   * It holds no other change back, and takes its turn among the writes. `was`: the person's name for
   * it (null for none) that must still stand as the write is made, else `changed`, with nothing done.
   * `replaced` is told, as the write is made, the person's name for it that this one takes the place of.
   */
  rename(
    homeId: string,
    name: string | null,
    was?: string | null,
    replaced?: (called: string | null) => void,
  ): Promise<MachineResult>;
  useBotHome(homeId: string): boolean;
  retryBotHome(homeId: string): Promise<void>;
  readonly local: EngineClient;
  homeClients(): Map<string, EngineClient>;
  /** `retry`: on a machine reached over SSH, keep its engine running first; nothing here. */
  phoneCode(retry?: boolean): Promise<OtherComputerPhoneCode>;
  pairings(): Map<string, string>;
  /** The listed computer that can retry this app's recorded cancellation. */
  removalHome(engineId: string, key: string, via?: string): string | undefined;
  /** Paired devices: the client in use, and this app's device there while that is the kept one's. */
  devicesOn(): DevicesOn | null;
  /**
   * Once every write asked of this list so far has landed or failed, and every wait for a yes that
   * was left is over: before the app quits.
   */
  written(): Promise<void>;
  /** Its kept list, which may come after the app has started. */
  readonly atLaunch: ListAtLaunch;
  /** The app's one setup at a time, which the machines over SSH share. */
  readonly setup: Setup;
  /**
   * The add itself, inside a setup already held: once its one write landed, `open` switches to the
   * new computer by its id, as the Switch button does, and says whether it did. A fresh code for
   * the computer in use, which `inUse` says by that id, has nothing to switch. `homeId`: the
   * computer whose page the code was pasted on. `gone`, with nothing done, once it isn't listed;
   * `another` when the code was for another computer, which is added and leaves that one as it is.
   * It never switches, except away from that one, in use with its session ended, to another added.
   * `listed`: the engine of the computer over SSH whose page it was pasted on. A code for that one
   * adds nothing: its session there is let go of, and the answer is `failed`. `first`: told of a
   * computer that wasn't in the list before.
   */
  addCode(
    text: string,
    open: (homeId: string) => boolean | Promise<boolean>,
    inUse: (homeId: string) => boolean,
    homeId?: string,
    waits?: Waits,
    listed?: string | null,
    first?: (homeId: string, client: EngineClient) => void,
  ): Promise<OtherComputerAnswer>;
  /**
   * Adds a computer this app has a session with already, with no code: once the change that runs is
   * over, as a change of its own. `session` is read then, and with none left there is nothing to
   * add. Nothing is switched to. Whether it is in the list: if not, its session is as it was.
   */
  addKept(session: () => KeptComputer | null): Promise<boolean>;
};

/** This Mac's background engine, listed beside the app's own. */
export const THIS_MAC = "This Mac";
/** The app's own engine, while the background engine is listed beside it. */
export const THIS_MAC_OWN = `${THIS_MAC}, ${WHILE_OPEN}`;

export function botHome(
  id: string,
  name: string,
  kind: NonNullable<BotHome["kind"]>,
  current: boolean,
  state: ClawtrateState,
  gaveUp = false,
): BotHome {
  const { connection, discovery, engineUpdate, bots, cantMakeBots, tasksByBot, sidebar } = state;
  const connected = connection.status === "connected" && connection.gatewayId !== null;
  // A restart no try waits for any more isn't said: the computer is offline, with Retry.
  const unawaited =
    engineUpdate?.phase === "restarting" && (gaveUp || connection.status === "error");
  const { tasksRead } = discovery;
  const read =
    tasksRead?.gatewayId === connection.gatewayId &&
    tasksRead.connectedAt === connection.connectedAt;
  return {
    id,
    name,
    kind,
    current,
    connected,
    gatewayId: connection.gatewayId,
    ...(connected && read && { tasksRead: true as const }),
    ...(connected && { canOperate: connection.canOperate }),
    ...(connected && connection.serverVersion && { engineVersion: connection.serverVersion }),
    ...(engineUpdate && !unawaited && { engineUpdate }),
    ...(sidebar && { sidebar }),
    ...(cantMakeBots && { cantMakeBots }),
    bots: connected ? bots : bots.map(savedBot),
    tasksByBot: connected
      ? tasksByBot
      : Object.fromEntries(
          Object.entries(tasksByBot).map(([key, tasks]) => [key, tasks.map(savedTask)]),
        ),
  };
}

/** This computer's bots. This Mac's background engine having ended the session, they go with it. */
export const homeHere = (
  id: string,
  name: string,
  current: boolean,
  state: ClawtrateState,
): BotHome =>
  connectionEnded(state.connection)
    ? { ...botHome(id, name, "here", current, initialState), ended: true }
    : botHome(id, name, "here", current, state);

/**
 * Lets go of `client`'s session, the last of `deviceIds`, and of the others there: the revokes go
 * once it is let in, within the wait; nothing waits on their answers.
 */
export async function revokeDevice(
  client: EngineClient,
  deviceIds: readonly string[],
  waitMs: number,
): Promise<boolean> {
  const { status } = client.state.connection;
  if (status !== "connected") client.retry();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gone = new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)));
  const connected = new Promise<void>((resolve) => {
    const check = () => {
      if (client.state.connection.status !== "connected") return;
      stop();
      resolve();
    };
    const stop = client.store.subscribe(check);
    check();
    void gone.then(stop);
  });
  const answers = await Promise.race([
    connected.then(() =>
      Promise.allSettled(deviceIds.map((deviceId) => client.call("device.revoke", { deviceId }))),
    ),
    gone,
  ]);
  clearTimeout(timer);
  client.stop();
  return (
    answers?.every(
      (answer) =>
        answer.status === "fulfilled" ||
        (answer.reason instanceof EngineRefusal && answer.reason.reason === NO_SUCH_DEVICE),
    ) ?? false
  );
}

/**
 * Whether `link` is one a computer made for itself (`pair --here`): its address is that computer's
 * own, wherever it is pasted, and only its key says which computer that is.
 */
export const isOnItself = ({ loopback, key }: EngineLink): boolean => loopback && key !== undefined;

/** The pin of a code for the same Wi-Fi: its engine's key, shown by the connection itself. */
export const pinOn = ({ loopback, pin }: EngineLink): string | undefined =>
  loopback ? undefined : pin;

/** How a pairing by a code ends: the new session with the connection that made it, still open; or not. */
type Paired =
  | {
      device: PairedDevice;
      engineId: string;
      client: EngineClient;
      kept(): void;
      discard(): Promise<void>;
    }
  | {
      refused: Exclude<OtherComputerAnswer, { kind: "connected" }>;
      /** What the engine refused it with, when it did. */
      error: ConnectionError | null;
    };

/** Whether `client`, which gave a code, waits for a yes there. */
export const waitsForYes = ({ state }: Pick<EngineClient, "state">) => {
  const { join } = state.connection;
  return join !== undefined && join.ended === undefined;
};

/** Close under the client, so it can still hear a yes that crossed Cancel. */
export function closeWait(client: EngineClient, socket: EngineSocket | null, waitMs: number) {
  return new Promise<void>((resolve) => {
    const end = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(end, waitMs);
    const stop = client.store.subscribe(({ connection: { status } }) => {
      if (status !== "connecting" && status !== "connected") end();
    });
    socket?.close();
  });
}

/**
 * Leaves `client`'s wait for a yes, which ends it there, and stops the client. A yes may cross the
 * leaving: `socket` is closed under the client and read on until it is closed, so a session made
 * meanwhile (`device`) is still heard of, and ended there on a connection of its own, also when that
 * closing doesn't end in time.
 */
export async function leaveWait(
  client: EngineClient,
  socket: EngineSocket | null,
  device: () => PairedDevice | null,
  waitMs: number,
): Promise<void> {
  await closeWait(client, socket, waitMs);
  const made = device();
  if (made === null) return client.stop();
  // A socket that is still closing takes nothing any more.
  client.pause();
  await revokeDevice(client, [made.id], waitMs);
}

/** Neither a slow opening nor a prompt for secure storage should hold up another join. */
export async function withinRemovalWait(
  waitMs: number,
  work: (signal: AbortSignal) => Promise<void>,
  quit?: AbortSignal,
) {
  if (quit?.aborted) return;
  const limit = AbortSignal.timeout(waitMs);
  const signal = quit ? AbortSignal.any([quit, limit]) : limit;
  await Promise.race([
    work(signal),
    new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    ),
  ]);
}

/** Always require the saved key on the new connection, even on this computer. */
export function retryCodeRemovals(
  removals: ReturnType<typeof cancelledDevices>,
  open: Dial,
  { host, lan, key }: Pick<KeptComputer, "host" | "lan" | "key">,
  engineId: string,
  waitMs: number,
  quit: AbortSignal,
) {
  return withinRemovalWait(
    waitMs,
    (signal) =>
      removals.retry(
        engineId,
        (required) => open(engineUrl(host), { engineId, ...(lan && { lan }) }, required),
        waitMs,
        signal,
        lan?.pin ?? key,
        [lan ? "lan" : engineUrl(host)],
      ),
    quit,
  );
}

/**
 * Pairs with a code on a connection of its own, which never dials twice. Once paired, that
 * connection stays open, as the new session there, for the caller to let go of. `expired`: whether
 * a code that wasn't taken was past its time.
 */
export async function pairByCode(options: {
  removals: ReturnType<typeof cancelledDevices>;
  key: string | undefined;
  via: string | undefined;
  open: Dial;
  deviceName: string;
  joinWaitMs: number;
  url: string;
  code: string;
  /** What the computer is called in the answer. */
  name: string;
  expired(): boolean;
  /** Whether this app runs on that engine's computer, as `EngineClientOptions.here` says it. */
  here: NonNullable<EngineClientOptions["here"]>;
  /** The app quits: ends a wait for a yes. A pairing that waits for none goes on. */
  quit: AbortSignal;
  waits: Waits;
  /** How `url` reaches it (`JoinWait.way`). */
  way: JoinWait["way"];
  /** A quit waits for the immediate removal attempt. */
  leaves: (left: Promise<void>) => void;
  revokeWaitMs: number;
}): Promise<Paired> {
  const { open, deviceName, joinWaitMs, url, code, name, expired, here, quit } = options;
  const { removals, revokeWaitMs, key, via } = options;
  if (removals.full) {
    // This Mac already tried its removals when it looked up the engine, before join or list.
    const engineId = here !== true && via !== undefined && key && removals.heldFor(key, via);
    if (engineId) {
      await withinRemovalWait(
        revokeWaitMs,
        (signal) =>
          removals.retry(
            engineId,
            (required) => open(url, { engineId }, required),
            revokeWaitMs,
            signal,
            key,
            [via],
          ),
        quit,
      );
    }
    // A slow retry may have used its whole wait while secure storage came back.
    if (removals.full) await withinRemovalWait(revokeWaitMs, () => removals.flush(), quit);
    if (quit.aborted) return { refused: { kind: "cancelled" }, error: null };
  }
  const slot = removals.reserve(name, "code");
  if ("waiting" in slot) {
    const words = removalLimitWords({ state: "removals-full", ...slot })!;
    return {
      refused: { kind: "failed", name, reason: `${words.title} ${words.line}` },
      error: null,
    };
  }
  return new Promise((resolve) => {
    let sent = false;
    /** The engine took the code, and said it waits for a yes. */
    let waited = false;
    let paired: PairedDevice | null = null;
    let socket: EngineSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refusedOrDropped = (error: ConnectionError | null = null): Paired => ({
      refused: !sent
        ? { kind: "unreachable", name }
        : waited || client.state.connection.join !== undefined
          ? { kind: "not-let-in", ended: client.state.connection.join?.ended ?? "expired" }
          : expired()
            ? { kind: "expired" }
            : { kind: "used" },
      error,
    });
    const limit = (ms = joinWaitMs) => {
      clearTimeout(timer);
      timer = setTimeout(() => end(refusedOrDropped()), ms);
    };
    const cancelled = () => end({ refused: { kind: "cancelled" }, error: null });
    const quitting = () => {
      if (waited) cancelled();
    };
    const client: EngineClient = createEngineClient({
      open: (address) => {
        // Dialled again once paired, it says hello with the new session.
        const { gatewayId } = client.state.connection;
        const opened =
          paired === null
            ? open(address)
            : open(address, gatewayId === null ? {} : { engineId: gatewayId });
        socket = opened;
        const send = opened.send.bind(opened);
        // An engine that refused the first hello as malformed never looked at the code.
        if (paired === null) sent = false;
        // The hello carries the code: once it went, the code may be used up.
        opened.send = (data) => {
          if (!sent) {
            sent = true;
            limit();
          }
          send(data);
        };
        return opened;
      },
      reconnect: false,
      showsFiles: true,
      showsMailFiles: true,
      showsT3Code: true,
      showsDrafts: true,
      showsNeedsPlan: true,
      showsWidgets: true,
      readsProgress: true,
      showsLimit: true,
      showsServiceWaits: true,
      showsWorkspaces: true,
      readsBack: true,
      readsRoutineFiles: true,
      here,
      waits: true,
      pair: { code, name: deviceName },
      onPaired: (device) => (paired = device),
    });
    // Capture the welcome before a disconnect can clear the key during a list write.
    const session = () => {
      const engineId = client.state.connection.gatewayId;
      const pin = key ?? client.engineKey;
      const computer =
        here === true ? "this Mac" : shownComputer(client.state.connection.gatewayName ?? "");
      return paired && engineId && pin
        ? {
            engineId,
            key: pin,
            deviceId: paired.id,
            token: paired.token,
            ...(via && { via }),
            ...(computer && { computer }),
          }
        : null;
    };
    const discard = async (entry: ReturnType<typeof session>, closing: boolean) => {
      try {
        if (!paired) return client.stop();
        if (!entry) {
          if (closing) client.pause();
          await revokeDevice(client, [paired.id], revokeWaitMs);
          return;
        }
        if (!closing) slot.remember(entry);
        let removed: boolean;
        if (!closing && client.state.connection.status === "connected") {
          removed = await revokeDevice(client, [entry.deviceId], revokeWaitMs);
        } else {
          client.stop();
          removed = await revokeCancelled(
            entry,
            (key) => open(url, { engineId: entry.engineId }, key),
            revokeWaitMs,
            AbortSignal.timeout(revokeWaitMs),
          ).catch(() => false);
        }
        if (removed) removals.forget(entry);
      } finally {
        slot.release();
      }
    };
    const leave = async () => {
      // Seal a late yes immediately, even if the socket never finishes closing.
      let entry: ReturnType<typeof session> = null;
      const stopSaving = client.store.subscribe(() => {
        if (entry) return;
        entry = session();
        if (entry) slot.remember(entry);
      });
      try {
        await closeWait(client, socket, revokeWaitMs);
      } finally {
        stopSaving();
        await discard(entry, true);
      }
    };
    let done = false;
    const end = (outcome: Paired) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      quit.removeEventListener("abort", quitting);
      stop();
      if (waited) options.waits(null);
      if (waitsForYes(client)) options.leaves(leave());
      else if (!("client" in outcome)) {
        slot.release();
        client.stop();
      }
      resolve(outcome);
    };
    const stop = client.store.subscribe(() => {
      const { status, error } = client.state.connection;
      if (!waited && waitsForYes(client)) {
        waited = true;
        limit(YES_WAIT_MS);
        if (quit.aborted) return quitting();
        const { way } = options;
        options.waits({
          join: { ...client.state.connection.join!, ...(way && { way }) },
          cancel: cancelled,
        });
      }
      if (status === "connected" && paired && client.state.connection.gatewayId) {
        const entry = session();
        end({
          device: paired,
          engineId: client.state.connection.gatewayId,
          client,
          kept: slot.release,
          discard: () => discard(entry, false),
        });
      } else if (status === "error")
        end(
          error?.code === PAIR_CODE_REFUSED
            ? refusedOrDropped(error)
            : {
                refused: { kind: "failed", name, ...(error ? { reason: error.message } : {}) },
                error,
              },
        );
      else if (status === "reconnecting") end(refusedOrDropped());
    });
    limit();
    quit.addEventListener("abort", quitting);
    void client
      .connect({ url })
      .catch(() => end({ refused: { kind: "failed", name }, error: null }));
  });
}

export async function withOtherComputer(
  options: OtherComputerOptions,
): Promise<OtherComputerRuntime> {
  const { local, store: kept$, open, deviceName, background } = options;
  const removals = kept$.cancelled ?? cancelledDevices("", null);
  const runsHere = options.runsHere ?? (async () => undefined);
  const now = options.now ?? Date.now;
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS;
  const quietRetryMs = options.quietRetryMs ?? QUIET_RETRY_MS;
  const listWaitMs = options.listWaitMs ?? LIST_WAIT_MS;
  const mayAsk = options.asksForLan ?? asksForLan();
  const localClient = local.client as EngineClient;
  const localId = pairingId({
    kind: "local",
    device: local.joined?.engineId ?? localClient.state.connection.gatewayId!,
  });
  type Remote = {
    id: string;
    kept: KeptComputer;
    client: EngineClient;
    wait: MachineWait | null;
    /** A setup code just made its session: its first connection is still being tried. */
    fresh: boolean;
    triedAt: number | null;
    retrying: boolean;
    freshTried: boolean;
    /** The sessions it replaced are being ended there (`endReplaced`). */
    ending: boolean;
    /** What the latest dial found in place of its key. */
    keyFound: Missed;
    /** On the local network: which of its ways the latest connection came by. */
    reached: string | null;
    /** The connection (its count of hellos) its key was last looked for on. */
    keyAsked: number;
    quiet?: ReturnType<typeof setTimeout>;
    stop(): void;
  };
  const remotes = new Map<string, Remote>();
  let focused: Remote | null = null;
  let last: Remote | null = null;
  const current = () => focused?.client ?? localClient;
  /** Its session there ended: that engine said so, or it was kept so. */
  const ended = ({ client, kept }: Remote) =>
    kept.device.token === "" || client.state.connection.error?.code === DEVICE_SESSION_ENDED;
  /** The computer a call without an id is about: the one in use, else the last with a session. */
  const remembered = () =>
    focused ??
    (last !== null && !ended(last) ? last : [...remotes.values()].find((each) => !ended(each))) ??
    null;
  /** It is this Mac's background engine, by its id. */
  const isHere = (kept: KeptComputer) =>
    background?.engineId != null && kept.engineId === background.engineId;
  const ownName = (kept: KeptComputer) =>
    isHere(kept) ? THIS_MAC : kept.name || computerOf(kept.host);
  const nameOf = ({ kept }: Remote) => kept.called ?? ownName(kept);
  /** The same inside a sentence: this Mac's background engine is "this Mac", unless it was named. */
  const insideOf = (remote: Remote) =>
    isHere(remote.kept) && remote.kept.called === undefined ? "this Mac" : nameOf(remote);
  const load = async () => {
    const saved = await kept$.load();
    if (!saved) return [];
    const { others = [], ...first } = saved;
    return [first, ...others];
  };
  /** Set once the app quits. */
  let closed = false;
  /** Aborted as the app quits: a setup code's wait for a yes ends. */
  const quit = new AbortController();
  /** A reconnect waits for a late yes before retrying its removal. */
  let endings: Promise<unknown> = Promise.resolve();
  /**
   * The list as the store holds it, and its one write chain: each change is made to that list in
   * its turn, never to one read before it, and the list is the new one only once its write landed.
   * Empty until the kept one is read (`atLaunch`), and no change is made before that.
   */
  // Bound: the computers kept, one entry each; a removal or a revoke takes its entry out.
  let listed: KeptComputer[] = [];
  /**
   * Which of them the saved file holds, by their pairing, as the last write that was kept left it.
   * One added while secure storage was away isn't there until a later write is kept.
   */
  // Bound: one per computer in the list last written.
  let inFile: ReadonlySet<string> = new Set();
  let writing: Promise<void> = Promise.resolve();
  /**
   * Pairings a new code for the same engine replaced, by their device ids, each still on its own
   * connection until the new one ended it there (`endReplaced`), or, where that engine had ended it
   * before, until the new one could ask (`askAfter`). `over` says by which client, or null when it
   * never will: a removal or a quit came first.
   */
  // Bound: one per fresh code whose session isn't connected yet; its first connection, its removal,
  // a quit or the join's wait takes them out.
  const replaced = new Map<
    string,
    { homeId: string; client: EngineClient; over(by: EngineClient | null): void }
  >();
  /** Lets go of a replaced session's client: it was ended by `by`, or never will be. */
  const letGo = (deviceId: string, by: EngineClient | null) => {
    const old = replaced.get(deviceId);
    if (old === undefined) return;
    replaced.delete(deviceId);
    old.over(by);
    old.client.stop();
  };
  /**
   * `client`'s session is being replaced: answers its `over`. Its connection may be gone and not yet
   * shown so, and a message sent into it lost. Once its session is ended there nothing more of it is
   * ever taken, so what the task holds then says whether that message came.
   */
  const replacing = (client: EngineClient) => {
    const { promise, resolve } = Promise.withResolvers<EngineClient | null>();
    client.replacedBy(async (...sent) => (await promise)?.holds(...sent) ?? null);
    return resolve;
  };
  /** Whether `deviceId` has no session there any more, once `client` ended it or found it gone. */
  const endedBy = (client: EngineClient, deviceId: string) =>
    client.call("device.revoke", { deviceId }).then(
      () => true,
      (error: unknown) => {
        // Refused: it is gone there already, or this one may not end it. Asking again won't help.
        if (error instanceof EngineRefusal) return error.reason === NO_SUCH_DEVICE;
        throw error;
      },
    );
  /**
   * Ends each session `remote` took the place of, over its own: a dead connection can't say it is.
   * Only once the file holds the new one, so the next launch never reads one already ended. What
   * isn't answered is asked again on the next connection.
   */
  const endReplaced = async (remote: Remote) => {
    const { client, kept } = remote;
    const ids = kept.toEnd ?? [];
    if (remote.ending || ids.length === 0 || !inFile.has(kept.device.id)) return;
    if (client.state.connection.status !== "connected") return;
    remote.ending = true;
    try {
      for (const deviceId of ids) {
        letGo(deviceId, (await endedBy(client, deviceId)) ? client : null);
      }
      const done = ({ toEnd: _, ...rest }: KeptComputer): KeptComputer => rest;
      remote.kept = done(remote.kept);
      await keep((list) => list.map((each) => (isOf(remote)(each) ? done(each) : each)));
    } catch {
      // Its connection dropped: the next one asks again. Or the write failed: the next launch does.
    } finally {
      remote.ending = false;
    }
  };
  /**
   * Makes `change` to the list in its turn and writes it. It answers whether the write was kept as
   * the store keeps anything (`ComputerStore.save`); either way the list is the new one. A removal
   * names the pairing it takes out (`gone`) and answers whether that is done: while the file holds
   * it, only once a write is kept, and nothing changes until then. One the file never held is gone
   * once it is out of the list.
   */
  const keep = (change: (list: readonly KeptComputer[]) => KeptComputer[], gone?: string) => {
    const done = writing.then(async () => {
      if (!atLaunch.here) await atLaunch.ready;
      const next = change(listed);
      const [first, ...others] = next;
      const needed = gone === undefined || inFile.has(gone);
      const kept = await kept$
        .save(first === undefined ? null : { ...first, ...(others.length === 0 ? {} : { others }) })
        .catch((error: unknown) => {
          if (needed) throw error;
          return false;
        });
      if (gone !== undefined && needed && !kept) return false;
      // A later write (for example, switching computers) can save a temporary connection too.
      const savedPairing =
        kept &&
        next.some(
          (each) =>
            !inFile.has(each.device.id) &&
            remotes.get(idOf(each))?.kept.device.id === each.device.id,
        );
      if (kept) inFile = new Set(next.map((each) => each.device.id));
      listed = next;
      if (savedPairing) refresh();
      if (kept) for (const remote of remotes.values()) void endReplaced(remote);
      return kept || gone !== undefined;
    });
    writing = done.then(
      () => {},
      () => {},
    );
    return done;
  };
  /** The entry kept for `remote`'s session there. */
  const isOf = (remote: Remote) => (each: KeptComputer) => each.device.id === remote.kept.device.id;
  /** Takes the entry of `remote` out of the list, as `keep` answers a removal. */
  const keepWithout = (remote: Remote) =>
    keep((list) => list.filter((each) => !isOf(remote)(each)), remote.kept.device.id);
  /** Writes which one is in use: `next`, first in the list, or (null) none of them. */
  const keepFocus = (next: Remote | null) =>
    keep((list) => {
      const mine = next === null ? undefined : list.find(isOf(next));
      const rest = list
        .filter((each) => each !== mine)
        .map((each) => (each.current ? { ...each, current: false } : each));
      return mine === undefined ? rest : [{ ...mine, current: true }, ...rest];
    });
  /** Whether `next` is in use, and the list says so: one that came late may name another. */
  const isInUse = (next: Remote | null) =>
    next === focused && (next !== null || !listed.some((each) => each.current));
  /** Once every write asked so far has landed or failed, those asked meanwhile too. */
  const written = async () => {
    let tail: Promise<void>;
    do {
      tail = writing;
      await tail;
    } while (tail !== writing);
  };
  /**
   * When each of the latest codes was first seen here: one refused past its five minutes has
   * expired. Only the latest few are kept.
   */
  const seen = new Map<string, number>();
  const see = (code: string) => {
    if (seen.has(code)) return;
    seen.set(code, now());
    for (const old of seen.keys()) if (seen.size > SEEN_CODES) seen.delete(old);
  };
  /**
   * The state of this computer's client. On this Mac's background engine it is an engine's, on this
   * Mac, also before the first welcome says so.
   */
  const localState = (): ClawtrateState => {
    const { state } = localClient;
    if (!local.joined) return state;
    const connection = {
      engine: true as const,
      computer: local.joined.computer(),
      ...state.connection,
    };
    return { ...state, connection };
  };
  const shown = (): ClawtrateState => {
    const told = background?.shown();
    const state = listedShown(told);
    return told === undefined
      ? state
      : { ...state, connection: { ...state.connection, backgroundEngine: told } };
  };
  const listedShown = (told: BackgroundEngine | undefined): ClawtrateState => {
    const mine = localState();
    const here = mine.connection.computer ?? "this computer";
    const botHomeId = focused?.id ?? localId;
    if (remotes.size === 0) return { ...mine, botHomeId };
    const state =
      focused && ended(focused)
        ? {
            ...initialState,
            connection: {
              ...initialState.connection,
              status: "error" as const,
              error: focused.client.state.connection.error,
            },
          }
        : (focused?.client.state ?? mine);
    const beside = !local.joined && [...remotes.values()].some((remote) => isHere(remote.kept));
    const botHomes = [
      homeHere(localId, beside ? THIS_MAC_OWN : here, !focused, {
        ...mine,
        connection: {
          ...mine.connection,
          ...(told && { backgroundEngine: told }),
        },
      }),
    ];
    for (const remote of remotes.values()) {
      const gone = ended(remote);
      // Its bots go with its session.
      const own = remote === focused ? state : gone ? initialState : remote.client.state;
      const { engineId } = remote.kept;
      botHomes.push({
        ...botHome(
          remote.id,
          remote.kept.called ??
            (isHere(remote.kept) ? THIS_MAC : remote.kept.name || "Other computer"),
          "code",
          remote === focused,
          own,
          remote.wait?.gaveUp !== undefined,
        ),
        ownName: ownName(remote.kept),
        ...(own.connection.gatewayId === null && engineId !== undefined && { engineId }),
        ...(isHere(remote.kept) && { thisMac: true as const }),
        ...(remote.kept.called !== undefined && { called: remote.kept.called }),
        ...(gone ? { ended: true as const } : remote.fresh && { connecting: true as const }),
        ...(gone && remote.kept.replaced && { replaced: true as const }),
        ...(!gone && !inFile.has(remote.kept.device.id) && { unsavedPairing: true as const }),
        ...(remote.wait?.gaveUp?.why === "key" && { keyFound: remote.wait.gaveUp.found }),
      });
    }
    const other = remembered();
    if (other === null) return { ...state, botHomeId, botHomes };
    const name = nameOf(other);
    const otherComputer: OtherComputer = {
      name,
      host: other.kept.host,
      current: !!focused,
      here,
      ...(other.kept.lan && { lan: true }),
    };
    const connection = focused
      ? {
          ...state.connection,
          engine: true as const,
          computer: insideOf(focused),
          otherComputer,
          ...(focused.wait && { wait: focused.wait }),
        }
      : { ...state.connection, otherComputer };
    return { ...state, botHomeId, botHomes, connection };
  };
  const store: Store<ClawtrateState> = createStore(shown());
  const refresh = () => store.set(shown());
  const unfollow = localClient.store.subscribe(refresh);
  background?.follow(refresh);
  const sessions = new Set<{
    inner: BridgeSession;
    policy: BridgePolicy;
    recovery: StartRecovery;
    /** The task the window shows. What else it holds open is a preview. */
    reading: string | null;
    /** The window is put away: the session it is given next is told too (#4760). */
    away: boolean;
  }>();
  const sessionOf = (policy: BridgePolicy, recovery: StartRecovery) => {
    const remote = focused;
    return remote
      ? windowSession(remote.client, policy, false, () => retryRemote(remote), recovery)
      : local.session(policy, recovery);
  };
  const focus = (next: Remote | null) => {
    if (focused === next) return;
    // The same computer on a new session keeps its id, so no window opens its chat again by itself.
    const again = next !== null && focused?.id === next.id;
    focused = next;
    if (next) last = next;
    for (const held of sessions) {
      const open = again ? [...held.inner.openTasks()] : [];
      held.inner.dispose();
      held.inner = sessionOf(held.policy, held.recovery);
      if (held.away) held.inner.away?.(true);
      // Only the task the window shows is its own; the rest stay previews, read by no one (#4268).
      for (const key of open) {
        const preview = key !== held.reading && { preview: true as const };
        void held.inner.apply({ type: "openSession", key, ...preview }).catch(() => {});
      }
    }
    refresh();
  };

  /**
   * Each try by itself that failed is a new time for the next one (`retryAt`): the first after a
   * connection is a drop, which starts a wait of its own, and each later one a failed try. A try
   * that failed `giveUpMs` or more into the wait is the last by itself: the client then tries only
   * quietly, every `quietRetryMs`, and the card stays until one gets in. So it does at once where
   * its engine didn't show its key. While its engine restarts on its update, that has its own end.
   */
  const waited = (remote: Remote) => {
    const { client, wait, freshTried } = remote;
    const { status, retryAt, error } = client.state.connection;
    if (status === "connected") {
      remote.wait = null;
      remote.freshTried = false;
    } else if (status === "reconnecting" && retryAt !== null && retryAt !== remote.triedAt) {
      // What an earlier try found of its key is that try's: this one says why itself.
      const { gaveUp: _earlier, ...going }: MachineWait = wait ?? { since: now(), failed: 0 };
      const next = wait === null ? going : { ...going, failed: going.failed + 1 };
      remote.wait = next;
      const { keyFound } = remote;
      const otherKey = keyFound === "other" || keyFound === "none";
      const restarting = client.state.engineUpdate?.phase === "restarting";
      // One macOS holds back waits for the person, who is told where to allow it as soon as a join is.
      const limitMs =
        keyFound === "held-back"
          ? Math.min(giveUpMs, joinWaitMs)
          : restarting
            ? Infinity
            : giveUpMs;
      if (otherKey || (next.failed > 0 && now() - next.since >= limitMs)) {
        remote.wait = {
          ...next,
          gaveUp:
            keyFound === "held-back"
              ? { why: "unreachable", heldBack: true }
              : keyFound === null
                ? { why: "unreachable" }
                : { why: "key", found: keyFound },
        };
        queueMicrotask(() => {
          if (remotes.get(remote.id) !== remote || !remote.wait?.gaveUp) return;
          client.pause();
          clearTimeout(remote.quiet);
          remote.quiet = setTimeout(() => {
            if (remote.wait?.gaveUp) client.retry();
          }, quietRetryMs);
        });
      }
    } else if (status === "error") {
      const stopped =
        freshTried && error?.code !== DEVICE_SESSION_ENDED && error?.code !== "PROTOCOL_MISMATCH";
      remote.wait = {
        ...(wait ?? { since: now(), failed: 0 }),
        ...(stopped ? { stopped: true as const } : {}),
      };
    }
    if (status === "connected" || status === "error" || remote.wait?.gaveUp) remote.fresh = false;
    remote.triedAt = retryAt;
  };
  /**
   * Keeps the key of a computer added before the app kept one, from a connection that let this
   * device in as the engine it was paired with: the key its welcome named, once the same address
   * shows it on a connection that says nothing. One that doesn't is asked again on the next
   * connection, and goes on as before. This computer's own engine is known without it.
   */
  const learnKey = async (remote: Remote) => {
    const { client, kept } = remote;
    const { status, gatewayId, hello } = client.state.connection;
    const key = client.engineKey;
    if (status !== "connected" || key === null || gatewayId !== kept.engineId) return;
    if (kept.key !== undefined || isLoopback(kept.host) || remote.keyAsked === hello) return;
    remote.keyAsked = hello;
    if (!(await showsKey(open(engineUrl(kept.host), kept, key)))) return;
    if (closed || remotes.get(remote.id) !== remote || ended(remote)) return;
    const known = (each: KeptComputer) => ({ ...each, key });
    remote.kept = known(remote.kept);
    await keep((list) => list.map((each) => (isOf(remote)(each) ? known(each) : each)));
  };
  /**
   * Keeps how a computer on the local network is reached now: the way this connection came by, and
   * the others its welcome names. Nothing changes where that names another key.
   */
  const keepWays = (remote: Remote) => {
    const { client, kept, reached } = remote;
    if (kept.lan === undefined || reached === null || ended(remote)) return;
    if (client.state.connection.status !== "connected") return;
    const { pin } = kept.lan;
    const was = [kept.host, ...kept.lan.hosts];
    const hosts = waysIn(client.lan, pin, reached) ?? was.filter((each) => each !== reached);
    if (JSON.stringify([reached, ...hosts]) === JSON.stringify(was)) return;
    const now = (each: KeptComputer) => ({ ...each, host: reached, lan: { pin, hosts } });
    remote.kept = now(remote.kept);
    void keep((list) => list.map((each) => (isOf(remote)(each) ? now(each) : each))).catch(
      () => {},
    );
  };
  const startRemote = (kept: KeptComputer, fresh = false) => {
    const id = idOf(kept);
    const client = createEngineClient({
      device: kept.device,
      open: (url) => {
        remote.keyFound = null;
        const found = (what: Missed) => {
          remote.keyFound = what;
          if (what === "other" || what === "none" || remote.wait?.gaveUp?.why !== "key") return;
          const { gaveUp: _earlier, ...going } = remote.wait;
          remote.wait = going;
        };
        const { host, lan } = remote.kept;
        if (lan === undefined) return open(url, remote.kept, undefined, found);
        return lanSocket({
          hosts: [host, ...lan.hosts],
          open: (each, what) => open(engineUrl(each), remote.kept, undefined, what),
          reached: (each) => {
            remote.reached = each;
            found(null);
          },
          missed: found,
        });
      },
      here: (engineId) => runsHere(engineId, engineUrl(remote.kept.host)),
      fileLimits: ENGINE_SEND_LIMITS,
      shownComputer: (name) => shownComputer(name),
      showsFiles: true,
      showsMailFiles: true,
      showsT3Code: true,
      showsDrafts: true,
      showsNeedsPlan: true,
      showsWidgets: true,
      readsProgress: true,
      showsLimit: true,
      showsServiceWaits: true,
      showsWorkspaces: true,
      readsBack: true,
      readsRoutineFiles: true,
      liveness: true,
    });
    const remote: Remote = {
      id,
      kept,
      client,
      wait: { since: now(), failed: 0 },
      fresh,
      triedAt: null,
      retrying: false,
      freshTried: false,
      ending: false,
      keyFound: null,
      reached: null,
      keyAsked: 0,
      stop() {
        unsubscribe();
        clearTimeout(remote.quiet);
      },
    };
    remotes.set(id, remote);
    let retried = 0;
    const unsubscribe = client.store.subscribe(({ connection }) => {
      const { gatewayName, gatewayId, status } = connection;
      if (status === "connected" && remote.kept.engineId && gatewayId !== remote.kept.engineId) {
        remote.kept = { ...remote.kept, replaced: true };
        client.store.update(() => ({
          ...initialState,
          connection: {
            ...initialState.connection,
            status: "error",
            error: { code: DEVICE_SESSION_ENDED, message: "Another engine answered.", hint: null },
          },
        }));
        return;
      }
      waited(remote);
      if (ended(remote)) {
        // Kept, here and on disk, as not connected: only its own entry changes, while it is there.
        // One in use stays so until it is left, and the next launch opens on this computer.
        remote.stop();
        remote.kept = endedOf(remote.kept);
        const { replaced } = remote.kept;
        // One that engine ended dials no more. A message on its way waits for a new code (#8754),
        // or its own time.
        if (replaced) client.stop();
        const over = (each: KeptComputer) => ({ ...endedOf(each), ...(replaced && { replaced }) });
        if (!replaced) options.left?.(remote.kept, "there");
        void keep((list) => list.map((each) => (isOf(remote)(each) ? over(each) : each))).catch(
          () => {},
        );
      } else if (
        status === "connected" &&
        gatewayId &&
        (gatewayId !== remote.kept.engineId || (gatewayName && gatewayName !== remote.kept.name))
      ) {
        const named = { engineId: gatewayId, name: gatewayName || remote.kept.name };
        // A name of the person's that is its own now is none.
        const said = (kept: KeptComputer) => {
          const next = { ...kept, ...named };
          return calledBy(next, next.called ?? null, ownName(next));
        };
        remote.kept = said(remote.kept);
        void keep((list) => list.map((each) => (isOf(remote)(each) ? said(each) : each))).catch(
          () => {},
        );
      }
      keepWays(remote);
      if (status === "connected" && gatewayId && retried !== connection.hello) {
        retried = connection.hello;
        const here = remote.kept;
        void endings.then(() =>
          retryCodeRemovals(removals, open, here, gatewayId, revokeWaitMs, quit.signal),
        );
      }
      void endReplaced(remote);
      void learnKey(remote).catch(() => {});
      refresh();
    });
    // One whose session ended waits for a new code: nothing is dialled.
    if (kept.device.token !== "") void client.connect({ url: engineUrl(kept.host) });
    return remote;
  };

  const retryRemote = async (remote: Remote) => {
    if (remote.retrying || remote.wait?.stopped || ended(remote)) return;
    const { client, id, kept } = remote;
    remote.retrying = true;
    try {
      const settings = await client.savedSettings();
      if (remotes.get(id) !== remote) return;
      if (settings !== null) {
        if (remote.wait?.gaveUp) {
          remote.wait = { since: now(), failed: 0 };
          remote.triedAt = null;
        }
        client.retry();
        return;
      }
      const code = client.state.connection.error?.code;
      const saved = (await load().catch(() => [])).find(
        (item) => item.device.id === kept.device.id,
      );
      // Its name may have changed meanwhile, never its session.
      if (remotes.get(id) !== remote || remote.kept.device !== kept.device || ended(remote)) return;
      if (
        code === PAIR_CODE_REFUSED ||
        code === DEVICE_NAME_INVALID ||
        code === "AUTH_TOKEN_MISMATCH" ||
        !saved?.device.token ||
        !saved.device.id ||
        saved.device.token !== kept.device.token ||
        // One on the local network may have moved since.
        (saved.host !== kept.host && kept.lan === undefined) ||
        savedEngineUrl(saved.host, true) === null
      ) {
        remote.wait = { ...(remote.wait ?? { since: now(), failed: 0 }), stopped: true };
        refresh();
        return;
      }
      remote.freshTried = true;
      await client.connect({ url: engineUrl(saved.host) });
    } finally {
      remote.retrying = false;
    }
  };

  const revoke = (client: EngineClient, ...deviceIds: string[]) =>
    revokeDevice(client, deviceIds, revokeWaitMs);
  const isPast = ({ code }: EngineLink) => now() - (seen.get(code) ?? now()) > ENGINE_CODE_MS;
  /**
   * `pairByCode` with a link's code, one this host has seen (`see`), once the engine there showed
   * `key`; one that didn't was never given the code.
   */
  const pair = async (
    link: EngineLink,
    key: string | undefined,
    name: string,
    waits: Waits,
  ): Promise<Paired> => {
    const { url, code } = link;
    let found = null as Missed;
    const pin = pinOn(link);
    const paired = await pairByCode({
      removals,
      key,
      via: pin ? "lan" : link.loopback && background?.madeForHere?.(code) ? undefined : url,
      open: (address, kept, required = key) =>
        pin === undefined
          ? open(address, kept, required, (what) => (found = what))
          : lanSocket({
              hosts: [link.host],
              open: (host, what) =>
                open(engineUrl(host), { ...kept, lan: { pin, hosts: [] } }, undefined, what),
              missed: (what) => (found = what),
              again: true,
            }),
      deviceName,
      joinWaitMs,
      url,
      code,
      name,
      expired: () => isPast(link),
      here: (engineId) => runsHere(engineId, url),
      quit: quit.signal,
      waits,
      way: wayOf(link),
      leaves: (left) => (endings = Promise.all([endings, left])),
      revokeWaitMs,
    });
    if (!("refused" in paired) || paired.refused.kind !== "unreachable") return paired;
    if (found === "other" || found === "none")
      return { ...paired, refused: { kind: "key", name, found } };
    return pin === undefined
      ? paired
      : {
          ...paired,
          refused: {
            ...paired.refused,
            lan: true,
            ...(found === "held-back" && { heldBack: true }),
          },
        };
  };

  /**
   * The kept list, each computer on its own connection. One that comes once the app has started
   * shows its computers and moves nobody: the app stays on the computer it opened on. The list
   * still says which one was in use, for the next launch, until the person switches.
   */
  const atLaunch = listAtLaunch(load, (list, late) => {
    listed = list;
    inFile = new Set(listed.map((each) => each.device.id));
    for (const kept of listed) {
      const remote = startRemote(kept);
      last ??= remote;
      if (!late && kept.current && !ended(remote)) focused = remote;
    }
    refresh();
  });
  await atLaunch.within(listWaitMs);

  /**
   * Once `client` is connected, and with `reads` has its engine's list too, or can't be yet: its
   * error, or the join's wait gone by.
   */
  const settled = (client: EngineClient, reads = false) =>
    new Promise<void>((resolve) => {
      let stop = () => {};
      const end = () => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const check = () => {
        const { connection, discovery } = client.state;
        const isIn = connection.status === "connected" && (!reads || discovery.botsRead != null);
        if (isIn || connection.status === "error" || closed) end();
      };
      const timer = setTimeout(end, joinWaitMs);
      stop = client.store.subscribe(check);
      check();
    });

  /**
   * Lets go of `gone`, whose session had ended, once `by` can say what became of its messages. On
   * an engine with a team a new code may be another person's, so its session asks nothing.
   */
  const askAfter = async (gone: Remote, by: EngineClient) => {
    const { id } = gone.kept.device;
    await settled(by, true);
    const { connection, discovery } = by.state;
    const asks =
      connection.status === "connected" && discovery.botsRead != null && !connection.ownersAlone;
    letGo(id, asks && (await endedBy(by, id).catch(() => false)) ? by : null);
  };

  /**
   * A setup code's add. The pairing there comes first; then its one write, which adds its entry
   * and changes nothing else: which computer is in use stays as it is. A write that fails lets go
   * of the session just made there and touches nothing else. Once it landed, the new computer is
   * kept here, and `open` switches to it, as the Switch button does, unless it took the place of the
   * computer in use and is that already, or was pasted on the page of one that isn't in use
   * (`homeId`).
   */
  const add = async (
    text: string,
    open: (homeId: string) => boolean | Promise<boolean>,
    inUse: (homeId: string) => boolean,
    homeId?: string,
    waits: Waits = setup.waits,
    listed: string | null = null,
    first?: (homeId: string, client: EngineClient) => void,
  ): Promise<OtherComputerAnswer> => {
    const link = parseEngineLink(text);
    if (link === null) return { kind: "invalid" };
    // The kept list first: this computer may be in it, and the code is good only once.
    if (!atLaunch.here) await atLaunch.ready.catch(() => {});
    if (!atLaunch.here) return { kind: "failed", name: computerOf(link.host) };
    // Read in the change's own turn: one removed before it is never made again.
    const asked = homeId === undefined ? null : (remotes.get(homeId) ?? null);
    if (homeId !== undefined && asked === null) return { kind: "gone" };
    see(link.code);
    // The app runs on this Mac's background engine: its session there is no computer of the list.
    if (local.joined && background?.enter && isOnItself(link))
      return background.enter(link, waits, () => isPast(link));
    // A link from an engine that names no key: the one known of the computer there, if there is one.
    const pin = pinOn(link);
    const key =
      pin ??
      link.key ??
      [...remotes.values()].find(({ kept }) => kept.host === link.host)?.kept.key;
    const outcome = await pair(link, key, computerOf(link.host), (wait) => {
      setupWaited ||= wait !== null;
      waits(wait);
    });
    if ("refused" in outcome) return outcome.refused;
    seen.delete(link.code);
    const { device, engineId } = outcome;
    if (engineId === listed) {
      await outcome.discard();
      return { kind: "failed", name: computerOf(link.host) };
    }
    const kept: KeptComputer = {
      host: link.host,
      device,
      engineId,
      ...(key !== undefined && !link.loopback && { key }),
      ...(pin !== undefined && { lan: { pin, hosts: [] } }),
      name: null,
      current: false,
    };
    return place(kept, outcome, open, inUse, asked, homeId, first);
  };
  /**
   * The rest of an add, for the session `kept` there: `made` is the connection that made it just
   * now, or null for one this app had already, which stays as it is when the write fails.
   */
  const place = async (
    kept: KeptComputer,
    made: Extract<Paired, { client: EngineClient }> | null,
    open: (homeId: string) => boolean | Promise<boolean>,
    inUse: (homeId: string) => boolean,
    asked: Remote | null = null,
    homeId?: string,
    first?: (homeId: string, client: EngineClient) => void,
  ): Promise<OtherComputerAnswer> => {
    const { host, device, engineId, lan } = kept;
    // A second code for the same engine at the same address replaces only that pairing, where it
    // is in the list: an engine id alone doesn't say it is the same computer. It does for one whose
    // session ended, which may have moved, and so does the address for one that never said its
    // engine. This Mac's background engine is at this Mac's own address, whatever its port.
    const listedNow = [...(asked === null ? [] : [asked]), ...remotes.values()];
    // One on the local network is at any of its addresses there, by the key it shows at each.
    const at = ({ kept }: Remote) =>
      kept.host === host ||
      (kept.lan !== undefined && kept.lan.pin === lan?.pin) ||
      (isHere(kept) && isLoopback(kept.host) && isLoopback(host));
    const before =
      listedNow.find((each) => each.kept.engineId === engineId && at(each)) ??
      listedNow.find(
        (each) =>
          ended(each) &&
          (each.kept.engineId === undefined
            ? each.kept.host === host
            : each.kept.engineId === engineId),
      ) ??
      null;
    const was =
      before === null
        ? "new"
        : before.client.state.connection.status === "connected"
          ? "connected"
          : "away";
    // Connected again: the same computer in the list, by its id and its name, so what is kept by
    // that id here, as a bot's notifications off, stays its own.
    if (before !== null) {
      kept.id = before.id;
      kept.name = before.kept.name;
      const toEnd = [
        ...(before.kept.toEnd ?? []),
        ...(ended(before) ? [] : [before.kept.device.id]),
      ];
      if (toEnd.length > 0) kept.toEnd = toEnd;
    }
    // From now on, not from the write: its connection may be found gone meanwhile.
    // One whose session had ended was found by its engine's id: its messages are asked about only
    // where that shows the key kept for it, or without one is where it was.
    const asks = before !== null && ended(before);
    const known = before?.kept.lan?.pin ?? before?.kept.key;
    const isIts = (its: Remote) =>
      known === undefined ? at(its) : known === (lan?.pin ?? kept.key);
    const over = before === null || (asks && !isIts(before)) ? null : replacing(before.client);
    let wasCurrent = false;
    try {
      await keep((list) => {
        const old = before === null ? undefined : list.find(isOf(before));
        // The computer in use stays in use: a fresh code for it, as its ended card asks, is it.
        wasCurrent = (old?.current ?? false) || (before !== null && focused === before);
        // The same computer keeps the person's name for it, as it is now.
        if (old?.called !== undefined) kept.called = old.called;
        const mine = { ...kept, current: wasCurrent };
        return old === undefined
          ? [...list, mine]
          : list.map((each) => (each === old ? mine : each));
      });
    } catch {
      over?.(null);
      if (made && before?.kept.device.id !== device.id) await made.discard();
      else {
        made?.kept();
        made?.client.stop();
      }
      return { kind: "failed", name: computerOf(host) };
    }
    // Written: the new entry is kept here, on a connection of its own.
    made?.kept();
    made?.client.stop();
    // Written while the app quits: kept for the next launch, and nothing more happens here or there.
    if (closed) {
      over?.(null);
      return { kind: "connected" };
    }
    const gone = before !== null && remotes.get(before.id) === before ? before : null;
    if (gone) {
      // The new one takes its place in the list, by its id.
      gone.stop();
      if (over === null) gone.client.stop();
      else replaced.set(gone.kept.device.id, { homeId: gone.id, client: gone.client, over });
    } else over?.(null);
    const added = startRemote({ ...kept, current: wasCurrent }, true);
    if (last === null || last === gone) last = added;
    if (gone && asks && over !== null) void askAfter(gone, added.client);
    if (before === null) first?.(added.id, added.client);
    if (gone && focused === gone) focus(added);
    else refresh();
    // In use already, whatever its new connection does next. A machine over SSH may be in use over
    // it, so it is asked of whoever knows that.
    const its = homeId === undefined || added.id === homeId;
    if (its && focused === added && inUse(added.id)) return { kind: "connected" };
    await settled(added.client);
    // From a computer's page, only that one is ever left: in use, with its session still ended, or
    // still not showing its key.
    const stopped = asked !== null && (ended(asked) || asked.wait?.gaveUp?.why === "key");
    const switches = asked === null || (!its && stopped && inUse(asked.id));
    const opened = !switches || (!setupWaited && (await open(added.id)));
    // It answers once the switch's own write has landed too.
    await written();
    if (!opened)
      return {
        kind: "added",
        name: nameOf(added),
        homeId: added.id,
        ...(setupWaited && { waited: true }),
      };
    // The code is used up and the session kept, so it is no failure: its client goes on trying.
    const connecting = added.client.state.connection.status !== "connected";
    if (!its) {
      const [name, listed] = [insideOf(added), nameOf(added)];
      return {
        kind: "another",
        name,
        ...(listed !== name && { listed }),
        was,
        ...(connecting && { connecting }),
      };
    }
    return connecting && !switches
      ? { kind: "connecting", name: nameOf(added) }
      : { kind: "connected" };
  };

  let setupBy: string | null = null;
  let setupRemoval = false;
  let setupWait: Parameters<Waits>[0] = null;
  let setupWaited = false;
  /** Once the change that runs is over. */
  let setupOver: Promise<unknown> = Promise.resolve();
  /** The window that pressed for the change that runs is gone. */
  let setupLeft = false;
  const setup: Setup = {
    get by() {
      return setupBy;
    },
    get removal() {
      return setupBy !== null && setupRemoval;
    },
    get join() {
      return setupWait?.join ?? null;
    },
    get waited() {
      return setupWaited;
    },
    waits(wait) {
      setupWait = wait;
      setupWaited ||= wait !== null;
      if (wait !== null && setupLeft) return wait.cancel();
      refresh();
    },
    async cancel() {
      if (setupWait === null) return false;
      setupWait.cancel();
      await setupOver;
      return true;
    },
    leave() {
      // One that no window pressed for is another's.
      if (!setupBy) return;
      setupLeft = true;
      setupWait?.cancel();
    },
    run(by, operation, removal = false) {
      if (setupBy !== null || closed) return null;
      setupBy = by ?? "";
      setupRemoval = removal;
      setupLeft = false;
      setupWaited = false;
      let freed = false;
      const free = () => {
        if (freed) return;
        freed = true;
        setupBy = null;
        setupRemoval = false;
      };
      refresh();
      const over = operation(free).finally(() => {
        const held = !freed;
        free();
        if (held) refresh();
      });
      setupOver = over.catch(() => {});
      return over;
    },
  };
  /** The computer whose removal waits for its write: a quit leaves its client to that removal. */
  let leaving: Remote | null = null;
  const stop = () => {
    closed = true;
    quit.abort();
    atLaunch.giveUp();
    unfollow();
    background?.follow(() => {});
    for (const remote of remotes.values()) {
      remote.stop();
      if (remote !== leaving) remote.client.stop();
    }
    // Not let go: the next launch reads them as the disk has them.
    for (const deviceId of [...replaced.keys()]) letGo(deviceId, null);
  };

  const runtime: OtherComputerRuntime = {
    client: {
      store,
      get state() {
        return store.get();
      },
      handlingEvent: () => current().handlingEvent(),
      start: async () => {},
      stop,
      connect: async () => {},
      savedSettings: async () => null,
    },
    info: local.info,
    policy: local.policy,
    session(policy, recovery = createStartRecovery()) {
      const held = {
        inner: sessionOf(policy, recovery),
        policy,
        recovery,
        reading: null as string | null,
        away: false,
      };
      sessions.add(held);
      return {
        apply(command) {
          if (command.type === "openSession") {
            if (command.preview !== true) held.reading = command.key;
            else if (held.reading === command.key) held.reading = null;
          } else if (command.type === "closeSession" && held.reading === command.key)
            held.reading = null;
          return held.inner.apply(command);
        },
        openTasks: () => held.inner.openTasks(),
        away(on) {
          held.away = on;
          held.inner.away?.(on);
        },
        present: (key) => held.inner.present?.(key),
        dispose() {
          sessions.delete(held);
          held.inner.dispose();
        },
      };
    },
    handedFile: (stamp, taskId, fileId) =>
      current() === localClient
        ? local.handedFile(stamp, taskId, fileId)
        : handedForSave(current(), stamp, taskId, fileId),
    workFile: (stamp, file) =>
      current() === localClient
        ? local.workFile(stamp, file)
        : workFileForSave(current(), stamp, file),
    reattach: (engine) => local.reattach(engine),
    detach: (diskFull) => local.detach(diskFull),
    async stop() {
      stop();
      await runtime.written();
      await local.stop();
    },

    read(text) {
      if (isNewerLink(text)) return { kind: "newer" };
      const link = parseEngineLink(text);
      if (link === null) return { kind: "invalid" };
      see(link.code);
      return isOnItself(link)
        ? { kind: "read", host: link.host, here: false, there: true }
        : {
            kind: "read",
            host: link.host,
            here: link.loopback,
            ...(pinOn(link) !== undefined && {
              lan: true,
              ...(mayAsk && { asks: true }),
            }),
          };
    },
    madeHere: (link) => showsKey(open(link.url, {}, link.key)),
    isPast,
    async connect(text, by, homeId, waits) {
      const link = parseEngineLink(text);
      if (link === null) return { kind: "invalid" };
      // One setup at a time across the app: a press while one runs changes nothing.
      return (
        setup.run(by, () =>
          add(
            text,
            (id) => runtime.useBotHome(id),
            (id) => store.get().botHomeId === id,
            homeId,
            waits,
          ),
        ) ?? codeBusy(computerOf(link.host), homeId)
      );
    },
    async use(computer) {
      const next = computer === "this" ? null : remembered();
      if (isInUse(next) || (next && ended(next))) return;
      focus(next);
      await keepFocus(next);
    },
    useBotHome(homeId) {
      const next = homeId === localId ? null : remotes.get(homeId);
      if (next === undefined) return false;
      const { status, gatewayId } = (next?.client ?? localClient).state.connection;
      if (status !== "connected" || !gatewayId) return false;
      if (!isInUse(next)) {
        focus(next);
        void keepFocus(next).catch(() => {});
      }
      return store.get().botHomeId === homeId && store.get().connection.status === "connected";
    },
    async retryBotHome(homeId) {
      const remote = remotes.get(homeId);
      if ((remote?.client ?? localClient).state.connection.status === "connected") return;
      if (remote) return retryRemote(remote);
      if (homeId !== localId) return;
      const session = local.session({});
      try {
        await session.apply({ type: "retry" });
      } finally {
        session.dispose();
      }
    },
    async forget(homeId) {
      // One change at a time: a press while another runs changes nothing.
      const forgetting = setup.run(
        undefined,
        async (free) => {
          const remote = homeId === undefined ? remembered() : remotes.get(homeId);
          if (!remote) return NOT_FOUND;
          // The write first: until it landed, nothing of the computer changes here or there.
          leaving = remote;
          const out = await keepWithout(remote).catch(() => false);
          leaving = null;
          if (!out) {
            if (closed) remote.client.stop();
            return SAVE_FAILED;
          }
          options.left?.(remote.kept, "here");
          // Written. Its session there may have ended meanwhile: the removal wins.
          remote.stop();
          if (remotes.get(remote.id) === remote) remotes.delete(remote.id);
          if (last === remote) last = null;
          if (focused === remote) focus(null);
          // Done here: letting go there, last, holds no other change back.
          free();
          refresh();
          const { toEnd = [], device } = remote.kept;
          for (const [deviceId, old] of replaced)
            if (old.homeId === remote.id) letGo(deviceId, null);
          if (ended(remote)) remote.client.stop();
          else await revoke(remote.client, ...toEnd, device.id);
          return REMOVED;
        },
        true,
      );
      return (await forgetting) ?? BUSY;
    },
    async savePairing(homeId) {
      const remote = remotes.get(homeId);
      if (closed || !remote || ended(remote)) return false;
      const id = remote.kept.device.id;
      if (inFile.has(id)) return true;
      // Read the current list inside the write queue. A removal that got there first must stand.
      const saved = await keep((list) => [...list]).catch(() => false);
      return saved && inFile.has(id) && remotes.get(homeId) === remote;
    },
    async rename(homeId, name, was, replaced) {
      if (closed || !remotes.has(homeId)) return NOT_FOUND;
      let found = false;
      let stands = true;
      const change = (each: KeptComputer) => calledBy(each, name, ownName(each));
      try {
        await keep((list) =>
          list.map((each) => {
            if (idOf(each) !== homeId) return each;
            found = true;
            stands = nameStands(each, name, was);
            if (stands) replaced?.(each.called ?? null);
            return stands ? change(each) : each;
          }),
        );
      } catch {
        return SAVE_FAILED;
      }
      const remote = remotes.get(homeId);
      if (!found || remote === undefined) return NOT_FOUND;
      if (!stands) return NAME_CHANGED;
      remote.kept = change(remote.kept);
      refresh();
      return RENAMED;
    },
    async written() {
      await written();
      await endings;
      await withinRemovalWait(revokeWaitMs, () => removals.flush());
    },
    atLaunch,
    setup,
    addCode: add,
    async addKept(session) {
      if (!atLaunch.here) await atLaunch.ready.catch(() => {});
      while (!closed) {
        const adding = setup.run(undefined, async () => {
          const kept = session();
          if (kept === null) return false;
          const inUse = (id: string) => store.get().botHomeId === id;
          const placed = await place({ ...kept, current: false }, null, () => false, inUse);
          return placed.kind !== "failed";
        });
        if (adding !== null) return adding;
        await setupOver;
      }
      return false;
    },
    local: localClient,
    homeClients() {
      const clients = new Map([[localId, localClient]]);
      for (const remote of remotes.values())
        if (!ended(remote)) clients.set(remote.id, remote.client);
      return clients;
    },
    removalHome(engineId, key, via) {
      if (
        local.joined?.engineId === engineId &&
        localClient.engineKey === key &&
        (via === undefined || background?.retriesHere?.(via))
      )
        return localId;
      for (const { id, kept, client } of remotes.values()) {
        if (kept.engineId !== engineId || (kept.lan?.pin ?? kept.key ?? client.engineKey) !== key)
          continue;
        const route = kept.lan ? "lan" : engineUrl(kept.host);
        if (via === route) return id;
        // The background engine retries each loopback name on its current port, using
        // the exact address the code specified. Only the notice shares a page.
        if (
          isHere(kept) &&
          (via === undefined || (background?.retriesHere?.(route) && background.retriesHere(via)))
        )
          return id;
      }
      return undefined;
    },
    pairings() {
      const pairings = new Map<string, string>();
      for (const remote of remotes.values())
        if (!ended(remote)) pairings.set(remote.id, remote.kept.device.id);
      return pairings;
    },
    devicesOn() {
      if (focused === null) {
        const self = local.joined?.device() ?? null;
        return {
          client: localClient,
          self,
          ...(self !== null && { thisMac: { homeId: localId } }),
        };
      }
      if (ended(focused)) return null;
      const { client, id, kept } = focused;
      // Its id alone is what an engine says. At this Mac's own address the app's sockets open only at
      // the engine its control socket names (`dialSameComputer`).
      const here = isHere(kept) && isLoopback(kept.host);
      return { client, self: kept.device.id, ...(here && { thisMac: { homeId: id } }) };
    },
    async phoneCode() {
      // The app open on this Mac's background engine has no computer in use beside it.
      const own = focused === null && local.joined ? localClient : null;
      const remote = focused?.client ?? own;
      if (remote?.state.connection.status !== "connected") return { kind: "failed" };
      // This app reaches that engine at an address no phone can use: it asks for one that a phone can.
      const here = own !== null || (focused !== null && isHere(focused.kept));
      const phone = here && remote.state.connection.phoneCodes === true;
      try {
        const made = (await remote.call("device.code.create", phone ? { phone } : {})) as {
          code: string;
          host: string;
          expiresAt: number;
          pin?: string;
          key?: string;
          waitsForMark?: boolean;
        };
        return {
          kind: "made",
          link: engineLink(made.host, made.code, made.pin, made.key),
          expiresAtMs: made.expiresAt,
          ...(made.waitsForMark === true && { waitsForMark: true }),
        };
      } catch (error) {
        const port = takenPort(error);
        if (port !== undefined) return { kind: "port-taken", port };
        const listens = remote.state.connection.lan?.listening === true;
        if (listens && error instanceof EngineRefusal && error.reason === NO_PHONE_HOST)
          return { kind: "no-network" };
        return keyMissing(error) ?? markMissing(error) ?? { kind: "failed" };
      }
    },
  };
  return runtime;
}
