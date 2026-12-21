// The starts of bringing bots over whose answer never came, kept by the host for one window (a
// desktop window's document, or one web viewer): each by the command id it went under, the engine
// and target it went to, and a reference of its own, which is all the window ever gets. The
// window reads what became of a start, or keeps it from starting later, only through that
// reference, only while the host holds it, and only from the document that started it. Nothing
// here is saved, logged or sent anywhere: a host that restarts has none.
import { MAX_UNRESOLVED_STARTS, randomId } from "@clawtrate/core";

/** A start the host holds for its window. */
export type HeldStart = {
  /** The command id the start went under. */
  readonly startId: string;
  /** The engine it went to, as the host's connection named it when it went. */
  readonly engine: string;
  /** The host's target when it went. */
  readonly target: number;
};

/** A start about to go: where it goes, and which document and turn sent it. */
export type StartAttempt = {
  readonly document: number;
  readonly turn: number;
  readonly engine: string;
  readonly target: number;
};

export type StartRecovery = {
  /** Taken before a start goes: what `install` later checks. */
  attempt(engine: string, target: number): StartAttempt;
  /**
   * A start whose answer never came, kept: its reference, or null when its document is gone, or
   * when, at the limit, it would be the oldest kept. A newer one at the limit removes the oldest.
   */
  install(attempt: StartAttempt, startId: string, ref?: string): string | null;
  /** The start a reference names, while the host holds it. */
  held(ref: string): HeldStart | undefined;
  /** The window is done with it. */
  release(ref: string): void;
  /**
   * The window shows another document: what the one before kept, and any start it still has on
   * its way, are no longer anyone's.
   */
  newDocument(): void;
};

/** A random value of 32 hex digits. */
export const randomHex = (): string => randomId().replaceAll("-", "");

export function createStartRecovery(newRef: () => string = randomHex): StartRecovery {
  let document = 0;
  let turns = 0;
  /** By reference, oldest turn first. */
  const kept = new Map<string, HeldStart & { turn: number }>();
  return {
    attempt: (engine, target) => ({ document, turn: ++turns, engine, target }),
    install(attempt, startId, ref = newRef()) {
      if (attempt.document !== document || kept.has(ref)) return null;
      const older = [...kept].filter(([, start]) => start.turn < attempt.turn);
      // At the limit it would be the oldest: kept, it would go at once. A newer one stays.
      if (kept.size >= MAX_UNRESOLVED_STARTS && older.length === 0) return null;
      if (kept.size >= MAX_UNRESOLVED_STARTS) kept.delete(older[0]![0]);
      const { engine, target, turn } = attempt;
      const entries = [...kept, [ref, { startId, engine, target, turn }] as const];
      kept.clear();
      for (const [key, start] of entries.sort(([, a], [, b]) => a.turn - b.turn))
        kept.set(key, start);
      return ref;
    },
    held(ref) {
      const start = kept.get(ref);
      return start === undefined
        ? undefined
        : { startId: start.startId, engine: start.engine, target: start.target };
    },
    release(ref) {
      kept.delete(ref);
    },
    newDocument() {
      document += 1;
      kept.clear();
    },
  };
}
