// A bot's change to the person's computers, carried out by their own Mac app (#3873). The list of
// computers, the SSH runs and the codes are the app's, never the engine's: the engine hands one
// request to one of the owner's apps that said it carries them, and reads back what that app did.
// The app decides what it does; the engine only asks. Nothing of a request is written to the record:
// it lives while the call that made it waits, so no restart of either side can carry it out again.

import { randomBytes, randomUUID } from "node:crypto";
import { cleanText } from "@clawtrate/agents";
import { isDeviceName } from "./wire/frames.ts";

/** What a bot may ask an app to do with its computers. The app keeps its own list of these. */
export const COMPUTER_ACTIONS = [
  "list",
  "connect-again",
  "rename",
  "find",
  "add",
  "removal",
  "remove",
  "forget",
  "ask-add",
  "ask-remove",
] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];
/** What an app that says it carries requests, and doesn't name which, carries: the first two. */
export const UNNAMED_ACTIONS: readonly ComputerAction[] = ["list", "connect-again"];

/** The most computers one list answer names, of each kind. */
export const MAX_LISTED_COMPUTERS = 64;
/** The most characters of a computer's name in an answer. */
export const COMPUTER_NAME_CHARS = 60;
/** The most characters of a computer's whole name, as an app lists it: the app's own limit. */
export const WHOLE_NAME_CHARS = 286;
/** The most characters of a computer's id in a request or an answer. */
export const COMPUTER_ID_CHARS = 128;
const COMPUTER_ID = /^[A-Za-z0-9._:-]+$/;
/** Where `ssh` goes for a computer, as an app says it: a host, with a user or a port where it has one. */
const ADDRESS = /^[A-Za-z0-9_.:@[\]-]{1,300}$/;
/** The most ids the engine keeps for one app's computers; past it, the oldest go. */
export const MAX_KEPT_IDS = 4 * MAX_LISTED_COMPUTERS;
/** The most messages whose app the engine remembers; past it, the oldest go. */
export const MAX_HEARD = 1024;
/** `ComputerCarrier.from` of the app on the engine's own computer. */
export const THIS_COMPUTER = "local";

/**
 * One request, as the app is sent it: never more than an action, one of the app's own ids, and for
 * a rename the name, null for the computer's own. `was`, for an Undo alone: the person's name for
 * it that must still stand, null for none. `found`, for a find and an add: a name the app's list
 * gave of a computer it finds, which the app looks up in a list of its own. `address`, for an add
 * the person was asked about: what the app gave of it for the card, which must still be so. `kind`,
 * for a remove: how the computer was added, which decides what a removal does, as the card said it.
 * `here`, for a removal's lookup: that `forget` is what may follow, so it says if that is offered.
 * An app on another computer gets only `ask-add` and `ask-remove` for a change like that, with the
 * name the bot gave as `found`: it asks the person itself. For a removal of a computer that app
 * listed, `computer` is its own id for it too. `withdraw`, with the id of such a request, says that
 * nobody waits for it any more; it has no answer of its own.
 */
export interface ComputerRequest {
  requestId: string;
  action: ComputerAction | "withdraw";
  computer?: string;
  name?: string | null;
  was?: string | null;
  found?: string;
  address?: string;
  kind?: ComputerKind;
  here?: true;
}

/** How a computer was added. Only from one added over SSH does a removal take Clawtrate off. */
export type ComputerKind = "ssh" | "code";

/** Where an add stopped: at one of the app's own steps, at the longest it may take, or in the app. */
export const NOT_ADDED_STEPS = [
  "reach",
  "look",
  "install",
  "keep-running",
  "connect",
  "time",
  "app",
] as const;
export type NotAddedStep = (typeof NOT_ADDED_STEPS)[number];

/** A computer added, as the app shows it then. `bots`: how many it has, once the app read them. */
export interface ComputerAdded {
  name: string;
  connected: boolean;
  bots?: number;
}

/** A computer an app finds and doesn't list: its name in that app's list, and where `ssh` goes for it. */
export interface ComputerFound {
  name: string;
  address: string;
}

