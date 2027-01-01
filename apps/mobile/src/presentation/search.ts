// What the iPhone's search screen shows (docs/design/search.md, sections 7 to 12): for the chosen
// scope, the groups that found something in section 5's order, each row's lines and accessible
// name, the lines under a group or a row, the status lines and what the live region says. The
// rules are the desktop's (`packages/ui/src/search/rules.ts`); this module chooses what a phone
// scope shows and cuts. Every name, title, snippet, address and gateway message is scrubbed of
// the credentials this phone holds before anything matches or draws it, a snippet or a title the
// gateway or core cut also of a credential's piece at its edges (`redactExcerpt`), and the status
// lines once, before they are drawn or said. A view is drawn for one connection (`from`): what the
// gateway answered on another is never in it, and another gateway's view is empty until Search
// has started again for it.

import { generationOf } from "../host/secrets.ts";
import { createKept } from "./kept.ts";
import { teamTitle } from "./bot-teams.ts";
import type { DraftPreview } from "../drafts.ts";
import {
  botMainConversationKey,
  listedBots,
  listedTasks,
  tasksUnderBot,
  type ClawtrateState,
  type ConnectionState,
  type SidebarPrefs,
  type Task,
} from "@clawtrate/core";
import { botsToldApart } from "../../../../packages/ui/src/connections/bot-words.ts";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import {
  gatewayLabel,
  engineMachine,
  joinNames,
  rowTime,
  stampTime,
} from "../../../../packages/ui/src/format.ts";
import { railTaskTitles } from "../../../../packages/ui/src/rail-task-title.ts";
import {
  findIn,
  findNamed,
  indexLinks,
  nameRank,
  rankRows,
} from "../../../../packages/ui/src/search/match.ts";
import {
  announcement,
  botRowName,
  FIRST_ROWS,
  goneLine,
  GROUP_WORD,
  hitSender,
  hitTitle,
  isDrawn,
  linkRefusedLine,
  linkRowName,
  messageRowName,
  messageSender,
  messagesGroup,
  newestFirst,
  olderGroup,
  wholeReply,
  openedSaid,
  SEARCH_WORDS,
  searchStatus,
  snippetText,
  taskRowName,
  unheldLine,
  type GroupFacts,
  type GroupId,
  type MessagesAction,
  type MessagesState,
  type OpeningHit,
} from "../../../../packages/ui/src/search/rules.ts";
import { withoutSaidErrors } from "../../../../packages/ui/src/live.ts";
import { liveRead } from "../../../../packages/ui/src/task-model.ts";
import { unreadKey, unreadReplies, type SeenMap } from "../../../../packages/ui/src/unread.ts";
import { TASKS_FAILED, unreadSeenOnPhone } from "../lists.ts";
import { arrangementPlace } from "./bot-actions.ts";
import { LIST_WORDS, TASK_WORDS } from "./summary.ts";
import { tasksToCome } from "./access.ts";
import { filesGroup } from "../../../../packages/ui/src/search/files.ts";
import type { Read } from "../../../../packages/ui/src/routines/read.ts";
import { routineList } from "./routines.ts";
import { isNotAvailable, notAvailableWords } from "../not-available.ts";
import {
  asksMessages,
  sameConnection,
  switchedGateway,
  type Scope,
  type SearchState,
} from "../search.ts";
import { scrubText } from "./action-details.ts";

/**
 * What this phone's chat draws of a task's history: all of it but a failed run's error row, which
 * its card says, as the desktop's does (`withoutSaidErrors`).
 */
export const drawnHere = withoutSaidErrors;

/** The phone's own words for its search. */
export const SEARCH_SCREEN_WORDS = {
  /** The round button at Home's top right, and the field's name and placeholder. */
  search: "Search",
  cancel: "Cancel",
  back: "Back to Search",
  unreadNotOn: (on: string) =>
    `Unread tasks on ${on} aren't shown. Clawtrate isn't connected to it.`,
  notSearchedOn: (on: string) => `${on} wasn't searched. Clawtrate isn't connected to it.`,
} as const;

/** The scope bar, in order. */
export const SCOPES: ReadonlyArray<{ id: Scope; label: string }> = [
  { id: "all", label: "All" },
  { id: "messages", label: "Messages" },
  { id: "bots", label: "Bots" },
  { id: "unread", label: "Unread" },
];

/** The groups each scope shows, in section 5's order. Tasks and Links sit in Messages. */
export const SCOPE_GROUPS: Readonly<Record<Scope, readonly GroupId[]>> = {
  all: ["bots", "apps", "tasks", "messages", "files", "links", "routines"],
  messages: ["tasks", "messages", "links"],
  bots: ["bots"],
  unread: ["tasks"],
};

