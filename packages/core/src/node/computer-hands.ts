// The native helper (its source, `computer.swift`, left the app in #2509) as the computer node's
// `Hands`: one process, started on first use and again after it ends, so a release after the helper
// died goes to a fresh one; one JSON request per line and its answer on the line it writes back.
// `stop` is answered by the helper at once, ahead of anything queued.

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { Hands } from "../computer-node.ts";

/** Each request's limit; a post's own waits are capped by the helper (a held key, 10 s). */
const REQUEST_MS = 30_000;

export type HelperHands = Hands & {
  /** macOS's Screen Recording prompt, from the helper so that it names the app that started it. */
  ask(): Promise<{ screen: boolean }>;
  onGone(gone: () => void): () => void;
  close(): void;
};

/** `args` go to `path`: the hosted proof starts the helper through a launcher of its own. */
export function helperHands(path: string, args: string[] = []): HelperHands {
  let child: ChildProcess | null = null;
  let next = 1;
  /** Told when a helper ends that was not closed on purpose. */
  const listeners = new Set<() => void>();
  type Waiting = Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>;
  /** Each process's own waiting calls: one that ends fails its own, never a newer one's. */
  const waitingOn = new WeakMap<ChildProcess, Waiting>();

  function started(): ChildProcess {
    if (child) return child;
    const made = spawn(path, args, { stdio: ["pipe", "pipe", "ignore"] });
    const pending: Waiting = new Map();
    waitingOn.set(made, pending);
    const failAll = (why: string) => {
      for (const { reject } of pending.values()) reject(new Error(why));
      pending.clear();
    };
    made.on("exit", () => {
      const unasked = child === made;
      if (unasked) child = null;
      failAll("the computer helper ended");
      if (unasked) for (const gone of [...listeners]) gone();
    });
    made.on("error", () => {
      if (child === made) child = null;
      failAll("the computer helper could not start");
    });
    // A helper that stopped reading (it is ending) fails what waits on it, never the app.
    made.stdin!.on("error", () => failAll("the computer helper ended"));
    createInterface({ input: made.stdout! }).on("line", (line) => {
      let answer: { id?: unknown; result?: unknown; error?: unknown };
      try {
        answer = JSON.parse(line) as typeof answer;
      } catch {
        return;
      }
      const waiting = pending.get(Number(answer.id));
      if (!waiting) return;
      pending.delete(Number(answer.id));
      if (typeof answer.error === "string") waiting.reject(new Error(answer.error));
      else waiting.resolve(answer.result);
    });
    child = made;
    return made;
  }
  const call = <T>(op: string, fields: Record<string, unknown> = {}): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = next++;
      const helper = started();
      const pending = waitingOn.get(helper)!;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`the computer helper did not answer ${op}`));
      }, REQUEST_MS);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      helper.stdin!.write(`${JSON.stringify({ id, op, ...fields })}\n`);
    });

  return {
    status: () => call("status"),
    displays: () => call("displays"),
    capture: (request) => call("capture", request),
    cursor: () => call("cursor"),
    post: (event, guard) => call("post", { event, ...guard }),
    release: async (events) => {
      await call("release", { events });
    },
    stop: async (use) => {
      await call("stop", { use });
    },
    ask: () => call("ask"),
    onGone: (gone) => {
      listeners.add(gone);
      return () => listeners.delete(gone);
    },
    close: () => {
      // Its stdin closing ends it; nothing is signalled.
      child?.stdin?.end();
      child = null;
    },
  };
}
