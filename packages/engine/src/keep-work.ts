// Moving this engine's bots to the engine this computer joined, for the app (#2535). A move goes on
// the link `work` (`work.ts`) holds to that engine, and only this engine can read and drop its bots
// (`move.ts`'s `OwnBots`), so the two run in one process. For an invitation accepted in the app,
// it also holds a link between moves. The shell says whether this
// computer has joined, read from the work home, and how the last move went, bot by bot: after a
// restart, the one the record says left here with no word yet that they arrived.
import { hostname } from "node:os";
import type {
  LocalWorkRequest,
  LocalWorkResult,
  WorkInvitation,
  WorkJoinResult,
} from "@clawtrate/core";
import { isDeviceName } from "./wire/frames.ts";
import { randomUUID } from "node:crypto";
import type { AgentAdapter } from "@clawtrate/agents";
import { shownComputer } from "./computer-name.ts";
import {
  alreadyThere,
  HOME,
  FOLDER_GONE,
  MOVE_CHANGED,
  MOVE_LOST,
  MOVE_NOT_ALLOWED,
  MOVE_NOT_JOINED,
  MOVE_NOT_LINKED,
  MOVE_NOT_TAKEN,
  MOVE_NO_ASK_FIRST,
  MOVE_NO_GIVEN_NAMES,
  MOVE_NO_LIMITS,
  MOVE_NO_ROUTINE_FILES,
  MOVE_NO_SKIP,
  MOVE_NO_WEEK_LIMIT,
  MOVE_OTHER_JOIN,
  MOVE_TOO_LARGE,
  MOVE_TOO_MANY,
  MOVE_TOO_OLD,
  MOVE_UNKNOWN_JOIN,
  MOVE_UPDATE_THERE,
  MoveRefused,
  NOT_OURS,
  OTHER_DISK,
  OTHER_SIGN_IN,
  OtherJoin,
  RemovedThere,
  updateFirst,
  type OwnBots,
} from "./move.ts";
import { MOVE_ALLOW_MS, MOVE_BOTS_MAX } from "./remote.ts";
import type { DirectCall } from "./server.ts";
import type { TurnClock } from "./turns/runner.ts";
import type { Payload, ShellMove, ShellWork } from "./wire/frames.ts";
import {
  desktopHome,
  markLeaving,
  joinHome,
  joinKey,
  readWork,
  RECONNECT_MAX_MS,
  tellDepartures,
  Said,
  startWork,
  WORK_HELD,
  type Work,
} from "./work.ts";

/** How often the work home is read for a join made or left meanwhile, as `work join` does. */
const JOIN_LOOK_MS = 10_000;
/** How often a move asks again while its link comes up, or while the home has yet to allow it. */
export const ASK_AGAIN_MS = 2_000;
/** A link not up this long after a bot's turn to move came won't come. */
export const LINK_WAIT_MS = 30_000;

/** Why a move stopped for a cause of this computer's own, whose words aren't the engine's. */
export const MOVE_STOPPED = "The move stopped on this computer. Move the bots again to finish.";
/** Why a move shows as stopped when the engine starts: its bots left here, unconfirmed there. */
export const MOVE_UNCONFIRMED =
  "The computer this one joined hasn't confirmed the move finished. Move the bots again to finish.";
export const MOVE_RUNNING = "A move is running already.";
export const moveCount = `Move from 1 to ${MOVE_BOTS_MAX} bots.`;

/**
 * A move's sentence as the app shows it. One is read on any device, so it names each computer it
 * is about: `here`, this engine's, and `there`, the one it joined, as their engines named them.
 * What `work` and the other engine say keeps its words, and is shown in these.
 */