/** The scope "See all" chooses for a group in All. */
const SCOPE_OF: Partial<Record<GroupId, Scope>> = {
  bots: "bots",
  tasks: "messages",
  messages: "messages",
  links: "messages",
};

/** Rows each group shows in All before "See all". */
export const ALL_ROWS = 3;

const GROUP_NAME: Partial<Record<GroupId, string>> = {
  bots: "Bots",
  apps: "Apps",
  tasks: "Tasks",
  messages: "Messages",
  links: "Links",
  files: "Files",
  routines: "Routines",
};

/** A message result being opened, and what reading its task's history found so far. */
export type Opening = {
  rowKey: string;
  hit: OpeningHit;
  /** What the app's announcer says once it opens. */
  said: string;
  status: "loading" | "failed" | "earlier" | "missing" | "gone";
  line: string | null;
  generation: number;
  /** The connection its row was drawn for: it opens only while core's is still that one. */
  from: ConnectionState;
  /** Try again's read has not begun: the failed history still shown says nothing yet. */
  reread: boolean;
  /** The row whose settled chat is being reopened, or couldn't be: Try again presses it again. */
  reopens?: SearchRow;
};

type ShownGroup = GroupId | "unread";

/** Another connected computer, whose bots, chats and unread tasks are listed too. */
export type Elsewhere = Pick<
  SearchInput,
  "state" | "seen" | "local" | "redact" | "redactExcerpt"
> & {
  /** Its runtime's. */
  generation: number;
  on: string;
};
/** A bot there, or one of its chats. */
export type AwayPlace = { machine: number; botId: string; key?: string };

export type SearchPlace =
  | { kind: "file"; botId: string; path: string }
  | { kind: "routine"; botId: string; id: string };

/** What touching a row does. */
export type SearchOpen =
  | SearchPlace
  | { kind: "files"; bots: string[] }
  | { kind: "routines" }
  | { kind: "app"; id: string }
  | { kind: "bot"; botId: string }
  | ({ kind: "away" } & AwayPlace)
  /** `settled`: the title of a settled chat, which is reopened first. */
  | { kind: "task"; botId: string; key: string; settled?: string }
  | { kind: "message"; hit: OpeningHit; said: string; settled?: string }
  | { kind: "messages"; action: MessagesAction }
  | { kind: "older" }
  | { kind: "more-settled" }
  | { kind: "show-all"; group: ShownGroup }
  | { kind: "see-all"; scope: Scope }
  | { kind: "latest" }
  | { kind: "retry-open" };

export type SearchRow = {
  key: string;
  unreadKey?: string;
  kind: "bot" | "app" | "task" | "message" | "link" | "file" | "routine" | "action";
  /** The avatar's bot, for a bot, task or message row. */
  botId: string | null;
  /** The computer of a bot or chat on another one, which draws its avatar. */
  away?: Elsewhere;
  first: string;
  /** Where the phone itself found the query in `first`. */
  mark: [number, number] | null;
  /** A message's sender, beside its task title. */
  sender?: string;
  /** A message's or task's time, after its sender or bot name. */
  time?: string;
  /** A link's whole address, under its host. */
  address: string | null;
  second: string | null;
  /** The row read whole: what it is and where it leads, and its line when it has one. */
  spoken: string;
  note: { text: string; tone?: "danger" } | null;
  open: SearchOpen;
};

export type SearchSection = { line: string | null; tone?: "danger"; rows: SearchRow[] };

export type SearchGroup = Omit<GroupFacts, "sections" | "actions"> & {
  /** "Messages · 25", and how it is read. */
  heading: string;
  spoken: string;
  sections: SearchSection[];
  actions: SearchRow[];
};

export type SearchView = {
  /** The connection every row was drawn for: a row opens only while core's is still that one. */
  from: ConnectionState;
  groups: SearchGroup[];
  status: string[];
  /** Results in the chosen scope. */
  found: number;
  /** A source the scope shows has not answered. */
  pending: boolean;
  /** What the live region says once nothing is pending. */
  said: string;
};

export type SearchInput = {
  seen: SeenMap;
  local: SidebarPrefs | null;
  drafts?: ReadonlyMap<string, DraftPreview>;
  query: string;
  scope: Scope;
  state: ClawtrateState;
  /** The bot kept on Home (F-562). */
  kept: string | null;
  /** With several computers: this one's name, beside a bot's and in a sentence. */
  here?: { on: string; inside: string };
  elsewhere?: readonly Elsewhere[];
  /** The names of the others that aren't connected. */
  unreached?: readonly string[];
  messages: MessagesState;
  files?: SearchState["files"];
  routineRead?: Read<void>;
  /** The connection `messages` belongs to (`SearchState.on`). */
  on: ConnectionState;
  /** Groups whose "Show all" was chosen. */
  shown: ReadonlySet<ShownGroup>;
  opening: Opening | null;
  now: number;
  redact: (text: string) => string;
  /** `redact` for a text the gateway or core cut, with a credential's piece at its edges. */
  redactExcerpt: (text: string) => string;
};