/**
 * What removing a computer would do, as its app says it before the person is asked. `ownName`: its
 * own, where the person called it something else. `shown`: the app shows its bots now. `alike`:
 * another of its computers is called that too, so the name doesn't say which one is meant.
 * `failed`, only where it was asked `here`: where its Remove stopped there, so its page offers to only
 * take it off the app's list; `unknown` too when an earlier one got no answer and none since showed
 * that Clawtrate is there.
 */
export interface ComputerRemoval {
  name: string;
  kind: ComputerKind;
  ownName?: string;
  shown?: true;
  alike?: true;
  failed?: NotRemovedStop;
}

/**
 * Where a removal stopped: only the app's list couldn't be written, the computer wasn't reached,
 * Clawtrate was stopped there and not deleted, nothing was taken off, or it isn't known.
 */
export const NOT_REMOVED_STOPS = ["list", "unknown", "reach", "half", "there"] as const;
export type NotRemovedStop = (typeof NOT_REMOVED_STOPS)[number];

/** What a computer is called in an app: as it shows it, and the person's own name for it, if any. */
export interface ComputerCalled {
  name: string;
  called: string | null;
}

/** A computer as an app keeps it, in words that outlive a connection: which app, and its own id. */
export interface ComputerPlace {
  /** Where that app's messages come from (`ComputerCarrier.from`). */
  app: string;
  computer: string;
}

/** A computer as an answer lists it: an id, its name, how it was added, and whether it is reached. */
export interface ListedComputer {
  id: string;
  name: string;
  kind: ComputerKind;
  connected: boolean;
}

/** What an app answered, after the engine checked its shape. */
export type ComputerAnswer =
  | { listed: ListedComputer[]; found?: string[] }
  /** `needs-person`: it stopped where only the person can go on, such as a password or a new key. */
  | { outcome: "connected" | "not-connected"; name: string }
  /** `installed`, for an add alone: Clawtrate was put there before it stopped. */
  | { outcome: "needs-person"; name: string; installed?: true }
  /**
   * Still not connected, and the app shows no reason: `answered`, the computer did, but wasn't
   * connected; `trying`, the app keeps trying by itself.
   */
  | { outcome: "away"; name: string; answered: boolean; trying: boolean }
  /** A rename, made: what it was called, and what it is called now. The same when it was already. */
  | { renamed: { from: ComputerCalled; to: ComputerCalled } }
  /** The app couldn't write the new name: it is called what it was. */
  | { outcome: "not-saved"; name: string }
  /** A computer an add names, before it is asked about. */
  | { found: ComputerFound }
  /** An add, done; one the app lists already; and one that stopped, where. */
  | { added: ComputerAdded }
  | { outcome: "already"; name: string }
  | { outcome: "not-added"; name: string; step: NotAddedStep }
  /** What a removal would do; one that was made; and one that wasn't finished, where it stopped. */
  | { removal: ComputerRemoval }
  | { removed: { name: string; kind: ComputerKind } }
  | { outcome: "not-removed"; name: string; stop: NotRemovedStop }
  /**
   * The app wouldn't: an action it doesn't carry, an id it doesn't list or a name it doesn't find,
   * one already running, to connect one again, one it tried for an engine elsewhere less than a
   * minute ago, to undo a rename, a name that was changed again since, an add of a computer whose
   * address isn't what the person was asked about, a removal that would do something else than they
   * were told, an add or a removal asked by an engine on another computer (`elsewhere`), or one the
   * person would be asked about there while another question still waits (`asking`).
   */
  | { refused: Refused }
  /** How an app's own question to the person ended, and nothing else of it. */
  | { asked: AskedEnd };
type Refused =
  | "not-allowed"
  | "not-found"
  | "busy"
  | "too-soon"
  | "changed"
  | "elsewhere"
  | "asking";

/** `not-done`: the person allowed it, and it didn't work. No answer in time is `declined` too. */
export type AskedEnd = "done" | "declined" | "not-done";

/**
 * What the words call the computer of the person's app where the engine has no name for it: it isn't
 * told that app's system. The bots' computer runs the engine, so "app" tells the two apart. Never
 * "the computer you're using": the person may write from an iPhone.
 */
