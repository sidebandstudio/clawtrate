// The Cmd/Ctrl+K palette (docs/design/search.md): one list over the bots,
// task names, messages, files, links, routines and settings. Only a group that
// found something is drawn; a search that finds nothing says so in one line.
// The query lives here while the palette is open; the shell keeps the words typed through a result
// opened, and hands them back when Search opens again.

import {
  listedBots,
  listedTasks,
  MAX_SEARCH_QUERY_CHARS,
  NOT_OPEN_IN_VIEW,
  taskLinkMarkdown,
  THREAD_DRAG_TYPE,
  type Bot,
  type ClawtrateState,
  type HelloStamp,
  type MessageHit,
  type MessageSearch,
  type SearchedTo,
  type RoutineHit,
  type RoutineSearch,
  type Task,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { composing } from "../held-keys.ts";
import { appearanceStore, useAppearance } from "../appearance/store.ts";
import { THEMES } from "../appearance/themes.ts";
import { THEME_DOTS } from "../appearance/theme-choice.ts";
import { Avatar } from "../Avatar.tsx";
import { isMembers, letsPhonesIn } from "../access.ts";
import { notYetOf } from "../background-engine.ts";
import { useBridge } from "../bridge.tsx";
import { modalOver } from "../bots/on-top.ts";
import { useSpokenReplies } from "../call-offered.ts";
import { findHistory, searchEarlier, searchWay } from "../find-history.ts";
import { pageEdge, type SeekWay } from "../read-back.ts";
import { namesHomes } from "../computer-title.ts";
import { gatewayLabel, homeLabel, rowTime, stampTime } from "../format.ts";
import { ClockIcon, FileIcon, LinkIcon, PaletteIcon, SearchIcon, SettingsIcon } from "../icons.tsx";
import { offersLanguage, useLanguages } from "../speech-languages.ts";
import { useSpeechServices } from "../speech-services.ts";
import { withoutSaidErrors } from "../live.ts";
import { railAge, railClock } from "../railTime.ts";
import { railTaskTitles } from "../rail-task-title.ts";
import { readRoster, rosterScope } from "../roster.ts";
import { unreadKey, unreadReplies, type SeenMap } from "../unread.ts";
import { savedViewer, useSavedAnswers, type SavedMark } from "../saved-answers.ts";
import { SavedReader, type SavedRead } from "./SavedReader.tsx";
import {
  CLAWTRATE_HELP,
  sectionNameOn,
  sectionsOn,
  type SettingsSection,
  type SettingsShown,
} from "../settings-meta.ts";
import { ZOOM_FOUND } from "../Shortcuts.tsx";
import { MACHINES_WORDS } from "../setup/machine-words.ts";
import { botsToldApart } from "../connections/bot-words.ts";
import { connectionsListed } from "../connections/Connections.tsx";
import { offersBringOver } from "../import/door.ts";
import { BRING_WORDS } from "../import/words.ts";
import { t3CodeListed, useT3Code } from "../connections/T3Code.tsx";
import { useAboutYou } from "../settings/AboutYouPage.tsx";
import { computerUseShown } from "../settings/ComputerUsePage.tsx";
import { NOTIFICATIONS_DEVICE_LABELS } from "../notify.ts";
import { shownStamp } from "../stamp.ts";
import { dragThread, LINK_CHAT_WORDS, linksHere } from "../thread-links.ts";
import { couldnt, TASK_FAILED, TASK_MENU_WORDS } from "../task-menu.ts";
import { runsBots } from "../whose.ts";
import { shortcutKeys } from "../shortcut-keys.ts";
import { findIn, findNamed, linkIndex, nameRank, rankGroups, rankRows, textRank } from "./match.ts";
import {
  itemOf,
  MISSING,
  announcement,
  asksRoutines,
  botRowName,
  FIRST_ROWS,
  goneLine as goneLineIn,
  GROUP_WORD,
  hitSender,
  hitTitle,
  isDrawn,
  linkRefusedLine,
  linkRowName,
  messageRowName,
  messageSender,
  messagesGroup as messagesGroupOf,
  newestFirst,
  openedSaid,
  openingOutcome,
  PAUSE_MS,
  POOL,
  reason,
  readRefresh,
  readTo,
  refreshedMessages,
  SAY_AFTER_MS,
  SEARCH_WORDS,
  searchStatus,
  snippetText,
  taskRowName,
  unheldLine,
  withDeadline,
  type EachBot,
  olderGroup as olderGroupOf,
  SEARCH_PARTS,
  type MessagesState,
  type SearchedOlder,
  wholeReply,
  searchPlace,
} from "./rules.ts";
import {
  FILE_BATCH,
  fileResult,
  filesGroup as fileResults,
  pendingFiles,
  settledFiles,
  stampOf,
  type FilesState,
} from "./files.ts";
import { AppTile } from "../apps/AppTile.tsx";
import { ordered, omittedWords } from "../routines/words.ts";
import { keptApps } from "../apps/nav.ts";
import { useChangedChats, useNewMessages } from "./changed-chats.ts";
import "./search.css";

/** Where an opened result goes; the shell takes it there. */
export type SearchTarget =
  /** The list of keyboard shortcuts, at the keys that zoom. */
  | { kind: "zoom-shortcuts" }
  | { kind: "bot"; botId: string }
  | { kind: "app"; id: string }
  | { kind: "task"; botId: string; key: string; latest?: true }
  /** A bot of another connected computer, or with `key` a chat of it (#7325). */
  | { kind: "away"; homeId: string; botId: string; key?: string }
  | { kind: "message"; botId: string; key: string; messageId: string; said: string }
  | { kind: "routine"; botId: string; id: string }
  | { kind: "file"; botId: string; path: string }
  | { kind: "theme"; id: string }
  | { kind: "setting"; section: SettingsSection; row?: string }
  /** A bot's own model, in its settings. */
  | { kind: "bot-model"; botId: string }
  /** Bring your bots over, on the machine searched. */
  | { kind: "bring-over" };

/** At most this many pages per search or press, even when none can be reopened. */
const SETTLED_PAGES = 3;

function nextHiddenPage(page: MessageSearch, active: ReadonlyMap<string, Task>) {
  return page.settled?.some((task) => !task.cantChange && !active.has(task.key))
    ? undefined
    : page.settledNext;
}

type Idle = { status: "idle" } | { status: "searching" } | { status: "offline" };
type RoutinesState =
  | Idle
  | { status: "failed"; error: string }
  | {
      status: "done";
      routines: RoutineHit[];
      last: RoutineSearch;
      revision: string | null;
      more: null | "loading" | "changed" | { error: string };
    };
type Opening = {
  rowKey: string;
  key: string;
  hit: { botId: string; messageId: string; timestamp: number | null; said: string };
  /** The session the result came from, and whether the task list held it then. */
  sessionId: string | null;
  wasListed: boolean;
  status: "loading" | "failed" | "earlier" | "missing" | "gone";
  line: string | null;
  gen: number;
  /**
   * Set by Try again until the bridge sends its first state after the history is
   * asked for again: until then the transcript in view is the one that failed.
   */
  reread?: boolean;
  /** The first item when we asked for more history. Only a new first item can start another read. */
  pageFrom?: string;
  /** Which page is read next, once one is. */
  way?: SeekWay;
  /** The chat is as long as it can be shown, so the read says which page. */
  full?: boolean;
  /** Its settled chat is being reopened, or couldn't be: nothing of its history is asked yet. */
  reopening?: true;
  /** A saved answer's: shows it here, for a chat that can't. `line` says why it didn't open. */
  read?: (line?: string) => void;
};

type Row = {
  key: string;
  kind:
    | "bot"
    | "app"
    | "task"
    | "message"
    | "file"
    | "link"
    | "routine"
    | "setting"
    | "action"
    | "command"
    | "theme";
  name: string;
  lead?: ReactNode;
  first: ReactNode;
  second?: ReactNode;
  address?: { text: string; refused: boolean };
  hint?: string;
  note?: { text: string; tone?: "danger" };
  /** A task's: what its row carries when dragged onto a composer, as its rail row did. */
  drag?: { key: string; link: string };
  /** A second thing to do with it, at its right end: → goes there, ← comes back. */
  aside?: Row;
  /** What it does changes with a press: the second click of a double-click is none. */
  turns?: true;
  /** The key of the chat it is, or is in: it can be settled or deleted elsewhere. */
  chat?: string | undefined;
  /** A bot or chat on another computer, which can drop out of the list while selected. */
  remote?: true;
  /** Its name or its message has the query's words as typed, not inside longer words: ranked first. */
  exact?: true;
  /** A bot or task named by the query itself: first of all. */
  named?: true;
  /** An action still under way, or with nothing left to do: it stays where it is, and does nothing. */
  idle?: true;
  open: () => void;
};
type Section = { line: string | null; tone?: "danger"; rows: Row[] };
type Group = {
  id: keyof typeof GROUP_WORD;
  name: string;
  /** Results it found; drawn after the name. */
  count: number;
  /** Removed answers stay available to put back, even after the last removal. */
  hasRemoved?: boolean;
  lines: string[];
  tone?: "danger";
  sections: Section[];
  actions: Row[];
  /** Under the actions, every row of it: what the person asked for below its own action. */
  below?: Section;
  searching: boolean;
  /** It is reading on, which its own action says. */
  reading?: boolean;
};

const SAVED_NOTE: Partial<Record<SavedMark["state"], NonNullable<Row["note"]>>> = {
  removed: { text: SEARCH_WORDS.removed },
  "not-removed": { text: SEARCH_WORDS.notRemoved, tone: "danger" },
  "not-added": { text: SEARCH_WORDS.notPutBack, tone: "danger" },
};

/** A name with the characters the device found drawn in medium weight. */
function Marked({ text, query }: { text: string; query: string }) {
  const at = findNamed(text, query);
  if (!at) return <bdi>{text}</bdi>;
  return (
    <bdi>
      {text.slice(0, at[0])}
      <b>{text.slice(at[0], at[1])}</b>
      {text.slice(at[1])}
    </bdi>
  );
}

/** A file's name, cut in the middle so the extension stays. */
function middleCut(name: string, max = 48): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const tail = dot > 0 && name.length - dot <= 12 ? name.slice(dot - 6) : name.slice(-12);
  return `${name.slice(0, max - tail.length - 1)}…${tail}`;
}

/**
 * Found by name alone on the engine, with no line: each line names something hidden there (the
 * default model, the skill library, usage counts and budgets, OpenClaw's update).
 */
const ENGINE_NAME_ONLY: ReadonlySet<SettingsSection> = new Set([
  "accounts",
  "allowed",
  "appearance",
  "usage",
  "updates",
]);

/** Computers' row that connects a phone. */
const YOUR_PHONE = "settings-your-phone";

/** Settings' pages and rows that went by other words, found by them still, each at its row. */
const FOUND_AT: ReadonlyArray<[string, SettingsSection, string | null]> = [
  ["subscriptions", "accounts", null],
  ["your plan", "usage", null],
  ["app access", "access", null],
  ["quiet hours", "notifications", "quiet-hours-switch"],
  ["sound", "notifications", null],
  ["mute", "notifications", null],
  ["snooze", "notifications", null],
  ["do not disturb", "notifications", null],
  ["off for a while", "notifications", null],
  ["dictate", "voice", "dictate-switch"],
  ["dictation", "voice", "dictate-switch"],
  ["microphone", "voice", "dictate-switch"],
  ["your phone", "gateway", YOUR_PHONE],
  ["your iPhone", "gateway", YOUR_PHONE],
  [CLAWTRATE_HELP.title, "advanced", CLAWTRATE_HELP.row],
  [CLAWTRATE_HELP.link, "advanced", CLAWTRATE_HELP.row],
  ["docs", "advanced", CLAWTRATE_HELP.row],
  ["documentation", "advanced", CLAWTRATE_HELP.row],
];

/**
 * Each page's own headings and rows, found by their names, as the page draws them on this
 * engine's own computer. A row named by the computer itself names the computer: "This Mac".
 */
const PAGE_AT: typeof FOUND_AT = [
  ["conversation", "general", null],
  ["stop a reply that runs longer than", "general", null],
  ["light mode", "appearance", null],
  ["dark mode", "appearance", null],
  ["colors", "appearance", null],
  ["themes", "appearance", null],
  ["studio", "appearance", null],
  ["your messages", "appearance", null],
  ["sidebar pictures", "appearance", null],
  ...NOTIFICATIONS_DEVICE_LABELS.map((label): [string, SettingsSection, null] => [
    label,
    "notifications",
    null,
  ]),
  ["privacy", "voice", null],
  ["where speech goes", "voice", null],
  ["show microphone", "voice", "dictate-switch"],
  ["add account", "accounts", null],
  ["sign in", "accounts", null],
  ["cost", "usage", null],
  ["tokens", "usage", null],
  ["plan limits", "usage", null],
  ["by bot", "usage", null],
  ["invite someone", "people", "invite-someone"],
  ["connected apps", "access", null],
  ["Gmail", "access", null],
  ["email", "access", null],
  ["Google Calendar", "access", null],
  ["let bots use this Mac", "computer-use", null],
  ["bots on this Mac", "computer-use", null],
  ["Mac permissions", "computer-use", null],
  ["during a session", "computer-use", null],
  ["stop a session", "computer-use", null],
  ["Clawtrate on this device", "updates", null],
  ["your computers", "updates", null],
  ["inside a run", "advanced", null],
  ["show thinking", "advanced", null],
  ["show commands", "advanced", null],
  ["about Clawtrate", "advanced", null],
];