const action = (key: string, label: string, open: SearchOpen): SearchRow => ({
  key,
  kind: "action",
  botId: null,
  first: label,
  mark: null,
  address: null,
  second: null,
  spoken: label,
  note: null,
  open,
});

// A tap can reach the store before the phone draws the next list.
export function unreadTasks(
  state: ClawtrateState,
  kept: string | null,
  seen: SeenMap,
  local: SidebarPrefs | null,
) {
  const from = state.connection;
  if (
    from.status !== "connected" ||
    state.discovery.status !== "ready" ||
    (from.engine && !liveRead(state.discovery.tasksRead, from))
  )
    return null;
  const { synced } = arrangementPlace(state.sidebar, canOperate(from), from.gatewayId, from.engine);
  const hidden = (synced ? (state.sidebar?.prefs ?? local) : local)?.hidden;
  const listed = listedBots(state, kept).filter((bot) => !hidden?.includes(bot.id));
  return unreadReplies(listed, state, unreadSeenOnPhone(state, seen), null).map(({ task }) => task);
}

/** Why a connected computer's tasks can't be listed. */
const tasksWait = ({ discovery }: ClawtrateState, on?: string) =>
  discovery.status !== "error"
    ? TASK_WORDS.loading
    : on === undefined
      ? TASKS_FAILED
      : `${TASKS_FAILED} on ${on}`;

type Named = Pick<ClawtrateState, "tasksByBot" | "bots"> & {
  botTeams?: ClawtrateState["botTeams"];
};
const titled = new WeakMap<Named["tasksByBot"], { from: Named; byKey: Map<string, Task> }>();
// Search draws again on every key, and telling team chats apart compares each with the others.
function titledTasks({ tasksByBot, bots, botTeams }: Named) {
  const last = titled.get(tasksByBot);
  if (last && last.from.bots === bots && last.from.botTeams === botTeams) return last.byKey;
  const byKey = new Map(
    Object.values(tasksByBot).flatMap((list) => {
      const titleOf = railTaskTitles(list, bots, botTeams);
      return list.map((task) => [task.key, { ...task, title: titleOf(task) }] as const);
    }),
  );
  titled.set(tasksByBot, { from: { tasksByBot, bots, botTeams }, byKey });
  return byKey;
}

