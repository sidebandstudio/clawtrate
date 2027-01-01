// What Home and a bot's task list show, from the engine's state.
// Pure, so the unit tests cover it.

import {
  approvalHeadline,
  botMainConversation,
  gatewayBotHidden,
  gatewayStamp,
  listedBots,
  listedTasks,
  openServiceWaits,
  sameStamp,
  serviceWaitId,
  threadChip,
  tasksUnderBot,
  taskWithoutQuietLines,
  takesAnswer,
  updateNoticeScope,
  type Bot,
  type ClawtrateState,
  type SidebarPrefs,
  type Task,
  type ThreadLink,
  webAsk,
} from "@clawtrate/core";
import { teamPreview, teamSource, teamTitle } from "./presentation/bot-teams.ts";
import type { DraftPreview } from "./drafts.ts";
import { gatewayOwnsUnread, tasksCurrent, tasksToCome } from "./presentation/access.ts";
import { arrange, fromSidebar, type RosterPrefs } from "../../../packages/ui/src/arrangement.ts";
import {
  botLabel,
  botPreview,
  botTime,
  summarize,
  taskLabel,
  taskTime,
  TASK_WORDS,
} from "./presentation/summary.ts";
import { taskState, type RunState } from "../../../packages/ui/src/run-state.ts";
import { isUnread, unreadSeenOf, type SeenMap } from "../../../packages/ui/src/unread.ts";
import { sortTasksPinnedFirst } from "../../../packages/ui/src/task-menu.ts";
import { listedThreads } from "../../../packages/ui/src/thread-links.ts";
import { railTaskTitle } from "../../../packages/ui/src/rail-task-title.ts";
import { foldNeedsYou } from "../../../packages/ui/src/needs-you/fold.ts";
import { awayMachine, WORKS_ON_WORDS } from "../../../packages/ui/src/bots/works-on-words.ts";
import {
  aboutItsMac,
  macAsk,
  needsYouWords,
  ROW_CHARS,
  type NeedsYouRow,
} from "../../../packages/ui/src/needs-you/words.ts";
import { macControlTitle } from "../../../packages/ui/src/cards/mac-control-words.ts";
import { secretOver } from "../../../packages/ui/src/cards/placement.ts";
import { waitTitle } from "../../../packages/ui/src/cards/service-card-words.ts";
import { allowedOn, engineMachine } from "../../../packages/ui/src/format.ts";

export type BotRow = {
  bot: Bot;
  name: string;
  /** The bot's label pill (`identity.theme`), when it has one. */
  label: string | null;
  primary: boolean;
  time: string;
  preview: string;
  unread: boolean;
  state: RunState | null;
  /** The full name, label and time, including text that does not fit in the row. */
  spoken: string;
};

export type HomeModel = {
  pinned: BotRow[];
  rows: BotRow[];
  sections: Array<{ name: string; rows: BotRow[] }>;
  /** Hidden bots, apart at the foot: they keep working (F-027). */
  hidden: BotRow[];
};

/** No arrangement on the gateway: no pins, nothing hidden, the most recent activity first. */
const DEFAULT_PREFS: RosterPrefs = {
  pinned: [],
  hidden: [],
  sort: "recent",
  manual: [],
  sections: [],
};

/** A bot's task list that the gateway could not send. */
export const TASKS_FAILED = "Couldn't load tasks";

function rowTask(listed: Task, current: boolean, engine: boolean): Task {
  // What waits from Slack or Discord may be answered by now too, as Home leaves it out (`homeWork`).
  const { serviceWaits, ...rest } = listed;
  const task = serviceWaits && !current ? rest : listed;
  if (
    task.status === "waiting" &&
    current &&
    (task.waitingFor === "question" || (engine && task.waitingFor === "approval"))
  )
    return task;
  if (task.status === "waiting" || (!current && task.status === "running"))
    return { ...task, status: "idle" };
  return task;
}

