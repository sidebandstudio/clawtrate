// What a person is told when the engine itself fails at a request, and the line its log gets. The
// words never carry the error's own, which can name a path or a system's code.
import { NothingKept } from "./nothing-kept.ts";
import { isFull } from "./record-copy.ts";
import { FAULT_LINE, FAULT_UNKNOWN, fullDiskLine, ROOM_THEN_AGAIN } from "./wire/frames.ts";
import { EngineClosingError } from "./worker.ts";

/** The kinds that are about one chat; a full disk names the computer by it. */
const OF_A_CHAT = /^(?:message|task|turn|request|call|file)\./;

/**
 * Why a request of `kind` that threw `error` failed. `undone`: it is known that nothing was kept, so
 * it can be sent again. Else that is said, so nobody does the same twice.
 */
export function faultWords(kind: string, error: unknown, undone: boolean): string {
  if (error instanceof NothingKept) {
    const { cause, message } = error;
    const own = cause instanceof EngineClosingError || isFull(cause);
    return own ? faultWords(kind, cause, true) : message;
  }
  if (error instanceof EngineClosingError) return error.message;
  if (!isFull(error)) return undone ? FAULT_LINE : FAULT_UNKNOWN;
  return `${fullDiskLine(OF_A_CHAT.test(kind))} ${undone ? ROOM_THEN_AGAIN : FAULT_UNKNOWN}`;
}

/** A kind's faults are told to the log at most this often: a full disk isn't filled by them. */
const FAULT_LOG_MS = 60_000;

/** Tells `log` of a fault: the request's kind and the error's name and code, never its message. */
export function faultLog(log: ((line: string) => void) | undefined, now: () => number) {
  const told = new Map<string, number>();
  return (kind: string, error: unknown): void => {
    const at = now();
    const last = told.get(kind);
    // A clock set back tells it again.
    if (last !== undefined && at >= last && at - last < FAULT_LOG_MS) return;
    told.set(kind, at);
    const { name, code, errcode } = (error ?? {}) as Record<string, unknown>;
    const said = [name, code, errcode].filter((each) => /^\w{1,40}$/.test(String(each ?? "")));
    try {
      log?.(`${kind} failed in the engine: ${said.join(" ") || "unknown"}.`);
    } catch {
      // A log that fails changes nothing of the answer.
    }
  };
}
