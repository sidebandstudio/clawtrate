// The Mac app carries out a change to the person's computers that a bot asked an engine for (#3873).
// The app decides, never the engine that asks: it takes only the actions in its own table, names a
// computer only by an id of its own list, and does what the action's button does, nothing more.
// Which engine asks is known from the client the request came on: this Mac's engine, or another
// computer's. Nothing of a request is kept but its id, so it is never carried out twice.

import {
  isDeviceName,
  MAX_SSH_NAME_CHARS,
  removalStop,
  removalUnsure,
  wayBack,
  type BotHome,
  type ComputerAddStop,
  type ComputerNotDone,
  type MachineCall,
  type MachineResult,
  type MachineRun,
  type RemovalStop,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import type { AskEnd, Change, ComputerAsking } from "./computer-asks.ts";
import { onEachHome } from "./home-clients.ts";
import type { MachinesRuntime, MachineTries } from "./machines.ts";

/** Which engine asked: this Mac's own, or one on another computer this app is connected to. */
export type Origin = "this-mac" | "elsewhere";

/**
 * Each action the app carries out, the fields besides `requestId` and `action` it takes (`may`:
 * those it can come without), and how one asked by another computer's engine is carried out: at
 * once (`now`), or not at all (`never`). `asks`: only for such an engine, and only on the person's
 * yes to this app's own question. Anything else, or with another field, is refused.
 */
export const CARRIED = {
  list: { fields: [], may: [], elsewhere: "now" },
  "connect-again": { fields: ["computer"], may: [], elsewhere: "now" },
  rename: { fields: ["computer", "name"], may: ["was"], elsewhere: "now" },
  find: { fields: ["found"], may: [], elsewhere: "never" },
  add: { fields: ["found"], may: ["address"], elsewhere: "never" },
  removal: { fields: ["computer"], may: ["here"], elsewhere: "never" },
  remove: { fields: ["computer", "kind"], may: [], elsewhere: "never" },
  forget: { fields: ["computer"], may: [], elsewhere: "never" },
  "ask-add": { fields: ["found"], may: [], elsewhere: "asks" },
  "ask-remove": { fields: ["found"], may: ["computer"], elsewhere: "asks" },
} as const satisfies Record<
  string,
  { fields: readonly Field[]; may: readonly Field[]; elsewhere: "now" | "never" | "asks" }
>;
type Field = "computer" | "name" | "was" | "found" | "address" | "kind" | "here";
type Action = keyof typeof CARRIED;
/** A request this app carries, checked: a name is the person's own for it, or null for none. */
export type Carried =
  | { action: "list" }
  | { action: "connect-again"; computer: string }
  | { action: "rename"; computer: string; name: string | null; was?: string | null }
  | { action: "find"; found: string }
  | { action: "add"; found: string; address?: string }
  /** `here`: what only taking it off this app's list would do (`forget`). */
  | { action: "removal"; computer: string; here?: true }
  | { action: "remove"; computer: string; kind: Kind }
  /** Only off this app's list, with Clawtrate left there. */
  | { action: "forget"; computer: string }
  /**
   * The computer by the name the bot gave: what it is called here is this app's to say. `computer`:
   * its id in this app's list too, where the bot named one the app listed.
   */
  | { action: "ask-add"; found: string }
  | { action: "ask-remove"; found: string; computer?: string };
/** How a computer was added: over SSH, Remove takes Clawtrate off it; with a code, off the list. */
type Kind = "ssh" | "code";

/** The most request ids the app keeps for each engine, so none is carried out twice; oldest go first. */
export const MAX_KEPT_REQUESTS = 64;
/** The most characters of an address, as `ComputersHere.address` writes one. */
const MAX_ADDRESS_CHARS = 300;
/** The most found computers a list names. */
export const MAX_FOUND = 64;
/**
 * The longest a try a bot asked for is waited for. Past it, a Connect again is stopped, which leaves
 * the computer as it was; a Retry goes on, as do the tries the app makes by itself.
 */
export const CONNECT_AGAIN_WAIT_MS = 90_000;
/**
 * The longest an add a bot asked for takes, before it is stopped. Each of its SSH calls has a shorter
 * limit of its own; the wait for the kept list and the write of the new entry have none.
 */
export const ADD_WAIT_MS = 30 * 60_000;
/** How long an add that was stopped is waited for, so its answer says how it really ended. */
export const ADD_STOP_WAIT_MS = 10_000;
/** How long the bots of a computer just added are waited for, to say how many it has. */
export const ADDED_BOTS_WAIT_MS = 10_000;
/** How long after a try asked from another computer's engine ended the next one may start, of any computer. */
export const AGAIN_EVERY_MS = 60_000;
/** A request's id, as an engine makes one. */
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
/** A computer's id, as the app's list has them. */
const COMPUTER_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type Answer =
  | {
      listed: { id: string; name: string; kind: Kind; connected: boolean }[];
      found?: string[];
    }
  | { outcome: "connected" | "not-connected"; name: string }
  /** `installed`, for an add alone: Clawtrate was put there before it stopped. */
  | { outcome: "needs-person"; name: string; installed?: true }
  /**
   * Still not connected, and its page shows no reason: `answered`, the computer did, but wasn't
   * connected; `trying`, the app keeps trying by itself.
   */
  | { outcome: "away"; name: string; answered: boolean; trying: boolean }
  /** What it was called and is called now: as shown, and the person's own name for it, if any. */
  | { renamed: { from: Called; to: Called } }
  | { outcome: "not-saved"; name: string }
  /** A computer this app finds and doesn't list, with where `ssh` goes for it. */
  | { found: { name: string; address: string } }
  /** Added, as the app shows it now; `bots`: how many it has, once they are read. */
  | { added: { name: string; connected: boolean; bots?: number } }
  /** One this app lists already; and one that wasn't added, with the step that stopped it. */
  | { outcome: "already"; name: string }
  | { outcome: "not-added"; name: string; step: AddStep }
  /**
   * What Remove would do: `ownName`, its own where the person called it something else; `shown`, the
   * app shows its bots now; `alike`, another computer in Computers is called that too; `failed`, only
   * said where it is asked, its page offers to only take it off the list, as its Remove stopped there:
   * `unknown` too when an earlier one got no answer (`removalUnsure`).
   */
  | {
      removal: {
        name: string;
        kind: Kind;
        ownName?: string;
        shown?: true;
        alike?: true;
        failed?: RemovalStop;
      };
    }
  | { removed: { name: string; kind: Kind } }
  | { outcome: "not-removed"; name: string; stop: RemovalStop }
  /**
   * `too-soon`: a try for an engine elsewhere ended less than a minute ago. `changed`: the name an
   * Undo is for was changed again since, the address an add names isn't the computer's now, or a
   * removal is of the other kind.
   * `elsewhere`: only this Mac's own engine may ask for it.
   */
  | { refused: "not-allowed" | "not-found" | "busy" | "too-soon" | "changed" | "elsewhere" }
  /** How the person's own question ended (`computer-asks.ts`), and nothing else of it. */
  | AskEnd;
type AddStep = ComputerAddStop;
type Called = { name: string; called: string | null };

type Found = { name: string; names: readonly string[] };

/** What the app does for a request: the same functions the buttons of Computers call. */
export interface ComputersHere {
  /** The other computers this app shows in Computers, as it lists them. */
  shown(): BotHome[];
  /** The computers this Mac finds (its SSH settings, Tailscale), by name. */
  found(): Promise<Found[]>;
  /** Where `ssh` goes for a computer found, in one line; null when it can't say. Nothing goes there. */
  address(machine: Found): Promise<string | null>;
  /** What its page offers to bring `home` back; null for only Remove. */
  wayBack(home: BotHome): ReturnType<typeof wayBack>;
  /**
   * What brings `home` back, as its button does it, until that ends or `CONNECT_AGAIN_WAIT_MS`
   * passes. `started` is called once a try really starts.
   */
  connectAgain(home: BotHome, started: () => void): Promise<Answer>;
  /**
   * Calls `home` `name` here, or by its own name again (null), as Rename does. `was`, for an Undo:
   * the name it is for, checked as the new one is written.
   */
  rename(home: BotHome, name: string | null, was?: string | null): Promise<Answer>;
  /**
   * Adds the computer this Mac finds as `name`, as its button does, until that has ended: the app
   * stays on the computer it is on. It stops where only the person can go on.
   */
  add(name: string): Promise<Answer>;
  /** Removes `home`, as Remove on its page does for a computer of its kind, until that has ended. */
  remove(home: BotHome): Promise<Answer>;
  /** Whether its page offers to only take `home` off the list: over SSH, once its Remove failed. */
  offersOnlyHere(home: BotHome): boolean;
  /** Only takes `home` off the list, as that button does; Clawtrate and its bots stay there. */
  forget(home: BotHome): Promise<Answer>;
  /** Whether a removal of `home` got no answer, and none since showed that Clawtrate is there. */
  mayBeGone(home: BotHome): boolean;
  /** Where the last removal of `home` stopped, as its page says it. */
  stoppedAt(home: BotHome): RemovalStop;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The action a request asks for, when it is one this app carries and has exactly its fields. */
export function carriedAction(request: unknown): Carried | undefined {
  if (!isRecord(request)) return undefined;
  const { requestId, action, ...rest } = request;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return undefined;
  if (typeof action !== "string" || !Object.hasOwn(CARRIED, action)) return undefined;
  const { fields, may }: { fields: readonly string[]; may: readonly string[] } =
    CARRIED[action as Action];
  const given = Object.keys(rest);
  if (!fields.every((field) => given.includes(field))) return undefined;
  if (!given.every((field) => fields.includes(field) || may.includes(field))) return undefined;
  const { computer, name, was, found, address, kind, here } = rest;
  if (given.includes("computer") && (typeof computer !== "string" || !COMPUTER_ID.test(computer)))
    return undefined;
  const isName = (value: unknown) =>
    value === null || (typeof value === "string" && isDeviceName(value));
  if (given.includes("name") && !isName(name)) return undefined;
  if (given.includes("was") && !isName(was)) return undefined;
  if (
    given.includes("found") &&
    (typeof found !== "string" || found === "" || found.length > MAX_SSH_NAME_CHARS)
  )
    return undefined;
  if (
    given.includes("address") &&
    (typeof address !== "string" || address === "" || address.length > MAX_ADDRESS_CHARS)
  )
    return undefined;
  if (given.includes("kind") && kind !== "ssh" && kind !== "code") return undefined;
  if (given.includes("here") && here !== true) return undefined;
  switch (action as Action) {
    case "list":
      return { action: "list" };
    case "connect-again":
      return { action: "connect-again", computer: computer as string };
    case "rename":
      return {
        action: "rename",
        computer: computer as string,
        name: name as string | null,
        ...(was !== undefined && { was: was as string | null }),
      };
    case "find":
      return { action: "find", found: found as string };
    case "add":
      return {
        action: "add",
        found: found as string,
        ...(address !== undefined && { address: address as string }),
      };
    case "removal":
      return {
        action: "removal",
        computer: computer as string,
        ...(here === true && { here }),
      };
    case "remove":
      return { action: "remove", computer: computer as string, kind: kind as Kind };
    case "forget":
      return { action: "forget", computer: computer as string };
    case "ask-add":
      return { action: "ask-add", found: found as string };
    case "ask-remove":
      return {
        action: "ask-remove",
        found: found as string,
        ...(computer !== undefined && { computer: computer as string }),
      };
  }
}

/**
 * The other computers a bot is told of: never This Mac's own entry, nor its background engine's, nor
 * one its page only offers to remove.
 */
const others = (here: ComputersHere) =>
  here
    .shown()
    .filter(
      (home) =>
        (home.kind === "ssh" || home.kind === "code") &&
        !home.thisMac &&
        (home.connected || here.wayBack(home) !== null),
    );

const lower = (name: string) => name.toLowerCase();
/**
 * The computer this app lists by a name of its own that is one of `names`. The name the person gave
 * one here says nothing of which computer it is: another may really be called that.
 */
const listedAs = (here: ComputersHere, names: readonly string[]) => {
  const among = new Set(names.map(lower));
  return here
    .shown()
    .find(({ name, ownName, ownShown, called }) =>
      [ownName, ownShown, called === undefined ? name : undefined].some(
        (each) => each !== undefined && among.has(lower(each)),
      ),
    );
};

/** What a computer is called, without the code its name here has when another is called that too. */
const calledOnly = ({ called, ownShown, ownName, name }: BotHome) =>
  called ?? ownShown ?? ownName ?? name;
/** Whether another computer the app shows is called what `home` is: by its name here, or its own. */
const calledToo = (here: ComputersHere, home: BotHome) => {
  const own = lower(calledOnly(home));
  return here
    .shown()
    .some(
      (each) =>
        each.id !== home.id &&
        [calledOnly(each), each.ownName, each.ownShown].some(
          (name) => name !== undefined && lower(name) === own,
        ),
    );
};

/** What Remove does for `home`: this app's own facts of it. */
const removalOf = (here: ComputersHere, home: BotHome) => {
  const { name, called, ownName, ownShown = ownName, current } = home;
  const alike = calledToo(here, home);
  return {
    name: alike ? calledOnly(home) : name,
    kind: home.kind as Kind,
    ...(called !== undefined &&
      ownShown !== undefined &&
      ownShown !== name && { ownName: ownShown }),
    ...(current && { shown: true as const }),
    ...(alike && { alike: true as const }),
  };
};

/** Why an add the person allowed didn't work, by its answer; null when the computer is added. */
function notAdded(name: string, answer: Answer): ComputerNotDone | null {
  const add = { what: "add", name } as const;
  if ("added" in answer) return null;
  if ("refused" in answer) return { ...add, why: answer.refused === "busy" ? "busy" : "changed" };
  if (!("outcome" in answer)) return { ...add, why: "app" };
  // Added meanwhile, by the person.
  if (answer.outcome === "already") return null;
  if (answer.outcome === "needs-person")
    return { ...add, why: "needs-person", ...(answer.installed && { installed: true }) };
  return { ...add, why: answer.outcome === "not-added" ? answer.step : "app" };
}

/** The same of a removal of the computer `id`; null also when it is off the whole list by then. */
function notRemoved(
  here: ComputersHere,
  id: string,
  { name, kind }: { name: string; kind: Kind },
  answer: Answer,
): ComputerNotDone | null {
  const removal = { what: "remove", name, kind } as const;
  if ("removed" in answer) return null;
  if ("refused" in answer) {
    if (answer.refused === "not-found") {
      // One the person removed meanwhile can still be listed: its page only offers Remove again.
      const left = here.shown().find((home) => home.id === id);
      return left === undefined ? null : { ...removal, why: here.stoppedAt(left) };
    }
    return { ...removal, why: answer.refused === "busy" ? "busy" : "changed" };
  }
  const stopped = "outcome" in answer && answer.outcome === "not-removed";
  return { ...removal, why: stopped ? answer.stop : "unknown" };
}

/**
 * The change a bot on the computer `asker` asks for, for the person to be asked about; null when the
 * name it gave is no computer here that can be added or removed, or is more than one, or isn't what
 * the computer it gave an id of is called.
 */
async function changeAsked(
  asked: Carried & { action: "ask-add" | "ask-remove" },
  asker: string,
  here: ComputersHere,
): Promise<Change | null> {
  const named = lower(asked.found.trim());
  if (asked.action === "ask-add") {
    const machines = await here.found().catch(() => []);
    const [machine, other] = machines.filter(({ name }) => lower(name) === named);
    if (machine === undefined || other !== undefined) return null;
    if (listedAs(here, machine.names) !== undefined) return null;
    const { name } = machine;
    const address = await here.address(machine);
    if (address === null) return null;
    const add = { action: "add", found: name, address } as const;
    return {
      facts: { what: "add", name, address },
      make: () =>
        carriedOut(add, "this-mac", here, undefined).then(
          (answer) => notAdded(name, answer),
          () => ({ what: "add", name, why: "app" }),
        ),
    };
  }
  const { computer } = asked;
  const [home, other] = others(here).filter(
    (each) =>
      (computer === undefined || each.id === computer) &&
      [each.name, calledOnly(each)].some((name) => lower(name) === named),
  );
  if (home === undefined || other !== undefined) return null;
  const { alike, ...facts } = removalOf(here, home);
  // The person couldn't tell from the question which of them it is about.
  if (alike) return null;
  const { name, kind } = facts;
  const remove = { action: "remove", computer: home.id, kind } as const;
  return {
    facts: {
      ...{ what: "remove" as const, ...facts },
      ...(home.id === asker && kind === "ssh" && { asker: true as const }),
    },
    make: () =>
      carriedOut(remove, "this-mac", here, undefined).then(
        (answer) => notRemoved(here, home.id, facts, answer),
        () => ({ what: "remove", name, kind, why: "unknown" }),
      ),
  };
}

/** What the app answers a request it carries out, from `origin`. */
async function carriedOut(
  carried: Exclude<Carried, { action: "ask-add" | "ask-remove" }>,
  origin: Origin,
  here: ComputersHere,
  limit: AgainLimit | undefined,
): Promise<Answer> {
  if (origin !== "this-mac" && CARRIED[carried.action].elsewhere !== "now")
    return { refused: "elsewhere" };
  if (carried.action === "find" || carried.action === "add") {
    // The request's name only picks an entry of what this Mac finds now: what is added is that entry.
    const machines = await here.found().catch(() => []);
    const machine = machines.find(({ name }) => name === carried.found);
    const listed = listedAs(here, machine?.names ?? [carried.found]);
    if (listed !== undefined) return { outcome: "already", name: listed.name };
    if (machine === undefined) return { refused: "not-found" };
    const { name } = machine;
    if (carried.action === "add" && carried.address === undefined) return here.add(name);
    const address = await here.address(machine);
    if (carried.action === "add")
      return carried.address === address ? here.add(name) : { refused: "changed" };
    return address === null
      ? { outcome: "not-added", name, step: "reach" }
      : { found: { name, address } };
  }
  const homes = others(here);
  if (carried.action === "list") {
    const listed = homes.map(({ id, name, kind, connected }) => ({
      id,
      name,
      kind: kind as Kind,
      connected,
    }));
    // This Mac's own SSH settings and Tailscale go only to this Mac's engine.
    if (origin !== "this-mac") return { listed };
    // One added under another of its names is added all the same.
    const found = (await here.found().catch(() => []))
      .filter(({ names }) => listedAs(here, names) === undefined)
      .map(({ name }) => name)
      .slice(0, MAX_FOUND);
    return { listed, found };
  }
  // Only an id of the app's own list: nothing else of the request names a computer.
  const home = homes.find((each) => each.id === carried.computer);
  if (home === undefined) return { refused: "not-found" };
  if (carried.action === "removal") {
    const offers = carried.here === true && here.offersOnlyHere(home);
    // Without an answer to any of them, that is what the card has to say.
    const failed = offers && {
      failed: here.mayBeGone(home) ? ("unknown" as const) : here.stoppedAt(home),
    };
    return { removal: { ...removalOf(here, home), ...failed } };
  }
  if (carried.action === "forget")
    return here.offersOnlyHere(home) ? here.forget(home) : { refused: "changed" };
  // What the person allowed is what Remove does for that kind of computer.
  if (carried.action === "remove")
    return carried.kind === home.kind ? here.remove(home) : { refused: "changed" };
  // An Undo puts a name back only over the one it is for. Where the old one is back, it is done.
  if (carried.action === "rename") return here.rename(home, carried.name, carried.was);
  // One connected by now is left as it is, and said connected: no try, so no limit.
  if (origin === "this-mac" || limit === undefined || home.connected)
    return here.connectAgain(home, () => {});
  return limit.run((started) => here.connectAgain(home, started));
}

/**
 * The one limit on what engines on other computers have this app try, all of them and every
 * computer together: one try at a time, and none until `AGAIN_EVERY_MS` after the last one ended, so
 * the person's own presses in Computers find the app free. A request that asks the person counts
 * as one too.
 */
export interface AgainLimit {
  /** Runs `again` when a try may start now, else says why not; only one that `started` counts. */
  run(again: (started: () => void) => Promise<Answer>): Promise<Answer>;
  /** Counts a request that asks the person, whatever comes of it, or says why none may now. */
  take(): "busy" | "too-soon" | undefined;
}

export function againLimit(now: () => number = Date.now): AgainLimit {
  let running = false;
  let ended: number | null = null;
  const why = () => {
    if (running) return "busy";
    return ended !== null && now() - ended < AGAIN_EVERY_MS ? "too-soon" : undefined;
  };
  return {
    take() {
      const refused = why();
      if (refused === undefined) ended = now();
      return refused;
    },
    async run(again) {
      const refused = why();
      if (refused !== undefined) return { refused };
      running = true;
      let tried = false;
      try {
        return await again(() => (tried = true));
      } finally {
        running = false;
        if (tried) ended = now();
      }
    },
  };
}

/**
 * What each action waits for, one at a time for each engine. A list changes nothing, so it is always
 * answered. A rename is one short write, so none waits for an add or a removal, which can take
 * minutes.
 */
const TURN_OF: Record<Action, "rename" | "computer" | null> = {
  list: null,
  // Not while an add couldn't start: what it answers is asked of the person then.
  find: "computer",
  removal: "computer",
  rename: "rename",
  "connect-again": "computer",
  add: "computer",
  remove: "computer",
  forget: "computer",
  // One at a time for the whole app (`computerAsking`).
  "ask-add": null,
  "ask-remove": null,
};

/** An engine on another computer, as this app has it: what a question about its request needs. */
export interface Elsewhere {
  asking: ComputerAsking;
  limit: AgainLimit;
  /** That computer's id in the app's list, and its name here now. */
  id: string;
  name(): string;
  /** Calls `gone` once its connection is gone, until the returned function is called. */
  whenGone(gone: () => void): () => void;
}

/**
 * Carries out on `client` what its engine asks, as `origin`: each request once, and one change at a
 * time (`TURN_OF`).
 * `limit`: how often one is tried for an engine elsewhere. `elsewhere`: what asks the person about a
 * change such an engine asks for; without it, none is. What it returns stops all that.
 */
export function carryOn(
  client: Pick<EngineClient, "carryComputers">,
  origin: Origin,
  here: ComputersHere,
  limit?: AgainLimit,
  elsewhere?: Elsewhere,
): () => void {
  // Bound: at most MAX_KEPT_REQUESTS ids, the oldest dropped first.
  const kept: string[] = [];
  const running = new Set<string>();
  /** The requests that ask the person, by their ids, each until it ended. */
  const asks = new Map<unknown, AbortController>();
  const actions = Object.keys(CARRIED).filter(
    (action) => elsewhere !== undefined || CARRIED[action as Action].elsewhere !== "asks",
  );
  const stop = client.carryComputers((request, answer) => {
    const requestId = isRecord(request) ? request.requestId : undefined;
    // The bot that asked was stopped: that request's own answer says how it ended.
    if (isRecord(request) && request.action === "withdraw") return asks.get(requestId)?.abort();
    if (typeof requestId === "string" && kept.includes(requestId)) return;
    if (typeof requestId === "string") {
      kept.push(requestId);
      if (kept.length > MAX_KEPT_REQUESTS) kept.shift();
    }
    const carried = carriedAction(request);
    if (carried === undefined) return answer({ refused: "not-allowed" });
    if (carried.action === "ask-add" || carried.action === "ask-remove") {
      if (elsewhere === undefined) return answer({ refused: "not-allowed" });
      const { asking, id, name } = elsewhere;
      const over = new AbortController();
      asks.set(requestId, over);
      const unfollow = elsewhere.whenGone(() => over.abort());
      const look = () => changeAsked(carried, id, here);
      void asking
        .ask(name(), look, elsewhere.limit, over.signal)
        .catch((): Answer => ({ refused: "not-allowed" }))
        .then((value) => {
          asks.delete(requestId);
          unfollow();
          answer(value);
        });
      return;
    }
    const turn = TURN_OF[carried.action];
    if (turn !== null && running.has(turn)) return answer({ refused: "busy" });
    if (turn !== null) running.add(turn);
    void carriedOut(carried, origin, here, limit)
      .catch((): Answer => ({ refused: "not-allowed" }))
      .then((value) => {
        // Free before it answers: the engine may ask the next at once.
        if (turn !== null) running.delete(turn);
        answer(value);
      });
  }, actions);
  return () => {
    stop();
    for (const over of asks.values()) over.abort();
  };
}

/** Whether a try's failure needs the person: a password, or a key that is new, changed or gone. */
const needsPerson = (failed: MachineResult | MachineTries["failed"] | undefined): boolean => {
  if (!failed) return false;
  // Why the app stopped trying by itself: `ssh` can't get in until the person does something.
  if ("why" in failed) return failed.why !== "unreachable";
  return (
    failed.state === "host-unknown" ||
    failed.state === "key-not-kept" ||
    failed.state === "sign-in-failed" ||
    failed.state === "key" ||
    (failed as { hostKey?: unknown }).hostKey === true
  );
};

/** An add's calls, in order, and the results each goes on from (`MachineRun.results`). */
const ADD_CALLS: readonly (readonly [MachineCall, AddStep, readonly string[]])[] = [
  ["reach", "reach", ["reached"]],
  ["look", "look", ["ready-to-install", "installed"]],
  ["install", "install", ["installed"]],
  ["keepRunning", "keep-running", ["running", "no-session"]],
];

/** The step an add's run stopped at, with its result when that call ended. */
function stoppedAt({ results }: MachineRun): { step: AddStep; result: MachineResult | undefined } {
  for (const [call, step, passed] of ADD_CALLS) {
    const result = results[call];
    if (!passed.includes(result?.state ?? "")) return { step, result };
  }
  return { step: "connect", result: results.connect };
}

/** A Retry over SSH that didn't connect it, before what to say of it is read. */
const AWAY = "away";

/** The app's computers as the machines runtime holds them, for the requests it carries out. */
export function computersHere(
  runtime: MachinesRuntime,
  waitMs: number = CONNECT_AGAIN_WAIT_MS,
  addWaitMs: number = ADD_WAIT_MS,
): ComputersHere {
  const homeOf = (id: string) => runtime.client.state.botHomes?.find((home) => home.id === id);
  /** Resolves with what `settled` says once it says something, or with `late` after `ms`. */
  const until = <T>(settled: () => T | undefined, late: () => T, ms = waitMs): Promise<T> =>
    new Promise((resolve) => {
      let stop = () => {};
      const timer = setTimeout(() => {
        stop();
        resolve(late());
      }, ms);
      const look = () => {
        const answer = settled();
        if (answer === undefined) return;
        clearTimeout(timer);
        stop();
        resolve(answer);
      };
      stop = runtime.client.store.subscribe(look);
      look();
    });
  const machine = () => runtime.client.state.connection.machine;
  const entryOf = (id: string) => machine()?.list?.find((each) => each.id === id);
  const wayOf = ({ id, kind, ended }: BotHome) =>
    kind === "ssh" || kind === "code"
      ? wayBack({ kind, ended: ended === true }, entryOf(id))
      : null;
  /** Whether Tailscale waits on the person's check in the browser for it. */
  const checkWaits = (id: string) => {
    const shown = machine();
    const check = entryOf(id)?.check ?? (shown?.check?.id === id ? shown.check : undefined);
    return check?.state === "waiting";
  };

  /** Retry of one over SSH: whatever it comes to, the app's own tries go on as they would. */
  const retrySsh = async ({ id, name }: BotHome, started: () => void): Promise<Answer> => {
    const pressed = runtime.retryBotHome(id);
    if (!homeOf(id)?.connected && !runtime.tries(id)?.pressed) return { refused: "busy" };
    started();
    await pressed;
    const answer = await until<Answer | typeof AWAY>(
      () => {
        if (homeOf(id)?.connected) return { outcome: "connected", name };
        // Its page asks for the check; the try waits for it there.
        if (checkWaits(id)) return { outcome: "needs-person", name };
        const tries = runtime.tries(id);
        if (tries === null) return { refused: "not-found" };
        if (tries.pressed || tries.failed === null) return undefined;
        return needsPerson(tries.failed) ? { outcome: "needs-person", name } : AWAY;
      },
      () => AWAY,
    );
    if (answer !== AWAY) return answer;
    // Read only now: the runtime says a try ended before it has set the next one.
    const tries = runtime.tries(id);
    const { failed = null } = tries ?? {};
    return {
      outcome: "away",
      name,
      answered: failed !== null && "state" in failed && failed.state !== "unreachable",
      trying: tries?.goOn === true,
    };
  };

  /** Retry of one added with a code, whose client keeps dialling it by itself. */
  const retryCode = async ({ id, name }: BotHome, started: () => void): Promise<Answer> => {
    await runtime.retryBotHome(id);
    const status = () => runtime.homeClients().get(id)?.state.connection.status;
    const dials = () => status() === "connecting" || status() === "reconnecting";
    if (dials()) started();
    const away = (): Answer => ({
      outcome: "away",
      name,
      answered: status() === "error",
      trying: dials(),
    });
    return until(() => {
      const home = homeOf(id);
      if (home === undefined) return { refused: "not-found" };
      if (home.connected) return { outcome: "connected", name };
      if (home.ended || home.keyFound) return { outcome: "needs-person", name };
      // Its client dials no more by itself, so there is nothing to wait for.
      return status() === "error" || status() === "disconnected" ? away() : undefined;
    }, away);
  };

  /** Connect again of one whose session ended: stopped or failed, it stays as it was. */
  const pressAgain = async ({ id, name }: BotHome, begun: () => void): Promise<Answer> => {
    // The run shown until now, of this computer or another: its end says nothing of this press.
    const earlier = machine()?.run;
    const { state } = runtime.connectAgain(id);
    if (state === "busy") return { refused: "busy" };
    if (state === "not-found") return { refused: "not-found" };
    begun();
    const stopped: Answer = { outcome: "away", name, answered: true, trying: false };
    return until(
      () => {
        if (homeOf(id)?.connected) return { outcome: "connected", name };
        if (checkWaits(id)) {
          runtime.cancelConnectAgain(id);
          return { outcome: "needs-person", name };
        }
        const run = machine()?.run;
        if (run === earlier || run?.again !== true || run.status === "running") return undefined;
        if (run.status === "done") return { outcome: "connected", name };
        const failed = entryOf(id)?.failed;
        if (needsPerson(failed)) return { outcome: "needs-person", name };
        // One that was stopped says nothing on its page.
        return failed === undefined ? stopped : { outcome: "not-connected", name };
      },
      () => {
        runtime.cancelConnectAgain(id);
        return stopped;
      },
    );
  };

  /** The computer `id`, just added, as the app shows it: with its bots' count once it read them. */
  const addedNow = async (id: string, name: string): Promise<Answer> => {
    const read = () => {
      const home = homeOf(id);
      return (
        !home?.connected || !!runtime.homeClients().get(id)?.state.discovery.botsRead || undefined
      );
    };
    const isRead = await until<boolean>(read, () => false, ADDED_BOTS_WAIT_MS);
    const home = homeOf(id);
    if (!home?.connected) return { added: { name: home?.name ?? name, connected: false } };
    const bots = isRead ? { bots: home.bots.length } : {};
    return { added: { name: home.name, connected: true, ...bots } };
  };

  /** One add, until it ended, needs the person, or `addWaitMs` passed: the last two stop it. */
  const pressAdd = async (name: string): Promise<Answer> => {
    const stop = new AbortController();
    const adding = runtime.addStaying(name, stop.signal);
    if (adding === null) return { refused: "busy" };
    let why: "person" | "time" | undefined;
    let last: ReturnType<typeof setTimeout> | undefined;
    const waited = Promise.withResolvers<undefined>();
    const end = (because: "person" | "time") => {
      if (why !== undefined) return;
      why = because;
      stop.abort();
      last = setTimeout(() => waited.resolve(undefined), ADD_STOP_WAIT_MS);
    };
    const timer = setTimeout(() => end("time"), addWaitMs);
    /** Tailscale's check in the browser, or a yes there: the person's to give, so none is waited for. */
    const look = () => {
      const shown = machine();
      if (shown?.run?.name !== name || shown.run.status !== "running") return;
      // A check of a computer that is in the list, which has its id, is another's.
      const { check, setup } = shown;
      if ((check?.state === "waiting" && check.id === undefined) || setup?.join !== undefined)
        end("person");
    };
    const unsubscribe = runtime.client.store.subscribe(look);
    look();
    const run = await Promise.race([adding.catch(() => undefined), waited.promise]);
    unsubscribe();
    clearTimeout(timer);
    clearTimeout(last);
    // What the app lists is what counts, however the run was stopped.
    const entry = machine()?.list?.find((each) => each.target === name);
    if (entry !== undefined)
      return run === null ? { outcome: "already", name: entry.name } : addedNow(entry.id, name);
    const shown = machine()?.run;
    const own = run ?? (shown?.name === name ? shown : undefined);
    const needs: Answer = {
      ...{ outcome: "needs-person", name },
      ...(own?.results.install?.state === "installed" && { installed: true }),
    };
    if (why === "person") return needs;
    if (why === "time") return { outcome: "not-added", name, step: "time" };
    if (run == null)
      // Another change began while the app's list was still being read; else that list couldn't be
      // read, or the add failed in the app itself.
      return shown?.status === "running" && shown.name !== name
        ? { refused: "busy" }
        : { outcome: "not-added", name, step: "app" };
    const { step, result } = stoppedAt(run);
    return needsPerson(result) ? needs : { outcome: "not-added", name, step };
  };

  /** Waits for a removal's own function: once begun it ends, whatever becomes of who asked. */
  const removed = async (
    { name, kind }: BotHome,
    pressed: Promise<MachineResult>,
  ): Promise<Answer> => {
    const result: MachineResult = await pressed.catch(() => ({ state: "unconfirmed" }));
    if (result.state === "removed") return { removed: { name, kind: kind as Kind } };
    if (result.state === "busy") return { refused: "busy" };
    if (result.state === "not-found") return { refused: "not-found" };
    return { outcome: "not-removed", name, stop: removalStop(result) };
  };

  return {
    shown: () => runtime.client.state.botHomes ?? [],
    found: () => runtime.found(),
    address: (found) => runtime.addressOf(found).catch(() => null),
    wayBack: wayOf,
    async connectAgain(home, started) {
      const { name } = home;
      // Nothing to do, as its page offers nothing for a computer that is connected.
      if (home.connected) return { outcome: "connected", name };
      switch (wayOf(home)) {
        case "retry":
          return home.kind === "ssh" ? retrySsh(home, started) : retryCode(home, started);
        case "connect-again":
          return pressAgain(home, started);
        case "setup-code":
          return { outcome: "needs-person", name };
        case null:
          return { refused: "not-found" };
      }
    },
    add: pressAdd,
    remove: (home) =>
      removed(home, home.kind === "ssh" ? runtime.remove(home.id) : runtime.forget(home.id)),
    offersOnlyHere({ id, kind }) {
      const removal = entryOf(id)?.removal;
      return kind === "ssh" && !!removal && removal.state !== "save-failed";
    },
    forget: (home) => removed(home, runtime.forgetHere(home.id)),
    mayBeGone({ id }) {
      const removal = entryOf(id)?.removal;
      return !!removal && removalUnsure(removal);
    },
    stoppedAt({ id }) {
      const removal = entryOf(id)?.removal;
      return removal ? removalStop(removal) : "unknown";
    },
    async rename({ id, name: shown, ownName, ownShown, called = null }, name, was) {
      let from: Called = { name: shown, called };
      if (name === called) return { renamed: { from, to: from } };
      // What it was called is read in the write: the person's own rename may have come just before.
      const { state } = await runtime.rename(id, name, was, (before) => {
        if (before !== called)
          from = { name: before ?? ownShown ?? ownName ?? shown, called: before };
      });
      if (state === "not-found") return { refused: "not-found" };
      if (state === "changed") return { refused: "changed" };
      if (state !== "renamed") return { outcome: "not-saved", name: shown };
      // Read back from the app's list, as Computers shows it now.
      const now = homeOf(id);
      if (now === undefined) return { refused: "not-found" };
      return { renamed: { from, to: { name: now.name, called: now.called ?? null } } };
    },
  };
}

/**
 * Carries out what each engine the app is connected to asks, for as long as its client is held:
 * this Mac's engine (`local`) as `this-mac`, every other computer's as `elsewhere`, those sharing
 * one limit on their tries, and one question to the person at a time (`asking`). What it returns
 * stops all of it.
 */
export function carryComputers(runtime: MachinesRuntime, asking: ComputerAsking): () => void {
  const here = computersHere(runtime);
  const limit = againLimit();
  return onEachHome(runtime, (client, id) => {
    if (client === runtime.local) return carryOn(client, "this-mac", here);
    const elsewhere: Elsewhere = {
      ...{ asking, limit, id },
      name: () => here.shown().find((home) => home.id === id)?.name ?? "another computer",
      whenGone: (gone) =>
        client.store.subscribe(({ connection }) => {
          if (connection.status !== "connected") gone();
        }),
    };
    return carryOn(client, "elsewhere", here, limit, elsewhere);
  });
}
