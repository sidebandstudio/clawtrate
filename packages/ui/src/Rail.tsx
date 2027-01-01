import type {
  ArchivedTask,
  Bot,
  BotHome,
  ConnectionState,
  DiscoveryState,
  Routine,
  RoutineGroup,
  SidebarState,
  Task,
} from "@clawtrate/core";
import {
  ACTIVE_RUN_MESSAGE,
  activityOf,
  avatarFor,
  botMainConversation,
  gatewayAddress,
  listedBots,
  MAX_BOT_NAME_CHARS,
  NEEDS_A_NAME,
  MAX_GATEWAY_NAME_CHARS,
  namedInAutoLabel,
  pastFailures,
  refusedActiveRun,
  refusedNewMessages,
  reviewedAppsOf,
  routinesUnder,
  sameApps,
  taskLinkMarkdown,
  threadLinkMarkdown,
  THREAD_DRAG_TYPE,
  tasksUnderBot,
  underRoutine,
  waitsForPerson,
  type UnsavedApps,
} from "@clawtrate/core";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { composing } from "./held-keys.ts";
import type { OpenCopy } from "./settings-close.ts";
import { Avatar, type FaceState } from "./Avatar.tsx";
import { useBridge, useClawtrateSelector, useCommand } from "./bridge.tsx";
import { modalOver } from "./bots/on-top.ts";
import { waitingMachine, WORKS_ON_WORDS } from "./bots/works-on-words.ts";
import {
  botListStamp,
  editStamp,
  IDENTITY_WAIT_MS,
  sameShown,
  screenStamp,
  shownStamp,
  type ShownStamp,
} from "./stamp.ts";
import { ChatOrigin } from "./chat-origin.ts";
import { focusNextFrame, focusUnmoved } from "./chat-focus.ts";
import { copyText } from "./clipboard.ts";
import {
  allowedOn,
  computerLabel,
  engineMachine,
  gatewayLabel,
  homeLabel,
  machineName,
  rowTime,
  stampTime,
} from "./format.ts";
import { homeInside, homeName, namesHomes } from "./computer-title.ts";
import { haptic } from "./haptics.ts";
import { inPlace, useAtList, useHeldRows } from "./held-order.ts";
import { mouseWasLast } from "./kept-focus.ts";
import { folded } from "./menu-rows.ts";
import { railAge, railClock, runDuration } from "./railTime.ts";
import { forgetFailure } from "./forget.ts";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BellOffIcon,
  CheckIcon,
  ChatsIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  CollapseIcon,
  ExpandIcon,
  CopyIcon,
  DownloadIcon,
  FileIcon,
  EditIcon,
  EyeIcon,
  HideIcon,
  LinkIcon,
  MachineIcon,
  MoreIcon,
  PanelIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  RestoreIcon,
  SearchIcon,
  SectionIcon,
  GearIcon,
  SortIcon,
  StarIcon,
  TrashIcon,
  UnreadIcon,
} from "./icons.tsx";
import { listenForShortcuts } from "./window-keys.ts";
import { allAbout, Menu, type MenuEntry } from "./Menu.tsx";
import {
  ArchivedGroup,
  RailDialog,
  RailNoticeLine,
  RenameField,
  useActionRunner,
  type DialogSpec,
  type RailNotice,
} from "./RailActions.tsx";
import {
  AllBotsRow,
  ALL_BOTS_FROM,
  BotFilter,
  ComposeIcon,
  MainIcon,
  NewTaskButton,
  useAllBots,
} from "./RailParts.tsx";
import { useNamesFirst } from "./rail-width.ts";
import { draftGoesElsewhere, takeBackBeforeSettling } from "./settle-waiting.ts";
import { fromSidebar, type Arrangement } from "./arrangement.ts";
import { arrange, readRoster, rosterScope, SORT_ORDERS, startOrder, useRoster } from "./roster.ts";
import { edgeWords, OWN_ORDER, placeWords, useRowDrag, type DragGroup } from "./row-drag.ts";
import {
  holdRowPlaces,
  holdRowsUntil,
  useRowMoves,
  useChatMotion,
  useTaskMoves,
  useTaskHighlight,
} from "./rail-motion.ts";
import { lastFailed } from "./routines/schedule.ts";
import { isOver } from "./routines/words.ts";
import {
  botRowLabel,
  listKey,
  summarize,
  taskState,
  TASK_CAP,
  urgentState,
  type BotSummary,
  type RunState,
  type SelectionModel,
} from "./selection.ts";
import type { SettingsSection } from "./Settings.tsx";
import { TEAMS_NAME } from "./settings-meta.ts";
import { backgroundFoot, backgroundRestarting, backgroundUpdating } from "./background-engine.ts";
import { restartingOn, restartingSaid, restarts } from "./engine-update.ts";
import { connectionDot } from "./connection-dot.ts";
import { ordinaryUpdate, updatingPresence, type UpdatingHere } from "./bots/update-words.ts";
import { InPlaceField } from "./bots/InPlace.tsx";
import {
  couldnt,
  APPS_CHANGED,
  archivedMenuItems,
  CHECK_APPS,
  chatIs,
  deleteQuestion,
  isActive,
  linkOffered,
  markWords,
  neighbour,
  pinWords,
  SETTLED_WORDS,
  SETTLE_BUSY,
  settleIs,
  settleNote,
  settleWords,
  sortTasksPinnedFirst,
  stopAndSettleQuestion,
  TASK_FAILED,
  TASK_MENU_WORDS,
  TASK_SAID,
  taskMenuItems,
  UNDO_SETTLE,
} from "./task-menu.ts";
import { unsure } from "./task-model.ts";
import { isUnread } from "./unread.ts";
import { makesBots, startsChats } from "./whose.ts";
import {
  footWords,
  loadingWord,
  machineView,
  OTHER_WORDS,
  useHeldChatLink,
  useWait,
  type WaitStage,
} from "./OtherComputer.tsx";
import { addLinkWords } from "./link-words.ts";
import { chatLinkTarget, LINK_WORDS, type ChatDelivery } from "./chat-links.ts";
import {
  chatLinkUnready,
  chatLinkWaitsFor,
  noticeUnready,
  useChatLinkWait,
} from "./chat-link-ready.ts";
import { draftScopeOf } from "./legacy-drafts.ts";
import { chatOn, forgetLastRead } from "./return-place.ts";
import { leavesHere } from "./gone-chat.ts";
import { dropQuotes } from "./quotes.ts";
import { QUIET_WORDS, spokenQuiet, useQuiet } from "./quiet-menu.tsx";
import { taskDeleted } from "./unsent-here.ts";
import { recordingIn } from "./Composer.tsx";
import { forgetWords } from "./kept-drafts.ts";
import { dragThread, LINK_CHAT_WORDS, linksHere } from "./thread-links.ts";
import { useComputerQuestion } from "./joining/ComputerQuestion.tsx";
import { useJoinQuestion } from "./joining/JoinQuestion.tsx";
import { needsYouRows } from "./needs-you/fold.ts";
import { NeedsYou } from "./needs-you/NeedsYou.tsx";
import type { NeedsYouRow } from "./needs-you/words.ts";
import { railTaskTitles } from "./rail-task-title.ts";
import { shortcutKeys } from "./shortcut-keys.ts";

/** The longest the question before a delete waits to hear of apps that go with the chat. */
const APPS_WAIT_MS = 2_000;
/** How long Delete, refused for them, waits for that answer before it says to try again. */
const APPS_LATE_MS = 10_000;

/** Where a chat link's notice floats in one pane: under the header. */
const LINK_FLOAT: CSSProperties = {
  position: "fixed",
  zIndex: 9,
  top: "calc(var(--titlebar-height, 0px) + var(--header-height, 56px) + 8px)",
  left: 12,
  right: 12,
};
/** The solid card it floats on, drawn only with a line in it: a held link can be between lines. */
const LINK_CARD: CSSProperties = {
  overflow: "hidden",
  borderRadius: "var(--radius-md)",
  background: "var(--bg-raised)",
  boxShadow: "var(--shadow-pop)",
};

/**
 * The gateway's state in words, for the footer, its menu and its accessible name; while OpenClaw
 * updates on it, as the update engine knows it, that instead (#590).
 */
export function presenceWords(
  connection: ConnectionState,
  catchingUp: boolean,
  updating: UpdatingHere | null = null,
): string {
  if (updating) return updatingPresence(updating);
  switch (connection.status) {
    case "connected":
      return catchingUp ? "Catching up" : "Connected";
    case "reconnecting":
    case "connecting":
      return "Reconnecting…";
    case "pairing":
      return "Awaiting approval";
    case "error":
      return "Can't reach the gateway";
    case "idle":
      return "Not connected";
    case "disconnected":
      return "Disconnected";
  }
}

/**
 * The footer dot: the gateway's presence, never a single task's trouble. Whatever goes on by itself,
 * as it should, is `busy`: grey, with the pulse.
 */
function presenceDot(
  connection: ConnectionState,
  stage: WaitStage,
  catchingUp: boolean,
  updating: UpdatingHere | null,
): string {
  // One that takes longer than it should stays amber.
  if (updating) return ordinaryUpdate(updating) ? "busy" : connection.status;
  return connection.status === "connected" && catchingUp
    ? "busy"
    : connectionDot(connection, stage);
}

/** How long something that goes on by itself lasts before Settings' list says so. */
const NEWS_AFTER_MS = 2000;

/**
 * Whether the computer's state is worth saying where it otherwise isn't shown: at once when the
 * person has to do something (`asks`), else once it has lasted, so a dropped second shows nothing.
 * Said, it stays until all is `well`.
 */
function useNews(well: boolean, asks: boolean): boolean {
  const [said, setSaid] = useState(asks);
  if (well ? said : asks && !said) setSaid(!well);
  useEffect(() => {
    if (well || said) return;
    const timer = setTimeout(() => setSaid(true), NEWS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [well, said]);
  return said && !well;
}

function RunTime({ start }: { start: number }) {
  const read = () => runDuration(start, railClock.second());
  const duration = useSyncExternalStore(railClock.seconds, read, read);
  return (
    <time className="task-time" aria-hidden="true">
      {duration}
    </time>
  );
}

/** The creature's pose for a row's state: done with failures is done, a queued task idle. */
function faceFor(state: RunState | null): FaceState {
  if (state === "done-with-failures") return "done";
  if (state === null || state === "queued") return "idle";
  if (state === "disconnected") return "stopped";
  return state;
}

/** The 12 px mark for a state. Done with failures shows the failed mark, disconnected the stopped. */
function StateMark({ state }: { state: RunState | null }) {
  if (!state) return null;
  const shape =
    state === "done-with-failures" ? "failed" : state === "disconnected" ? "stopped" : state;
  return <span className="glyph" data-state={shape} aria-hidden="true" />;
}

/**
 * A bot's avatar with its state: the ring while it works, a badge at the top
 * right when it needs you or something failed, and the primary bot's star at
 * the lower right.
 */
/**
 * Watches a rail presence for whether it is in the bot list's view. The list
 * marks the ones that are with `data-onscreen`; the others stay still.
 */
const OnscreenContext = createContext<((element: Element) => () => void) | null>(null);

const Presence = memo(function Presence({
  bot,
  state,
  primary,
}: {
  bot: Bot;
  state: RunState | null;
  primary: boolean;
}) {
  const observe = useContext(OnscreenContext);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !observe) return;
    return observe(element);
  }, [observe]);
  return (
    <span
      ref={ref}
      className="presence"
      data-state={state ?? "idle"}
      data-kind={avatarFor(bot).kind === "image" ? "image" : "character"}
      aria-hidden="true"
    >
      <Avatar bot={bot} state={faceFor(state)} />
      {state && state !== "working" && <StateMark state={state} />}
      {primary && (
        <span className="primary-star" data-testid="primary-star">
          <StarIcon />
        </span>
      )}
    </span>
  );
});

type Tip = { text: string; top: number; left: number };

/** A routine run counts as working; anything more urgent the bot's tasks show wins (automation.md section 8). */
function withRoutine(summary: BotSummary, running: Routine | null): BotSummary {
  return running &&
    (!summary.state || summary.state === "stopped" || summary.state === "disconnected")
    ? { ...summary, state: "working" }
    : summary;
}

/** A routine run's row stays under its bot this long after it finished (Clawtrate's choice, the gateway's default retention). */
const ROUTINE_ROW_MS = 24 * 60 * 60 * 1000;

function recentRoutineRuns(bot: Bot, routines: Routine[], now: number): Routine[] {
  return routines.filter(
    (each) =>
      each.botId === bot.id &&
      each.target === "isolated" &&
      each.payload === "agentTurn" &&
      (each.runningAt !== null ||
        (each.lastRunAt !== null && now - (each.lastEndedAt ?? each.lastRunAt) < ROUTINE_ROW_MS)),
  );
}

function RoutineRow({
  routine,
  now,
  onOpen,
}: {
  routine: Routine;
  now: number;
  onOpen: (id: string, runAt: number | null) => void;
}) {
  const failed = routine.runningAt === null && lastFailed(routine);
  const at = routine.runningAt ?? routine.lastRunAt!;
  return (
    <button
      type="button"
      className="task routine-task"
      data-testid="routine-task"
      data-routine={routine.id}
      data-state={routine.runningAt !== null ? "working" : failed ? "failed" : undefined}
      aria-label={`${routine.name}, routine run${routine.runningAt !== null ? ", running" : failed ? ", failed" : ""}`}
      onClick={() => onOpen(routine.id, at)}
    >
      <ClockIcon className="task-pin" />
      <span className="task-title">{routine.name}</span>
      {routine.runningAt !== null ? (
        <RunTime start={routine.runningAt} />
      ) : (
        <time className="task-time" aria-hidden="true">
          {railAge(at, now)}
        </time>
      )}
      <span className="task-mark" aria-hidden="true">
        {routine.runningAt !== null ? (
          <StateMark state="working" />
        ) : failed ? (
          <StateMark state="failed" />
        ) : null}
      </span>
    </button>
  );
}

/**
 * A routine's row over its runs (#3011): the latest run's time, and the most urgent of what its
 * runs need. A press opens the runs under it.
 */
function RoutineRunsRow({
  row,
  routine,
  open,
  state,
  unread,
  now,
  onToggle,
}: {
  row: RoutineGroup;
  /** Its routine as the engine lists it now; none for a deleted one, or on another computer. */
  routine: Routine | undefined;
  open: boolean;
  state: RunState | null;
  unread: number;
  now: number;
  onToggle: () => void;
}) {
  const latest = row.runs[0]!;
  const working =
    state === "working" ? row.runs.find((run) => run.status === "running") : undefined;
  // A run the person wrote in since works on their message, not since it began.
  const since =
    working?.runStartedAt ?? (working?.activityAt === null ? working.routine!.at : undefined);
  // The routine's last run may have failed before it made a task.
  const missed = failedUnlisted(row, routine);
  const mark = state === "waiting" || !missed ? state : "failed";
  const count = row.runs.length;
  return (
    <button
      type="button"
      className="task routine-runs"
      data-testid="routine-runs"
      data-routine={row.id}
      data-state={mark ?? undefined}
      data-unread={unread > 0}
      aria-expanded={open}
      aria-label={[
        row.name,
        row.deleted ? "deleted routine" : "routine",
        `${count} ${count === 1 ? "run" : "runs"}`,
        ...(mark ? [SPOKEN[mark].slice(2)] : []),
        ...(unread > 0 ? [`${unread} unread`] : []),
        ...(routine?.enabled === false && !isOver(routine, now) ? ["paused"] : []),
      ].join(", ")}
      onClick={onToggle}
    >
      <ClockIcon className="task-pin" />
      <bdi className="task-title">{row.name}</bdi>
      {since !== undefined && mark === "working" ? (
        <RunTime start={since} />
      ) : (
        <time className="task-time" aria-hidden="true">
          {railAge(missed ? routine!.lastRunAt! : latest.routine!.at, now)}
        </time>
      )}
      <span className="task-mark" aria-hidden="true">
        {mark ? <StateMark state={mark} /> : unread > 0 ? <span className="unread-dot" /> : null}
      </span>
    </button>
  );
}

/** Whether the routine's last run, after those in its row, failed before it made a task. */
const failedUnlisted = (row: RoutineGroup, routine: Routine | undefined): boolean =>
  routine?.lastFailure === "not-started" &&
  routine.lastRunAt !== null &&
  routine.lastRunAt > row.runs[0]!.routine!.at;

/**
 * A row's menu as a control of its own, for touch, where there is no right-click
 * or Menu key: shown only with a coarse pointer (styles: `.row-more`), at least
 * 44 px. A keyboard reaches the same menu with Shift+F10 on the row.
 */
function MoreButton({ label, onOpen }: { label: string; onOpen: (trigger: HTMLElement) => void }) {
  return (
    <button
      type="button"
      className="icon-button row-more"
      data-variant="quiet"
      tabIndex={-1}
      aria-label={label}
      aria-haspopup="menu"
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <MoreIcon />
    </button>
  );
}

/** How a task's state ends its row's accessible name (conversation.md, section 20). */
const SPOKEN: Record<RunState, string> = {
  working: ", working",
  waiting: ", needs you",
  blocked: ", blocked",
  failed: ", last run failed",
  "done-with-failures": ", done with failures",
  stopped: ", stopped",
  disconnected: ", disconnected",
  queued: ", queued",
};

/** What a bot's rows can do: set only when the connection writes. */
type TaskActions = {
  renaming: string | null;
  /** The tasks whose name is being made again ("Regenerate name"). */
  naming: ReadonlySet<string>;
  onRename: (task: Task) => void;
  commitRename: (task: Task, label: string, seen: string) => Promise<void>;
  /** `back`: its row takes the keyboard. */
  endRename: (task: Task, back: boolean) => void;
  /** The tasks whose settle is on its way: each row fades as it leaves. */
  settling: ReadonlySet<string>;
  /** Settle a task from the circle at its row's left: never one with something running. */
  onSettle: (task: Task, trigger: HTMLElement) => void;
};

function BotChats({
  held,
  open,
  unfolded,
  all,
  children,
}: {
  held: boolean;
  open: boolean;
  unfolded: boolean;
  all: boolean;
  children: () => ReactNode;
}) {
  const { ref, present } = useChatMotion(open, unfolded, all, held);
  return (
    <div className="bot-chats" ref={ref} inert={!open}>
      {present && children()}
    </div>
  );
}

/** One likely chat across the whole list, including a bot's remembered task.
 * Resolve it only on entry, so rendering a long list needs no extra lookups. */
function useChatPreview(selection: SelectionModel, hidden: boolean) {
  const { prefetchTask } = useBridge();
  const preview = useRef<{ row: HTMLElement; release: () => void } | null>(null);
  const leave = useCallback(() => {
    preview.current?.release();
    preview.current = null;
  }, []);
  useEffect(() => {
    if (!prefetchTask) return;
    window.addEventListener("blur", leave);
    return () => {
      window.removeEventListener("blur", leave);
      leave();
    };
  }, [prefetchTask, leave]);
  // Removing a row (rename, fold or reorder) sends no pointerout.
  useEffect(() => {
    const row = preview.current?.row;
    if (row && (hidden || !row.isConnected || row.closest("[inert]"))) leave();
  });
  if (!prefetchTask || hidden) return;
  const prepare = (event: PointerEvent, delay: number) => {
    const row = (event.target as Element).closest<HTMLElement>(
      "button[data-bot], button.task[data-key]",
    );
    if (delay && row === preview.current?.row) return;
    leave();
    if (!row || row.closest("[data-away]")) return;
    const { bot, key } = row.dataset;
    const task = bot ? selection.taskFor(bot)?.key : key;
    if (task && task !== selection.task?.key)
      preview.current = { row, release: prefetchTask(task, delay) };
  };
  return {
    onPointerOver(event: PointerEvent) {
      if (event.pointerType === "mouse" && !event.buttons) prepare(event, 150);
    },
    onPointerDownCapture(event: PointerEvent) {
      if (event.isPrimary && event.button === 0 && !event.ctrlKey) prepare(event, 0);
    },
    onPointerOut(event: PointerEvent) {
      if (event.relatedTarget instanceof Node && preview.current?.row.contains(event.relatedTarget))
        return;
      leave();
    },
    onPointerCancel: leave,
    onDragStartCapture: leave,
  };
}