export function searchView(input: SearchInput, titles = createKept<Task, string>()): SearchView {
  // On the engine, the machine searched.
  const engine = input.here?.inside ?? engineMachine(input.state.connection);
  const { query, scope, state, kept, on, redact, redactExcerpt, now } = input;
  const from = state.connection;
  // Another gateway's search starts empty, from the moment core's connection names it.
  if ((!query && scope !== "unread") || switchedGateway(on, from))
    return { from, groups: [], status: [], found: 0, pending: false, said: "" };
  const mine = scope === "unread" ? unreadTasks(state, kept, input.seen, input.local) : undefined;
  if (mine === null && !input.here) {
    const said = from.status !== "connected" ? "Connect to see unread tasks." : tasksWait(state);
    return { from, groups: [], status: [said], found: 0, pending: false, said };
  }
  const unread = mine ?? (scope === "unread" ? [] : undefined);
  const namesOf = ({ bots }: ClawtrateState, redact: SearchInput["redact"]) =>
    new Map((unread ? botsToldApart(bots) : bots).map((bot) => [bot.id, redact(bot.name)]));
  const elsewhere = (input.elsewhere ?? []).map((away) => ({
    away,
    names: namesOf(away.state, away.redact),
    tasks: unread
      ? unreadTasks(away.state, null, away.seen, away.local)
      : Object.values(listedTasks(away.state, null)).flatMap(tasksUnderBot),
  }));
  const lookedAt = !!mine || elsewhere.some(({ tasks }) => tasks);
  const waits = new Set([
    ...(mine === null
      ? [
          from.status === "connected"
            ? tasksWait(state, engine)
            : SEARCH_SCREEN_WORDS.unreadNotOn(engine!),
        ]
      : []),
    ...elsewhere.flatMap(({ away, tasks }) =>
      tasks && away.state.discovery.status !== "error" ? [] : [tasksWait(away.state, away.on)],
    ),
    ...(input.unreached ?? []).map(SEARCH_SCREEN_WORDS[unread ? "unreadNotOn" : "notSearchedOn"]),
  ]);
  // What the gateway answered on another connection is gone before anything is drawn for this
  // one; Search asks again for it.
  const messages: MessagesState =
    input.messages.status === "idle" || sameConnection(on, from)
      ? input.messages
      : { status: from.status === "connected" ? "searching" : "offline" };
  const botNames = namesOf(state, redact);
  const botName = (id: string) => botNames.get(id) ?? redact(id);
  const taskByKey = unread
    ? titledTasks(state)
    : new Map(
        Object.values(state.tasksByBot).flatMap((list) => list.map((task) => [task.key, task])),
      );
  const mainKey = (botId: string) => botMainConversationKey(botId, state.tasksByBot[botId]);
  const listed = listedBots(state, kept);
  // Unread says for itself which computers' tasks aren't there (`waits`).
  const discoveryFailed = !unread && state.discovery.status === "error";
  // More of its tasks are found as they come, so nothing is said not to be there until then.
  const toCome = mine !== null && tasksToCome(state);
  const online = from.status === "connected";
  const shows = SCOPE_GROUPS[scope];
  const cutShort = toCome && !online && shows.includes("tasks");
  const asks = asksMessages(scope);
  const groups: Array<SearchGroup & { searching: boolean }> = [];
  const facts = (
    id: GroupId,
    body: Pick<SearchGroup, "count" | "partial" | "lines" | "tone" | "sections" | "actions"> & {
      searching?: boolean;
    },
  ) => {
    const name = GROUP_NAME[id]!;
    groups.push({
      id,
      name,
      heading: body.count > 0 ? `${name} · ${body.count}${body.partial ? "+" : ""}` : name,
      spoken: body.count > 0 ? `${name}, ${body.partial ? "at least " : ""}${body.count}` : name,
      ...body,
      searching: body.searching ?? false,
    });
  };

  // Named by the query itself first, then with its words, so "See all" never hides that one.
  const ranked = (rows: readonly SearchRow[]) =>
    rankRows(rows.map((row) => ({ row, ...nameRank(row.first, query) }))).map(({ row }) => row);

  if (shows.includes("bots")) {
    const rows = listed.flatMap((bot): SearchRow[] => {
      const name = botName(bot.id);
      const mark = findNamed(name, query);
      if (!mark) return [];
      const label = bot.theme ? redact(bot.theme) : null;
      return [
        {
          key: `bot:${bot.id}`,
          kind: "bot",
          botId: bot.id,
          first: name,
          mark,
          address: null,
          second: label,
          spoken: botRowName({ name, theme: label }),
          note: null,
          open: { kind: "bot", botId: bot.id },
        },
      ];
    });
    for (const { away, names } of elsewhere)
      for (const bot of listedBots(away.state, null)) {
        const { generation: machine, on, redact } = away;
        const name = names.get(bot.id)!;
        const mark = findNamed(name, query);
        if (!mark) continue;
        const label = bot.theme ? redact(bot.theme) : null;
        rows.push({
          key: `bot:${machine}:${bot.id}`,
          kind: "bot",
          botId: bot.id,
          away,
          first: name,
          mark,
          address: null,
          second: label ? `${label} · ${on}` : on,
          spoken: `${botRowName({ name, theme: label })}, on ${on}`,
          note: null,
          open: { kind: "away", machine, botId: bot.id },
        });
      }
    facts("bots", {
      count: rows.length,
      lines: discoveryFailed
        ? [engine === undefined ? SEARCH_WORDS.botsStale : SEARCH_WORDS.botsStaleOn(engine)]
        : [],
      sections: [{ line: null, rows: ranked(rows) }],
      actions: [],
    });
  }

  if (shows.includes("apps")) {
    const rows = (state.apps ?? []).flatMap((app): SearchRow[] => {
      if (!app.saved) return [];
      const name = redact(app.name);
      const mark = findNamed(name, query);
      if (!mark) return [];
      const second = botNames.get(app.botId) ?? null;
      return [
        {
          key: `app:${app.id}`,
          kind: "app",
          botId: null,
          first: name,
          mark,
          address: null,
          second,
          spoken: second ? `App ${name}, ${second}` : `App ${name}`,
          note: null,
          open: { kind: "app", id: app.id },
        },
      ];
    });
    facts("apps", {
      count: rows.length,
      lines: [],
      sections: [{ line: null, rows: ranked(rows) }],
      actions: [],
    });
  }

  if (shows.includes("tasks")) {
    const generation = generationOf(redact);
    const tasks = unread ?? Object.values(listedTasks(state, kept)).flatMap(tasksUnderBot);
    const all: Array<{ task: Task; there?: Omit<(typeof elsewhere)[number], "tasks"> }> = [
      ...tasks.map((task) => ({ task })),
      ...elsewhere.flatMap(({ tasks, ...there }) => (tasks ?? []).map((task) => ({ task, there }))),
    ];
    // Oldest first over every computer, as each one's own are.
    if (unread && elsewhere.length)
      all.sort((a, b) => (a.task.updatedAt ?? Infinity) - (b.task.updatedAt ?? Infinity));
    const rows = all.flatMap(({ task, there }): SearchRow[] => {
      const away = there?.away;
      const named = !away
        ? taskByKey.get(task.key)!
        : unread
          ? titledTasks(away.state).get(task.key)!
          : task;
      // Scrubbing every title there on each key would be slow, so only those that may match are.
      if (away && !unread && !findNamed(teamTitle(away.state.botTeams, named), query)) return [];
      // Core cuts a title, perhaps through a credential, so its edges are scrubbed too.
      const title = away
        ? away.redactExcerpt(teamTitle(away.state.botTeams, named))
        : titles(named, generation, [redactExcerpt, state.botTeams], () =>
            redactExcerpt(teamTitle(state.botTeams, named)),
          );
      const mark = findNamed(title, query);
      const bot = there?.names.get(task.botId) ?? botName(task.botId);
      if (query && !mark && (scope !== "unread" || !findNamed(bot, query))) return [];
      const when =
        unread && task.routine ? stampTime(task.routine.at, now) : rowTime(task.updatedAt, now);
      const draft = away ? undefined : input.drafts?.get(task.key);
      const on = away?.on ?? (unread && input.here?.on);
      const line = (owner: string) =>
        draft ? `${owner} · Draft ${redactExcerpt(draft.text)}` : owner;
      const { botId, key } = task;
      return [
        {
          key: away ? `task:${away.generation}:${key}` : `task:${key}`,
          ...(unread && {
            unreadKey: unreadKey(task, away ? `${away.generation}` : state.botHomeId),
          }),
          kind: "task",
          botId,
          ...(away && { away }),
          first: title,
          mark,
          address: null,
          second: line(on ? `${bot} · ${on}` : bot),
          time: when,
          spoken: taskRowName(title, line(on ? `${bot} on ${on}` : bot), when),
          note: null,
          open: away
            ? { kind: "away", machine: away.generation, botId, key }
            : { kind: "task", botId, key },
        },
      ];
    });
    const answer = asks && messages.status === "done" ? messages : null;
    const settled = (answer?.reply.settled ?? [])
      .filter((task) => !task.cantChange && !taskByKey.has(task.key))
      .flatMap(({ key, botId, title: named, updatedAt }): SearchRow[] => {
        const title = redactExcerpt(named);
        // The engine matched the title before it was scrubbed.
        const mark = findNamed(title, query);
        if (!mark) return [];
        const when = rowTime(updatedAt, now);
        const second = `${botName(botId)} · ${SEARCH_WORDS.settled}`;
        return [
          {
            key: `task:${key}`,
            kind: "task",
            botId,
            first: title,
            mark,
            address: null,
            second,
            time: when,
            spoken: taskRowName(SEARCH_WORDS.settledTitle(title), botName(botId), when),
            note: null,
            open: { kind: "task", botId, key, settled: title },
          },
        ];
      });
    // Unread lists a computer's tasks only once they are all there.
    const awayToCome =
      waits.has(TASK_WORDS.loading) || elsewhere.some(({ away }) => tasksToCome(away.state));
    const more = answer?.reply.settledNext && answer.settledMore !== "loading";
    facts("tasks", {
      count: rows.length + settled.length,
      partial: toCome || awayToCome || !!answer?.reply.settledNext,
      lines: [
        ...(discoveryFailed ? [SEARCH_WORDS.tasksStale] : []),
        ...(answer?.settledMore === "failed" ? [SEARCH_WORDS.settledFailed] : []),
      ],
      sections: [{ line: null, rows: [...(unread ? rows : ranked(rows)), ...ranked(settled)] }],
      actions: more
        ? [action("tasks:more", SEARCH_WORDS.moreSettled, { kind: "more-settled" })]
        : [],
      searching: (toCome && online) || awayToCome || answer?.settledMore === "loading",
    });
  }

  const listedKeys = messages.status === "done" ? messages.listed : new Set<string>();
  const older = asks ? olderGroup(messages) : null;
  const reply =
    asks && messages.status === "done" && !messages.each
      ? wholeReply(messages.reply, messages.older)
      : null;
  const below = older?.below;
  if (shows.includes("messages")) {
    const group = messagesGroup(
      messages.status === "done" && messages.older && reply ? { ...messages, reply } : messages,
      listed.map((bot) => bot.id),
      botName,
    );
    if (group.drawn === "searching")
      facts("messages", { count: 0, lines: [], sections: [], actions: [], searching: true });
    else if (group.drawn === "yes")
      facts("messages", {
        count: group.count,
        partial: group.partial || !!reply?.searchedTo,
        lines: group.lines.map(redact),
        ...(group.tone ? { tone: group.tone } : {}),
        sections: group.sections.map((section) => ({
          line: section.line === null ? null : redact(section.line),
          ...(section.tone ? { tone: section.tone } : {}),
          rows: newestFirst(section.hits).map((hit): SearchRow => {
            const bot = botName(hit.botId);
            const task = taskByKey.get(hit.sessionKey);
            const source = hit.teamAnswerIn ? taskByKey.get(hit.teamAnswerIn) : undefined;
            const team = source?.teamChat ? source : undefined;
            const started = task?.askedFromChat ?? task?.startedBy?.fromKey;
            const fallback =
              !team &&
              !toCome &&
              (hit.teamAnswerIn ||
                (hit.role === "assistant" &&
                  hit.teamAnswerIn === undefined &&
                  started &&
                  taskByKey.get(started)?.teamChat))
                ? `Opens in ${bot}’s task. The team message couldn't be located.`
                : null;
            const destination = team ?? task;
            const title = destination?.teamChat
              ? redactExcerpt(teamTitle(state.botTeams, destination))
              : hit.sessionKey === mainKey(hit.botId)
                ? bot
                : redactExcerpt(hitTitle(task, section.reply, hit.sessionKey));
            const settled = !task && hit.settled === true;
            const when = rowTime(hit.timestamp, now);
            // Scrubbed as the gateway sent it, before its white space is made one.
            const scrubbed = redactExcerpt(hit.snippet);
            const snippet = hit.plain ? scrubbed : snippetText(scrubbed);
            const found = hitSender(hit, botName);
            // With a team, a person's name is scrubbed as the snippet is, shown and heard.
            const sender =
              typeof found === "object" && hit.fromBot === undefined
                ? { ...found, name: redactExcerpt(found.name), inside: redactExcerpt(found.inside) }
                : found;
            return {
              key: `message:${hit.sessionKey}:${hit.messageId}`,
              kind: "message",
              botId: hit.botId,
              first: title,
              mark: null,
              sender: messageSender(sender, bot) + (settled ? ` · ${SEARCH_WORDS.settled}` : ""),
              time: when,
              address: null,
              second: snippet,
              spoken: [
                messageRowName(
                  settled ? SEARCH_WORDS.settledTitle(title) : title,
                  sender,
                  bot,
                  hit.timestamp,
                  snippet,
                ),
                fallback,
              ]
                .filter(Boolean)
                .join(". "),
              note: fallback ? { text: fallback } : null,
              open: team
                ? { kind: "task", key: team.key, botId: team.botId }
                : {
                    kind: "message",
                    hit: {
                      key: hit.sessionKey,
                      botId: hit.botId,
                      messageId: hit.messageId,
                      timestamp: hit.timestamp,
                      sessionId: hit.sessionId,
                      wasListed: listedKeys.has(hit.sessionKey),
                    },
                    said: openedSaid(title, sender, bot, hit.timestamp),
                    ...(settled && { settled: title }),
                  },
            };
          }),
        })),
        actions: [
          ...group.actions.map((each) =>
            action(each.key, redact(each.label), { kind: "messages", action: each }),
          ),
          ...(below?.action.after
            ? [action("messages:older", below.action.label, { kind: "older" })]
            : []),
        ],
        searching: group.searching || !!older?.searching || !!older?.reading,
      });
  }

  const all = scope === "all" && sameConnection(on, from);
  const names = new Map((all ? botsToldApart(listed) : []).map((bot) => [bot.id, bot.name]));
  const owner = (id: string) => redact(names.get(id) ?? id);
  if (all && input.files && input.files !== "unavailable") {
    const group = filesGroup(input.files, [...names.keys()], owner, engine);
    const rows = group.rows.map(({ key, first, second, spoken, open }): SearchRow => ({
      key,
      kind: open.kind,
      botId: open.botId,
      first: redact(first),
      mark: null,
      second: redact(second),
      spoken: redact(spoken),
      note: null,
      address: null,
      open,
    }));
    facts("files", {
      count: rows.length,
      lines: group.lines.map(redact),
      sections: [{ line: null, rows }],
      actions: group.actions.map((each) => action(each.key, redact(each.label), each.open)),
      searching: group.searching,
    });
  }

  if (shows.includes("links")) {
    const ordinals = new Map<string, number>();
    const rows = indexLinks(state.transcripts, drawnHere).flatMap((link): SearchRow[] => {
      const messageKey = `link:${link.sessionKey}:${link.messageId}`;
      const ordinal = ordinals.get(messageKey) ?? 0;
      ordinals.set(messageKey, ordinal + 1);
      // Scrubbed as an action's text is (`scrubText`), so an address that carries a credential
      // percent-encoded goes whole before it is matched, drawn or said.
      const address = scrubText(link.address, redact);
      if (!findIn(address, query)) return [];
      const task = taskByKey.get(link.sessionKey);
      const botId = task?.botId ?? link.sessionKey.split(":")[1] ?? "";
      const title =
        link.sessionKey === mainKey(botId)
          ? botName(botId)
          : redactExcerpt(task?.title ?? link.sessionKey);
      return [
        {
          key: `${messageKey}:${ordinal}`,
          kind: "link",
          botId: null,
          first: link.host === null ? address : redact(link.host),
          mark: null,
          address,
          second: `${title} · ${botName(botId)}`,
          spoken: linkRowName({ address, refused: link.refused }, title),
          note: link.refused ? { text: linkRefusedLine(link.refused) } : null,
          open: {
            kind: "message",
            hit: {
              key: link.sessionKey,
              botId,
              messageId: link.messageId,
              timestamp: null,
              sessionId: task?.sessionId ?? null,
              wasListed: task !== undefined,
            },
            said: openedSaid(title, link.role, botName(botId), null),
          },
        },
      ];
    });
    facts("links", {
      count: rows.length,
      lines: [],
      sections: [{ line: null, rows }],
      actions: [],
    });
  }

  let routinesUnavailable = false;
  if (
    all &&
    from.status === "connected" &&
    (input.routineRead || state.routines.status !== "idle")
  ) {
    const { routines } = state;
    const ready = routines.status === "loaded" && routines.listedOn === from.hello;
    const read = input.routineRead;
    const list = routineList(
      {
        ...routines,
        routines: routines.routines.filter((routine) => names.has(routine.botId)),
        ...(!ready && read?.status === "error" && { status: "error", error: read.error }),
      },
      null,
      { status: "loading" },
      undefined,
      engine,
    );
    const error = read?.status === "loading" ? null : list.error;
    routinesUnavailable = isNotAvailable(error?.reason);
    const rows = ready
      ? list.rows.flatMap(({ id, botId, name, enabled }): SearchRow[] => {
          const first = redactExcerpt(name);
          const mark = findNamed(first, query);
          if (!mark) return [];
          const bot = owner(botId);
          const status = enabled ? "On" : "Off";
          return [
            {
              key: `routine:${id}`,
              kind: "routine",
              botId,
              first,
              mark,
              second: `${bot} · ${status}`,
              spoken: `Routine ${first}, ${bot}, ${status.toLowerCase()}. Opens routine.`,
              note: null,
              address: null,
              open: { kind: "routine", botId, id },
            },
          ];
        })
      : [];
    if (!routinesUnavailable)
      facts("routines", {
        count: rows.length,
        lines: error ? [error.text] : [],
        ...(error && { tone: "danger" }),
        sections: [{ line: ready && list.omitted ? redact(list.omitted) : null, rows }],
        actions: error
          ? [action("routines:retry", SEARCH_WORDS.tryAgain, { kind: "routines" })]
          : [],
        searching: !ready && !error,
      });
  }

  const pending = groups.some((group) => group.searching);
  const sources = scope === "all" ? "Messages, files and routines" : "Messages";
  // Once, before they are drawn or said: "No results for …" holds the query as typed.
  const status = searchStatus({
    query,
    pending,
    groups,
    firstReply: reply,
    readsOn: !!older,
    saysHowFar:
      !!below ||
      cutShort ||
      (unread && !lookedAt) ||
      (asks && messages.status === "done" && !!messages.reply.settledNext),
    discoveryFailed,
    connected: state.connection.status === "connected",
    notSearched: asks && !engine ? sources : null,
    where: engine,
    gatewayName: gatewayLabel(state.connection.gatewayUrl),
  }).map(redact);
  if (cutShort) status.push(LIST_WORDS.partial);
  if (input.here && engine && asks && online && !pending) {
    const searched = [
      "messages",
      ...(all && input.files && input.files !== "unavailable" ? ["files"] : []),
      ...(all && !routinesUnavailable ? ["routines"] : []),
    ];
    status.push(redact(SEARCH_WORDS.onlyOn(engine, joinNames(searched))));
  }
  if (below && !older.reading) status.push(below.line || below.action.label);
  if (engine && asks && from.status !== "connected")
    status.push(redact(SEARCH_WORDS.notConnectedOn(engine, sources)));
  if (
    all &&
    engine &&
    from.status === "connected" &&
    !from.canOperate &&
    query.length >= 2 &&
    listed.length
  )
    status.push("This device can't search files.");
  if (all && input.files === "unavailable") status.push(notAvailableWords("File search"));
  if (routinesUnavailable) status.push(notAvailableWords("Routines", true));
  const drawn = groups.filter(isDrawn).map((group) => withOpening(cut(group, input), input));
  if (unread && !query && !drawn.length && !pending && lookedAt) status.push("No unread tasks.");
  if (!query || !pending) status.push(...waits);
  return {
    from,
    groups: drawn,
    status,
    found: groups.reduce((sum, group) => sum + group.count, 0),
    pending,
    said: announcement(drawn, status),
  };
}