export function moveWords(here = "the engine's computer", there = `the computer ${here} joined`) {
  const at = (name: string) => name.replace(/^the /, "The ");
  const shown = new Map([
    [MOVE_STOPPED, `The move stopped on ${here}. Move the bots again to finish.`],
    [
      MOVE_UNCONFIRMED,
      `${at(there)} hasn't confirmed the move finished. Move the bots again to finish.`,
    ],
    [MOVE_NOT_JOINED, `${at(here)} hasn't joined an engine to move its bots to.`],
    [MOVE_NOT_LINKED, `${at(here)} isn't connected to ${there}.`],
    [MOVE_LOST, `${at(there)} stopped answering part way. Move the bots again to finish.`],
    [MOVE_NOT_ALLOWED, `${at(there)} hasn't allowed ${here} to bring bots.`],
    [MOVE_TOO_OLD, `The Clawtrate engine on ${there} can't take bots.`],
    [
      MOVE_NO_WEEK_LIMIT,
      `The Clawtrate engine on ${there} can't keep that bot's weekly limit, so the bot stays on ${here}.`,
    ],
    [
      MOVE_NO_ASK_FIRST,
      `The Clawtrate engine on ${there} can't ask before each use of a tool, so the bot stays on ${here}.`,
    ],
    [
      MOVE_NO_LIMITS,
      `The Clawtrate engine on ${there} can't keep that bot's permissions and rules, so the bot stays on ${here}.`,
    ],
    [
      MOVE_NO_ROUTINE_FILES,
      `The Clawtrate engine on ${there} can't take a file this bot's routine needs.`,
    ],
    [
      MOVE_NO_GIVEN_NAMES,
      `The Clawtrate engine on ${there} can't keep the name of a file you gave that bot, so the bot stays on ${here}.`,
    ],
    [MOVE_NO_SKIP, `The Clawtrate engine on ${there} can't keep the skipped run.`],
    [MOVE_UPDATE_THERE, `The Clawtrate engine on ${there} can't confirm the earlier move.`],
    [updateFirst(), updateFirst(here)],
    [
      MOVE_TOO_MANY,
      `${at(there)} allowed fewer bots than that. Allow more there, then move them again.`,
    ],
    [
      MOVE_TOO_LARGE,
      `${at(there)} takes at most 1 GB in one move, so the move stopped. If you moved several bots, move fewer at once.`,
    ],
    [MOVE_NOT_TAKEN, `${at(there)} didn't take that.`],
    [
      WORK_HELD,
      `Clawtrate is already working for ${there}, from another program on ${here}. Stop that program, then move the bots again.`,
    ],
    [
      MOVE_CHANGED,
      `That bot changed while it moved, so it stayed on ${here}. Remove its unfinished copy on ${there}, then move it again.`,
    ],
    [FOLDER_GONE, `That bot's folder isn't on ${here}.`],
    [
      OTHER_DISK,
      `That bot's folder is on another disk than the bots ${here} runs for ${there}, so it can't move.`,
    ],
    [
      OTHER_SIGN_IN,
      `That bot runs on another sign-in of its agent, and a bot moved to another engine can only run on its agent's own sign-in on ${here}.`,
    ],
    [MOVE_OTHER_JOIN, `${at(here)} left the computer that bot moved to.`],
    [MOVE_UNKNOWN_JOIN, `${at(here)} can't confirm where that bot went.`],
  ]);
  return (said: string): string => {
    const name = alreadyThere(said);
    return name === undefined
      ? (shown.get(said) ?? said.replace(HOME, () => there))
      : `${at(there)} already has ${name}, so the one on ${here} stays there. To move this one instead, delete ${name} on ${there} first. Its chats there go with it.`;
  };
}

/** What follows why one of several bots can't go: none of the others went without it. */
function withoutIt({ bots, cantGo, moved }: ShellMove): string {
  const bot = bots.find((each) => each.id === cantGo);
  if (bot === undefined) return "";
  return `${moved === 0 ? " None of the bots moved." : ""} Take ${bot.name} out to move the others.`;
}

export interface KeptWork {
  /**
   * The computer joined, and the words that name it, go only to a device that `manages`, as the
   * machines do.
   */
  shell(manages: boolean): ShellWork;
  /** `listener` is called when what `shell` shows has changed. */
  subscribe(listener: () => void): () => void;
  /** Private to the local app. Never exposed as a call on the engine socket. */
  localWork(request: LocalWorkRequest): LocalWorkResult;
  join(invitation: WorkInvitation): Promise<WorkJoinResult>;
  callers: { "bots.move": DirectCall };
  close(): Promise<void>;
}