/**
 * What this phone read, for unread: nothing on a connection that writes, where the gateway's
 * marks alone count, as the desktop's (`gatewayOwnsUnread`); else its own memory, past the quiet
 * lines the gateway vouches for, as the desktop's on a read-only connection (`unreadSeenOf`,
 * F-560, F-590).
 */
export function unreadSeenOnPhone(state: ClawtrateState, seen: SeenMap): SeenMap {
  return unreadSeenOf(seen, gatewayOwnsUnread(state.connection), state);
}

export function botRow(
  state: ClawtrateState,
  bot: Bot,
  seen: SeenMap,
  now: number,
  unreadSeen: SeenMap,
): BotRow {
  const known = state.tasksByBot[bot.id];
  const current = tasksCurrent(state);
  // A quiet line is not what the bot said: the preview is what came before it.
  const scope = updateNoticeScope(state);
  const tasks = (known ?? []).map((task) =>
    rowTask(
      taskWithoutQuietLines(
        task.isMain ? { ...task, title: bot.name } : task,
        state.transcripts[task.key],
        scope,
        state.quietTails?.[task.key],
      ),
      current,
      state.connection.engine === true,
    ),
  );
  const summary = summarize(tasks, seen, null, unreadSeen);
  // No list yet, and none to come until discovery is ready: no count to claim.
  const unknown = known === undefined && state.discovery.status !== "ready";
  const time = botTime(tasks, summary, now);
  const spoken = unknown
    ? [bot.name, bot.theme].filter(Boolean).join(", ")
    : botLabel(bot, tasksToCome(state) ? null : tasks.length, summary, {
        primary: bot.isDefault,
        label: bot.theme,
      });
  return {
    bot,
    name: bot.name,
    label: bot.theme,
    primary: bot.isDefault,
    time,
    preview:
      unknown && state.discovery.status === "error"
        ? TASKS_FAILED
        : unknown
          ? TASK_WORDS.loading
          : botPreview(tasks, summary, state.discovery.status === "loading"),
    unread: summary.unread,
    state: summary.state,
    spoken: time ? `${spoken}, ${time}` : spoken,
  };
}

/** Home keeps the gateway's order once someone has set one. */
export function homeArrangement(
  state: ClawtrateState,
  kept: string | null,
  arrangement: SidebarPrefs | null,
) {
  const prefs = arrangement
    ? fromSidebar(arrangement, arrangement.order.length ? "manual" : "recent")
    : DEFAULT_PREFS;
  return arrange(listedBots(state, kept), listedTasks(state, kept), prefs);
}

/** The same bots as Home, and only conversations confirmed on the current gateway. */
export function homeThreadList(state: ClawtrateState, kept: string | null) {
  const stamp = gatewayStamp(state.connection);
  const bots = listedBots(state, kept);
  const read = sameStamp(stamp, state.discovery.tasksRead);
  return {
    gatewayId: stamp.gatewayId,
    bots,
    read,
    tasks: read ? listedThreads(bots, state.tasksByBot) : [],
  };
}

/** Recheck against the list at the time of the press. An old chip cannot widen the list. */
export function openHomeThread(
  state: ClawtrateState,
  kept: string | null,
  link: ThreadLink,
  selectTask: (botId: string, key: string) => void,
): void {
  const { gatewayId, tasks } = homeThreadList(state, kept);
  const chip = threadChip(link, "", gatewayId, tasks);
  if (chip.state === "open") selectTask(chip.botId, chip.key);
}

/**
 * Home: pinned bots as tiles, then the rows, then the user's sections, in the
 * arrangement shown (`arrangement`: the gateway's for its user by default, or
 * this phone's own, components/BotActions.tsx).
 * Hidden bots are apart, for the foot. Not listed, as on the desktop (F-562), is
 * the gateway's own bot while another exists and "Show the gateway's own bot"
 * is off: it comes back while one of its tasks waits on the person, and stays
 * while the person keeps it (`kept`, `keptAfterOpening`).
 */