const rowKey = (bot: Bot, home?: BotHome) => listKey(bot.id, home?.id);

/** The tasks listed beside the one at `key`: its routine's runs, or the bot's own under their row. */
function tasksBeside(tasks: readonly Task[], key: string): Task[] {
  const listed = tasksUnderBot(tasks);
  const task = listed.find((each) => each.key === key);
  const routine = task && underRoutine(task) ? task.routine : undefined;
  return listed.filter((each) =>
    routine ? underRoutine(each) && each.routine!.id === routine.id : !underRoutine(each),
  );
}

/** A task a routine keeps all its runs in, and nothing else yet. */
const onlyRoutine = (task: Task): boolean =>
  task.activityAt === null && !task.routine && !task.pinned && !task.isMain;

function TaskRows({
  bot,
  home,
  on,
  offline,
  tasks,
  routines,
  routineRuns,
  onOpenRoutineRun,
  holding,
  selection,
  onOpenTask,
  onTip,
  onTaskMenu,
  actions,
  archived,
  unfolded,
  now,
  onScreenKey,
  linkOf,
  quietOf,
  menuKey,
}: {
  bot: Bot;
  home: BotHome | undefined;
  /** The name of the computer it is on, where the rows say it. */
  on: string | undefined;
  /** What the rows say of that computer while it isn't connected; false while it is. */
  offline: string | false;
  /** Every task of the bot's, its main conversation included. */
  tasks: Task[];
  routines: Routine[];
  routineRuns: Routine[];
  onOpenRoutineRun?: ((id: string, runAt: number | null) => void) | undefined;
  /** The person is at the list: its rows keep their places. */
  holding: boolean;
  selection: SelectionModel;
  onOpenTask: (task: Task) => void;
  onTip: (tip: Tip | null) => void;
  onTaskMenu: (task: Task, trigger: HTMLElement, x: number, y: number, toggle?: boolean) => void;
  actions: TaskActions | Pick<TaskActions, "onRename" | "onSettle"> | null;
  archived: {
    /** Whether the bot has a Settled group: tasks listed under it, or settled ones (#2907). */
    shown: boolean;
    gone: ReadonlyMap<string, number | null>;
    open: boolean;
    onToggle: () => void;
    onReopen: (task: ArchivedTask) => void;
    onMenu: (
      task: ArchivedTask,
      trigger: HTMLElement,
      x: number,
      y: number,
      shown: ShownStamp,
    ) => void;
    drawnOn: ShownStamp;
  };
  unfolded: boolean;
  now: number;
  /** The task whose conversation is on screen: none while Routines covers it. */
  onScreenKey: string | null;
  /** A task's link as text, carried by its row's drag onto a composer; null while it has none. */
  linkOf: (task: Task) => string | null;
  /** That its notifications are off, and until when; null while they are on. */
  quietOf: (task: Task) => string | null;
  /** The task whose menu is open: its row keeps its "…" in place of its mark. */
  menuKey: string | null;
}) {
  const local = actions && "renaming" in actions ? actions : null;
  const away = home && !home.current;
  const workMachines = useClawtrateSelector((state) => state.workMachines);
  const currentKey = !away && selection.bot?.id === bot.id ? (selection.task?.key ?? null) : null;
  const seenHere = away ? {} : selection.seen;
  const onScreenHere = away ? null : (selection.task?.key ?? null);
  const unreadHere = (task: Task) =>
    (task.key !== onScreenKey || (!away && selection.keptUnread.has(task.key))) &&
    isUnread(task, away ? {} : selection.unreadSeen);
  const place = rowKey(bot, home);
  const all = selection.showAll.has(place);
  const here = useClawtrateSelector((state) => state.bots);
  const botTeams = useClawtrateSelector((state) => state.botTeams);
  // Another computer's teams aren't read, only its bots.
  const titleOf = useMemo(
    () =>
      home && !home.current
        ? railTaskTitles(tasks, home.bots, undefined)
        : railTaskTitles(tasks, here, botTeams),
    [home, tasks, here, botTeams],
  );
  const underRow = routinesUnder(tasks);
  const waits = (each: readonly Task[]) => each.some(waitsForPerson);
  const ofRoutine = (row: RoutineGroup) => routines.find((each) => each.id === row.id);
  const lastRunAt = (row: RoutineGroup) =>
    failedUnlisted(row, ofRoutine(row)) ? ofRoutine(row)!.lastRunAt! : row.runs[0]!.routine!.at;
  // The tasks, and apart from them what only routines use, so their runs never push a task out of
  // view: each routine's row over its runs, and a task a routine keeps its runs in while it holds
  // nothing else.
  const rows = sortTasksPinnedFirst([
    ...tasks
      .filter((task) => !underRoutine(task) && !onlyRoutine(task))
      .map((task) => ({
        key: task.key,
        updatedAt: activityOf(task),
        isMain: task.isMain,
        pinned: task.pinned,
        task,
      })),
    ...routineRuns
      .filter((routine) => !underRow.some((row) => row.id === routine.id))
      .map((routine) => ({
        key: `routine:${routine.id}`,
        updatedAt: routine.runningAt ?? routine.lastRunAt,
        pinned: false,
        routine,
      })),
  ]);
  const ofRoutines = [
    ...underRow.map((runs) => ({
      key: `routine:${runs.id}`,
      at: lastRunAt(runs),
      waits: waits(runs.runs),
      runs,
    })),
    ...tasks
      .filter(onlyRoutine)
      .map((task) => ({ key: task.key, at: task.updatedAt ?? 0, waits: waits([task]), task })),
  ].sort((a, b) => Number(b.waits) - Number(a.waits) || b.at - a.at);
  const hold = useHeldRows(
    [...rows, ...ofRoutines, ...underRow.flatMap((row) => row.runs)].map((row) => row.key),
    holding,
    // Sorted: the engine's order of the pinned tasks follows their last messages.
    JSON.stringify(
      tasks
        .filter((task) => task.pinned)
        .map((task) => task.key)
        .sort(),
    ),
    currentKey,
  );
  const list = useRef<HTMLUListElement>(null);
  const placed = <T extends { key: string }>(each: T[]) =>
    inPlace(each, hold.places, (row) => row.key);
  /**
   * `each` cut short: the rows that `speak`, the first ones up to `TASK_CAP`, and the task open
   * there or, once left, the last one opened. While held, the rows drawn stay.
   */
  const short = <T extends { key: string }>(
    each: T[],
    speaks: (row: T) => boolean = () => false,
    has = (row: T, key: string) => row.key === key,
  ): T[] => {
    const listed = placed(each);
    const staying = listed.filter((row) => hold.kept.has(row.key));
    const first = new Set(staying.length > 0 ? staying : listed.filter(speaks));
    for (const row of listed) if (first.size < TASK_CAP) first.add(row);
    const keep = [currentKey, ...(staying.length > 0 ? [] : (selection.opened.get(place) ?? []))]
      .map((key) => listed.find((row) => key !== null && has(row, key)))
      .find((row) => row !== undefined && !first.has(row));
    if (keep) {
      const last = listed.filter((row) => first.has(row) && !speaks(row)).at(-1);
      if (last && staying.length === 0) first.delete(last);
      first.add(keep);
    }
    return listed.filter((row) => first.has(row));
  };
  const shortRows = short(rows);
  const shortRoutines = short(ofRoutines, undefined, (row, key) =>
    "runs" in row ? row.runs.runs.some((run) => run.key === key) : row.key === key,
  );
  /** `cut`: drawn in a list cut short. */
  type Drawn = { key: string; row: () => ReactNode; under?: RoutineGroup; cut?: boolean };
  const openKeyOf = (under: RoutineGroup) => `${place}\nruns:${under.id}`;
  /** Everything listed, in order, with the tasks past the first few when `whole`. */
  const layout = (whole: boolean): Drawn[] => [
    ...(whole ? placed(rows) : shortRows).map((row) => ({
      key: row.key,
      cut: !whole,
      row: () => ("task" in row ? taskRow(row.task) : gatewayRow(row.routine)),
    })),
    ...(whole ? placed(ofRoutines) : shortRoutines).flatMap((row) =>
      "runs" in row
        ? runsOf(row.runs, !whole)
        : [{ key: row.key, cut: !whole, row: () => taskRow(row.task) }],
    ),
  ];
  const runsOf = (under: RoutineGroup, cut: boolean): Drawn[] => {
    const openKey = openKeyOf(under);
    const allKey = `${place}\nall:${under.id}`;
    const open = selection.showAll.has(openKey);
    const wholeRuns = selection.showAll.has(allKey);
    const past = pastFailures(under.runs);
    /** It waits, works or failed with no good run since. Unread alone keeps no run in view. */
    const speaks = (run: Task) => {
      const state = past.has(run.key) ? null : taskState(run, seenHere, onScreenHere);
      return (
        state !== null && state !== "queued" && state !== "stopped" && state !== "disconnected"
      );
    };
    const shortRuns = short(under.runs, speaks);
    // Closed, only the run on screen stays under it, as under a folded bot.
    const runs = !open
      ? under.runs.filter((run) => run.key === currentKey)
      : wholeRuns
        ? placed(under.runs)
        : shortRuns;
    // A second run with the same title, even a hidden one, makes both show their times.
    const counts = new Map<string, number>();
    if (runs.some((run) => run.routine?.named))
      for (const { title } of under.runs) counts.set(title, (counts.get(title) ?? 0) + 1);
    const later = under.runs.filter((run) => !shortRuns.includes(run));
    const more = later.length;
    return [
      {
        key: `routine:${under.id}`,
        under,
        cut,
        row: () => (
          <RoutineRunsRow
            row={under}
            routine={ofRoutine(under)}
            open={open}
            state={urgentState(under.runs, seenHere, onScreenHere)}
            unread={under.runs.filter(unreadHere).length}
            now={now}
            onToggle={() => selection.toggleShowAll(openKey)}
          />
        ),
      },
      ...runs.map((run) => ({
        key: run.key,
        under,
        cut: !wholeRuns,
        row: () => taskRow(run, under, counts.get(run.title) === 1),
      })),
      ...(open && more > 0
        ? [
            {
              key: `more:${under.id}`,
              under,
              row: () =>
                moreRow(wholeRuns, more, later.some(unreadHere), (byKey) => {
                  selection.toggleShowAll(allKey);
                  if (byKey) focusNew(placed(under.runs));
                }),
            },
          ]
        : []),
    ];
  };
  // Under a folded bot, only the task that is open.
  const drawn: Drawn[] = unfolded
    ? layout(all)
    : tasks
        .filter((task) => task.key === currentKey)
        .map((task) => ({ key: task.key, row: () => taskRow(task) }));
  const closed = new Set(
    underRow
      .filter((row) => !selection.showAll.has(openKeyOf(row)))
      .flatMap((row) => row.runs.map((run) => run.key)),
  );
  hold.drew(
    drawn.map((row) => row.key),
    drawn.filter((row) => row.cut).map((row) => row.key),
    (key) => !unfolded || closed.has(key),
  );
  const behind = [
    ...rows.filter((row) => !shortRows.includes(row)),
    ...ofRoutines.filter((row) => !shortRoutines.includes(row)),
  ];
  const hidden = behind.length;
  /** A reply waits behind "Show more", where only the bot's own dot would tell of it. */
  const hiddenUnread = behind.some((row) =>
    "task" in row ? unreadHere(row.task) : "runs" in row && row.runs.runs.some(unreadHere),
  );
  useTaskMoves(list, JSON.stringify(drawn.map((row) => row.key)));
  /** "Show more" moves to the end. By key, continue at the first of `rows` newly shown. */
  const focusNew = (next: readonly { key: string }[]) => {
    const key = next.find((row) => !drawn.some((each) => each.key === row.key))?.key;
    focusNextFrame(() =>
      [...(list.current?.querySelectorAll<HTMLElement>(":scope > li[data-row]") ?? [])]
        .find((row) => row.dataset.row === key)
        ?.querySelector<HTMLElement>(".task"),
    );
  };
  const showTip = (element: HTMLElement, name: string, quiet: string | null) => {
    const title = element.querySelector(".task-title");
    const cut = title !== null && title.scrollWidth > title.clientWidth;
    const text = [cut ? name : null, quiet].filter((each) => each !== null).join(" · ");
    if (text === "") return onTip(null);
    const rect = element.getBoundingClientRect();
    const fits = rect.right + 12 + 280 < window.innerWidth;
    onTip({
      text,
      top: fits ? rect.top + rect.height / 2 : rect.bottom + 18,
      left: fits ? rect.right + 8 : Math.max(8, rect.left),
    });
  };
  const gatewayRow = (routine: Routine) => (
    <RoutineRow routine={routine} now={now} onOpen={(id, at) => onOpenRoutineRun?.(id, at)} />
  );
  const moreRow = (
    whole: boolean,
    more: number,
    unread: boolean,
    onToggle: (byKey: boolean) => void,
  ) => (
    <button
      type="button"
      className="task task-more show-all"
      aria-expanded={whole}
      aria-label={!whole && unread ? `Show ${more} more, unread` : undefined}
      onClick={(event) => onToggle(!whole && event.detail === 0)}
    >
      <ChevronIcon />
      <span className="task-title">{whole ? "Show less" : `Show ${more} more`}</span>
      {!whole && unread && <span className="unread-dot" />}
    </button>
  );
  const taskRow = (task: Task, under?: RoutineGroup, unique = false): ReactNode => {
    const current = task.key === currentKey;
    const unread = unreadHere(task);
    const state = taskState(task, seenHere, onScreenHere);
    const settling = local?.settling.has(task.key) === true;
    // Something runs, is queued or waits: the circle settles nothing, and says why.
    const busy = isActive(task);
    const offered = taskMenuItems(task, actions !== null);
    const renames = !task.isMain && offered.includes("rename");
    // Under its routine's name, a run is told by when it ran, unless it has a name of its own:
    // runs from before the engine told whose name it is all have the routine's old one.
    const own = task.routine?.named && unique;
    const run = under && !own ? stampTime(task.routine!.at, now) : null;
    const title = run ?? titleOf(task);
    const name = run === null ? title : `${under!.name}, ${run}`;
    const quiet = quietOf(task);
    const spoken =
      name +
      (task.pinned ? ", pinned" : "") +
      (state ? SPOKEN[state] : unread ? ", unread" : "") +
      (quiet === null ? "" : `, ${spokenQuiet(quiet)}`);
    if (local?.renaming === task.key) {
      return (
        <RenameField
          task={task}
          onCommit={(label, seen) => local.commitRename(task, label, seen)}
          onDone={(back) => local.endRename(task, back)}
        />
      );
    }
    return (
      <>
        <button
          type="button"
          className={task.isMain ? "task task-main" : "task"}
          aria-haspopup={offline ? undefined : "menu"}
          data-testid={task.isMain ? "main-task" : "task"}
          data-key={task.key}
          data-pinned={task.pinned || undefined}
          data-status={task.status}
          data-state={state ?? undefined}
          data-unread={unread}
          data-naming={local?.naming.has(task.key) || undefined}
          data-settling={settling || undefined}
          aria-busy={local?.naming.has(task.key) || settling || undefined}
          aria-current={current ? "true" : undefined}
          aria-disabled={offline !== false || undefined}
          aria-label={
            on ? `${spoken}, ${on}${offline ? `, ${offline.toLowerCase()}` : ""}` : spoken
          }
          aria-description={
            task.updatedAt === null
              ? undefined
              : `Last activity ${task.status === "running" ? "now" : rowTime(task.updatedAt, now)}`
          }
          onClick={() => !offline && onOpenTask(task)}
          onDoubleClick={renames ? () => actions?.onRename(task) : undefined}
          onKeyDown={(event) => {
            if (event.key !== "F2" || event.altKey || event.metaKey || event.ctrlKey || !renames)
              return;
            event.preventDefault();
            actions?.onRename(task);
          }}
          // Dragged onto a composer, the row links its thread there.
          draggable={linkOf(task) !== null}
          onDragStart={(event) => {
            const link = linkOf(task);
            if (link === null) return event.preventDefault();
            event.dataTransfer.setData(THREAD_DRAG_TYPE, link);
            event.dataTransfer.setData("text/plain", link);
            event.dataTransfer.effectAllowed = "copyLink";
            dragThread(task.key);
            onTip(null);
          }}
          onDragEnd={() => dragThread(null)}
          onContextMenu={(event) => {
            event.preventDefault();
            onTip(null);
            onTaskMenu(task, event.currentTarget, event.clientX, event.clientY);
          }}
          onMouseEnter={(event) => showTip(event.currentTarget, title, quiet)}
          onMouseLeave={() => onTip(null)}
          onFocus={(event) => showTip(event.currentTarget, title, quiet)}
          onBlur={() => onTip(null)}
        >
          <bdi className="task-title">{title}</bdi>
          {task.isMain ? (
            <MainIcon className="task-pin" />
          ) : task.pinned ? (
            <PinIcon className="task-pin" />
          ) : null}
          {quiet !== null && <BellOffIcon className="task-pin task-quiet" />}
          {state === "working" && task.runStartedAt !== undefined && (
            <RunTime start={task.runStartedAt} />
          )}
          <span className="task-mark" aria-hidden="true">
            {/* A run waiting for its machine says so where its time was. */}
            {state === "queued" && waitingMachine(workMachines, task.waitsFor) ? (
              <span className="task-time">{WORKS_ON_WORDS.waiting}</span>
            ) : state ? (
              <StateMark state={state} />
            ) : unread ? (
              <span className="unread-dot" />
            ) : task.updatedAt !== null ? (
              <time className="task-time">{railAge(task.updatedAt, now)}</time>
            ) : null}
          </span>
        </button>
        {actions && offered.includes("archive") && (
          <button
            type="button"
            className="task-settle"
            data-testid="task-settle"
            data-current={current || undefined}
            data-pending={settling || undefined}
            data-busy={busy || undefined}
            data-tip={busy ? undefined : SETTLED_WORDS.tip}
            aria-label={SETTLED_WORDS.control(name) + (on ? ", " + on : "")}
            aria-description={busy ? ACTIVE_RUN_MESSAGE : undefined}
            aria-disabled={settling || busy || undefined}
            onClick={(event) => {
              onTip(null);
              if (!settling) actions.onSettle(task, event.currentTarget);
            }}
          >
            <span aria-hidden="true">
              <CheckIcon />
            </span>
          </button>
        )}
        {!offline && (
          <MoreButton
            label={`More for ${name}${on ? ", " + on : ""}`}
            onOpen={(trigger) => {
              const rect = trigger.getBoundingClientRect();
              onTip(null);
              onTaskMenu(task, trigger, rect.right - 232, rect.bottom, true);
            }}
          />
        )}
      </>
    );
  };
  return (
    <ul
      ref={list}
      className="task-list"
      aria-label={`${bot.name}'s tasks${on ? `, ${on}` : ""}`}
      data-testid="task-list"
    >
      {drawn.map(({ key, row, under }) => (
        <li
          key={key}
          data-row={key}
          data-run={(under && key !== `routine:${under.id}`) || undefined}
          data-menu-open={menuKey === key || undefined}
        >
          {row()}
        </li>
      ))}
      {unfolded && hidden > 0 && (
        <li>
          {moreRow(all, hidden, hiddenUnread, (byKey) => {
            selection.toggleShowAll(place);
            if (byKey) focusNew(layout(true));
          })}
        </li>
      )}
      {unfolded && local && archived.shown && (
        <ArchivedGroup
          bot={bot}
          tasks={tasks}
          gone={archived.gone}
          open={archived.open}
          onToggle={archived.onToggle}
          onMenu={archived.onMenu}
          onReopen={archived.onReopen}
          shown={archived.drawnOn}
          now={now}
        />
      )}
    </ul>
  );
}