export const APPS_COMPUTER = "the computer with the Clawtrate app";
/**
 * That app itself: on the computer the engine calls `mac`, where it has a name for it. `whose`:
 * "their" in a sentence that tells a bot what the person does, where "your" would be the bot's.
 */
export const clawtrateOn = (mac: string | undefined, whose: "your" | "their" = "your"): string =>
  mac === undefined ? `the Clawtrate app on ${whose} computer` : `Clawtrate on ${mac}`;
/** The same, at the start of a sentence. */
export const startClawtrateOn: typeof clawtrateOn = (mac, whose) =>
  clawtrateOn(mac, whose).replace(/^the/, "The");

/** How a request ended, for the tool to word. `mac` names the computer of the app asked, if known. */
export type ComputerOutcome =
  /** No owner's app that carries requests is connected; `older`, one that can't is. */
  | { kind: "no-app"; mac: string | undefined; older?: true }
  | { kind: "answered"; answer: ComputerAnswer; mac: string | undefined }
  /** The app's connection went before it answered: whether it was done is not known. */
  | { kind: "gone"; mac: string | undefined }
  /** The id isn't one the engine gave, or the app that listed it has gone: list again. */
  | { kind: "unknown-id" }
  /** The call ended first: its turn stopped or ended, or it was given up. */
  | { kind: "ended" };

/** One connection that carries requests, as the engine server knows it. */
export interface ComputerCarrier {
  /** The app on the engine's own computer, by the owner's credential on loopback. */
  readonly local: boolean;
  /** Where its messages come from: a device's id, or `THIS_COMPUTER`. */
  readonly from: string;
  /** Whether it may carry one now: still the owner's, by the server's own checks. */
  eligible(): boolean;
  /** Whether its app said it carries `action`: an older one is never sent one it doesn't know. */
  carries(action: ComputerAction): boolean;
  /** Its computer's name as the engine has it, for the words; never what a request said. */
  name(): string | undefined;
  send(request: ComputerRequest): void;
}