export function homeModel(
  state: ClawtrateState,
  seen: SeenMap,
  now: number,
  kept: string | null = null,
  arrangement: SidebarPrefs | null = state.sidebar?.prefs ?? null,
): HomeModel {
  const arranged = homeArrangement(state, kept, arrangement);
  const unreadSeen = unreadSeenOnPhone(state, seen);
  const row = (bot: Bot) => botRow(state, bot, seen, now, unreadSeen);
  return {
    pinned: arranged.pinned.map(row),
    rows: arranged.list.map(row),
    sections: arranged.sections.map((section) => ({
      name: section.name,
      rows: section.bots.map(row),
    })),
    hidden: arranged.hidden.map(row),
  };
}

/**
 * The bot Home keeps listed after the person opens `botId`, as the desktop keeps
 * the bot open (F-562): the gateway's own bot when the rule leaves it out, so
 * shown only because it waits, and the bot already kept when it is opened again.
 * A bot the switch lists isn't kept, so turning the switch off takes it off
 * Home. Opening another bot lets the kept one go.
 */
export function keptAfterOpening(
  state: Pick<ClawtrateState, "bots" | "showGatewayBot">,
  kept: string | null,
  botId: string,
): string | null {
  const opened = state.bots.find((bot) => bot.id === botId);
  const leftOut =
    opened !== undefined && gatewayBotHidden(opened, state.bots, state.showGatewayBot === true);
  return kept === botId || leftOut ? botId : null;
}

/** On the unfolded Duo the bot's own row comes before its tasks; pinned tasks come first. */
export function tasksForBotList(bot: Bot, tasks: readonly Task[], includeMain: boolean): Task[] {
  const listed = sortTasksPinnedFirst(tasksUnderBot(tasks));
  return includeMain
    ? [{ ...botMainConversation(bot.id, tasks), title: bot.name, pinned: false }, ...listed]
    : listed;
}

export const PROFILE_TASKS = 5;

/** A profile's first rows of a bot's tasks, and whether there are more; null until they are read. */
export function profileTasks(
  bot: Bot,
  tasks: readonly Task[] | undefined,
): { shown: Task[]; more: boolean } | null {
  if (tasks === undefined) return null;
  const all = tasksForBotList(bot, tasks, true);
  return { shown: all.slice(0, PROFILE_TASKS), more: all.length > PROFILE_TASKS };
}

export type TaskRow = {
  task: Task;
  title: string;
  /** Empty when the gateway gave the task no time. */
  time: string;
  state: RunState | null;
  unread: boolean;
  spoken: string;
};

/**
 * A bot's task rows, newest activity first, as the engine orders them. `unreadSeen` is what this
 * phone read, for unread (`unreadSeenOnPhone`).
 */
export function taskRows(
  tasks: Task[],
  seen: SeenMap,
  now: number,
  current = true,
  unreadSeen: SeenMap = seen,
  engine = false,
): TaskRow[] {
  return tasks.map((task) => taskRow(task, seen, now, current, unreadSeen, engine));
}

export function taskRow(
  task: Task,
  seen: SeenMap,
  now: number,
  current: boolean,
  unreadSeen: SeenMap,
  engine = false,
): TaskRow {
  const shown = rowTask(task, current, engine);
  const state = taskState(shown, seen, null);
  const unread = isUnread(task, unreadSeen);
  const time = task.updatedAt === null ? "" : taskTime(shown, now);
  const spoken = taskLabel(task, state, unread);
  return {
    task,
    title: task.title,
    time,
    state,
    unread,
    spoken: time ? `${spoken}, ${time}` : spoken,
  };
}

