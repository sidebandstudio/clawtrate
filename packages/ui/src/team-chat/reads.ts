// What the engine reads for a bot team's open chat (#4322), held while the chat is drawn: what each
// bot said and asked for there, whole, and where each stands. Read when the chat opens, then once
// for each change the app is told of, never on a clock.
import {
  gatewayStamp,
  onlyWriting,
  openChat,
  waitsForPerson,
  type ClawtrateState,
  type ClawtrateBridge,
  type ExchangePlace,
  type Task,
  type TeamAsked,
  type TeamEntry,
  type Transcript,
} from "@clawtrate/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/** The most entries held, and of how many characters: the oldest give way. */
export const MAX_TEAM_ENTRIES = 400;
export const MAX_TEAM_ENTRY_CHARS = 2_000_000;

export type TeamRead = {
  entries: readonly TeamEntry[];
  asked: readonly TeamAsked[];
  /** Where the entries before those held end; null when there are none. */
  earlier: ExchangePlace | null;
  /** The engine answered once. */
  ready: boolean;
};

const NOTHING_READ: TeamRead = { entries: [], asked: [], earlier: null, ready: false };

const order = (a: ExchangePlace, b: ExchangePlace) => a.at - b.at || a.n - b.n;
const sizeOf = (entry: TeamEntry) => (entry.kind === "answer" ? entry.text.length : 2_000);

/** The entries with those just read in place of what they were, oldest first, within the bound. */
export function withEntries(
  held: readonly TeamEntry[],
  read: readonly TeamEntry[],
): { entries: TeamEntry[]; dropped: ExchangePlace | null } {
  const all = [...new Map([...held, ...read].map((entry) => [entry.id, entry])).values()].toSorted(
    order,
  );
  let chars = 0;
  let from = all.length;
  while (from > 0 && all.length - from < MAX_TEAM_ENTRIES) {
    chars += sizeOf(all[from - 1]!);
    if (chars > MAX_TEAM_ENTRY_CHARS && from < all.length) break;
    from -= 1;
  }
  const kept = all.slice(from);
  const first = kept[0];
  return {
    entries: kept,
    dropped: from > 0 && first ? { at: first.at, n: first.n } : null,
  };
}

/** Whether what a bot said may be other than what was read: it answered, or something it asks changed. */
export function entriesMayDiffer(before: TeamAsked | undefined, now: TeamAsked): boolean {
  const told = (each: TeamAsked | undefined) =>
    each?.state === "waiting" || each?.state === "answered" || each?.state === "stopped";
  return told(now) || told(before) || (now.state === "gone" && before?.state !== "gone");
}

/** The tasks a bot was asked in from the chat, as the chat's own messages and calls say. */
export function askedFrom(transcript: Pick<Transcript, "runs" | "items"> | undefined): Set<string> {
  const keys = new Set<string>();
  for (const run of transcript?.runs ?? [])
    for (const { messaged } of run.steps) if (messaged?.taskId) keys.add(messaged.taskId);
  for (const { handedTo } of transcript?.items ?? []) if (handedTo) keys.add(handedTo.taskKey);
  return keys;
}

/** Whether a bot waits for the person in a task that wasn't asked for in the chat (`askedFrom`). */
export const waitsElsewhere = (
  tasks: readonly Task[] | undefined,
  asked: ReadonlySet<string>,
): boolean => tasks?.some((task) => waitsForPerson(task) && !asked.has(task.key)) === true;

/**
 * Each task a bot was asked in from the chat, as the app's list has it now, also of a bot the chat
 * didn't begin with: a line that changes when there may be more to read. Null while there is no
 * engine to read from.
 */
export function teamSignal(
  state: ClawtrateState,
  taskKey: string,
  known: ReadonlySet<string>,
): string | null {
  const { connection, transcripts, tasksByBot } = state;
  if (connection.botTeamOpen !== true || connection.status !== "connected") return null;
  const keys = new Set([...known, ...askedFrom(transcripts[taskKey])]);
  const lines = Object.values(tasksByBot).flatMap((tasks) =>
    tasks.flatMap((task) => {
      if (!keys.delete(task.key)) return [];
      const asks = task.openRequests?.join(",") ?? "";
      return [`${task.key} ${task.status} ${task.updatedAt} ${task.asking?.live ?? false} ${asks}`];
    }),
  );
  // One not listed yet is news of its own.
  return [`${connection.gatewayId} ${connection.connectedAt}`, ...lines, ...keys].join("\n");
}

const keyOf = (line: string) => line.split(" ", 1)[0]!;

/** The tasks whose line isn't the one it was; null when everything is to be read. */
export function changedTasks(before: string | null, now: string): string[] | null {
  if (before === null) return null;
  const [was, ...old] = before.split("\n");
  const [is, ...lines] = now.split("\n");
  if (was !== is) return null;
  const held = new Set(old);
  return [...new Set(lines.filter((line) => !held.has(line)).map(keyOf))];
}

/**
 * The reads of the open chat `taskKey`; nothing for any other chat (`open` false) or from an engine
 * without them. `since`: when the oldest message shown was said, back to which it reads.
 */
