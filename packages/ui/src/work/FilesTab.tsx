// The Files tab (work-pane.md, sections 3 to 9): a short stack, the task's
// list, then a folder of the workspace, then a file. Back returns to the
// level above with its scroll and the row that was opened focused.

import {
  commandsSince,
  endedCommandRuns,
  fileMarks,
  finishedChanges,
  type Bot,
  type ClawtrateBridge,
  type FileMark,
  type TaskFile,
  type Transcript,
  type WorkspaceEntry,
} from "@clawtrate/core";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { clockTime } from "../format.ts";
import { menuHasKeyboard } from "../window-keys.ts";
import {
  BackIcon,
  FileIcon,
  FolderIcon,
  PinIcon,
  RefreshIcon,
  SearchIcon,
  SortIcon,
  WarnIcon,
} from "../icons.tsx";
import { hostReadsSave } from "../BotFiles.tsx";
import { Menu } from "../Menu.tsx";
import { readPreference, writePreference } from "../preferences.ts";
import { shownStamp } from "../stamp.ts";
import { shortcutKeys } from "../shortcut-keys.ts";
import { FileRow, onRowKeys, type RowPin } from "./FileRow.tsx";
import { folderOf, shownFolder, taskFileKey, uncheckedSentence } from "./files-format.ts";
import { choose, type FileRequest, type StepRef } from "./links.tsx";
import { artifactBelongs, type ArtifactRequest } from "./artifact-request.ts";
import { senderName } from "./file-sender.ts";
import { ArtifactReader } from "./ArtifactReader.tsx";
import { Reader } from "./Reader.tsx";
import {
  handedFiles,
  opens,
  placeOf,
  placeWords,
  rowOf,
  steppedRequest,
  type ReaderPlace,
} from "./reader-steps.ts";
import { folded } from "../menu-rows.ts";
import { comparisonKind, kindOf } from "./artifact.ts";
import { isGone, useGoneChanges } from "./cited-place.ts";
import { ReaderSteps, type Step } from "./ReaderSteps.tsx";
import {
  gatewayOf,
  keepOpen,
  keptOpen,
  placesOn,
  sameGateway,
  whenEmptied,
} from "./read-places.ts";
import {
  entryName,
  isDocument,
  sentEntries,
  sentPlace,
  sentRowKey,
  shownSent,
  type SentDocument,
  type SentEntry,
  type SentList,
  type SentRow,
} from "./sent-in-chat.ts";
import { entryKey, sameDay, SentEntryRow, SentInChat } from "./SentInChat.tsx";
import { useSentInChat } from "./useSentInChat.ts";
import { useTaskFiles, useWorkspaceFolder, type ListState } from "./useFiles.ts";
import { narrowing, NO_FILTER, shownFiles, type LibraryFilter } from "./library.ts";
import { LIBRARY_SEARCH_SCOPE, LibrarySearch } from "./LibrarySearch.tsx";
import { mayMoveFocus, openedByKey, openedFocus } from "./open-focus.ts";
import { sentFilePin, taskFilePin, useLibraryPins, type LibraryPins } from "./library-pins.ts";
import {
  coverFormat,
  isPdfName,
  isWordName,
  SentCover,
  TaskFileThumb,
  TaskPdfCover,
  TaskWordCover,
  wantsThumb,
} from "./Thumb.tsx";

export type Level =
  | { kind: "task" }
  /**
   * `shown`: on the engine, its path in the engine's names; the path itself is never shown. `filter`:
   * what was typed over its list when something was opened from it, for Back.
   */
  | { kind: "folder"; path: string; shown?: string; filter?: string; from: string | null }
  | {
      kind: "file";
      source: "task" | "workspace";
      path: string;
      /** On the engine, its name and its folder in the engine's names (null: outside it). */
      name?: string;
      folder?: string | null;
      /** On the engine, the other computer it was changed on (`TaskFile.worksOn`). */
      worksOn?: string;
      size: number | null;
      open: FileRequest | null;
      from: string | null;
    }
  | { kind: "artifact"; request: ArtifactRequest; from: string | null };

/** Where Files was for a task, kept while the app runs (section 1): at most this many tasks. */
const MAX_PLACES = 16;
type Place = { stack: Level[]; scroll: Record<string, number> };
const places = new Map<string, Place>();
function rememberPlace(key: string, place: Place) {
  places.delete(key);
  places.set(key, place);
  while (places.size > MAX_PLACES) places.delete(places.keys().next().value!);
}
// Another gateway's places are never used here (F-634).
whenEmptied(() => places.clear());
/** Requests already applied: each opens its file once, so a file closed on purpose stays closed. */
const applied = new WeakSet<object>();

/** The file a request moved to with Previous and Next: Files shows it again when it opens again. */
const stepped = new WeakMap<ArtifactRequest, ArtifactRequest>();
/** The Library row that opened a kept file, even after Previous or Next changed the file. */
const openedFrom = new WeakMap<ArtifactRequest, string>();

/**
 * The levels of `stack` that stand: a handed-over file's only while it is `current`, or the one
 * kept open in the task when the person left it (`reopened`, F-634).
 */
export function shownLevels(
  stack: Level[],
  current: ArtifactRequest | null,
  reopened: ArtifactRequest | null = null,
  /** A file "Sent in chat" opened, while it belongs to the connection and task live now (F-635). */
  opensHere: (request: ArtifactRequest) => boolean = () => false,
): Level[] {
  const kept = stack.filter(
    (level) =>
      level.kind !== "artifact" ||
      level.request.nonce === current?.nonce ||
      // The kept-open file, or the file a move from it landed on: the same request number.
      (reopened !== null && level.request.nonce === reopened.nonce) ||
      opensHere(level.request),
  );
  return kept.length > 0 ? kept : [{ kind: "task" }];
}

/** The other files handed over in this task, to compare the open one with (F-638). */
export function filesToCompare(
  transcript: Transcript,
  rows: readonly SentRow[],
  request: Pick<ArtifactRequest, "taskKey" | "file">,
  kind: "table" | "text",
) {
  if (transcript.sessionKey !== request.taskKey) return [];
  // Keep the whole loaded conversation, even past the Sent in chat limit. Its older rows
  // have no message id until their messages load, but the file id stays the same.
  const files = handedFiles(transcript);
  if (transcript.hasMore) files.push(...rows);
  const seen = new Set([request.file.artifactId]);
  return files.filter(({ file }) => {
    if (seen.has(file.artifactId)) return false;
    seen.add(file.artifactId);
    return opens(file) && !isGone(file) && comparisonKind(file.name, file.mimeType) === kind;
  });
}

/** The requests "Sent in chat" makes: numbered below zero, apart from the conversation's. */
let sentNonce = 0;

const levelKey = (level: Level) =>
  level.kind === "task"
    ? "task"
    : level.kind === "artifact"
      ? `artifact:${level.request.rowId}`
      : level.kind === "file" && level.source === "task"
        ? `file:${taskFileKey(level)}`
        : `${level.kind}:${level.kind === "file" ? level.source : ""}:${level.path}`;