export type WorkRow = {
  bot: Bot;
  key: string;
  task: Task | null;
  chat?: Task;
  title: string;
  preview: string;
  /** "Waiting": a run waits for a machine that isn't connected, said in neutral text. */
  badge: "Working" | "Draft" | "Question" | "Approval" | typeof WORKS_ON_WORDS.waiting | null;
  unread: boolean;
  at: number;
  draft?: string;
  card?: string;
  question?: string | null;
  /** A waiting approval's call, shown under its plain words. */
  call?: string;
  /** What answering the request the engine says the task waits on changes. */
  change?: string;
  /** Its words hold an address or a search, already cut to fit: they show to their end. */
  whole?: true;
  /** The id of a request answered or closed since Home listed it: the row is quiet. */
  settled?: string;
};

export function homeWork(
  state: ClawtrateState,
  seen: SeenMap,
  drafts: ReadonlyMap<string, DraftPreview>,
) {
  const needs: WorkRow[] = [];
  const all: WorkRow[] = [];
  const current = tasksCurrent(state);
  const on = allowedOn(state.connection);
  const marks = unreadSeenOnPhone(state, seen);
  const tasks = Object.values(state.tasksByBot).flat();
  for (const bot of state.bots) {
    const key = `new:${bot.id}`;
    const fresh = drafts.get(key);
    if (fresh)
      all.push({
        bot,
        key,
        task: null,
        title: "New task",
        draft: fresh.text,
        preview: fresh.text,
        badge: "Draft",
        unread: false,
        at: fresh.at,
      });
    for (const task of state.tasksByBot[bot.id] ?? []) {
      const draft = drafts.get(task.key);
      const row: WorkRow = {
        bot,
        key: task.key,
        task,
        title: task.isMain ? bot.name : teamTitle(state.botTeams, task),
        ...(draft && { draft: draft.text }),
        preview: draft?.text ?? teamPreview(state, task),
        badge: draft
          ? "Draft"
          : current && task.status === "running"
            ? "Working"
            : current && task.status === "queued" && awayMachine(state.workMachines, task.waitsFor)
              ? WORKS_ON_WORDS.waiting
              : null,
        unread: isUnread(task, marks),
        at: Math.max(task.updatedAt ?? 0, draft?.at ?? 0),
      };
      all.push(row);
      // What waits from Slack or Discord, whatever the task's own status.
      if (current)
        for (const wait of openServiceWaits(task))
          needs.push({
            bot,
            key: task.key,
            task,
            title: row.title,
            preview: waitTitle(wait),
            badge: "Approval",
            unread: row.unread,
            at: wait.at,
            card: serviceWaitId(wait.seq),
          });
      const loaded = state.transcripts[task.key];
      const transcript = loaded?.status === "ready" ? loaded : null;
      if (current && task.status === "waiting" && task.waitingFor)
        row.badge = task.waitingFor === "approval" ? "Approval" : "Question";
      if (!current || !["waiting", "running", "queued"].includes(task.status)) continue;
      const chat = teamSource(tasks, task);
      const inTeam = !!(chat || task.teamChat);
      const cards = [
        ...(transcript?.questions ?? [])
          .filter(
            (card) =>
              card.status === "pending" &&
              (!inTeam || takesAnswer(card)) &&
              !secretOver(
                card,
                transcript?.runs.find((run) => run.id === card.runId),
              ),
          )
          .map((card) => ({
            card: card.id,
            badge: "Question" as const,
            at: card.createdAt ?? 0,
            preview: card.questions[0]?.question ?? "",
          })),
        ...(transcript?.approvals ?? [])
          .filter((card) => card.status === "pending" && (!inTeam || takesAnswer(card)))
          .map((card) => {
            const title = card.plugin?.title ?? "";
            const prompt = aboutItsMac(card) ? macAsk(title, on) : title;
            const control = card.action?.macControl !== undefined;
            const headline = card.action && !control ? approvalHeadline(card.action, prompt) : null;
            const web = webAsk(card.action, prompt);
            return {
              card: card.id,
              badge: "Approval" as const,
              at: card.createdAt ?? 0,
              preview: control
                ? macControlTitle(bot.name, engineMachine(state.connection))
                : (headline?.words ?? prompt),
              ...(headline && { call: web?.short(ROW_CHARS) ?? headline.call }),
              ...(web && { whole: true as const }),
            };
          }),
      ].sort((a, b) => a.at - b.at);
      const first = cards[0];
      const request = chat ? { ...row, title: teamTitle(state.botTeams, chat), chat } : { ...row };
      delete request.draft;
      const { asking } = task;
      const asked = asking && needsYouWords(askedRow(bot, task, asking), false, on);
      if (!first && (row.badge === "Question" || row.badge === "Approval")) {
        needs.push({
          ...request,
          preview: asked?.decision || (task.preview ?? ""),
          at: asking?.createdAt ?? task.waitingSince ?? task.updatedAt ?? 0,
          ...(asked?.change && { change: asked.change }),
          ...(asked?.whole && { whole: true }),
        });
      } else if (first) {
        row.badge ??= first.badge;
        for (const card of cards)
          needs.push({
            ...request,
            ...card,
            question: card.badge === "Question" ? card.card : null,
            ...(asked?.change && card.card === asking?.requestId && { change: asked.change }),
          });
      }
    }
  }
  needs.sort((a, b) => a.at - b.at);
  all.sort((a, b) => b.at - a.at);
  const waiting = new Set(needs.map((row) => row.key));
  const recent = all
    .filter(
      (row) =>
        !waiting.has(row.key) &&
        row.badge !== "Approval" &&
        row.badge !== "Question" &&
        !(row.task?.isMain && !row.preview && !row.badge && !row.unread),
    )
    .slice(0, 3);
  return { needs, recent, all };
}

