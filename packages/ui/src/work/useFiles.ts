// Keeping the Files tab's lists (work-pane.md, section 9): fetched when Files
// is shown, 600 ms after the last of a burst of file-tool results, after a
// history read while a finished change is not in the list yet or the list
// could not be read, when the engine's list of the task's files moves, on
// Refresh and when the connection returns. Never on a timer, and never while nobody is
// looking at the list.

import {
  changesUnlisted,
  finishedChanges,
  type ClawtrateBridge,
  type TaskFileList,
  type Transcript,
  type WorkspaceEntry,
  type WorkspacePage,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { onFolderStart } from "../bots/BotRules.tsx";
import { forgetTaskThumbs } from "./Thumb.tsx";

/** How long after the last file-tool result the list is fetched again. */
export const REFETCH_AFTER_MS = 600;

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)) || "The gateway did not answer.";

export type ListState = {
  list: TaskFileList | null;
  loading: boolean;
  /** Why the last fetch failed; with a list loaded, the list stays. */
  error: string | null;
};

export function useTaskFiles({
  bridge,
  taskKey,
  transcript,
  visible,
  online,
  connectedAt,
  filesRev,
}: {
  bridge: ClawtrateBridge;
  taskKey: string | null;
  transcript: Transcript | undefined;
  visible: boolean;
  online: boolean;
  connectedAt: number | null;
  /** On the engine, the task row's `filesRev`: it moves whenever the task's list does. */
  filesRev?: number | undefined;
}): ListState & { refreshed: number; refresh: () => void } {
  const refreshFor = useRef<string | null>(null);
  const [refreshed, setRefreshed] = useState(0);
  const [state, setState] = useState<ListState & { key: string | null }>({
    key: null,
    list: null,
    loading: false,
    error: null,
  });
  const generation = useRef(0);
  const fetchList = useCallback(() => {
    if (!taskKey) return;
    generation.current += 1;
    const mine = generation.current;
    setState((previous) =>
      previous.key === taskKey
        ? { ...previous, loading: true }
        : { key: taskKey, list: null, loading: true, error: null },
    );
    bridge.invoke({ type: "listTaskFiles", key: taskKey }).then(
      (list) => {
        if (mine !== generation.current) return;
        // Wait for the new sizes and missing flags before asking for any cover bytes.
        if (refreshFor.current === taskKey) {
          refreshFor.current = null;
          forgetTaskThumbs(bridge, taskKey);
          setRefreshed(mine);
        }
        setState({ key: taskKey, list, loading: false, error: null });
      },
      (error: unknown) => {
        if (mine === generation.current)
          setState((previous) => ({
            key: taskKey,
            list: previous.key === taskKey ? previous.list : null,
            loading: false,
            error: message(error),
          }));
      },
    );
  }, [bridge, taskKey]);

  // Shown, a different task, the connection back, or the engine's list moved: fetch.
  useEffect(() => {
    if (visible && online && taskKey) queueMicrotask(fetchList);
  }, [visible, online, taskKey, connectedAt, filesRev, fetchList]);

  // A file tool's result landed: once, 600 ms after the last of a burst.
  const changes = transcript ? finishedChanges(transcript) : 0;
  const seen = useRef(changes);
  useEffect(() => {
    if (changes === seen.current) return;
    seen.current = changes;
    if (!visible || !online) return;
    const timer = setTimeout(fetchList, REFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [changes, visible, online, fetchList]);

  const current: ListState =
    state.key === taskKey ? state : { list: null, loading: false, error: null };

  // The gateway lists a file from its stored transcript, so a list read before it stored the
  // tool's result, or one that failed, does not show the change. While a finished change is
  // missing from the list, or the list could not be read at all, each history read (the
  // gateway's signal that it stored more of the task) fetches the list again, 600 ms after the
  // last; never on a timer.
  const loadedAt = transcript?.loadedAt ?? null;
  const unlisted =
    transcript !== undefined &&
    (current.list === null ? current.error !== null : changesUnlisted(transcript, current.list));
  const seenLoad = useRef(loadedAt);
  useEffect(() => {
    if (loadedAt === seenLoad.current) return;
    seenLoad.current = loadedAt;
    if (!unlisted || !visible || !online) return;
    const timer = setTimeout(fetchList, REFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [loadedAt, unlisted, visible, online, fetchList]);

  return {
    list: current.list,
    loading: current.loading,
    error: current.error,
    refreshed,
    refresh: () => {
      if (bridge.getState().connection.engine) refreshFor.current = taskKey;
      fetchList();
    },
  };
}

export type FolderState = {
  entries: WorkspaceEntry[];
  totalEntries: number;
  nextOffset: number;
  checkedAt: number | null;
  loading: boolean;
  missing: boolean;
  error: string | null;
};

const emptyFolder: FolderState = {
  entries: [],
  totalEntries: 0,
  nextOffset: 0,
  checkedAt: null,
  loading: true,
  missing: false,
  error: null,
};

/**
 * Whether a page goes on from the entries shown with none repeated or skipped, when the mark it was
 * read from may be theirs or the one after `start`. A page that holds a name already shown was read
 * from the mark after `start`. Otherwise a name can be skipped only where `start` ends past the
 * entries shown, and then the page holds that last name unless it was read from after it.
 */
function goesOn(shown: WorkspaceEntry[], start: WorkspacePage, page: WorkspacePage): boolean {
  const before = new Set(shown.map((entry) => entry.path));
  const last = start.entries.at(-1)?.path;
  return (
    !page.entries.some((entry) => before.has(entry.path)) &&
    [...shown, ...page.entries].some((entry) => entry.path === last)
  );
}

/**
 * A folder of the bot's workspace, one page at a time. Read again from its start, it is read as far
 * as it was shown: `loaded` keeps how far, for the person who opens a file in it and comes back.
 */
export function useWorkspaceFolder(
  bridge: ClawtrateBridge,
  botId: string,
  path: string,
  online: boolean,
  loaded: RefObject<Record<string, number>>,
): FolderState & { more: () => void; refresh: () => void } {
  const [state, setState] = useState<FolderState>(emptyFolder);
  const generation = useRef(0);
  // The entries on screen and the page number after them, and the first page read elsewhere that
  // has since replaced that number's mark. Until the next Show more nothing on screen changes: this
  // folder may be hidden, and its rows settle the scroll of the pane that Settings shares.
  const shown = useRef<Pick<FolderState, "entries" | "nextOffset">>(emptyFolder);
  const start = useRef<WorkspacePage | null>(null);
  // Every such page heard since the read under way was asked: it may follow any one's mark.
  const since = useRef<WorkspacePage[]>([]);
  const load = useCallback(
    function read(offset: number): void {
      generation.current += 1;
      const mine = generation.current;
      const asked = start.current;
      since.current = [];
      const before = offset === 0 ? [] : (asked ?? shown.current).entries;
      setState((previous) => ({ ...previous, loading: true }));
      bridge.invoke({ type: "listWorkspace", botId, path, offset }).then(
        (page: WorkspacePage) => {
          if (mine !== generation.current) return;
          // The mark was replaced around this read, and the page does not follow what is shown:
          // read it again, now surely from the mark after the page heard of.
          if (offset > 0 && !since.current.every((each) => goesOn(before, each, page))) {
            read(offset);
            return;
          }
          const entries = [...before, ...page.entries];
          shown.current = { entries, nextOffset: page.nextOffset };
          start.current = null;
          if (page.nextOffset < page.totalEntries && entries.length < (loaded.current[path] ?? 0)) {
            read(page.nextOffset);
            return;
          }
          loaded.current[path] = entries.length;
          setState({
            entries,
            totalEntries: page.totalEntries,
            nextOffset: page.nextOffset,
            checkedAt: page.checkedAt,
            loading: false,
            missing: page.missing,
            error: null,
          });
        },
        (error: unknown) => {
          if (mine !== generation.current) return;
          setState((previous) => ({
            ...previous,
            loading: false,
            error: message(error),
          }));
        },
      );
    },
    [bridge, botId, path, loaded],
  );
  useEffect(() => {
    if (online) queueMicrotask(() => load(0));
  }, [load, online]);
  useEffect(() => {
    const heard = (page: WorkspacePage) => {
      if (page.botId !== botId || page.path !== path) return;
      // Only a page with more after it leaves a mark.
      if (page.nextOffset < page.totalEntries && page.nextOffset === shown.current.nextOffset)
        since.current.push((start.current = page));
    };
    const stop = onFolderStart(bridge, heard);
    return () => {
      stop();
      start.current = null;
    };
  }, [bridge, botId, path]);
  return {
    ...state,
    more: () => load(state.nextOffset),
    refresh: () => load(0),
  };
}