/** Markers show in the workspace only when the task's folder is established as it. */
const NO_MARKS = new Map<string, FileMark>();

/** The filter appears past this many files (section 3). */
const FILTER_FROM = 12;

/** Which form the task's list takes. Only a list the engine answered with can be empty. */
export function taskListForm(
  files: Pick<ListState, "list" | "loading" | "error">,
  online: boolean,
): "list" | "loading" | "failed" | "away" {
  if (files.list) return "list";
  if (files.loading) return "loading";
  if (files.error) return "failed";
  // Never asked: connected, it is about to be.
  return online ? "loading" : "away";
}

/** `press` as a function that stays the same, and does what `press` does when it is called. */
function useSteady<Args extends unknown[]>(press: (...args: Args) => void) {
  const latest = useRef(press);
  useLayoutEffect(() => {
    latest.current = press;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}

export function FilesTab({
  bridge,
  botId,
  bot,
  bots,
  taskKey,
  transcript,
  visible,
  online,
  connectedAt,
  request,
  artifactRequest = null,
  drawer,
  now,
  announce,
  onShowInChat,
  onShowArtifact = () => {},
  onShowRequest,
  onPathChange,
  wide = false,
  onWide = () => {},
  creature = null,
}: {
  /** The bot's creature, for the reading view's title pill. */
  creature?: ReactNode;
  bridge: ClawtrateBridge;
  botId: string;
  bot: string;
  /** The bots listed now, to name the one that sent a file. */
  bots: readonly Bot[];
  taskKey: string;
  transcript: Transcript | undefined;
  visible: boolean;
  online: boolean;
  connectedAt: number | null;
  request: FileRequest | null;
  /** A file a bot handed over in this task, to open (section 13). */
  artifactRequest?: ArtifactRequest | null | undefined;
  drawer: boolean;
  now: number;
  announce: (text: string) => void;
  /** Null while the chat draws no steps, with Show commands off (#3888). */
  onShowInChat: ((step: StepRef, from: { path: string }) => void) | null;
  /** "Show in chat" on a handed-over file: its row in the conversation. */
  onShowArtifact?: ((rowId: string) => void) | undefined;
  /** "Show request" on a file's change: the request before that change. */
  onShowRequest?: ((itemId: string) => void) | undefined;
  /** The file open in the reader, or null: so a step's "Back to <file>" knows. */
  onPathChange: (path: string | null) => void;
  /** The pane has the whole window (the view of a handed-over file or a PDF asks for it). */
  wide?: boolean | undefined;
  onWide?: ((wide: boolean, asked?: boolean) => void) | undefined;
}) {
  // What this task had open, kept only for this gateway once it is known (F-634).
  const connection = bridge.getState().connection;
  const gateway = gatewayOf(connection);
  const known = placesOn(gateway);
  const kept = known ? keptOpen(gateway, taskKey) : null;
  const reopened = kept && artifactBelongs(kept, connection, taskKey) ? kept : null;
  const [rawStack, setStack] = useState<Level[]>(() => {
    const stack = (known && places.get(taskKey)?.stack) || [{ kind: "task" }];
    if (!reopened) return stack;
    const from = openedFrom.get(reopened) ?? null;
    return [...stack, { kind: "artifact", request: reopened, from }];
  });
  // The stack belongs to the gateway it was made on: under another, it is the task's list again.
  const [stackOn, setStackOn] = useState(gateway);
  if (!sameGateway(stackOn, gateway)) {
    setStackOn(gateway);
    setStack([{ kind: "task" }]);
  } else if (stackOn.gatewayId === null && gateway.gatewayId !== null) setStackOn(gateway);
  // A handed-over file's level stands only while it is the request the pane holds now: one
  // cleared because the gateway or the task changed is never drawn, name and facts included.
  const stack = useMemo(
    () =>
      shownLevels(
        rawStack,
        artifactRequest,
        reopened,
        (opened) => opened.nonce < 0 && artifactBelongs(opened, connection, taskKey),
      ),
    [rawStack, artifactRequest, reopened, connection, taskKey],
  );
  const scrolls = useRef<Record<string, number>>((known && places.get(taskKey)?.scroll) || {});
  /** How many entries of each folder were on screen, by its path (`useWorkspaceFolder`). */
  const loaded = useRef<Record<string, number>>({});
  const level = stack.at(-1)!;
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /**
   * Where focus goes once the level shows: a folder's heading, an opened file's preview (with what
   * had focus as it opened), or the row Back returns to (null for the Library itself).
   */
  const focusNext = useRef<
    "heading" | { preview: Element | null; byKey: boolean } | { row: string | null } | null
  >(null);
  /**
   * An opened file's preview gets focus, never its name; with the ring when a key started the open
   * and none after a pointer, whatever the browser kept from an earlier key.
   */
  const previewTarget = () => ({ preview: document.activeElement, byKey: openedByKey() });
  /** What a level opens over: a folder's heading, or a file's preview. */
  const openedTarget = (next: Level) =>
    next.kind === "folder" ? ("heading" as const) : previewTarget();

  // Remember the place for the task, and the open file for the conversation's links.
  useEffect(() => {
    // A handed-over file is never part of the remembered place: it belongs to one gateway.
    rememberPlace(taskKey, {
      // A step chooses the view only for that press. A restored reader uses its saved place.
      stack: stack
        .filter((each) => each.kind !== "artifact")
        .map((each) => {
          if (each.kind === "file" && each.open) return { ...each, open: null };
          // What was typed over a folder is for Back alone, as the Library's search is.
          return each.kind === "folder" && each.filter ? { ...each, filter: "" } : each;
        }),
      scroll: scrolls.current,
    });
    onPathChange(
      level.kind === "file" && level.source === "task" && level.worksOn === undefined
        ? level.path
        : null,
    );
    // The handed-over file open now is the one to reopen; none once it is closed (F-634).
    if (level.kind === "artifact" && level.from) openedFrom.set(level.request, level.from);
    keepOpen(
      gatewayOf(bridge.getState().connection),
      taskKey,
      level.kind === "artifact" ? level.request : null,
    );
  }, [stack, taskKey, level, onPathChange, bridge]);

  const scroller = () => rootRef.current?.closest<HTMLElement>(".work-sections") ?? null;
  const push = (next: Level, from: string | null) => {
    choose();
    const el = scroller();
    if (el) scrolls.current[levelKey(level)] = el.scrollTop;
    focusNext.current = openedTarget(next);
    setStack((previous) => [...previous, { ...next, from } as Level]);
  };
  const back = useCallback(() => {
    setStack((raw) => {
      const previous = shownLevels(
        raw,
        artifactRequest,
        reopened,
        (opened) => opened.nonce < 0 && artifactBelongs(opened, connection, taskKey),
      );
      if (previous.length <= 1) return previous;
      const leaving = previous.at(-1)!;
      focusNext.current = "from" in leaving ? { row: leaving.from } : null;
      return previous.slice(0, -1);
    });
  }, [artifactRequest, reopened, connection, taskKey]);

  // "Open file" from a step: Files with that file in the reader.
  // A request opens its file once, even in a Files tab made again: closed, it stays closed.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (!request || handled.current === request.nonce || applied.has(request)) return;
    handled.current = request.nonce;
    applied.add(request);
    focusNext.current = previewTarget();
    setStack([
      { kind: "task" },
      {
        kind: "file",
        source: request.source,
        path: request.path,
        // Search finds files only on the engine, which names them by their path in the folder.
        ...(request.source === "workspace"
          ? { name: request.path.split("/").pop()!, folder: folderOf(request.path) }
          : {}),
        size: null,
        open: request,
        from: `task:${request.path}`,
      },
    ]);
  }, [request]);

  // "Open in the Work pane" on a file the bot handed over in this task: Files with it open.
  const handledArtifact = useRef<number | null>(null);
  useEffect(() => {
    // The pane reads only from the task the conversation belongs to.
    if (
      !artifactRequest ||
      handledArtifact.current === artifactRequest.nonce ||
      applied.has(artifactRequest) ||
      artifactRequest.taskKey !== taskKey
    )
      return;
    handledArtifact.current = artifactRequest.nonce;
    applied.add(artifactRequest);
    focusNext.current = previewTarget();
    setStack([
      { kind: "task" },
      {
        kind: "artifact",
        request: stepped.get(artifactRequest) ?? artifactRequest,
        // Opened from "Sent in chat": Back comes back to its row.
        from: artifactRequest.list === "files" ? sentRowKey(artifactRequest.file) : null,
      },
    ]);
  }, [artifactRequest, taskKey]);

  // The whole window ends when the handed-over file is closed; Previous and Next keep it.
  // Only then: going to the whole window can dock the pane, and `onWide` is another function after.
  const reading = level.kind === "artifact";
  const onWideRef = useRef(onWide);
  useEffect(() => {
    onWideRef.current = onWide;
  });
  useEffect(() => {
    if (reading) return () => onWideRef.current(false);
  }, [reading]);

  // "Sent in chat": the files the bot handed over in this task, newest first (F-635).
  const sent = useSentInChat({ bridge, taskKey, transcript, visible, online, connectedAt });
  // A row opens the reader here, as the conversation's row does, on the connection live now.
  const openSent = (row: SentRow) => {
    const stamp = shownStamp(bridge.getState().connection);
    sentNonce -= 1;
    const opened: ArtifactRequest = {
      taskKey,
      file: row.file,
      sentAt: row.sentAt,
      shown: stamp,
      rowId: rowOf(row.file),
      openedOn: stamp,
      nonce: sentNonce,
      list: "files",
    };
    push({ kind: "artifact", request: opened, from: null }, sentRowKey(row.file));
  };

  // Previous and Next move through the files of the list the file was opened from (F-633): the
  // conversation, or "Sent in chat" (F-635).
  useGoneChanges();
  const place =
    level.kind === "artifact" && level.request.taskKey === taskKey
      ? level.request.list === "files"
        ? sentPlace(sent.rows, level.request.file)
        : placeOf(transcript, level.request)
      : null;
  const others = (kind: "table" | "text") =>
    level.kind === "artifact" && level.request.taskKey === taskKey && transcript
      ? filesToCompare(transcript, sent.rows, level.request, kind)
      : [];
  const stepFocus = useRef<Step | null>(null);
  const lostStepFocus = useRef(false);
  // Check before the buttons leave the page. A late read can remove them after a move.
  const watchSteps = useCallback((controls: HTMLSpanElement | null) => {
    if (!controls) return;
    return () => {
      lostStepFocus.current = controls.contains(document.activeElement);
    };
  }, []);
  const announceStep = useRef<ArtifactRequest | null>(null);
  const step = (from: ReaderPlace, to: Step) => {
    const target = to === "previous" ? from.previous : from.next;
    // A file the group opened, or one restored with its task, has no request in the pane.
    if (!target || level.kind !== "artifact") return;
    choose();
    const moved = steppedRequest(level.request, target);
    if (artifactRequest) stepped.set(artifactRequest, moved);
    stepFocus.current = wide ? null : to;
    announceStep.current = moved;
    focusNext.current = null;
    setStack((raw) => raw.map((each) => (each === level ? { ...level, request: moved } : each)));
  };
  // Announce the place the new reader shows. A gone file drops out of the count as we leave it.
  useEffect(() => {
    if (level.kind !== "artifact" || level.request !== announceStep.current) return;
    announceStep.current = null;
    const name = level.request.file.name;
    announce(place ? `${name}, ${placeWords(place)}` : name);
  }, [level, place, announce]);
  // The only file left has no step buttons. Give it the same focus as a file opened directly.
  const hasSteps = place !== null;
  useLayoutEffect(() => {
    const lost = lostStepFocus.current;
    lostStepFocus.current = false;
    if (hasSteps || wide || level.kind !== "artifact" || (!stepFocus.current && !lost)) return;
    stepFocus.current = null;
    focusNext.current = previewTarget();
  }, [level, hasSteps, wide]);

  // After a level changes: its scroll back, and focus where it belongs. A
  // folder's rows arrive after it mounts, so it asks again once they render.
  const settleLevel = useCallback(() => {
    const target = focusNext.current;
    if (target === "heading") {
      focusNext.current = null;
      headingRef.current?.focus({ preventScroll: true });
      return;
    }
    const el = scroller();
    const saved = scrolls.current[levelKey(level)] ?? 0;
    if (el && el.scrollHeight - el.clientHeight >= saved) el.scrollTop = saved;
    if (!target) return;
    if ("preview" in target) return;
    // A search result may have no task row. Settle once, even if the list arrives later.
    // A folder still waits for its rows.
    let destination =
      target.row === null
        ? null
        : rootRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(target.row)}"]`);
    if (!destination && level.kind === "task")
      destination = rootRef.current?.closest<HTMLElement>('[role="tabpanel"]');
    if (destination) {
      focusNext.current = null;
      destination.focus({ preventScroll: true });
    }
  }, [level]);
  useLayoutEffect(settleLevel, [settleLevel]);
  // An opened file's focus goes to its preview once it is drawn (or Back, when it has nothing to
  // show), unless the person has moved focus meanwhile. The file's name is never focused. While it
  // loads, Files itself holds focus, with no ring, so its keys (⌘[, Escape) work at once.
  useLayoutEffect(() => {
    const target = focusNext.current;
    const root = rootRef.current;
    if (!root || !target || target === "heading" || !("preview" in target)) return;
    // Where the open leaves focus, and whether the person presses anything while it loads: from
    // then on, focus they put anywhere but the Files pane stays where they put it.
    const opened = {
      atOpen: target.preview,
      holder: root,
      pane: root.closest('[data-testid="work-panel"]') ?? root,
      pressed: false,
    };
    const press = () => (opened.pressed = true);
    window.addEventListener("keydown", press, true);
    window.addEventListener("pointerdown", press, true);
    const release = () => {
      window.removeEventListener("keydown", press, true);
      window.removeEventListener("pointerdown", press, true);
      if (root.getAttribute("tabindex") === "-1") root.removeAttribute("tabindex");
    };
    const settle = () => {
      const to = openedFocus(root);
      if (to === undefined) return false;
      focusNext.current = null;
      // The ring as the open was started: a pointer's open shows none, a key's shows it.
      if (to && mayMoveFocus(document.activeElement, opened))
        to.focus({ preventScroll: true, focusVisible: target.byKey });
      release();
      return true;
    };
    if (settle()) return;
    if (mayMoveFocus(document.activeElement, opened)) {
      root.tabIndex = -1;
      root.focus({ preventScroll: true });
    }
    const watch = new MutationObserver(() => {
      if (focusNext.current !== target || settle()) watch.disconnect();
    });
    watch.observe(root, { childList: true, subtree: true, attributes: true });
    return () => {
      watch.disconnect();
      release();
    };
  }, [level, hasSteps]);

  // Escape goes Back while docked; ⌘[ goes Back anywhere in Files.
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (menuHasKeyboard()) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "[") {
      event.preventDefault();
      back();
    } else if (event.key === "Escape" && !drawer && stack.length > 1) {
      event.preventDefault();
      back();
    }
  };

  const filesRev = bridge
    .getState()
    .tasksByBot[botId]?.find((task) => task.key === taskKey)?.filesRev;
  const files = useTaskFiles({
    bridge,
    taskKey,
    transcript,
    visible,
    online,
    connectedAt,
    filesRev,
  });
  // The same marks stay the same map, so a word in the chat draws no list again.
  const marked = useMemo(
    () => JSON.stringify(transcript ? [...fileMarks(transcript)] : []),
    [transcript],
  );
  const marks = useMemo(() => new Map(JSON.parse(marked) as Array<[string, FileMark]>), [marked]);
  // What the Library is given, the same from one word of a reply to the next.
  const { list, loading, error } = files;
  const refresh = useSteady(files.refresh);
  const library = useMemo(
    () => ({ list, loading, error, refresh }),
    [list, loading, error, refresh],
  );
  const ranCommands =
    list !== null && transcript !== undefined && commandsSince(transcript, list.checkedAt) === true;
  const toTop = useSteady(() => {
    const el = scroller();
    if (el) el.scrollTop = 0;
  });
  const openSentRow = useSteady(openSent);
  const openTaskFile = useSteady((file: TaskFile) =>
    push(
      {
        kind: "file",
        source: "task",
        path: file.path,
        ...(connection.engine
          ? {
              name: file.name,
              folder: file.workspacePath === null ? null : folderOf(file.workspacePath),
              ...(file.worksOn !== undefined && { worksOn: file.worksOn }),
            }
          : {}),
        size: file.size,
        open: null,
        from: null,
      },
      taskFileKey(file),
    ),
  );
  const openWorkspace = useSteady(() =>
    push({ kind: "folder", path: "", from: null }, "workspace"),
  );
  // What may have changed the open file with no word of it here: a command, whose run is over; and
  // for a file opened from the workspace, or a page and the files beside it, any change.
  const mayHaveChanged = useMemo(() => {
    if (!transcript || level.kind !== "file") return 0;
    const any = level.source === "workspace" || kindOf(level.path, null) === "html";
    return endedCommandRuns(transcript) + (any ? finishedChanges(transcript) : 0);
  }, [transcript, level]);
  // The Library's search, kind and order: kept while the task's Library is open, a file opened
  // from it and closed again included.
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>(NO_FILTER);
  // Whether the files sent before today are shown, kept as the search is.
  const [earlierOpen, setEarlierOpen] = useState(false);
  // The bot's pins on this gateway, kept on this device.
  const pins = useLibraryPins(connection, botId, taskKey);
  // A picture the task changed or read shows as itself, read as the reader reads it; a PDF or a
  // Word file shows its first page, on an engine only: a gateway sends neither's bytes, so nothing
  // is asked of it.
  const engine = connection.engine === true;
  const thumbFor = useCallback(
    (file: TaskFile) =>
      file.missing ||
      !wantsThumb(file.name, file.size) ||
      ((isPdfName(file.name) || isWordName(file.name)) && !engine)
        ? undefined
        : isWordName(file.name)
          ? (icon: ReactNode) => (
              <TaskWordCover
                bridge={bridge}
                taskKey={taskKey}
                path={file.path}
                key={`${files.refreshed}:${file.updatedAt}`}
                version={file.updatedAt}
                fallback={icon}
              />
            )
          : isPdfName(file.name)
            ? (icon: ReactNode) => (
                <TaskPdfCover
                  bridge={bridge}
                  taskKey={taskKey}
                  path={file.path}
                  key={`${files.refreshed}:${file.updatedAt}`}
                  version={file.updatedAt}
                  fallback={icon}
                />
              )
            : (icon: ReactNode) => (
                <TaskFileThumb
                  bridge={bridge}
                  taskKey={taskKey}
                  path={file.path}
                  key={`${files.refreshed}:${file.updatedAt}`}
                  version={file.updatedAt}
                  fallback={icon}
                />
              ),
    [bridge, taskKey, engine, files.refreshed],
  );
  // A document's cover: the first page of its PDF, else of its Word file, when it has one.
  const documentCover = useCallback(
    (document: SentDocument, icon: ReactNode) => {
      const from = coverFormat(document.formats.map((row) => row.file));
      return from ? (
        <SentCover bridge={bridge} taskKey={taskKey} file={from} fallback={icon} />
      ) : (
        <span className="file-cover">{icon}</span>
      );
    },
    [bridge, taskKey],
  );

  return (
    <div className="files" ref={rootRef} onKeyDown={onKey} data-testid="files">
      {level.kind === "task" && (
        <TaskLevel
          taskKey={taskKey}
          pins={pins}
          onTop={toTop}
          files={library}
          marks={marks}
          bot={bot}
          online={online}
          filter={libraryFilter}
          onFilter={setLibraryFilter}
          earlierOpen={earlierOpen}
          onEarlier={setEarlierOpen}
          thumbFor={thumbFor}
          documentCover={documentCover}
          ranCommands={ranCommands}
          now={now}
          sent={sent}
          hostReads={hostReadsSave(bridge, connection.engine === true)}
          onOpenSent={openSentRow}
          onOpen={openTaskFile}
          onWorkspace={openWorkspace}
        />
      )}
      {level.kind === "folder" && (
        <FolderLevel
          key={level.path}
          bridge={bridge}
          botId={botId}
          bot={bot}
          path={level.path}
          loaded={loaded}
          filtered={level.filter}
          name={level.shown?.split("/").pop()}
          engine={connection.engine === true}
          online={online}
          marks={files.list?.folder.sameAsWorkspace ? marks : NO_MARKS}
          now={now}
          backLabel={backLabel(stack)}
          headingRef={headingRef}
          onRows={settleLevel}
          onBack={back}
          onOpen={(entry, filter) => {
            setStack((raw) => raw.map((each) => (each === level ? { ...level, filter } : each)));
            return entry.kind === "directory"
              ? push(
                  {
                    kind: "folder",
                    path: entry.path,
                    ...(connection.engine
                      ? { shown: level.shown ? `${level.shown}/${entry.name}` : entry.name }
                      : {}),
                    from: null,
                  },
                  `folder:${entry.path}`,
                )
              : push(
                  {
                    kind: "file",
                    source: "workspace",
                    path: entry.path,
                    ...(connection.engine ? { name: entry.name, folder: level.shown ?? "" } : {}),
                    size: entry.size,
                    open: null,
                    from: null,
                  },
                  `folder:${entry.path}`,
                );
          }}
        />
      )}
      {level.kind === "file" && (
        <Reader
          key={`${levelKey(level)}:${level.open?.nonce ?? 0}`}
          bridge={bridge}
          visible={visible}
          source={
            level.source === "task"
              ? {
                  kind: "task",
                  key: taskKey,
                  path: level.path,
                  name: level.name,
                  folder: level.folder,
                  worksOn: level.worksOn,
                  botId,
                }
              : {
                  kind: "workspace",
                  botId,
                  path: level.path,
                  name: level.name,
                  folder: level.folder,
                  size: level.size,
                  key: taskKey,
                }
          }
          bot={bot}
          // No step names a file on another computer: one with its path is a file's at home.
          transcript={
            level.source === "task" && level.worksOn === undefined ? transcript : undefined
          }
          list={level.source === "task" ? files.list : null}
          mayHaveChanged={mayHaveChanged}
          now={now}
          initialView={level.open?.view ?? null}
          focusStep={level.open?.step ?? null}
          backLabel={backLabel(stack)}
          onBack={back}
          onShowInChat={onShowInChat && ((step) => onShowInChat(step, { path: level.path }))}
          onShowRequest={onShowRequest}
          announce={announce}
          headingRef={headingRef}
          wide={wide}
          onWide={onWide}
          creature={creature}
          sentToCompare={
            connection.engine === true
              ? (request, kind) =>
                  transcript ? filesToCompare(transcript, sent.rows, request, kind) : []
              : undefined
          }
        />
      )}
      {level.kind === "artifact" && (
        <ArtifactReader
          key={`${level.request.rowId}:${level.request.nonce}:${fileKey(level.request.file)}`}
          bridge={bridge}
          request={level.request}
          bot={bot}
          sender={senderName(level.request.sender, bot, bots)}
          backLabel={backLabel(stack)}
          onBack={back}
          onShowInChat={onShowArtifact}
          announce={announce}
          headingRef={headingRef}
          wide={wide}
          onWide={onWide}
          others={others}
          creature={creature}
          stepper={place ? { place, onStep: (to) => step(place, to) } : null}
          steps={
            place && (
              <ReaderSteps
                place={place}
                onStep={(to) => step(place, to)}
                focusRef={stepFocus}
                controlsRef={watchSteps}
              />
            )
          }
        />
      )}
    </div>
  );
}