const askedRow = (bot: Bot, task: Task, asking: NonNullable<Task["asking"]>): NeedsYouRow => ({
  asking,
  botId: bot.id,
  botName: bot.name,
  taskKey: task.key,
  taskTitle: railTaskTitle(task),
});

/**
 * Home's Needs you: the open rows, then those no longer waiting whose task is still listed, folded
 * as the Mac's rail folds them, open approvals first and never folded away.
 */
export function needsList(
  state: Pick<ClawtrateState, "bots" | "tasksByBot" | "connection" | "botTeams">,
  needs: readonly WorkRow[],
  settled: readonly NeedsYouRow[],
  unfolded: boolean,
) {
  const rows = [
    ...needs.map((row) => ({
      row,
      settled: false,
      asking: { kind: row.badge === "Approval" ? ("approval" as const) : ("question" as const) },
    })),
    ...settled.flatMap((each) => {
      const bot = state.bots.find((one) => one.id === each.botId);
      const task = state.tasksByBot[each.botId]?.find((one) => one.key === each.taskKey);
      if (!bot || !task) return [];
      const chat = teamSource(Object.values(state.tasksByBot).flat(), task);
      const { decision, whole } = needsYouWords(each, true, allowedOn(state.connection));
      const row: WorkRow = {
        bot,
        key: task.key,
        task,
        ...(chat && { chat }),
        title: task.isMain ? bot.name : teamTitle(state.botTeams, chat ?? task),
        preview: decision,
        ...(whole && { whole }),
        badge: null,
        unread: false,
        at: each.asking.createdAt,
        settled: each.asking.requestId,
      };
      return [{ row, settled: true, asking: each.asking }];
    }),
  ];
  const { shown, hidden, folds } = foldNeedsYou(rows, unfolded);
  return { shown: shown.map((each) => each.row), hidden, folds };
}

export function newTaskBots(state: ClawtrateState, pins: Bot[], last: string | null) {
  const pinned = new Set(pins.map((bot) => bot.id));
  const used = (bot: Bot) => summarize(state.tasksByBot[bot.id] ?? [], {}, null).latestAt ?? 0;
  const others = state.bots.filter((bot) => !pinned.has(bot.id)).sort((a, b) => used(b) - used(a));
  return {
    bots: [...pins, ...others],
    preset: state.bots.find((bot) => bot.id === last) ?? pins[0] ?? state.bots[0],
  };
}
