import {
  gatewayBotHidden,
  listedBots,
  botMainConversation,
  mapSessionRow,
  pastFailures,
  underRoutine,
  waitsForPerson,
  type Bot,
  type BotHome,
  type ClawtrateState,
  type EngineMove,
  type Task,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SetStateAction,
} from "react";
import { isHeld, openedHere, type OpenChat } from "./gone-chat.ts";
import { readIdSet, readPreference, writeIdSet, writePreference } from "./preferences.ts";
import { rosterScope } from "./roster.ts";
import { isUnread, markSeen, unreadSeenOf, unseen, type SeenMap } from "./unread.ts";

export { unreadSeenOf };

/**
 * The task a link opens beside the bot's list: the one given, or, for a key the list doesn't
 * hold (a session a switch hides, F-519, F-563), one made from the key, so the link opens it
 * rather than the bot's newest task. Null when the list holds it.
 */
export function linkTarget(
  listed: Task[] | undefined,
  botId: string,
  key: string,
  given: Task | null,
): Task | null {
  if (given) return given;
  return listed?.some((task) => task.key === key) ? null : mapSessionRow({ key, agentId: botId });
}

/** Rows shown under an unfolded bot before "Show N more", its routines' rows counted apart. */
export const TASK_CAP = 4;
/** The tasks last opened that a bot's list remembers, to keep the one just left in view. */
const MAX_OPENED = 8;

export type RunState =
  | "waiting"
  | "failed"
  | "blocked"
  | "done-with-failures"
  | "working"
  | "stopped"
  | "disconnected"
  | "queued";

export type BotSummary = {
  /** The task with the latest activity, across all of the bot's tasks. */
  latest: Task | null;
  /** Any task is unread, other than the one on screen. */
  unread: boolean;
  /**
   * The most urgent state among the tasks: waiting for you, failed or blocked,
   * done with failures (until that task is opened), working. Done and unread is
   * the unread dot; idle is nothing.
   */
  state: RunState | null;
};

/** A task's own state, as its row's mark says it. Opening a task clears done with failures. */
export function taskState(task: Task, seen: SeenMap, onScreenKey: string | null): RunState | null {
  // A run that failed after the one that asks: the question still counts for its bot and Needs you.
  if (task.status === "waiting" && !task.asking?.live && task.lastRun?.status === "failed")
    if (!task.cutOff && task.endedAs !== "time-limit") return "failed";
  if (waitsForPerson(task)) return "waiting";
  // Its computer disconnected first: how the run went isn't known, so it isn't marked as failed.
  if (task.status === "failed" && task.cutOff)
    return task.key !== onScreenKey && unseen(task, seen) ? "disconnected" : null;
  switch (task.status) {
    case "running":
      return "working";
    case "waiting":
    case "failed":
    case "blocked":
      return task.status;
    case "done-with-failures":
    case "stopped":
      // Until the next run, or until the task is opened (conversation.md, section 4).
      return task.key !== onScreenKey && unseen(task, seen) ? task.status : null;
    case "queued":
      return "queued";
    default:
      return null;
  }
}

/** The order of section 4 for the avatar: a queued task counts as idle. */
const URGENCY: RunState[] = [
  "waiting",
  "failed",
  "blocked",
  "done-with-failures",
  "working",
  "disconnected",
  "stopped",
];

/** The most urgent state among `tasks`, a routine's failure before a later good run left out. */
export function urgentState(
  tasks: readonly Task[],
  seen: SeenMap,
  onScreenKey: string | null,
): RunState | null {
  if (tasks.some(waitsForPerson)) return "waiting";
  const past = pastFailures(tasks);
  const states = new Set(
    tasks.filter((task) => !past.has(task.key)).map((task) => taskState(task, seen, onScreenKey)),
  );
  // Failed and blocked share a place; failed is named first.
  return URGENCY.find((state) => states.has(state)) ?? null;
}

/**
 * What a bot's row says about all of its tasks. The three signals are
 * independent, so a folded bot never hides work in an older task.
 */
export function summarize(
  tasks: Task[],
  seen: SeenMap,
  onScreenKey: string | null,
  /** What this viewer read, for unread: the gateway's word alone on a connection that writes. */
  unreadSeen: SeenMap = seen,
): BotSummary {
  let latest: Task | null = null;
  for (const task of tasks) {
    if (!latest || (task.updatedAt ?? 0) > (latest.updatedAt ?? 0)) latest = task;
  }
  return {
    latest,
    unread: tasks.some((task) => task.key !== onScreenKey && isUnread(task, unreadSeen)),
    state: urgentState(tasks, seen, onScreenKey),
  };
}

