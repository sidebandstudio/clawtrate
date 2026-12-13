// The commands, reads and calls waiting for the engine's answer, each under its own id. The engine
// decides a command id once, so one whose answer a drop cut off is sent again, once, under the same
// id; a call writes outside the record, so it is never sent twice.
import type { RefusedLinkState } from "@clawtrate/core";
import {
  LINK_ARCHIVED,
  LINK_GONE,
  type ClientFrame,
  type Payload,
  type ServerFrame,
} from "@clawtrate/engine/wire";
import { NotAvailable, OutcomeUnknownError } from "./errors.ts";

export const NOT_CONNECTED = "Not connected to the engine.";

/**
 * The engine refused a command, a read or a call, in its own words; `taskId` when it was refused
 * for one task the command named (a link a message can't make), as the command named it, and with
 * it `linkState` when that task is archived or gone.
 */
export class EngineRefusal extends Error {
  readonly reason: string;
  // Plain fields, not `declare`: the phone's bundler (Babel) refuses `declare` on a class field.
  readonly taskId: string | undefined;
  readonly linkState: RefusedLinkState | undefined;

  constructor(reason: string, taskId?: string, linkState?: RefusedLinkState) {
    super(reason);
    this.name = "EngineRefusal";
    this.reason = reason;
    this.taskId = taskId;
    this.linkState = taskId === undefined ? undefined : linkState;
  }
}

/** What has become of a task a link is refused for, by the engine's own sentence for it. */
export const linkStateOf = (reason: string): RefusedLinkState | undefined =>
  reason === LINK_ARCHIVED ? "archived" : reason === LINK_GONE ? "gone" : undefined;

/** A request's id, and how many times it went out: what its caller knows of where it is. */
export type Went = { id: string | null; sends: number };

/** A command the engine took: the sequence it reached and the ids it made, in order. */
export type Committed = { sequence: number; made: string[] };

type Request = Extract<ClientFrame, { t: "command" | "read" | "call" }>;

interface Pending {
  frame: Request;
  /** Its id, and how many times it went out. */
  went: Went;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

export function createRequests(prefix: string) {
  const pending = new Map<string, Pending>();
  let count = 0;

  /** Every request `keep` does not take fails: one that went out may have taken effect. */
  const fail = (keep: (entry: Pending) => boolean = () => false) => {
    for (const [id, entry] of pending) {
      if (keep(entry)) continue;
      pending.delete(id);
      entry.reject(entry.went.sends > 0 ? new OutcomeUnknownError() : new Error(NOT_CONNECTED));
    }
  };

  return {
    /**
     * A new request; `send` gives it to the socket when one is ready. A read the socket didn't take
     * waits for the next connection. A command or call it didn't take fails at once, not
     * connected, and is never kept to go later: nothing changes on an engine without a press made
     * while it is there. `went`, when given, is kept up to date with its id and how many times it
     * went out.
     */
    add(
      t: Request["t"],
      kind: string,
      payload: Payload,
      send: ((frame: Request) => boolean) | null,
      went: Went = { id: null, sends: 0 },
    ) {
      return new Promise<unknown>((resolve, reject) => {
        if (send === null) return reject(new Error(NOT_CONNECTED));
        const frame = { t, id: `${prefix}:${++count}`, kind, payload };
        went.id = frame.id;
        const entry: Pending = { frame, went, resolve, reject };
        pending.set(frame.id, entry);
        let taken: boolean;
        try {
          taken = send(frame);
        } catch {
          taken = false;
          if (t === "read") {
            pending.delete(frame.id);
            return reject(new Error(NOT_CONNECTED));
          }
        }
        if (taken) went.sends = 1;
        else if (t !== "read") {
          pending.delete(frame.id);
          reject(new Error(NOT_CONNECTED));
        }
      });
    },
    /** On a new connection: everything still waiting goes (again). */
    resend(send: (frame: Request) => void) {
      for (const entry of pending.values()) {
        send(entry.frame);
        entry.went.sends += 1;
      }
    },
    /** After a drop: what went twice, or a call that went at all, will never be known. */
    dropped: () => fail((entry) => entry.went.sends < (entry.frame.t === "call" ? 1 : 2)),
    /** The connection ended for good. */
    fail: () => fail(),
    /** Another engine answers: nothing meant for the old one is sent, whether it went or not. */
    forget() {
      for (const entry of pending.values()) entry.reject(new OutcomeUnknownError());
      pending.clear();
    },
    settle(frame: Extract<ServerFrame, { t: "result" | "answer" }>) {
      const entry = pending.get(frame.id);
      if (entry === undefined) return;
      pending.delete(frame.id);
      if (!frame.ok) {
        const unknown = frame.reason === `unknown ${entry.frame.t}`;
        if (unknown) return entry.reject(new NotAvailable());
        const taskId = frame.t === "result" ? frame.taskId : undefined;
        return entry.reject(new EngineRefusal(frame.reason, taskId, linkStateOf(frame.reason)));
      }
      if (frame.t === "answer") return entry.resolve(frame.value);
      entry.resolve({ sequence: frame.sequence, made: frame.made });
    },
  };
}