/**
 * Why a message result can't open on the phone, or null: its bot no longer listed, its task's
 * conversation replaced, or its task not under that bot in this device's task list, said in the
 * list's words. The desktop opens a task its list leaves out (F-563); the phone opens a task only
 * from its list, where Back and its chat can find it, so it says so instead.
 */
export function placeLine(
  state: Pick<ClawtrateState, "bots" | "tasksByBot" | "discovery">,
  botName: (id: string) => string,
  hit: Pick<OpeningHit, "botId" | "key" | "sessionId" | "wasListed">,
): string | null {
  const gone = goneLine(state, botName, hit.botId, hit.key, hit.sessionId);
  if (gone) return gone;
  const tasks = Object.hasOwn(state.tasksByBot, hit.botId) ? state.tasksByBot[hit.botId]! : [];
  if (!hit.wasListed && hit.key === botMainConversationKey(hit.botId, tasks)) return null;
  const unheld = unheldLine({ tasksByBot: { [hit.botId]: tasks } }, hit.key, hit.wasListed);
  return unheld && tasksToCome(state) ? TASK_WORDS.stillLoading : unheld;
}

/**
 * A group's first rows and the action that shows the rest: in All, its first 3 and "See all",
 * which chooses its scope; in a scope, its first 5 and "Show all", in place (search.md §7, §11).
 */