/** How a state is spoken in a row's name. */
export const STATE_WORDS: Record<RunState, string> = {
  waiting: "waiting for you",
  failed: "a run failed",
  blocked: "blocked",
  "done-with-failures": "done with failures",
  working: "working",
  stopped: "stopped",
  disconnected: "disconnected",
  queued: "queued",
};

/**
 * A bot's accessible name: its name and state first, as assistive tools read a
 * busy bot ("Otto, working"), then its tasks, when any are listed under it, and
 * what else is true: "Otto, working, 14 tasks, unread". While its tasks are still
 * being read, "loading tasks" in place of a count of none (the row has no words of
 * its own for it, #790).
 */
export function botLabel(
  bot: Bot,
  count: number,
  summary: BotSummary,
  extra: { primary?: boolean; label?: string | null; loading?: boolean; routines?: number } = {},
): string {
  const routines = extra.routines ?? 0;
  return (
    bot.name +
    (summary.state ? `, ${STATE_WORDS[summary.state]}` : "") +
    // No count for a bot with no task listed under it: its row opens its main conversation.
    (extra.loading && count === 0
      ? ", loading tasks"
      : count > 0
        ? `, ${count} ${count === 1 ? "task" : "tasks"}`
        : "") +
    (routines > 0 ? `, ${routines} ${routines === 1 ? "routine" : "routines"}` : "") +
    (summary.unread ? ", unread" : "") +
    (extra.label ? `, ${extra.label}` : "") +
    (extra.primary ? ", primary bot" : "")
  );
}

/**
 * A bot's row's accessible name, from all of its conversations: the state and unread of every one,
 * its main conversation included, and the count of the tasks listed under it, which leaves the
 * main conversation out since the row itself opens it (docs/design/bot-opens-main.md) and counts
 * a routine's runs as the one row they stand under.
 */
export function botRowLabel(
  bot: Bot,
  all: readonly Task[],
  summary: BotSummary,
  extra: Parameters<typeof botLabel>[3] = {},
): string {
  const routines = new Set<string>();
  let tasks = 0;
  for (const task of all) {
    if (task.isMain) continue;
    if (underRoutine(task)) routines.add(task.routine!.id);
    else tasks++;
  }
  return botLabel(bot, tasks, summary, { ...extra, routines: routines.size });
}

/**
 * The conversation a bot shows: the one it last had open while its list still holds it (or the
 * linked task its list doesn't), else its main conversation. Opened as one session (a chosen
 * notification), it is shown only while its key still holds that session: a list a moment behind
 * never selects the key's newer conversation.
 */
export function shownConversation(
  tasks: readonly Task[],
  remembered: string | undefined,
  linked: Task | null,
  main: Task,
  session: string | null = null,
): Task {
  const open = tasks.find((t) => t.key === remembered);
  if (open) return session === null || open.sessionId === session ? open : main;
  return (linked?.key === remembered ? linked : null) ?? main;
}

/**
 * What opening bot `id` from its row changes: the main conversation it opens, and whether the
 * bot changes. Null when that main conversation is already on screen. A bot open on one of its
 * tasks opens its main conversation too; what it last had open doesn't count.
 */
export function botOpening(
  id: string,
  tasks: readonly Task[] | undefined,
  open: { botId: string | null; key: string | null },
): { key: string; otherBot: boolean } | null {
  const key = botMainConversation(id, tasks).key;
  if (open.botId === id && open.key === key) return null;
  return { key, otherBot: open.botId !== id };
}

function readJson<T extends object>(key: string): T {
  try {
    const parsed: unknown = JSON.parse(readPreference(key) ?? "{}");
    return (parsed && typeof parsed === "object" ? parsed : {}) as T;
  } catch {
    return {} as T;
  }
}

/** Only the first desktop home has the selection kept from before homes were named. */
const onHome = (name: string, home: string): string => {
  const first = readPreference("firstHome");
  return home && first && first !== home ? `${name}:${home}` : name;
};
/** The bot whose chat is open on this home, as the shell keeps it: for a page over the chat. */
export const chatBotId = (home: string): string | null => readPreference(onHome("bot", home));
/** The chat each bot of this home had open last, by the bot's id, as the shell keeps them. */
export const chatTasks = (home: string): Record<string, string> => readJson(onHome("tasks", home));