/** Voice's rows of spoken replies, found by their own words where the page has them. */
const REPLIES_AT: typeof FOUND_AT = [
  ["spoken replies", "voice", "voice-choice"],
  ["sample", "voice", "voice-sample"],
  ["speed", "voice", "voice-speed"],
];

/** Voice's Language row, found where the page has it. */
const LANGUAGE_AT: typeof FOUND_AT = [["language", "voice", "voice-language"]];

/** Voice's rows of the speech services a person can use with their own key, found where it has them. */
const SERVICES_AT: typeof FOUND_AT = [
  ["transcribe with", "voice", "voice-transcribe"],
  ["privacy and billing", "voice", null],
  ["use your own API", "voice", "voice-own-api"],
  ["API key", "voice", "voice-own-api"],
  ["OpenAI speech", "voice", "voice-own-api"],
  ["ElevenLabs", "voice", "voice-own-api"],
];

/**
 * The row a section opens at for the words searched, when they are a row's words. With Dictation
 * Off its switch isn't there: what would turn it on again is.
 */
export function settingRow(
  engine: boolean,
  section: SettingsSection,
  query: string,
  dictationOff = false,
) {
  if (!engine && section === "gateway") return null;
  const row = [
    ...FOUND_AT,
    ...(engine ? PAGE_AT : []),
    ...REPLIES_AT,
    ...LANGUAGE_AT,
    ...SERVICES_AT,
  ].find(([word, at, row]) => at === section && row && findIn(word, query))?.[2];
  // A partial match such as “Ad” or “Clawtrate” still finds the page by its own words.
  if (
    row === CLAWTRATE_HELP.row &&
    (findIn(section, query) || PAGE_AT.some(([word, at]) => at === section && findIn(word, query)))
  )
    return null;
  return dictationOff && row === "dictate-switch" ? "voice-transcribe" : row;
}

const NONE_SHOWN: SettingsShown = {
  people: false,
  access: false,
  computerUse: false,
  teams: false,
  skills: false,
  notifications: false,
  voice: false,
};

/**
 * The Settings sections search offers, as Settings lists them here, each with the line it shows
 * and matches, if any, and the other words it is found by. On the engine, Computers stands in the
 * Gateway's place. General is found by About you where it has that row (`aboutYou`).
 */
export function settingEntries(
  engine: boolean,
  shown: SettingsShown = NONE_SHOWN,
  aboutYou = false,
): Array<[SettingsSection, string, string | null, (readonly string[])?]> {
  const before = (section: SettingsSection) =>
    [
      ...FOUND_AT,
      ...(engine ? PAGE_AT : []),
      ...(shown.replies ? REPLIES_AT : []),
      ...(shown.languages ? LANGUAGE_AT : []),
      ...(shown.services ? SERVICES_AT : []),
    ]
      .filter(([, at]) => at === section && (engine || at !== "gateway"))
      .filter(([, , row]) => shown.phones !== false || row !== YOUR_PHONE)
      .map(([word]) => word);
  if (!engine)
    return sectionsOn(false, shown).map(([section, name, line]) =>
      section === "general"
        ? [section, name, line, GENERAL_FOUND_BY]
        : [section, name, line, before(section)],
    );
  return sectionsOn(true, shown).map(([section, name, line]) =>
    section === "gateway"
      ? [
          section,
          MACHINES_WORDS.name,
          MACHINES_WORDS.line,
          [...MACHINES_WORDS.foundBy, ...before(section)],
        ]
      : [
          section,
          sectionNameOn(true, section, name),
          ENGINE_NAME_ONLY.has(section) || line === "" ? null : line,
          [
            ...(section === "general"
              ? [...GENERAL_FOUND_BY, ...(aboutYou ? ABOUT_YOU_FOUND_BY : [])]
              : section === "allowed"
                ? ALLOWED_FOUND_BY
                : section === "computer-use"
                  ? COMPUTER_USE_FOUND_BY
                  : []),
            ...before(section),
          ],
        ],
  );
}

/** General's long-reply row went by Turn time limit: those words still find it. */
const GENERAL_FOUND_BY = ["time limit", "turn"];
/** General's row about the person, and where that list was: on a bot's Memory page. */
const ABOUT_YOU_FOUND_BY = ["about you", "memory about you", "remember"];
/** The button on an approval that puts a row there. */
const ALLOWED_FOUND_BY = ["always allow"];
/** What a bot's own settings call it, macOS's two permissions, and the button that pauses a bot. */
const COMPUTER_USE_FOUND_BY = ["mac access", "screen recording", "accessibility", "take control"];

/** The same one each time: a new empty list would match every name again on each word of a reply. */
const NO_UNREAD: never[] = [];