type MenuState =
  | { kind: "gateway"; trigger: HTMLElement }
  | { kind: "sort"; trigger: HTMLElement }
  | { kind: "bot"; botId: string; trigger: HTMLElement; x: number; y: number }
  /** "Move to": the sections a bot can go to, in place of its menu. */
  | { kind: "move"; botId: string; trigger: HTMLElement; x: number; y: number }
  | { kind: "task"; botId: string; key: string; trigger: HTMLElement; x: number; y: number }
  /** "Notifications" of a bot, or of its task `key`, in place of its menu. */
  | {
      kind: "quiet";
      botId: string;
      key: string | null;
      trigger: HTMLElement;
      x: number;
      y: number;
    }
  | {
      kind: "archived";
      task: ArchivedTask;
      trigger: HTMLElement;
      x: number;
      y: number;
      /** Where the menu was opened: its Delete goes only there. */
      shown: ShownStamp;
    };

/**
 * Where a button's menu opens: under it, ending at its right edge; in the rail of pictures, whose
 * buttons are at the bottom, beside it, ending at its bottom edge.
 */
function menuAt(trigger: HTMLElement, pictures: boolean): CSSProperties {
  const rect = trigger.getBoundingClientRect();
  if (!pictures) return { left: Math.max(8, rect.right - 232), top: rect.bottom + 6 };
  const rail = trigger.closest(".rail")?.getBoundingClientRect().right ?? rect.right;
  return { left: rail + 8, top: "auto", bottom: Math.max(8, window.innerHeight - rect.bottom) };
}

/** Drop the separators a menu would start or end with, or show twice in a row. */
function tidy(entries: MenuEntry[]): MenuEntry[] {
  return entries.filter(
    (entry, index) =>
      entry.kind !== "rule" ||
      (index > 0 && index < entries.length - 1 && entries[index + 1]?.kind !== "rule"),
  );
}

export type FoundAway = { homeId: string; botId: string; key?: string };