export interface ComputerRequests {
  /** Adds a carrier; what it returns takes it away again, as its connection closes. */
  join(carrier: ComputerCarrier): () => void;
  /**
   * Answers the request `requestId` from `carrier`: false unless that request is waiting, was sent
   * to that carrier, and it may still carry one: else its answer isn't read, and it reads as gone.
   * Only the first answer counts.
   */
  answer(carrier: ComputerCarrier, requestId: unknown, answer: unknown): boolean;
  /**
   * Remembers that the ids `made` by a client's message came from `from`, in memory only: after a
   * restart, `ask` goes by its other choices.
   */
  heard(made: readonly string[], from: string): void;
  /** Where the newest of `words` known to it came from (`heard`). */
  cameFrom(words: readonly string[]): string | undefined;
  /**
   * Asks a carrier, and resolves once it answers, goes, or `signal` aborts. `list` goes to the app
   * the newest of `words` (a turn's message ids, newest first) came from, else the local owner's
   * app, else the newest; any other action names a computer by an id a list gave, and goes only to
   * the app that listed it. The ids in an answer are the engine's own.
   */
  ask(
    action: ComputerAction,
    computer: string | undefined,
    signal: AbortSignal,
    words?: readonly string[],
  ): Promise<ComputerOutcome>;
  /**
   * Has the app that listed `computer`, an id of the engine's own, call it `name`. Once it was sent,
   * only its answer or its connection's end settles it: what an app did is never left unsaid.
   */
  rename(computer: string, name: string): Promise<ComputerOutcome>;
  /**
   * Has the app at `place` call that computer `name` again, null for its own name, while it is
   * still called `was` there. `no-app` while that app isn't connected or may carry nothing.
   */
  renameBack(
    place: ComputerPlace,
    name: string | null,
    was: string | null,
  ): Promise<ComputerOutcome>;
  /**
   * Has the app an add would go to look up the computer it finds as `found`, and say where `ssh`
   * goes for it. It changes nothing.
   */
  find(found: string, words: readonly string[], signal: AbortSignal): Promise<ComputerOutcome>;
  /**
   * Has the app a list would go to (`ask`) add the computer it finds as `found`, only while `ssh`
   * goes to `address` for it where one is given. As a rename, once it was sent only its answer or
   * its connection's end settles it: the add goes on in the app.
   */
  add(found: string, words: readonly string[], address?: string): Promise<ComputerOutcome>;
  /** How `add` would end now without asking any app; undefined when it would be sent. */
  cantAdd(words: readonly string[]): ComputerOutcome | undefined;
  /**
   * Has the app that listed `computer`, an id of the engine's own, say what removing it would do.
   * It changes nothing. `here`: what only taking it off the app's list would (`forget`).
   */
  removal(computer: string, signal: AbortSignal, here?: boolean): Promise<ComputerOutcome>;
  /**
   * Has that app remove it, only while that does what a removal of a computer of that `kind` does.
   * As an add, once it was sent only its answer or its connection's end settles it.
   */
  remove(computer: string, kind: ComputerKind): Promise<ComputerOutcome>;
  /**
   * Has that app only take it off its list, with Clawtrate left on it: only while its page offers
   * that, after a Remove that failed. Settled as `remove` is.
   */
  forget(computer: string): Promise<ComputerOutcome>;
  /**
   * Whether the app a change to `computer` would go to is on another computer than this engine: such
   * an app asks the person itself (`askThere`). `computer`: an id of the engine's own; anything else
   * goes by `words`, as an add does.
   */
  isElsewhere(words: readonly string[], computer?: string): boolean;
  /**
   * Has that app ask the person to add or remove the computer `named`: an id of the engine's own, or
   * a name. Once it was sent, only its answer or its connection's end settles it; `signal` takes a
   * question away that isn't answered yet, and it is answered as declined.
   */
  askThere(
    action: "ask-add" | "ask-remove",
    named: string,
    words: readonly string[],
    signal: AbortSignal,
  ): Promise<ComputerOutcome>;
  /** Where the computer is kept that the engine's own id `computer` stands for, as `nameOf` finds it. */
  placeOf(computer: string): ComputerPlace | undefined;
  /**
   * What the app that listed `computer`, an id of the engine's own, last called it; undefined for an
   * id no list gave, or whose app has gone or may carry nothing now.
   */
  nameOf(computer: string): string | undefined;
  /** Whether the app on the engine's own computer is connected, where the owner marks a device. */
  appHere(): boolean;
  /**
   * Tells it how to find an owner's app connected here that can't carry requests, by its computer's
   * name: the engine server's own look at its connections.
   */
  olderApp(find: () => { mac: string | undefined } | undefined): void;
}