/** One handed-over file among the others: the reader opens afresh for each. */
const fileKey = (file: ArtifactRequest["file"]) =>
  `${file.messageId ?? ""}:${file.artifactId ?? ""}:${file.name}`;

function backLabel(stack: Level[]): string {
  const above = stack.at(-2);
  if (!above || above.kind === "task") return "Back to this task's files";
  if (above.kind === "folder")
    return above.path
      ? `Back to ${(above.shown ?? above.path).split("/").pop()}`
      : "Back to the workspace";
  return "Back";
}

/** "Checked 5:36 PM" and Refresh; "Checking…" while it fetches; no Refresh while offline. */
function Freshness({
  checkedAt,
  checking,
  online,
  onRefresh,
  note,
}: {
  checkedAt: number | null;
  checking: boolean;
  online: boolean;
  onRefresh: () => void;
  note?: string | null;
}) {
  return (
    <div className="files-fresh" data-testid="files-fresh">
      <span>
        {checking
          ? "Checking…"
          : checkedAt
            ? `${online ? "Checked" : "Last checked"} ${clockTime(checkedAt)}`
            : ""}
        {note && <span className="files-fresh-note">{note}</span>}
      </span>
      {online && (
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Refresh the file list"
          title="Refresh"
          onClick={onRefresh}
          disabled={checking}
        >
          {checking ? (
            <span className="glyph" data-state="working" aria-hidden="true" />
          ) : (
            <RefreshIcon />
          )}
        </button>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="files-loading" aria-busy="true" aria-label="Loading files">
      <div className="skeleton-row" />
      <div className="skeleton-row" />
      <div className="skeleton-row" />
    </div>
  );
}

/**
 * A pinned file in the Pinned section: one the task changed or read, or one sent in chat, or a
 * document sent in chat in several formats; `also` its other formats' pins.
 */
type PinnedRow =
  | { rank: number; name: string; key: string; file: TaskFile; sent?: undefined }
  | {
      rank: number;
      name: string;
      key: string;
      sent: SentEntry;
      also: readonly string[];
      file?: undefined;
    };

/**
 * The Library. The chat can change behind it on every word, so it is drawn again only when what it
 * lists changes: everything it is given stays the same until then.
 */
const TaskLevel = memo(function TaskLevel({
  taskKey,
  pins,
  onTop,
  files,
  marks,
  bot,
  online,
  filter,
  onFilter,
  earlierOpen,
  onEarlier,
  thumbFor,
  documentCover,
  ranCommands,
  now,
  sent,
  hostReads,
  onOpenSent,
  onOpen,
  onWorkspace,
}: {
  taskKey: string;
  pins: LibraryPins;
  /** Scrolls the Library to its top. */
  onTop: () => void;
  files: ListState & { refresh: () => void };
  marks: Map<string, FileMark>;
  bot: string;
  online: boolean;
  filter: LibraryFilter;
  onFilter: (next: LibraryFilter) => void;
  /** Whether the files sent before today show under Today. */
  earlierOpen: boolean;
  onEarlier: (open: boolean) => void;
  thumbFor: (file: TaskFile) => ((icon: ReactNode) => ReactNode) | undefined;
  documentCover: (document: SentDocument, icon: ReactNode) => ReactNode;
  /** Whether the task ran a command since its files were listed. */
  ranCommands: boolean;
  now: number;
  sent: SentList;
  /** The host saves a handed file by its ids, as the conversation's row does (`hostReadsSave`). */
  hostReads: boolean;
  onOpenSent: (row: SentRow) => void;
  onOpen: (file: TaskFile) => void;
  onWorkspace: () => void;
}) {
  const { list, loading, error } = files;
  const all = list?.files ?? [];
  const unchecked = list?.unchecked ?? 0;
  const uncheckedNote = unchecked > 0 && (
    <p className="files-note">{uncheckedSentence(unchecked)}</p>
  );
  // A file being written that the list does not have yet shows at the top of Changed.
  const writingNew: TaskFile[] = unchecked
    ? []
    : [...marks]
        .filter(
          ([path, mark]) =>
            mark === "writing" &&
            !all.some((file) => file.path === path && file.worksOn === undefined),
        )
        .map(([path]) => ({
          path,
          workspacePath: null,
          name: path.split("/").pop() ?? path,
          kind: "modified",
          missing: false,
          size: null,
          updatedAt: null,
        }));
  const newest = (a: TaskFile, b: TaskFile) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  // A task's file is searched by its path, as the row shows its folder; one sent in chat by name.
  const nameOf = (file: TaskFile) => file.name;
  const pathOf = (file: TaskFile) => file.path;

  // Pins: a listed file the task changed or read by its path in the workspace, one sent in chat as
  // that file in this task. A file still being written has none. One that is gone keeps the pin it
  // has, by its name, until the person unpins it: the same file back at its place is pinned again.
  const listed = new Set(all);
  const taskPin = (file: TaskFile) =>
    list && pins.available && listed.has(file) ? taskFilePin(file, list, taskKey) : null;
  // A document's pin is kept under its first format's key and holds while any format's is pinned.
  const sentPin = (entry: SentEntry): { key: string; also: string[] } | null => {
    if (!pins.available) return null;
    const keys = (isDocument(entry) ? entry.formats : [entry])
      .map((row) => sentFilePin(row.file, taskKey))
      .filter((key): key is string => key !== null);
    return keys.length > 0 ? { key: keys[0]!, also: keys.slice(1) } : null;
  };
  const rankOf = (key: string | null, also?: readonly string[]) =>
    key === null ? undefined : pins.rankOf(key, also);
  const pinnedOnly = filter.kind === "pinned";
  const pinned: PinnedRow[] = [];
  const unpinnedTask = (files: TaskFile[]) =>
    files.filter((file) => {
      const key = taskPin(file);
      const rank = rankOf(key);
      if (rank === undefined || key === null) return !pinnedOnly;
      pinned.push({ rank, name: file.name, key, file });
      return false;
    });
  const changed = unpinnedTask(
    shownFiles(
      [...writingNew, ...all.filter((file) => file.kind === "modified").sort(newest)],
      filter,
      nameOf,
      pathOf,
    ),
  );
  const read = unpinnedTask(
    shownFiles(all.filter((file) => file.kind === "read").sort(newest), filter, nameOf, pathOf),
  );
  // A document sent in several formats is one entry, counted once.
  const entries = sentEntries(sent.rows);
  const sentRows = shownSent(entries, filter).filter((entry) => {
    const pin = sentPin(entry);
    const rank = pin ? rankOf(pin.key, pin.also) : undefined;
    if (rank === undefined || pin === null) return !pinnedOnly;
    pinned.push({ rank, name: entryName(entry), key: pin.key, sent: entry, also: pin.also });
    return false;
  });
  // The newest pin first, or by name with the name order.
  pinned.sort(
    filter.sort === "name"
      ? (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })
      : (a, b) => a.rank - b.rank,
  );
  const total = all.length + writingNew.length + entries.length;
  const shown = pinned.length + changed.length + read.length + sentRows.length;
  const narrowed = narrowing(filter);

  // A press pins or unpins; focus stays on that row's pin, and a pin brings the list to its top.
  const listRef = useRef<HTMLDivElement>(null);
  const pressed = useRef<{ key: string; at: number; pinning: boolean } | null>(null);
  const rowPin = (
    key: string | null,
    earlier = false,
    also: readonly string[] = [],
  ): RowPin | undefined =>
    key === null
      ? undefined
      : {
          key,
          pinned: rankOf(key, also) !== undefined,
          onPin: () => {
            const buttons = [...(listRef.current?.querySelectorAll(".file-pin") ?? [])];
            const at = buttons.findIndex((each) => (each as HTMLElement).dataset.pin === key);
            const pinning = rankOf(key, also) === undefined;
            pressed.current = { key, at, pinning };
            // Unpinned from Pinned, a file sent before today goes back under the open fold.
            if (!pinning && earlier) onEarlier(true);
            pins.toggle(key, also);
          },
        };
  const entryPin = (entry: SentEntry) => {
    const pin = sentPin(entry);
    return pin && rowPin(pin.key, false, pin.also);
  };
  useLayoutEffect(() => {
    const press = pressed.current;
    if (!press) return;
    pressed.current = null;
    if (press.pinning) onTop();
    const buttons = [...(listRef.current?.querySelectorAll<HTMLElement>(".file-pin") ?? [])];
    const target =
      buttons.find((each) => each.dataset.pin === press.key) ??
      buttons[Math.min(press.at, buttons.length - 1)] ??
      listRef.current?.querySelector<HTMLElement>(".work-empty button");
    target?.focus();
  });
  // Number only repeats of the same row. A task pin arriving ahead of a sent file
  // must leave that file mounted so it keeps focus.
  const occurrences = new Map<string, number>();
  const pinnedRowKey = (key: string) => {
    const count = occurrences.get(key) ?? 0;
    occurrences.set(key, count + 1);
    return `${count}:${key}`;
  };
  const away = pinned.filter((each) => each.file?.missing === true);
  // Pinned files first, then what the bot handed over in this task (F-635).
  const pinnedGroup = pinned.length > 0 && (
    <>
      <h3>Pinned</h3>
      <ul className="file-list" aria-label="Pinned" data-testid="library-pinned">
        {pinned.map((each) =>
          each.sent ? (
            <SentEntryRow
              key={pinnedRowKey(entryKey(each.sent))}
              entry={each.sent}
              now={now}
              hostReads={hostReads}
              onOpen={onOpenSent}
              pin={rowPin(each.key, !sameDay(each.sent.sentAt, now), each.also)}
              cover={documentCover}
            />
          ) : (
            <TaskFileRow
              key={pinnedRowKey(taskFileKey(each.file))}
              file={each.file}
              marks={marks}
              bot={bot}
              now={now}
              onOpen={onOpen}
              thumbFor={thumbFor}
              pin={rowPin(each.key)}
            />
          ),
        )}
      </ul>
      {away.length > 0 && (
        <div className="files-alert" data-tone="quiet" data-testid="library-pins-missing">
          <span className="library-pin-note">
            {away.length === 1
              ? `${away[0]!.name} isn't there now. It stays pinned until you unpin it.`
              : `${away.length} pinned files aren't there now. They stay pinned until you unpin them.`}
          </span>
          {online && !error && (
            <button type="button" className="button" onClick={files.refresh} disabled={loading}>
              Check again
            </button>
          )}
        </div>
      )}
    </>
  );
  // Keep the same rows mounted while the task list loads or fails. The sent group goes
  // from the only child of the keyed list to the first of several.
  const sentGroup = (
    <Fragment key="sent">
      {pinnedGroup}
      <SentInChat
        list={sent}
        rows={sentRows}
        now={now}
        hostReads={hostReads}
        onOpen={onOpenSent}
        grouped={!narrowed && filter.sort === "newest"}
        earlierOpen={earlierOpen}
        onEarlier={onEarlier}
        pinFor={(entry) => entryPin(entry) ?? undefined}
        cover={documentCover}
      />
    </Fragment>
  );
  // Only unpinned rows use pinFor. A missing file can lose an existing pin but cannot gain one.
  const pinFor = (file: TaskFile) => (file.missing ? undefined : rowPin(taskPin(file)));
  const commands = ranCommands
    ? `${bot} ran commands since then. A refresh shows what they changed in the files listed here; a file only a command created isn't listed here, but is in ${bot}'s workspace.`
    : null;

  // One row held at the Library's foot, the lists scrolling above it: the folder, "Workspace" and
  // the chevron. Its name says whose workspace it is and what it holds. Its key keeps it the same
  // row when the list arrives or fails, where it sits at another place: focus on it stays.
  const workspaceRow = (
    <div className="files-foot" key="workspace">
      <ul className="file-list files-workspace" onKeyDown={onRowKeys}>
        <li>
          <button
            type="button"
            className="file-row"
            data-row="workspace"
            onClick={onWorkspace}
            aria-label={`${bot}'s workspace, all files, by folder`}
          >
            <span className="file-icon" aria-hidden="true">
              <FolderIcon />
            </span>
            <span className="file-name">Workspace</span>
            <BackIcon className="chevron forward" />
          </button>
        </li>
      </ul>
    </div>
  );

  const form = taskListForm(files, online);
  // Until the task list arrives, only sent files and their pins are on screen.
  const searchable = form === "list" ? total : entries.length;
  const matches = form === "list" ? shown : sentRows.length + pinned.length;
  const search = searchable > 0 && (
    <LibrarySearch
      key="search"
      filter={filter}
      onFilter={onFilter}
      status={narrowed ? `${matches} of ${searchable} files` : null}
    />
  );
  if (form === "loading") {
    return (
      <>
        <Freshness checkedAt={null} checking online={online} onRefresh={files.refresh} />
        {search}
        {matches > 0 && (
          <div key="rows" onKeyDown={onRowKeys} ref={listRef}>
            {sentGroup}
          </div>
        )}
        <Skeleton />
        {workspaceRow}
      </>
    );
  }
  if (form === "failed" || form === "away") {
    return (
      <>
        {search}
        {matches > 0 && (
          <div key="rows" onKeyDown={onRowKeys} ref={listRef}>
            {sentGroup}
          </div>
        )}
        {form === "away" ? (
          <div className="work-empty" data-testid="files-away">
            <span className="empty-mark">
              <FileIcon />
            </span>
            <h3>Files aren't available right now</h3>
            <p>
              Clawtrate isn't connected, so it can't tell which files this task has. They show here
              once it connects.
            </p>
          </div>
        ) : (
          <div className="work-empty" data-tone="danger" data-testid="files-failed">
            <span className="empty-mark" data-tone="danger">
              <WarnIcon />
            </span>
            <h3>Couldn't load this task's files</h3>
            <p>{error}</p>
            {online && (
              <button
                type="button"
                className="button"
                data-variant="default"
                onClick={files.refresh}
              >
                Try again
              </button>
            )}
          </div>
        )}
        {workspaceRow}
      </>
    );
  }
  return (
    <>
      <Freshness
        checkedAt={list?.checkedAt ?? null}
        checking={loading}
        online={online}
        onRefresh={files.refresh}
        note={commands}
      />
      {error && list && (
        <div className="files-alert" role="alert" data-testid="files-stale">
          <span>Couldn't refresh. Showing the list from {clockTime(list.checkedAt)}.</span>
          <button type="button" className="button" onClick={files.refresh}>
            Try again
          </button>
        </div>
      )}
      {search}
      {total > 0 && shown === 0 && pinnedOnly && !filter.query.trim() ? (
        <div className="work-empty" data-testid="library-no-pins" ref={listRef}>
          <span className="empty-mark">
            <PinIcon />
          </span>
          <h3>{unchecked ? "No pins among the files checked" : "No pinned files"}</h3>
          <button type="button" className="button" onClick={() => onFilter(NO_FILTER)}>
            Show all files
          </button>
        </div>
      ) : total > 0 && shown === 0 ? (
        <div className="work-empty" data-testid="library-no-match">
          <span className="empty-mark">
            <SearchIcon />
          </span>
          <h3>No matching files</h3>
          {filter.query.trim() && <p>{LIBRARY_SEARCH_SCOPE}</p>}
          <button type="button" className="button" onClick={() => onFilter(NO_FILTER)}>
            Show all files
          </button>
        </div>
      ) : total === 0 && !unchecked ? (
        <div className="work-empty">
          <span className="empty-mark">
            <FileIcon />
          </span>
          <h3>No files yet</h3>
          <p>
            Files {bot} sends in chat, and files recorded as changed in this task, appear here. A
            file it only reads, or uses in a command, may not be listed.
          </p>
        </div>
      ) : (
        <div
          key="rows"
          className={total === 0 ? "work-empty" : undefined}
          onKeyDown={onRowKeys}
          aria-busy={loading || undefined}
          ref={listRef}
        >
          {sentGroup}
          {changed.length > 0 && (
            <FileGroup
              title="Changed in this task"
              files={changed}
              marks={marks}
              bot={bot}
              now={now}
              onOpen={onOpen}
              thumbFor={thumbFor}
              pinFor={pinFor}
            />
          )}
          {read.length > 0 && (
            <FileGroup
              title="Read"
              files={read}
              marks={marks}
              bot={bot}
              now={now}
              onOpen={onOpen}
              thumbFor={thumbFor}
              pinFor={pinFor}
            />
          )}
          {list && (list.incomplete || list.omitted > 0) && (
            <p className="files-note">
              {list.incomplete
                ? "More of this task's files didn't fit here."
                : `${list.omitted} more of this task's files didn't fit here.`}{" "}
              {total > 0 && "Search covers only the files listed above."}
            </p>
          )}
          {uncheckedNote}
        </div>
      )}
      {total > 0 && shown === 0 && uncheckedNote}
      {workspaceRow}
    </>
  );
});

type TaskRowProps = {
  marks: Map<string, FileMark>;
  bot: string;
  now: number;
  onOpen: (file: TaskFile) => void;
  thumbFor: (file: TaskFile) => ((icon: ReactNode) => ReactNode) | undefined;
};

/** A file the task changed or read, as its group, or Pinned, shows it. */
function TaskFileRow({
  file,
  marks,
  bot,
  now,
  onOpen,
  thumbFor,
  pin,
}: TaskRowProps & { file: TaskFile; pin: RowPin | undefined }) {
  return (
    <FileRow
      rowKey={taskFileKey(file)}
      name={file.name}
      folder={shownFolder(file.path, file.workspacePath) || null}
      size={file.size}
      updatedAt={file.updatedAt}
      mark={file.worksOn === undefined ? marks.get(file.path) : undefined}
      missing={file.missing}
      bot={bot}
      now={now}
      onOpen={() => onOpen(file)}
      thumb={thumbFor(file)}
      pin={pin}
    />
  );
}

function FileGroup({
  title,
  files,
  pinFor,
  ...row
}: TaskRowProps & {
  title: string;
  files: TaskFile[];
  pinFor: (file: TaskFile) => RowPin | undefined;
}) {
  return (
    <>
      <h3>{title}</h3>
      <ul className="file-list" aria-label={title}>
        {files.map((file) => (
          <TaskFileRow key={taskFileKey(file)} file={file} pin={pinFor(file)} {...row} />
        ))}
      </ul>
    </>
  );
}

type Sort = "name" | "modified";

function FolderLevel({
  bridge,
  botId,
  bot,
  path,
  loaded,
  filtered = "",
  name,
  engine,
  online,
  marks,
  now,
  backLabel,
  headingRef,
  onRows,
  onBack,
  onOpen,
}: {
  bridge: ClawtrateBridge;
  botId: string;
  bot: string;
  path: string;
  loaded: React.RefObject<Record<string, number>>;
  /** What was typed over the list when something was opened from it. */
  filtered?: string | undefined;
  /** On the engine, the folder's name as it gave it. */
  name: string | undefined;
  engine: boolean;
  online: boolean;
  marks: Map<string, FileMark>;
  now: number;
  backLabel: string;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** Called once the folder's rows have rendered: focus and scroll can go back to them. */
  onRows: () => void;
  onBack: () => void;
  onOpen: (entry: WorkspaceEntry, filter: string) => void;
}) {
  const folder = useWorkspaceFolder(bridge, botId, path, online, loaded);
  const rowsAt = folder.checkedAt;
  useEffect(() => {
    if (rowsAt !== null) onRows();
  }, [rowsAt, onRows]);
  const [sort, setSortState] = useState<Sort>(() =>
    readPreference(`workspaceSort.${botId}`) === "modified" ? "modified" : "name",
  );
  const setSort = (next: Sort) => {
    setSortState(next);
    writePreference(`workspaceSort.${botId}`, next);
  };
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const title = path ? (name ?? path.split("/").pop()!) : `${bot}'s workspace`;
  const [filter, setFilter] = useState(filtered);
  const query = folded(filter.trim());
  const sorted = useMemo(
    () =>
      [...folder.entries].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
        if (sort === "modified")
          return (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.name.localeCompare(b.name);
        return a.name.localeCompare(b.name);
      }),
    [folder.entries, sort],
  );
  const shown = useMemo(
    () => (query ? sorted.filter((entry) => folded(entry.name).includes(query)) : sorted),
    [sorted, query],
  );
  // Drawn again only when they change, not on every word of the chat behind them.
  const open = useSteady(onOpen);
  const rows = useMemo(
    () =>
      shown.map((entry) => (
        <FileRow
          key={entry.path}
          rowKey={`folder:${entry.path}`}
          name={entry.name}
          folder={null}
          size={entry.size}
          updatedAt={entry.updatedAt}
          isFolder={entry.kind === "directory"}
          mark={marks.get(entry.path)}
          bot={bot}
          now={now}
          onOpen={() => open(entry, filter)}
        />
      )),
    [shown, marks, bot, now, open, filter],
  );
  const partial = folder.entries.length < folder.totalEntries;
  const moreRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <div className="files-head">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label={backLabel}
          title={`${backLabel} (${shortcutKeys("⌘[")})`}
          onClick={onBack}
        >
          <BackIcon />
        </button>
        <h3 tabIndex={-1} ref={headingRef}>
          {title}
        </h3>
        <div className="sort">
          <button
            type="button"
            className="sort-button"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            aria-label={`Sort: ${sort === "name" ? "Name" : "Modified, newest first"}`}
            onClick={(event) => setMenu(menu ? null : event.currentTarget)}
          >
            {sort === "name" ? "Name" : "Modified"}
            <SortIcon />
          </button>
          {menu && (
            <Menu
              label="Sort"
              className="files-sort-menu"
              trigger={menu}
              entries={(["name", "modified"] as const).map((each) => ({
                kind: "radio",
                label: each === "name" ? "Name" : "Modified, newest first",
                checked: sort === each,
                onSelect: () => {
                  setSort(each);
                  menu.focus();
                  setMenu(null);
                },
              }))}
              onClose={(refocus) => {
                if (refocus) menu.focus();
                setMenu(null);
              }}
            />
          )}
        </div>
      </div>
      <p className="files-path">
        {/* On the engine a path is never shown, nor a count before the folder's last page. */}
        {path && !engine && <code>{path}</code>}
        {path && !engine && " · "}
        {folder.checkedAt !== null &&
          !(engine && partial) &&
          `${folder.totalEntries.toLocaleString("en-US")} ${folder.totalEntries === 1 ? "item" : "items"}`}
        {partial &&
          ` · Sorted by ${sort === "name" ? "name" : "modified time"} among the ${folder.entries.length.toLocaleString("en-US")} loaded.`}
      </p>
      <Freshness
        checkedAt={folder.checkedAt}
        checking={folder.loading}
        online={online}
        onRefresh={folder.refresh}
      />
      {folder.missing ? (
        <div className="files-note" data-testid="folder-gone">
          <p>This folder no longer exists.</p>
          <button type="button" className="button" onClick={onBack}>
            Back
          </button>
        </div>
      ) : folder.error && folder.checkedAt === null ? (
        <div className="work-empty" data-testid="folder-failed">
          <span className="empty-mark" data-tone="danger">
            <WarnIcon />
          </span>
          <h3>Couldn't open this folder.</h3>
          <p>{folder.error}</p>
          <button type="button" className="button" data-variant="default" onClick={folder.refresh}>
            Try again
          </button>
        </div>
      ) : folder.checkedAt === null ? (
        <Skeleton />
      ) : (
        <>
          {folder.error && (
            <div className="files-alert" role="alert">
              <span>Couldn't refresh. Showing the folder from {clockTime(folder.checkedAt)}.</span>
              <button type="button" className="button" onClick={folder.refresh}>
                Try again
              </button>
            </div>
          )}
          {/* Kept while it filters, so a folder that shrank can still be shown whole again. */}
          {(folder.entries.length > FILTER_FROM || filter !== "") && (
            <div className="files-filter">
              <input
                className="input"
                type="search"
                placeholder="Filter by name"
                aria-label="Filter this folder by name"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && filter) {
                    event.preventDefault();
                    event.stopPropagation();
                    setFilter("");
                  }
                }}
              />
              {query && (
                <p role="status">
                  {shown.length} of {folder.entries.length.toLocaleString("en-US")}{" "}
                  {partial ? "loaded items" : "items"}
                </p>
              )}
            </div>
          )}
          {sorted.length === 0 ? (
            <p className="files-note">This folder is empty.</p>
          ) : (
            <ul className="file-list" onKeyDown={onRowKeys} aria-label={title}>
              {rows}
              {partial && (
                <li>
                  <button
                    type="button"
                    className="file-row files-more"
                    ref={moreRef}
                    onClick={() => folder.more()}
                    disabled={folder.loading}
                  >
                    <span className="file-icon" aria-hidden="true" />
                    <span className="file-name">
                      {engine ? (
                        "Show more"
                      ) : (
                        <>
                          Show {Math.min(250, folder.totalEntries - folder.entries.length)} more ·{" "}
                          {folder.entries.length.toLocaleString("en-US")} of{" "}
                          {folder.totalEntries.toLocaleString("en-US")}
                        </>
                      )}
                    </span>
                  </button>
                </li>
              )}
            </ul>
          )}
        </>
      )}
    </>
  );
}
