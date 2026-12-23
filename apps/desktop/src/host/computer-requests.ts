// The Mac app carries out a change to the person's computers that a bot asked an engine for (#3873).
// The app decides, never the engine that asks: it takes only the actions in its own table, names a
// computer only by an id of its own list, and does what the action's button does, nothing more.
// Which engine asks is known from the client the request came on: this Mac's engine, or another
// computer's. Nothing of a request is kept but its id, so it is never carried out twice.

import { isDeviceName, wayBack, type BotHome, type MachineResult } from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import type { MachinesRuntime, MachineTries } from "./machines.ts";

/** Which engine asked: this Mac's own, or one on another computer this app is connected to. */
export type Origin = "this-mac" | "elsewhere";

/**
 * Each action the app carries out, the fields besides `requestId` and `action` it takes (`may`:
 * those it can come without), and how one asked by another computer's engine is carried out: at
 * once, or only after the person's press on a card this app draws itself. Anything else, or with
 * another field, is refused.
 */
export const CARRIED = {
  list: { fields: [], may: [], elsewhere: "now" },
  "connect-again": { fields: ["computer"], may: [], elsewhere: "now" },
  rename: { fields: ["computer", "name"], may: ["was"], elsewhere: "now" },
} as const satisfies Record<
  string,
  { fields: readonly Field[]; may: readonly Field[]; elsewhere: "now" | "card" }
>;
type Field = "computer" | "name" | "was";
type Action = keyof typeof CARRIED;
/** A request this app carries, checked: a name is the person's own for it, or null for none. */
export type Carried =
  | { action: "list" }
  | { action: "connect-again"; computer: string }
  | { action: "rename"; computer: string; name: string | null; was?: string | null };

/** The most request ids the app keeps for each engine, so none is carried out twice; oldest go first. */
export const MAX_KEPT_REQUESTS = 64;
/** The most found computers a list names. */
export const MAX_FOUND = 64;
/**
 * The longest a try a bot asked for is waited for. Past it, a Connect again is stopped, which leaves
 * the computer as it was; a Retry goes on, as do the tries the app makes by itself.
 */
export const CONNECT_AGAIN_WAIT_MS = 90_000;
/** How long after a try asked from another computer's engine ended the next one may start, of any computer. */
export const AGAIN_EVERY_MS = 60_000;
/** A request's id, as an engine makes one. */
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
/** A computer's id, as the app's list has them. */
const COMPUTER_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type Answer =
  | {
      listed: { id: string; name: string; kind: "ssh" | "code"; connected: boolean }[];
      found?: string[];
    }
  | { outcome: "connected" | "not-connected" | "needs-person"; name: string }
  /**
   * Still not connected, and its page shows no reason: `answered`, the computer did, but wasn't
   * connected; `trying`, the app keeps trying by itself.
   */
  | { outcome: "away"; name: string; answered: boolean; trying: boolean }
  /** What it was called and is called now: as shown, and the person's own name for it, if any. */
  | { renamed: { from: Called; to: Called } }
  | { outcome: "not-saved"; name: string }
  /**
   * `too-soon`: a try for an engine elsewhere ended less than a minute ago. `changed`: the name an
   * Undo is for was changed again since.
   */
  | { refused: "not-allowed" | "not-found" | "busy" | "too-soon" | "changed" };
type Called = { name: string; called: string | null };

