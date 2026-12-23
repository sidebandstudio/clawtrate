// Asks T3 Code, about once a minute, what has become of each thread a bot wrote to or started (#49):
// one read a thread, one after the other, with the command and the limits of the bot's own read
// tool. It asks nothing while no thread is open. What is open is in the record, so a restart goes on
// with it. No answer says nothing: it asks again a minute later. An end counts once two looks in a
// row say it: a thread looks over for a moment while T3 Code starts again in the middle of a run, or
// before work in the background wakes it. `heard.ts` decides what the bot is told.
import { randomUUID } from "node:crypto";
import type { SchedulerClock } from "../checkins/scheduler.ts";
import type { EngineRecord } from "../record.ts";
import { heardText, type T3CodeReach } from "../tools/t3code.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import {
  errorLine,
  heardOf,
  isEnd,
  saysNoThread,
  t3Args,
  T3_READ_MESSAGES,
  threadOf,
} from "./answers.ts";
import { T3_WATCH_MS, watchOver, type T3HeardPayload } from "./heard.ts";
import { runT3 } from "./run.ts";

/** How long it waits between two rounds. */
export const T3_LOOK_MS = 60_000;

export interface T3Watcher {
  start(): void;
  /** Ends the round under way with its command; nothing is written once it resolves. */
  stop(): Promise<void>;
  /** The last error a round threw; the next one tries again. */
  readonly lastError: unknown;
}

export function createT3Watcher(options: {
  record: EngineRecord;
  clock: SchedulerClock;
  t3: T3CodeReach;
}): T3Watcher {
  const { record, clock, t3 } = options;
  const ending = new AbortController();
  const { signal } = ending;
  let cancel: (() => void) | undefined;
  let round: Promise<void> = Promise.resolve();
  let lastError: unknown;

  const say = (payload: T3HeardPayload): void =>
    void record.commit({
      id: `${REPORT_ID_PREFIX}t3:${randomUUID()}`,
      kind: "t3.heard",
      payload: { ...payload },
      at: clock.now(),
    });

  /** The calls still asked about, once those that are over are closed. */
  const open = () => {
    const [over, rows] = record.view((state) => {
      const all = state.t3Watched();
      const done = all.filter((row) => watchOver(state, row));
      return [done, all.filter((row) => !done.includes(row))];
    });
    if (over.length > 0) say({ ids: over.map(({ id }) => id) });
    return rows;
  };

  /** The end the last look at each call saw. */
  const seen = new Map<string, string>();

  /** One round. Those a day old are asked about here once more; an end just seen is looked at again. */
  const look = async (): Promise<void> => {
    const rows = open();
    if (rows.length === 0) return;
    const old = rows.filter((row) => clock.now() - row.at >= T3_WATCH_MS).map(({ id }) => id);
    const fresh = new Set<string>();
    await ask(new Set(rows.map((row) => row.threadId!)), fresh);
    const left = open().filter(({ id }) => old.includes(id) && !fresh.has(id));
    if (left.length > 0 && !signal.aborted)
      say({ ids: left.map(({ id }) => id), heard: "expired" });
  };

  /** Asks about each thread in turn; `fresh` gets the calls whose end only this look saw. */
  const ask = async (threads: ReadonlySet<string>, fresh: Set<string>): Promise<void> => {
    const found = await t3.find();
    if (found === undefined) return;
    for (const threadId of threads) {
      if (signal.aborted) return;
      const asked = open().filter((row) => row.threadId === threadId);
      if (asked.length === 0) continue;
      const ran = await runT3(found, t3Args.show(threadId, T3_READ_MESSAGES), {
        env: t3.env,
        ...(t3.cwd === undefined ? {} : { cwd: t3.cwd }),
        ...(t3.ms === undefined ? {} : { ms: t3.ms }),
        signal,
      });
      if (signal.aborted) return;
      // It answers nothing now: the others would only wait as long each.
      if (ran.timedOut || ran.notStarted) return;
      const thread = ran.code === 0 ? threadOf(ran.stdout) : undefined;
      const gone = ran.code !== 0 && saysNoThread(errorLine(ran.stderr) ?? "");
      if (thread === undefined && !gone) continue;
      // Each chat that wrote to it hears for itself.
      for (const rows of Map.groupBy(asked, (row) => row.taskId).values()) {
        const news = Map.groupBy(rows, (row) => (thread ? heardOf(thread, row) : "gone"));
        for (const [heard, each] of news) {
          const ids = each.map(({ id }) => id);
          const again = ids.every((id) => seen.get(id) === heard);
          for (const id of ids) seen.delete(id);
          if (heard === undefined) continue;
          if (isEnd(heard) && !again) {
            for (const id of ids) {
              seen.set(id, heard);
              fresh.add(id);
            }
            continue;
          }
          const quiet = heard === "gone" || heard === "working" || heard === "expired";
          say({ ids, heard, ...(thread && !quiet && { text: heardText(heard, thread) }) });
        }
      }
    }
  };

  const loop = (): void => {
    cancel = clock.after(T3_LOOK_MS, () => {
      round = look()
        .catch((error: unknown) => {
          lastError = error;
        })
        .then(() => {
          if (!signal.aborted) loop();
        });
    });
  };

  return {
    start() {
      if (cancel === undefined) loop();
    },
    async stop() {
      cancel?.();
      ending.abort();
      await round;
    },
    get lastError() {
      return lastError;
    },
  };
}