/**
 * The bot a window shows of those `listed`: the one it kept (`saved`), when it is still in view or
 * the person keeps it open (`kept`), else the first in view.
 */
export function botOnScreen(
  listed: readonly Bot[],
  bots: readonly Bot[],
  showGatewayBot: boolean,
  saved: string | null,
  kept: string | null,
): Bot | undefined {
  const inView = (each: Bot) => !gatewayBotHidden(each, bots, showGatewayBot);
  const chosen = bots.find((each) => each.id === saved);
  return chosen && (kept === chosen.id || (inView(chosen) && listed.includes(chosen)))
    ? chosen
    : (listed.find(inView) ?? listed[0]);
}

// A late reply updates only the selection it started on, even when two homes use the same keys.
function useHomeValue<T>(home: string, initial: () => T) {
  const [values, setValues] = useState(() => new Map([[home, initial()]]));
  const value = values.has(home) ? values.get(home)! : initial();
  if (!values.has(home)) setValues(new Map(values).set(home, value));
  const set = useCallback(
    (change: SetStateAction<T>) => {
      setValues((all) => {
        const before = all.get(home)!;
        const next = typeof change === "function" ? (change as (before: T) => T)(before) : change;
        return before === next ? all : new Map(all).set(home, next);
      });
    },
    [home],
  );
  return [value, set] as const;
}

/** A bot's list among every computer's: its id, with its computer's when several are listed. */
export const listKey = (botId: string, homeId: string | null | undefined): string =>
  homeId ? JSON.stringify([homeId, botId]) : botId;

function readUnfolded(scope: string | null) {
  const key = `unfolded:${scope}`;
  // Older versions kept one set across computers. Each roster inherits only its own bots.
  return readIdSet(readPreference(key) === null ? "unfolded" : key);
}

/**
 * A bot of one gateway: its id, and the host's target and the gateway it was seen on. The target
 * holds across reconnects to one gateway, while its name is still unknown; it rises only when the
 * host is pointed somewhere else.
 */
type OnGateway = { id: string; gatewayId: string | null; target: number };

/**
 * `gatewayOwnsUnread`: the connection writes, so reading a task is a change the
 * gateway accepts or refuses. Then the dot and the badge are what the gateway
 * reports (`unreadSeen` is empty) and nothing this viewer does locally clears
 * them; a read-only connection, whose reads the gateway never hears, keeps its
 * own memory of what it read. `visit` is the task open on screen, with the unread
 * mark it had when it was opened.
 */
