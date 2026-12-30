// What waits for the person from Slack and Discord in the open task (#4187), with its words. The
// engine gives those only when asked, so they are read as the task opens, after each reconnect, and
// each time the task list tells of a change; a press reads them again, and so does a read that tells
// of more than the list. Kept nowhere but here.

import {
  gatewayStamp,
  MAX_SERVICE_LINKS,
  serviceWaitId,
  waitsForAnswer,
  type ConnectionState,
  type ServiceLinksState,
  type ServiceWaitCard,
  type ServiceWaitDecision,
  type Task,
  type TaskServiceWait,
  type Transcript,
} from "@clawtrate/core";
import { createContext, useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { useBridge } from "../bridge.tsx";

/** One card. `seen`: it waited while the task was open. `gone`: the engine tells of it no more. */
export type ShownWait = ServiceWaitCard & { seen: boolean; gone: boolean; dismissed: boolean };

/** Whether the person can answer it now. */
export const waitsHere = (wait: ShownWait): boolean => !wait.gone && waitsForAnswer(wait.stands);

/**
 * The cards after a read. One the engine no longer tells of stays for as long as the task is open:
 * its link ended or moved, or it was answered, and the person was looking at it.
 */
export function waitsAfter(
  before: readonly ShownWait[],
  read: readonly ServiceWaitCard[],
): ShownWait[] {
  const had = new Map(before.map((each) => [each.seq, each]));
  const now = read.map((card) => {
    const seen = had.get(card.seq)?.seen === true || waitsForAnswer(card.stands);
    return { ...card, seen, gone: false, dismissed: false };
  });
  const listed = new Set(read.map(({ seq }) => seq));
  const left = before
    .filter(({ seq }) => !listed.has(seq))
    .map((each) => ({ ...each, gone: true }));
  return [...now, ...left].sort((a, b) => a.seq - b.seq);
}

/** Whether it waits for the person or is going out: how it ends is still to be read. */
const unsettled = ({ stands }: Pick<ServiceWaitCard, "stands">): boolean =>
  waitsForAnswer(stands) || stands === "posting";

/**
 * Whether a read tells of something waiting, or going out, that the task list doesn't. The list is
 * about to, or it never will: what is settled at once is gone from it before it was told.
 */
export const unlisted = (
  read: readonly ServiceWaitCard[],
  listed: readonly TaskServiceWait[],
): boolean =>
  read.some(
    (card) =>
      unsettled(card) &&
      !listed.some((each) => each.seq === card.seq && each.stands === card.stands),
  );

/** Without each late message that has its answer under way or given: its run shows that. */
export const drawnWaits = (
  waits: readonly ShownWait[],
  runs: Transcript["runs"],
  answered: ReadonlySet<number>,
): ShownWait[] =>
  waits.filter(
    ({ gone, messageId, seq, stands }) =>
      !(gone && stands === "start") ||
      !(answered.has(seq) || runs.some((run) => run.anchorItemId === messageId)),
  );

export type ServiceWaits = {
  waits: readonly ShownWait[];
  decide(wait: ShownWait, decision: ServiceWaitDecision): Promise<void>;
};

const NONE: readonly ShownWait[] = [];
export const NO_WAITS: ServiceWaits = {
  waits: NONE,
  decide: () => Promise.reject(new Error("Nothing waits here.")),
};
export const ServiceWaitsContext = createContext<ServiceWaits>(NO_WAITS);

/** A read that failed while something waits, or a card shows no end, is tried again after this long. */
const RETRY_MS = 5_000;
/** One that tells of more than the task list does is followed by another after this long. */
const AGAIN_MS = 2_000;

type Held = { key: string | null; waits: readonly ShownWait[]; answered: ReadonlySet<number> };

export function useServiceWaits(
  task: Pick<Task, "key" | "botId" | "serviceWaits"> | null,
  runs: Transcript["runs"] | undefined,
  connection: ConnectionState,
  links: ServiceLinksState | undefined,
): ServiceWaits {
  const { invoke } = useBridge();
  const { gatewayId, hello, target } = connection;
  // Connected and read: before that the engine isn't known, and its links may not be told yet.
  const connected = connection.status === "connected" && gatewayId !== null;
  const key = task?.key ?? null;
  const [held, setHeld] = useState<Held>({ key, waits: NONE, answered: new Set() });
  if (held.key !== key) setHeld({ key, waits: NONE, answered: new Set() });
  const [presses, setPresses] = useState(0);
  // The task can name a wait beyond the links the app keeps. Read it through to its outcome.
  const linked =
    links?.links.some(({ botId }) => botId === task?.botId) === true ||
    (links?.links.length === MAX_SERVICE_LINKS &&
      ((task?.serviceWaits?.length ?? 0) > 0 || (held.key === key && held.waits.length > 0)));
  const told = JSON.stringify(task?.serviceWaits ?? []);
  // What went out has left the list, and only a read says how it ended.
  const endless = useEffectEvent(() => held.waits.some((each) => !each.gone && unsettled(each)));

  useEffect(() => {
    if (!connected || key === null) return;
    const take = (read: readonly ServiceWaitCard[]) =>
      setHeld((now) => {
        if (now.key !== key || (read.length === 0 && now.waits.length === 0)) return now;
        return { ...now, waits: waitsAfter(now.waits, read) };
      });
    if (!linked) {
      take([]);
      return;
    }
    let over = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const listed = JSON.parse(told) as TaskServiceWait[];
    // Something waits, by the list or by the last read.
    let waits = listed.length > 0;
    const stamp = { ...gatewayStamp({ gatewayId, target }), hello };
    const read = () =>
      void invoke({ type: "readServiceWaits", key, stamp }).then(
        (cards) => {
          if (over) return;
          take(cards);
          const more = unlisted(cards, listed);
          waits = more || listed.length > 0;
          if (more) retry = setTimeout(read, AGAIN_MS);
        },
        () => {
          if (!over && (waits || endless())) retry = setTimeout(read, RETRY_MS);
        },
      );
    read();
    return () => {
      over = true;
      clearTimeout(retry);
    };
  }, [connected, gatewayId, hello, invoke, key, linked, presses, target, told]);

  const decide = useCallback(
    async ({ reply, seq }: ShownWait, decision: ServiceWaitDecision) => {
      const digest = decision === "post" ? (reply?.digest ?? null) : null;
      try {
        await invoke({
          type: "decideServiceWait",
          seq,
          decision,
          digest,
          stamp: { ...gatewayStamp({ gatewayId, target }), hello },
        });
        // Settled here at once; the read that follows says how the engine has it.
        if (decision === "answer" || decision === "dismiss")
          setHeld((now) => {
            if (now.key !== key) return now;
            const dismissed = decision === "dismiss";
            return {
              key,
              waits: now.waits.map((each) =>
                each.seq === seq ? { ...each, dismissed, gone: true } : each,
              ),
              answered: dismissed ? now.answered : new Set([...now.answered, seq]),
            };
          });
      } finally {
        setPresses((count) => count + 1);
      }
    },
    [gatewayId, hello, invoke, key, target],
  );

  const { answered } = held;
  const all = held.key === key ? held.waits : NONE;
  const waits = useMemo(() => drawnWaits(all, runs ?? [], answered), [all, runs, answered]);
  return useMemo(() => ({ waits, decide }), [waits, decide]);
}

/** What waits here, as "Review", ⌘J and a notification go to it. */
export const openWaits = (waits: readonly ShownWait[]) =>
  waits.filter(waitsHere).map(({ at, seq }) => ({ at, id: serviceWaitId(seq) }));