export function useTeamRead(
  bridge: Pick<ClawtrateBridge, "getState" | "subscribe" | "invoke">,
  taskKey: string,
  open: boolean,
  since: number | null,
): TeamRead {
  const [read, setRead] = useState<TeamRead>(NOTHING_READ);
  const held = useRef(read);
  const keep = useCallback((next: TeamRead) => {
    held.current = next;
    setRead(next);
  }, []);

  const signalOf = useCallback(
    (state: ClawtrateState, asked: readonly TeamAsked[]) =>
      open ? teamSignal(state, taskKey, new Set(asked.map((each) => each.taskKey))) : null,
    [taskKey, open],
  );
  const snapshot = () => signalOf(bridge.getState(), held.current.asked);
  const signal = useSyncExternalStore(
    useCallback((changed) => bridge.subscribe(changed), [bridge]),
    snapshot,
    snapshot,
  );
  const seen = useRef<string | null>(null);
  const reading = useRef(false);
  const drawn = useRef(true);
  useEffect(() => {
    drawn.current = true;
    return () => void (drawn.current = false);
  }, []);

  const readOn = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    const page = async (more: { before?: ExchangePlace; startedKey?: string }) => {
      const stamp = gatewayStamp(bridge.getState().connection);
      const got = await bridge.invoke({ type: "readTeamEntries", key: taskKey, stamp, ...more });
      return got.status === "page" ? got : null;
    };
    // The change a read just failed for: it isn't tried again until there is another.
    let failed: string | null = null;
    // What changes while one read is out is one more read after it, however much it was.
    while (drawn.current) {
      const state = bridge.getState();
      const now = signalOf(state, held.current.asked);
      if (now === null || now === seen.current || now === failed) break;
      try {
        const changed = changedTasks(seen.current, now);
        const stamp = gatewayStamp(state.connection);
        const list = await bridge.invoke({ type: "readTeamAsked", key: taskKey, stamp });
        if (list.status === "unsupported") break;
        const before = new Map(held.current.asked.map((each) => [each.taskKey, each]));
        const differ = list.asked.filter(
          (each) =>
            (changed === null ||
              changed.includes(each.taskKey) ||
              before.get(each.taskKey)?.state !== each.state) &&
            entriesMayDiffer(before.get(each.taskKey), each),
        );
        let { entries, earlier } = held.current;
        // Deleting a helper task can leave a shorter copy of its answer in the chat,
        // or nothing at all. Drop the old task’s rows before adding back what remains.
        const gone = new Set(
          differ.filter((each) => each.state === "gone").map((each) => each.taskKey),
        );
        if (gone.size) entries = entries.filter((entry) => !gone.has(entry.taskKey));
        if (changed === null || differ.length > 1) {
          const newest = await page({});
          if (newest) {
            ({ entries } = withEntries(changed === null ? [] : entries, newest.entries));
            if (changed === null) ({ earlier } = newest);
          }
        }
        // One bot's alone, or one so far back that the newest page hasn't it.
        const missing = differ.filter(
          (each) =>
            differ.length === 1 ||
            ((each.state === "answered" || each.state === "gone") &&
              !entries.some((entry) => entry.kind === "answer" && entry.taskKey === each.taskKey)),
        );
        if (changed !== null)
          for (const { taskKey: startedKey } of missing) {
            const one = await page({ startedKey });
            if (one) ({ entries } = withEntries(entries, one.entries));
          }
        if (!drawn.current) break;
        // As it was when the read was asked for, with every task the read names.
        seen.current = signalOf(state, list.asked);
        keep({ asked: list.asked, entries, earlier, ready: true });
      } catch {
        // The connection went, or the engine is busy: what was read stays, and the next change reads
        // it all, also one that came while this read was out.
        seen.current = null;
        failed = now;
      }
    }
    reading.current = false;
  }, [bridge, taskKey, signalOf, keep]);

  useEffect(() => {
    void readOn();
  }, [signal, readOn]);

  // As older messages are shown, what was said among them; the page before, once for each.
  const { earlier, entries } = read;
  const oldest = entries[0]?.at ?? null;
  const more =
    earlier !== null &&
    since !== null &&
    oldest !== null &&
    since < oldest &&
    entries.length < MAX_TEAM_ENTRIES;
  useEffect(() => {
    if (!more) return;
    let live = true;
    const { connection } = bridge.getState();
    bridge
      .invoke({
        ...{ type: "readTeamEntries", key: taskKey, stamp: gatewayStamp(connection) },
        before: earlier,
      })
      .then((page) => {
        if (!live || page.status !== "page") return;
        const next = withEntries(page.entries, held.current.entries);
        keep({
          ...held.current,
          entries: next.entries,
          earlier: next.dropped === null ? page.earlier : null,
        });
      })
      .catch(() => {});
    return () => void (live = false);
  }, [bridge, taskKey, more, earlier, keep]);
  return read;
}

/** The lead's live words are separate from the team's history until the reply is whole. */
export function useTeamHistory(
  transcript: Transcript | undefined,
  lead: string,
  read: TeamRead | null,
  paused?: readonly string[],
) {
  const held = useRef(transcript);
  if (!read || !transcript || !held.current || !onlyWriting(held.current, transcript))
    held.current = transcript;
  const said = held.current;
  return useMemo(
    () => (said && read ? openChat(said, lead, read, paused) : null),
    [said, lead, read, paused],
  );
}
