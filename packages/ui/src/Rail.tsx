import type {
  ArchivedTask,
  Bot,
  ConnectionState,
  DiscoveryState,
  Routine,
  SidebarState,
  Task,
} from "@clawtrate/core";
import {
  ACTIVE_RUN_MESSAGE,
  avatarFor,
  gatewayAddress,
  MAX_BOT_NAME_CHARS,
  MAX_GATEWAY_NAME_CHARS,
  namedInAutoLabel,
  taskLinkMarkdown,
  threadLinkMarkdown,
  THREAD_DRAG_TYPE,
  tasksUnderBot,
  visibleTasks,
} from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Avatar, type FaceState } from "./Avatar.tsx";
import { useBridge, useCommand } from "./bridge.tsx";
import { botListStamp, editStamp, screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { copyText } from "./clipboard.ts";
import { engineMachine, gatewayLabel, machineName, rowTime } from "./format.ts";
import { forgetFailure } from "./forget.ts";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  FileIcon,
  EditIcon,
  EyeIcon,
  HideIcon,
  MoreIcon,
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
import { Menu, type MenuEntry } from "./Menu.tsx";
import {
  BUBBLE_CHOICES,
  DEFAULT_THEME,
  THEME_CHOICES,
  type BubbleChoice,
  type ThemeChoice,
} from "./preferences.ts";
import {
  ArchivedGroup,
  RailDialog,
  RenameField,
  useActionRunner,
  type DialogSpec,
} from "./RailActions.tsx";
import { useNamesFirst } from "./rail-width.ts";
import { arrange, rosterScope, SORT_ORDERS, useRoster } from "./roster.ts";
import { dropIndex, edgeWords, placeWords, useRowDrag, type DragGroup } from "./row-drag.ts";
import {
  botRowLabel,
  canUnfold,
  summarize,
  taskState,
  TASK_CAP,
  TASK_CAP_ONE_PANE,
  type BotSummary,
  type RunState,
  type SelectionModel,
} from "./selection.ts";
import type { SettingsSection } from "./Settings.tsx";
import { ordinaryUpdate, updatingPresence, type UpdatingHere } from "./bots/update-words.ts";
import { InPlaceField, NEEDS_A_NAME } from "./bots/InPlace.tsx";
import {
  ARCHIVED_WORDS,
  archivedMenuItems,
  archiveNote,
  archiveWords,
  deleteQuestion,
  isActive,
  linkOffered,
  markWords,
  neighbour,
  pinWords,
  sortTasksPinnedFirst,
  stopAndArchiveQuestion,
  TASK_FAILED,
  TASK_MENU_WORDS,
  TASK_SAID,
  taskMenuItems,
} from "./task-menu.ts";
import { isUnread } from "./unread.ts";
import { footWords, loadingWord, machineView, OTHER_WORDS, useWait } from "./OtherComputer.tsx";
import { dropQuotes } from "./quotes.ts";
import { dragThread } from "./thread-links.ts";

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
 * The footer dot: the gateway's presence, never a single task's trouble. OpenClaw updating or
 * restarting as it should is `busy`: grey, with the pulse.
 */
function presenceDot(
  connection: ConnectionState,
  catchingUp: boolean,
  updating: UpdatingHere | null,
): string {
  if (updating && ordinaryUpdate(updating)) return "busy";
  // Another computer's engine being reached again needs nothing from the person: grey, as its card.
  if (
    connection.otherComputer?.current &&
    (connection.status === "reconnecting" || connection.status === "connecting")
  )
    return "busy";
  return connection.status === "connected" && catchingUp ? "connecting" : connection.status;
}

/** Re-render once a minute, so relative times stay true. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The creature's pose for a row's state: done with failures is done, a queued task idle. */
function faceFor(state: RunState | null): FaceState {
  if (state === "done-with-failures") return "done";
  if (state === null || state === "queued") return "idle";
  return state;
}

/** The 12 px mark for a state. Done with failures shows the failed mark. */
function StateMark({ state }: { state: RunState | null }) {
  if (!state) return null;
  const shape = state === "done-with-failures" ? "failed" : state;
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

function Presence({ bot, state, primary }: { bot: Bot; state: RunState | null; primary: boolean }) {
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
}

type Tip = { text: string; top: number; left: number };

/** A routine run counts as working; anything more urgent the bot's tasks show wins (automation.md section 8). */
function withRoutine(summary: BotSummary, running: Routine | null): BotSummary {
  return running && (!summary.state || summary.state === "stopped")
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
  const failed = routine.runningAt === null && routine.lastStatus === "error";
  const at = routine.runningAt ?? routine.lastRunAt!;
  return (
    <li>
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
        <time className="task-time" aria-hidden="true">
          {routine.runningAt !== null ? "now" : rowTime(at, now)}
        </time>
        <span className="task-mark" aria-hidden="true">
          {routine.runningAt !== null ? (
            <StateMark state="working" />
          ) : failed ? (
            <StateMark state="failed" />
          ) : null}
        </span>
      </button>
    </li>
  );
}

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
  queued: ", queued",
};

/** What a bot's rows can do: set only when the connection writes. */
type TaskActions = {
  renaming: string | null;
  /** The tasks whose name is being made again ("Regenerate name"). */
  naming: ReadonlySet<string>;
  onRename: (task: Task) => void;
  commitRename: (task: Task, label: string) => Promise<void>;
  endRename: (task: Task, renamed: boolean) => void;
  onNewTask: (bot: Bot) => void;
};

function TaskRows({
  bot,
  tasks,
  routineRuns,
  onOpenRoutineRun,
  selection,
  onOpenTask,
  onTip,
  onTaskMenu,
  actions,
  archived,
  cap,
  now,
  onScreenKey,
  linkOf,
}: {
  bot: Bot;
  tasks: Task[];
  routineRuns: Routine[];
  onOpenRoutineRun?: ((id: string, runAt: number | null) => void) | undefined;
  selection: SelectionModel;
  onOpenTask: (botId: string, key: string) => void;
  onTip: (tip: Tip | null) => void;
  onTaskMenu: (task: Task, trigger: HTMLElement, x: number, y: number, toggle?: boolean) => void;
  actions: TaskActions | null;
  archived: {
    gone: ReadonlyMap<string, number | null>;
    open: boolean;
    onToggle: () => void;
    onMenu: (
      task: ArchivedTask,
      trigger: HTMLElement,
      x: number,
      y: number,
      shown: ShownStamp,
    ) => void;
    shown: ShownStamp;
  };
  /** Rows shown before "Show all": fewer in one pane, so the rest of the list stays in view. */
  cap: number;
  now: number;
  /** The task whose conversation is on screen: none while Routines covers it. */
  onScreenKey: string | null;
  /** A task's link as text, carried by its row's drag onto a composer; null while it has none. */
  linkOf: (task: Task) => string | null;
}) {
  const currentKey = selection.bot?.id === bot.id ? (selection.task?.key ?? null) : null;
  const all = selection.showAll.has(bot.id);
  const rows = sortTasksPinnedFirst([
    ...tasks.map((task) => ({
      key: task.key,
      updatedAt: task.updatedAt,
      pinned: task.pinned,
      task,
    })),
    ...routineRuns.map((routine) => ({
      key: `routine:${routine.id}`,
      updatedAt: routine.runningAt ?? routine.lastRunAt,
      pinned: false,
      routine,
    })),
  ]);
  const showTip = (element: HTMLElement, text: string) => {
    const title = element.querySelector(".task-title");
    if (!title || title.scrollWidth <= title.clientWidth) return onTip(null);
    const rect = element.getBoundingClientRect();
    const fits = rect.right + 12 + 280 < window.innerWidth;
    onTip({
      text,
      top: fits ? rect.top + rect.height / 2 : rect.bottom + 18,
      left: fits ? rect.right + 8 : Math.max(8, rect.left),
    });
  };
  return (
    <ul className="task-list" aria-label={`${bot.name}'s tasks`} data-testid="task-list">
      {visibleTasks(rows, currentKey, all, cap).map((row) => {
        if ("routine" in row)
          return (
            <RoutineRow
              key={row.key}
              routine={row.routine}
              now={now}
              onOpen={(id, at) => onOpenRoutineRun?.(id, at)}
            />
          );
        const { task } = row;
        const current = task.key === currentKey;
        const unread =
          (task.key !== onScreenKey || selection.keptUnread.has(task.key)) &&
          isUnread(task, selection.unreadSeen);
        const state = taskState(task, selection.seen, selection.task?.key ?? null);
        const spoken =
          task.title +
          (task.pinned ? ", pinned" : "") +
          (state ? SPOKEN[state] : unread ? ", unread" : "");
        if (actions?.renaming === task.key) {
          return (
            <li key={task.key}>
              <RenameField
                task={task}
                onCommit={(label) => actions.commitRename(task, label)}
                onDone={(renamed) => actions.endRename(task, renamed)}
              />
            </li>
          );
        }
        return (
          <li key={task.key}>
            <button
              type="button"
              className="task"
              aria-haspopup="menu"
              data-testid="task"
              data-key={task.key}
              data-pinned={task.pinned || undefined}
              data-status={task.status}
              data-state={state ?? undefined}
              data-unread={unread}
              data-naming={actions?.naming.has(task.key) || undefined}
              aria-busy={actions?.naming.has(task.key) || undefined}
              aria-current={current ? "true" : undefined}
              aria-label={spoken}
              aria-description={
                task.updatedAt === null
                  ? undefined
                  : `Last activity ${task.status === "running" ? "now" : rowTime(task.updatedAt, now)}`
              }
              onClick={() => onOpenTask(bot.id, task.key)}
              onDoubleClick={actions ? () => actions.onRename(task) : undefined}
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
              onMouseEnter={(event) => showTip(event.currentTarget, task.title)}
              onMouseLeave={() => onTip(null)}
              onFocus={(event) => showTip(event.currentTarget, task.title)}
              onBlur={() => onTip(null)}
            >
              {task.pinned && <PinIcon className="task-pin" />}
              <span className="task-title">{task.title}</span>
              {task.updatedAt !== null && (
                <time className="task-time" aria-hidden="true">
                  {task.status === "running" ? "now" : rowTime(task.updatedAt, now)}
                </time>
              )}
              {/* One slot for at most one mark, kept even when empty so times line up. */}
              <span className="task-mark" aria-hidden="true">
                {state ? (
                  <StateMark state={state} />
                ) : unread ? (
                  <span className="unread-dot" />
                ) : null}
              </span>
            </button>
            <MoreButton
              label={`More for ${task.title}`}
              onOpen={(trigger) => {
                const rect = trigger.getBoundingClientRect();
                onTip(null);
                onTaskMenu(task, trigger, rect.right - 232, rect.bottom, true);
              }}
            />
          </li>
        );
      })}
      {rows.length > cap && (
        <li>
          <button
            type="button"
            className="task task-more show-all"
            aria-expanded={all}
            onClick={() => selection.toggleShowAll(bot.id)}
          >
            <ChevronIcon />
            <span className="task-title">{all ? "Show fewer" : `Show all ${rows.length}`}</span>
          </button>
        </li>
      )}
      {actions && (
        <li>
          <button
            type="button"
            className="task task-more task-new"
            data-testid="new-task-row"
            // One gesture, one task: a double-click's second click and a held key's repeats
            // belong to the same activation, whenever the first create was answered.
            onClick={(event) => {
              if (event.detail > 1) return;
              actions.onNewTask(bot);
            }}
            onKeyDown={(event) => {
              if (event.repeat && (event.key === "Enter" || event.key === " "))
                event.preventDefault();
            }}
            // Nor does its second press take focus back from the new task's composer.
            onMouseDown={(event) => {
              if (event.detail > 1) event.preventDefault();
            }}
          >
            <PlusIcon />
            <span className="task-title">New task</span>
          </button>
        </li>
      )}
      {actions && (
        <ArchivedGroup
          bot={bot}
          tasks={tasks}
          gone={archived.gone}
          open={archived.open}
          onToggle={archived.onToggle}
          onMenu={archived.onMenu}
          shown={archived.shown}
          now={now}
        />
      )}
    </ul>
  );
}

type MenuState =
  | { kind: "gateway"; trigger: HTMLElement }
  | { kind: "plus"; trigger: HTMLElement }
  | { kind: "sort"; trigger: HTMLElement }
  | { kind: "plus"; trigger: HTMLElement }
  | { kind: "bot"; botId: string; trigger: HTMLElement; x: number; y: number }
  /** "Move to": the sections a bot can go to, in place of its menu. */
  | { kind: "move"; botId: string; trigger: HTMLElement; x: number; y: number }
  | { kind: "task"; botId: string; key: string; trigger: HTMLElement; x: number; y: number }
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

export function Rail({
  id,
  pictures = false,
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
  theme,
  onTheme,
  bubbles,
  onBubbles,
  top,
  notice,
  unseen = false,
  onOpenSettings,
  settingsKeys = "⌘,",
  onNewBot,
  onDuplicateBot = null,
  duplicateReason = () => null,
  importReason = null,
  onExportBot = null,
  onImportBot = null,
  inert,
  interactive = false,
  sidebar,
  newTaskHint = "⌘T",
  routines = [],
  showRoutineRuns = false,
  routinesOpen = false,
  onOpenRoutines,
  onOpenRoutineRun,
  onOpenPalette,
  paletteKeys = "⌘K",
  updating = null,
  settingsSlot = null,
  onCloseSettings,
}: {
  id?: string;
  /**
   * The rail of pictures only (#792): each bot is its picture, named by its tooltip and its
   * accessible name; no task is listed under a bot, and the buttons stack at the bottom.
   */
  pictures?: boolean;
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
  /** One pane at a time: a bot with several tasks unfolds in place instead of opening. */
  onePane: boolean;
  /** A task, or a bot with one task or none, was opened. */
  onOpen: (options?: { composer?: boolean }) => void;
  /** One pane: show the list, for a search started from a conversation. */
  onShowList: () => void;
  theme: ThemeChoice;
  onTheme: (choice: ThemeChoice) => void;
  bubbles: BubbleChoice;
  onBubbles: (choice: BubbleChoice) => void;
  /** The one-pane layout's brand and update button, at the start of the top band (titlebar.md). */
  top?: ReactNode;
  /** A quiet line above the gateway row: the devices asking to use this gateway (setup-effortless.md §5). */
  notice?: ReactNode;
  /** The bots are there but this app can't see them (another computer out of reach): no empty line. */
  unseen?: boolean;
  onOpenSettings: (section?: SettingsSection) => void;
  /** Settings' keys as this platform names them, for the gear's tooltip. */
  settingsKeys?: string;
  /**
   * "New bot" in the "+" menu (visual-language.md section 7, bots.md section
   * 3); absent, with the "+" itself, when the connection may not write.
   */
  onNewBot: (() => void) | null;
  /** "Duplicate…" in a bot's menu (bots.md section 24); absent where the host offers no copy. */
  onDuplicateBot?: ((bot: Bot) => void) | null;
  /** Why Duplicate… isn't offered on this connection, for a bot of this name; null when it is. */
  duplicateReason?: (name: string) => string | null;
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
  /** The New task shortcut as this host takes it: ⌘T in the desktop app, ⌥T in a browser. */
  newTaskHint?: string;
  /** The gateway's routines: a bot works while one of its routines runs (F-024), and each run shows under it (F-193). */
  routines?: Routine[];
  /** List every routine's latest run under its bot, not only a failed one: with "Show sessions from other tools" on (F-563). */
  showRoutineRuns?: boolean;
  routinesOpen?: boolean;
  onOpenRoutines?: () => void;
  /** Open a routine's run that started at `runAt`, or the routine itself (`null`) while it runs. */
  onOpenRoutineRun?: (id: string, runAt: number | null) => void;
  /** The round search button opens the search palette (search.md §3). */
  onOpenPalette?: () => void;
  /** The palette's keys as this platform names them, for the tooltip. */
  paletteKeys?: string;
  /** OpenClaw updating on the gateway, as the update engine knows it: the footer says so. */
  updating?: UpdatingHere | null;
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
  const now = useMinuteClock();
  /**
   * A bot's routine runs listed under it: every recent one with "Show sessions from other tools"
   * on, and otherwise only one whose latest run failed, which the person needs to know about and
   * which leads to its routine (F-563).
   */
  const runsUnder = (bot: Bot) =>
    recentRoutineRuns(bot, routines, now).filter(
      (each) => showRoutineRuns || (each.runningAt === null && each.lastStatus === "error"),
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
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  // The list's scroll, kept while Settings stands in its place: hidden, it would lose it.
  const listScroll = useRef(0);
  const settings = settingsSlot !== null;
  useLayoutEffect(() => {
    if (!settings && listRef.current) listRef.current.scrollTop = listScroll.current;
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
  const loading =
    footWords(connection, wait.stage) ??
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
        computer: (connection.computer ?? "this computer").replace(/^this /, "This "),
        state:
          loading ??
          (connection.status === "connected"
            ? "Running"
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
  const dot = saved ? "busy" : presenceDot(connection, catchingUp, updating);
  const onScreenKey = routinesOpen ? null : (selection.task?.key ?? null);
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
  const needle = query?.trim().toLowerCase() ?? "";

  const arranged = useMemo(
    () => arrange(bots, tasksByBot, roster.prefs),
    [bots, tasksByBot, roster.prefs],
  );
  const pinnedIds = arranged.pinned.map((bot) => bot.id);
  const matches = useMemo(
    () =>
      needle
        ? [
            ...arranged.pinned,
            ...arranged.list,
            ...arranged.sections.flatMap((section) => section.bots),
            ...arranged.hidden,
          ].filter((bot) => bot.name.toLowerCase().includes(needle))
        : null,
    [arranged, needle],
  );
  /** The bots in the order the rail shows them, for the shortcuts. Hidden bots are not in it. */
  const ordered = useMemo(
    () =>
      matches ?? [
        ...arranged.pinned,
        ...arranged.list,
        ...arranged.sections.flatMap((section) => section.bots),
      ],
    [matches, arranged],
  );
  const pinHasRoutines = (botId: string) =>
    arranged.pinned.some((bot) => bot.id === botId && runsUnder(bot).length > 0);
  const botHasArchived = (botId: string) =>
    Boolean(interactive && (bots.find((bot) => bot.id === botId)?.archivedTasks ?? 0) > 0);
  const hasExtraRows = (botId: string, pinned = false) =>
    botHasArchived(botId) || (pinned && pinHasRoutines(botId));
  const owner =
    matches || pictures
      ? undefined
      : arranged.pinned.find((bot) => selection.isOpen(bot.id, hasExtraRows(bot.id, true)));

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
  // The New menu closes when focus goes somewhere else without Tab or Escape (⌘I to the message
  // field): focus stays where it went.
  const plusTrigger = menu?.kind === "plus" ? menu.trigger : null;
  useEffect(() => {
    if (!plusTrigger) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Element;
      if (plusTrigger.contains(target) || target.closest?.(".plus-menu")) return;
      setMenu((current) => (current?.kind === "plus" ? null : current));
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => document.removeEventListener("focusin", onFocusIn, true);
  }, [plusTrigger]);

  const openTask = (botId: string, key: string) => {
    selection.selectTask(botId, key);
    onOpen();
  };

  // Task actions ---------------------------------------------------------------

  const runner = useActionRunner(setAnnouncement);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  if (dialog?.botId && !bots.some((each) => each.id === dialog.botId)) setDialog(null);
  const menuBotId =
    menu && (menu.kind === "bot" || menu.kind === "move" || menu.kind === "task")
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
  const mayRename = interactive && connection.status === "connected" && connection.canAdmin;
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
  /** Where focus goes once the rail has rendered after an action: a task's row, or the composer. */
  const [focusTask, setFocusTask] = useState<{
    key: string | null;
    bot: string;
    composer?: boolean;
  } | null>(null);

  const toggleArchived = (botId: string) =>
    setArchivedOpen((current) => {
      const next = new Set(current);
      if (!next.delete(botId)) next.add(botId);
      return next;
    });

  /** New task (F-054): an empty task under the bot, selected, with focus in its composer. */
  const newTask = (bot: Bot) => {
    setMenu(null);
    // One create per activation: a second press while one is on its way does nothing.
    if (creating.has(bot.id)) return;
    creating.add(bot.id);
    void runner.run(`start a task for ${bot.name}`, async () => {
      let key: string;
      try {
        ({ key } = await bridge.invoke({ type: "newTask", botId: bot.id, label: null }));
      } finally {
        creating.delete(bot.id);
      }
      selection.selectTask(bot.id, key);
      selection.unfold(bot.id);
      setFocusTask({ key, bot: bot.id, composer: true });
      onOpen({ composer: true });
      setAnnouncement(`Started a new task for ${bot.name}.`);
    });
  };

  /** After a task left the list: F-424's Main when it was the last, then focus where it was. */
  const afterRemoval = async (bot: Bot, task: Task, remaining: Task[], next: string | null) => {
    if (remaining.length === 0) {
      const { key } = await bridge.invoke({ type: "newMainTask", botId: bot.id });
      selection.selectTask(bot.id, key);
      setFocusTask({ key: null, bot: bot.id });
      return;
    }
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
    taskLinkMarkdown({ key: task.key, title: "" }, listedOn().gatewayId);
  /**
   * A task's link with its title, as the client builds it: on the gateway its row was read from,
   * and nothing copied for a title that carries a credential the client holds.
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
          result === "copied" ? `Copied the link to ${task.title}.` : "Couldn't copy the link.",
        ),
      );
  };

  const archive = (bot: Bot, task: Task, trigger: HTMLElement | null) => {
    const tasks = tasksByBot[bot.id] ?? [];
    const remaining = tasks.filter((other) => other.key !== task.key);
    // The row focus moves to: a task listed under the bot, never its main conversation, which has
    // no row (the bot's own row takes focus then).
    const next = neighbour(tasksUnderBot(tasks), task.key);
    // Where the row was listed: a restored copy has the same keys, so the host sends it nowhere else.
    const shown = listedOn();
    const act = async (stop: boolean) => {
      const { stoppedRun } = await bridge.invoke({
        type: "archiveTask",
        key: task.key,
        stop,
        stamp: await screenStamp(bridge, shown),
      });
      setAnnouncement(TASK_SAID.archived(task.title));
      // The gateway's archive ends anything running in the task: a run that had just started,
      // seen to end as stopped on its own end event, is said here, with the way back.
      if (stoppedRun)
        runner.tell({
          tone: "info",
          text: TASK_SAID.stoppedByArchive,
          action: {
            label: TASK_MENU_WORDS.restore,
            onSelect: () => restore({ key: task.key, title: task.title, botId: bot.id }),
          },
        });
      await afterRemoval(bot, task, remaining, next);
    };
    const question = stopAndArchiveQuestion(task.title, bot.name);
    const askStop = () =>
      setDialog({
        botId: bot.id,
        title: question.title,
        body: question.body.map((line) => <p key={line}>{line}</p>),
        confirm: { label: question.confirm },
        onConfirm: () => act(true),
        returnTo: trigger,
      });
    if (isActive(task)) {
      askStop();
      return;
    }
    // The task may have started working since its row was drawn: the engine sends nothing then,
    // and the person gets the same question as for a task that was already working.
    void runner.run(TASK_FAILED.archive(task.title), async () => {
      try {
        await act(false);
      } catch (failure) {
        if (failure instanceof Error && failure.message.includes(ACTIVE_RUN_MESSAGE)) askStop();
        else throw failure;
      }
    });
  };

  const remove = (
    bot: Bot,
    task: { key: string; title: string; status?: Task["status"]; archivedAt?: number | null },
    trigger: HTMLElement | null,
    listed: boolean,
    // Where the row was read; a menu that holds its task passes the stamp it opened with.
    shown: ShownStamp = listedOn(),
  ) => {
    const tasks = tasksByBot[bot.id] ?? [];
    const remaining = tasks.filter((other) => other.key !== task.key);
    // The row focus moves to: a task listed under the bot, never its main conversation, which has
    // no row (the bot's own row takes focus then).
    const next = neighbour(tasksUnderBot(tasks), task.key);
    const question = deleteQuestion(
      task.title,
      bot.name,
      task.status !== undefined && isActive({ status: task.status }),
      engineMachine(connection),
    );
    setDialog({
      botId: bot.id,
      title: question.title,
      body: question.body.map((line) => <p key={line}>{line}</p>),
      confirm: { label: question.confirm, tone: "danger" },
      onConfirm: async () => {
        await bridge.invoke({
          type: "deleteTask",
          key: task.key,
          stamp: await screenStamp(bridge, shown),
        });
        // Its passages quoted with "Ask about this" go with it.
        dropQuotes(shown.gatewayId, task.key);
        setAnnouncement(TASK_SAID.deleted(task.title));
        if (listed) await afterRemoval(bot, task as Task, remaining, next);
        else {
          goneFromArchive(task);
          setFocusTask({ key: null, bot: bot.id });
        }
      },
      returnTo: trigger,
    });
  };

  const restore = (
    task: Pick<ArchivedTask, "key" | "title" | "botId"> & { archivedAt?: number | null },
  ) => {
    void runner.run(TASK_FAILED.restore(task.title), async () => {
      await bridge.invoke({ type: "restoreTask", key: task.key });
      goneFromArchive(task);
      setAnnouncement(TASK_SAID.restored(task.title));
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
        commitRename: async (task, label) => {
          await bridge.invoke({
            type: "renameTask",
            key: task.key,
            label,
            stamp: await screenStamp(bridge, renaming?.shown ?? listedOn()),
          });
          setAnnouncement(TASK_SAID.renamed(label));
        },
        endRename: (task) => {
          setRenaming(null);
          setFocusTask({ key: task.key, bot: task.botId });
        },
        onNewTask: newTask,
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
    gone: archivedGone,
    open: archivedOpen.has(bot.id),
    onToggle: () => toggleArchived(bot.id),
    onMenu: openArchivedMenu,
    shown: shownStamp(connection),
  });

  // A bot's row opens its main conversation, also from one of its own tasks
  // (docs/design/bot-opens-main.md). Its fold, and Right and Left, show and hide its tasks.
  const clickBot = (bot: Bot) => {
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

  // A pinned tile, the same. The grid has one task block, with one owner at a time: the bot opened.
  const clickPin = (bot: Bot) => {
    selection.selectBot(bot.id);
    selection.release(pinnedIds.filter((id) => id !== bot.id));
    onOpen();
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
      list?.querySelector<HTMLElement>(`:is(.bot, .pin)[data-bot="${CSS.escape(id)}"]`) ??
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

  // After an action: the composer of a new task once it is selected, or the row a task
  // left, or the restored or renamed task's row, once it has rendered. Each target is
  // used once.
  const focusedFor = useRef<object | null>(null);
  const selectedKey = selection.task?.key ?? null;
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
          `.task[data-key="${CSS.escape(focusTask.key)}"]`,
        )
      : null;
    if (focusTask.key && !row) return;
    focusedFor.current = focusTask;
    if (row) row.focus();
    else focusBot(focusTask.bot);
  }, [focusTask, selectedKey, tasksByBot, archivedOpen]);

  // Shortcuts that work anywhere in the shell: ⌘⇧F searches bots, ⌘1 to ⌘9
  // open a bot, Alt+Up and Alt+Down or Control+Tab and Control+Shift+Tab
  // move to the previous or next bot. The drawer, while open, keeps them out.
  useEffect(() => {
    const open = (bot: Bot) => {
      // Routines covers the conversation: the selected bot's is not on screen yet.
      if (bot.id === selection.bot?.id && selection.task?.isMain === true && !routinesOpen) return;
      const inList = listRef.current?.contains(document.activeElement) ?? false;
      selection.selectBot(bot.id);
      onOpen();
      if (inList) focusAfter.current = "selected";
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (inert) return;
      const command = event.metaKey || event.ctrlKey;
      const typing = (event.target as HTMLElement | null)?.closest?.("input, textarea") != null;
      if (command && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openSearch();
        return;
      }
      // New task for the open bot: ⌘T in the desktop app, ⌥T in a browser (which keeps ⌘T).
      if (
        event.code === "KeyT" &&
        !event.repeat &&
        !event.shiftKey &&
        ((command && !event.altKey) || (event.altKey && !command)) &&
        interactive &&
        selection.bot
      ) {
        event.preventDefault();
        newTask(selection.bot);
        return;
      }
      let target: Bot | undefined;
      if (command && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key)) {
        target = ordered[Number(event.key) - 1];
      } else {
        const arrow = event.altKey && !event.shiftKey && !command && !typing;
        const step =
          arrow && event.key === "ArrowDown"
            ? 1
            : arrow && event.key === "ArrowUp"
              ? -1
              : event.ctrlKey && event.key === "Tab"
                ? event.shiftKey
                  ? -1
                  : 1
                : 0;
        if (step === 0) return;
        const index = ordered.findIndex((bot) => bot.id === selection.bot?.id);
        target = ordered[Math.max(0, Math.min(ordered.length - 1, index + step))];
      }
      if (!target) return;
      event.preventDefault();
      open(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- newTask reads the latest render's state
  }, [inert, openSearch, onOpen, selection, ordered, interactive, routinesOpen]);

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearch(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      listRef.current?.querySelector<HTMLElement>(".bot")?.focus();
    } else if (event.key === "Enter") {
      const first = matches?.[0];
      if (!first) return;
      event.preventDefault();
      closeSearch(false);
      selection.selectBot(first.id);
      onOpen();
      focusAfter.current = "selected";
    }
  };

  /**
   * Move a bot to a place in its group, the pinned bots or the list, as shown (F-624). Moved in the
   * list from another sort, the list is in the person's own order from then on, starting from the
   * order shown. Said to a screen reader: the bot's new place, or that it is already at the end.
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
    if (restart) roster.setSort("manual");
    // One bot's move: every other bot keeps the place the arrangement holds, so another
    // device's moves made meanwhile survive.
    void runner.run(`move ${name}`, () =>
      roster.move(id, before, shown, {
        pinned: group === "pinned",
        restart,
        known: [...knownBotIds],
      }),
    );
  };
  /** The group a bot can be moved in, with its place there, or null: in a section, hidden or searched. */
  const groupOf = (id: string): { group: DragGroup; index: number; count: number } | null => {
    if (matches || !roster.editable) return null;
    const pinned = arranged.pinned.findIndex((bot) => bot.id === id);
    if (pinned !== -1) return { group: "pinned", index: pinned, count: arranged.pinned.length };
    const listed = arranged.list.findIndex((bot) => bot.id === id);
    return listed === -1 ? null : { group: "list", index: listed, count: arranged.list.length };
  };
  const { drag, onPointerDown: onDragDown } = useRowDrag({
    enabled: !matches && roster.editable,
    root: listRef,
    axis: (group) => (group === "pinned" && !pictures ? "x" : "y"),
    onStart: () => {
      setTip(null);
      setMenu(null);
    },
    onDrop: (id, group, over, before) => {
      const shown = (group === "pinned" ? arranged.pinned : arranged.list).map((bot) => bot.id);
      moveBot(id, group, dropIndex(shown, id, over, before));
    },
  });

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
  // the ends, Right unfolds a bot, Left folds it or goes from a task to its bot.
  // Alt+Shift+Up and Down move the focused bot in its group, as Move up and Move down do.
  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(
      ".pin, .bot, .task, .hidden-toggle",
    );
    if (!row || !listRef.current) return;
    const rows = [
      ...listRef.current.querySelectorAll<HTMLElement>(".pin, .bot, .task, .hidden-toggle"),
    ];
    const index = rows.indexOf(row);
    const botId = row.dataset.bot ?? null;
    const isPin = row.classList.contains("pin");
    const isBot = isPin || row.classList.contains("bot");
    const extraRows = botId !== null && hasExtraRows(botId, isPin);
    if (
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
      event.key === "ArrowRight" &&
      !pictures &&
      isBot &&
      botId &&
      !selection.isOpen(botId, extraRows)
    ) {
      event.preventDefault();
      if (isPin) selection.unfoldOnly(botId, pinnedIds, extraRows);
      else selection.toggleFold(botId, extraRows);
    } else if (event.key === "ArrowLeft" && !pictures) {
      event.preventDefault();
      if (!isBot) {
        const block = row.closest(".pin-tasks");
        if (block && owner) {
          listRef.current
            .querySelector<HTMLElement>(`.pin[data-bot="${CSS.escape(owner.id)}"]`)
            ?.focus();
        } else {
          row.closest(".bot-group")?.querySelector<HTMLElement>(":scope > .bot")?.focus();
        }
      } else if (botId && selection.isOpen(botId, extraRows))
        selection.toggleFold(botId, extraRows);
    } else if (
      isBot &&
      botId &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      openBotMenu(botId, row, rect.left + 40, rect.bottom - 6);
    } else if (
      row.dataset.key &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      if (row.classList.contains("archived-task")) {
        row.click();
        return;
      }
      const task = Object.values(tasksByBot)
        .flat()
        .find((each) => each.key === row.dataset.key);
      if (task) openTaskMenu(task, row, rect.left + 40, rect.bottom - 6);
    } else if (
      event.key === "F2" &&
      taskActions &&
      row.dataset.key &&
      !row.classList.contains("archived-task")
    ) {
      event.preventDefault();
      setTip(null);
      setRenaming({ key: row.dataset.key, shown: listedOn() });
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
                  requestAnimationFrame(() => trigger?.focus());
                },
                returnTo: trigger,
              });
            },
          } satisfies MenuEntry,
        ]
      : []),
    { kind: "rule" },
    { kind: "label", text: "Theme" },
    ...THEME_CHOICES.map(([choice, label]): MenuEntry => ({
      kind: "radio",
      label,
      checked: theme === choice,
      ...(choice === DEFAULT_THEME ? { note: "The default" } : {}),
      onSelect: () => {
        onTheme(choice);
        closeMenu(true);
      },
    })),
    { kind: "rule" },
    { kind: "label", text: "Your messages" },
    ...BUBBLE_CHOICES.map(([choice, label]): MenuEntry => ({
      kind: "radio",
      label,
      checked: bubbles === choice,
      onSelect: () => {
        onBubbles(choice);
        closeMenu(true);
      },
    })),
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
  const botEntries = (bot: Bot): MenuEntry[] => {
    const tasks = tasksByBot[bot.id] ?? [];
    const hidden = roster.prefs.hidden.includes(bot.id);
    const pinned = pinnedIds.includes(bot.id);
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
    const extraRows = hasExtraRows(bot.id, pinned);
    return tidy([
      ...(interactive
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
      ...(canUnfold(tasks, extraRows) && !hidden && !pictures
        ? [
            {
              kind: "item" as const,
              label: selection.isOpen(bot.id, extraRows) ? "Hide tasks" : "Show tasks",
              icon: <ChevronIcon />,
              onSelect: after(() =>
                pinned && !selection.isOpen(bot.id, extraRows)
                  ? selection.unfoldOnly(bot.id, pinnedIds, extraRows)
                  : selection.toggleFold(bot.id, extraRows),
              ),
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
                if (pinned) selection.release([bot.id]);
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
      ...(interactive && tasks.length > 0
        ? [
            unreadTasks.length > 0
              ? {
                  kind: "item" as const,
                  label: "Mark as read",
                  icon: <UnreadIcon />,
                  onSelect: after(() => unreadTasks.forEach((each) => mark(each, false))),
                }
              : {
                  kind: "item" as const,
                  label: "Mark as unread",
                  icon: <UnreadIcon />,
                  onSelect: after(() =>
                    mark(
                      tasks.reduce((a, b) => ((b.updatedAt ?? 0) > (a.updatedAt ?? 0) ? b : a)),
                      true,
                    ),
                  ),
                },
          ]
        : []),
      ...(interactive && only
        ? [
            {
              kind: "item" as const,
              label: "Rename task…",
              icon: <EditIcon />,
              onSelect: () => {
                const trigger = menu?.trigger ?? null;
                setMenu(null);
                setDialog({
                  botId: bot.id,
                  title: `Rename “${only.title}”`,
                  body: <p>The new name shows in the list and at the top of the conversation.</p>,
                  confirm: { label: "Rename" },
                  field: { label: "Name", placeholder: only.title, maxLength: 512 },
                  onConfirm: async (label) => {
                    await bridge.invoke({
                      type: "renameTask",
                      key: only.key,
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
              icon: <CopyIcon />,
              onSelect: after(() => copyLink(task)),
            },
          ]
        : []),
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
                selection.release([bot.id]);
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
              // Shown, and not offered, with why, on a connection that can't make the copy.
              ...(duplicateReason(bot.name)
                ? { disabled: true, note: duplicateReason(bot.name)! }
                : {}),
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
      ...(interactive && only && !only.isMain
        ? [
            { kind: "rule" as const },
            {
              kind: "item" as const,
              label: "Archive task",
              note: "Ends anything running in this task.",
              icon: <ArchiveIcon />,
              onSelect: () => {
                const trigger = menu?.trigger ?? null;
                setMenu(null);
                archive(bot, only, trigger);
              },
            },
            {
              kind: "item" as const,
              label: "Delete task…",
              icon: <TrashIcon />,
              tone: "danger" as const,
              onSelect: () => {
                const trigger = menu?.trigger ?? null;
                setMenu(null);
                remove(bot, only, trigger, true);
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

  /** A task's menu: on its row, by right-click, Shift+F10 or the Menu key. */
  const taskEntries = (bot: Bot, task: Task): MenuEntry[] => {
    const unread =
      isUnread(task, selection.unreadSeen) &&
      (task.key !== onScreenKey || selection.keptUnread.has(task.key));
    const trigger = menu?.trigger ?? null;
    const close = () => setMenu(null);
    const items = taskMenuItems(task, interactive);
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
                close();
                const pinned = !task.pinned;
                void runner.run(TASK_FAILED.pin(pinned), async () => {
                  await bridge.invoke({
                    type: "pinTask",
                    key: task.key,
                    pinned,
                    stamp: await screenStamp(bridge, listedOn()),
                  });
                  setAnnouncement(
                    pinned ? TASK_SAID.pinned(task.title) : TASK_SAID.unpinned(task.title),
                  );
                  setFocusTask({ key: task.key, bot: bot.id });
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
      {
        kind: "item",
        label: TASK_MENU_WORDS.copyLink,
        icon: <CopyIcon />,
        onSelect: () => {
          closeMenu(true);
          copyLink(task);
        },
      },
      // The gateway never archives or deletes a bot's main session: neither is offered for it.
      ...(items.includes("archive")
        ? [
            { kind: "rule" as const },
            {
              kind: "item" as const,
              label: archiveWords(task),
              ...(archiveNote(task) === null ? {} : { note: archiveNote(task)! }),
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
                remove(bot, task, trigger, true);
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
    if (archivedMenuItems(interactive).length === 0 || !bot)
      return [{ kind: "head", title: task.title, lines: [ARCHIVED_WORDS.group] }];
    return [
      {
        kind: "item",
        label: TASK_MENU_WORDS.restore,
        icon: <RestoreIcon />,
        onSelect: () => {
          setMenu(null);
          restore(task);
        },
      },
      { kind: "rule" },
      {
        kind: "item",
        label: TASK_MENU_WORDS.delete,
        icon: <TrashIcon />,
        tone: "danger",
        onSelect: () => {
          setMenu(null);
          remove(bot, task, trigger, false, shown);
        },
      },
    ];
  };

  /** The "+" menu's New task for the open bot; New bot follows it in the same menu. */
  const plusEntries = (bot: Bot): MenuEntry[] => [
    {
      kind: "item",
      label: `New task for ${bot.name}`,
      icon: <PlusIcon />,
      hint: newTaskHint,
      onSelect: () => newTask(bot),
    },
  ];

  const gatewayName = engineAt
    ? // The state as it reads in a sentence: its first word, never a machine's name, lowercased.
      `${gateway}, ${engineAt.state.replace("…", "").replace(/^\S/, (first) => first.toLowerCase())}.${lastSynced ? ` ${lastSynced}.` : ""}`
    : `${gateway}, ${words.replace("…", "").toLowerCase()}. Open the gateway menu.`;

  const onContextMenu = (bot: Bot) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    openBotMenu(bot.id, event.currentTarget, event.clientX, event.clientY);
  };

  const draggable = !matches && roster.editable;
  /** Where a dragged bot will land: the line before or after this row (F-624). */
  const dropAt = (bot: Bot) =>
    drag && drag.over === bot.id && drag.id !== bot.id
      ? drag.before
        ? "before"
        : "after"
      : undefined;

  const runningRoutine = (botId: string) =>
    routines.find((each) => each.botId === botId && each.runningAt !== null) ?? null;

  const renderRow = (bot: Bot, place: "list" | "section" | "hidden" | "search") => {
    const tasks = tasksByBot[bot.id] ?? [];
    const running = runningRoutine(bot.id);
    const summary = withRoutine(
      summarize(tasks, selection.seen, onScreenKey, selection.unreadSeen),
      running,
    );
    const hasArchived = botHasArchived(bot.id);
    const open = place !== "search" && !pictures && selection.isOpen(bot.id, hasArchived);
    // The row says what all of the bot's conversations say; the rows under it list all but its
    // main conversation, which the row itself opens (docs/design/bot-opens-main.md).
    const listed = tasksUnderBot(tasks);
    const several = (listed.length > 0 || hasArchived) && !pictures;
    const routineRuns = place !== "search" && !pictures && (open || !several) ? runsUnder(bot) : [];
    const showTasks =
      open || (place !== "search" && !pictures && interactive && archivedOpen.has(bot.id));
    const selected = bot.id === selection.bot?.id;
    return (
      <li
        key={bot.id}
        className="bot-group"
        data-open={open || undefined}
        data-drop={place === "list" ? dropAt(bot) : undefined}
        data-drag-item={draggable && place === "list" ? "list" : undefined}
        data-drag-id={draggable && place === "list" ? bot.id : undefined}
      >
        {botRenaming?.botId === bot.id && place !== "search" ? (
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
            className="bot"
            aria-haspopup="menu"
            data-testid="bot"
            data-bot={bot.id}
            data-state={summary.state ?? undefined}
            data-draggable={draggable && place === "list" ? "true" : undefined}
            onPointerDown={
              draggable && place === "list"
                ? (event) => onDragDown(event, bot.id, "list")
                : undefined
            }
            aria-current={
              selected && (selection.task?.isMain === true || !open) ? "true" : undefined
            }
            aria-expanded={several && place !== "search" ? open : undefined}
            aria-label={botRowLabel(bot, tasks, summary, {
              primary: bot.isDefault,
              label: bot.theme,
              loading: discovery.status === "loading",
            })}
            title={pictures ? bot.name : undefined}
            onClick={() => clickBot(bot)}
            onContextMenu={onContextMenu(bot)}
          >
            <Presence bot={bot} state={summary.state} primary={bot.isDefault} />
            {pictures && summary.unread && <span className="unread-dot rail-unread" />}
            {/* The name and a larger picture: no preview and no time (#790). The picture carries
              the state; the dot says something is unread. */}
            <span className="bot-line">
              <bdi className="bot-name">{bot.name}</bdi>
              {bot.theme && <span className="bot-label">{bot.theme}</span>}
              {summary.unread && <span className="unread-dot" />}
            </span>
          </button>
        )}
        {several && place !== "search" && (
          <button
            type="button"
            className="icon-button bot-toggle"
            tabIndex={-1}
            aria-label={`${open ? "Hide" : "Show"} ${bot.name}'s tasks`}
            onClick={() => selection.toggleFold(bot.id, hasArchived)}
          >
            <ChevronIcon />
          </button>
        )}
        <MoreButton
          label={`More for ${bot.name}`}
          onOpen={(trigger) => {
            const rect = trigger.getBoundingClientRect();
            openBotMenu(bot.id, trigger, rect.right - 232, rect.bottom, true);
          }}
        />
        {(showTasks || routineRuns.length > 0) && (
          <TaskRows
            bot={bot}
            tasks={showTasks ? listed : []}
            routineRuns={routineRuns}
            onOpenRoutineRun={onOpenRoutineRun}
            selection={selection}
            onOpenTask={openTask}
            onTip={setTip}
            onTaskMenu={openTaskMenu}
            actions={showTasks ? taskActions : null}
            archived={archivedProps(bot)}
            cap={onePane ? TASK_CAP_ONE_PANE : TASK_CAP}
            now={now}
            onScreenKey={onScreenKey}
            linkOf={linkOf}
          />
        )}
      </li>
    );
  };

  const renderPin = (bot: Bot) => {
    const tasks = tasksByBot[bot.id] ?? [];
    const summary = withRoutine(
      summarize(tasks, selection.seen, onScreenKey, selection.unreadSeen),
      runningRoutine(bot.id),
    );
    const several = !pictures && (tasksUnderBot(tasks).length > 0 || hasExtraRows(bot.id, true));
    return (
      <li
        key={bot.id}
        data-drop={dropAt(bot)}
        data-drag-item={draggable ? "pinned" : undefined}
        data-drag-id={draggable ? bot.id : undefined}
      >
        <button
          type="button"
          className="pin"
          aria-haspopup="menu"
          data-draggable={draggable ? "true" : undefined}
          onPointerDown={draggable ? (event) => onDragDown(event, bot.id, "pinned") : undefined}
          data-testid="bot"
          data-bot={bot.id}
          data-state={summary.state ?? undefined}
          aria-current={bot.id === selection.bot?.id ? "true" : undefined}
          aria-expanded={several ? owner?.id === bot.id : undefined}
          aria-label={botRowLabel(bot, tasks, summary, {
            primary: bot.isDefault,
            label: bot.theme,
          })}
          title={bot.name}
          onClick={() => clickPin(bot)}
          onContextMenu={onContextMenu(bot)}
        >
          <Presence bot={bot} state={summary.state} primary={bot.isDefault} />
          {pictures && summary.unread && <span className="unread-dot rail-unread" />}
          <span className="pin-name">
            <span>{bot.name}</span>
            {summary.unread && <span className="unread-dot" />}
          </span>
        </button>
        <MoreButton
          label={`More for ${bot.name}`}
          onOpen={(trigger) => {
            const rect = trigger.getBoundingClientRect();
            openBotMenu(bot.id, trigger, rect.left, rect.bottom, true);
          }}
        />
      </li>
    );
  };

  return (
    <nav
      ref={navRef}
      id={id}
      className="rail"
      aria-label="Bots"
      data-width={pictures ? "pictures" : undefined}
      inert={inert}
    >
      <div className="rail-top">
        {top}
        {query === null ? (
          <>
            {onOpenRoutines && !settings && (
              <button
                type="button"
                className="icon-button"
                aria-label="Routines"
                title="Routines"
                aria-current={routinesOpen ? "page" : undefined}
                onClick={onOpenRoutines}
              >
                <ClockIcon />
              </button>
            )}
            {!settings && (
              <button
                type="button"
                className="icon-button"
                aria-haspopup="menu"
                aria-expanded={menu?.kind === "sort"}
                aria-label={`Sort bots: ${sortLabel}${manual && !roster.synced ? ", this device only" : ""}`}
                title={`Sort bots: ${sortLabel}${manual && !roster.synced ? " (this device only)" : ""}`}
                onClick={(event) => {
                  const trigger = event.currentTarget;
                  setMenu((current) =>
                    current?.kind === "sort" ? null : { kind: "sort", trigger },
                  );
                }}
              >
                <SortIcon />
              </button>
            )}
            <button
              type="button"
              ref={searchButtonRef}
              className="icon-button"
              aria-label="Search"
              aria-haspopup="dialog"
              title={`Search (${paletteKeys})`}
              onClick={onOpenPalette ?? openSearch}
            >
              <SearchIcon />
            </button>
            {/* One "+" for both: New task for the open bot, and New bot. While the kept view of a
                machine syncs it stays in its place, dimmed: the controls beside it don't move. */}
            {((interactive && selection.bot) || onNewBot || saved) && (
              <button
                type="button"
                className="icon-button rail-plus"
                data-testid="plus"
                aria-haspopup="menu"
                aria-expanded={menu?.kind === "plus"}
                aria-label="New"
                title="New"
                disabled={!((interactive && selection.bot) || onNewBot)}
                onClick={(event) => {
                  const trigger = event.currentTarget;
                  setTip(null);
                  setMenu((current) =>
                    current?.kind === "plus" ? null : { kind: "plus", trigger },
                  );
                }}
              >
                <PlusIcon />
              </button>
            )}
          </>
        ) : (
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
        )}
      </div>
      <OnscreenContext.Provider value={observeOnscreen}>
        <ul
          className="bot-list"
          data-testid="bot-list"
          data-dragging={drag ? "true" : undefined}
          ref={listRef}
          onKeyDown={onListKey}
          onDoubleClick={onListDoubleClick}
          hidden={settings}
          onScroll={(event) => {
            listScroll.current = event.currentTarget.scrollTop;
            setTip(null);
          }}
          aria-busy={discovery.status === "loading" && bots.length === 0 ? true : undefined}
        >
          {bots.length === 0 &&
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
              {bots.length > 0 && matches.length === 0 && (
                <li className="rail-empty" role="status">
                  <strong>No bots match</strong>No bot's name contains "{query?.trim()}".
                </li>
              )}
              {matches.map((bot) => renderRow(bot, "search"))}
            </>
          ) : (
            <>
              {arranged.pinned.length > 0 && (
                <li>
                  <ul className="pin-grid" aria-label="Pinned bots">
                    {arranged.pinned.map(renderPin)}
                  </ul>
                </li>
              )}
              {owner && (
                <li className="pin-tasks">
                  <p className="pin-tasks-label" aria-hidden="true">
                    <Avatar bot={owner} />
                    {owner.name}
                  </p>
                  <TaskRows
                    bot={owner}
                    tasks={tasksUnderBot(tasksByBot[owner.id] ?? [])}
                    routineRuns={runsUnder(owner)}
                    onOpenRoutineRun={onOpenRoutineRun}
                    selection={selection}
                    onOpenTask={openTask}
                    onTip={setTip}
                    onTaskMenu={openTaskMenu}
                    actions={taskActions}
                    archived={archivedProps(owner)}
                    cap={onePane ? TASK_CAP_ONE_PANE : TASK_CAP}
                    now={now}
                    onScreenKey={onScreenKey}
                    linkOf={linkOf}
                  />
                </li>
              )}
              {arranged.list.map((bot) => renderRow(bot, "list"))}
              {arranged.sections.map((section) => (
                <li key={`section:${section.name}`} className="rail-section-group">
                  <p className="rail-section" id={`section-${section.name}`}>
                    {section.name}
                  </p>
                  <ul className="section-list" aria-labelledby={`section-${section.name}`}>
                    {section.bots.map((bot) => renderRow(bot, "section"))}
                  </ul>
                </li>
              ))}
              {arranged.hidden.length > 0 && (
                <li className="rail-hidden">
                  <button
                    type="button"
                    className="hidden-toggle"
                    aria-expanded={showHidden}
                    aria-label={pictures ? `Hidden bots, ${arranged.hidden.length}` : undefined}
                    title={pictures ? "Hidden bots" : undefined}
                    onClick={() => setShowHidden((open) => !open)}
                  >
                    <ChevronIcon />
                    Hidden bots
                    <span className="hidden-count">{arranged.hidden.length}</span>
                  </button>
                  {showHidden && (
                    <ul className="hidden-list" aria-label="Hidden bots">
                      {arranged.hidden.map((bot) => renderRow(bot, "hidden"))}
                    </ul>
                  )}
                </li>
              )}
            </>
          )}
          {discovery.partial && <li className="list-note">Showing the most recent tasks only.</li>}
        </ul>
      </OnscreenContext.Provider>
      {settingsSlot && <div className="rail-settings" ref={settingsSlot} />}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      {runner.notice && (
        <div
          className="rail-notice"
          role={runner.notice.tone === "danger" ? "alert" : "status"}
          data-tone={runner.notice.tone === "info" ? "info" : undefined}
          data-testid="rail-notice"
        >
          <span>{runner.notice.text}</span>
          {runner.notice.action && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                const action = runner.notice?.action;
                runner.dismiss();
                action?.onSelect();
              }}
            >
              {runner.notice.action.label}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Dismiss"
            onClick={runner.dismiss}
          >
            <CloseIcon />
          </button>
        </div>
      )}
      {notice}
      <div className="rail-footer">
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
          aria-label="Settings"
          title={`Settings (${settingsKeys})`}
          onClick={() => onOpenSettings()}
        >
          <GearIcon />
        </button>
      </div>
      {menu?.kind === "gateway" && (
        <Menu
          label={engineAt ? "Machine and settings" : "Gateway"}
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
          label={menuBot.name}
          className="rail-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
            // Room for its longest list, Move up, Move down, Duplicate… and Export… included.
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 480)),
          }}
          entries={botEntries(menuBot)}
          onClose={closeMenu}
          trigger={menu.trigger}
          fitWindow
        />
      )}
      {menu?.kind === "plus" && ((interactive && selection.bot) || onNewBot) && (
        <Menu
          label="New"
          className="rail-menu plus-menu"
          style={menuAt(menu.trigger, pictures)}
          entries={[
            ...(interactive && selection.bot ? plusEntries(selection.bot) : []),
            ...(onNewBot
              ? [
                  {
                    kind: "item" as const,
                    label: "New bot",
                    icon: <PlusIcon />,
                    hint: "⌘N",
                    onSelect: () => {
                      // Focus goes back to the "+" first, so the dialog returns it there.
                      closeMenu(true);
                      onNewBot();
                    },
                  },
                ]
              : []),
            ...(onNewBot && onImportBot
              ? [
                  {
                    kind: "item" as const,
                    label: "Import a bot file…",
                    icon: <FileIcon />,
                    ...(importReason ? { disabled: true, note: importReason } : {}),
                    onSelect: () => {
                      closeMenu(true);
                      onImportBot();
                    },
                  },
                ]
              : []),
          ]}
          onClose={closeMenu}
          trigger={menu.trigger}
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
          const task = (tasksByBot[menu.botId] ?? []).find((each) => each.key === menu.key);
          if (!bot || !task) return null;
          return (
            <Menu
              label={task.title}
              className="rail-menu task-menu"
              style={{
                left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
                top: Math.max(8, Math.min(menu.y, window.innerHeight - 300)),
              }}
              entries={taskEntries(bot, task)}
              onClose={closeMenu}
              trigger={menu.trigger}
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
      {dialog && <RailDialog spec={dialog} onClose={() => setDialog(null)} />}
      {tip && (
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
}