export function useSelection(
  state: ClawtrateState,
  gatewayOwnsUnread = false,
  visit?: RefObject<{ key: string; marker: number | null } | null>,
  /** `state` leaves out the lists, as another screen stands in for them: nothing is gone by that. */
  covered = false,
) {
  const home = state.botHomeId ?? "";
  const [openingHome, setOpeningHome] = useState<string | null>(null);
  // A switch can restore the last bot or open the first one before the sidebar
  // handles the press. Neither may stand in for an unfinished copy that was replaced.
  const [openingCopy, setOpeningCopy] = useState<
    (NonNullable<EngineMove["unfinished"]> & { home: string }) | null
  >(null);
  // Only the first desktop home inherits the selection saved before homes were named.
  const suffix = useMemo(() => {
    if (!home) return "";
    const first = readPreference("firstHome");
    if (!first) writePreference("firstHome", home);
    return first && first !== home ? `:${home}` : "";
  }, [home]);
  const botKey = "bot" + suffix;
  const tasksKey = "tasks" + suffix;
  const seenKey = "seen" + suffix;
  const foldedKey = "folded" + suffix;
  const [botId, setBotId] = useHomeValue(home, () => readPreference(botKey));
  const [taskByBot, setTaskByBot] = useHomeValue(home, () =>
    readJson<Record<string, string>>(tasksKey),
  );
  const [seen, setSeen] = useHomeValue(home, () => readJson<SeenMap>(seenKey));
  const scope = rosterScope({
    gatewayId: state.discovery.botsRead?.gatewayId ?? state.connection.gatewayId,
    gatewayUrl: state.connection.gatewayUrl,
  });
  const [folds, setFolds] = useState(() => new Map<string | null, Set<string>>());
  const unfolded = useMemo(() => folds.get(scope) ?? readUnfolded(scope), [folds, scope]);
  const [folded, setFolded] = useHomeValue(home, () => {
    const saved = readPreference(foldedKey);
    return saved === "true" ? botId : saved;
  });
  useEffect(() => {
    if (scope !== null) writeIdSet(`unfolded:${scope}`, unfolded);
  }, [scope, unfolded]);
  useEffect(() => writePreference(foldedKey, folded), [foldedKey, folded]);
  const [showAll, setShowAll] = useState<Set<string>>(() => new Set());
  const [keptUnread, setKeptUnread] = useHomeValue(home, () => new Set<string>());

  const showGatewayBot = state.showGatewayBot === true;
  /** The bots the rule lists: the gateway's own bot only when shown or waiting (F-562). */
  const byRule = useMemo(
    () => listedBots({ bots: state.bots, tasksByBot: state.tasksByBot, showGatewayBot }),
    [state.bots, state.tasksByBot, showGatewayBot],
  );
  // The gateway's own bot, while out of view by the rule, is open only when the person opened it:
  // from a link or a search result, or from the rail while it waited. A bot starting to wait never
  // takes the selection. One the person opened stays open, and in the rail, until they open
  // another bot: after its wait ends, and when the switch is turned off while it waits.
  // Both are a gateway's: a bot of another gateway with the same id (its own is often `main`) was
  // never opened there, so it is neither kept nor on screen.
  const gatewayId = state.connection.gatewayId;
  const target = state.connection.target;
  const [keptOpen, setKeptOpen] = useState<OnGateway | null>(null);
  /** The bot on screen in the last render. */
  const [onScreen, setOnScreen] = useState<OnGateway | null>(null);
  /** The id, when it was seen here: on this target, and on no other gateway known by name. */
  const here = useCallback(
    (each: OnGateway | null) =>
      each !== null &&
      each.target === target &&
      (each.gatewayId === null || gatewayId === null || each.gatewayId === gatewayId)
        ? each.id
        : null,
    [target, gatewayId],
  );
  const keptHere = here(keptOpen);
  const onScreenHere = here(onScreen);
  const shownByRule = (each: Bot) => !gatewayBotHidden(each, state.bots, showGatewayBot);
  const chosen = state.bots.find((b) => b.id === botId);
  // The open chat stays, with its bot, though the lists hold it no more, until the person opens
  // something themselves (`gone-chat.ts`): a change from elsewhere never puts another in its place.
  const [open, setOpen] = useHomeValue<OpenChat | null>(home, () => null);
  const held = !covered && isHeld(open, state) ? open : null;
  // On screen and still listed because it waits, though the rule now leaves it out (the switch
  // was turned off): the person's choice, kept.
  const stays =
    chosen !== undefined &&
    onScreenHere === chosen.id &&
    !shownByRule(chosen) &&
    byRule.includes(chosen);
  const kept = stays ? chosen.id : keptHere;
  if (kept !== keptHere) setKeptOpen(kept === null ? null : { id: kept, gatewayId, target });
  /** The bots the rail lists, with the one the person keeps open. */
  const listed =
    kept === null
      ? byRule
      : listedBots({ bots: state.bots, tasksByBot: state.tasksByBot, showGatewayBot }, kept);
  const heldBot = held && (state.bots.find((each) => each.id === held.bot.id) ?? held.bot);
  const automatic = heldBot ?? botOnScreen(listed, state.bots, showGatewayBot, botId, kept);
  const bot =
    openingCopy?.home === home &&
    automatic?.id === openingCopy.botId &&
    (gatewayId !== openingCopy.engineId ||
      automatic.createdAt !== openingCopy.createdAt ||
      !automatic.arriving)
      ? undefined
      : automatic;
  // A saved bot out of view gives way, and the bot opened in its place becomes the saved one.
  if (!held && chosen && bot && bot !== chosen) {
    setBotId(bot.id);
    writePreference(botKey, bot.id);
  }
  if ((bot?.id ?? null) !== onScreenHere) {
    setOnScreen(bot ? { id: bot.id, gatewayId, target } : null);
    if (bot && folded !== bot.id && folded !== null) setFolded(null);
  }
  // A list still loading can be empty even when the saved bots are all there.
  if (
    state.discovery.status === "ready" &&
    (unfolded.size || folded) &&
    (!state.botHomes || state.connection.status === "connected")
  ) {
    const known = new Set(state.bots.map((each) => each.id));
    if (folded && !known.has(folded)) setFolded(null);
    if ([...unfolded].some((id) => !known.has(id)))
      setFolds(new Map(folds).set(scope, new Set([...unfolded].filter((id) => known.has(id)))));
  }
  const keepIfLeftOut = useCallback(
    (id: string) => {
      const opened = state.bots.find((each) => each.id === id);
      // Another task of the bot kept open keeps it, whatever the switch says now; only opening
      // another bot lets it go.
      setKeptOpen((kept) =>
        here(kept) === id || (opened && gatewayBotHidden(opened, state.bots, showGatewayBot))
          ? { id, gatewayId, target }
          : null,
      );
    },
    [state.bots, showGatewayBot, gatewayId, target, here],
  );
  const { openclawUpdating, quietTails, tasksByBot, transcripts, bots, connection } = state;
  const unreadSeen = useMemo(
    () =>
      unreadSeenOf(seen, gatewayOwnsUnread, {
        ...(openclawUpdating ? { openclawUpdating } : {}),
        ...(quietTails ? { quietTails } : {}),
        tasksByBot,
        transcripts,
        bots,
        connection,
      }),
    [
      seen,
      gatewayOwnsUnread,
      openclawUpdating,
      quietTails,
      tasksByBot,
      transcripts,
      bots,
      connection,
    ],
  );
  const tasks = useMemo(
    () => (bot ? (state.tasksByBot[bot.id] ?? []) : []),
    [bot, state.tasksByBot],
  );
  const [linked, setLinked] = useHomeValue<{ task: Task; gatewayId: string | null } | null>(
    home,
    () => null,
  );
  /** The task last opened as one session, until another is opened. */
  const [openedAs, setOpenedAs] = useHomeValue<{
    botId: string;
    key: string;
    sessionId: string;
  } | null>(home, () => null);
  const remembered = bot ? taskByBot[bot.id] : undefined;
  if (
    linked?.gatewayId === gatewayId &&
    state.tasksByBot[linked.task.botId]?.some((t) => t.key === linked.task.key)
  )
    setLinked(null);
  // The bot's main conversation: its row, or a stand-in at its key for a bot the gateway lists
  // none for yet. Kept while the list is the same, so the open task is one object across renders.
  const main = useMemo(() => (bot ? botMainConversation(bot.id, tasks) : null), [bot, tasks]);
  // What the bot last had open, else its main conversation (docs/design/bot-opens-main.md).
  const shown = main
    ? shownConversation(
        tasks,
        remembered,
        linked?.gatewayId === gatewayId && linked.task.botId === bot?.id ? linked.task : null,
        main,
        openedAs && openedAs.botId === bot?.id && openedAs.key === remembered
          ? openedAs.sessionId
          : null,
      )
    : null;
  const task = held?.task ?? shown;
  // What `isHeld` goes by once the lists hold it no more.
  if (bot && task && gatewayId !== null && state.connection.engine === true) {
    const same =
      open?.gatewayId === gatewayId && open.bot.id === bot.id && open.task.key === task.key;
    const isListed = held === null && tasks.includes(task);
    const isRead = state.transcripts[task.key]?.status === "ready";
    const next: OpenChat = {
      ...{ gatewayId, bot, task },
      listed: isListed || (same && open.listed),
      on: isListed ? state.connection.connectedAt : same ? open.on : null,
      read: isRead || (same && open.read),
    };
    if (
      !same ||
      open.listed !== next.listed ||
      open.on !== next.on ||
      open.read !== next.read ||
      (held === null && (open.bot.name !== bot.name || open.task.title !== task.title))
    )
      setOpen(next);
  }
  // What a press here was taking away is over once another chat is shown.
  const openKey = open?.task.key;
  const openBot = open?.bot.id;
  useEffect(() => {
    if (openKey === undefined || openBot === undefined) return;
    const over = () => openedHere(gatewayId, [openKey, openBot]);
    over();
    return over;
  }, [gatewayId, openKey, openBot]);

  // Under each bot, the tasks opened last, newest first: the one just left stays in view until
  // another takes its place (#3011).
  const [opened, setOpened] = useState(() => new Map<string, readonly string[]>());
  const openedUnder = bot ? listKey(bot.id, state.botHomeId) : null;
  if (openedUnder !== null && task && opened.get(openedUnder)?.[0] !== task.key) {
    const before = (opened.get(openedUnder) ?? []).filter((key) => key !== task.key);
    setOpened(new Map(opened).set(openedUnder, [task.key, ...before].slice(0, MAX_OPENED)));
  }

  // Leaving a task marks it read as of its latest activity, so its dot only
  // returns for activity that happens after this viewer saw it. A mark another
  // device made during the visit is not read: only the one it was opened with is.
  const markRead = useCallback(() => {
    if (!task || openingHome === home || keptUnread.has(task.key)) return;
    const last = visit?.current;
    if (visit && last?.key !== task.key) return;
    if (last && task.unreadMarker != null && task.unreadMarker !== last.marker) return;
    setSeen((current) => {
      const next = markSeen(current, task);
      if (next !== current) writePreference(seenKey, JSON.stringify(next));
      return next;
    });
  }, [task, keptUnread, setSeen, seenKey, openingHome, home, visit]);

  /**
   * A read the gateway refused or that failed: this viewer forgets having read
   * the task, so the rail and the badge show what the gateway reports.
   */
  const forgetReadHere = useCallback(
    (key: string) => {
      setSeen((current) => {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        writePreference(seenKey, JSON.stringify(next));
        return next;
      });
    },
    [setSeen, seenKey],
  );

  /**
   * "Mark as unread": this viewer forgets having read the task, so the
   * gateway's unread decides, and leaving it open does not read it again.
   */
  const markUnreadHere = useCallback(
    (key: string) => {
      forgetReadHere(key);
      setKeptUnread((current) => new Set(current).add(key));
    },
    [forgetReadHere, setKeptUnread],
  );

  const releaseUnread = useCallback(
    (key: string) => {
      setKeptUnread((current) => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    },
    [setKeptUnread],
  );

  /** "Mark as read": as if this viewer had just read it. */
  const markReadHere = useCallback(
    (target: Task) => {
      releaseUnread(target.key);
      setSeen((current) => {
        const next = markSeen(current, target);
        if (next !== current) writePreference(seenKey, JSON.stringify(next));
        return next;
      });
    },
    [releaseUnread, setSeen, seenKey],
  );

  // Only an explicit unfold survives leaving the bot.
  const scopeOf = useCallback(
    (other?: BotHome) =>
      other && !other.current
        ? other.gatewayId
          ? `gateway:${other.gatewayId}`
          : `home:${other.id}`
        : scope,
    [scope],
  );
  const isOpen = useCallback(
    (id: string, other?: BotHome) => {
      const key = scopeOf(other);
      if (!other || other.current) return unfolded.has(id) || (id === bot?.id && folded !== id);
      return (folds.get(key) ?? readUnfolded(key)).has(id);
    },
    [unfolded, bot?.id, folded, folds, scopeOf],
  );
  const foldAll = useCallback(
    (visible: readonly Bot[], fold: boolean, homes?: ReadonlyMap<Bot, BotHome>) => {
      const changed = new Map<string | null, Set<string>>();
      for (const each of visible) {
        const key = scopeOf(homes?.get(each));
        const ids = changed.get(key) ?? new Set(folds.get(key) ?? readUnfolded(key));
        if (fold) ids.delete(each.id);
        else ids.add(each.id);
        changed.set(key, ids);
      }
      for (const [key, ids] of changed)
        if (key !== null && key !== scope) writeIdSet(`unfolded:${key}`, ids);
      setFolds(new Map([...folds, ...changed]));
      if (bot && visible.includes(bot)) setFolded(fold ? bot.id : null);
    },
    [scopeOf, folds, scope, bot, setFolded],
  );

  // A choice made while a task settles takes precedence over the suggested neighbour.
  // Losing a row can change the displayed task by itself, without a new choice.
  const choice = useRef(0);
  const [reopened, setReopened] = useState(0);
  // Choosing the same chat again starts a visit even though the host still holds it.
  const beginVisit = useCallback(
    (key: string) => {
      releaseUnread(key);
      if (key === task?.key) setReopened((n) => n + 1);
    },
    [releaseUnread, task?.key],
  );

  /**
   * Open a bot: its main conversation, also for the bot already open on one of its tasks
   * (docs/design/bot-opens-main.md). Nothing is written to the gateway to open it.
   */
  const selectBot = useCallback(
    (id: string) => {
      choice.current++;
      setOpen(null);
      setOpeningCopy(null);
      const opening = botOpening(id, state.tasksByBot[id], {
        botId: bot?.id ?? null,
        key: task?.key ?? null,
      });
      // Opening a bot shows its tasks under it, also the open bot folded by hand.
      setFolded(null);
      if (!opening) {
        if (task) beginVisit(task.key);
        return;
      }
      const { key } = opening;
      beginVisit(key);
      markRead();
      keepIfLeftOut(id);
      if (opening.otherBot) {
        setBotId(id);
        writePreference(botKey, id);
      }
      setTaskByBot((current) => {
        if (current[id] === key) return current;
        const next = { ...current, [id]: key };
        writePreference(tasksKey, JSON.stringify(next));
        return next;
      });
    },
    [
      bot,
      task,
      setOpen,
      markRead,
      keepIfLeftOut,
      state.tasksByBot,
      setFolded,
      beginVisit,
      setBotId,
      botKey,
      setTaskByBot,
      tasksKey,
    ],
  );

  /** Open a task under any bot: one operation for the bot, the task and what is read. */
  const selectTask = useCallback(
    (id: string, key: string, linkedTask: Task | null = null, sessionId: string | null = null) => {
      choice.current++;
      setOpen(null);
      setOpeningCopy(null);
      setFolded(null);
      setOpenedAs(sessionId === null ? null : { botId: id, key, sessionId });
      const linkedTo = linkTarget(state.tasksByBot[id], id, key, linkedTask);
      setLinked(linkedTo && { task: linkedTo, gatewayId });
      keepIfLeftOut(id);
      beginVisit(key);
      // The task shown may be only the bot's newest, nothing chosen: choosing it remembers it,
      // so a newer task of the bot does not take its place.
      if (id === bot?.id && key === remembered) return;
      if (id !== bot?.id || key !== task?.key) markRead();
      if (id !== bot?.id) {
        setBotId(id);
        writePreference(botKey, id);
      }
      setTaskByBot((current) => {
        const next = { ...current, [id]: key };
        writePreference(tasksKey, JSON.stringify(next));
        return next;
      });
    },
    [
      bot,
      task,
      remembered,
      gatewayId,
      setOpen,
      markRead,
      state.tasksByBot,
      keepIfLeftOut,
      setFolded,
      setOpenedAs,
      setLinked,
      beginVisit,
      setBotId,
      botKey,
      setTaskByBot,
      tasksKey,
    ],
  );

  /** The conversation a bot has open: its remembered task, or else its main conversation. */
  const taskFor = useCallback(
    (id: string): Task | null => {
      const list = state.tasksByBot[id] ?? [];
      return list.find((t) => t.key === taskByBot[id]) ?? botMainConversation(id, list);
    },
    [state.tasksByBot, taskByBot],
  );

  const toggleShowAll = useCallback((id: string) => {
    setShowAll((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  return useMemo(
    () => ({
      bot,
      /** The bot on screen is the one opened last here, not the first there is. */
      openedHere: bot !== undefined && bot.id === botId,
      listed,
      openingHome,
      setOpeningHome,
      setOpeningCopy,
      /** The gateway's own bot the person keeps open, listed until they open another (F-562). */
      kept,
      tasks,
      task,
      /** The open chat, while it stays though the lists hold it no more. */
      held,
      reopened,
      markRead,
      seen,
      unreadSeen,
      showAll,
      opened,
      isOpen,
      foldAll,
      choice,
      selectBot,
      selectTask,
      toggleShowAll,
      taskFor,
      keptUnread,
      markUnreadHere,
      markReadHere,
      forgetReadHere,
    }),
    [
      bot,
      botId,
      listed,
      openingHome,
      setOpeningHome,
      setOpeningCopy,
      kept,
      tasks,
      task,
      held,
      reopened,
      markRead,
      seen,
      unreadSeen,
      showAll,
      opened,
      isOpen,
      foldAll,
      selectBot,
      selectTask,
      toggleShowAll,
      taskFor,
      keptUnread,
      markUnreadHere,
      markReadHere,
      forgetReadHere,
    ],
  );
}

export type SelectionModel = ReturnType<typeof useSelection>;