/** What the app does for a request: the same functions the buttons of Computers call. */
export interface ComputersHere {
  /** The other computers this app shows in Computers, as it lists them. */
  shown(): BotHome[];
  /** The computers this Mac finds (its SSH settings, Tailscale), by name. */
  found(): Promise<{ name: string; names: readonly string[] }[]>;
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
  const { computer, name, was } = rest;
  if (given.includes("computer") && (typeof computer !== "string" || !COMPUTER_ID.test(computer)))
    return undefined;
  const isName = (value: unknown) =>
    value === null || (typeof value === "string" && isDeviceName(value));
  if (given.includes("name") && !isName(name)) return undefined;
  if (given.includes("was") && !isName(was)) return undefined;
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

/** What the app answers a request it carries out, from `origin`. */
async function carriedOut(
  carried: Carried,
  origin: Origin,
  here: ComputersHere,
  limit: AgainLimit | undefined,
): Promise<Answer> {
  const homes = others(here);
  if (carried.action === "list") {
    const listed = homes.map(({ id, name, kind, connected }) => ({
      id,
      name,
      kind: kind as "ssh" | "code",
      connected,
    }));
    // This Mac's own SSH settings and Tailscale go only to this Mac's engine.
    if (origin !== "this-mac") return { listed };
    const lower = (name: string) => name.toLowerCase();
    const added = new Set(
      here.shown().flatMap(({ name, ownName }) => [lower(name), lower(ownName ?? name)]),
    );
    // One added under another of its names is added all the same.
    const found = (await here.found().catch(() => []))
      .filter(({ names }) => !names.some((each) => added.has(lower(each))))
      .map(({ name }) => name)
      .slice(0, MAX_FOUND);
    return { listed, found };
  }
  // Only an id of the app's own list: nothing else of the request names a computer.
  const home = homes.find((each) => each.id === carried.computer);
  if (home === undefined) return { refused: "not-found" };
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
 * the person's own presses in Computers find the app free.
 */
export interface AgainLimit {
  /** Runs `again` when a try may start now, else says why not; only one that `started` counts. */
  run(again: (started: () => void) => Promise<Answer>): Promise<Answer>;
}

export function againLimit(now: () => number = Date.now): AgainLimit {
  let running = false;
  let ended: number | null = null;
  return {
    async run(again) {
      if (running) return { refused: "busy" };
      if (ended !== null && now() - ended < AGAIN_EVERY_MS) return { refused: "too-soon" };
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
 * Carries out on `client` what its engine asks, as `origin`: one request at a time, each once.
 * `limit`: how often one is tried for an engine elsewhere. What it returns stops that.
 */
export function carryOn(
  client: Pick<EngineClient, "carryComputers">,
  origin: Origin,
  here: ComputersHere,
  limit?: AgainLimit,
): () => void {
  // Bound: at most MAX_KEPT_REQUESTS ids, the oldest dropped first.
  const kept: string[] = [];
  let running = false;
  return client.carryComputers((request, answer) => {
    const requestId = isRecord(request) ? request.requestId : undefined;
    if (typeof requestId === "string" && kept.includes(requestId)) return;
    if (typeof requestId === "string") {
      kept.push(requestId);
      if (kept.length > MAX_KEPT_REQUESTS) kept.shift();
    }
    const carried = carriedAction(request);
    if (carried === undefined) return answer({ refused: "not-allowed" });
    if (running) return answer({ refused: "busy" });
    running = true;
    void carriedOut(carried, origin, here, limit)
      .catch((): Answer => ({ refused: "not-allowed" }))
      .then((value) => {
        // Free before it answers: the engine may ask the next at once.
        running = false;
        answer(value);
      });
  }, Object.keys(CARRIED));
}

/** Whether a try's failure needs the person: a password, or a key that is new or changed. */
const needsPerson = (failed: MachineResult | MachineTries["failed"] | undefined): boolean => {
  if (!failed) return false;
  // Why the app stopped trying by itself: `ssh` can't get in until the person does something.
  if ("why" in failed) return failed.why !== "unreachable";
  return (
    failed.state === "host-unknown" ||
    failed.state === "key-not-kept" ||
    failed.state === "sign-in-failed" ||
    (failed as { hostKey?: unknown }).hostKey === true
  );
};

/** A Retry over SSH that didn't connect it, before what to say of it is read. */
const AWAY = "away";

/** The app's computers as the machines runtime holds them, for the requests it carries out. */
export function computersHere(
  runtime: MachinesRuntime,
  waitMs: number = CONNECT_AGAIN_WAIT_MS,
): ComputersHere {
  const homeOf = (id: string) => runtime.client.state.botHomes?.find((home) => home.id === id);
  /** Resolves with what `settled` says once it says something, or with `late` after `waitMs`. */
  const until = <T>(settled: () => T | undefined, late: () => T): Promise<T> =>
    new Promise((resolve) => {
      let stop = () => {};
      const timer = setTimeout(() => {
        stop();
        resolve(late());
      }, waitMs);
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
      if (home.ended) return { outcome: "needs-person", name };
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

  return {
    shown: () => runtime.client.state.botHomes ?? [],
    found: () => runtime.found(),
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
 * one limit on their tries. What it returns stops all of it.
 */
export function carryComputers(runtime: MachinesRuntime): () => void {
  const here = computersHere(runtime);
  const limit = againLimit();
  const carrying = new Map<EngineClient, () => void>();
  const look = () => {
    const clients = new Set(runtime.homeClients().values());
    for (const [client, stop] of carrying)
      if (!clients.has(client)) {
        stop();
        carrying.delete(client);
      }
    for (const client of clients) {
      if (carrying.has(client)) continue;
      const local = client === runtime.local;
      carrying.set(
        client,
        local ? carryOn(client, "this-mac", here) : carryOn(client, "elsewhere", here, limit),
      );
    }
  };
  const unsubscribe = runtime.client.store.subscribe(look);
  look();
  return () => {
    unsubscribe();
    for (const stop of carrying.values()) stop();
    carrying.clear();
  };
}