export function keepWork(options: {
  /** Only the desktop app that runs this engine can accept a work invitation. */
  desktopEngineId?: string;
  /** This computer's `work` home, where `clawtrate-engine work join` keeps the engine it joined. */
  home: string;
  agents: ReadonlyMap<string, AgentAdapter>;
  env: Readonly<Record<string, string>>;
  own: OwnBots;
  /** A bot's name, a dropped one's too; none for a bot this engine never had. */
  name(botId: string): string | undefined;
  /** What a sentence calls the engine's computer now (`computerNames`). */
  computerName?: () => string | undefined;
  clock: Pick<TurnClock, "now" | "after">;
  /** Does what clears up after the last start once a copied engine's bots work here (`copied.ts`). */
  later?(work: () => void): void;
  log?: (line: string) => void;
}): KeptWork {
  const { home, agents, env, own, clock, log } = options;
  const stop = new AbortController();
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  let joined: string | undefined;
  /** The computer joined, as its engine named it. */
  let there: string | undefined;
  let move: ShellMove | undefined;
  let running: Promise<void> | undefined;
  let cancel = (): void => {};

  let ready = false;
  let joining = false;
  let telling: Promise<void> | undefined;
  let nextNotice = 0;
  let desktop: { work: Work; end: AbortController } | undefined;
  const linkFor = (end: AbortController, desktopOnly: boolean) =>
    startWork({
      home,
      agents,
      env,
      own,
      desktopOnly,
      signal: AbortSignal.any([stop.signal, end.signal]),
      ...(log && { log }),
    });

  const restore = (): void => {
    if (!joined) return;
    const bots = own.unconfirmed(joined).slice(0, MOVE_BOTS_MAX);
    move =
      bots.length === 0
        ? undefined
        : { id: randomUUID(), bots, moved: 0, state: "stopped", reason: MOVE_UNCONFIRMED };
  };

  /** A bot a move took part of there on an earlier join: the one there counts. */
  const settleJoin = (): void => {
    if (!joined) return;
    try {
      own.joined(joined, options.computerName?.(), there && shownComputer(there));
    } catch (error) {
      log?.(`A bot moved before wasn't settled: ${error instanceof Error ? error.message : error}`);
    }
  };

  const look = (): void => {
    if (stop.signal.aborted) return;
    ready = true;
    if (options.desktopEngineId && !telling && clock.now() >= nextNotice) {
      nextNotice = clock.now() + RECONNECT_MAX_MS;
      telling = tellDepartures(home, stop.signal)
        .catch(() => {})
        .finally(() => {
          telling = undefined;
        });
    }
    let now: string | undefined;
    let name: string | undefined;
    try {
      const { home: kept, on } = readWork(home);
      if (
        options.desktopEngineId &&
        kept?.desktop === true &&
        (on || kept.leaving) &&
        !joining &&
        !desktop &&
        move?.state !== "moving"
      ) {
        // A busy link (a move or another program) gets another look on the next tick.
        try {
          const end = new AbortController();
          const work = linkFor(end, true);
          desktop = { work, end };
          const clear = () => {
            if (desktop?.work === work) desktop = undefined;
          };
          void work.done.then(clear, clear);
        } catch {
          // Leave the saved session in place.
        }
      }
      if (kept && !kept.leaving) {
        now = joinKey(kept);
        name = kept.name;
      }
    } catch {
      now = undefined;
    }
    if (now !== joined) {
      joined = now;
      there = name;
      if (move?.state !== "moving") restore();
      settleJoin();
      changed();
    } else if (name !== there) {
      there = name;
      changed();
    }
    cancel = clock.after(JOIN_LOOK_MS, look);
  };
  if (options.later) options.later(look);
  else look();

  /** Waits `ms`, or less once the engine closes. */
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => {
        cancelWait();
        stop.signal.removeEventListener("abort", done);
        resolve();
      };
      const cancelWait = clock.after(ms, done);
      stop.signal.addEventListener("abort", done, { once: true });
    });

  /**
   * What `ask` of the link answers, asked again while the link comes up, and while the home has yet
   * to allow a move: a person there can allow it only while this computer is linked, and the
   * allowance ends with the link.
   */
  const askingAgain = async <T>(moving: ShellMove, ask: () => Promise<T>): Promise<T> => {
    const began = clock.now();
    let refusedSince: number | undefined;
    for (;;) {
      try {
        const answer = await ask();
        delete moving.waitsForAllow;
        return answer;
      } catch (error) {
        const said = error instanceof Said ? error.message : undefined;
        const now = clock.now();
        if (stop.signal.aborted) throw error;
        if (said === MOVE_NOT_ALLOWED && now - (refusedSince ??= now) < MOVE_ALLOW_MS) {
          if (moving.waitsForAllow !== true) {
            moving.waitsForAllow = true;
            changed();
          }
        } else if (said !== MOVE_NOT_LINKED || now - began >= LINK_WAIT_MS) throw error;
      }
      await pause(ASK_AGAIN_MS);
    }
  };

  const run = async (moving: ShellMove): Promise<void> => {
    const startedOn = joined;
    const ended = desktop?.end ?? new AbortController();
    let work: Work | undefined;
    // Left here already, with no word yet that they arrived: finished whatever the others can.
    const left = new Set(own.unconfirmed().map((bot) => bot.id));
    let checked = false;
    try {
      const link = desktop?.work ?? linkFor(ended, false);
      work = link;
      for (const [at, bot] of moving.bots.entries()) {
        if (!checked && !left.has(bot.id)) {
          checked = true;
          const rest = moving.bots.slice(at);
          const going = rest.filter((each) => !left.has(each.id)).map((each) => each.id);
          const cant = await askingAgain(moving, () => link.check(going));
          if (cant !== undefined) {
            if (rest.length > 1) moving.cantGo = cant.botId;
            throw new MoveRefused(cant.reason);
          }
        }
        try {
          const [moved] = await askingAgain(moving, () => link.move([bot.id]));
          if (moved?.closedToAll) bot.closedToAll = true;
        } catch (error) {
          // Its move ended there, and the bots after it go on.
          if (error instanceof RemovedThere) bot.removedThere = true;
          else if (error instanceof OtherJoin) bot.otherJoin = error.message;
          else throw error;
          // The next bot waits for that engine to allow it only once it refuses it.
          delete moving.waitsForAllow;
        }
        moving.moved += 1;
        changed();
      }
      moving.state = "moved";
    } catch (error) {
      moving.state = "stopped";
      if (error instanceof Said && error.unfinished) moving.unfinished = error.unfinished;
      // A path or a program's own words never reach the screen.
      moving.reason =
        error instanceof Said || error instanceof MoveRefused ? error.message : MOVE_STOPPED;
    } finally {
      delete moving.waitsForAllow;
      ended.abort();
      // The link is closed before the shell says the move ended.
      await work?.done.catch(() => {});
    }
    // The home names its computer again in each welcome, and this one keeps the name it said.
    cancel();
    look();
    if (move === moving && startedOn !== joined) {
      restore();
      // What the move sent on the earlier join may have been kept only since.
      settleJoin();
    }
    changed();
  };

  return {
    localWork(request) {
      if (!options.desktopEngineId || !ready || stop.signal.aborted) return "unavailable";
      if (request.kind === "read") return desktopHome(readWork(home).home);
      if (request.kind !== "leave" || !request.home) return "unavailable";
      try {
        markLeaving(home, request.home);
      } catch {
        return "unavailable";
      } finally {
        desktop?.work.refresh();
        cancel();
        look();
      }
      return null;
    },
    async join({ host, engineId, code, via, fingerprint }) {
      if (
        !options.desktopEngineId ||
        !ready ||
        stop.signal.aborted ||
        joining ||
        move?.state === "moving"
      )
        return "unavailable";
      if (engineId === options.desktopEngineId) return "failed";
      joining = true;
      try {
        const state = readWork(home);
        // A pending app departure has already stopped taking work. An active join can only renew.
        const prior = state.home;
        if (prior?.leaving) {
          if (prior.desktop !== true) return "leaving";
          // The new link starts after this one closes. A failed exchange resumes the departure.
          desktop?.end.abort();
        } else if (
          prior &&
          (!prior.desktop ||
            !state.on ||
            prior.engineId !== engineId ||
            (prior.pin ?? prior.key) === fingerprint)
        )
          return "occupied";
        const address = "wss://" + host + (via === "key" ? "#key=" + fingerprint : "");
        const name = shownComputer(hostname());
        const confirmed = await joinHome(
          home,
          { address, engineId, ...(via === "pin" && { pin: fingerprint }) },
          code,
          isDeviceName(name) ? name : "Clawtrate Desktop",
          stop.signal,
          true,
        );
        return confirmed ? "joined" : "unconfirmed";
      } catch {
        return "failed";
      } finally {
        if (desktop?.end.signal.aborted) await desktop.work.done.catch(() => {});
        joining = false;
        cancel();
        look();
      }
    },
    shell(manages) {
      const named = manages ? there : undefined;
      const shown = move && { ...move };
      if (shown && !manages) delete shown.unfinished;
      const said = moveWords(options.computerName?.(), named && shownComputer(named));
      return {
        joined: joined !== undefined,
        ...(named && { computer: named }),
        ...(shown && {
          move: {
            ...shown,
            bots: shown.bots.map((bot) =>
              bot.otherJoin === undefined ? bot : { ...bot, otherJoin: said(bot.otherJoin) },
            ),
            ...(shown.reason !== undefined && { reason: said(shown.reason) + withoutIt(shown) }),
          },
        }),
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    callers: {
      "bots.move": async ({ botIds }: Payload) => {
        if (
          !Array.isArray(botIds) ||
          botIds.length < 1 ||
          botIds.length > MOVE_BOTS_MAX ||
          new Set(botIds).size !== botIds.length
        ) {
          return { refused: moveCount };
        }
        if (joining || move?.state === "moving") return { refused: MOVE_RUNNING };
        const bots = botIds.map((id) => ({
          id: String(id),
          name: typeof id === "string" ? options.name(id) : undefined,
        }));
        if (bots.some((bot) => bot.name === undefined)) return { refused: NOT_OURS };
        // Those that left here already come first: whatever the others can, they finish.
        const left = new Set(own.unconfirmed().map((bot) => bot.id));
        bots.sort((a, b) => Number(left.has(b.id)) - Number(left.has(a.id)));
        const moving: ShellMove = {
          id: randomUUID(),
          bots: bots as ShellMove["bots"],
          moved: 0,
          state: "moving",
        };
        move = moving;
        changed();
        running = run(moving);
        return { value: { moveId: moving.id } };
      },
    },
    async close() {
      stop.abort();
      cancel();
      await running;
      await telling;
      await desktop?.work.done.catch(() => {});
    },
  };
}