/** A computer's id as an app gives it and as a request names it. */
const isComputerId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= COMPUTER_ID_CHARS && COMPUTER_ID.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` has exactly these keys, each optional one being absent or present. */
const keysAre = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

const nameOf = (value: unknown, max = COMPUTER_NAME_CHARS): string | undefined => {
  if (typeof value !== "string") return undefined;
  const name = cleanText(value, max);
  return name === "" ? undefined : name;
};

/** What a computer is called, checked: the person's own name for it exactly as the app has it. */
const calledOf = (value: unknown): ComputerCalled | undefined => {
  if (!isRecord(value) || !keysAre(value, ["name", "called"])) return undefined;
  const { called } = value;
  const name = nameOf(value.name);
  if (name === undefined || (called !== null && !isDeviceName(called))) return undefined;
  return { name, called };
};

/** The most bots an answer may say a computer has. */
const MAX_BOTS_SAID = 100_000;

const addedOf = (value: unknown): ComputerAdded | undefined => {
  if (!isRecord(value) || !keysAre(value, ["name", "connected"], ["bots"])) return undefined;
  const { connected, bots } = value;
  const name = nameOf(value.name);
  if (name === undefined || typeof connected !== "boolean") return undefined;
  if (bots === undefined) return { name, connected };
  return Number.isInteger(bots) && (bots as number) >= 0 && (bots as number) <= MAX_BOTS_SAID
    ? { name, connected, bots: bots as number }
    : undefined;
};

const isKind = (value: unknown): value is ComputerKind => value === "ssh" || value === "code";

const REMOVAL_FACTS = ["ownName", "shown", "alike", "failed"];
const removalOf = (value: unknown): ComputerRemoval | undefined => {
  if (!isRecord(value) || !keysAre(value, ["name", "kind"], REMOVAL_FACTS)) return undefined;
  const { kind, shown, alike } = value;
  const failed = NOT_REMOVED_STOPS.find((each) => each === value.failed);
  const [name, ownName] = [nameOf(value.name), nameOf(value.ownName)];
  if (name === undefined || !isKind(kind)) return undefined;
  if ([shown, alike].some((each) => each !== undefined && each !== true)) return undefined;
  if (value.failed !== undefined && failed === undefined) return undefined;
  if (value.ownName !== undefined && ownName === undefined) return undefined;
  return {
    ...{ name, kind },
    ...(ownName !== undefined && { ownName }),
    ...(shown === true && { shown }),
    ...(alike === true && { alike }),
    ...(failed !== undefined && { failed }),
  };
};

/**
 * An app's answer to `action`, checked and cleaned, with the app's own ids; undefined for anything
 * else. A listed computer's name is whole here, for a request that names it to that app again.
 */
export function checkedAnswer(action: ComputerAction, value: unknown): ComputerAnswer | undefined {
  if (!isRecord(value)) return undefined;
  const asks = action === "ask-add" || action === "ask-remove";
  if (keysAre(value, ["refused"])) {
    const { refused } = value;
    return refused === "not-allowed" ||
      refused === "not-found" ||
      refused === "busy" ||
      (refused === "too-soon" && (asks || action === "connect-again")) ||
      (refused === "asking" && asks) ||
      (refused === "changed" && ["rename", "add", "remove", "forget"].includes(action)) ||
      (refused === "elsewhere" && ["find", "add", "removal", "remove", "forget"].includes(action))
      ? { refused }
      : undefined;
  }
  if (asks) {
    const { asked } = value;
    return keysAre(value, ["asked"]) &&
      (asked === "done" || asked === "declined" || asked === "not-done")
      ? { asked }
      : undefined;
  }
  if (action === "list") {
    if (!keysAre(value, ["listed"], ["found"])) return undefined;
    const { listed, found } = value;
    if (!Array.isArray(listed) || listed.length > MAX_LISTED_COMPUTERS) return undefined;
    const computers: ListedComputer[] = [];
    for (const each of listed) {
      if (!isRecord(each) || !keysAre(each, ["id", "name", "kind", "connected"])) return undefined;
      const name = nameOf(each.name, WHOLE_NAME_CHARS);
      if (!isComputerId(each.id) || name === undefined) return undefined;
      if (!isKind(each.kind)) return undefined;
      if (typeof each.connected !== "boolean") return undefined;
      computers.push({ id: each.id, name, kind: each.kind, connected: each.connected });
    }
    if (found === undefined) return { listed: computers };
    if (!Array.isArray(found) || found.length > MAX_LISTED_COMPUTERS) return undefined;
    const names = found.map((each) => nameOf(each));
    if (names.some((name) => name === undefined)) return undefined;
    return { listed: computers, found: names as string[] };
  }
  if (action === "rename" && isRecord(value.renamed)) {
    if (!keysAre(value, ["renamed"]) || !keysAre(value.renamed, ["from", "to"])) return undefined;
    const [from, to] = [calledOf(value.renamed.from), calledOf(value.renamed.to)];
    return from === undefined || to === undefined ? undefined : { renamed: { from, to } };
  }
  if (action === "find" && isRecord(value.found)) {
    const { address } = value.found;
    const name = nameOf(value.found.name);
    return keysAre(value, ["found"]) &&
      keysAre(value.found, ["name", "address"]) &&
      name !== undefined &&
      typeof address === "string" &&
      ADDRESS.test(address)
      ? { found: { name, address } }
      : undefined;
  }
  if (action === "add" && Object.hasOwn(value, "added")) {
    const added = keysAre(value, ["added"]) ? addedOf(value.added) : undefined;
    return added && { added };
  }
  if (action === "removal") {
    const removal = keysAre(value, ["removal"]) ? removalOf(value.removal) : undefined;
    return removal && { removal };
  }
  const removes = action === "remove" || action === "forget";
  if (removes && isRecord(value.removed)) {
    const { kind } = value.removed;
    const name = nameOf(value.removed.name);
    return keysAre(value, ["removed"]) &&
      keysAre(value.removed, ["name", "kind"]) &&
      name !== undefined &&
      isKind(kind)
      ? { removed: { name, kind } }
      : undefined;
  }
  const { outcome, answered, trying, step, stop, installed } = value;
  const name = nameOf(value.name);
  if (name === undefined) return undefined;
  if (action === "rename")
    return outcome === "not-saved" && keysAre(value, ["outcome", "name"])
      ? { outcome, name }
      : undefined;
  if (removes)
    return outcome === "not-removed" &&
      keysAre(value, ["outcome", "name", "stop"]) &&
      NOT_REMOVED_STOPS.some((each) => each === stop)
      ? { outcome, name, stop: stop as NotRemovedStop }
      : undefined;
  if (action === "find" || action === "add") {
    if (outcome === "not-added")
      return keysAre(value, ["outcome", "name", "step"]) &&
        NOT_ADDED_STEPS.some((each) => each === step)
        ? { outcome, name, step: step as NotAddedStep }
        : undefined;
    if (outcome === "needs-person" && action === "add")
      return keysAre(value, ["outcome", "name"], ["installed"]) &&
        (installed === undefined || installed === true)
        ? { outcome, name, ...(installed && { installed }) }
        : undefined;
    return outcome === "already" && keysAre(value, ["outcome", "name"])
      ? { outcome, name }
      : undefined;
  }
  if (outcome === "away")
    return keysAre(value, ["outcome", "name", "answered", "trying"]) &&
      typeof answered === "boolean" &&
      typeof trying === "boolean"
      ? { outcome, name, answered, trying }
      : undefined;
  if (!keysAre(value, ["outcome", "name"])) return undefined;
  return outcome === "connected" || outcome === "not-connected" || outcome === "needs-person"
    ? { outcome, name }
    : undefined;
}

interface Waiting {
  readonly action: ComputerAction;
  readonly carrier: ComputerCarrier;
  readonly settle: (outcome: ComputerOutcome) => void;
}

/** An id the engine gave a bot: the app that listed it, that app's own id for it, and its whole name. */
interface Given {
  readonly carrier: ComputerCarrier;
  readonly own: string;
  name: string;
}

export function createComputerRequests(): ComputerRequests {
  /** Each carrier, by when it joined: the newest last. */
  const carriers: ComputerCarrier[] = [];
  const waiting = new Map<string, Waiting>();
  /** The ids given, by the engine's id, oldest first; and each carrier's, by its own id. */
  const given = new Map<string, Given>();
  const byCarrier = new Map<ComputerCarrier, Map<string, string>>();
  /** The computer of the last carrier seen, for the words when none is there now. */
  let lastName: string | undefined;
  let findOlder: () => { mac: string | undefined } | undefined = () => undefined;
  /** Where each client's message came from, by an id it made, oldest first. */
  const heardFrom = new Map<string, string>();

  const cameFrom = (words: readonly string[]): string | undefined =>
    words.map((id) => heardFrom.get(id)).find((from) => from !== undefined);

  const pick = (words: readonly string[]): ComputerCarrier | undefined => {
    const eligible = carriers.filter((each) => each.eligible());
    const from = cameFrom(words);
    return (
      eligible.find((each) => each.from === from) ??
      eligible.find((each) => each.local) ??
      eligible.at(-1)
    );
  };

  /** The engine's id for `own` of `carrier`: the same one each list, as long as both are kept. */
  const idFor = (carrier: ComputerCarrier, own: string, name: string): string => {
    const ids = byCarrier.get(carrier) ?? new Map<string, string>();
    byCarrier.set(carrier, ids);
    const kept = ids.get(own);
    if (kept !== undefined) {
      given.get(kept)!.name = name;
      return kept;
    }
    const id = `c${randomBytes(6).toString("hex")}`;
    ids.set(own, id);
    given.set(id, { carrier, own, name });
    if (ids.size > MAX_KEPT_IDS) {
      const [oldOwn, oldId] = ids.entries().next().value as [string, string];
      ids.delete(oldOwn);
      given.delete(oldId);
    }
    return id;
  };

  /** The answer with each id the app gave swapped for the engine's own, and each name cut to be shown. */
  const renamed = (carrier: ComputerCarrier, answer: ComputerAnswer): ComputerAnswer =>
    "listed" in answer
      ? {
          ...answer,
          listed: answer.listed.map((each) => ({
            ...each,
            id: idFor(carrier, each.id, each.name),
            name: nameOf(each.name)!,
          })),
        }
      : answer;

  /** What an id stands for, while the app that listed it may still be asked. */
  const heldBy = (computer: string | undefined): Given | undefined => {
    const held = computer === undefined ? undefined : given.get(computer);
    return held !== undefined && carriers.includes(held.carrier) && held.carrier.eligible()
      ? held
      : undefined;
  };

  /**
   * Sends one, until it is answered or its app goes. `signal` ends it first, or with `withdraws` has
   * the app take its question away.
   */
  const send = (
    carrier: ComputerCarrier,
    asked: Omit<ComputerRequest, "requestId"> & { action: ComputerAction },
    signal?: AbortSignal,
    withdraws = false,
  ): Promise<ComputerOutcome> => {
    const { action } = asked;
    lastName = carrier.name() ?? lastName;
    if (!carrier.carries(action))
      return Promise.resolve({ kind: "no-app", mac: carrier.name(), older: true });
    const requestId = randomUUID();
    return new Promise<ComputerOutcome>((resolve) => {
      const ended = () =>
        withdraws ? carrier.send({ requestId, action: "withdraw" }) : settle({ kind: "ended" });
      const settle = (outcome: ComputerOutcome) => {
        // Whatever comes later for it is refused: it is answered at most once.
        if (!waiting.delete(requestId)) return;
        signal?.removeEventListener("abort", ended);
        resolve(outcome);
      };
      waiting.set(requestId, { action, carrier, settle });
      signal?.addEventListener("abort", ended);
      carrier.send({ requestId, ...asked });
    });
  };

  /** How a request that names no computer ends with no app to send it to. */
  const noApp = (): ComputerOutcome => {
    const older = findOlder();
    return older === undefined
      ? { kind: "no-app", mac: lastName }
      : { kind: "no-app", mac: older.mac ?? lastName, older: true };
  };
  const cantAdd = (words: readonly string[]): ComputerOutcome | undefined => {
    const carrier = pick(words);
    if (carrier === undefined) return noApp();
    // Only the app beside this engine adds one at a bot's word. The app holds to that too.
    if (!carrier.local) return { kind: "no-app", mac: undefined };
    return carrier.carries("add")
      ? undefined
      : { kind: "no-app", mac: carrier.name(), older: true };
  };

  /** Sends the app that listed `computer` what `asked` says of it, if that app is beside this engine. */
  const sendBeside = (
    computer: string,
    asked: Pick<ComputerRequest, "kind" | "here"> & { action: ComputerAction },
    signal?: AbortSignal,
  ): Promise<ComputerOutcome> => {
    if (signal?.aborted) return Promise.resolve({ kind: "ended" });
    const held = heldBy(computer);
    if (held === undefined) return Promise.resolve({ kind: "unknown-id" });
    // As an add: only that app removes one for this engine's bots, and it holds to that too.
    const { carrier, own } = held;
    return carrier.local
      ? send(carrier, { ...asked, computer: own }, signal)
      : Promise.resolve({ kind: "no-app", mac: undefined });
  };

  return {
    join(carrier) {
      carriers.push(carrier);
      if (carrier.eligible()) lastName = carrier.name() ?? lastName;
      return () => {
        const at = carriers.indexOf(carrier);
        if (at === -1) return;
        carriers.splice(at, 1);
        for (const id of byCarrier.get(carrier)?.values() ?? []) given.delete(id);
        byCarrier.delete(carrier);
        for (const [, each] of waiting)
          if (each.carrier === carrier) each.settle({ kind: "gone", mac: carrier.name() });
      };
    },
    answer(carrier, requestId, value) {
      if (typeof requestId !== "string") return false;
      const held = waiting.get(requestId);
      if (held === undefined || held.carrier !== carrier) return false;
      if (!carrier.eligible()) {
        held.settle({ kind: "gone", mac: carrier.name() });
        return false;
      }
      const answer = checkedAnswer(held.action, value);
      // A shape it doesn't know is as good as no answer: whether it did anything isn't known.
      held.settle(
        answer === undefined
          ? { kind: "gone", mac: carrier.name() }
          : { kind: "answered", answer: renamed(carrier, answer), mac: carrier.name() },
      );
      return true;
    },
    cameFrom,
    heard(made, from) {
      for (const id of made) {
        heardFrom.delete(id);
        heardFrom.set(id, from);
      }
      while (heardFrom.size > MAX_HEARD) heardFrom.delete(heardFrom.keys().next().value!);
    },
    ask(action, computer, signal, words = []) {
      if (signal.aborted) return Promise.resolve({ kind: "ended" });
      if (action !== "list") {
        // An id goes back only to the app that listed it, and only as that app's own.
        const held = heldBy(computer);
        if (held === undefined) return Promise.resolve({ kind: "unknown-id" });
        return send(held.carrier, { action, computer: held.own }, signal);
      }
      const carrier = pick(words);
      return carrier === undefined ? Promise.resolve(noApp()) : send(carrier, { action }, signal);
    },
    cantAdd,
    find(found, words, signal) {
      if (signal.aborted) return Promise.resolve({ kind: "ended" });
      const cant = cantAdd(words);
      return cant === undefined
        ? send(pick(words)!, { action: "find", found }, signal)
        : Promise.resolve(cant);
    },
    add(found, words, address) {
      const cant = cantAdd(words);
      return cant === undefined
        ? send(pick(words)!, { action: "add", found, ...(address !== undefined && { address }) })
        : Promise.resolve(cant);
    },
    async removal(computer, signal, here = false) {
      if (!here) return sendBeside(computer, { action: "removal" }, signal);
      const carrier = heldBy(computer)?.carrier;
      if (carrier === undefined || carrier.carries("forget"))
        return sendBeside(computer, { action: "removal", here: true }, signal);
      // An app that can't take one off alone doesn't know `here` either. One added with a code needs
      // neither: its own removal does that.
      const outcome = await sendBeside(computer, { action: "removal" }, signal);
      const alone =
        outcome.kind === "answered" &&
        "removal" in outcome.answer &&
        outcome.answer.removal.kind === "ssh";
      return alone ? { kind: "no-app", mac: carrier.name(), older: true } : outcome;
    },
    remove: (computer, kind) => sendBeside(computer, { action: "remove", kind }),
    forget: (computer) => sendBeside(computer, { action: "forget" }),
    async rename(computer, name) {
      const held = heldBy(computer);
      if (held === undefined) return { kind: "unknown-id" };
      const outcome = await send(held.carrier, { action: "rename", computer: held.own, name });
      // What its app calls it now, for the next card.
      if (outcome.kind === "answered" && "renamed" in outcome.answer)
        held.name = outcome.answer.renamed.to.name;
      return outcome;
    },
    renameBack({ app, computer }, name, was) {
      // The newest connection of that app: an earlier one may not have been seen to close yet.
      const carrier = carriers.findLast((each) => each.from === app && each.eligible());
      return carrier === undefined
        ? Promise.resolve({ kind: "no-app", mac: undefined })
        : send(carrier, { action: "rename", computer, name, was });
    },
    isElsewhere: (words, computer) => (heldBy(computer)?.carrier ?? pick(words))?.local === false,
    askThere(action, named, words, signal) {
      if (signal.aborted) return Promise.resolve({ kind: "ended" });
      const held = heldBy(named);
      const carrier = held?.carrier ?? pick(words);
      return carrier === undefined
        ? Promise.resolve(noApp())
        : send(
            carrier,
            {
              ...{ action, found: held?.name ?? named },
              // Both, so the app sees that they belong together: another may be called that by now.
              ...(held !== undefined && action === "ask-remove" && { computer: held.own }),
            },
            signal,
            true,
          );
    },
    placeOf(computer) {
      const held = heldBy(computer);
      return held && { app: held.carrier.from, computer: held.own };
    },
    nameOf: (computer) => nameOf(heldBy(computer)?.name),
    appHere: () => carriers.some((each) => each.local && each.eligible()),
    olderApp(find) {
      findOlder = find;
    },
  };
}