export const Rail = memo(function Rail({
  id,
  pictures = false,
  openCopy,
  botHomes,
  botHomeId,
  foundAway,
  bots,
  knownBotIds,
  tasksByBot,
  discovery,
  connection,
  catchingUp,
  selection,
  onePane,
  onOpen,
  onShowList,
  onShowWaiting,
  onShowCard,
  onFold,
  top,
  aboveList,
  botsPaused = false,
  notice,
  unseen = false,
  onOpenSettings,
  onNewBot,
  onDuplicateBot = null,
  duplicateReason = () => null,
  importReason = null,
  onExportBot = null,
  onImportBot = null,
  inert,
  interactive = false,
  sidebar,
  routines = [],
  showRoutineRuns = false,
  routinesOpen = false,
  onOpenRoutines,
  onOpenRoutineRun,
  apps,
  appsOpen = false,
  chatVisible = !routinesOpen && !appsOpen,
  onOpenPalette,
  updating = null,
  engineRestarting = false,
  settingsSlot = null,
  onCloseSettings,
}: {
  id?: string;
  /**
   * The rail of pictures only (#792): each bot is its picture, named by its tooltip and its
   * accessible name; no task is listed under a bot, and the buttons stack at the bottom.
   */
  pictures?: boolean;
  openCopy?: RefObject<OpenCopy | null>;
  botHomes?: BotHome[] | undefined;
  botHomeId?: string | undefined;
  /** A result of Search on another computer, a new object each time one is pressed. */
  foundAway?: FoundAway | null;
  bots: Bot[];
  /**
   * Every bot the gateway lists, those this device leaves out of `bots` included (the gateway's
   * own bot): a move keeps every one of them in the arrangement it writes.
   */
  knownBotIds: readonly string[];
  tasksByBot: Record<string, Task[]>;
  discovery: DiscoveryState;
  connection: ConnectionState;
  /** True while the gateway is back but its bots and tasks are still reloading after a drop. */
  catchingUp: boolean;
  selection: SelectionModel;
  /** One pane at a time: a bot chosen in the list shows its tasks there before anything opens. */
  onePane: boolean;
  /** A task, or a bot's conversation, was opened. */
  onOpen: (options?: { composer?: boolean }) => void;
  /** One pane: show the list, for a search started from a conversation. */
  onShowList: () => void;
  /** Show Needs you if the person can leave the current page. */
  onShowWaiting: () => boolean;
  /** The chat about to open shows its open request `requestId`, not the place it was left at. */
  onShowCard: (taskKey: string, requestId: string) => void;
  /** Fold the sidebar to its rail of pictures, or bring back its width, as ⌘B does. */
  onFold?: (() => void) | undefined;
  /** The one-pane layout's brand and update button, at the start of the top band (titlebar.md). */
  top?: ReactNode;
  /** A question that stays above the scrolling list in one pane. */
  aboveList?: ReactNode;
  /** The engine is connected but its copied bots are waiting for permission to run. */
  botsPaused?: boolean;
  /** A quiet line above the gateway row: the devices asking to use this gateway (setup-effortless.md §5). */
  notice?: ReactNode;
  /** The bots are there but this app can't see them (another computer out of reach): no empty line. */
  unseen?: boolean;
  onOpenSettings: (section?: SettingsSection) => void;
  /**
   * "New bot" in the "+" menu (visual-language.md section 7, bots.md section
   * 3); absent, with the "+" itself, when the connection may not write.
   */
  onNewBot: (() => void) | null;
  /** "Duplicate…" in a bot's menu (bots.md section 24); absent where the host offers no copy. */
  onDuplicateBot?: ((bot: Bot) => void) | null;
  /** Why Duplicate… isn't offered for this bot on this connection; null when it is. */
  duplicateReason?: (bot: Bot) => string | null;
  /** "Export…" in a bot's menu (section 26): it only reads, so every tier has it. */
  onExportBot?: ((bot: Bot) => void) | null;
  /** "Import a bot…" in the gateway menu and the "+" menu (section 26). */
  onImportBot?: (() => void) | null;
  /** Why Import a bot… isn't offered on this connection; null when it is. */
  importReason?: string | null;
  inert: boolean;
  /** The connection writes: the rail offers New task and every task and arrangement action. */
  interactive?: boolean;
  /** The arrangement as the gateway keeps it. */
  sidebar?: SidebarState | undefined;
  /** The gateway's routines: a bot works while one of its routines runs (F-024), and each run shows under it (F-193). */
  routines?: Routine[];
  /** List every routine's latest run under its bot, not only a failed one: with "Show sessions from other tools" on (F-563). */
  showRoutineRuns?: boolean;
  routinesOpen?: boolean;
  /** Its Apps rows, above Routines, on an engine that keeps apps. */
  apps?: ReactNode;
  /** Apps covers the conversation, as Routines does. */
  appsOpen?: boolean;
  chatVisible?: boolean;
  onOpenRoutines?: () => void;
  /** Open a routine's run that started at `runAt`, or the routine itself (`null`) while it runs. */
  onOpenRoutineRun?: (id: string, runAt: number | null) => void;
  /** The round search button opens the search palette (search.md §3). */
  onOpenPalette?: () => void;
  /** OpenClaw updating on the gateway, as the update engine knows it: the footer says so. */
  updating?: UpdatingHere | null;
  /** The engine restarts on its own update: the footer says so, as the strip does. */
  engineRestarting?: boolean;
  /**
   * While Settings is shown: where its list goes, in place of the bots. The bots stay as they were
   * underneath (scrolled where they were), and the sort and Routines buttons, which act on the
   * list, step aside.
   */
  settingsSlot?: ((element: HTMLDivElement | null) => void) | null;
  onCloseSettings?: (() => void) | undefined;
}) {
  const send = useCommand();
  const bridge = useBridge();
  const captureChat = useContext(ChatOrigin);
  const cantMakeBots = useClawtrateSelector((state) => state.cantMakeBots);
  const now = useSyncExternalStore(railClock.minutes, railClock.minute, railClock.minute);
  /**
   * A bot's routine runs listed under it: every recent one with "Show sessions from other tools"
   * on, and otherwise only one whose latest run failed, which the person needs to know about and
   * which leads to its routine (F-563).
   */
  const runsUnder = (bot: Bot) =>
    recentRoutineRuns(bot, routines, now).filter(
      (each) => showRoutineRuns || (each.runningAt === null && lastFailed(each)),
    );
  // The arrangement belongs to the gateway. Its identity arrives with its bots,
  // so the scope is settled only once there are bots.
  const roster = useRoster(
    bots.length > 0 ? rosterScope(connection) : null,
    connection.gatewayUrl
      ? rosterScope({ gatewayId: null, gatewayUrl: connection.gatewayUrl })
      : null,
    {
      sidebar,
      interactive,
      change: (change, base) => bridge.invoke({ type: "changeSidebar", change, base }),
    },
  );
  const [tip, setTip] = useState<Tip | null>(null);
  // Whether the person last acted with keys: a task row's title tip opens for their own keys or
  // pointer, never for focus the app moved itself (the list shown again on one pane).
  const byKeys = useRef(false);
  useEffect(() => {
    const keys = () => {
      byKeys.current = true;
    };
    const pointer = () => {
      byKeys.current = false;
    };
    document.addEventListener("keydown", keys, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", keys, true);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, []);
  /** A task row's tip, shown only for the person's own keys or a pointer over a task row now. */
  const taskTip = (next: Tip | null) =>
    setTip(next && (byKeys.current || document.querySelector(".rail .task:hover")) ? next : null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  /** The bots' own list, which scrolls under its heading. */
  const rosterRef = useRef<HTMLUListElement>(null);
  // The bot list's scroll, kept while Settings stands in its place: hidden, it would lose it.
  const listScroll = useRef(0);
  const settings = settingsSlot !== null;
  useLayoutEffect(() => {
    if (!settings && rosterRef.current) rosterRef.current.scrollTop = listScroll.current;
  }, [settings]);
  const navRef = useRef<HTMLElement>(null);
  useNamesFirst(navRef);
  // One observer for every presence in the list: only those in view move. Presences register
  // before the observer exists (their effects run first), so the set is observed when it starts.
  const watched = useRef(new Set<Element>());
  const observer = useRef<IntersectionObserver | null>(null);
  const observeOnscreen = useCallback((element: Element) => {
    watched.current.add(element);
    if (observer.current) observer.current.observe(element);
    else if (typeof IntersectionObserver === "undefined") element.setAttribute("data-onscreen", "");
    return () => {
      watched.current.delete(element);
      observer.current?.unobserve(element);
    };
  }, []);
  useEffect(() => {
    const root = listRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          entry.target.toggleAttribute("data-onscreen", entry.isIntersecting);
      },
      { root },
    );
    observer.current = io;
    for (const element of watched.current) io.observe(element);
    return () => {
      io.disconnect();
      observer.current = null;
    };
  }, []);
  // A hidden page moves nothing.
  useEffect(() => {
    const mark = () =>
      document.documentElement.toggleAttribute(
        "data-page-hidden",
        document.visibilityState === "hidden",
      );
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => {
      document.removeEventListener("visibilitychange", mark);
      document.documentElement.removeAttribute("data-page-hidden");
    };
  }, []);
  const address = gatewayLabel(connection.gatewayUrl);
  const words = presenceWords(connection, catchingUp, updating);
  // The other machine's bots loading: the foot says the wait's stage, as its cover does.
  const wait = useWait(connection);
  // The view kept of it, shown while it answers: syncing, with when it was last confirmed. While
  // the engine is away, the strip's own words.
  const { saved } = connection;
  // Once nothing tries, the kept view isn't syncing: not connected, as without it.
  const stopped = wait.stage === "unreached" || wait.stage === "stopped";
  // This Mac's background engine, once nothing starts or connects there: the foot says so.
  const away = backgroundFoot(connection);
  const loading =
    away ??
    backgroundUpdating(connection) ??
    footWords(connection, wait.stage, engineRestarting) ??
    (saved && (connection.status === "connected" || !stopped)
      ? OTHER_WORDS.syncing
      : connection.otherComputer?.current
        ? loadingWord(machineView({ connection, discovery }, wait.now, wait.trying))
        : null);
  const lastSynced = saved ? OTHER_WORDS.lastSynced(saved.at) : null;
  // On the engine, the computer the bots run on and whether it runs, as Settings says them: no
  // address, which is only this window's way to it. A paired app is told the computer's name.
  const engineAt = connection.engine
    ? {
        computer: computerLabel(connection.computer),
        state:
          loading ??
          (connection.status === "connected"
            ? botsPaused
              ? "Paused"
              : "Running"
            : // Another computer that let this one go, could not restart, or that the host
              // stopped trying: not connected.
              connection.otherComputer?.current &&
                (connection.status === "error" ||
                  connection.wait?.stopped ||
                  connection.wait?.gaveUp)
              ? "Not connected"
              : connection.status === "error" && !updating
                ? `Can't reach ${machineName(connection)}`
                : words),
      }
    : null;
  // The name given on this device, or else the address (titlebar.md, section 4).
  const gateway = engineAt?.computer ?? connection.gatewayName ?? address;
  const dot =
    engineAt?.state === "Paused"
      ? "idle"
      : saved && connection.status === "connected"
        ? "busy"
        : presenceDot(connection, wait.stage, catchingUp, updating);
  // Under Settings' list the computer shows only while its state says something: its gear leads
  // where the person already is.
  const news = useNews(
    engineAt?.state === "Running" && dot === "connected",
    dot !== "connected" && dot !== "busy",
  );
  const footQuiet = settings && engineAt !== null && !news;
  const onScreenKey = chatVisible ? (selection.task?.key ?? null) : null;
  const manual = roster.prefs.sort === "manual";
  const sortLabel = SORT_ORDERS.find((order) => order.id === roster.prefs.sort)!.label;

  // Bot search: null while closed, the query while open.
  const [query, setQuery] = useState<string | null>(null);
  // Entering the rail of pictures closes the bot search: its field has no room there.
  const [wasPictures, setWasPictures] = useState(pictures);
  if (pictures !== wasPictures) {
    setWasPictures(pictures);
    if (pictures) setQuery(null);
  }
  const searchRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  /** Where focus goes once the rail has rendered: a field or the open bot. */
  const focusAfter = useRef<"search" | "search-button" | "selected" | null>(null);
  /** A bot whose row gets focus once the rail has rendered, after a menu action moved it. */
  const [refocus, setRefocus] = useState<{ bot: string } | null>(null);
  const needle = folded(query?.trim() ?? "");
  const botTeams = useClawtrateSelector((state) => state.botTeams);
  // "All N bots": the bot list takes the rail. Not in the rail of pictures, Settings or the search.
  const allBots = useAllBots(pictures || settings || query !== null);

  const draggable = !needle && !allBots.needle && roster.editable;
  const { drag, onPointerDown: onDragDown } = useRowDrag({
    enabled: draggable,
    root: listRef,
    onStart: () => {
      setTip(null);
      setMenu(null);
    },
    onDrop: (...args) => moveBot(...args),
  });

  // One whose session ended isn't offline: no retry works, and its card or page connects it again.
  const offlineHomes = botHomes?.filter((home) => !home.connected && !home.ended) ?? [];
  const {
    pointing,
    atList,
    holdHomes,
    offlineRows,
    handlers: listHandlers,
  } = useAtList(
    offlineHomes.map((home) => home.id),
    !settings && query === null && !inert,
    drag !== null,
  );
  const holding = atList || menu !== null;
  const recorded = useMemo(
    () => arrange(bots, tasksByBot, roster.prefs),
    [bots, tasksByBot, roster.prefs],
  );
  // Keep engine-local ids for every command. Only the list combines the arrangements.
  const { homes, all } = useMemo(() => {
    const homes = new Map<Bot, BotHome>();
    if (!botHomes) return { homes, all: recorded };
    const lists = botHomes.map((home) => {
      if (home.current && (home.connected || bots.length > 0)) {
        for (const bot of bots) homes.set(bot, home);
        return recorded;
      }
      const other = listedBots(home).map((bot) => ({ ...bot }));
      for (const bot of other) homes.set(bot, home);
      const local = readRoster(home.gatewayId ? `gateway:${home.gatewayId}` : null);
      const shared = home.sidebar?.status === "ok" && home.sidebar.prefs;
      const sort = roster.prefs.sort;
      return arrange(
        other,
        home.tasksByBot,
        shared ? fromSidebar(shared, sort, local.manual) : { ...local, sort },
      );
    });
    return {
      homes,
      all: {
        pinned: lists.flatMap((list) => list.pinned),
        list: lists.flatMap((list) => list.list),
        sections: lists.flatMap((list) => list.sections),
        hidden: lists.flatMap((list) => list.hidden),
      },
    };
  }, [recorded, botHomes, bots, roster.prefs.sort]);
  const botKeys = [...all.list, ...all.sections.flatMap((section) => section.bots)].map((bot) =>
    rowKey(bot, homes.get(bot)),
  );
  const { places, drew } = useHeldRows(
    botKeys,
    holding,
    JSON.stringify(roster.prefs),
    selection.bot ? listKey(selection.bot.id, botHomeId) : null,
  );
  drew(botKeys);
  const { arranged, combined } = useMemo(() => {
    const placed = (each: Arrangement): Arrangement => {
      const put = (list: Bot[]) => inPlace(list, places, (bot) => rowKey(bot, homes.get(bot)));
      const sections = each.sections.map(({ name, bots }) => ({ name, bots: put(bots) }));
      return { ...each, list: put(each.list), sections };
    };
    return { arranged: placed(recorded), combined: placed(all) };
  }, [recorded, all, homes, places]);
  const hasBots = botHomes ? homes.size > 0 : bots.length > 0;
  const justOffline = offlineHomes.filter((home) => !offlineRows.includes(home.id));
  const homeRestarts = (home: BotHome) =>
    restarts(home) || (home.current && backgroundRestarting(connection));
  const restartLine = (home: BotHome) =>
    home.current ? restartingSaid(connection) : restartingOn(homeInside(home));
  const offlineWord = (home: BotHome | undefined) =>
    home !== undefined &&
    !home.connected &&
    (homeRestarts(home) ? OTHER_WORDS.restartingWord : "Offline");
  const awayFrom = (bot: Bot) => {
    const home = homes.get(bot);
    return home && (!home.current || !home.connected) ? home : undefined;
  };
  const named = namesHomes(botHomes);
  /** The computer its row says it is on: with one to tell from another, or not connected. */
  const saysHome = (bot: Bot) => {
    const home = homes.get(bot);
    return home && (named || !home.connected) ? homeLabel(home) : undefined;
  };
  const toggle = (bot: Bot) =>
    selection.foldAll([bot], selection.isOpen(bot.id, homes.get(bot)), homes);
  const matches = useMemo(
    () =>
      needle
        ? [
            ...combined.pinned,
            ...combined.list,
            ...combined.sections.flatMap((section) => section.bots),
            ...combined.hidden,
          ].filter((bot) => folded(bot.name).includes(needle))
        : null,
    [combined, needle],
  );
  /** The bots in the order the rail shows them, for the shortcuts. Hidden bots are not in it. */
  const ordered = useMemo(
    () =>
      matches ?? [
        ...combined.pinned,
        ...combined.list,
        ...combined.sections.flatMap((section) => section.bots),
      ],
    [matches, combined],
  );
  // Filtering reveals hidden matches without changing the fold the person chose.
  const hidden = allBots.needle ? combined.hidden.filter(allBots.accepts) : combined.hidden;
  const openBot = selection.bot;
  const inline = !pictures && query === null && !allBots.needle;
  const selectedKey = selection.task?.key ?? null;
  const highlighted =
    selectedKey && botHomeId ? JSON.stringify([botHomeId, selectedKey]) : selectedKey;
  useTaskHighlight(rosterRef, highlighted);
  const revealedTask = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (settings) return;
    // Closing Settings restores the saved scroll unless a different task opened there.
    const reveal = inline ? highlighted : null;
    if (reveal === revealedTask.current) return;
    revealedTask.current = reveal;
    if (!inline) return;
    const roster = rosterRef.current;
    const current =
      roster?.querySelector<HTMLElement>('.task[aria-current="true"]') ??
      roster?.querySelector<HTMLElement>('.bot[aria-current="true"]');
    current?.scrollIntoView({ block: "nearest" });
  }, [inline, settings, highlighted]);

  useEffect(() => {
    if (!announcement) return;
    const timer = setTimeout(() => setAnnouncement(""), 2000);
    return () => clearTimeout(timer);
  }, [announcement]);

  const closeMenu = useCallback(
    (refocus: boolean) => {
      if (refocus && menu?.trigger.isConnected) menu.trigger.focus();
      setMenu(null);
    },
    [menu],
  );
  const openTask = (botId: string, key: string) => {
    if (allBots.open) allBots.close();
    selection.selectTask(botId, key);
    onOpen();
  };

  // Task actions ---------------------------------------------------------------

  const runner = useActionRunner(setAnnouncement);
  // A chat link's own notices, so neither takes the other's place.
  const linkNotices = useActionRunner(setAnnouncement);
  const quiet = useQuiet({
    now,
    connection,
    tasksRead: discovery.tasksRead,
    announce: setAnnouncement,
    refuse: (text) => runner.tell({ text, tone: "danger" }),
  });
  /** A menu's "Notifications" shows its choices in the menu's place. */
  const openQuiet = (key: string | null) => () =>
    setMenu((current) =>
      current?.kind === "bot" || current?.kind === "task"
        ? { ...current, kind: "quiet", key }
        : current,
    );
  const [dialog, putDialog] = useState<(DialogSpec & { nth: number }) | null>(null);
  /**
   * The question asked last. One that waits for the engine before it opens takes its number as it is
   * asked, and opens only while no other was asked since: the one a person presses in is the one
   * they asked for. Each number is a dialog of its own, so a new question starts with its own focus.
   */
  const asking = useRef(0);
  const setDialog = (spec: DialogSpec | null, nth?: number) =>
    putDialog(spec && { ...spec, nth: nth ?? (asking.current += 1) });
  // One asked on another engine never opens on this one.
  useEffect(() => {
    asking.current += 1;
  }, [botHomeId]);
  if (
    dialog?.botId &&
    !bots.some((each) => each.id === dialog.botId && (dialog.sameBot?.(each) ?? true))
  )
    setDialog(null);
  const menuBotId =
    menu &&
    (menu.kind === "bot" || menu.kind === "move" || menu.kind === "task" || menu.kind === "quiet")
      ? menu.botId
      : menu?.kind === "archived"
        ? menu.task.botId
        : null;
  if (menuBotId && !bots.some((each) => each.id === menuBotId)) setMenu(null);
  /**
   * The task being renamed in place, and where its row was listed when the rename began: Enter
   * sends that, since the field stays open while the list is read again, even on another gateway.
   */
  const [renaming, setRenaming] = useState<{ key: string; shown: ShownStamp } | null>(null);
  const [naming, setNaming] = useState<ReadonlySet<string>>(new Set());
  /**
   * The bot whose name is a field in its row (F-026): where its row was listed and the name it
   * showed when the field opened, which the rename is held to. A refusal that says the bot was
   * renamed elsewhere moves `seen` on, so Enter again sends the person's name over the new one.
   */
  const [botRenaming, setBotRenaming] = useState<{
    botId: string;
    shown: ShownStamp;
    seen: string;
  } | null>(null);
  // A bot that leaves the list, or a connection that may no longer rename, ends its field.
  const mayRename = interactive && connection.status === "connected" && connection.canManage;
  // Offered only on the bot list's own read of the live connection (`botListStamp`); a field
  // already open stays, and sends nothing once that read is no longer the live one.
  const botsShown = botListStamp(connection, discovery);
  if (botRenaming && (!mayRename || !bots.some((each) => each.id === botRenaming.botId)))
    setBotRenaming(null);
  /** Bots whose Archived group is open. */
  const [archivedOpen, setArchivedOpen] = useState<Set<string>>(() => new Set());
  /** Bots whose New task is on its way; held across renders, read and written by events only. */
  const [creating] = useState(() => new Set<string>());
  /**
   * Archived tasks this viewer deleted or restored: gone from the open group at once. Each is
   * named with the archive it left (`archivedAt`), so the same task archived again shows.
   */
  const [archivedGone, setArchivedGone] = useState<ReadonlyMap<string, number | null>>(
    () => new Map(),
  );
  const goneFromArchive = (task: { key: string; archivedAt?: number | null }) =>
    setArchivedGone((current) => new Map(current).set(task.key, task.archivedAt ?? null));
  /** Tasks whose settle is on its way, until the engine's list no longer has them. */
  const [settling, setSettling] = useState<ReadonlySet<string>>(() => new Set());
  const settlingListed = [...settling].filter((key) =>
    Object.values(tasksByBot).some((tasks) => tasks.some((task) => task.key === key)),
  );
  if (settlingListed.length !== settling.size) setSettling(new Set(settlingListed));
  const notSettling = (key: string) =>
    setSettling((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  /** Where focus goes once the rail has rendered after an action: a task's row, or the composer. */
  const [focusTask, setFocusTask] = useState<{
    key: string | null;
    bot: string;
    composer?: boolean;
  } | null>(null);

  const [activeHome, setActiveHome] = useState(botHomeId);
  if (activeHome !== botHomeId) {
    setActiveHome(botHomeId);
    setMenu(null);
    setDialog(null);
    setRenaming(null);
    setBotRenaming(null);
    setNaming(new Set());
    setSettling(new Set());
    setArchivedOpen(new Set());
    setArchivedGone(new Map());
    setFocusTask(null);
    setTip(null);
    setRefocus(null);
    runner.dismiss();
  }

  const toggleArchived = (botId: string) =>
    setArchivedOpen((current) => {
      const next = new Set(current);
      if (!next.delete(botId)) next.add(botId);
      return next;
    });

  /** New task (F-054): an empty task under the bot, selected, with focus in its composer. */
  const newTask = (bot: Bot) => {
    if (!startsChats(connection, bot)) return;
    if (allBots.open) allBots.close();
    setMenu(null);
    // One create per activation: a second press while one is on its way does nothing.
    const row = rowKey(bot, homes.get(bot));
    if (creating.has(row)) return;
    creating.add(row);
    const stillHere = captureChat();
    void runner.run(`start a task for ${bot.name}`, async () => {
      let key: string;
      try {
        ({ key } = await bridge.invoke({ type: "newTask", botId: bot.id, label: null }));
      } finally {
        creating.delete(row);
      }
      if (bridge.getState().botHomeId !== botHomeId) return;
      setAnnouncement(`Started a new task for ${bot.name}.`);
      if (!stillHere()) return;
      selection.selectTask(bot.id, key);
      setFocusTask({ key, bot: bot.id, composer: true });
      onOpen({ composer: true });
    });
  };

  /** After a task left the list: F-424's Main when it was the last, then focus where it was. */
  const afterRemoval = async (
    bot: Bot,
    task: Task,
    remaining: Task[],
    next: string | null,
    choice: number,
  ) => {
    if (bridge.getState().botHomeId !== botHomeId) return;
    if (remaining.length === 0 && !bot.cantStartMain) {
      const { key } = await bridge.invoke({ type: "newMainTask", botId: bot.id });
      if (bridge.getState().botHomeId !== botHomeId || selection.choice.current !== choice) return;
      selection.selectTask(bot.id, key);
      setFocusTask({ key: null, bot: bot.id });
      return;
    }
    if (selection.choice.current !== choice) return;
    if (selection.task?.key === task.key && next) selection.selectTask(bot.id, next);
    setFocusTask({ key: next, bot: bot.id });
  };

  /**
   * Where the task list the rail shows was read (`discovery.tasksRead`). After a reconnect the
   * rows stay until the new list arrives, and the identity of the gateway that answered can be
   * known first: a row acts with the stamp of its own read, never the connection's at the click.
   */
  const listedOn = (): ShownStamp => discovery.tasksRead ?? shownStamp(connection);
  /**
   * What a task's row carries when dragged: its link on the gateway its row was read from, with no
   * title, since a drop reads only the key and a drag can leave the app.
   */
  const linkOf = (task: Task) =>
    task.isMain && !linkOffered(task, tasksByBot[task.botId] ?? [])
      ? null
      : taskLinkMarkdown({ key: task.key, title: "" }, listedOn().gatewayId);
  /** A task by the name its row has, which tells team chats of one title apart. */
  const titleIn = (
    botId: string,
    task: Pick<Task, "key" | "title">,
    tasks: readonly Task[] = tasksByBot[botId] ?? [],
  ): string => {
    const listed = tasks.find((each) => each.key === task.key);
    return listed ? railTaskTitles(tasks, bots, botTeams)(listed) : task.title;
  };
  /**
   * A task's link with its title, as the client builds it: on the gateway its row was read from,
   * without the credential the client uses there. Nothing is copied when it gives none.
   */
  const copyLink = (task: Task) => {
    const gateway = listedOn().gatewayId;
    void bridge
      .invoke({ type: "linkTasks", keys: [task.key] })
      .catch(() => [])
      .then(([linked]) => {
        const text =
          linked && linked.link.gateway === gateway
            ? threadLinkMarkdown(linked.link, linked.title)
            : null;
        return text === null ? "failed" : copyText(text);
      })
      .then((result) =>
        setAnnouncement(
          result === "copied"
            ? `Copied the link to ${titleIn(task.botId, task)}.`
            : "Couldn't copy the link.",
        ),
      );
  };

  /**
   * Settle a task. From the menu, a task with something running, queued or waiting asks "Stop and
   * settle" first; from the circle (`fromCircle`) it settles nothing, stops nothing and says why.
   */
  const archive = (bot: Bot, task: Task, trigger: HTMLElement | null, fromCircle = false) => {
    const title = titleIn(bot.id, task);
    const tasks = tasksByBot[bot.id] ?? [];
    const remaining = tasks.filter((other) => other.key !== task.key);
    // The row focus moves to: a task listed under the bot, never its main conversation, which has
    // no row (the bot's own row takes focus then).
    const next = neighbour(tasksBeside(tasks, task.key), task.key);
    // Where the row was listed: a restored copy has the same keys, so the host sends it nowhere else.
    const shown = listedOn();
    const choice = selection.choice.current;
    const wasOpen = selection.task?.key === task.key;
    const wasUnread = isUnread(task, selection.unreadSeen);
    const act = async (stop: boolean) => {
      setSettling((current) => new Set(current).add(task.key));
      const stays = leavesHere(shown.gatewayId, [task.key]);
      let stoppedRun: boolean;
      try {
        ({ stoppedRun } = await bridge.invoke({
          type: "archiveTask",
          key: task.key,
          stop,
          stamp: await screenStamp(bridge, shown),
        }));
      } catch (failure) {
        stays();
        notSettling(task.key);
        throw failure;
      }
      // Another computer is in front by now: its rail says nothing of a task it doesn't have.
      if (bridge.getState().botHomeId !== botHomeId) return;
      haptic("confirm");
      // Settled, said with Undo, which puts the task back where it was. The archive ends anything
      // running in the task: a run that had just started, seen to end as stopped, is said instead.
      runner.tell({
        tone: "info",
        text: stoppedRun ? TASK_SAID.stoppedByArchive : TASK_SAID.archived(title),
        action: {
          label: UNDO_SETTLE,
          undo: true,
          // The task that was open opens again.
          onSelect: () =>
            restore({ key: task.key, title, botId: bot.id }, wasOpen, wasUnread ? task : null),
        },
        // Reopened somewhere else, from Search or Settled, it is listed again: nothing to undo.
        still: () => !bridge.getState().tasksByBot[bot.id]?.some((other) => other.key === task.key),
      });
      await afterRemoval(bot, task, remaining, next, choice);
    };
    // Asked again after a failure, it stays the dialog it was, which then says what failed.
    const askStop = async (nth = (asking.current += 1)) => {
      const stamp = await screenStamp(bridge, shown);
      const waiting = connection.engine
        ? await bridge.invoke({ type: "waitingToSettle", key: task.key, stamp })
        : { count: 0, last: null };
      if (asking.current !== nth) return;
      const apart = draftGoesElsewhere(stamp, task.key);
      const question = stopAndSettleQuestion(title, bot.name, waiting.count, apart);
      setDialog(
        {
          botId: bot.id,
          title: question.title,
          body: question.body.map((line) => <p key={line}>{line}</p>),
          confirm: { label: question.confirm },
          onConfirm: async () => {
            try {
              await takeBackBeforeSettling(bridge, task.key, stamp, waiting);
              await act(true);
            } catch (failure) {
              // It may have settled: pressed again, this would stop what started since.
              if (unsure(failure)) {
                runner.tell({ text: couldnt(TASK_FAILED.archive(title), failure), tone: "danger" });
                if (trigger?.isConnected) trigger.focus();
                else setFocusTask({ key: next, bot: bot.id });
                return;
              }
              // A row started or went elsewhere, or a new one arrived before the archive.
              // Ask again about what still waits. A retry never takes a draft back twice.
              await askStop(nth);
              throw failure;
            }
          },
          returnTo: trigger,
        },
        nth,
      );
    };
    // Nothing failed: the ordinary notice, which is its own status, says why and goes by itself.
    const busy = () => runner.show({ tone: "info", text: SETTLE_BUSY });
    if (isActive(task)) {
      if (fromCircle) busy();
      else void runner.run(TASK_FAILED.archive(title), () => askStop());
      return;
    }
    // The task may have started working since its row was drawn: the engine sends nothing then,
    // and refuses with its kind (`refusedActiveRun`), never told by its words. From the circle the
    // person gets the same ordinary notice, from the menu the same question, as for a task that
    // was already working. Any other refusal is a failure.
    void runner.run(TASK_FAILED.archive(title), async () => {
      try {
        await act(false);
      } catch (failure) {
        if (!refusedActiveRun(failure)) throw failure;
        if (fromCircle) busy();
        else await askStop();
      }
    });
  };

  /**
   * The apps that go with the task because nobody saved them. The engine alone knows: null when it
   * keeps apps and doesn't say, as an older one, on a dropped connection, or with no answer soon.
   */
  const askApps = async (key: string, shown: ShownStamp): Promise<UnsavedApps | null> => {
    if (!connection.engine) return {};
    if (connection.status !== "connected") return null;
    const said = await screenStamp(bridge, shown)
      .then((stamp) => bridge.invoke({ type: "waitingToSettle", key, stamp }))
      .catch(() => null);
    return said && !said.older ? said : null;
  };
  /** That answer, or null when it isn't there within `ms`. */
  const within = async (asked: Promise<UnsavedApps | null>, ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), ms);
    });
    const said = await Promise.race([asked, late]);
    clearTimeout(timer);
    return said;
  };

  const remove = async (
    bot: Bot,
    task: Pick<Task, "key" | "title" | "cantWrite"> & {
      status?: Task["status"];
      archivedAt?: number | null;
    },
    trigger: HTMLElement | null,
    listed: boolean,
    // Where the row was read; a menu that holds its task passes the stamp it opened with.
    shown: ShownStamp = listedOn(),
    // The bot's tasks as they are when the question comes again. It stays the dialog it was, which
    // then says why.
    again?: readonly Task[],
    nth = (asking.current += 1),
    /** The apps that go now, where the question comes again for them. */
    appsNow?: UnsavedApps,
    /** Another question told of others. */
    appsChanged = false,
  ): Promise<void> => {
    const tasks = again ?? tasksByBot[bot.id] ?? [];
    const title = titleIn(bot.id, task, tasks);
    const remaining = tasks.filter((other) => other.key !== task.key);
    // The row focus moves to: a task listed under the bot, never its main conversation, which has
    // no row (the bot's own row takes focus then).
    const next = neighbour(tasksBeside(tasks, task.key), task.key);
    // On an engine: how far the person has seen as the question opens. It deletes nothing newer.
    const opened: Promise<{ seen?: number }> = connection.engine
      ? screenStamp(bridge, shown).then((stamp) =>
          bridge.invoke({ type: "readTaskDelete", key: task.key, stamp }),
        )
      : Promise.resolve({});
    // One that failed is said once Delete is pressed.
    opened.catch(() => {});
    const asked = appsNow ? Promise.resolve(appsNow) : askApps(task.key, shown);
    const reviewed = await within(asked, APPS_WAIT_MS);
    const discardRecording = recordingIn(shown.gatewayId, task.key);
    const question = deleteQuestion(
      title,
      bot.name,
      task.status !== undefined && isActive({ status: task.status }),
      engineMachine(connection),
      reviewed || !connection.apps ? (reviewed?.unsavedApps ?? 0) : null,
      task.cantWrite === true,
      !!discardRecording,
    );
    if (asking.current !== nth) return;
    setDialog(
      {
        botId: bot.id,
        title: question.title,
        body: [...(appsChanged ? [APPS_CHANGED] : []), ...question.body].map((line) => (
          <p key={line}>{line}</p>
        )),
        confirm: { label: question.confirm, tone: "danger" },
        onConfirm: async () => {
          const choice = selection.choice.current;
          const stays = leavesHere(shown.gatewayId, [task.key]);
          try {
            await bridge.invoke({
              type: "deleteTask",
              // None told of is said too: an engine that would take one then asks to check again.
              ...(connection.engine && { reviewedApps: 0 }),
              ...(reviewed && reviewedAppsOf(reviewed)),
              key: task.key,
              stamp: await screenStamp(bridge, shown),
              ...(await opened),
            });
          } catch (failure) {
            stays();
            // The question comes again about the chat as it is now, and says what is new.
            if (refusedNewMessages(failure)) {
              const its = bridge.getState().tasksByBot[bot.id] ?? [];
              const now = its.find(({ key }) => key === task.key);
              const inList = listed || now !== undefined;
              await remove(bot, now ?? task, trigger, inList, shown, its, nth);
            }
            // One was made or saved while this stood: it is asked again, with those that go now.
            else {
              const reread = () => askApps(task.key, shown);
              // An answer the question didn't wait for is the first to go by.
              const late = asked.then((said) => (said?.unsavedApps ? said : reread()));
              const apps = await within(reviewed ? reread() : late, APPS_LATE_MS);
              if (apps?.unsavedApps && !sameApps(reviewed ?? {}, apps)) {
                const its = bridge.getState().tasksByBot[bot.id] ?? [];
                await remove(bot, task, trigger, listed, shown, its, nth, apps, !!reviewed);
                throw new Error(CHECK_APPS, { cause: failure });
              }
            }
            throw failure;
          }
          // Its passages quoted with "Ask about this" go with it, and what was typed in it.
          discardRecording?.();
          dropQuotes(shown.gatewayId, task.key);
          forgetWords(shown.gatewayId, task.key);
          taskDeleted(shown.gatewayId, task.key);
          if (bridge.getState().botHomeId !== botHomeId) return;
          setAnnouncement(TASK_SAID.deleted(title));
          if (listed) await afterRemoval(bot, task as Task, remaining, next, choice);
          else {
            goneFromArchive(task);
            setFocusTask({ key: null, bot: bot.id });
          }
        },
        returnTo: trigger,
        again: again !== undefined,
      },
      nth,
    );
  };

  /**
   * Reopen a settled task (the engine's restore): `open` opens its conversation too. The engine
   * reads a task it settles, so Undo marks the one that was `unread` again.
   */
  const restore = (
    task: Pick<ArchivedTask, "key" | "title" | "botId"> & { archivedAt?: number | null },
    open = false,
    unread: Task | null = null,
  ) => {
    notSettling(task.key);
    const stillHere = captureChat();
    void runner.run(TASK_FAILED.restore(task.title), async () => {
      await bridge.invoke({ type: "restoreTask", key: task.key });
      haptic("return");
      goneFromArchive(task);
      setAnnouncement(TASK_SAID.restored(task.title));
      if (unread) mark(unread, true);
      if (!stillHere()) return;
      if (open) openTask(task.botId, task.key);
      setFocusTask({ key: task.key, bot: task.botId });
    });
  };

  const taskActions: TaskActions | null = interactive
    ? {
        renaming: renaming?.key ?? null,
        naming,
        onRename: (task) => {
          setTip(null);
          setRenaming({ key: task.key, shown: listedOn() });
        },
        commitRename: async (task, label, seen) => {
          await bridge.invoke({
            type: "renameTask",
            key: task.key,
            seen,
            label,
            stamp: await screenStamp(bridge, renaming?.shown ?? listedOn()),
          });
          setAnnouncement(TASK_SAID.renamed(label));
        },
        endRename: (task, back) => {
          setRenaming(null);
          if (back) setFocusTask({ key: task.key, bot: task.botId });
        },
        settling,
        onSettle: (task, trigger) => {
          setMenu(null);
          const bot = bots.find((each) => each.id === task.botId);
          if (bot) archive(bot, task, trigger, true);
        },
      }
    : null;

  /**
   * "Regenerate name": the row shows it working until the answer comes, then one line says when
   * the name already fits, or why it failed. A new name shows as the row's title.
   */
  const regenerate = (task: Task, sessionId: string) => {
    if (naming.has(task.key)) return;
    const shown = listedOn();
    setNaming((now) => new Set(now).add(task.key));
    void runner
      .run(TASK_FAILED.regenerate, async () => {
        const outcome = await bridge.invoke({
          type: "regenerateTaskName",
          key: task.key,
          sessionId,
          stamp: await screenStamp(bridge, shown),
        });
        if (outcome.status === "renamed") setAnnouncement(TASK_SAID.renamed(outcome.name));
        else if (outcome.status === "unchanged")
          runner.tell({ text: TASK_SAID.nameFits, tone: "info" });
        else throw new Error(outcome.reason);
      })
      .finally(() =>
        setNaming((now) => {
          const next = new Set(now);
          next.delete(task.key);
          return next;
        }),
      );
  };

  /** Mark unread or read (F-022), on the gateway and in this viewer. */
  // This viewer's own read state follows only once the gateway took the change: a refused or
  // failed one leaves the rail and the badge as the gateway reports them.
  const mark = (task: Task, unread: boolean) =>
    void runner.run(TASK_FAILED.mark(unread), async () => {
      await bridge.invoke({
        type: "markTask",
        key: task.key,
        unread,
        opened: false,
        stamp: await screenStamp(bridge, listedOn()),
      });
      if (unread) selection.markUnreadHere(task.key);
      else selection.markReadHere(task);
    });

  const openTaskMenu = (task: Task, trigger: HTMLElement, x: number, y: number, toggle = false) => {
    setTip(null);
    setMenu((current) =>
      toggle && current?.kind === "task" && current.trigger === trigger
        ? null
        : { kind: "task", botId: task.botId, key: task.key, trigger, x, y },
    );
  };

  const openArchivedMenu = (
    task: ArchivedTask,
    trigger: HTMLElement,
    x: number,
    y: number,
    shown: ShownStamp,
  ) => {
    setTip(null);
    setMenu({ kind: "archived", task, trigger, x, y, shown });
  };

  const archivedProps = (bot: Bot) => ({
    shown:
      tasksUnderBot(tasksByBot[bot.id] ?? []).length > 0 ||
      (bot.archivedTasks ?? 0) > 0 ||
      archivedOpen.has(bot.id),
    gone: archivedGone,
    open: archivedOpen.has(bot.id),
    onToggle: () => toggleArchived(bot.id),
    onMenu: openArchivedMenu,
    onReopen: (task: ArchivedTask) => restore(task, true),
    drawnOn: shownStamp(connection),
  });

  type Visit = {
    home: BotHome;
    accepted?: boolean;
    bot: Bot;
    task?: Task;
    menu?: { trigger: HTMLElement; x: number; y: number };
    action?: "create" | "rename" | "settle" | "unfinished";
    /** A chat link's words, added to the task's draft once it is open. */
    words?: string;
    /** The task's open request to go to, by id. */
    card?: string;
    focus: "row" | "composer" | null;
  };
  const [visit, setVisit] = useState<Visit | null>(null);
  const request = (
    bot: Bot,
    action: Pick<Visit, "task" | "menu" | "action" | "words" | "card"> &
      Partial<Pick<Visit, "focus">> = {},
  ) => {
    const home = homes.get(bot);
    if (!home) return false;
    if (!home.connected) return true;
    if (home.current && !visit) return false;
    const element = document.activeElement;
    const next: Visit = {
      home,
      bot,
      ...action,
      focus:
        action.focus ??
        (element?.matches(".composer-input")
          ? "composer"
          : listRef.current?.contains(element) || query !== null
            ? "row"
            : null),
    };
    setVisit(next);
    selection.setOpeningHome(home.id);
    if (action.action !== "unfinished") selection.setOpeningCopy(null);
    void bridge
      .invoke({ type: "useBotHome", homeId: home.id })
      .catch(() => false)
      .then((ok) => {
        setVisit((current) => (current !== next ? current : { ...next, accepted: ok }));
      });
    return true;
  };
  useImperativeHandle(openCopy, (): OpenCopy => (target, copy) => {
    for (const [bot, home] of homes) {
      if (
        home.id === target.id &&
        home.gatewayId === target.gatewayId &&
        !home.current &&
        home.connected &&
        bot.id === copy.botId &&
        bot.createdAt === copy.createdAt &&
        bot.arriving
      ) {
        if (request(bot, { action: "unfinished" })) {
          selection.setOpeningCopy({ ...copy, home: home.id });
          onCloseSettings?.();
        }
        return;
      }
    }
  });
  useEffect(() => {
    if (!visit) return;
    const timeout = setTimeout(() => {
      setVisit(null);
      setAnnouncement(`Couldn't open ${homeInside(visit.home)}.`);
    }, IDENTITY_WAIT_MS);
    return () => clearTimeout(timeout);
  }, [visit]);

  const resume = (bot: Bot, open = false) => {
    if (!request(bot)) resumeHere(bot, open);
  };

  // In one pane the first press reveals the tasks, the second opens the conversation.
  const resumeHere = (bot: Bot, open = false) => {
    if (allBots.open) allBots.close();
    const was = selection.bot?.id ?? null;
    const task = selection.taskFor(bot.id);
    if (task && !task.isMain) selection.selectTask(bot.id, task.key);
    else selection.selectBot(bot.id);
    if (!onePane || open || pictures || was === bot.id) {
      onOpen();
      return;
    }
  };

  /** The main conversation's row in the task list. */
  const openMain = (bot: Bot) => {
    if (allBots.open) allBots.close();
    selection.selectBot(bot.id);
    onOpen();
  };

  /**
   * A double-click on a bot's row makes its name a field (F-026). The first click opens the bot,
   * which draws its row anew, so the second lands elsewhere and the double-click reaches the list:
   * the row is the one under the pointer now. Not in search, whose rows are another list's, and
   * not in a sidebar of pictures, which shows no name to edit: the Work pane's is the way there.
   */
  const onListDoubleClick = (event: MouseEvent<HTMLUListElement>) => {
    if (!mayRename || !botsShown || query !== null || pictures) return;
    const under = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('button.bot[data-testid="bot"]');
    if (under?.closest("[data-away]")) return;
    const bot = bots.find((each) => each.id === under?.dataset.bot);
    if (!bot) return;
    setTip(null);
    setBotRenaming({ botId: bot.id, shown: botsShown, seen: bot.name });
  };

  /** Rename a bot in its row: the one rename path, held to the name the field opened on. */
  const renameBot = async (bot: Bot, name: string) => {
    const open = botRenaming;
    if (!open || open.botId !== bot.id) return;
    try {
      await bridge.invoke({
        type: "renameBot",
        botId: bot.id,
        name,
        seen: open.seen,
        stamp: editStamp(bridge.getState(), open.shown),
      });
    } catch (failure) {
      // What the bot is called now, as the list read for the rename shows it: Enter sends over it.
      // Only the edit that failed moves on: an earlier one's refusal landing late leaves a newer
      // edit held to the name it opened on.
      const now = bridge.getState().bots.find((each) => each.id === bot.id)?.name;
      if (now !== undefined)
        setBotRenaming((current) => (current === open ? { ...current, seen: now } : current));
      setAnnouncement("Couldn't rename");
      throw failure;
    }
    setAnnouncement(`Renamed to ${name}`);
  };

  const openSearch = useCallback(() => {
    // The rail of pictures has no room for a search field: search opens there instead.
    if (pictures && onOpenPalette) return onOpenPalette();
    // The bots it searches are under Settings' list: Settings closes so they show.
    if (settings) onCloseSettings?.();
    focusAfter.current = "search";
    setQuery((current) => current ?? "");
    onShowList();
  }, [onShowList, pictures, onOpenPalette, settings, onCloseSettings]);

  const closeSearch = (refocus: boolean) => {
    if (refocus) focusAfter.current = "search-button";
    setQuery(null);
  };

  /**
   * Focus a bot's row or tile where it is now. A bot that is not shown, such as
   * a hidden one in the folded section, leaves focus on that section's toggle,
   * then on the first row, then on the search button.
   */
  const focusBot = (id: string) => {
    const list = listRef.current;
    const row =
      list?.querySelector<HTMLElement>(
        `:is(.bot, .pin)[data-bot="${CSS.escape(id)}"]:not([data-away] *)`,
      ) ??
      list?.querySelector<HTMLElement>(".hidden-toggle") ??
      list?.querySelector<HTMLElement>(".pin, .bot") ??
      searchButtonRef.current;
    row?.focus();
  };

  // Focus moves only after the element it goes to has rendered.
  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    if (target === "search") searchRef.current?.focus();
    else if (target === "search-button") searchButtonRef.current?.focus();
    else focusBot(selection.bot?.id ?? "");
  });
  useEffect(() => {
    if (refocus) focusBot(refocus.bot);
  }, [refocus]);
  // The bot whose row has the keyboard, with its computer's, or neither for anything else in the rail.
  // Folding or widening the rail takes rows away: the keyboard goes to that bot's, or else to the open
  // one's.
  const heldBot = useRef<{ bot: string | undefined; row: string | undefined } | null>(null);
  useEffect(() => {
    const at = document.activeElement;
    const held = heldBot.current;
    if (!held || mouseWasLast() || (at !== null && at !== document.body)) return;
    // Two computers can have a bot with the same id.
    const row =
      held.row &&
      listRef.current?.querySelector<HTMLElement>(
        `:is(.bot, .pin)[data-row="${CSS.escape(held.row)}"]`,
      );
    if (row) row.focus();
    else focusBot(held.bot ?? selection.bot?.id ?? "");
    // Only as the width changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pictures]);

  // After an action: the composer of a new task once it is selected, or the row a task
  // left, or the restored or renamed task's row, once it has rendered. Each target is
  // used once.
  const focusedFor = useRef<object | null>(null);
  useEffect(() => {
    if (!focusTask || focusedFor.current === focusTask) return;
    if (focusTask.composer) {
      if (selectedKey !== focusTask.key) return;
      const field = document.querySelector<HTMLElement>(".composer-input");
      if (!field) return;
      focusedFor.current = focusTask;
      field.focus();
      return;
    }
    const row = focusTask.key
      ? listRef.current?.querySelector<HTMLElement>(
          `.task[data-key="${CSS.escape(focusTask.key)}"]:not([data-away] *)`,
        )
      : null;
    // Wait for a restored task to arrive. An unpinned task past the cap is already listed.
    if (
      focusTask.key &&
      !row &&
      !tasksByBot[focusTask.bot]?.some((task) => task.key === focusTask.key)
    )
      return;
    focusedFor.current = focusTask;
    if (row) row.focus();
    else focusBot(focusTask.bot);
  }, [focusTask, selectedKey, tasksByBot, archivedOpen]);

  // Shortcuts that work anywhere in the shell: ⌘⇧F searches bots, ⌘1 to ⌘9
  // open a bot, Alt+Up and Alt+Down or Control+Tab and Control+Shift+Tab
  // move to the previous or next bot. The drawer, while open, keeps them out.
  useEffect(() => {
    const open = (bot: Bot) => {
      // Routines or Apps covers the conversation: the selected bot's is not on screen yet.
      if (bot === selection.bot && !routinesOpen && !appsOpen) return;
      if (homes.get(bot)?.connected === false) return;
      const inList = listRef.current?.contains(document.activeElement) ?? false;
      resume(bot, true);
      if (inList && !awayFrom(bot)) focusAfter.current = "selected";
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (inert || composing(event)) return;
      const command = event.metaKey || event.ctrlKey;
      if ((!command && !event.altKey) || modalOver()) return;
      const element = event.target as HTMLElement | null;
      const typing =
        element?.isContentEditable || element?.closest?.("input, textarea, select") != null;
      const option = event.altKey && !event.shiftKey && !command && !typing;
      if (command && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openSearch();
        return;
      }
      // The desktop menu sends CmdOrCtrl+T. A browser keeps that key for its tabs.
      const mac = (bridge.info.setup?.platform ?? "darwin") === "darwin";
      const desktopCommand = mac
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
      if (
        event.code === "KeyT" &&
        !event.repeat &&
        !event.shiftKey &&
        (bridge.info.kind === "desktop" ? desktopCommand && !event.altKey : option) &&
        interactive &&
        selection.bot &&
        startsChats(connection, selection.bot)
      ) {
        event.preventDefault();
        newTask(selection.bot);
        return;
      }
      let target: Bot | undefined;
      if (command && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key)) {
        target = ordered[Number(event.key) - 1];
      } else {
        const step =
          option && event.key === "ArrowDown"
            ? 1
            : option && event.key === "ArrowUp"
              ? -1
              : event.ctrlKey && event.key === "Tab"
                ? event.shiftKey
                  ? -1
                  : 1
                : 0;
        if (step === 0) return;
        const available = ordered.filter((bot) => homes.get(bot)?.connected !== false);
        const index = available.findIndex((bot) => bot === selection.bot);
        target = available[Math.max(0, Math.min(available.length - 1, index + step))];
      }
      if (!target) return;
      event.preventDefault();
      open(target);
    };
    return listenForShortcuts(onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- newTask reads the latest render's state
  }, [bridge, inert, openSearch, onOpen, selection, ordered, interactive, routinesOpen, appsOpen]);

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearch(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      listRef.current?.querySelector<HTMLElement>(".bot")?.focus();
    } else if (event.key === "Enter") {
      const first = matches?.find((bot) => homes.get(bot)?.connected !== false);
      if (!first) return;
      event.preventDefault();
      closeSearch(false);
      resume(first, true);
      if (!awayFrom(first)) focusAfter.current = "selected";
    }
  };

  /**
   * Move a bot to a place in its group, the pinned bots or the list, as shown (F-624). Moved in the
   * list from another sort, the list is in the person's own order from then on, starting from the
   * order shown, which takes the place of one they made before: Undo brings that back (#7424). Said
   * to a screen reader: the bot's new place, or that it is already at the end.
   */
  const moveBot = (id: string, group: DragGroup, toIndex: number) => {
    const shown = (group === "pinned" ? arranged.pinned : arranged.list).map((bot) => bot.id);
    const name = bots.find((bot) => bot.id === id)?.name ?? id;
    const from = shown.indexOf(id);
    if (from === -1) return;
    if (toIndex < 0 || toIndex > shown.length - 1) {
      setAnnouncement(edgeWords(name, toIndex < 0));
      return;
    }
    setAnnouncement(placeWords(name, toIndex, shown.length));
    if (toIndex === from) return;
    const without = shown.filter((other) => other !== id);
    const before = without[toIndex] ?? null;
    const restart = group === "list" && !manual;
    // The rows glide to their new places from where they are drawn now, once the new order is
    // drawn: on the gateway's arrangement, when the write is answered.
    const root =
      document
        .querySelector(`[data-drag-id="${CSS.escape(id)}"]`)
        ?.closest<HTMLElement>(".bot-list") ?? null;
    holdRowPlaces(root);
    const was = roster.prefs;
    const started: (() => void)[] = [];
    if (restart) {
      const there = [...combined.list, ...combined.sections.flatMap((each) => each.bots)];
      for (const home of botHomes ?? []) {
        if (
          home.current ||
          !home.gatewayId ||
          (home.sidebar?.status === "ok" && home.sidebar.prefs?.order.length)
        )
          continue;
        const ids = there.filter((bot) => homes.get(bot) === home).map((bot) => bot.id);
        started.push(startOrder(`gateway:${home.gatewayId}`, ids));
      }
      roster.setSort("manual");
    }
    // One bot's move: every other bot keeps the place the arrangement holds, so another
    // device's moves made meanwhile survive.
    const write = roster.move(id, before, shown, {
      pinned: group === "pinned",
      restart,
      known: [...knownBotIds],
    });
    holdRowsUntil(
      root,
      group,
      [...without.slice(0, toIndex), id, ...without.slice(toIndex)],
      write,
    );
    void runner.run(`move ${name}`, () => write);
    if (restart && !roster.synced)
      runner.show({
        text: OWN_ORDER,
        tone: "info",
        action: {
          label: "Undo",
          undo: true,
          onSelect: () => {
            holdRowPlaces(listRef.current);
            for (const takeBack of started) takeBack();
            roster.putBack(was);
          },
        },
      });
  };
  /** The group a bot can be moved in, with its place there, or null: in a section, hidden or searched. */
  const groupOf = (id: string): { group: DragGroup; index: number; count: number } | null => {
    if (matches || allBots.needle || !roster.editable) return null;
    const pinned = arranged.pinned.findIndex((bot) => bot.id === id);
    if (pinned !== -1) return { group: "pinned", index: pinned, count: arranged.pinned.length };
    const listed = arranged.list.findIndex((bot) => bot.id === id);
    return listed === -1 ? null : { group: "list", index: listed, count: arranged.list.length };
  };
  const preview = useChatPreview(selection, settings || !!drag || inert);
  useRowMoves(listRef);

  // A second press on the touch control that opened a menu closes it (`toggle`).
  const openBotMenu = (
    botId: string,
    trigger: HTMLElement,
    x: number,
    y: number,
    toggle = false,
  ) => {
    setTip(null);
    setMenu((current) =>
      toggle && current?.kind === "bot" && current.trigger === trigger
        ? null
        : { kind: "bot", botId, trigger, x, y },
    );
  };

  const openGatewayMenu = (trigger: HTMLElement) => {
    setTip(null);
    setMenu((current) => (current?.kind === "gateway" ? null : { kind: "gateway", trigger }));
  };

  const onGatewayKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && menu?.kind !== "gateway") {
      event.preventDefault();
      setMenu({ kind: "gateway", trigger: event.currentTarget });
    }
  };

  // The rail's arrow keys: Up and Down move between rows, Home and End go to
  // the ends, Right opens a bot and goes to its task, Left goes from a task to its bot.
  // Alt+Shift+Up and Down move the focused bot in its group, as Move up and Move down do.
  // Escape, while every bot is shown, empties the filter, then shows the tasks again.
  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (
      event.key === "Escape" &&
      allBots.open &&
      !event.defaultPrevented &&
      !(event.target as HTMLElement).closest("input, textarea")
    ) {
      event.preventDefault();
      if (allBots.term) allBots.setTerm("");
      else {
        allBots.close();
        focusNextFrame(() => listRef.current?.querySelector<HTMLElement>(".rail-all-bots"));
      }
      return;
    }
    const target = event.target as HTMLElement;
    const row = target.closest(".bot-toggle")
      ? target.closest(".bot-head")?.querySelector<HTMLElement>(".bot")
      : target.closest<HTMLElement>(".pin, .bot, .task, .hidden-toggle");
    if (!row || !listRef.current) return;
    const rows = [
      ...listRef.current.querySelectorAll<HTMLElement>(
        ".pin, .bot, .task:not([inert] .task), .hidden-toggle",
      ),
    ];
    const index = rows.indexOf(row);
    const botId = row.dataset.bot ?? null;
    const away = row.closest("[data-away]");
    const isPin = row.classList.contains("pin");
    const isBot = isPin || row.classList.contains("bot");
    if (
      !away &&
      event.altKey &&
      event.shiftKey &&
      botId &&
      isBot &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      const place = groupOf(botId);
      if (!place) return;
      event.preventDefault();
      moveBot(botId, place.group, place.index + (event.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      rows[
        Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))
      ]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      rows[event.key === "Home" ? 0 : rows.length - 1]?.focus();
    } else if (
      inline &&
      isBot &&
      botId &&
      (event.key === "ArrowRight" || event.key === "ArrowLeft")
    ) {
      event.preventDefault();
      const fold = row.closest(".bot-head")?.querySelector<HTMLElement>(".bot-toggle");
      if ((event.key === "ArrowRight") !== (fold?.getAttribute("aria-expanded") === "true"))
        fold?.click();
      else if (event.key === "ArrowRight")
        row.closest(".bot-group")?.querySelector<HTMLElement>(".task")?.focus();
    } else if (event.key === "ArrowLeft" && !pictures && !isBot && row.closest(".task-list")) {
      event.preventDefault();
      row
        .closest(".bot-group, .rail-hidden")
        ?.querySelector<HTMLElement>(".bot, .hidden-toggle")
        ?.focus();
    } else if (
      ((isBot && botId) || row.dataset.key) &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      // Main may be present before the engine lists it. Its row already owns the menu.
      row.dispatchEvent(
        new window.MouseEvent("contextmenu", {
          bubbles: true,
          clientX: rect.left + 40,
          clientY: rect.bottom - 6,
        }),
      );
    }
  };

  // Disconnect forgets the gateway this menu names, so it is offered only with its address.
  const forgetUrl = connection.gatewayUrl;
  const gatewayEntries: MenuEntry[] = [
    {
      kind: "head",
      title: gateway,
      lines: engineAt ? [engineAt.state] : [`${words} · ${connection.gatewayUrl ?? "no address"}`],
    },
    // The engine doesn't answer `nameGateway` yet.
    ...(forgetUrl && !connection.engine
      ? [
          {
            kind: "item",
            label: connection.gatewayName ? "Rename gateway…" : "Name this gateway…",
            icon: <EditIcon />,
            onSelect: () => {
              const trigger = menu?.trigger ?? null;
              setMenu(null);
              setDialog({
                title: connection.gatewayName ? "Rename gateway" : "Name this gateway",
                body: (
                  <>
                    <p>
                      The name shows in the sidebar instead of the address. It stays on this device
                      and is never sent to the gateway.
                    </p>
                    <p className="rail-dialog-address">{gatewayAddress(forgetUrl) ?? address}</p>
                  </>
                ),
                confirm: { label: "Save" },
                field: {
                  label: "Name",
                  placeholder: "For example, Devbox",
                  maxLength: MAX_GATEWAY_NAME_CHARS,
                  initial: connection.gatewayName ?? "",
                  optional: true,
                  hint: "Leave it empty to show the address.",
                },
                onConfirm: async (name) => {
                  await bridge.invoke({ type: "nameGateway", gatewayUrl: forgetUrl, name });
                  setAnnouncement(name.trim() ? `Named ${name.trim()}.` : "Showing the address.");
                  // Back to the card, which now carries the name.
                  requestAnimationFrame(() => {
                    const now = document.activeElement;
                    if (now === null || now === document.body) trigger?.focus();
                  });
                },
                returnTo: trigger,
              });
            },
          } satisfies MenuEntry,
        ]
      : []),
    { kind: "rule" },
    ...(onImportBot
      ? [
          {
            kind: "item",
            label: "Import a bot file…",
            icon: <FileIcon />,
            ...(importReason ? { disabled: true, note: importReason } : {}),
            onSelect: () => {
              closeMenu(true);
              onImportBot();
            },
          } satisfies MenuEntry,
        ]
      : []),
    {
      kind: "item",
      label: "Settings",
      icon: <GearIcon />,
      // Focus goes back to the gateway button first, so Settings returns it there.
      onSelect: () => {
        closeMenu(true);
        onOpenSettings();
      },
    },
    // A window may not disconnect the engine.
    ...(forgetUrl && !connection.engine
      ? [
          {
            kind: "item",
            label: "Disconnect",
            tone: "danger",
            onSelect: () => {
              setMenu(null);
              void send({ type: "disconnect", gatewayUrl: forgetUrl }).catch((error: unknown) =>
                runner.tell({ tone: "danger", text: forgetFailure(error) }),
              );
            },
          } satisfies MenuEntry,
        ]
      : []),
  ];

  const sortEntries: MenuEntry[] = [
    { kind: "label", text: "Sort bots" },
    ...SORT_ORDERS.map((order): MenuEntry => ({
      kind: "radio",
      label: order.label,
      checked: roster.prefs.sort === order.id,
      // Where the gateway keeps no arrangement for this connection, the order is this device's.
      ...(order.id === "manual" && !roster.synced ? { note: "This device only" } : {}),
      onSelect: () => {
        roster.setSort(order.id);
        closeMenu(true);
      },
    })),
  ];

  const menuBot = menu?.kind === "bot" ? bots.find((b) => b.id === menu.botId) : undefined;
  /** Where the rows of an open menu are of: a restored copy of it has the same bots and chats. */
  const rowsFrom = () => {
    const { gatewayId, target } = listedOn();
    return `${gatewayId} ${target}`;
  };
  const botEntries = (bot: Bot): MenuEntry[] => {
    const tasks = tasksByBot[bot.id] ?? [];
    const hidden = roster.prefs.hidden.includes(bot.id);
    const pinned = arranged.pinned.some((each) => each.id === bot.id);
    const place = groupOf(bot.id);
    const task = selection.taskFor(bot.id);
    // The row may move (pinned, unpinned, reordered or shown again), so focus
    // follows the bot to where it is once the rail has rendered.
    const after = (action: () => void) => () => {
      action();
      setMenu(null);
      setRefocus({ bot: bot.id });
    };
    const unreadTasks = tasks.filter((each) => isUnread(each, selection.unreadSeen));
    const only = tasks.length === 1 ? tasks[0]! : null;
    const onlyItems = only ? taskMenuItems(only, interactive) : [];
    // What a row acts on, where another chat could take its place while the menu is open.
    const onlyIs = only && chatIs(only);
    const latest = tasks.reduce<Task | null>(
      (a, b) => (a === null || (b.updatedAt ?? 0) > (a.updatedAt ?? 0) ? b : a),
      null,
    );
    return tidy([
      ...(interactive && startsChats(connection, bot)
        ? [
            {
              kind: "item" as const,
              label: "New task",
              icon: <PlusIcon />,
              onSelect: () => newTask(bot),
            },
            { kind: "rule" as const },
          ]
        : []),
      ...(!hidden && roster.editable
        ? [
            {
              kind: "item" as const,
              label: pinned ? "Unpin" : "Pin",
              icon: <PinIcon />,
              onSelect: after(() => {
                // On the gateway's arrangement the row moves once the change is made: focus follows it then.
                void runner.run(pinned ? `unpin ${bot.name}` : `pin ${bot.name}`, async () => {
                  await roster.togglePin(bot.id);
                  setRefocus({ bot: bot.id });
                });
              }),
            },
          ]
        : []),
      // Sections are the gateway's to keep: offered only on a connection that writes.
      ...(!hidden && !pinned && interactive && roster.editable
        ? [
            {
              kind: "item" as const,
              label: "Move to…",
              icon: <SectionIcon />,
              onSelect: () =>
                setMenu((current) =>
                  current?.kind === "bot" ? { ...current, kind: "move", botId: bot.id } : current,
                ),
            },
          ]
        : []),
      // Both always, in any sort: at an end the move does nothing and says so (F-624).
      ...(place && place.count > 1
        ? [
            {
              kind: "item" as const,
              label: "Move up",
              icon: <ArrowUpIcon />,
              onSelect: after(() => moveBot(bot.id, place.group, place.index - 1)),
            },
            {
              kind: "item" as const,
              label: "Move down",
              icon: <ArrowDownIcon />,
              onSelect: after(() => moveBot(bot.id, place.group, place.index + 1)),
            },
          ]
        : []),
      { kind: "rule" },
      ...(interactive && tasks.length > 0 && !connection.onlyReads
        ? [
            unreadTasks.length > 0
              ? {
                  kind: "item" as const,
                  label: "Mark as read",
                  about: JSON.stringify(unreadTasks.map(chatIs).sort()),
                  icon: <UnreadIcon />,
                  onSelect: after(() => unreadTasks.forEach((each) => mark(each, false))),
                }
              : {
                  kind: "item" as const,
                  label: "Mark as unread",
                  about: latest && chatIs(latest),
                  icon: <UnreadIcon />,
                  onSelect: after(() => mark(latest!, true)),
                },
          ]
        : []),
      ...quiet.item(bot, openQuiet(null)),
      ...(only && onlyItems.includes("rename")
        ? [
            {
              kind: "item" as const,
              label: "Rename task…",
              about: onlyIs,
              icon: <EditIcon />,
              onSelect: () => {
                const trigger = menu?.trigger ?? null;
                setMenu(null);
                let seen = only.title;
                setDialog({
                  botId: bot.id,
                  title: `Rename “${only.title}”`,
                  body: <p>The new name shows in the list and at the top of the conversation.</p>,
                  confirm: { label: "Rename" },
                  field: { label: "Name", placeholder: only.title, maxLength: 512 },
                  onConfirm: async (label) => {
                    const current = bridge
                      .getState()
                      .tasksByBot[bot.id]?.find((row) => row.key === only.key);
                    if (current && current.title !== seen && label.trim() !== current.title) {
                      seen = current.title;
                      throw new Error(
                        `The name changed to “${seen}”. Press Rename again to use your name.`,
                      );
                    }
                    await bridge.invoke({
                      type: "renameTask",
                      key: only.key,
                      seen,
                      label,
                      stamp: await screenStamp(bridge, listedOn()),
                    });
                    setAnnouncement(`Renamed to ${label.trim()}.`);
                  },
                  returnTo: trigger,
                });
              },
            },
          ]
        : []),
      ...(linkOffered(task, tasks)
        ? [
            {
              kind: "item" as const,
              label: TASK_MENU_WORDS.copyLink,
              about: chatIs(task),
              icon: <CopyIcon />,
              onSelect: after(() => copyLink(task)),
            },
          ]
        : []),
      ...linkHere(linkOffered(task, tasks) ? task : null),
      { kind: "rule" },
      !roster.editable
        ? { kind: "rule" }
        : hidden
          ? {
              kind: "item",
              label: "Show in sidebar",
              icon: <EyeIcon />,
              onSelect: after(() => {
                void runner.run(`show ${bot.name}`, async () => {
                  await roster.setHidden(bot.id, false);
                  setRefocus({ bot: bot.id });
                });
              }),
            }
          : {
              kind: "item",
              label: "Hide from sidebar",
              icon: <HideIcon />,
              // The row goes into the folded section, so focus goes to its toggle.
              onSelect: after(() => {
                void runner.run(`hide ${bot.name}`, async () => {
                  await roster.setHidden(bot.id, true);
                  setRefocus({ bot: bot.id });
                });
                setAnnouncement(`${bot.name} is hidden. Hidden bots keep working.`);
              }),
            },
      ...(onDuplicateBot
        ? [
            { kind: "rule" as const },
            {
              kind: "item" as const,
              label: "Duplicate…",
              icon: <CopyIcon />,
              // Shown, and not offered, with why, where the copy can't be made.
              ...(duplicateReason(bot) ? { disabled: true, note: duplicateReason(bot)! } : {}),
              onSelect: () => {
                // Focus goes back to the bot's row first, so the dialog returns it there.
                closeMenu(true);
                onDuplicateBot(bot);
              },
            },
          ]
        : []),
      ...(onExportBot
        ? [
            ...(onDuplicateBot ? [] : [{ kind: "rule" as const }]),
            {
              kind: "item" as const,
              label: "Export…",
              icon: <DownloadIcon />,
              onSelect: () => {
                closeMenu(true);
                onExportBot(bot);
              },
            },
          ]
        : []),
      ...(only && onlyItems.includes("archive")
        ? [
            { kind: "rule" as const },
            {
              kind: "item" as const,
              label: "Settle task",
              // Whether it asks first, too: it does while something runs there.
              about: `${onlyIs} ${settleIs(only)}`,
              note: settleNote(only),
              icon: <ArchiveIcon />,
              onSelect: () => {
                const trigger = menu?.trigger ?? null;
                setMenu(null);
                archive(bot, only, trigger);
              },
            },
          ]
        : []),
      ...(only && onlyItems.includes("delete")
        ? [
            {
              kind: "item" as const,
              label: "Delete task…",
              about: onlyIs,
              icon: <TrashIcon />,
              tone: "danger" as const,
              onSelect: () => {
                const trigger = menu?.trigger ?? null;
                setMenu(null);
                void remove(bot, only, trigger, true);
              },
            },
          ]
        : []),
    ]);
  };

  /** "Move to": the bot's sections, a new one, or none (F-016). */
  const moveEntries = (bot: Bot): MenuEntry[] => {
    const current = roster.prefs.sections.find((section) => section.bots.includes(bot.id))?.name;
    const done = (text: string) => {
      setMenu(null);
      setRefocus({ bot: bot.id });
      setAnnouncement(text);
    };
    return tidy([
      { kind: "label", text: `Move ${bot.name} to` },
      ...roster.prefs.sections
        .filter((section) => section.name !== current)
        .map((section): MenuEntry => ({
          kind: "item",
          label: section.name,
          icon: <SectionIcon />,
          onSelect: () => {
            void runner.run(`move ${bot.name}`, async () => {
              await roster.moveToSection(bot.id, section.name);
              setRefocus({ bot: bot.id });
            });
            done(`Moved ${bot.name} to ${section.name}.`);
          },
        })),
      { kind: "rule" },
      {
        kind: "item",
        label: "New section…",
        icon: <PlusIcon />,
        onSelect: () => {
          const trigger = menu?.trigger ?? null;
          setMenu(null);
          setDialog({
            botId: bot.id,
            title: "Move to a new section",
            body: <p>{bot.name} moves into the section; others can join it with Move to.</p>,
            confirm: { label: "Create section" },
            field: { label: "Section name", placeholder: "Work", maxLength: 64 },
            onConfirm: async (name) => {
              await roster.moveToSection(bot.id, name);
              setRefocus({ bot: bot.id });
              setAnnouncement(`Moved ${bot.name} to ${name.trim()}.`);
            },
            returnTo: trigger,
          });
        },
      },
      ...(current
        ? [
            {
              kind: "item" as const,
              label: `Remove from ${current}`,
              icon: <CloseIcon />,
              onSelect: () => {
                void runner.run(`move ${bot.name}`, async () => {
                  await roster.moveToSection(bot.id, null);
                  setRefocus({ bot: bot.id });
                });
                done(`${bot.name} is no longer in ${current}.`);
              },
            },
          ]
        : []),
    ]);
  };

  /** Links a chat in the message box beside the list: what dragging its row there does. */
  const linkHere = (task: Task | null): MenuEntry[] => {
    const link = task && connection.engine ? linkOf(task) : null;
    const box = task && link !== null ? linksHere(task.key) : null;
    if (box === null || link === null) return [];
    return [
      {
        kind: "item",
        label: LINK_CHAT_WORDS.here,
        about: JSON.stringify([task && chatIs(task), selectedKey]),
        icon: <LinkIcon />,
        // The focus goes to the message box, where the chat went.
        onSelect: () => {
          setMenu(null);
          box.link(link);
        },
      },
    ];
  };

  /** A task's menu: on its row, by right-click, Shift+F10 or the Menu key. */
  const taskEntries = (bot: Bot, task: Task): MenuEntry[] => {
    const unread =
      isUnread(task, selection.unreadSeen) &&
      (task.key !== onScreenKey || selection.keptUnread.has(task.key));
    const trigger = menu?.trigger ?? null;
    const close = () => setMenu(null);
    // Main keeps its name: no Rename for it here.
    const listed = linkOffered(task, tasksByBot[bot.id] ?? []);
    const items = taskMenuItems(task, interactive && listed).filter(
      (item) => !(task.isMain && item === "rename"),
    );
    return tidy([
      ...(items.includes("rename")
        ? [
            {
              kind: "item" as const,
              label: TASK_MENU_WORDS.rename,
              icon: <EditIcon />,
              hint: "F2",
              onSelect: () => {
                close();
                setRenaming({ key: task.key, shown: listedOn() });
              },
            },
          ]
        : []),
      // Only on a task Clawtrate made: nothing of ours writes to another tool's. Every task on
      // the engine is. Its session goes with the press, so a task reset meanwhile is never the
      // one renamed; an engine task's session is its task id.
      ...(items.includes("rename") &&
      (connection.engine || (namedInAutoLabel(task.key) && task.sessionId))
        ? [
            {
              kind: "item" as const,
              label: TASK_MENU_WORDS.regenerate,
              icon: <RefreshIcon />,
              onSelect: () => {
                closeMenu(true);
                regenerate(task, task.sessionId ?? task.key);
              },
            },
          ]
        : []),
      ...(items.includes("pin")
        ? [
            {
              kind: "item" as const,
              label: pinWords(task.pinned === true),
              icon: <PinIcon />,
              onSelect: () => {
                const unmoved = focusUnmoved();
                close();
                const pinned = !task.pinned;
                void runner.run(TASK_FAILED.pin(pinned), async () => {
                  await bridge.invoke({
                    type: "pinTask",
                    key: task.key,
                    pinned,
                    stamp: await screenStamp(bridge, listedOn()),
                  });
                  const title = titleIn(bot.id, task);
                  setAnnouncement(pinned ? TASK_SAID.pinned(title) : TASK_SAID.unpinned(title));
                  if (unmoved()) setFocusTask({ key: task.key, bot: bot.id });
                });
              },
            },
          ]
        : []),
      ...(items.includes("mark")
        ? [
            {
              kind: "item" as const,
              label: markWords(unread),
              icon: <UnreadIcon />,
              onSelect: () => {
                closeMenu(true);
                mark(task, !unread);
              },
            },
          ]
        : []),
      ...quiet.item(bot, openQuiet(task.key), task),
      {
        kind: "item",
        label: TASK_MENU_WORDS.copyLink,
        icon: <CopyIcon />,
        ...(!listed ? { disabled: true, note: "Send a message first." } : {}),
        onSelect: () => {
          closeMenu(true);
          copyLink(task);
        },
      },
      ...linkHere(listed ? task : null),
      // The gateway never archives or deletes a bot's main session: neither is offered for it.
      ...(items.includes("archive")
        ? [
            { kind: "rule" as const },
            {
              kind: "item" as const,
              label: settleWords(task),
              about: settleIs(task),
              note: settleNote(task),
              icon: <ArchiveIcon />,
              onSelect: () => {
                close();
                archive(bot, task, trigger);
              },
            },
          ]
        : []),
      ...(items.includes("delete")
        ? [
            {
              kind: "item" as const,
              label: TASK_MENU_WORDS.delete,
              icon: <TrashIcon />,
              tone: "danger" as const,
              onSelect: () => {
                close();
                void remove(bot, task, trigger, true);
              },
            },
          ]
        : []),
    ]);
  };

  /** An archived task's menu: Restore and Delete, when the connection writes. */
  const archivedEntries = (task: ArchivedTask, shown: ShownStamp): MenuEntry[] => {
    const bot = bots.find((each) => each.id === task.botId);
    const trigger = menu?.trigger ?? null;
    const items = archivedMenuItems(interactive, task);
    if (items.length === 0 || !bot)
      return [{ kind: "head", title: task.title, lines: [SETTLED_WORDS.group] }];
    return tidy([
      ...(items.includes("restore")
        ? [
            {
              kind: "item" as const,
              label: TASK_MENU_WORDS.restore,
              icon: <RestoreIcon />,
              onSelect: () => {
                setMenu(null);
                restore(task);
              },
            },
          ]
        : []),
      { kind: "rule" },
      ...(items.includes("delete")
        ? [
            {
              kind: "item" as const,
              label: TASK_MENU_WORDS.delete,
              icon: <TrashIcon />,
              tone: "danger" as const,
              onSelect: () => {
                setMenu(null);
                void remove(bot, task, trigger, false, shown);
              },
            },
          ]
        : []),
    ]);
  };

  const gatewayName = engineAt
    ? // The state as it reads in a sentence: its first word, never a machine's name, lowercased.
      `${gateway}, ${engineAt.state.replace("…", "").replace(/^\S/, (first) => first.toLowerCase())}.${lastSynced ? ` ${lastSynced}.` : ""}`
    : `${gateway}, ${words.replace("…", "").toLowerCase()}. Open the gateway menu.`;

  const showBotMenu = (bot: Bot, trigger: HTMLElement, x: number, y: number, toggle = false) => {
    if (!request(bot, { menu: { trigger, x, y } })) openBotMenu(bot.id, trigger, x, y, toggle);
  };
  const onContextMenu = (bot: Bot) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    showBotMenu(bot, event.currentTarget, event.clientX, event.clientY);
  };

  /** A bot's tasks with its main conversation among them, listed or not yet. */
  const withMain = (bot: Bot) => {
    const tasks = (awayFrom(bot)?.tasksByBot ?? tasksByBot)[bot.id] ?? [];
    return tasks.some((task) => task.isMain === true)
      ? tasks
      : [...tasks, botMainConversation(bot.id, tasks)];
  };

  const addWords = (gatewayId: string, taskKey: string, text: string) => {
    addLinkWords({ gatewayId, taskKey, text });
    linkNotices.tell({ text: LINK_WORDS.added, tone: "info" });
  };

  const finishVisit = useEffectEvent((visit: Visit, home: BotHome) => {
    const bot = bots.find((each) => each.id === visit.bot.id);
    if (!bot || (visit.action === "unfinished" && bot.createdAt !== visit.bot.createdAt))
      return runner.tell({
        text:
          visit.action === "unfinished"
            ? `This unfinished copy is no longer on ${homeInside(home)}.`
            : `${visit.bot.name} is no longer on ${homeInside(home)}.`,
        tone: "info",
      });
    if (visit.action === "unfinished") {
      if (bot.arriving) openMain(bot);
      else
        runner.tell({
          text: `${bot.name} is no longer waiting for the move to finish.`,
          tone: "info",
        });
      return;
    }
    const task =
      visit.task &&
      withMain(bot).find(
        (each) => each.key === visit.task?.key && each.sessionId === visit.task.sessionId,
      );
    if (visit.task && !task)
      return runner.tell({ text: `That task is no longer on ${homeInside(home)}.`, tone: "info" });
    if (visit.menu) {
      const { trigger, x, y } = visit.menu;
      if (trigger.isConnected) {
        if (task) openTaskMenu(task, trigger, x, y);
        else openBotMenu(bot.id, trigger, x, y);
      }
    } else if (visit.action) {
      if (!taskActions)
        runner.tell({ text: `Can't make changes on ${homeInside(home)}.`, tone: "info" });
      else if (visit.action === "create") newTask(bot);
      else if (task && visit.action === "rename") taskActions.onRename(task);
      else if (task) archive(bot, task, null, true);
    } else {
      if (task && visit.card !== undefined) {
        onShowCard(task.key, visit.card);
        return openTask(bot.id, task.key);
      }
      if (task?.isMain) openMain(bot);
      else if (task) openTask(bot.id, task.key);
      else resumeHere(bot, true);
      if (task && visit.words !== undefined && home.gatewayId)
        addWords(home.gatewayId, task.key, visit.words);
      if (!onePane && visit.focus === "row") setFocusTask({ key: task?.key ?? null, bot: bot.id });
      if (!onePane && visit.focus === "composer") {
        requestAnimationFrame(() => {
          if (bridge.getState().botHomeId === home.id && document.activeElement === document.body)
            document.querySelector<HTMLElement>(".composer-input")?.focus();
        });
      }
    }
  });

  const heldLink = useHeldChatLink();
  // Settings' own (`ConnectionsLink`), and what waits for the person (`openWaiting`).
  const chatLink =
    heldLink.link?.status === "connections" || heldLink.link?.status === "waiting"
      ? null
      : heldLink.link;
  // Until the machine on screen has read its bots and tasks, a link for it waits rather than miss them.
  const linkMachines = {
    botHomes,
    connection,
    read: botsShown !== null && !!discovery.tasksRead,
  };
  const linkTarget = (delivery: ChatDelivery) => {
    const refusal = chatLinkUnready(delivery, linkMachines);
    if (refusal !== null) return { refusal };
    return chatLinkTarget(
      delivery,
      botHomes,
      connection.gatewayId,
      (home) => (home ? [...homes].flatMap(([bot, at]) => (at === home ? [bot] : [])) : bots),
      withMain,
    );
  };
  // A chat link opens its task as a press on its row does, on its own machine, and only adds its
  // words to the draft: sending them is the person's press. What it can't open, it says, and keeps
  // saying it where the person has had to wait for it.
  const openChatLink = (delivery: ChatDelivery, waited = false) => {
    heldLink.done(delivery.id);
    linkNotices.dismiss();
    const target = linkTarget(delivery);
    if ("refusal" in target)
      return linkNotices.tell({
        text: target.refusal,
        tone: "danger",
        ...(waited && { stays: true as const }),
      });
    const { link, bot, task } = target;
    // Opened for its link, at its latest message, not where it was left.
    forgetLastRead(chatOn(draftScopeOf({ ...connection, gatewayId: link.gateway }), task.key));
    if (request(bot, { task, words: link.text })) return;
    if (task.isMain) openMain(bot);
    else openTask(bot.id, task.key);
    addWords(link.gateway, task.key, link.text);
  };
  const linkFor = chatLink ? chatLinkWaitsFor(chatLink, linkMachines) : undefined;
  const linkWait = useChatLinkWait(
    chatLink,
    linkFor !== undefined,
    (delivery) => !("refusal" in linkTarget(delivery)),
    openChatLink,
  );
  // None once a machine offered isn't listed any more: Open then says so.
  const linkMachine = botHomes
    ? (botHomes.find(
        (home) => chatLink?.status === "valid" && home.gatewayId === chatLink.link.gateway,
      )?.name ?? null)
    : LINK_WORDS.here;
  // A notification whose computer didn't come back in time: said until it does, or is dismissed.
  const [unreached, setUnreached] = useState<string | null>(null);
  const unreachedText = unreached === null ? null : noticeUnready(unreached, linkMachines);
  if (unreached !== null && unreachedText === null) setUnreached(null);
  const sayUnreached = useEffectEvent((homeId: string) => {
    const text = noticeUnready(homeId, linkMachines);
    if (text === null) return;
    linkNotices.dismiss();
    setUnreached(homeId);
    setAnnouncement(text);
  });
  useEffect(() => bridge.notifications?.onUnreached?.((homeId) => sayUnreached(homeId)), [bridge]);
  // It stays until the link opens, is refused, dismissed or replaced by a newer one.
  const linkNotice: RailNotice | null =
    chatLink && linkWait === "offered"
      ? {
          text: LINK_WORDS.ready(linkMachine),
          tone: "info",
          action: {
            label: LINK_WORDS.open,
            // Looked up again now. The keyboard goes with the words, to the message field.
            onSelect: () => {
              if (!onePane) document.querySelector<HTMLElement>(".composer-input")?.focus();
              openChatLink(chatLink);
            },
          },
        }
      : linkWait === "waiting"
        ? { text: LINK_WORDS.waiting(linkFor ?? null), tone: "info" }
        : (linkNotices.notice ??
          (unreachedText === null ? null : { text: unreachedText, tone: "danger" }));
  // A wait and an offer are each said once by the announcer, where they can be heard: an inert
  // sidebar says the one that came under it as it comes back. A link for another computer is a wait
  // of its own. The line keeps quiet, as a line that comes with its words may not be read.
  const linkSaid = useRef<string | null>(null);
  const linkSays =
    linkWait && chatLink?.status === "valid" && `${linkWait} ${chatLink.link.gateway}`;
  const sayLink = useEffectEvent(() => linkNotice && setAnnouncement(linkNotice.text));
  useEffect(() => {
    if (!linkSays) linkSaid.current = null;
    else if (!inert && linkSaid.current !== linkSays) {
      linkSaid.current = linkSays;
      sayLink();
    }
  }, [linkSays, inert]);
  const linkLine = linkNotice && (
    <RailNoticeLine
      notice={linkNotice}
      quiet={!!linkWait}
      dismiss={() => {
        linkNotices.dismiss();
        setUnreached(null);
        if (chatLink) heldLink.done(chatLink.id);
      }}
      onHold={linkNotices.hold}
    />
  );
  const announcer = (
    <p className="visually-hidden" role="status">
      {announcement}
      {justOffline.map((home) => (
        <span key={home.id}>
          {" "}
          {homeRestarts(home) ? restartLine(home) : `${homeLabel(home)} offline.`}
        </span>
      ))}
    </p>
  );
  // In one pane the sidebar isn't drawn beside a chat: the line floats over whichever shows, with
  // the announcer that says it. It stays while the link is held, or the announcer would move out and
  // back, words and all, as a wait turns into an offer.
  const linkFloats = onePane && !!(linkLine || chatLink);
  // Each computer contributes its own rows as soon as it answers.
  const { tasksRead } = discovery;
  const waitsRead = botsShown !== null && !!tasksRead && sameShown(botsShown, tasksRead);
  const { needs, pending } = useMemo(() => {
    const needs: (NeedsYouRow & { home?: BotHome })[] = waitsRead
      ? needsYouRows(bots, tasksByBot, botTeams)
      : [];
    let pending = !waitsRead;
    for (const home of botHomes ?? []) {
      if (home.current) continue;
      if (!home.connected || !home.tasksRead || home.connecting || !home.gatewayId) {
        pending = true;
        continue;
      }
      for (const row of needsYouRows(listedBots(home), home.tasksByBot))
        needs.push({ ...row, home, taskTitle: `${homeLabel(home)} · ${row.taskTitle}` });
    }
    return { needs: needs.sort((a, b) => a.asking.createdAt - b.asking.createdAt), pending };
  }, [waitsRead, bots, tasksByBot, botTeams, botHomes]);
  const { requests: joins } = useJoinQuestion();
  const { ask: computerAsk } = useComputerQuestion();
  const waiting = needs.length > 0 || joins.length > 0 || computerAsk !== null;
  const [needsAsked, setNeedsAsked] = useState(false);
  const openWaiting = useEffectEvent(() => {
    if (!onShowWaiting()) return;
    setMenu(null);
    setQuery(null);
    if (allBots.open) allBots.close();
    setNeedsAsked(true);
  });
  // The list took it as it was drawn.
  useEffect(() => {
    if (needsAsked) setNeedsAsked(false);
  }, [needsAsked]);
  useEffect(() => {
    const delivery = heldLink.link;
    // Keep a summary pressed during a switch until the chosen computer is in front.
    if (delivery?.status !== "waiting" || visit || (!waiting && pending)) return;
    heldLink.done(delivery.id);
    if (waiting) openWaiting();
  }, [heldLink, waiting, pending, visit]);

  // Found in Search on another computer (#7325): opened as a press on its row is.
  const openFound = useEffectEvent(({ homeId, botId, key }: FoundAway) => {
    const [bot, home] =
      [...homes].find(([bot, home]) => home.id === homeId && bot.id === botId) ?? [];
    const task =
      key === undefined ? undefined : home?.tasksByBot[botId]?.find((each) => each.key === key);
    if (!bot || !home?.connected || (key !== undefined && !task)) {
      const on = botHomes?.find((each) => each.id === homeId);
      const text = `Couldn't open ${on ? homeInside(on) : "that computer"}.`;
      return runner.tell({ text, tone: "danger" });
    }
    if (request(bot, { ...(task && { task }), focus: "composer" })) return;
    // It came into use meanwhile.
    if (task?.isMain) openMain(bot);
    else if (task) openTask(bot.id, task.key);
    else resumeHere(bot, true);
  });
  // A sidebar drawn anew opens nothing that was pressed before.
  const opened = useRef(foundAway);
  useEffect(() => {
    if (!foundAway || foundAway === opened.current) return;
    opened.current = foundAway;
    openFound(foundAway);
  }, [foundAway]);

  // The state and the command reply can arrive in either order. A superseded press,
  // a different engine on that machine or a replaced task must never receive the action.
  useLayoutEffect(() => {
    if (!visit) {
      if (selection.openingHome) selection.setOpeningHome(null);
      return;
    }
    const home = botHomes?.find((each) => each.id === visit.home.id);
    if (
      visit.accepted === false ||
      !home?.connected ||
      (visit.home.gatewayId && home.gatewayId !== visit.home.gatewayId)
    ) {
      setVisit(null);
      runner.tell({ text: `Couldn't open ${homeInside(visit.home)}.`, tone: "danger" });
      return;
    }
    if (
      !visit.accepted ||
      botHomeId !== home.id ||
      !home.current ||
      bridge.getState().botHomeId !== home.id ||
      !botsShown ||
      !discovery.tasksRead ||
      !sameShown(botsShown, discovery.tasksRead) ||
      (home.gatewayId && home.gatewayId !== connection.gatewayId)
    )
      return;
    setVisit(null);
    selection.setOpeningHome(null);
    finishVisit(visit, home);
  }, [
    visit,
    botHomes,
    botHomeId,
    bridge,
    botsShown,
    discovery.tasksRead,
    connection.gatewayId,
    selection,
    runner,
  ]);

  const runningRoutine = (botId: string) =>
    routines.find((each) => each.botId === botId && each.runningAt !== null) ?? null;

  const renderChats = (bot: Bot, unfolded: boolean) => {
    const home = homes.get(bot);
    const away = awayFrom(bot);
    const selected = !away && bot.id === openBot?.id;
    const tasks = withMain(bot);
    const select = (task: Task) => {
      if (request(bot, { task })) return;
      if (task.isMain) openMain(bot);
      else openTask(bot.id, task.key);
    };
    return (
      <BotChats
        held={holdHomes}
        open={unfolded || selected}
        unfolded={unfolded}
        all={selection.showAll.has(rowKey(bot, home))}
      >
        {() => (
          <TaskRows
            bot={bot}
            home={home}
            on={saysHome(bot)}
            offline={offlineWord(home)}
            tasks={tasks}
            routines={away ? [] : routines}
            routineRuns={away ? [] : runsUnder(bot)}
            onOpenRoutineRun={onOpenRoutineRun}
            holding={holding}
            selection={selection}
            onOpenTask={select}
            onTip={taskTip}
            onTaskMenu={(task, trigger, x, y, toggle) => {
              if (!request(bot, { task, menu: { trigger, x, y } }))
                openTaskMenu(task, trigger, x, y, toggle);
            }}
            actions={
              !away
                ? taskActions
                : !away.connected
                  ? null
                  : {
                      onRename: (task) => request(bot, { task, action: "rename" }),
                      onSettle: (task) => request(bot, { task, action: "settle" }),
                    }
            }
            archived={archivedProps(bot)}
            unfolded={unfolded || !selected}
            now={now}
            onScreenKey={away ? null : onScreenKey}
            linkOf={away ? () => null : linkOf}
            quietOf={(task) => quiet.words(bot, home, task)}
            menuKey={!away && (menu?.kind === "task" || menu?.kind === "quiet") ? menu.key : null}
          />
        )}
      </BotChats>
    );
  };

  const summaryOf = (bot: Bot) => {
    const away = awayFrom(bot);
    return away
      ? summarize(away.tasksByBot[bot.id] ?? [], {}, null)
      : summarize(tasksByBot[bot.id] ?? [], selection.seen, onScreenKey, selection.unreadSeen);
  };
  /** Folded, the hidden bots say that one of them has something to read. */
  const hiddenUnread = !showHidden && combined.hidden.some((bot) => summaryOf(bot).unread);

  const renderRow = (bot: Bot, place: DragGroup | "section" | "hidden" | "search") => {
    const home = homes.get(bot);
    const away = awayFrom(bot);
    const offline = offlineWord(home);
    const tasks = (away?.tasksByBot ?? tasksByBot)[bot.id] ?? [];
    const summary = away ? summaryOf(bot) : withRoutine(summaryOf(bot), runningRoutine(bot.id));
    const selected = !away && bot.id === openBot?.id;
    const unfolded = selection.isOpen(bot.id, home);
    const group =
      !away && draggable && (place === "list" || place === "pinned") ? place : undefined;
    const on = saysHome(bot);
    const where = on === undefined ? null : homeName(on);
    const machine = on ? `, ${on}${offline ? `, ${offline.toLowerCase()}` : ""}` : "";
    const chats = `${bot.name}'s chats${machine}`;
    const quietNow = quiet.words(bot, home);
    return (
      <li
        key={rowKey(bot, home)}
        className="bot-group"
        data-away={away ? "" : undefined}
        data-drag-item={group}
        data-drag-id={group && bot.id}
      >
        <div
          className="bot-head"
          data-open={selected || undefined}
          data-menu-open={
            (!away &&
              (menu?.kind === "bot" ||
                menu?.kind === "move" ||
                (menu?.kind === "quiet" && menu.key === null)) &&
              menu.botId === bot.id) ||
            undefined
          }
        >
          {inline && (
            <button
              type="button"
              className="icon-button bot-toggle"
              data-variant="quiet"
              aria-expanded={unfolded}
              aria-label={chats}
              title={`${unfolded ? "Hide" : "Show"} ${chats}`}
              onClick={() => toggle(bot)}
            >
              <ChevronIcon />
            </button>
          )}
          {!away && botRenaming?.botId === bot.id && place !== "search" ? (
            <div className="bot bot-renaming" data-bot={bot.id}>
              <Presence bot={bot} state={summary.state} primary={bot.isDefault} />
              <InPlaceField
                value={botRenaming.seen}
                label={`Rename ${bot.name}`}
                maxLength={MAX_BOT_NAME_CHARS}
                emptyWords={NEEDS_A_NAME}
                className="bot-rename"
                testId="bot-rename"
                onSave={(name) => renameBot(bot, name)}
                onDone={() => {
                  // Focus taken while the save was out, by a task's title or any other control,
                  // stays there.
                  const at = document.activeElement;
                  const taken = at !== null && at !== document.body && !at.closest(".bot-rename");
                  setBotRenaming(null);
                  if (!taken) setFocusTask({ key: null, bot: bot.id });
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              className={pictures && place === "pinned" ? "pin" : "bot"}
              aria-haspopup={offline ? undefined : "menu"}
              data-testid="bot"
              data-bot={bot.id}
              data-row={home && rowKey(bot, home)}
              aria-disabled={offline !== false || undefined}
              data-state={summary.state ?? undefined}
              data-draggable={group ? "true" : undefined}
              onPointerDown={group ? (event) => onDragDown(event, bot.id, group) : undefined}
              aria-current={selected ? "true" : undefined}
              aria-label={
                botRowLabel(bot, tasks, summary, {
                  primary: bot.isDefault,
                  label: bot.theme,
                  loading: !away && discovery.status === "loading",
                }) +
                (quietNow === null ? "" : `, ${spokenQuiet(quietNow)}`) +
                machine
              }
              title={
                [on || pictures ? bot.name + machine : null, quietNow]
                  .filter((each) => each !== null)
                  .join(" · ") || undefined
              }
              onClick={() => resume(bot, Boolean(home))}
              onContextMenu={onContextMenu(bot)}
            >
              <Presence bot={bot} state={summary.state} primary={bot.isDefault} />
              {pictures && summary.unread && <span className="unread-dot rail-unread" />}
              {pictures && quietNow !== null && <BellOffIcon className="rail-quiet" />}
              {/* The name and a larger picture: no preview and no time (#790). The picture carries
              the state; the dot says something is unread. */}
              <span className="bot-line">
                <bdi className="bot-name">{bot.name}</bdi>
                {quietNow !== null && <BellOffIcon className="bot-quiet" />}
                {bot.theme && <span className="bot-label">{bot.theme}</span>}
                {summary.unread && <span className="unread-dot" />}
              </span>
              {where && !pictures && (
                <span className="bot-machine">
                  <bdi>{where.name}</bdi>
                  {offline && ` · ${offline}`}
                </span>
              )}
              {where?.until && !pictures && <span className="bot-until">{where.until}</span>}
            </button>
          )}
          {!offline && (
            <MoreButton
              label={`More for ${bot.name}${machine}`}
              onOpen={(trigger) => {
                const rect = trigger.getBoundingClientRect();
                showBotMenu(bot, trigger, rect.right - 232, rect.bottom, true);
              }}
            />
          )}
          {inline &&
            !offline &&
            (!!away || interactive) &&
            (startsChats(connection, bot) ? (
              <NewTaskButton
                bot={bot}
                machine={on}
                onNew={() => {
                  if (!request(bot, { action: "create" })) newTask(bot);
                }}
              />
            ) : (
              // Its space stays, so the rows line up.
              <span
                className="icon-button rail-new-task"
                data-variant="quiet"
                data-testid="new-task-space"
                style={{ visibility: "hidden" }}
                aria-hidden="true"
              />
            ))}
        </div>
        {inline && renderChats(bot, unfolded)}
      </li>
    );
  };

  /** Search, the whole width of the rail's top; a picture of a magnifier in the rail of pictures. */
  const find =
    query !== null ? (
      <div className="rail-search" role="search">
        <SearchIcon />
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKey}
          placeholder="Search bots"
          aria-label="Search bots"
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Close search"
          title="Close search (Esc)"
          onClick={() => closeSearch(true)}
        >
          <CloseIcon />
        </button>
      </div>
    ) : allBots.open ? (
      <BotFilter
        allBots={allBots}
        onFirst={(open) => {
          const first = rosterRef.current?.querySelector<HTMLElement>(
            'button[data-bot]:not([aria-disabled="true"])',
          );
          if (open) first?.click();
          else first?.focus();
        }}
      />
    ) : (
      <button
        type="button"
        ref={searchButtonRef}
        className="rail-find"
        aria-label="Search"
        aria-haspopup="dialog"
        title={`Search (${shortcutKeys("⌘K")})`}
        onClick={onOpenPalette ?? openSearch}
      >
        <SearchIcon />
        {!pictures && (
          <>
            <span aria-hidden="true">Search</span>
            <kbd aria-hidden="true">{shortcutKeys("⌘K")}</kbd>
          </>
        )}
      </button>
    );
  const foldLabel = pictures ? "Expand sidebar" : "Collapse sidebar";
  const fold = onFold && !onePane && query === null && (
    <button
      // One button in both its places: pressed, it keeps the keyboard.
      key="fold"
      type="button"
      className="icon-button rail-fold"
      data-variant="quiet"
      aria-label={foldLabel}
      title={`${foldLabel} (${shortcutKeys("⌘B")})`}
      onClick={onFold}
    >
      <PanelIcon />
    </button>
  );
  // The "+" adds a bot. While the kept view of a machine syncs it stays in its place, dimmed.
  const canAdd = Boolean(
    onNewBot || (saved && makesBots({ bots, ...(cantMakeBots && { cantMakeBots }) })),
  );
  const pinnedFirst = inline && combined.pinned.length > 0;
  const visibleBots = showHidden ? [...ordered, ...combined.hidden] : ordered;
  const anyOpen = visibleBots.some((bot) => selection.isOpen(bot.id, homes.get(bot)));
  const foldAllLabel = anyOpen ? "Fold all bots" : "Show all chats";
  const foldAll = inline && visibleBots.length > 0 && (
    <button
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label={foldAllLabel}
      title={foldAllLabel}
      onClick={() => selection.foldAll(visibleBots, anyOpen, homes)}
    >
      {anyOpen ? <CollapseIcon /> : <ExpandIcon />}
    </button>
  );
  const botsHead = query === null && (
    <li className="rail-head rail-bots-head">
      {!pictures && <h2>Bots</h2>}
      <div className="rail-head-tools">
        {!pinnedFirst && foldAll}
        {!pictures && (
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "sort"}
            aria-label={`Sort bots: ${sortLabel}${manual && !roster.synced ? ", this device only" : ""}`}
            title={`Sort bots: ${sortLabel}${manual && !roster.synced ? " (this device only)" : ""}`}
            onClick={(event) => {
              const trigger = event.currentTarget;
              setMenu((current) => (current?.kind === "sort" ? null : { kind: "sort", trigger }));
            }}
          >
            <SortIcon />
          </button>
        )}
        {canAdd && (
          <button
            type="button"
            className="icon-button rail-plus"
            data-variant="quiet"
            data-testid="plus"
            aria-haspopup="dialog"
            aria-label="Add a bot"
            title={shortcutKeys("Add a bot (⌘N)")}
            disabled={!onNewBot}
            onClick={() => {
              setTip(null);
              setMenu(null);
              onNewBot?.();
            }}
          >
            <PlusIcon />
          </button>
        )}
      </div>
    </li>
  );

  return (
    <nav
      ref={navRef}
      id={id}
      className="rail"
      aria-label="Bots"
      data-width={pictures ? "pictures" : undefined}
      inert={inert}
      onFocus={(event) => {
        const row = event.target.closest(".bot-group")?.querySelector<HTMLElement>("[data-bot]");
        heldBot.current = { bot: row?.dataset.bot, row: row?.dataset.row };
      }}
      onBlur={() => (heldBot.current = null)}
    >
      <div className="rail-top">
        {top}
        <div className="rail-find-row">
          {/* Folded, the fold button comes first and Search under it; open, Search is first. */}
          {pictures && fold}
          {find}
          {!pictures && fold}
          {pictures && interactive && openBot && startsChats(connection, openBot) && !settings && (
            <button
              type="button"
              className="icon-button rail-new-task-picture"
              data-variant="quiet"
              aria-label="New task"
              // A browser keeps ⌘T and Ctrl+T for its tabs.
              title={`New task for ${openBot.name} (${shortcutKeys(bridge.info.kind === "desktop" ? "⌘T" : "⌥T")})`}
              onClick={(event) => {
                if (event.detail > 1) return;
                newTask(openBot);
              }}
            >
              <ComposeIcon />
            </button>
          )}
        </div>
      </div>
      {aboveList}
      <OnscreenContext.Provider value={observeOnscreen}>
        <ul
          className="bot-list"
          data-testid="bot-list"
          {...preview}
          {...listHandlers}
          data-dragging={drag ? "true" : undefined}
          ref={listRef}
          onKeyDown={onListKey}
          onDoubleClick={onListDoubleClick}
          hidden={settings}
          aria-busy={discovery.status === "loading" && !hasBots ? true : undefined}
        >
          {query === null && !pictures && !allBots.open && (
            <NeedsYou
              open={needs}
              on={allowedOn(connection)}
              asked={needsAsked}
              pointing={pointing}
              dragging={drag !== null}
              onOpen={({ botId: id, taskKey: key, asking }, home) => {
                if (!home) {
                  onShowCard(key, asking.requestId);
                  return openTask(id, key);
                }
                // By id: a row held in its place still has its computer as it was drawn (#7423).
                const bot = [...homes].find(
                  ([each, at]) => at.id === home.id && each.id === id,
                )?.[0];
                const task = home.tasksByBot[id]?.find((each) => each.key === key);
                if (bot && task) request(bot, { task, card: asking.requestId });
              }}
              onLeft={() => focusBot(selection.bot?.id ?? "")}
            />
          )}
          {!pinnedFirst && botsHead}
          {!hasBots &&
            offlineHomes.length === 0 &&
            !unseen &&
            (discovery.status === "loading" ? (
              <li className="rail-empty">
                <strong>Loading bots</strong>
              </li>
            ) : (
              <li className="rail-empty">
                <strong>No bots</strong>
              </li>
            ))}
          {matches ? (
            <>
              {hasBots && matches.length === 0 && (
                <li className="rail-empty" role="status">
                  <strong>No bots match</strong>No bot's name contains "{query?.trim()}".
                </li>
              )}
              {matches.map((bot) => renderRow(bot, "search"))}
            </>
          ) : (
            (hasBots || offlineHomes.length > 0) && (
              <li className="rail-roster-view">
                <ul
                  ref={rosterRef}
                  className="rail-roster"
                  aria-label="Bot list"
                  tabIndex={-1}
                  onScroll={(event) => {
                    listScroll.current = event.currentTarget.scrollTop;
                    setTip(null);
                  }}
                >
                  {offlineRows.map((id) => {
                    const home = botHomes?.find((each) => each.id === id);
                    if (!home) return null;
                    const gone = home.connected || !!home.ended;
                    return (
                      <li
                        key={`offline:${id}`}
                        className="rail-offline"
                        inert={gone}
                        style={gone ? { visibility: "hidden" } : undefined}
                      >
                        {homeRestarts(home) ? (
                          <span role="status" className={pictures ? "visually-hidden" : undefined}>
                            {restartLine(home)}
                          </span>
                        ) : (
                          <>
                            {!pictures && (
                              <span role="status">
                                <bdi>{homeLabel(home)}</bdi> offline
                              </span>
                            )}
                            <button
                              type="button"
                              className={pictures ? "icon-button" : "button"}
                              data-size="sm"
                              disabled={gone}
                              aria-label={`Retry ${homeInside(home)}`}
                              title={`${homeLabel(home)} offline. Retry`}
                              onClick={() =>
                                void runner.run(`reconnect to ${homeInside(home)}`, () =>
                                  send({ type: "retryBotHome", homeId: home.id }),
                                )
                              }
                            >
                              {pictures ? <RefreshIcon /> : "Retry"}
                            </button>
                          </>
                        )}
                      </li>
                    );
                  })}
                  {combined.pinned.some(allBots.accepts) && (
                    <li>
                      {pinnedFirst && (
                        <div className="rail-head">
                          <h2>Pinned</h2>
                          {foldAll}
                        </div>
                      )}
                      <ul className="pinned-bots" aria-label="Pinned bots">
                        {combined.pinned
                          .filter(allBots.accepts)
                          .map((bot) => renderRow(bot, "pinned"))}
                      </ul>
                    </li>
                  )}
                  {pinnedFirst && botsHead}
                  {combined.list.filter(allBots.accepts).map((bot) => renderRow(bot, "list"))}
                  {combined.sections
                    .filter((section) => section.bots.some(allBots.accepts))
                    .map((section, index) => (
                      <li
                        key={`section:${homes.get(section.bots[0]!)?.id ?? ""}:${section.name}`}
                        className="rail-section-group"
                      >
                        <p className="rail-section" id={`section-${index}`}>
                          {section.name}
                        </p>
                        <ul className="section-list" aria-labelledby={`section-${index}`}>
                          {section.bots
                            .filter(allBots.accepts)
                            .map((bot) => renderRow(bot, "section"))}
                        </ul>
                      </li>
                    ))}
                  {hidden.length > 0 && (
                    <li className="rail-hidden">
                      {allBots.needle ? (
                        <p className="rail-section">
                          Hidden bots <span className="hidden-count">{hidden.length}</span>
                        </p>
                      ) : (
                        <button
                          type="button"
                          className="hidden-toggle"
                          aria-expanded={showHidden}
                          aria-label={
                            pictures || hiddenUnread
                              ? `Hidden bots, ${combined.hidden.length}${hiddenUnread ? ", unread" : ""}`
                              : undefined
                          }
                          title={pictures ? "Hidden bots" : undefined}
                          onClick={() => setShowHidden((open) => !open)}
                        >
                          <ChevronIcon />
                          Hidden bots
                          <span className="hidden-count">{combined.hidden.length}</span>
                          {hiddenUnread && <span className="unread-dot" />}
                        </button>
                      )}
                      {inline &&
                        !showHidden &&
                        openBot &&
                        combined.hidden.includes(openBot) &&
                        renderChats(openBot, false)}
                      {(showHidden || allBots.needle) && (
                        <ul className="hidden-list" aria-label="Hidden bots">
                          {hidden.map((bot) => renderRow(bot, "hidden"))}
                        </ul>
                      )}
                    </li>
                  )}
                  {allBots.needle && !hidden.length && !ordered.some(allBots.accepts) && (
                    <li className="rail-empty" role="status">
                      <strong>No bots match</strong>
                    </li>
                  )}
                </ul>
              </li>
            )
          )}
          {query === null &&
            !pictures &&
            (allBots.open || ordered.length >= ALL_BOTS_FROM || combined.hidden.length > 0) && (
              <AllBotsRow total={ordered.length} allBots={allBots} />
            )}
          {discovery.partial && <li className="list-note">Showing the most recent tasks only.</li>}
        </ul>
      </OnscreenContext.Provider>
      {settingsSlot && <div className="rail-settings" ref={settingsSlot} />}
      {!linkFloats && announcer}
      {runner.notice && runner.notice.still?.() !== false && (
        <RailNoticeLine notice={runner.notice} dismiss={runner.dismiss} onHold={runner.hold} />
      )}
      {linkFloats
        ? createPortal(
            <div style={LINK_FLOAT} inert={inert}>
              {announcer}
              {linkLine && (
                <div style={LINK_CARD}>
                  <div style={{ margin: "0 -12px -8px" }}>{linkLine}</div>
                </div>
              )}
            </div>,
            document.body,
          )
        : // Beside a sidebar of pictures there is one place: a notice that goes by itself is first.
          !(pictures && runner.notice) && linkLine}
      {notice}
      {!settings && apps}
      {onOpenRoutines && !settings && (
        <div className="rail-routines">
          {connection.engine === true && connection.botTeams === true && (
            <button
              type="button"
              aria-label={TEAMS_NAME}
              title={TEAMS_NAME}
              onClick={() => onOpenSettings("teams")}
            >
              <ChatsIcon />
              {!pictures && <span aria-hidden="true">{TEAMS_NAME}</span>}
            </button>
          )}
          <button
            type="button"
            aria-label="Routines"
            title="Routines"
            aria-current={routinesOpen ? "page" : undefined}
            onClick={onOpenRoutines}
          >
            <ClockIcon />
            {!pictures && <span aria-hidden="true">Routines</span>}
          </button>
        </div>
      )}
      <div className="rail-footer" data-quiet={footQuiet || undefined}>
        <button
          type="button"
          className="gateway-pill"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === "gateway"}
          aria-label={gatewayName}
          title={pictures ? gatewayName : (lastSynced ?? undefined)}
          onClick={(event) => openGatewayMenu(event.currentTarget)}
          onKeyDown={onGatewayKey}
        >
          {/* Folded, the machine is its picture, with its state's dot on it. */}
          {pictures && <MachineIcon />}
          <span className="status-dot" data-status={dot} />
          <span className="gateway-pill-text" aria-hidden="true">
            <strong>{gateway}</strong>
            {/* Named and connected: the address. Otherwise the state, which matters more. */}
            <span>
              {engineAt
                ? engineAt.state
                : connection.gatewayName && words === "Connected"
                  ? address
                  : words}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="icon-button settings-gear"
          data-variant="quiet"
          aria-label="Settings"
          title={`Settings (${shortcutKeys("⌘,")})`}
          onClick={(event) => {
            // The gear is what opened Settings, so focus returns to it as Settings closes (#3249),
            // also where a press doesn't focus the button it presses (Safari).
            event.currentTarget.focus();
            onOpenSettings();
          }}
        >
          <GearIcon />
        </button>
      </div>
      {menu?.kind === "gateway" && (
        <Menu
          label={engineAt ? "Computer and settings" : "Gateway"}
          className="gateway-menu"
          entries={gatewayEntries}
          onClose={closeMenu}
          trigger={menu.trigger}
        />
      )}
      {menu?.kind === "sort" && (
        <Menu
          label="Sort bots"
          className="rail-menu sort-menu"
          style={menuAt(menu.trigger, pictures)}
          entries={sortEntries}
          onClose={closeMenu}
          trigger={menu.trigger}
        />
      )}
      {menu?.kind === "bot" && menuBot && (
        <Menu
          key={menuBot.id}
          label={menuBot.name}
          className="rail-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
            // Room for its longest list, Move up, Move down, Duplicate… and Export… included.
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 480)),
          }}
          entries={allAbout(rowsFrom(), botEntries(menuBot))}
          inPlace="close"
          onClose={closeMenu}
          trigger={menu.trigger}
          fitWindow
        />
      )}
      {menu?.kind === "move" && bots.find((b) => b.id === menu.botId) && (
        <Menu
          label={`Move ${bots.find((b) => b.id === menu.botId)!.name} to`}
          className="rail-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 320)),
          }}
          entries={moveEntries(bots.find((b) => b.id === menu.botId)!)}
          onClose={closeMenu}
          trigger={menu.trigger}
        />
      )}
      {menu?.kind === "task" &&
        (() => {
          const bot = bots.find((b) => b.id === menu.botId);
          const task = bot && withMain(bot).find((each) => each.key === menu.key);
          if (!bot || !task) return null;
          return (
            <Menu
              key={task.key}
              label={titleIn(bot.id, task)}
              className="rail-menu task-menu"
              style={{
                left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
                top: Math.max(8, Math.min(menu.y, window.innerHeight - 300)),
              }}
              entries={allAbout(`${rowsFrom()} ${chatIs(task)}`, taskEntries(bot, task))}
              inPlace="close"
              onClose={closeMenu}
              trigger={menu.trigger}
            />
          );
        })()}
      {menu?.kind === "quiet" &&
        (() => {
          const bot = bots.find((b) => b.id === menu.botId);
          const task =
            bot && menu.key !== null
              ? withMain(bot).find((each) => each.key === menu.key)
              : undefined;
          if (!bot || (menu.key !== null && !task)) return null;
          const name = task ? titleIn(bot.id, task) : bot.name;
          const { trigger } = menu;
          return (
            <Menu
              key={`${bot.id} ${menu.key ?? ""}`}
              inPlace="close"
              label={task ? QUIET_WORDS.ofTask(name) : QUIET_WORDS.ofBot(name)}
              className="rail-menu"
              style={{
                left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
                top: Math.max(8, Math.min(menu.y, window.innerHeight - 320)),
              }}
              entries={quiet.choices(
                bot,
                {
                  name,
                  close: () => closeMenu(true),
                  ask: (spec) => {
                    setMenu(null);
                    setDialog({ ...spec, returnTo: trigger });
                  },
                },
                task,
              )}
              onClose={closeMenu}
              trigger={trigger}
              fitWindow
            />
          );
        })()}
      {menu?.kind === "archived" && (
        <Menu
          label={menu.task.title}
          className="rail-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 140)),
          }}
          entries={archivedEntries(menu.task, menu.shown)}
          onClose={closeMenu}
          trigger={menu.trigger}
        />
      )}
      {dialog && (
        <RailDialog
          key={dialog.nth}
          spec={dialog}
          onClose={() => putDialog((open) => (open?.nth === dialog.nth ? null : open))}
        />
      )}
      {/* A menu covers the row it belongs to, so its title's tooltip would only get in the way. */}
      {tip && !menu && (
        <div
          className="rail-tooltip"
          role="tooltip"
          style={{ top: tip.top, left: tip.left }}
          data-testid="rail-tooltip"
        >
          {tip.text}
        </div>
      )}
    </nav>
  );
});
