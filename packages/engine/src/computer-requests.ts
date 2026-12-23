// A bot's change to the person's computers, carried out by their own Mac app (#3873). The list of
// computers, the SSH runs and the codes are the app's, never the engine's: the engine hands one
// request to one of the owner's apps that said it carries them, and reads back what that app did.
// The app decides what it does; the engine only asks. Nothing of a request is written to the record:
// it lives while the call that made it waits, so no restart of either side can carry it out again.

import { randomBytes, randomUUID } from "node:crypto";
import { cleanText } from "@clawtrate/agents";
import { isDeviceName } from "./wire/frames.ts";

/** What a bot may ask an app to do with its computers. The app keeps its own list of these. */
export const COMPUTER_ACTIONS = ["list", "connect-again", "rename"] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];
/** What an app that says it carries requests, and doesn't name which, carries: the first two. */
export const UNNAMED_ACTIONS: readonly ComputerAction[] = ["list", "connect-again"];

/** The most computers one list answer names, of each kind. */
export const MAX_LISTED_COMPUTERS = 64;
/** The most characters of a computer's name in an answer. */
export const COMPUTER_NAME_CHARS = 60;
/** The most characters of a computer's id in a request or an answer. */
export const COMPUTER_ID_CHARS = 128;
const COMPUTER_ID = /^[A-Za-z0-9._:-]+$/;
/** The most ids the engine keeps for one app's computers; past it, the oldest go. */
export const MAX_KEPT_IDS = 4 * MAX_LISTED_COMPUTERS;
/** The most messages whose app the engine remembers; past it, the oldest go. */
export const MAX_HEARD = 1024;
/** `ComputerCarrier.from` of the app on the engine's own computer. */
export const THIS_COMPUTER = "local";

/**
 * One request, as the app is sent it: never more than an action, one of the app's own ids, and for
 * a rename the name, null for the computer's own. `was`, for an Undo alone: the person's name for
 * it that must still stand, null for none.
 */
export interface ComputerRequest {
  requestId: string;
  action: ComputerAction;
  computer?: string;
  name?: string | null;
  was?: string | null;
}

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
  kind: "ssh" | "code";
  connected: boolean;
}

/** What an app answered, after the engine checked its shape. */
export type ComputerAnswer =
  | { listed: ListedComputer[]; found?: string[] }
  /** `needs-person`: it stopped where only the person can go on, such as a password or a new key. */
  | { outcome: "connected" | "not-connected" | "needs-person"; name: string }
  /**
   * Still not connected, and the app shows no reason: `answered`, the computer did, but wasn't
   * connected; `trying`, the app keeps trying by itself.
   */
  | { outcome: "away"; name: string; answered: boolean; trying: boolean }
  /** A rename, made: what it was called, and what it is called now. The same when it was already. */
  | { renamed: { from: ComputerCalled; to: ComputerCalled } }
  /** The app couldn't write the new name: it is called what it was. */
  | { outcome: "not-saved"; name: string }
  /**
   * The app wouldn't: an action it doesn't carry, an id it doesn't list, one already running, to
   * connect one again, one it tried for an engine elsewhere less than a minute ago, or, to undo a
   * rename, a name that was changed again since.
   */
  | { refused: "not-allowed" | "not-found" | "busy" | "too-soon" | "changed" };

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

const nameOf = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const name = cleanText(value, COMPUTER_NAME_CHARS);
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

/** An app's answer to `action`, checked and cleaned, with the app's own ids; undefined for anything else. */
export function checkedAnswer(action: ComputerAction, value: unknown): ComputerAnswer | undefined {
  if (!isRecord(value)) return undefined;
  if (keysAre(value, ["refused"])) {
    const { refused } = value;
    return refused === "not-allowed" ||
      refused === "not-found" ||
      refused === "busy" ||
      (refused === "too-soon" && action === "connect-again") ||
      (refused === "changed" && action === "rename")
      ? { refused }
      : undefined;
  }
  if (action === "list") {
    if (!keysAre(value, ["listed"], ["found"])) return undefined;
    const { listed, found } = value;
    if (!Array.isArray(listed) || listed.length > MAX_LISTED_COMPUTERS) return undefined;
    const computers: ListedComputer[] = [];
    for (const each of listed) {
      if (!isRecord(each) || !keysAre(each, ["id", "name", "kind", "connected"])) return undefined;
      const name = nameOf(each.name);
      if (!isComputerId(each.id) || name === undefined) return undefined;
      if (each.kind !== "ssh" && each.kind !== "code") return undefined;
      if (typeof each.connected !== "boolean") return undefined;
      computers.push({ id: each.id, name, kind: each.kind, connected: each.connected });
    }
    if (found === undefined) return { listed: computers };
    if (!Array.isArray(found) || found.length > MAX_LISTED_COMPUTERS) return undefined;
    const names = found.map(nameOf);
    if (names.some((name) => name === undefined)) return undefined;
    return { listed: computers, found: names as string[] };
  }
  if (action === "rename" && isRecord(value.renamed)) {
    if (!keysAre(value, ["renamed"]) || !keysAre(value.renamed, ["from", "to"])) return undefined;
    const [from, to] = [calledOf(value.renamed.from), calledOf(value.renamed.to)];
    return from === undefined || to === undefined ? undefined : { renamed: { from, to } };
  }
  const { outcome, answered, trying } = value;
  const name = nameOf(value.name);
  if (name === undefined) return undefined;
  if (action === "rename")
    return outcome === "not-saved" && keysAre(value, ["outcome", "name"])
      ? { outcome, name }
      : undefined;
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

/** An id the engine gave a bot: the app that listed it, that app's own id for it, and its name. */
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

  const pick = (words: readonly string[]): ComputerCarrier | undefined => {
    const eligible = carriers.filter((each) => each.eligible());
    const known = words.find((id) => heardFrom.has(id));
    const from = known === undefined ? undefined : heardFrom.get(known);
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

  /** The answer with each id the app gave swapped for the engine's own. */
  const renamed = (carrier: ComputerCarrier, answer: ComputerAnswer): ComputerAnswer =>
    "listed" in answer
      ? {
          ...answer,
          listed: answer.listed.map((each) => ({
            ...each,
            id: idFor(carrier, each.id, each.name),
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

  const send = (
    carrier: ComputerCarrier,
    asked: Omit<ComputerRequest, "requestId">,
    signal?: AbortSignal,
  ): Promise<ComputerOutcome> => {
    const { action } = asked;
    lastName = carrier.name() ?? lastName;
    if (!carrier.carries(action))
      return Promise.resolve({ kind: "no-app", mac: carrier.name(), older: true });
    const requestId = randomUUID();
    return new Promise<ComputerOutcome>((resolve) => {
      const ended = () => settle({ kind: "ended" });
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
      if (carrier !== undefined) return send(carrier, { action }, signal);
      const older = findOlder();
      return Promise.resolve(
        older === undefined
          ? { kind: "no-app", mac: lastName }
          : { kind: "no-app", mac: older.mac ?? lastName, older: true },
      );
    },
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
    placeOf(computer) {
      const held = heldBy(computer);
      return held && { app: held.carrier.from, computer: held.own };
    },
    nameOf: (computer) => heldBy(computer)?.name,
    appHere: () => carriers.some((each) => each.local && each.eligible()),
    olderApp(find) {
      findOlder = find;
    },
  };
}
