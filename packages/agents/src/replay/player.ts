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
  /** Labels the player stops at, before delivering that inbound frame, until released. */
  readonly holdAt?: readonly string[];
  /** With a clock, an entry's `afterMs` waits on it; without one, `afterMs` is ignored. */
  readonly clock?: Clock;
}

export interface ReplayPlayer {
  readonly transport: AgentTransport;
  /** Resolves once the player is stopped at this held label. */
  reached(label: string): Promise<void>;
  release(label: string): void;
  /** Throws the first failure, or names the first entry the adapter never reached. */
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

type Delivery = { readonly frame: unknown } | { readonly exit: ProgramExit };

export function playRecording(recording: Recording, options: ReplayOptions = {}): ReplayPlayer {
  const { entries } = recording;
  const normalize = options.normalize ?? ((frame: unknown) => frame);
  const holds = new Map<string, Hold>(
    (options.holdAt ?? []).map((label) => [
      label,
      { released: false, reached: deferred(), release: deferred() },
    ]),
  );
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

  const flush = () => {
    if (flushing || frameListeners.size === 0 || queue.length === 0) return;
    flushing = true;
    void Promise.resolve().then(() => {
      flushing = false;
      while (frameListeners.size > 0 && queue.length > 0) {
        const next = queue.shift()!;
        if ("frame" in next) for (const listener of [...frameListeners]) listener(next.frame);
        else for (const listener of [...exitListeners]) listener(next.exit);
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
        queue.push({ exit: "error" in entry ? { status, error: entry.error } : { status } });
        cursor += 1;
        continue;
      }
      const hold = entry.label === undefined ? undefined : holds.get(entry.label);
      if (hold && !hold.released) {
        hold.reached.resolve();
        resumeAfter(hold.release.promise);
        break;
      }
      if (options.clock && entry.afterMs && sleptAt !== cursor) {
        sleptAt = cursor;
        resumeAfter(options.clock.sleep(entry.afterMs));
        break;
      }
      queue.push({ frame: entry.frame });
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
      return () => exitListeners.delete(listener);
    },
  };

  drain();

  return {
    transport,
    reached(label) {
      const hold = holds.get(label);
      if (!hold) throw new ReplayError(`"${label}" is not a held label`);
      return hold.reached.promise;
    },
    release(label) {
      const hold = holds.get(label);
      if (!hold) throw new ReplayError(`"${label}" is not a held label`);
      hold.released = true;
      hold.release.resolve();
    },
    finish() {
      if (failure) throw failure;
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
