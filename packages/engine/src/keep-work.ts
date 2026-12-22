// This computer's own `work` (`work.ts`), kept by its engine for the app (#2535). A move of this
// engine's bots goes on the link `work` holds to the engine this computer joined, and only this
// engine can read and drop its bots (`move.ts`'s `OwnBots`), so the two run in one process: the
// app's engine keeps the link while this computer has joined, and moves the bots a person picks
// (`bots.move`). The shell says whether it has joined, and how the last move went, bot by bot.
import { randomUUID } from "node:crypto";
import type { AgentAdapter } from "@clawtrate/agents";
import { MOVE_NOT_JOINED, MoveRefused, NOT_OURS, type OwnBots } from "./move.ts";
import { MOVE_BOTS_MAX } from "./remote.ts";
import type { DirectCall } from "./server.ts";
import type { Payload, ShellMove, ShellWork } from "./wire/frames.ts";
import { readWork, Said, startWork, type Work, type WorkClock } from "./work.ts";

/** How often the home folder is read for a join made meanwhile, as `work join` makes one. */
const JOIN_LOOK_MS = 10_000;

/** Why a move stopped for a cause of this computer's own, whose words aren't the engine's. */
export const MOVE_STOPPED = "The move stopped on this computer. Move the bots again to finish.";
export const MOVE_RUNNING = "A move is running already.";
export const moveCount = `Move from 1 to ${MOVE_BOTS_MAX} bots.`;

export interface KeptWork {
  shell(): ShellWork;
  /** `listener` is called when what `shell` shows has changed. */
  subscribe(listener: () => void): () => void;
  callers: { "bots.move": DirectCall };
  close(): Promise<void>;
}

export function keepWork(options: {
  /** This computer's `work` home, where `clawtrate-engine work join` keeps the engine it joined. */
  home: string;
  agents: ReadonlyMap<string, AgentAdapter>;
  env: Readonly<Record<string, string>>;
  own: OwnBots;
  /** A bot's name, a dropped one's too; none for a bot this engine never had. */
  name(botId: string): string | undefined;
  clock: WorkClock;
  log?: (line: string) => void;
}): KeptWork {
  const { home, agents, env, own, clock, log } = options;
  const stop = new AbortController();
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  let work: Work | undefined;
  let joined = false;
  let move: ShellMove | undefined;
  let cancel = (): void => {};

  /** Starts `work` once this computer has joined; a session the home ended is looked at again. */
  const look = (): void => {
    if (stop.signal.aborted) return;
    let kept;
    try {
      kept = readWork(home).home;
    } catch {
      kept = undefined;
    }
    if (kept !== undefined && work === undefined) {
      const started = startWork({
        home,
        agents,
        env,
        own,
        signal: stop.signal,
        ...(log && { log }),
      });
      work = started;
      const ended = (): void => {
        if (work === started) work = undefined;
      };
      started.done.then(ended, ended);
    }
    const now = kept !== undefined && kept.leaving !== true;
    if (now !== joined) {
      joined = now;
      changed();
    }
    cancel = clock.after(JOIN_LOOK_MS, look);
  };
  look();

  const run = async (moving: ShellMove): Promise<void> => {
    try {
      for (const { id } of moving.bots) {
        if (work === undefined) throw new Said(MOVE_NOT_JOINED);
        await work.move([id]);
        moving.moved += 1;
        changed();
      }
      moving.state = "moved";
    } catch (error) {
      moving.state = "stopped";
      // A path or a program's own words never reach the screen.
      moving.reason =
        error instanceof Said || error instanceof MoveRefused ? error.message : MOVE_STOPPED;
    }
    changed();
  };

  return {
    shell: () => ({ joined, ...(move && { move }) }),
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
        if (move?.state === "moving") return { refused: MOVE_RUNNING };
        const bots = botIds.map((id) => ({
          id: String(id),
          name: typeof id === "string" ? options.name(id) : undefined,
        }));
        if (bots.some((bot) => bot.name === undefined)) return { refused: NOT_OURS };
        const moving: ShellMove = {
          id: randomUUID(),
          bots: bots as ShellMove["bots"],
          moved: 0,
          state: "moving",
        };
        move = moving;
        changed();
        void run(moving);
        return { value: { moveId: moving.id } };
      },
    },
    async close() {
      stop.abort();
      cancel();
      await work?.done;
    },
  };
}