function cut(group: SearchGroup, { scope, shown, messages }: SearchInput): SearchGroup {
  const total = group.sections.reduce((sum, section) => sum + section.rows.length, 0);
  const added = group.id === "messages" && messages.status === "done" ? (messages.added ?? 0) : 0;
  const first = (scope === "all" ? ALL_ROWS : FIRST_ROWS) + added;
  const key = scope === "unread" ? "unread" : group.id;
  const seeAll = scope === "all" && SCOPE_OF[group.id];
  if (total <= first || (!seeAll && shown.has(key))) return group;
  let left = first;
  const sections = group.sections.map((section) => {
    const rows = section.rows.slice(0, Math.max(0, left));
    left -= rows.length;
    return { ...section, rows };
  });
  const [one, many] = GROUP_WORD[group.id];
  const word = total === 1 ? one : many;
  const rest = group.partial ? `more ${many}` : `all ${total} ${word}`;
  const more = seeAll
    ? action(`${group.id}:see-all`, `See ${rest}`, { kind: "see-all", scope: seeAll })
    : action(`${group.id}:all`, `Show ${rest}`, { kind: "show-all", group: key });
  return { ...group, sections, actions: [more, ...group.actions] };
}

/** The opening line under its row, and the action that follows it (search.md §9). */
function withOpening(group: SearchGroup, { opening, redact }: SearchInput): SearchGroup {
  if (!opening) return group;
  return {
    ...group,
    sections: group.sections.map((section) => ({
      ...section,
      rows: section.rows.flatMap((row): SearchRow[] => {
        if (row.key !== opening.rowKey) return [row];
        const text =
          opening.status === "loading" ? SEARCH_WORDS.opening : redact(opening.line ?? "");
        const note = text
          ? { text, ...(opening.status === "failed" ? { tone: "danger" as const } : {}) }
          : row.note;
        const marked = { ...row, note, spoken: note ? `${row.spoken} ${note.text}` : row.spoken };
        const follow =
          opening.status === "earlier" || opening.status === "missing"
            ? [action(`${row.key}:latest`, SEARCH_WORDS.openLatest, { kind: "latest" })]
            : opening.status === "failed"
              ? [action(`${row.key}:retry`, SEARCH_WORDS.tryAgain, { kind: "retry-open" })]
              : [];
        return [marked, ...follow];
      }),
    })),
  };
}
