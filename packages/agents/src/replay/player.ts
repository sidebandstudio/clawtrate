// Plays a recording against an adapter under test, through the transport the adapter would
// otherwise have to the agent's program.

import type { Clock } from "../clock.ts";
import type { AgentTransport, ProgramExit } from "../transport.ts";
import type { Recording, RecordingEntry } from "./recording.ts";

export interface ReplayOptions {
  /**
   * Applied to the expected and the sent frame before they are compared, to drop or fix what
   * changes from run to run (ids the adapter makes, times). Returns a new value.
   */
  readonly normalize?: (frame: unknown) => unknown;
  /**
   * Where the player stops, before delivering that inbound frame, until released. A label alone
   * means its first inbound frame; a hold the recording cannot reach is refused.
   */
  readonly holdAt?: readonly HoldPoint[];
  /** With a clock, an entry's `afterMs` waits on it; without one, `afterMs` is ignored. */
  readonly clock?: Clock;
}

/** An inbound frame's label, and which of the inbound frames with that label: 1 (the default) is the first. */
export type HoldPoint = string | { readonly label: string; readonly occurrence?: number };

export interface ReplayPlayer {
  readonly transport: AgentTransport;
  /** Resolves once the player gets to this hold, held or already released. */
  reached(label: string, occurrence?: number): Promise<void>;
  /** Lets the player past this hold; safe before it gets there. */
  release(label: string, occurrence?: number): void;
  /**
   * Throws the first failure, or names the first frame or exit not yet delivered, or the first
   * entry the adapter never reached.
   */
  finish(): void;
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayError";
  }
}

interface Hold {
  released: boolean;
  readonly reached: Deferred;
  readonly release: Deferred;
}

type Delivery =
  | { readonly at: number; readonly frame: unknown }
  | { readonly at: number; readonly exit: ProgramExit };