export function SearchPalette({
  state,
  unreadSeen,
  kept = null,
  bot: inView = null,
  themesFirst = false,
  term = "",
  mac,
  onOpen: onOpenTarget,
  onClose,
}: {
  state: ClawtrateState;
  unreadSeen?: SeenMap | null;
  /** The words typed when a result was last opened: Search opens with them, selected. */
  term?: string;
  /** The gateway's own bot the person keeps open: listed, as in the sidebar (F-562). */
  kept?: string | null;
  /** The bot in view: whose model "model" finds. */
  bot?: string | null;
  themesFirst?: boolean;
  /** ⌘ on a Mac, Ctrl elsewhere. */
  mac: boolean;
  /**
   * Where a result goes, with the words typed in the field as it was opened, and whether it opens
   * within the person's press (false when it opens once its task's history has loaded).
   */
  onOpen: (target: SearchTarget, term: string, pressed: boolean) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const modelBot = state.bots.find((each) => each.id === inView) ?? state.bots[0];
  const replies = useSpokenReplies(state.connection);
  const services = useSpeechServices(bridge.speech?.services);
  const speechServices = !!services?.offered.length;
  const dictationOff = services?.dictation === "off";
  const languages =
    offersLanguage(useLanguages(bridge.speech?.languages)) &&
    (!dictationOff || (state.connection.calls === true && bridge.callSpeech !== undefined));
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(themesFirst ? "" : term);
  const typed = useRef(text);
  useEffect(() => {
    typed.current = text;
  });
  const onOpen = useCallback(
    (target: SearchTarget, pressed = true) => onOpenTarget(target, typed.current, pressed),
    [onOpenTarget],
  );
  // A theme filter is local to this window. Never use it as a content search.
  const [themeFilter, setThemeFilter] = useState<string | null>(themesFirst ? "" : null);
  const choosing = themeFilter !== null;
  const query = choosing ? "" : text.trim();
  const [showUnread, setShowUnread] = useState(false);
  const unreadButton = useRef<HTMLButtonElement>(null);
  // The person's saved answers, listed while nothing is typed. Words search everything, as ever.
  const [savedOn, setSavedOn] = useState(false);
  const savedShown = !choosing && !query;
  if (savedOn && !savedShown) setSavedOn(false);
  const saved = useSavedAnswers(state, savedOn && savedShown);
  // Those listed stay, with the way out of them, while their computer is away.
  const savedOffered = savedShown && (savedViewer(state) || saved !== null);
  const appearance = useAppearance();
  const side = appearanceStore().shownMode();
  const current = appearance[side];
  const shortcut = shortcutKeys("⇧⌘Y", mac);
  const back = () => {
    if (showUnread) {
      setShowUnread(false);
      fieldRef.current?.focus();
      return;
    }
    if (!choosing || themesFirst) return onClose();
    setThemeFilter(null);
    fieldRef.current?.focus();
  };
  const [rawMessages, setMessages] = useState<MessagesState>({ status: "idle" });
  const [routines, setRoutines] = useState<RoutinesState>({ status: "idle" });
  const [files, setFiles] = useState<FilesState>({ status: "idle" });
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  /** The person moved the active row, by key or pointer, since the text last changed. */
  const chose = useRef(false);
  /** The selected result can disappear: its message or chat is gone, or its computer is away. */
  const selected = useRef<Partial<Pick<Row, "chat" | "remote" | "kind">>>({});
  const [opening, setOpening] = useState<Opening | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [said, setSaid] = useState("");

  const connected = state.connection.status === "connected";
  // The one read here, as its chat can't show it: only while it is listed.
  const [readHere, setReadHere] = useState<SavedRead | null>(null);
  const reader =
    readHere && saved?.answers.some(({ messageId }) => messageId === readHere.messageId)
      ? readHere
      : null;
  const { canOperate } = state.connection;
  const gatewayName = gatewayLabel(state.connection.gatewayUrl);
  // On the engine, the machine searched, as its lines name it.
  const where = searchPlace(state.connection, bridge.info?.engine === true);
  const routinesAsked = asksRoutines(state.connection);
  const botsById = useMemo(() => new Map(state.bots.map((bot) => [bot.id, bot])), [state.bots]);
  const taskByKey = useMemo(
    () =>
      new Map(
        Object.values(state.tasksByBot).flatMap((list) => {
          const titleOf = railTaskTitles(list, state.bots, state.botTeams);
          return list.map((task) => [task.key, { ...task, title: titleOf(task) }] as const);
        }),
      ),
    [state.tasksByBot, state.bots, state.botTeams],
  );
  // Bots and task titles only of the bots the sidebar lists (F-562); a message found in a task of
  // a bot out of view still opens it.
  const { bots: allBots, tasksByBot, showGatewayBot } = state;
  const listedBotsNow = useMemo(
    () => listedBots({ bots: allBots, tasksByBot, showGatewayBot }, kept),
    [allBots, tasksByBot, showGatewayBot, kept],
  );
  const tasks = useMemo(
    () =>
      Object.values(listedTasks({ bots: allBots, tasksByBot, showGatewayBot }, kept))
        .flat()
        .map((task) => taskByKey.get(task.key) ?? task),
    [allBots, tasksByBot, showGatewayBot, kept, taskByKey],
  );
  // Bots that share a name are named here as in Settings › Connections, so no two results read alike.
  const botNames = useMemo(
    () => new Map(botsToldApart(state.bots).map(({ id, name }) => [id, name])),
    [state.bots],
  );
  const botName = useCallback((id: string) => botNames.get(id) ?? id, [botNames]);
  // The other computers the sidebar lists: this app knows their bots and chats by name already.
  const { botHomes } = state;
  const others = namesHomes(botHomes) && botHomes!.some((home) => !home.current);
  const elsewhere = useMemo(
    () =>
      !others
        ? []
        : botHomes!
            .filter((home) => !home.current && home.connected)
            .map((home) => ({
              home,
              id: home.id,
              on: homeLabel(home),
              bots: listedBots(home),
              names: new Map(botsToldApart(home.bots).map(({ id, name }) => [id, name])),
              tasks: Object.values(listedTasks(home)).flatMap((list) => {
                const titleOf = railTaskTitles(list, home.bots, undefined);
                return list.map((task) => ({ ...task, title: titleOf(task) }));
              }),
            })),
    [others, botHomes],
  );
  const unread = useMemo(() => {
    if (!unreadSeen || choosing || query) return NO_UNREAD;
    const hidden = state.sidebar?.prefs?.hidden ?? readRoster(rosterScope(state.connection)).hidden;
    const here = botHomes?.find((home) => home.current);
    const replies = unreadReplies(
      listedBotsNow.filter((bot) => !hidden.includes(bot.id)),
      state,
      unreadSeen,
      null,
    ).map(({ bot, task }) => ({
      bot,
      task,
      title: taskByKey.get(task.key)!.title,
      name: others && here ? `${botName(bot.id)} on ${homeLabel(here)}` : botName(bot.id),
      homeId: undefined as string | undefined,
    }));
    for (const { home, bots, names, on, tasks } of elsewhere) {
      if (!home.tasksRead) continue;
      const hidden =
        home.sidebar?.prefs?.hidden ??
        readRoster(home.gatewayId ? `gateway:${home.gatewayId}` : null).hidden;
      const titles = new Map(tasks.map((task) => [task.key, task.title]));
      for (const { bot, task } of unreadReplies(
        bots.filter((bot) => !hidden.includes(bot.id)),
        home,
        {},
        null,
      )) {
        replies.push({
          bot,
          task,
          title: titles.get(task.key)!,
          name: `${names.get(bot.id)} on ${on}`,
          homeId: home.id,
        });
      }
    }
    return replies.sort((a, b) => (a.task.updatedAt ?? Infinity) - (b.task.updatedAt ?? Infinity));
  }, [
    unreadSeen,
    choosing,
    query,
    state,
    botHomes,
    others,
    listedBotsNow,
    taskByKey,
    botName,
    elsewhere,
  ]);
  const available = unread.length > 0;
  if (showUnread && !available) setShowUnread(false);
  // A task's link, as its rail row carries it: on the gateway the task list was read from.
  const linkGateway = (state.discovery.tasksRead ?? shownStamp(state.connection)).gatewayId;

  // Every change to the text, and every change of connection, starts a new generation: a reply,
  // retry or open from an earlier one is dropped before it changes anything (search.md §6).
  const generation = useRef(0);
  const latest = useRef({ query, state, connected, kept, rawMessages, taskByKey });
  useEffect(() => {
    latest.current = { query, state, connected, kept, rawMessages, taskByKey };
  });
  /** Counts the searches begun: a refresh from before the latest one would write older results. */
  const searches = useRef(0);
  const lanes = useRef({ messages: Promise.resolve(), routines: Promise.resolve() });
  const pool = useRef<{ busy: number; queue: Array<() => void> }>({ busy: 0, queue: [] });
  /** The pause after typing before a query is asked: one at a time, cleared by every restart. */
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * The engine this palette belongs to: the last one to welcome this client when it opened (its
   * id stays while the client reconnects, so a palette opened in a drop belongs to it too), or,
   * opened before any welcome, the first to welcome it. Another engine in its place closes it.
   */
  const bound = useRef<string | null>(state.connection.gatewayId);
  /** The connection each generation was started on: every read of it carries this, and only this. */
  const genStamp = useRef<{ gen: number; stamp: HelloStamp | null }>({ gen: 0, stamp: null });
  /** On the engine: before its first welcome too, when the host runs on it. */
  const onEngine = () =>
    latest.current.state.connection.engine === true || bridge.info?.engine === true;
  /**
   * What a read of `gen` carries, checked as it is dispatched, after any wait: on the engine, the
   * stamp of the connection `gen` was started on, which the host checks again before each read;
   * null when nothing may go (`gen` is over, or the connection drawn now is no longer that one).
   */
  const stampFor = useCallback(
    (gen: number): { stamp?: HelloStamp } | null => {
      const engine =
        latest.current.state.connection.engine === true || bridge.info?.engine === true;
      if (!engine) return {};
      const held = genStamp.current;
      if (held.gen !== gen || held.stamp === null) return null;
      const now = stampOf(latest.current.state.connection);
      if (now === null || now.gatewayId !== held.stamp.gatewayId || now.hello !== held.stamp.hello)
        return null;
      return { stamp: held.stamp };
    },
    [bridge],
  );
  /** What a timer or a connection's change calls: the latest of each, never one of an older render. */
  const callLatest = useRef({ ask: (_gen: number) => {}, close: () => {} });
  const opened = useRef<string | null>(null);
  /** The result last asked for: a late answer about any other opens and closes nothing. */
  const asked = useRef<Opening | null>(null);

  /**
   * Run `job` in the Files pool, at most `size` at once; queued work of an old generation is
   * dropped and starts nothing. A job frees the pool it started in: another machine's pool is new.
   */
  const pooled = useCallback(
    <T,>(gen: number, size: number, job: () => Promise<T>): Promise<T | null> => {
      return new Promise((resolve) => {
        const lane = pool.current;
        const start = () => {
          if (gen !== generation.current) return resolve(null);
          lane.busy += 1;
          job()
            .then(resolve, () => resolve(null))
            .finally(() => {
              lane.busy -= 1;
              lane.queue.shift()?.();
            });
        };
        if (lane.busy < size) start();
        else lane.queue.push(start);
      });
    },
    [],
  );

  // A closed palette asks for nothing more: work still queued is dropped, here and, on the engine,
  // in the client, where a search still waiting its turn is then never sent.
  useEffect(
    () => () => {
      generation.current += 1;
      pool.current.queue = [];
      clearTimeout(debounce.current);
      if (!themesFirst && onEngine())
        void bridge.invoke({ type: "endFileSearches" }).catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the palette closes.
    [],
  );

  /** A page of matching titles can be empty for this team member even when more follow. */
  const searchSettled = useCallback(
    async (gen: number, q: string, start: SearchedTo, pages = SETTLED_PAGES) => {
      if (gen !== generation.current) return;
      const mark = (settledMore: "loading" | "failed") =>
        setMessages((now) => (now.status === "done" ? { ...now, settledMore } : now));
      mark("loading");
      let after = start;
      for (let part = 1; part <= pages && gen === generation.current; part++) {
        const stamped = stampFor(gen);
        if (!stamped) return;
        const page: MessageSearch | null = await withDeadline(
          bridge.invoke({
            type: "searchMessages",
            query: q,
            botId: null,
            settled: true,
            settledAfter: after,
            ...stamped,
          }),
          where,
        ).catch(() => null);
        if (gen !== generation.current) return;
        if (!page || (page.settledNext?.at === after.at && page.settledNext.id === after.id)) {
          mark("failed");
          return;
        }
        const more = part < pages && nextHiddenPage(page, latest.current.taskByKey);
        setMessages((now) => {
          if (now.status !== "done") return now;
          const tasks = new Map(now.reply.settled?.map((task) => [task.key, task] as const));
          for (const task of page.settled ?? []) tasks.set(task.key, task);
          const reply = { ...now.reply, settled: [...tasks.values()] };
          if (page.settledNext) reply.settledNext = page.settledNext;
          else delete reply.settledNext;
          return { ...now, reply, settledMore: more ? "loading" : null };
        });
        if (!more) return;
        after = more;
      }
    },
    [bridge, stampFor, where],
  );

  const messagePage = useCallback(
    (gen: number, q: string, after?: SearchedTo) => {
      const stamped = stampFor(gen);
      if (gen !== generation.current || stamped === null) return Promise.resolve(null);
      const asked = withDeadline(
        bridge.invoke({
          type: "searchMessages",
          query: q,
          botId: null,
          readsOn: true,
          settled: true,
          ...(after && { after }),
          ...stamped,
        }),
        where,
      );
      lanes.current.messages = asked.then(
        () => {},
        () => {},
      );
      return asked;
    },
    [bridge, stampFor, where],
  );

  /**
   * Reads on for older messages after `from`, a part at a time, until all are read or enough: by
   * itself at first, then as the person asks (`pressed`).
   */
  const searchOlder = useCallback(
    async (gen: number, q: string, from: SearchedTo, pressed: boolean) => {
      const set = (end: SearchedTo | undefined, change: (older: SearchedOlder) => SearchedOlder) =>
        setMessages((now) =>
          now.status === "done" && readTo(now) === end
            ? { ...now, older: change(now.older ?? { replies: [], reading: true }) }
            : now,
        );
      set(from, (older) => ({
        ...older,
        reading: true,
        ...(pressed && { asked: older.asked ?? older.replies.length }),
      }));
      let after: SearchedTo | undefined = from;
      // The first search is one of the parts read by itself.
      for (let part = pressed ? 0 : 1; after && part < SEARCH_PARTS; part += 1) {
        // One that fails stops here: how far it got is said, with the way to go on.
        const reply: MessageSearch | null = await messagePage(gen, q, after).catch(() => null);
        if (gen !== generation.current) return;
        if (reply === null) break;
        set(after, (older) => ({
          ...older,
          replies: [...older.replies, reply],
          reading: reply.searchedTo !== undefined,
        }));
        after = reply.searchedTo;
      }
      set(after, (older) => ({ ...older, reading: false }));
    },
    [messagePage],
  );

  const searchMessages = useCallback(
    async (gen: number, q: string, refresh = false) => {
      if (!refresh) {
        searches.current += 1;
        setMessages({ status: "searching" });
      }
      const search = searches.current;
      await lanes.current.messages;
      if (gen !== generation.current) return;
      const listed = () =>
        new Set(
          Object.values(latest.current.state.tasksByBot).flatMap((list) =>
            list.map((task) => task.key),
          ),
        );
      if (refresh) {
        const fresh = await readRefresh(
          () => latest.current.rawMessages,
          (after) => messagePage(gen, q, after),
        ).catch(() => null);
        if (fresh && gen === generation.current && search === searches.current) {
          const keys = listed();
          setMessages((now) => refreshedMessages(now, fresh, keys));
        }
        return;
      }
      try {
        const reply = await messagePage(gen, q);
        if (!reply || gen !== generation.current) return;
        setMessages({ status: "done", reply, listed: listed(), each: null });
        const next = nextHiddenPage(reply, latest.current.taskByKey);
        if (next) void searchSettled(gen, q, next, SETTLED_PAGES - 1);
        if (reply.searchedTo) void searchOlder(gen, q, reply.searchedTo, false);
      } catch (error) {
        if (gen === generation.current) setMessages({ status: "failed", error: reason(error) });
      }
    },
    [messagePage, searchOlder, searchSettled],
  );

  const routinePage = useCallback(
    async (gen: number, q: string, offset: number) => {
      if (offset === 0) setRoutines({ status: "searching" });
      else setRoutines((now) => (now.status === "done" ? { ...now, more: "loading" } : now));
      await lanes.current.routines;
      if (gen !== generation.current) return;
      const asked = withDeadline(
        bridge.invoke({ type: "searchRoutines", query: q, offset }),
        where,
      );
      lanes.current.routines = asked.then(
        () => {},
        () => {},
      );
      try {
        const page = await asked;
        if (gen !== generation.current) return;
        setRoutines((now) => {
          if (offset === 0 || now.status !== "done")
            return {
              status: "done",
              routines: page.routines,
              last: page,
              revision: page.revision,
              more: null,
            };
          // Every page must come from the list the first page was cut from (search.md §7).
          if (page.revision !== now.revision || page.offset !== now.last.nextOffset)
            return { ...now, more: "changed" };
          return { ...now, routines: [...now.routines, ...page.routines], last: page, more: null };
        });
      } catch (error) {
        if (gen !== generation.current) return;
        if (offset === 0) setRoutines({ status: "failed", error: reason(error) });
        else
          setRoutines((now) =>
            now.status === "done" ? { ...now, more: { error: reason(error) } } : now,
          );
      }
    },
    [bridge, where],
  );

  const searchFileBots = useCallback(
    (gen: number, q: string, botIds: string[]) => {
      setFiles((now) =>
        pendingFiles(
          now,
          botIds,
          listedBots(latest.current.state, latest.current.kept).map((bot) => bot.id),
        ),
      );
      // The engine reads one folder at a time a connection: its searches go one at a time from
      // here, and the engine client times each one's turn and then its answer itself (#2570). A
      // search carries this query's number, so one of an older query still waiting is never sent.
      const engine = latest.current.state.connection.engine === true;
      // Once one finds the connection's folder read stuck, the rest of this batch isn't asked:
      // none of them could go.
      let stuck = false;
      for (const botId of botIds) {
        void pooled(gen, engine ? 1 : POOL, async () => {
          const stamped = stampFor(gen);
          if (stamped === null) return;
          const settled = stuck
            ? { botId, state: "failed" as const, unsent: true }
            : await fileResult(botId, () => {
                const asked = bridge.invoke({
                  type: "searchFiles",
                  query: q,
                  botId,
                  ...(engine ? { search: gen } : {}),
                  ...stamped,
                });
                return engine ? asked : withDeadline(asked, where);
              });
          if (!settled) return;
          if (settled.unsent || (engine && settled.timedOut)) stuck = true;
          if (gen === generation.current) setFiles((now) => settledFiles(now, settled));
        });
      }
    },
    [bridge, pooled, stampFor, where],
  );

  /** Ask every gateway source for the latest text, once: only for the generation in use now. */
  const ask = useCallback(
    (gen: number) => {
      if (gen !== generation.current) return;
      const { query: q, state: now, connected: online } = latest.current;
      if (!q) return;
      if (!online) {
        setMessages({ status: "offline" });
        setRoutines({ status: "offline" });
        setFiles({ status: "offline" });
        return;
      }
      void searchMessages(gen, q);
      if (asksRoutines(now.connection)) void routinePage(gen, q, 0);
      // Files only of the bots the sidebar lists (F-562).
      const fileBots = listedBots(now, latest.current.kept);
      if (q.length < 2) setFiles({ status: "short" });
      else if (fileBots.length === 0) setFiles({ status: "unloaded" });
      else
        searchFileBots(
          gen,
          q,
          fileBots.slice(0, FILE_BATCH).map((bot) => bot.id),
        );
    },
    [searchMessages, routinePage, searchFileBots],
  );

  /**
   * A new generation: the gateway's groups lose the previous answer at once. On the engine, this
   * palette's file searches not gone yet leave the client's line at once, never sent, and a query
   * still waiting out its pause is not asked.
   */
  const restart = useCallback(
    (q: string, online: boolean, moved = false) => {
      clearTimeout(debounce.current);
      const engine =
        latest.current.state.connection.engine === true || bridge.info?.engine === true;
      if (!themesFirst && generation.current > 0 && engine)
        void bridge.invoke({ type: "endFileSearches" }).catch(() => {});
      generation.current += 1;
      genStamp.current = {
        gen: generation.current,
        stamp: stampOf(latest.current.state.connection),
      };
      // Another connection reads on its own: a search still out on the old one holds nothing here.
      if (moved) pool.current = { busy: 0, queue: [] };
      else pool.current.queue = [];
      setShown(new Set());
      setActiveKey(null);
      chose.current = false;
      setOpening(null);
      setFileNote(null);
      setSaid("");
      const idle = !q ? "idle" : online ? "searching" : "offline";
      setMessages({ status: idle });
      setRoutines({ status: idle });
      setFiles({ status: !q ? "idle" : online ? (q.length < 2 ? "short" : "idle") : "offline" });
      return generation.current;
    },
    [bridge, themesFirst],
  );

  /** Lists the saved answers, or stops: an answer still being opened is let go. */
  const showSaved = (on: boolean) => {
    restart("", connected);
    setShowUnread(false);
    setSavedOn(on);
    setReadHere(null);
    fieldRef.current?.focus();
  };
  const leave = () => {
    if (!reader) return saved ? showSaved(false) : back();
    setReadHere(null);
  };
  const readsHere = reader !== null;
  // However it closes, the keys are the field's again.
  useEffect(() => (readsHere ? () => fieldRef.current?.focus() : undefined), [readsHere]);

  useEffect(() => {
    callLatest.current = { ask, close: onClose };
  });

  // The text alone starts a batch, once its pause is over; a change of connection starts its own
  // below, and a restart clears a pause still running, so one batch at most goes for each.
  useEffect(() => {
    const gen = restart(query, latest.current.connected);
    if (!query || !latest.current.connected) return;
    debounce.current = setTimeout(() => callLatest.current.ask(gen), PAUSE_MS);
    return () => clearTimeout(debounce.current);
  }, [query, restart]);

  // Asked before any bot was known, Files starts when the roster comes; the other groups stay.
  useEffect(() => {
    if (files.status === "unloaded" && listedBotsNow.length > 0)
      searchFileBots(
        generation.current,
        latest.current.query,
        listedBotsNow.slice(0, FILE_BATCH).map((bot) => bot.id),
      );
  }, [files.status, listedBotsNow, searchFileBots]);

  // The engine and the connection's hello are in it: connected to another engine, or welcomed again
  // by the same one, is a change even when nothing was drawn in between.
  const connectionKey = [
    state.connection.status,
    state.connection.gatewayUrl,
    state.connection.scopes.join(","),
    state.connection.gatewayId,
    state.connection.hello,
  ].join("\n");
  const lastConnection = useRef(connectionKey);
  // The connection changed: what was asked of it is dropped. Connected again to the palette's own
  // engine, or at its first welcome, the palette asks once, afresh, for the text, access and bots
  // it has now. Another engine in its place is asked nothing: the palette closes.
  useEffect(() => {
    if (lastConnection.current === connectionKey) return;
    lastConnection.current = connectionKey;
    setShowUnread(false);
    const gen = restart(latest.current.query, latest.current.connected, true);
    if (!latest.current.connected) return;
    const now = latest.current.state.connection.gatewayId;
    if (bound.current !== null && now !== bound.current) {
      callLatest.current.close();
      return;
    }
    bound.current = now;
    callLatest.current.ask(gen);
  }, [connectionKey, restart]);

  useNewMessages(state.transcripts, connected ? query : "", connectionKey, () =>
    searchMessages(generation.current, query, true),
  );

  const searchStamp = useMemo(
    () => (state.connection.engine === true ? stampOf(state.connection) : null),
    [state.connection],
  );
  const { messages, checks } = useChangedChats(
    rawMessages,
    query,
    connectionKey,
    taskByKey,
    botsById,
    bridge,
    searchStamp,
  );

  const searchEach = useCallback(
    (gen: number, q: string, asked: string[]) => {
      setMessages((now) =>
        now.status === "done"
          ? {
              ...now,
              each: {
                bots: [
                  ...(now.each?.bots ?? []),
                  ...asked.map((botId): EachBot => ({ botId, state: "queued" })),
                ],
              },
            }
          : now,
      );
      const set = (botId: string, change: Partial<EachBot>) =>
        setMessages((now) =>
          now.status === "done" && now.each
            ? {
                ...now,
                each: {
                  ...now.each,
                  bots: now.each.bots.map((each) =>
                    each.botId === botId ? { ...each, ...change } : each,
                  ),
                },
              }
            : now,
        );
      let next = 0;
      const lane = async () => {
        while (next < asked.length) {
          const botId = asked[next++]!;
          if (gen !== generation.current) return;
          const stamped = stampFor(gen);
          if (stamped === null) return;
          set(botId, { state: "pending", added: undefined });
          try {
            const reply = await withDeadline(
              bridge.invoke({ type: "searchMessages", query: q, botId, settled: true, ...stamped }),
              where,
            );
            if (gen === generation.current) set(botId, { state: "done", reply });
          } catch (error) {
            if (gen === generation.current) set(botId, { state: "failed", error: reason(error) });
          }
        }
      };
      for (let i = 0; i < POOL; i += 1) void lane();
    },
    [bridge, stampFor, where],
  );

  const retryEachBot = useCallback(
    (gen: number, q: string, botId: string) => {
      const set = (change: Partial<EachBot>) =>
        setMessages((now) =>
          now.status === "done" && now.each
            ? {
                ...now,
                each: {
                  ...now.each,
                  bots: now.each.bots.map((each) =>
                    each.botId === botId ? { ...each, ...change } : each,
                  ),
                },
              }
            : now,
        );
      const stamped = stampFor(gen);
      if (stamped === null) return;
      set({ state: "pending", added: undefined });
      withDeadline(
        bridge.invoke({ type: "searchMessages", query: q, botId, settled: true, ...stamped }),
        where,
      ).then(
        (reply) => gen === generation.current && set({ state: "done", reply }),
        (error: unknown) =>
          gen === generation.current && set({ state: "failed", error: reason(error) }),
      );
    },
    [bridge, stampFor, where],
  );

  /** The place a result names, checked against what the app keeps now (`goneLineIn`). */
  const goneLine = useCallback(
    (botId: string, key: string, sessionId: string | null): string | null =>
      goneLineIn(latest.current.state, botName, botId, key, sessionId),
    [botName],
  );

  // A message opens only once its task's loaded history holds it (search.md §9),
  // and only while the task still holds the session the result came from.
  const finishOpening = useCallback(
    (open: Opening, pressed: boolean) => {
      // A restart in the same commit leaves this effect the previous render's opening.
      if (open.gen !== generation.current || open.reread || open.reopening) return;
      const outcome = openingOutcome(
        latest.current.state,
        botName,
        {
          key: open.key,
          botId: open.hit.botId,
          messageId: open.hit.messageId,
          timestamp: open.hit.timestamp,
          sessionId: open.sessionId,
          wasListed: open.wasListed,
        },
        withoutSaidErrors,
        where,
      );
      if (outcome === null) return;
      if (outcome.status === "open") {
        if (opened.current === open.key) opened.current = null;
        onOpen(
          {
            kind: "message",
            botId: open.hit.botId,
            key: open.key,
            messageId: open.hit.messageId,
            said: open.hit.said,
          },
          pressed,
        );
        return;
      }
      // Search covers the whole chat. The first page of the preview can be shorter than
      // the history we can display. Timestamps can tie, so only the message ID proves a hit.
      const current = latest.current.state;
      const page = current.transcripts[open.key];
      const unshown =
        outcome.status === "earlier" ||
        outcome.status === "missing" ||
        // A saved answer opens in a chat past those listed too, when its history holds it.
        (open.read !== undefined &&
          outcome.status === "gone" &&
          goneLine(open.hit.botId, open.key, open.sessionId) === null);
      if (
        unshown &&
        (current.connection.engine === true || bridge.info?.engine === true) &&
        page &&
        findHistory(open.key, page, latest.current.connected) !== "unavailable"
      ) {
        // One it holds and doesn't draw isn't further on.
        const way =
          itemOf(page, open.hit.messageId) === undefined
            ? searchWay(page, open.hit.timestamp, open.way)
            : null;
        const pageFrom = pageEdge(page.items, page.gapBefore);
        if (way !== null) {
          const next = { ...open, pageFrom, way, full: page.earlierLimit === true };
          if (pageFrom !== open.pageFrom) setOpening((now) => (now === open ? next : now));
          return;
        }
        // Looked for all the way, whatever its time says of where it was. A chat that ends at the
        // most it can show, as with an engine from before, wasn't.
        const ends = page.earlierLimit === true && page.gapBefore === undefined;
        if (open.way !== undefined && !ends)
          return setOpening({ ...open, status: "missing", line: MISSING });
      }
      if (open.read) return open.read(unshown ? undefined : outcome.line);
      setOpening({ ...open, status: outcome.status, line: outcome.line });
    },
    [onOpen, botName, where, bridge, goneLine],
  );
  useEffect(() => {
    if (opening?.status === "loading") finishOpening(opening, false);
  }, [opening, state.transcripts, finishOpening]);
  useEffect(() => {
    if (opening?.status !== "loading" || opening.pageFrom === undefined) return;
    const { key, gen, way, full } = opening;
    // A command can finish before the page arrives. Leave the current chat alone until
    // finishOpening sees the result, and cancel the wait on a new choice or query.
    return searchEarlier(
      async () => {
        if (gen !== generation.current || stampFor(gen) === null) return;
        await bridge.send({ type: "loadEarlier", key, ...(full && way && { way }) });
      },
      () => {
        const line = "Couldn't load earlier messages.";
        if (opening.read && gen === generation.current) return opening.read(line);
        setOpening((now) => (now === opening ? { ...opening, status: "failed", line } : now));
      },
    );
  }, [bridge, opening, stampFor]);

  /**
   * Ask for a task's history; a refusal shows on the result that asked. A retry
   * reads again for whoever holds the task and opens or closes nothing, so it
   * never takes a hold from the shell, another view or another result. A retry
   * in a view that holds nothing (another view does) opens the task instead.
   */
  const load = useCallback(
    (open: Opening) => {
      const read = () => {
        if (!open.reread) return;
        // States and answers come in order, so the next state holds the history asked for now.
        const stop = bridge.subscribe(() => {
          stop();
          setOpening((now) => (now === open ? { ...open, reread: false } : now));
        });
      };
      const failed = (error: unknown) => {
        const line = `Couldn't load this conversation: ${reason(error)}.`;
        if (!open.read)
          return setOpening((now) => (now === open ? { ...open, status: "failed", line } : now));
        if (open.gen === generation.current && asked.current === open) open.read(line);
      };
      // An open finding the history loading or loaded, as another view read it again, changes
      // nothing, so no state may follow it.
      const reopened = () => {
        if (latest.current.state.transcripts[open.key]?.status === "error") read();
        else setOpening((now) => (now === open ? { ...open, reread: false } : now));
      };
      bridge
        .send(
          open.reread
            ? { type: "reloadSession", key: open.key }
            : { type: "openSession", key: open.key, preview: true },
        )
        .then(read, (error: unknown) => {
          if (!open.reread || !reason(error).endsWith(NOT_OPEN_IN_VIEW)) return failed(error);
          if (open.gen !== generation.current || asked.current !== open) return;
          if (opened.current && opened.current !== open.key)
            void bridge.send({ type: "closeSession", key: opened.current });
          opened.current = open.key;
          bridge.send({ type: "openSession", key: open.key, preview: true }).then(reopened, failed);
        });
    },
    [bridge],
  );

  const openMessage = useCallback(
    (
      rowKey: string,
      hit:
        | MessageHit
        | {
            botId: string;
            sessionKey: string;
            sessionId: string | null;
            messageId: string;
            timestamp: number | null;
            role: "user" | "assistant";
          },
      wasListed: boolean,
      title: string,
      read?: Opening["read"],
    ) => {
      const gone = goneLine(hit.botId, hit.sessionKey, hit.sessionId);
      const said = openedSaid(title, hitSender(hit, botName), botName(hit.botId), hit.timestamp);
      const open: Opening = {
        rowKey,
        key: hit.sessionKey,
        hit: { botId: hit.botId, messageId: hit.messageId, timestamp: hit.timestamp, said },
        sessionId: hit.sessionId,
        wasListed,
        status: gone ? "gone" : "loading",
        line: gone,
        gen: generation.current,
        ...(read && { read }),
      };
      setOpening(open);
      asked.current = open;
      if (gone) return read?.(gone);
      // The conversation behind the palette stays as it was while this task's history loads.
      if (!latest.current.state.transcripts[hit.sessionKey]) {
        if (opened.current && opened.current !== hit.sessionKey)
          void bridge.send({ type: "closeSession", key: opened.current });
        opened.current = hit.sessionKey;
        load(open);
      } else finishOpening(open, true);
    },
    [bridge, botName, goneLine, finishOpening, load],
  );
  /** Reopens the settled chat of a result, as its row in Settled does, then goes on to `then`. */
  const reopen = useCallback(
    (
      rowKey: string,
      chat: { botId: string; key: string },
      title: string,
      then: () => void,
      read?: Opening["read"],
    ) => {
      const gen = generation.current;
      const stamped = stampFor(gen);
      if (stamped === null) return;
      const open: Opening = {
        rowKey,
        key: chat.key,
        hit: { botId: chat.botId, messageId: "", timestamp: null, said: "" },
        sessionId: null,
        wasListed: true,
        status: "loading",
        line: null,
        gen,
        reopening: true,
      };
      setOpening(open);
      asked.current = open;
      bridge.invoke({ type: "restoreTask", key: chat.key, ...stamped }).then(
        () => {
          if (gen === generation.current && asked.current === open) then();
        },
        (error: unknown) => {
          const line = couldnt(TASK_FAILED.restore(title), error);
          if (!read)
            return setOpening((now) => (now === open ? { ...open, status: "failed", line } : now));
          if (gen === generation.current && asked.current === open) read(line);
        },
      );
    },
    [bridge, stampFor],
  );
  useEffect(
    () => () => {
      // Nothing queued starts once the palette has closed.
      generation.current += 1;
      pool.current.queue = [];
      if (opened.current) void bridge.send({ type: "closeSession", key: opened.current });
    },
    [bridge],
  );

  const [linksOf] = useState(linkIndex);
  const links = useMemo(() => linksOf(state.transcripts), [linksOf, state.transcripts]);

  const computerUse = computerUseShown(state, bridge);
  const t3CodeShown = t3CodeListed(useT3Code(state), state.connection);
  const member = isMembers(state.connection);
  // Listed on this Mac's background bots too, to say why it has no accounts.
  const accessNotYet = notYetOf(state.connection, state.botHomes).google;
  const phones = letsPhonesIn(state.connection);
  const aboutYou = useAboutYou(state.connection, false)[0] !== null;
  const runs = runsBots(state);
  const unreadState = showUnread ? state : null;
  const bringsOver = connected && offersBringOver(state.connection);
  const groups = useMemo((): Group[] => {
    if (themeFilter !== null) {
      const filter = themeFilter.trim();
      const rows = [...appearance.saved, ...THEMES]
        .filter((theme) => !filter || findNamed(theme.name, filter))
        .map((theme): Row => ({
          key: `theme:${theme.id}`,
          kind: "theme",
          name: theme.id === current ? `${theme.name}, Current` : theme.name,
          lead: (
            <span className="s-colors" aria-hidden="true">
              {THEME_DOTS.map((role) => (
                <i key={role} style={{ backgroundColor: theme[side][role] }} />
              ))}
            </span>
          ),
          first: <Marked text={theme.name} query={filter} />,
          ...(theme.id === current ? { hint: "Current" } : {}),
          open: () => onOpen({ kind: "theme", id: theme.id }),
        }));
      return [
        {
          id: "themes",
          name: "Change theme",
          count: rows.length,
          lines: [],
          sections: [{ line: null, rows }],
          actions: [],
          searching: false,
        },
      ];
    }
    if (unreadState) {
      const rows = unread.map(({ bot, task, name, title, homeId }): Row => {
        const when = task.routine ? stampTime(task.routine.at) : rowTime(task.updatedAt);
        return {
          key: unreadKey(task, homeId ?? unreadState.botHomeId),
          kind: "task",
          name: taskRowName(title, name, when),
          lead: <Avatar bot={bot} />,
          first: title,
          second: (
            <>
              <span className="s-title">{name}</span>
              {when && <span className="s-meta"> · {when}</span>}
            </>
          ),
          open: () => {
            if (bridge.getState() !== unreadState) return;
            if (homeId) onOpen({ kind: "away", homeId, botId: bot.id, key: task.key });
            else onOpen({ kind: "task", botId: bot.id, key: task.key });
          },
        };
      });
      return [
        {
          id: "tasks",
          name: "Unread",
          count: rows.length,
          lines: [],
          sections: [{ line: null, rows }],
          actions: [],
          searching: false,
        },
      ];
    }
    if (!query) return saved ? [savedGroup(saved)] : [];
    const gen = generation.current;
    const out: Group[] = [];
    if (
      query.length >= 2 &&
      ["Change theme", "themes", "colors"].some((word) => findIn(word, query)?.[0] === 0)
    ) {
      const command: Row = {
        key: "command:theme",
        kind: "command",
        name: `Change theme, ${shortcut}`,
        lead: (
          <span className="s-icon">
            <PaletteIcon />
          </span>
        ),
        first: <Marked text="Change theme" query={query} />,
        hint: shortcut,
        open: () => setThemeFilter(""),
      };
      out.push({
        id: "commands",
        name: "Commands",
        count: 1,
        lines: [],
        sections: [{ line: null, rows: [command] }],
        actions: [],
        searching: false,
      });
    }
    // A group's lines are only what a person acts on or what changes what its results mean: a
    // failure, a list that is stale, messages still being indexed. How search works is in
    // docs/design/search.md, not here.
    const discoveryFailed = state.discovery.status === "error";
    const avatar = (id: string) => {
      const bot = botsById.get(id);
      return bot ? <Avatar bot={bot} /> : null;
    };

    const botRow = (bot: Bot, name: string, home?: { id: string; on: string }): Row => {
      // A shared name already includes its label and, if needed, its place among the others.
      const theme = name === bot.name ? bot.theme : null;
      return {
        ...(home && { remote: true as const }),
        key: home ? `bot:${home.id}:${bot.id}` : `bot:${bot.id}`,
        kind: "bot",
        name: botRowName({ name, theme }) + (home ? `, on ${home.on}` : ""),
        lead: <Avatar bot={bot} />,
        first: (
          <span title={name}>
            <Marked text={name} query={query} />
          </span>
        ),
        second: home ? (
          <span className="s-computer">{theme ? `${theme} · ${home.on}` : home.on}</span>
        ) : (
          theme
        ),
        hint: "Open",
        ...nameRank(bot.name, query),
        open: () =>
          home
            ? onOpen({ kind: "away", homeId: home.id, botId: bot.id })
            : onOpen({ kind: "bot", botId: bot.id }),
      };
    };
    const botRows = listedBotsNow
      .filter((bot) => findNamed(bot.name, query))
      .map((bot) => botRow(bot, botName(bot.id)));
    for (const home of elsewhere)
      for (const bot of home.bots)
        if (findNamed(bot.name, query))
          botRows.push(botRow(bot, home.names.get(bot.id) ?? bot.name, home));
    out.push({
      id: "bots",
      name: "Bots",
      count: botRows.length,
      lines: discoveryFailed
        ? [where === undefined ? SEARCH_WORDS.botsStale : SEARCH_WORDS.botsStaleOn(where)]
        : [],
      // Named by the query itself first, then with its words, the rest in the sidebar's order.
      sections: [{ line: null, rows: rankRows(botRows) }],
      actions: [],
      searching: false,
    });

    const appRows: Row[] = keptApps(state.apps ?? [])
      .filter((app) => findNamed(app.name, query))
      .map((app) => ({
        key: `app:${app.id}`,
        kind: "app",
        name: app.botId ? `App ${app.name}, ${botName(app.botId)}` : `App ${app.name}`,
        lead: <AppTile icon={app.icon} tint={app.tint} />,
        first: <Marked text={app.name} query={query} />,
        second: app.botId ? botName(app.botId) : undefined,
        hint: "Open",
        ...nameRank(app.name, query),
        open: () => onOpen({ kind: "app", id: app.id }),
      }));
    out.push({
      id: "apps",
      name: "Apps",
      count: appRows.length,
      lines: [],
      sections: [{ line: null, rows: rankRows(appRows) }],
      actions: [],
      searching: false,
    });

    const taskRows: Row[] = tasks
      .filter((task) => findNamed(task.title, query))
      .map((task: Task) => {
        // No title: a drop reads only the key, and a drag can leave the app.
        const link = taskLinkMarkdown({ key: task.key, title: "" }, linkGateway);
        return {
          key: `task:${task.key}`,
          chat: task.key,
          kind: "task",
          name: taskRowName(task.title, botName(task.botId), rowTime(task.updatedAt)),
          lead: avatar(task.botId),
          first: <Marked text={task.title} query={query} />,
          second: (
            <>
              {botName(task.botId)}
              <ResultAge at={task.updatedAt} />
            </>
          ),
          hint: "Open",
          ...nameRank(task.title, query),
          ...(link === null ? {} : { drag: { key: task.key, link } }),
          open: () => onOpen({ kind: "task", botId: task.botId, key: task.key }),
        };
      });
    for (const { id: homeId, on, bots, names, tasks: theirs } of elsewhere)
      for (const task of theirs) {
        const bot = bots.find((each) => each.id === task.botId);
        if (!bot || !findNamed(task.title, query)) continue;
        const name = names.get(bot.id) ?? bot.name;
        taskRows.push({
          key: `task:${homeId}:${task.key}`,
          remote: true,
          kind: "task",
          name: taskRowName(task.title, `${name} on ${on}`, rowTime(task.updatedAt)),
          lead: <Avatar bot={bot} />,
          first: <Marked text={task.title} query={query} />,
          second: (
            <>
              <span className="s-computer">{`${name} · ${on}`}</span>
              <ResultAge at={task.updatedAt} />
            </>
          ),
          hint: "Open",
          ...nameRank(task.title, query),
          open: () => onOpen({ kind: "away", homeId, botId: bot.id, key: task.key }),
        });
      }
    // The engine answers these after the tasks above are drawn: they stand below, so none moves.
    const waiting = new Set(checks.keys());
    function whileChecking(key: string, row: Row): Row {
      const check = checks.get(key);
      if (!check) return row;
      waiting.delete(key);
      return {
        ...row,
        name: check.hint + ". " + row.name,
        hint: check.hint,
        ...(!check.retry && { idle: true as const }),
        open: check.retry ?? (() => {}),
      };
    }
    const settledRows: Row[] = (
      (messages.status === "done" ? messages.reply.settled : undefined) ?? []
    )
      .filter((task) => !task.cantChange && !taskByKey.has(task.key))
      .map((task) => {
        const { key, botId, title } = task;
        const rowKey = `task:${key}`;
        return whileChecking(key, {
          key: rowKey,
          chat: key,
          kind: "task",
          name: taskRowName(
            SEARCH_WORDS.settledTitle(title),
            botName(botId),
            rowTime(task.updatedAt),
          ),
          lead: avatar(botId),
          first: <Marked text={title} query={query} />,
          second: (
            <>
              {`${botName(botId)} · ${SEARCH_WORDS.settled}`}
              <ResultAge at={task.updatedAt} />
            </>
          ),
          hint: TASK_MENU_WORDS.restore,
          ...nameRank(title, query),
          open: () => reopen(rowKey, task, title, () => onOpen({ kind: "task", botId, key })),
        });
      });
    const settledNext = messages.status === "done" && messages.reply.settledNext;
    const more = messages.status === "done" && messages.settledMore;
    const taskLines: string[] = discoveryFailed ? [SEARCH_WORDS.tasksStale] : [];
    if (more === "failed") taskLines.push(SEARCH_WORDS.settledFailed);
    out.push({
      id: "tasks",
      name: "Tasks",
      count: taskRows.length + settledRows.length,
      lines: taskLines,
      ...(more === "failed" && { tone: "danger" as const }),
      sections: [
        { line: null, rows: rankRows(taskRows) },
        ...(settledRows.length > 0 ? [{ line: null, rows: rankRows(settledRows) }] : []),
      ],
      actions:
        settledNext && more !== "loading"
          ? [
              action("tasks:more", SEARCH_WORDS.moreSettled, () => {
                setShown((now) => new Set([...now, "tasks"]));
                void searchSettled(gen, query, settledNext);
              }),
            ]
          : [],
      searching: more === "loading",
    });

    out.push(messagesGroup());
    out.push(filesGroup());

    const linkRows: Row[] = links
      .flatMap((link) => {
        const task = taskByKey.get(link.sessionKey);
        // A chat settled while it is open has left the list, and can't be opened from here.
        return task && findIn(link.address, query) ? [{ link, task }] : [];
      })
      .map(({ link, task }) => {
        const { botId, title } = task;
        const rowKey = `link:${link.sessionKey}:${link.messageId}:${link.address}`;
        return {
          key: rowKey,
          kind: "link",
          name: linkRowName(link, title),
          lead: (
            <span className="s-icon">
              <LinkIcon />
            </span>
          ),
          first: link.host ?? link.address,
          address: { text: link.address, refused: link.refused !== null },
          second: `${title} · ${botName(botId)}`,
          hint: "Go to message",
          ...(link.refused ? { note: { text: linkRefusedLine(link.refused) } } : {}),
          open: () =>
            openMessage(
              rowKey,
              {
                botId,
                sessionKey: link.sessionKey,
                sessionId: task.sessionId,
                messageId: link.messageId,
                timestamp: null,
                role: link.role,
              },
              true,
              title,
            ),
        };
      });
    out.push({
      id: "links",
      name: "Links",
      count: linkRows.length,
      lines: [],
      sections: [{ line: null, rows: linkRows }],
      actions: [],
      searching: false,
    });

    out.push(routinesAsked ? routinesGroup() : keptRoutinesGroup());

    const engineHere = state.connection.engine === true;
    // Text size is no page of Settings: its keys are in the list of shortcuts.
    const zoomRows: Row[] =
      query.length >= 2 &&
      [ZOOM_FOUND.title, ...ZOOM_FOUND.foundBy].some((word) => findIn(word, query))
        ? [
            {
              key: "setting:zoom-shortcuts",
              kind: "setting",
              name: `Setting ${ZOOM_FOUND.title}`,
              lead: (
                <span className="s-icon">
                  <SettingsIcon />
                </span>
              ),
              first: <Marked text={ZOOM_FOUND.title} query={query} />,
              second: ZOOM_FOUND.line,
              hint: "Open",
              open: () => onOpen({ kind: "zoom-shortcuts" }),
            },
          ]
        : [];
    const settingRows: Row[] = settingEntries(
      engineHere,
      {
        people: state.people !== undefined,
        access:
          t3CodeShown ||
          member ||
          accessNotYet ||
          connectionsListed(
            engineHere,
            state.connection.google,
            state.connections?.accounts,
            state.serviceLinks?.offered,
          ),
        computerUse,
        teams: state.connection.botTeams === true,
        skills: state.connection.library === true,
        notifications: bridge.notifications !== undefined,
        voice: bridge.speech?.choice !== undefined || replies,
        replies,
        languages,
        services: speechServices,
        runsBots: runs,
        phones,
      },
      aboutYou,
    )
      .filter(
        ([, name, line, also = []]) =>
          findIn(name, query) ||
          (line !== null && findIn(line, query)) ||
          also.some((word) => findIn(word, query)),
      )
      .map(([section, name, line]) => {
        const row = settingRow(engineHere, section, query, dictationOff);
        const title = row === CLAWTRATE_HELP.row ? CLAWTRATE_HELP.title : name;
        const detail = row === CLAWTRATE_HELP.row ? name : line;
        return {
          key: `setting:${section}`,
          kind: "setting",
          name: `Setting ${title}`,
          lead: (
            <span className="s-icon">
              <SettingsIcon />
            </span>
          ),
          first: <Marked text={title} query={query} />,
          ...(detail === null ? {} : { second: detail }),
          hint: "Open",
          open: () => onOpen({ kind: "setting", section, ...(row ? { row } : {}) }),
        };
      });
    // Its row is a page down in Computers: found here, it opens the sheet that row opens.
    if (
      engineHere &&
      bringsOver &&
      query.length >= 2 &&
      BRING_WORDS.foundBy.some((word) => findIn(word, query)?.[0] === 0)
    )
      settingRows.push({
        key: "setting:bring-over",
        kind: "setting",
        name: `Setting ${BRING_WORDS.title}, ${where}`,
        lead: (
          <span className="s-icon">
            <SettingsIcon />
          </span>
        ),
        first: <Marked text={BRING_WORDS.title} query={query} />,
        second: `${MACHINES_WORDS.name} · ${where}`,
        hint: "Open",
        open: () => onOpen({ kind: "bring-over" }),
      });
    // A bot's model is in that bot's settings, not a page of these (#6567): of the bot in view.
    if (engineHere && modelBot && query.length >= 2 && findIn("Models", query)?.[0] === 0)
      settingRows.unshift({
        key: "setting:bot-model",
        kind: "setting",
        name: `Setting Model, ${modelBot.name}`,
        lead: (
          <span className="s-icon">
            <SettingsIcon />
          </span>
        ),
        first: <Marked text="Model" query={query} />,
        second: `${modelBot.name}’s settings`,
        hint: "Open",
        open: () => onOpen({ kind: "bot-model", botId: modelBot.id }),
      });
    out.push({
      id: "settings",
      name: "Settings",
      count: settingRows.length + zoomRows.length,
      lines: [],
      sections: [{ line: null, rows: [...settingRows, ...zoomRows] }],
      actions: [],
      searching: false,
    });
    // A group holding a bot or task named by the query first, then one holding its words, each
    // group otherwise where it was (`rankGroups`). Older messages come last whatever they hold:
    // they are read on for while the person looks at the rest.
    const older = olderGroup();
    // If a late result was never shown, do not display its stale text just to offer a retry.
    const tasksGroup = out.find((group) => group.id === "tasks");
    const offered = new Set<() => void>();
    for (const key of waiting) {
      const check = checks.get(key);
      if (!check || !tasksGroup) continue;
      if (!check.retry) tasksGroup.searching = true;
      else if (!offered.has(check.retry)) {
        offered.add(check.retry);
        tasksGroup.actions.push({
          ...action("check:" + key, check.hint + " in Settled", check.retry),
          chat: key,
        });
      }
    }
    return [...rankGroups(out), ...older];

    // Neither is drawn: the palette's one status line says the search is offline or still going.
    function notDrawn(group: Pick<Group, "id" | "name">): Group {
      return { ...group, count: 0, lines: [], sections: [], actions: [], searching: false };
    }

    function searching(group: Pick<Group, "id" | "name">): Group {
      return { ...group, count: 0, lines: [], sections: [], actions: [], searching: true };
    }

    function messageRows(
      hits: MessageHit[],
      reply: MessageSearch,
      wasListed: ReadonlySet<string>,
    ): Row[] {
      const rows: Row[] = newestFirst(hits).map((hit) => {
        const task = taskByKey.get(hit.sessionKey);
        const title = hitTitle(task, reply, hit.sessionKey);
        const sender = hitSender(hit, botName);
        const who = messageSender(sender, botName(hit.botId));
        const snippet = hit.plain ? hit.snippet : snippetText(hit.snippet);
        const rowKey = `message:${hit.sessionKey}:${hit.messageId}`;
        const settled = !task && hit.settled === true;
        return whileChecking(hit.sessionKey, {
          key: rowKey,
          chat: hit.sessionKey,
          kind: "message" as const,
          name: messageRowName(
            settled ? SEARCH_WORDS.settledTitle(title) : title,
            sender,
            botName(hit.botId),
            hit.timestamp,
            snippet,
          ),
          lead: avatar(hit.botId),
          first: (
            <>
              <span className="s-title">{title}</span>
              <span className="s-meta">
                {" · "}
                {who}
                {settled && ` · ${SEARCH_WORDS.settled}`}
                <ResultAge at={hit.timestamp} className="s-time" />
              </span>
            </>
          ),
          second: <span className="s-clamp">{snippet}</span>,
          // Whether the chat still loads that message shows only once it is reopened.
          hint: settled ? TASK_MENU_WORDS.restore : "Go to message",
          ...textRank(snippet, query),
          open: () =>
            settled
              ? reopen(rowKey, { botId: hit.botId, key: hit.sessionKey }, title, () =>
                  openMessage(rowKey, hit, true, title),
                )
              : openMessage(rowKey, hit, wasListed.has(hit.sessionKey), title),
        });
      });
      // A message with the query's words as typed first, then the rest, each newest first.
      return rankRows(rows);
    }

    function messagesGroup(): Group {
      const base = { id: "messages" as const, name: "Messages" };
      const group = messagesGroupOf(
        messages,
        listedBotsNow.map((bot) => bot.id),
        botName,
      );
      if (group.drawn === "no") return notDrawn(base);
      if (group.drawn === "searching") return searching(base);
      const listed = messages.status === "done" ? messages.listed : new Set<string>();
      return {
        ...base,
        count: group.count,
        lines: group.lines,
        ...(group.tone ? { tone: group.tone } : {}),
        sections: group.sections.map((section) => ({
          line: section.line,
          ...(section.tone ? { tone: section.tone } : {}),
          rows: messageRows(section.hits, section.reply, listed),
        })),
        actions: group.actions.map((each) =>
          action(each.key, each.label, () => {
            if (each.kind === "retry") void searchMessages(gen, query);
            else if (each.kind === "retry-bot") retryEachBot(gen, query, each.botId);
            else searchEach(gen, query, each.bots);
          }),
        ),
        searching: group.searching,
      };
    }

    function olderGroup(): Group[] {
      const group = olderGroupOf(messages);
      if (!group || messages.status !== "done") return [];
      const { listed } = messages;
      const { below, count, name, reading, searching } = group;
      const sections = group.sections.map(({ hits, reply }) => ({
        line: null,
        rows: messageRows(hits, reply, listed),
      }));
      // Its line is the group's own while nothing stands above it, from the first time on.
      const alone = sections.every(({ rows }) => rows.length === 0);
      const row = (label: string, after: SearchedTo | null): Row => ({
        ...action("messages:older", label, () => {
          if (after) void searchOlder(gen, query, after, true);
        }),
        ...(after ? {} : { idle: true as const }),
      });
      return [
        {
          id: "older",
          name,
          count,
          lines: below && alone ? [below.line] : [],
          sections,
          actions: [],
          ...(below && {
            below: {
              line: alone ? null : below.line,
              rows: [
                row(below.action.label, below.action.after),
                ...below.sections.flatMap(({ hits, reply }) => messageRows(hits, reply, listed)),
              ],
            },
          }),
          searching,
          reading,
        },
      ];
    }

    function filesGroup(): Group {
      const group = fileResults(
        files,
        listedBotsNow.map((bot) => bot.id),
        botName,
        where,
      );
      const rows = group.rows.map(({ key, first, second, spoken, open }): Row => ({
        key,
        kind: open.kind,
        name: spoken,
        second,
        lead: (
          <span className="s-icon">
            <FileIcon />
          </span>
        ),
        first: middleCut(first),
        hint: where ? "Open" : "Names only",
        ...(fileNote === key
          ? {
              note: {
                text: "Opening a file from search is unavailable until the gateway can bind the read to the workspace searched.",
              },
            }
          : {}),
        open: () => (where ? onOpen(open) : setFileNote(key)),
      }));
      return {
        id: "files",
        name: "Files",
        count: rows.length,
        lines: group.lines,
        searching: group.searching,
        sections: [{ line: null, rows }],
        actions: group.actions.map(({ key, label, open }) =>
          action(key, label, () => searchFileBots(gen, query, open.bots)),
        ),
      };
    }

    function routineRow(routine: Pick<RoutineHit, "id" | "name" | "botId" | "enabled">, why = "") {
      const owner = botName(routine.botId);
      const state = routine.enabled ? "On" : "Off";
      return {
        key: `routine:${routine.id}`,
        kind: "routine",
        name: `Routine ${routine.name}, ${owner}, ${state.toLowerCase()}. Opens routine.`,
        lead: (
          <span className="s-icon">
            <ClockIcon />
          </span>
        ),
        first: <Marked text={routine.name} query={query} />,
        second: `${owner} · ${state}${why}`,
        hint: "Open routine",
        open: () => onOpen({ kind: "routine", botId: routine.botId, id: routine.id }),
      } satisfies Row;
    }

    /** On the engine: the routines held here, found by name. */
    function keptRoutinesGroup(): Group {
      const { status, routines: kept, omitted } = state.routines;
      const rows = ordered(kept.filter((routine) => botsById.has(routine.botId)))
        .filter((routine) => findNamed(routine.name, query))
        .map((routine) => ({ ...routineRow(routine), ...nameRank(routine.name, query) }));
      const failed = status === "error";
      return {
        id: "routines",
        name: "Routines",
        count: rows.length,
        lines: failed
          ? [kept.length > 0 ? SEARCH_WORDS.routinesStale : SEARCH_WORDS.routinesFailed]
          : [],
        ...(failed && { tone: "danger" as const }),
        sections: [
          { line: omitted > 0 ? omittedWords(omitted, where) : null, rows: rankRows(rows) },
        ],
        actions: [],
        searching: connected && kept.length === 0 && (status === "idle" || status === "loading"),
      };
    }

    function routinesGroup(): Group {
      const base = { id: "routines" as const, name: "Routines" };
      if (routines.status === "offline") return notDrawn(base);
      if (routines.status === "idle" || routines.status === "searching") return searching(base);
      if (routines.status === "failed")
        return {
          ...base,
          count: 0,
          lines: [`Couldn't search routines: ${routines.error}.`],
          tone: "danger",
          sections: [],
          actions: [action("routines:retry", "Try again", () => void routinePage(gen, query, 0))],
          searching: false,
        };
      const { last, more } = routines;
      const total = last.total ?? routines.routines.length;
      const rows: Row[] = routines.routines.map((routine) => {
        const onlyId =
          findIn(routine.id, query) !== null &&
          !findIn(routine.name, query) &&
          !findIn(routine.description, query) &&
          !findIn(routine.botId, query) &&
          !findIn(botName(routine.botId), query);
        return routineRow(routine, onlyId ? ` · Matched its id, ${routine.id}` : "");
      });
      // Only what a person acts on, or a paging that stopped, has a line.
      const lines: string[] = [];
      const actions: Row[] = [];
      if (more === "changed")
        lines.push(
          "The list of routines changed while more were loading. Search again to see it from the start.",
        );
      else if (typeof more === "object" && more !== null) {
        lines.push(`Couldn't load more routines: ${more.error}.`);
        actions.push(
          action(
            "routines:more-retry",
            "Try again",
            () => void routinePage(gen, query, last.nextOffset ?? 0),
          ),
        );
      } else if (last.hasMore && last.nextOffset !== null && more !== "loading") {
        actions.push(
          action(
            "routines:more",
            `Show ${Math.min(total - routines.routines.length, last.routines.length || 50)} more routines`,
            () => void routinePage(gen, query, last.nextOffset!),
          ),
        );
      }
      return {
        ...base,
        count: rows.length,
        lines,
        sections: [{ line: null, rows }],
        actions,
        searching: more === "loading",
      };
    }

    function savedGroup({
      answers,
      marks,
      next,
      busy,
      failed,
      away,
      more,
      mark,
    }: NonNullable<typeof saved>): Group {
      let count = 0;
      const rows = answers.flatMap((answer): Row[] => {
        const { messageId, botId, taskId, savedAt, archivedTitle, text: line } = answer;
        const task = taskByKey.get(taskId);
        const bot = botsById.get(botId);
        // The chat's title from the list while it is there, from the engine's record after. An
        // older engine names only a settled chat's.
        const title =
          task?.title ?? answer.title ?? (bot?.archivedTasks ? archivedTitle : undefined);
        if (!bot || title === undefined || (task && task.botId !== botId)) return [];
        const settled = !task && archivedTitle !== undefined;
        const shut = settled && (answer.cantChange === true || !canOperate);
        const key = `saved:${messageId}`;
        const hit = {
          botId,
          sessionKey: taskId,
          sessionId: task?.sessionId ?? null,
          messageId,
          timestamp: null,
          role: "assistant" as const,
        };
        const read = (why: string) => {
          asked.current = null;
          setOpening(null);
          const { start, nextOffset: from } = answer;
          setReadHere({
            ...{ messageId, title: `${title} · ${botName(botId)}`, why, start },
            ...(from !== undefined && { from }),
          });
        };
        const unopened = (line?: string) =>
          read(
            line
              ? `${line.replace(/[^.!?]$/, "$&.")} ${SEARCH_WORDS.savedReadHere}`
              : SEARCH_WORDS.savedNotShown,
          );
        const go = () => openMessage(key, hit, true, title, unopened);
        const did = marks.get(messageId)?.state;
        const note = did && SAVED_NOTE[did];
        const gone = did === "removed" || did === "adding" || did === "not-added";
        if (!gone) count++;
        const idle = did === "removing" || did === "adding";
        const does = gone ? SEARCH_WORDS.putBack : SEARCH_WORDS.remove;
        const aside: Row = {
          key: `${key}:aside`,
          chat: taskId,
          kind: "action",
          name: `${does}, ${title}, ${botName(botId)}: ${line}`,
          first: does,
          ...(idle && { idle: true as const }),
          turns: true,
          open: () => mark(answer, gone),
        };
        return [
          {
            key,
            chat: taskId,
            kind: "message",
            name: `${settled ? SEARCH_WORDS.settledTitle(title) : title}, ${botName(botId)}, saved ${stampTime(savedAt)}: ${line}`,
            lead: <Avatar bot={bot} />,
            first: (
              <>
                <span className="s-title">{title}</span>
                <span className="s-meta">
                  <span className="s-saved-separator"> · </span>
                  {botName(botId)}
                  {settled && ` · ${SEARCH_WORDS.settled}`}
                  <ResultAge at={savedAt} className="s-time" />
                </span>
              </>
            ),
            second: <span className="s-clamp">{line}</span>,
            hint:
              shut || away
                ? SEARCH_WORDS.readSaved
                : settled
                  ? TASK_MENU_WORDS.restore
                  : "Go to message",
            ...(note && { note }),
            open: () => {
              if (away) read(SEARCH_WORDS.savedAway(where ?? gatewayName));
              else if (shut) read(SEARCH_WORDS.savedShut);
              else if (settled) reopen(key, { botId, key: taskId }, title, go, unopened);
              else go();
            },
            ...(canOperate && !away && { aside }),
          },
        ];
      });
      return {
        id: "saved",
        name: "Saved answers",
        count,
        hasRemoved: count < rows.length,
        lines: away
          ? [SEARCH_WORDS.savedListAway(where ?? gatewayName)]
          : failed
            ? [SEARCH_WORDS.savedFailed]
            : [],
        ...(failed && !away && { tone: "danger" as const }),
        sections: [{ line: null, rows }],
        actions:
          !busy && !away && (failed || next)
            ? [action("saved:more", failed ? SEARCH_WORDS.tryAgain : SEARCH_WORDS.moreSaved, more)]
            : [],
        searching: busy !== undefined && !away,
      };
    }

    function action(key: string, label: string, run: () => void): Row {
      return { key, kind: "action", name: label, first: label, open: run };
    }
  }, [
    query,
    unreadState,
    unread,
    bridge,
    saved,
    canOperate,
    themeFilter,
    appearance.saved,
    current,
    side,
    shortcut,
    listedBotsNow,
    elsewhere,
    state.apps,
    state.discovery,
    state.connection.engine,
    state.people,
    state.connection.google,
    state.connection.botTeams,
    state.connection.library,
    state.connections?.accounts,
    state.serviceLinks?.offered,
    computerUse,
    runs,
    bringsOver,
    t3CodeShown,
    member,
    accessNotYet,
    phones,
    aboutYou,
    replies,
    languages,
    dictationOff,
    speechServices,
    where,
    gatewayName,
    routinesAsked,
    state.routines,
    connected,
    tasks,
    linkGateway,
    taskByKey,
    botsById,
    botName,
    links,
    checks,
    messages,
    routines,
    files,
    fileNote,
    onOpen,
    openMessage,
    searchMessages,
    reopen,
    searchOlder,
    searchSettled,
    searchEach,
    retryEachBot,
    searchFileBots,
    routinePage,
  ]);

  const drawn = groups.filter((group) => group.hasRemoved || isDrawn(group));
  const pending = groups.some((group) => group.searching);
  const reading = groups.some((group) => group.reading);
  const found = groups.reduce((sum, group) => sum + group.count, 0);
  const older = messages.status === "done" ? messages.older : undefined;
  const below = groups.find((group) => group.below)?.below;
  // Whether the search's own lines come first: what the person asked for below doesn't move them.
  const noneAbove = found - (below ? below.rows.length - 1 : 0) === 0;
  // The quiet lines of the search itself (`searchStatus`). After "Search each bot for more" each
  // bot's own line says what its reply left out, under Messages.
  const searched = choosing
    ? found
      ? []
      : ["No themes found."]
    : searchStatus({
        query,
        pending,
        groups,
        firstReply:
          messages.status === "done" && messages.each === null
            ? wholeReply(
                messages.reply,
                older && { ...older, replies: older.replies.slice(0, older.asked) },
              )
            : null,
        readsOn: older !== undefined,
        saysHowFar:
          below !== undefined || (messages.status === "done" && !!messages.reply.settledNext),
        discoveryFailed: state.discovery.status === "error",
        connected,
        notSearched: "Messages, files and routines",
        gatewayName,
        where,
        others,
      });

  const status = !saved
    ? searched
    : drawn.length > 0
      ? []
      : [
          pending
            ? SEARCH_WORDS.savedLoading
            : canOperate
              ? SEARCH_WORDS.savedNone
              : SEARCH_WORDS.savedNoneHere,
        ];

  /** The rows and actions shown, in order, with the opening line and its action under its row. */
  const view = useMemo(() => {
    const options: Row[] = [];
    const out = drawn.map((group) => {
      const total = group.sections.reduce((sum, section) => sum + section.rows.length, 0);
      // A new message can push the chosen row just beyond the cut.
      let left = FIRST_ROWS;
      if (group.id === "messages" && activeKey && !shown.has(group.id)) {
        const chosen = group.sections
          .flatMap((section) => section.rows)
          .findIndex((row) => row.key === activeKey);
        left = Math.max(left, chosen + 1);
      }
      const full =
        group.id === "themes" || group.id === "saved" || shown.has(group.id) || total <= left;
      const drawnRows = (rows: Row[]) =>
        rows.flatMap((row): Row[] => {
          if (opening?.rowKey !== row.key) return [row];
          const note =
            opening.status === "loading"
              ? { text: SEARCH_WORDS.opening }
              : opening.line
                ? {
                    text: opening.line,
                    ...(opening.status === "failed" ? { tone: "danger" as const } : {}),
                  }
                : undefined;
          const marked: Row = note ? { ...row, note } : row;
          const follow: Row[] =
            opening.status === "earlier" || opening.status === "missing"
              ? [
                  {
                    key: `${row.key}:latest`,
                    chat: row.chat,
                    kind: "action",
                    name: SEARCH_WORDS.openLatest,
                    first: SEARCH_WORDS.openLatest,
                    open: () => {
                      const gone =
                        goneLine(opening.hit.botId, opening.key, null) ??
                        unheldLine(latest.current.state, opening.key, true);
                      if (gone) setOpening({ ...opening, status: "gone", line: gone });
                      else {
                        if (opened.current === opening.key) opened.current = null;
                        onOpen({
                          kind: "task",
                          botId: opening.hit.botId,
                          key: opening.key,
                          latest: true,
                        });
                      }
                    },
                  },
                ]
              : opening.status === "failed"
                ? [
                    {
                      key: `${row.key}:retry`,
                      chat: row.chat,
                      kind: "action",
                      name: SEARCH_WORDS.tryAgain,
                      first: SEARCH_WORDS.tryAgain,
                      open: () => {
                        // A refused first open left this view without the task. Ask for it again.
                        if (
                          opening.pageFrom !== undefined ||
                          opening.reopening ||
                          !latest.current.state.transcripts[opening.key]
                        )
                          return row.open();
                        const retry: Opening = {
                          ...opening,
                          status: "loading",
                          line: null,
                          reread: true,
                        };
                        setOpening(retry);
                        asked.current = retry;
                        load(retry);
                      },
                    },
                  ]
                : [];
          return [marked, ...follow];
        });
      const sections = group.sections.map((section) => {
        const rows = full ? section.rows : section.rows.slice(0, Math.max(0, left));
        left -= rows.length;
        const withOpening = drawnRows(rows);
        options.push(...withOpening);
        return { ...section, rows: withOpening };
      });
      const [one, many] = GROUP_WORD[group.id];
      const showAll: Row[] = full
        ? []
        : [
            {
              key: `${group.id}:all`,
              kind: "action",
              name: `Show all ${total} ${total === 1 ? one : many}`,
              first: `Show all ${total} ${total === 1 ? one : many}`,
              open: () => setShown((now) => new Set([...now, group.id])),
            },
          ];
      const actions = [...showAll, ...group.actions];
      options.push(...actions);
      const under = group.below && { ...group.below, rows: drawnRows(group.below.rows) };
      if (under) options.push(...under.rows);
      return { group, sections, actions, below: under };
    });
    return { groups: out, options };
  }, [drawn, shown, activeKey, opening, goneLine, onOpen, load]);

  const options = view.options;
  const preferred = choosing ? `theme:${current}` : null;
  const held = options
    .flatMap((row) => (row.aside ? [row, row.aside] : [row]))
    .find((row) => row.key === (activeKey ?? preferred));
  // If a chosen message, a chat or a computer goes away, Enter waits for the same row or a new choice.
  // Another computer can have the same chat key as this one.
  const away =
    !held &&
    activeKey !== null &&
    (selected.current.remote ||
      (chose.current && selected.current.kind === "message") ||
      (selected.current.chat !== undefined && !taskByKey.has(selected.current.chat)));
  const active = held ?? (away || showUnread ? null : (options[0] ?? null));
  // The active row is held by identity, so a group filling in above it does not move it; only an
  // exact match arriving first takes its place, until the person moves it themselves.
  const first = options[0];
  const select = useCallback((row: Row) => {
    selected.current = row.remote ? { remote: true } : { chat: row.chat, kind: row.kind };
    setActiveKey(row.key);
  }, []);
  useEffect(() => {
    if (activeKey === null && active) select(active);
    else if (away) chose.current = true;
    else if (!chose.current && first?.exact && first.key !== activeKey) select(first);
  }, [activeKey, active, away, first, select]);
  const pick = useCallback(
    (row: Row) => {
      chose.current = true;
      select(row);
    },
    [select],
  );
  const listing = choosing || query !== "" || showUnread || saved !== null;
  const activeId = active && !reader ? `s-opt-${cssId(active.key)}` : undefined;

  // The live region says only what the screen says, once nothing in view is pending.
  useEffect(() => {
    if ((!query && !saved) || pending || reading) {
      setSaid("");
      return;
    }
    const timer = setTimeout(() => {
      const facts = drawn.map((group) => ({
        ...group,
        // With all read, the action's row says so.
        lines: [...group.lines, ...(group.below?.rows[0]?.idle ? [group.below.rows[0].name] : [])],
        sections: [...group.sections, ...(group.below ? [group.below] : [])],
      }));
      const did = [...(saved?.marks.values() ?? [])].at(-1);
      setSaid((did && SAVED_NOTE[did.state]?.text) ?? announcement(facts, status));
    }, SAY_AFTER_MS);
    return () => clearTimeout(timer);
    // `drawn` follows from `groups`, and `status` from them, the query and the connection.
  }, [query, saved, pending, reading, groups, status.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    fieldRef.current?.focus();
    // Opened again with the words kept: typing replaces them, an arrow key keeps them.
    fieldRef.current?.select();
  }, []);

  // A direct theme shortcut has an active row on mount. Only an open dialog can scroll it into view.
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const move = (to: number) => {
    const next = options[Math.max(0, Math.min(options.length - 1, to))];
    if (next) pick(next);
  };
  const groupStarts = view.groups
    .map(
      ({ sections, actions, below }) =>
        sections.flatMap((section) => section.rows)[0] ?? actions[0] ?? below?.rows[0],
    )
    .filter((row): row is Row => row !== undefined)
    .map((row) => options.indexOf(row));
  const index = active ? options.findIndex((row) => row === active || row.aside === active) : -1;

  // A desktop menu choice goes straight to the window. A keystroke targets the field.
  useEffect(() => {
    const host = dialogRef.current?.ownerDocument?.defaultView;
    if (!host) return;
    const changeTheme = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        composing(event) ||
        event.altKey ||
        !event.shiftKey ||
        !(mac ? event.metaKey : event.ctrlKey) ||
        event.key.toLowerCase() !== "y" ||
        modalOver() !== dialogRef.current
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      setThemeFilter((previous) => previous ?? "");
      fieldRef.current?.select();
    };
    host.addEventListener("keydown", changeTheme, true);
    return () => host.removeEventListener("keydown", changeTheme, true);
  }, [mac]);

  // What dragging a chat's row to the message box does, from the keyboard.
  const linkable = state.connection.engine && !choosing ? active?.drag : undefined;
  const target = linkable ? linksHere(linkable.key) : null;
  const linkActive =
    linkable && target
      ? () => {
          onClose();
          target.link(linkable.link);
        }
      : null;

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    // The window's own shortcuts stay behind the palette while it is open.
    event.stopPropagation();
    if (composing(event)) return;
    const command = mac ? event.metaKey : event.ctrlKey;
    if (command && event.key.toLowerCase() === "k") {
      event.preventDefault();
      fieldRef.current?.select();
      return;
    }
    // An input method's keys, and Cancel's own, are left alone: only the field moves the list.
    if (event.target !== fieldRef.current || reader) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (unreadButton.current) unreadButton.current.focus();
      else move(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(index - 1);
    } else if (event.key === "ArrowRight" && active?.aside) {
      event.preventDefault();
      pick(active.aside);
    } else if (event.key === "ArrowLeft" && options[index]?.aside === active && active) {
      event.preventDefault();
      pick(options[index]!);
    } else if (event.key === "PageDown") {
      event.preventDefault();
      const next = groupStarts.find((start) => start > index);
      if (next !== undefined) move(next);
    } else if (event.key === "PageUp") {
      event.preventDefault();
      const previous = groupStarts.filter((start) => start < index).at(-1);
      if (previous !== undefined) move(previous);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      // Held from the press on Unread or Saved, or on Remove, it does nothing more.
      if (!active || ((showUnread || saved) && event.repeat)) return;
      pick(active);
      if (command && linkActive) linkActive();
      else active.open();
    } else if (event.key === "Enter") {
      // Shift+Enter hands a link to the browser only once the link confirmation exists (#71).
      event.preventDefault();
    } else if (
      event.key === "Tab" &&
      !unreadButton.current &&
      !savedOffered &&
      !cancelRef.current?.checkVisibility()
    ) {
      // The field is the palette's one stop, unless Unread, Saved or Cancel (on the phone) shows beside it.
      event.preventDefault();
    }
  };

  // A task's row is dragged onto a chat on the desktop layout only: below 688 px Search is a full
  // screen with Cancel (search.css), and there, as for a touch, a row opens on a press alone.
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const observer = new ResizeObserver(() => setWide(!cancelRef.current?.checkVisibility()));
    observer.observe(dialog);
    return () => observer.disconnect();
  }, []);
  /** The kind of pointer that last pressed a row. */
  const pressedWith = useRef("mouse");
  /** A task's row is being dragged from here. */
  const dragging = useRef(false);
  useEffect(
    () => () => {
      if (dragging.current) dragThread(null);
    },
    [],
  );
  /**
   * Search out of the way of a drag, or back. A modal dialog leaves the rest of the window inert,
   * where nothing can be dropped: aside, it stays over the window as a popover, which holds nothing
   * else, faded out and letting the pointer through to the chat behind it.
   */
  const stepAside = (aside: boolean) => {
    const dialog = dialogRef.current;
    if (!dialog || (dialog.dataset.aside !== undefined) === aside) return;
    if (aside) {
      dialog.close();
      dialog.popover = "manual";
      dialog.showPopover();
    } else {
      dialog.hidePopover();
      dialog.removeAttribute("popover");
      dialog.showModal();
    }
    // Shown afresh, it doesn't play its opening motion again; and it is drawn as it is before its
    // look changes, so that the change fades rather than jumps.
    dialog.dataset.dragged = "";
    void getComputedStyle(dialog).opacity;
    dialog.toggleAttribute("data-aside", aside);
  };
  const dragStart = (row: Row, event: DragEvent<HTMLElement>) => {
    if (!row.drag || !wide || pressedWith.current === "touch") return event.preventDefault();
    // The same as a task's row in the sidebar carries: a composer reads the key from it.
    event.dataTransfer.setData(THREAD_DRAG_TYPE, row.drag.link);
    event.dataTransfer.setData("text/plain", row.drag.link);
    event.dataTransfer.effectAllowed = "copyLink";
    dragThread(row.drag.key);
    dragging.current = true;
    // Hidden in its own dragstart, the row would end the drag: Search steps aside a frame later.
    requestAnimationFrame(() => {
      if (dragging.current) stepAside(true);
    });
  };
  const dragEnd = (event: DragEvent<HTMLElement>) => {
    dragging.current = false;
    dragThread(null);
    if (event.dataTransfer.dropEffect !== "none") {
      // Taken: Search closes, and focus stays where the task went (the composer that took it),
      // put there as it closes, never a frame later.
      const active = document.activeElement;
      const there =
        active instanceof HTMLElement && !dialogRef.current?.contains(active) ? active : null;
      onClose();
      there?.focus();
      return;
    }
    // Let go where nothing took it, or cancelled: Search is back as it was.
    stepAside(false);
    fieldRef.current?.focus();
  };
  const optionDrag = (row: Row) =>
    row.drag && wide
      ? {
          start: (event: DragEvent<HTMLElement>) => dragStart(row, event),
          end: dragEnd,
          press: (pointer: string) => {
            pressedWith.current = pointer;
          },
          release: () => {
            fieldRef.current?.focus();
          },
        }
      : undefined;

  const statusLines = status.length > 0 && (
    <div data-testid="search-status">
      {status.map((line) => (
        <p className="s-status" key={line}>
          {line}
        </p>
      ))}
    </div>
  );

  return (
    <dialog
      ref={dialogRef}
      className="search-layer"
      aria-label={choosing ? "Change theme" : "Search"}
      data-testid="search-palette"
      onCancel={(event) => {
        event.preventDefault();
        leave();
      }}
    >
      <div className="s-scrim" onClick={onClose} />
      <div className="s-palette" onKeyDown={onKey}>
        <div className="s-head">
          <span className="s-glass">
            <SearchIcon />
          </span>
          <input
            ref={fieldRef}
            className="s-field"
            type="text"
            role="combobox"
            aria-label={choosing ? "Filter themes" : "Search"}
            aria-expanded={listing && !reader}
            aria-controls="s-results"
            aria-autocomplete="list"
            aria-activedescendant={listing ? activeId : undefined}
            placeholder={
              choosing
                ? "Filter themes"
                : state.connection.apps && !routinesAsked
                  ? SEARCH_WORDS.placeholderWithApps
                  : SEARCH_WORDS.placeholder
            }
            maxLength={MAX_SEARCH_QUERY_CHARS}
            autoComplete="off"
            spellCheck={false}
            value={themeFilter ?? text}
            onChange={(event) => {
              if (choosing) {
                setThemeFilter(event.target.value);
                setActiveKey(null);
              } else setText(event.target.value);
            }}
          />
          {available && !showUnread && !saved && (
            <button
              ref={unreadButton}
              type="button"
              className="button s-unread"
              onClick={() => {
                setActiveKey(null);
                setSavedOn(false);
                setShowUnread(true);
                fieldRef.current?.focus();
              }}
            >
              Unread
            </button>
          )}
          <button
            ref={cancelRef}
            type="button"
            className="button s-cancel"
            data-variant="quiet"
            onClick={leave}
          >
            {saved || showUnread || (choosing && !themesFirst) ? "Back" : "Cancel"}
          </button>
          {savedOffered && (
            <button
              type="button"
              className="button s-filter"
              data-size="sm"
              aria-label="Saved answers"
              aria-pressed={savedOn}
              onClick={() => showSaved(!savedOn)}
            >
              Saved
            </button>
          )}
        </div>
        {reader && saved ? (
          <SavedReader
            key={reader.messageId}
            {...reader}
            stamp={saved.stamp}
            away={saved.away ? (where ?? gatewayName) : null}
            wide={wide}
            onBack={leave}
          />
        ) : listing ? (
          <div
            className="s-body"
            ref={listRef}
            data-empty={
              (!choosing && !pending && drawn.length === 0 && status.length === 1) || undefined
            }
          >
            {/* With nothing found the lines come first, above an action that searches further. */}
            {noneAbove && statusLines}
            <div id="s-results" role="listbox" aria-label="Results">
              {view.groups.map(({ group, sections, actions, below: under }) => (
                <div
                  key={group.id}
                  className="s-group"
                  role="group"
                  aria-labelledby={`s-g-${group.id}`}
                  aria-describedby={group.lines.length ? `s-l-${group.id}` : undefined}
                  data-group={group.id}
                  data-tone={group.tone}
                  data-testid={`search-group-${group.id}`}
                >
                  <div className="s-group-head" role="presentation">
                    <p className="s-group-name" id={`s-g-${group.id}`}>
                      {group.name}
                      {group.count > 0 || group.hasRemoved ? ` · ${group.count}` : ""}
                    </p>
                    {group.lines.length > 0 && (
                      <div className="s-group-lines" id={`s-l-${group.id}`}>
                        {group.lines.map((line) => (
                          <span className="s-line" key={line}>
                            {line || "\u00a0"}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {sections.map((section, i) => (
                    <div key={i} role="presentation">
                      {section.line && (
                        <div className="s-sub" data-tone={section.tone} role="presentation">
                          <span className="s-sub-line">{section.line}</span>
                        </div>
                      )}
                      {section.rows.map((row) =>
                        row.aside ? (
                          <div key={row.key} className="s-pair" role="presentation">
                            <Option row={row} active={row === active} onPick={pick} />
                            <Option row={row.aside} active={row.aside === active} onPick={pick} />
                          </div>
                        ) : (
                          <Option
                            key={row.key}
                            row={row}
                            active={row === active}
                            onPick={pick}
                            drag={optionDrag(row)}
                          />
                        ),
                      )}
                    </div>
                  ))}
                  {actions.map((row) => (
                    <Option key={row.key} row={row} active={row === active} onPick={pick} />
                  ))}
                  {/* It keeps its place with nothing left to say, so that no row moves. */}
                  {typeof under?.line === "string" && (
                    <div className="s-sub" role="presentation">
                      <span className="s-sub-line">{under.line || "\u00a0"}</span>
                    </div>
                  )}
                  {under?.rows.map((row) => (
                    <Option key={row.key} row={row} active={row === active} onPick={pick} />
                  ))}
                </div>
              ))}
            </div>
            {!noneAbove && statusLines}
          </div>
        ) : (
          where !== undefined && <p className="s-status s-idle">Results appear here as you type.</p>
        )}
        <p className="s-foot">
          {!reader && (
            <>
              ↑↓ Move · ↵ {choosing ? "Choose" : "Open"}
              {active?.aside && <> · → {active.aside.first}</>}
              {linkActive && ` · ${mac ? "⌘↵" : "Ctrl+↵"} ${LINK_CHAT_WORDS.here}`} ·{" "}
            </>
          )}
          Esc {saved || showUnread || (choosing && !themesFirst) ? "Back" : "Close"}
        </p>
        <p
          className="visually-hidden"
          role="status"
          aria-live="polite"
          data-testid="search-announcer"
        >
          {showUnread
            ? `${found} unread ${found === 1 ? "task" : "tasks"}`
            : choosing
              ? found
                ? `${found} ${found === 1 ? "theme" : "themes"}`
                : "No themes found."
              : said}
        </p>
      </div>
    </dialog>
  );
}

const cssId = (key: string) => key.replace(/[^A-Za-z0-9-]/g, (char) => `_${char.charCodeAt(0)}_`);

/** Tick only the visible age. Each option keeps its original accessible name. */
function ResultAge({ at, className }: { at: number | null; className?: string }) {
  const read = () => railAge(at, railClock.minute());
  const age = useSyncExternalStore(railClock.minutes, read, read);
  return age ? <span className={className}> · {age}</span> : null;
}

function Option({
  row,
  active,
  onPick,
  drag,
}: {
  row: Row;
  active: boolean;
  onPick: (row: Row) => void;
  /** A task's row that can be dragged onto a chat. */
  drag?:
    | undefined
    | {
        start: (event: DragEvent<HTMLElement>) => void;
        end: (event: DragEvent<HTMLElement>) => void;
        press: (pointer: string) => void;
        release: () => void;
      };
}) {
  return (
    <div
      id={`s-opt-${cssId(row.key)}`}
      className={row.kind === "action" ? "s-row s-action" : "s-row"}
      role="option"
      aria-selected={active}
      aria-disabled={row.idle}
      aria-label={row.note ? `${row.name} ${row.note.text}` : row.name}
      data-kind={row.kind}
      data-testid="search-option"
      onMouseMove={() => {
        if (!active) onPick(row);
      }}
      // The field keeps focus. A press on a row that can be dragged is let through, as a drag starts
      // only from one: focus waits on the row, inside the palette, and goes back on release.
      onMouseDown={drag ? undefined : (event) => event.preventDefault()}
      tabIndex={drag ? -1 : undefined}
      draggable={drag ? true : undefined}
      onPointerDown={drag ? (event) => drag.press(event.pointerType) : undefined}
      onMouseUp={drag?.release}
      onDragStart={drag?.start}
      onDragEnd={drag?.end}
      onClick={(event) => {
        if (row.turns && event.detail > 1) return;
        onPick(row);
        row.open();
      }}
    >
      {row.lead && <span className="s-lead">{row.lead}</span>}
      <span className="s-text">
        <span className="s-first">{row.first}</span>
        {row.address && (
          <span className="s-address" data-refused={row.address.refused || undefined}>
            {row.address.text}
          </span>
        )}
        {row.second && <span className="s-second">{row.second}</span>}
        {row.note && (
          <span className="s-note" data-tone={row.note.tone} data-testid="search-row-note">
            {row.note.text}
          </span>
        )}
      </span>
      {row.hint && (
        <span className="s-row-hint" aria-hidden="true">
          {row.hint}
        </span>
      )}
    </div>
  );
}