export function playRecording(recording: Recording, options: ReplayOptions = {}): ReplayPlayer {
  const { entries } = recording;
  const normalize = options.normalize ?? ((frame: unknown) => frame);
  const holdKey = (label: string, occurrence = 1) => `"${label}" #${occurrence}`;
  const holdIndex = new Map<string, number>();
  const seen = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (entry.type !== "emit_inbound" || entry.label === undefined) return;
    const occurrence = (seen.get(entry.label) ?? 0) + 1;
    seen.set(entry.label, occurrence);
    holdIndex.set(holdKey(entry.label, occurrence), index);
  });
  const holds = new Map<number, Hold>();
  const holdsByKey = new Map<string, Hold>();
  for (const point of options.holdAt ?? []) {
    const { label, occurrence = 1 } = typeof point === "string" ? { label: point } : point;
    const key = holdKey(label, occurrence);
    const index = holdIndex.get(key);
    if (index === undefined || holdsByKey.has(key)) {
      const why = index === undefined ? "the recording has no such inbound frame" : "held twice";
      throw new ReplayError(`cannot hold at "${label}" #${occurrence}: ${why}`);
    }
    const hold = { released: false, reached: deferred(), release: deferred() };
    holds.set(index, hold);
    holdsByKey.set(key, hold);
  }
  const frameListeners = new Set<(frame: unknown) => void>();
  const exitListeners = new Set<(exit: ProgramExit) => void>();
  const queue: Delivery[] = [];
  let cursor = 0;
  let sleptAt = -1;
  let waiting = false;
  let flushing = false;
  let failure: ReplayError | null = null;

  const where = (index: number) => {
    const entry = entries[index];
    const label = entry && "label" in entry && entry.label ? ` (${entry.label})` : "";
    return `${recording.scenario} line ${index + 2}${label}`;
  };

  function fail(message: string): never {
    failure ??= new ReplayError(message);
    throw failure;
  }

  // A frame waits for a frame listener and an exit for an exit listener, in the recording's order.
  const deliverable = () => {
    const next = queue[0];
    if (next === undefined || failure) return false;
    return ("frame" in next ? frameListeners.size : exitListeners.size) > 0;
  };

  const flush = () => {
    if (flushing || !deliverable()) return;
    flushing = true;
    void Promise.resolve().then(() => {
      flushing = false;
      while (deliverable()) {
        const next = queue.shift()!;
        // What a listener throws (a wrong frame it sends, among others) fails the test at finish().
        try {
          if ("frame" in next) for (const listener of [...frameListeners]) listener(next.frame);
          else for (const listener of [...exitListeners]) listener(next.exit);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failure ??=
            error instanceof ReplayError
              ? error
              : new ReplayError(`a listener threw at ${where(next.at)}: ${message}`);
        }
      }
    });
  };

  const resumeAfter = (promise: Promise<void>) => {
    waiting = true;
    void promise.then(() => {
      waiting = false;
      drain();
    });
  };

  // Moves the cursor past inbound entries up to the next frame the adapter must send.
  const drain = () => {
    while (!waiting && cursor < entries.length) {
      const entry: RecordingEntry = entries[cursor]!;
      if (entry.type === "expect_outbound") break;
      if (entry.type === "runtime_exit") {
        const { status } = entry;
        const exit = "error" in entry ? { status, error: entry.error } : { status };
        queue.push({ at: cursor, exit });
        cursor += 1;
        continue;
      }
      const hold = holds.get(cursor);
      hold?.reached.resolve();
      if (hold && !hold.released) {
        resumeAfter(hold.release.promise);
        break;
      }
      if (options.clock && entry.afterMs && sleptAt !== cursor) {
        sleptAt = cursor;
        resumeAfter(options.clock.sleep(entry.afterMs));
        break;
      }
      queue.push({ at: cursor, frame: entry.frame });
      cursor += 1;
    }
    flush();
  };

  const transport: AgentTransport = {
    send(frame) {
      if (failure) throw failure;
      const entry = entries[cursor];
      if (entry === undefined) fail(`sent after the end of ${recording.scenario}: ${show(frame)}`);
      if (entry.type !== "expect_outbound") {
        fail(
          `sent ${show(frame)} at ${where(cursor)}, where the recording does not expect a frame`,
        );
      }
      const ahead = queue[0];
      if (ahead) fail(`sent ${show(frame)} while ${where(ahead.at)} is still undelivered`);
      const expected = show(normalize(entry.frame));
      const actual = show(normalize(frame));
      if (expected !== actual) {
        fail(`wrong frame at ${where(cursor)}\nexpected: ${expected}\n    sent: ${actual}`);
      }
      cursor += 1;
      drain();
    },
    onFrame(listener) {
      frameListeners.add(listener);
      flush();
      return () => frameListeners.delete(listener);
    },
    onExit(listener) {
      exitListeners.add(listener);
      flush();
      return () => exitListeners.delete(listener);
    },
  };

  function held(label: string, occurrence?: number): Hold {
    const hold = holdsByKey.get(holdKey(label, occurrence));
    if (!hold) throw new ReplayError(`${holdKey(label, occurrence)} is not held`);
    return hold;
  }

  drain();

  return {
    transport,
    reached(label, occurrence) {
      return held(label, occurrence).reached.promise;
    },
    release(label, occurrence) {
      const hold = held(label, occurrence);
      hold.released = true;
      hold.release.resolve();
    },
    finish() {
      if (failure) throw failure;
      const undelivered = queue[0];
      if (undelivered) throw new ReplayError(`${where(undelivered.at)} was never delivered`);
      const entry = entries[cursor];
      if (entry === undefined) return;
      if (entry.type === "expect_outbound") {
        throw new ReplayError(`never sent the frame at ${where(cursor)}: ${show(entry.frame)}`);
      }
      throw new ReplayError(`the recording stopped at ${where(cursor)}, before its end`);
    },
  };
}

/** JSON with object keys sorted, so key order never makes two frames differ. */
function show(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(show).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${show(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve = () => {};
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
