// Touching and holding a task in a bot's task list, or in the list beside a chat (F-022, F-056,
// F-277, F-278, F-424): the system's context menu (#3417), headed by the task's whole title, with
// Rename, Regenerate name, Mark as unread or read, Settle and Delete (packages/ui/src/task-menu.ts), and
// VoiceOver's custom actions for the same. The circle at a row's left settles it (#3602): checked
// for a moment, when a second tap takes it back, then settled, with Undo on the line after. A swipe
// right on a row offers Settle, and a full swipe settles (F-696). Settle is the engine's archive.
// Rename opens a sheet with the title in a field; the new name shows at once, and goes back with
// the gateway's words if it is refused. Settling a task whose run is going asks first from the
// menu, as Delete always does, in the desktop's words, and the circle settles nothing then; the
// bot's "Settled" group opens under its tasks, and Reopen brings a task back. As a message's menu, a task's
// acts only where it was opened: on the gateway the list was opened on (`useOpenedOn`), once the list shown comes
// from it (`sendWait`), with the list still there, in front and writing; and only on the session
// of the task it was opened on, archived or not as it was, and for Delete and Stop and archive
// with its run as the question said. A newer sheet or question takes an older one's place, and
// each is answered once. A choice that can't act says why. Every word handed to the system, and
// every announcement, is scrubbed of the credentials this host holds (`redact`).

import {
  ACTIVE_RUN_MESSAGE,
  CONNECTION_CHANGED_AFTER_SEND,
  createStore,
  gatewayStamp,
  refusedNewMessages,
  sameStamp,
  type ArchivedList,
  type ArchivedTask,
  type Bot,
  type BridgeResultByType,
  type ClawtrateState,
  type GatewayStamp,
  type Store,
  type Task,
} from "@clawtrate/core";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import {
  AccessibilityInfo,
  Alert,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { engineMachine, rowTime } from "../../../../packages/ui/src/format.ts";
import { takeBackWaiting } from "../../../../packages/ui/src/take-back-waiting.ts";
import {
  APPS_CHANGED,
  deleteQuestion,
  isActive,
  linkOffered,
  NOTICE_MS,
  SETTLE_BUSY,
  SETTLED_WORDS,
  stopAndSettleQuestion,
  TASK_FAILED,
  TASK_MENU_WORDS,
  TASK_SAID,
  UNDO_SETTLE,
  type ArchivedMenuItem,
  type TaskQuestion,
} from "../../../../packages/ui/src/task-menu.ts";
import { unconfirmed, unsure } from "../../../../packages/ui/src/task-model.ts";
import { forgetDeletedTask } from "../deleted-task.ts";
import { draftKey } from "../drafts.ts";
import { TaskVisit, useOpenedOn } from "../gateway-read.ts";
import { elsewhere, refusalWords, sendWait, waitWords } from "../presentation/composer.ts";
import {
  archivedSheet,
  archivedTaskActions,
  archivedTaskWords,
  asLabel,
  heldArchived,
  heldListed,
  heldTaskActions,
  mainFollows,
  pendingRenames,
  replacedSince,
  sameTask,
  settleCircle,
  SETTLE_HOLD_MS,
  shownArchived,
  shownTitle,
  spokenTaskWords,
  stillGone,
  stillOn,
  TASK_ACTION_WORDS as W,
  taskMenu,
  type HeldTask,
  type HeldTaskAction,
  type Renaming,
  type SettleCircle as CircleState,
  type TaskSheet,
} from "../presentation/task-actions.ts";
import { useCurrent } from "../presentation/kept.ts";
import type { MenuActions } from "../presentation/chat-menu.ts";
import { useRuntime } from "../runtime.ts";
import type { PhoneClient } from "../engine.ts";
import { dismissSheet, showSheet as showSystemSheet } from "../system-sheet.ts";
import { putEditBack, takeOut } from "../take-out.ts";
import { accessibilitySize, FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { useSheetAnimation } from "./motion.ts";
import { ChevronIcon, SettleIcon } from "./icons.tsx";
import { TaskTitleRow } from "./PriorityRow.tsx";
import { StateMark } from "./StateMark.tsx";
import { SwipeRow, type SwipeAction } from "./SwipeRow.tsx";
import { Button, Name, SHEET_TURNS, Txt } from "./ui.tsx";

/** How long a finger holds a task before its sheet opens, as iOS's own long press. */
export const HOLD_MS = 500;
/** Give the gateway time for its model calls, even if the connection drops after the press. */
export const REGENERATE_NAME_WAIT_MS = 120_000;

/** A line under the list: a refusal, or what an action did beyond its name, with Undo. */
type Notice = {
  text: string;
  tone: "danger" | "info";
  /** The way back from a settle, offered once the list no longer has the task. */
  restore?: { task: Pick<Task, "key" | "title" | "unread">; held: HeldTask; at: GatewayStamp };
  /** The list no longer has the task: Restore can be offered; listed again, the line goes. */
  left?: boolean;
  /** What Try again does, when the line offers it. */
  retry?: () => void;
};

type NameRequest = {
  sessionId: string;
  at: GatewayStamp;
  notice?: Pick<Notice, "text" | "tone">;
};
type NameRequests = ReadonlyMap<string, NameRequest>;
type RequestsByBot = ReadonlyMap<string, NameRequests>;

// A list can close before an answer. Its result stays here until that list shows it.
const namingByClient = new WeakMap<PhoneClient, Store<RequestsByBot>>();

/** A line with Restore that a list left behind, for the next list of the bot's tasks. */
type Handed = { botId: string; at: GatewayStamp; notice: Notice; until: number };
// The open task archived from the list beside a chat closes its chat, and that list with it: its
// line goes to the bot's task list shown next on the same gateway, until the line's time is up.
const handedByClient = new WeakMap<PhoneClient, readonly Handed[]>();

type OpenRename = {
  task: Task;
  held: HeldTask;
  at: GatewayStamp;
  nameKey: string;
  /** The name the person saw when they chose Rename. */
  seen: string;
  /** That name was their own, still on its way: it may be refused, so the engine may not have it. */
  own: boolean;
};
/** A bot's open rename sheet, shown by the list that has it, or by none since `left`. */
type SharedRename = { open: OpenRename; owner: object | null; left: number };
// A rename sheet stays with its bot, not with the list that opened it: folding the Duo moves the
// bot's tasks to a list in the other pane, which takes the sheet if it starts or is there already.
type RenameSheets = {
  sheets: Store<ReadonlyMap<string, SharedRename>>;
  // A refused name stays with the chat across lists. Typing redraws only the sheet.
  names: Map<string, { text: string }>;
};
const renamesByClient = new WeakMap<PhoneClient, RenameSheets>();
const listsByClient = new WeakMap<PhoneClient, Map<string, object[]>>();
/** How long a sheet whose list went waits for the bot's next list. */
const RENAME_HANDOFF_MS = 2000;

function renameSheets(client: PhoneClient): RenameSheets {
  const existing = renamesByClient.get(client);
  if (existing) return existing;
  const created: RenameSheets = {
    sheets: createStore<ReadonlyMap<string, SharedRename>>(new Map()),
    names: new Map(),
  };
  renamesByClient.set(client, created);
  return created;
}

function putRename(
  store: Store<ReadonlyMap<string, SharedRename>>,
  botId: string,
  rename: SharedRename | null,
) {
  const next = new Map(store.get());
  if (rename) next.set(botId, rename);
  else next.delete(botId);
  store.set(next);
}

function taskNameRequests(client: PhoneClient): Store<RequestsByBot> {
  const existing = namingByClient.get(client);
  if (existing) return existing;
  const created = createStore<RequestsByBot>(new Map());
  namingByClient.set(client, created);
  return created;
}

function putNameRequest(
  store: Store<RequestsByBot>,
  botId: string,
  key: string,
  request: NameRequest | null,
) {
  const next = new Map(store.get());
  const requests = new Map(next.get(botId));
  if (request) requests.set(key, request);
  else requests.delete(key);
  if (requests.size) next.set(botId, requests);
  else next.delete(botId);
  store.set(next);
}

export function useTaskNames() {
  const { client } = useRuntime();
  const { sheets } = renameSheets(client);
  const pending = taskNameRequests(client);
  const renames = useSyncExternalStore(sheets.subscribe, sheets.get);
  const requests = useSyncExternalStore(pending.subscribe, pending.get);
  return (id: string) => ({ shared: renames.get(id), nameRequests: requests.get(id) });
}

function matchesNameRequest(
  request: NameRequest | undefined,
  sessionId: Task["sessionId"],
  at: GatewayStamp,
): boolean {
  return !!request && request.sessionId === sessionId && sameStamp(request.at, at);
}

/** A task row's circle: how it is drawn, and what a tap on it does. */
export type Circle = { key: string; title: string; state: CircleState; onPress: () => void };

/** What a row is given to be held: its context menu and VoiceOver's actions, or nothing. */
export type HeldRow = {
  context?: MenuActions;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
};

/**
 * A bot's task actions on its list. `openKey` is the task whose chat shows beside the list;
 * `onTaskGone` takes the person back to the list when this phone archived or deleted it.
 */
type TaskList = {
  state: ClawtrateState;
  bot: Bot;
  /** The list's clock, for the archived rows' times. */
  now: number;
  openKey: string | null;
  onTaskGone: (key: string) => void;
  onOpenBeside?: ((task: Task) => void) | undefined;
  /** Opens a task's chat: a settled row reopens its task and opens it, as the desktop's does. */
  onOpen?: ((key: string) => void) | undefined;
};

export function useTaskActions(options: TaskList) {
  const { client } = useRuntime();
  const { sheets } = renameSheets(client);
  const pending = taskNameRequests(client);
  const { id } = options.bot;
  const shared = useSyncExternalStore(sheets.subscribe, () => sheets.get().get(id));
  const nameRequests = useSyncExternalStore(pending.subscribe, () => pending.get().get(id));
  return useHostedTaskActions({ ...options, shared, nameRequests });
}

export function useHostedTaskActions({
  state,
  bot,
  now,
  openKey,
  onTaskGone,
  onOpenBeside,
  onOpen,
  shared,
  nameRequests,
}: TaskList & {
  shared: SharedRename | undefined;
  nameRequests: NameRequests | undefined;
}) {
  const { send, redact, drafts, questions, attached, client } = useRuntime();
  const { scheme } = useTheme();
  const engine = state.connection.engine === true;
  const writes = canOperate(state.connection);
  const liveWrite = state.connection.status === "connected" && state.connection.canOperate;
  // The gateway this list was opened on: its sheets act there and nowhere else.
  const opened = useOpenedOn(state.connection);
  // The list shown came from that gateway, which is the one named now.
  const here = sendWait(opened, state) === null;
  // The state as it is now, for a choice or an answer that comes later.
  const latest = useRef({ state, opened, openKey, onTaskGone, onOpenBeside, onOpen });
  useEffect(() => {
    latest.current = { state, opened, openKey, onTaskGone, onOpenBeside, onOpen };
  });
  const mounted = useRef(false);
  // The owner of this list's sheets: putting them away never closes the chat's beside it.
  const owner = useRef({});
  const dismiss = () => dismissSheet(owner.current);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      dismiss();
    };
  }, []);
  // The list is no longer on the gateway it was opened on: an open sheet goes.
  const onItsGateway = stillOn(opened, state.connection);
  useEffect(() => {
    if (!onItsGateway) dismiss();
  }, [onItsGateway]);
  // The newest sheet or question: an older one's answer acts on nothing.
  const asked = useRef(0);
  // The archived tasks the group read last, for a choice on one of them.
  const archivedRead = useRef<ArchivedTask[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // The line with Restore this list shows, left to the next list if this one goes first.
  const handing = useRef<Handed | null>(null);
  // A line another list of this bot's tasks left on this gateway shows here; this list's own goes
  // to the next one when this list goes first. React ends a list that goes before it starts the
  // one that takes its place.
  useEffect(() => {
    const handed = (handedByClient.get(client) ?? []).filter((each) => each.until > Date.now());
    const mine = handed.find((each) => each.botId === bot.id && sameStamp(each.at, opened));
    handedByClient.set(
      client,
      handed.filter((each) => each !== mine),
    );
    if (mine) {
      handing.current = mine;
      // Only once the list it came from has ended can the line be taken: an effect's work.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotice(mine.notice);
    }
    return () => {
      const left = handing.current;
      if (left && left.until > Date.now())
        handedByClient.set(client, [...(handedByClient.get(client) ?? []), left]);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [renames, setRenames] = useState<Renaming[]>([]);
  const ownOnItsWay = (key: string) =>
    renames.some((each) => each.key === key && each.status === "sending");
  /** The last rename sent of each task: a refusal of one it replaced is over. */
  const lastRename = useRef(new Map<string, Renaming>());
  const { sheets, names } = renameSheets(client);
  const setRenaming = (open: OpenRename | null) =>
    putRename(sheets, bot.id, open && { open, owner: owner.current, left: 0 });
  useEffect(() => {
    const list = owner.current;
    const lists = listsByClient.get(client) ?? new Map<string, object[]>();
    listsByClient.set(client, lists);
    lists.set(bot.id, [...(lists.get(bot.id) ?? []), list]);
    const waiting = sheets.get().get(bot.id);
    if (waiting && !waiting.owner && Date.now() - waiting.left < RENAME_HANDOFF_MS)
      putRename(sheets, bot.id, { ...waiting, owner: list });
    return () => {
      const rest = (lists.get(bot.id) ?? []).filter((each) => each !== list);
      lists.set(bot.id, rest);
      const held = sheets.get().get(bot.id);
      if (held?.owner === list)
        putRename(sheets, bot.id, { ...held, owner: rest.at(-1) ?? null, left: Date.now() });
    };
  }, [client, bot.id, sheets]);
  const pendingNames = taskNameRequests(client);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  // Archived tasks this phone deleted or restored: gone from the group at once.
  const [gone, setGone] = useState<ReadonlyMap<string, number | null>>(() => new Map());
  // Tasks whose circle was tapped, checked until they leave the list; while one waits out its
  // moment, a second tap takes it back. A list that goes before then settles it at once, as the
  // desktop's circle does.
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const holds = useRef(
    new Map<string, { timer: ReturnType<typeof setTimeout>; settle: (leaving: boolean) => void }>(),
  );
  useEffect(
    () => () =>
      holds.current.forEach((hold) => {
        clearTimeout(hold.timer);
        hold.settle(true);
      }),
    [],
  );

  const tasks = state.tasksByBot[bot.id] ?? [];
  const checkedListed = [...checked].filter((key) => tasks.some((task) => task.key === key));
  if (checkedListed.length !== checked.size) setChecked(new Set(checkedListed));
  // Its task settled or reopened another way, or gone from the list: the circle's moment ends.
  const cancelHold = (key: string) => {
    clearTimeout(holds.current.get(key)?.timer);
    holds.current.delete(key);
  };
  useEffect(() => {
    for (const key of holds.current.keys())
      if (!tasks.some((task) => task.key === key)) cancelHold(key);
  });
  const uncheck = (key: string) =>
    mounted.current &&
    setChecked((all) => {
      if (!all.has(key)) return all;
      const next = new Set(all);
      next.delete(key);
      return next;
    });
  const listedNow = () => client.store.get().tasksByBot[bot.id] ?? [];
  // A rename sheet belongs to its task on its gateway: either gone, it closes and sends nothing.
  const renameGone =
    shared?.owner === owner.current &&
    (!stillOn(shared.open.at, state.connection) ||
      !tasks.some((t) => t.key === shared.open.task.key));
  const renaming = shared?.owner === owner.current && !renameGone ? shared.open : null;
  useEffect(() => {
    if (renameGone) putRename(sheets, bot.id, null);
  });
  const settled = pendingRenames(renames, tasks);
  if (settled !== renames) setRenames(settled);
  // The Undo line: offered once the list no longer has the task, gone once it has it again.
  const restoring = notice?.restore;
  if (restoring) {
    const listed = tasks.some((task) => task.key === restoring.task.key);
    if (!listed && !notice.left) setNotice({ ...notice, left: true });
    else if (listed && notice.left) setNotice(null);
  }
  // Every line goes after the desktop's time for it, but one with Try again: it says what is left to do.
  useEffect(() => {
    if (!notice || notice.retry) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice?.text, notice?.restore]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Said by VoiceOver, scrubbed. */
  const say = useCallback(
    (words: string) =>
      AccessibilityInfo.announceForAccessibilityWithOptions(redact(words), { queue: true }),
    [redact],
  );
  const tell = useCallback(
    (next: Notice) => {
      if (!mounted.current) return;
      const text = redact(next.text);
      setNotice({ ...next, text });
      say(text);
    },
    [redact, say],
  );
  useEffect(() => {
    if (!mounted.current || notice || !stillOn(opened, client.store.get().connection)) return;
    // Read the store at the point of claiming so two lists can never show the same result.
    const current = pendingNames.get().get(bot.id);
    if (!current) return;
    for (const [key, request] of current) {
      if (!request.notice || !sameStamp(request.at, opened)) continue;
      putNameRequest(pendingNames, bot.id, key, null);
      tell(request.notice);
      break;
    }
  }, [bot.id, client, nameRequests, notice, opened, pendingNames, state.connection, tell]);
  /** Run an action; a refusal is said in the notice, scrubbed and cut as the composer's are. */
  const run = async (what: string, action: () => Promise<void>, retry?: () => void) => {
    try {
      await action();
    } catch (failure) {
      const lost =
        unsure(failure) ||
        (failure instanceof Error && failure.message === CONNECTION_CHANGED_AFTER_SEND);
      const text = lost
        ? unconfirmed(engineMachine(client.store.get().connection))
        : `Couldn't ${what}. ${refusalWords(failure, redact)}`;
      tell({ text, tone: "danger", ...(retry && { retry }) });
    }
  };
  /** Why a choice opened on `at` sends nothing now: the list gone, behind, elsewhere, or reading only. */
  const notHere = (at: GatewayStamp, needsWrite = true): string | null => {
    const state = client.store.get();
    const fine =
      mounted.current &&
      AppState.currentState === "active" &&
      sameStamp(at, latest.current.opened) &&
      sendWait(at, state) === null &&
      (!needsWrite || canOperate(state.connection));
    return fine ? null : W.connectionChanged;
  };
  /** Why a choice on `held` sends nothing now: as `notHere`, or the task isn't that one any more. */
  const changed = (at: GatewayStamp, held: HeldTask, options: { active?: boolean } = {}) =>
    notHere(at) ??
    (sameTask(held, listedNow(), archivedRead.current, options) ? null : W.taskChanged);
  const marked = (key: string, on: boolean) =>
    mounted.current &&
    setBusy((all) => {
      const next = new Set(all);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const goneFromArchive = (task: { key: string; archivedAt?: number | null }) =>
    mounted.current && setGone((all) => new Map(all).set(task.key, task.archivedAt ?? null));

  /** The system's sheet, its words scrubbed; a newer sheet or question takes its place. */
  const showSheet = (sheet: TaskSheet, chosen: (index: number) => void) => {
    const ticket = (asked.current += 1);
    showSystemSheet(
      owner.current,
      {
        ...sheet,
        title: redact(sheet.title),
        ...(sheet.message === undefined ? {} : { message: redact(sheet.message) }),
        options: sheet.options.map(redact),
        userInterfaceStyle: scheme,
      },
      (index) => {
        if (index === sheet.cancelButtonIndex) return;
        if (ticket !== asked.current) return tell({ text: W.taskChanged, tone: "danger" });
        chosen(index);
      },
    );
  };

  /**
   * The desktop's question, as the system's alert, scrubbed: Cancel first, then the action, which
   * acts once, only while it is the newest question, and only on the task as the question said it.
   */
  const ask = (
    question: TaskQuestion,
    at: GatewayStamp,
    held: HeldTask,
    tone: "danger" | null,
    act: () => void,
  ) => {
    const ticket = (asked.current += 1);
    let answered = false;
    Alert.alert(
      redact(question.title),
      redact(question.body.join("\n\n")),
      [
        { text: redact(W.cancel), style: "cancel", onPress: () => void (answered = true) },
        {
          text: redact(question.confirm),
          style: tone === "danger" ? "destructive" : "default",
          onPress: () => {
            if (answered) return;
            answered = true;
            if (ticket !== asked.current) return tell({ text: W.taskChanged, tone: "danger" });
            asked.current += 1;
            const why = changed(at, held, { active: true });
            if (why) return tell({ text: why, tone: "danger" });
            act();
          },
        },
      ],
      { userInterfaceStyle: scheme },
    );
  };

  /**
   * After a listed task left: unless its key is another session's now, its chat goes back to the
   * list, said with `words` when it was open (unless a line of its own already says what
   * happened), and F-424's Main follows, on the same gateway only. Its chat goes even when the list
   * left first and hid it, so a Restore doesn't reopen it.
   */
  const afterRemoval = async (held: HeldTask, at: GatewayStamp, words: string | null) => {
    const listed = listedNow();
    if (replacedSince(held, listed)) return;
    const open = latest.current.openKey === held.key;
    // The list may have gone since, and the key opened on another gateway: that chat stays.
    if (elsewhere(at, gatewayStamp(client.store.get().connection))) return;
    latest.current.onTaskGone(held.key);
    if (open && words) tell({ text: words, tone: "info" });
    if (!mainFollows(bot, listed, held.key)) return;
    if (notHere(at) || latest.current.state.connection.status !== "connected") return;
    await run(W.newMainFailed(bot.name), async () => {
      await send({ type: "newMainTask", botId: bot.id });
    });
  };

  const pin = (task: Task, pinned: boolean, at: GatewayStamp) =>
    void run(TASK_FAILED.pin(pinned), async () => {
      await send({ type: "pinTask", key: task.key, pinned, stamp: at });
      say(pinned ? TASK_SAID.pinned(task.title) : TASK_SAID.unpinned(task.title));
    });

  const visit = useContext(TaskVisit);
  const mark = (task: Pick<Task, "key">, unread: boolean, at: GatewayStamp) =>
    void run(TASK_FAILED.mark(unread), async () => {
      const kept = visit?.key === task.key ? visit.keptUnread : null;
      const before = kept?.current;
      if (kept) kept.current = unread;
      try {
        await send({ type: "markTask", key: task.key, unread, opened: false, stamp: at });
      } catch (failure) {
        if (kept) kept.current = before ?? null;
        throw failure;
      }
    });

  const regenerate = async (held: HeldTask, at: GatewayStamp) => {
    const { key, sessionId } = held;
    if (!sessionId) return tell({ text: W.taskChanged, tone: "danger" });
    const current = pendingNames.get().get(bot.id)?.get(key);
    if (!current?.notice && matchesNameRequest(current, sessionId, at)) return;
    const connection = client.store.get().connection;
    if (
      connection.status !== "connected" ||
      !connection.canOperate ||
      !sameStamp(at, gatewayStamp(connection))
    )
      return tell({ text: W.connectionChanged, tone: "danger" });
    const request = { sessionId, at };
    putNameRequest(pendingNames, bot.id, key, request);
    setNotice(null);
    say(W.regeneratingName);

    let feedback: NameRequest["notice"];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), REGENERATE_NAME_WAIT_MS);
    });
    try {
      const command = { type: "regenerateTaskName" as const, key, sessionId, stamp: at };
      const outcome = await Promise.race([send(command), deadline]);
      if (!outcome) feedback = { text: W.nameTimedOut, tone: "danger" };
      else if (outcome.status === "unchanged") feedback = { text: W.nameUnchanged, tone: "info" };
      else if (outcome.status === "failed")
        feedback = { text: redact(outcome.reason), tone: "danger" };
    } catch (failure) {
      feedback = { text: refusalWords(failure, redact), tone: "danger" };
    } finally {
      clearTimeout(timer);
    }
    if (pendingNames.get().get(bot.id)?.get(key) === request)
      putNameRequest(pendingNames, bot.id, key, feedback ? { ...request, notice: feedback } : null);
  };

  const regenerating = (task: Task) => {
    const request = nameRequests?.get(task.key);
    return (
      !request?.notice &&
      stillOn(opened, state.connection) &&
      matchesNameRequest(request, task.sessionId, opened)
    );
  };

  /**
   * The person's own messages waiting in a task on the engine, for Stop and settle to put back
   * (#6319). Null elsewhere. An engine from before that read refuses unless the open chat shows that
   * none wait: settling would lose them.
   */
  const waitingIn = async (key: string, at: GatewayStamp) =>
    engine ? send({ type: "waitingToSettle", key, stamp: at }) : null;
  /** Each ahead of the task's box, as a send that came back: words, tasks, files and quotes. */
  const putBack = async (
    key: string,
    at: GatewayStamp,
    waiting: BridgeResultByType["waitingToSettle"],
  ) => {
    const draft = draftKey(at, key);
    const place = { gatewayId: at.gatewayId, taskKey: key };
    await takeBackWaiting({ invoke: send }, key, at, waiting, async (command) => {
      const { editId } = await takeOut({ send, drafts }, draft, command);
      // With another's answer lost, the chat asks for both once it is open, and has them back in the
      // order they were written.
      if (drafts.lostEdits(draft).length > 0) return drafts.editLost(editId);
      putEditBack({ drafts, attached }, draft, place, editId);
    });
  };

  /**
   * Settle a task. From the menu or a swipe, one with something running, queued or waiting asks
   * "Stop and settle" first; from the circle (`fromCircle`) it settles nothing, stops nothing and
   * says why.
   */
  const archive = (task: Task, at: GatewayStamp, fromCircle = false) => {
    // Settled another way while its circle waited: the circle's own settle has left `holds`.
    if (holds.current.has(task.key)) {
      cancelHold(task.key);
      uncheck(task.key);
    }
    const act = async (stop: boolean, held: HeldTask) => {
      const { stoppedRun } = await send({ type: "archiveTask", key: task.key, stop, stamp: at });
      if (stoppedRun) say(TASK_SAID.archived(task.title));
      // The line offers the way back. The engine's archive ends anything running in the task: a
      // run that had just started is said there.
      const line: Notice = {
        text: stoppedRun ? TASK_SAID.stoppedByArchive : TASK_SAID.archived(task.title),
        tone: "info",
        restore: {
          task: { key: task.key, title: task.title, unread: task.unread },
          held: { ...held, archived: true },
          at,
        },
      };
      tell(line);
      const handed = {
        botId: bot.id,
        at,
        notice: { ...line, text: redact(line.text) },
        until: Date.now() + NOTICE_MS,
      };
      // Settled as the list went: its line waits for the next list of this bot.
      if (mounted.current) handing.current = handed;
      else handedByClient.set(client, [...(handedByClient.get(client) ?? []), handed]);
      await afterRemoval(held, at, null);
    };
    // The question says the task is working: its answer acts only while the list says so too.
    // It says how many of the person's messages wait, and those go back in the box first; one that
    // can't, or one come since, leaves the task as it is, and the question is asked again.
    const askStop = () =>
      void run(TASK_FAILED.archive(task.title), async () => {
        const pending = (asked.current += 1);
        const waiting = await waitingIn(task.key, at);
        if (!mounted.current || pending !== asked.current) return;
        const held = { ...heldListed(task), active: true };
        ask(
          stopAndSettleQuestion(task.title, bot.name, waiting?.count),
          at,
          held,
          null,
          () =>
            void run(TASK_FAILED.archive(task.title), async () => {
              try {
                if (waiting) await putBack(task.key, at, waiting);
                await act(true, held);
              } catch (failure) {
                if (waiting && !unsure(failure)) askStop();
                throw failure;
              }
            }),
        );
      });
    // Nothing failed: the ordinary line says why, and goes by itself.
    // The circle shows the working ring again, not its check.
    const busyLine = () => {
      uncheck(task.key);
      tell({ text: SETTLE_BUSY, tone: "info" });
    };
    if (isActive(task)) return fromCircle ? busyLine() : askStop();
    // The task may have started working since its row was drawn: the engine sends nothing then,
    // and the person gets the same question, or from the circle the same line, as for a task that
    // was already working, unless a newer sheet or question came meanwhile, or the list went: then
    // the line says it.
    const ticket = asked.current;
    void run(TASK_FAILED.archive(task.title), async () => {
      try {
        await act(false, heldListed(task));
      } catch (failure) {
        uncheck(task.key);
        const current = mounted.current && ticket === asked.current;
        if (current && failure instanceof Error && failure.message.includes(ACTIVE_RUN_MESSAGE))
          if (fromCircle) busyLine();
          else askStop();
        else throw failure;
      }
    });
  };

  /** The circle: checked for a moment, then settled; a second tap meanwhile takes it back. */
  const tapCircle = (task: Task) => {
    const hold = holds.current.get(task.key);
    if (hold !== undefined) {
      clearTimeout(hold.timer);
      holds.current.delete(task.key);
      return uncheck(task.key);
    }
    if (checked.has(task.key)) return;
    if (isActive(task)) return archive(task, opened, true);
    const at = opened;
    const held = heldListed(task);
    setChecked((all) => new Set(all).add(task.key));
    // Leaving, the list can no longer say why it settles nothing: it only checks the task and the
    // gateway are still the ones the circle was tapped on.
    const settle = (leaving: boolean) => {
      holds.current.delete(task.key);
      const connection = client.store.get().connection;
      const why = leaving
        ? stillOn(at, connection) && canOperate(connection) && sameTask(held, listedNow(), null)
          ? null
          : W.taskChanged
        : changed(at, held);
      if (why) {
        uncheck(task.key);
        return tell({ text: why, tone: "danger" });
      }
      archive(
        listedNow().find((each) => each.key === task.key)!,
        at,
        true,
      );
    };
    holds.current.set(task.key, { timer: setTimeout(() => settle(false), SETTLE_HOLD_MS), settle });
  };

  /**
   * Reopen names no gateway of its own: it goes only while the list is on the one it was read on.
   * From the line right after a settle, a Settled read that doesn't list the task yet says
   * nothing against it; one that lists another session there does.
   */
  const restore = (
    task: { key: string; title: string; archivedAt?: number | null; unread?: boolean },
    held: HeldTask,
    at: GatewayStamp,
    archivedHere = false,
    open = false,
  ) => {
    cancelHold(task.key);
    const read = archivedRead.current;
    const unread = archivedHere && !read?.some((each) => each.key === held.key);
    const why =
      notHere(at) ?? (sameTask(held, listedNow(), unread ? null : read) ? null : W.taskChanged);
    if (why) return tell({ text: why, tone: "danger" });
    void run(TASK_FAILED.restore(task.title), async () => {
      await send({ type: "restoreTask", key: task.key, stamp: at });
      goneFromArchive(task);
      if (handing.current?.notice.restore?.task.key === task.key) handing.current = null;
      if (mounted.current) setNotice((was) => (was?.restore?.task.key === task.key ? null : was));
      say(TASK_SAID.restored(task.title));
      // The engine reads a task it settles: Undo gives back the mark it had.
      if (task.unread) mark(task, true, at);
      if (open && mounted.current) latest.current.onOpen?.(task.key);
    });
  };

  /** Delete, asked first. A listed task leaves its list; an archived one, the group. */
  const remove = async (
    original: HeldTask,
    at: GatewayStamp,
    retry?: { failure: unknown; reviewedApps: number | undefined },
  ): Promise<void> => {
    const pending = (asked.current += 1);
    const { key } = original;
    const opened = engine ? send({ type: "readTaskDelete", key, stamp: at }) : null;
    // Report a failed read only if the person presses Delete.
    opened?.catch(() => {});
    // An older or slow engine may give no count. Only send one the person actually saw.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 2_000);
    });
    const waiting = await Promise.race([waitingIn(key, at).catch(() => null), late]);
    clearTimeout(timer);
    const reviewedApps = waiting?.unsavedApps;
    if (pending !== asked.current) {
      if (retry) throw retry.failure;
      return;
    }
    const why = changed(at, original);
    const listed = listedNow().find((each) => each.key === key);
    const task = listed ?? archivedRead.current?.find((each) => each.key === key);
    if (why || !task) return tell({ text: why ?? W.taskChanged, tone: "danger" });
    const held = listed ? heldListed(listed) : original;
    const question = deleteQuestion(
      task.title,
      bot.name,
      held.active,
      engineMachine(state.connection),
      reviewedApps,
      task.cantWrite === true,
    );
    if (state.connection.apps && (!waiting || waiting.older))
      question.body.push(
        "Apps made here that you haven't saved may go too. Saved apps stay in Apps.",
      );
    if (retry) {
      if (refusedNewMessages(retry.failure))
        question.body.unshift(refusalWords(retry.failure, redact));
      else if (reviewedApps && reviewedApps !== retry.reviewedApps)
        question.body.unshift(APPS_CHANGED);
      else throw retry.failure;
    }
    ask(
      question,
      at,
      held,
      "danger",
      () =>
        void run(W.deleteFailed(task.title), async () => {
          const ticket = asked.current;
          const read = await opened;
          if (ticket !== asked.current || changed(at, held, { active: true })) return;
          marked(task.key, true);
          try {
            await send({
              type: "deleteTask",
              key: task.key,
              stamp: at,
              ...read,
              ...(reviewedApps && { reviewedApps }),
            });
          } catch (failure) {
            if (!engine || ticket !== asked.current) throw failure;
            if (changed(at, held)) {
              if (refusedNewMessages(failure)) return;
              throw failure;
            }
            return remove(held, at, { failure, reviewedApps });
          } finally {
            marked(task.key, false);
          }
          say(TASK_SAID.deleted(task.title));
          // What this phone kept of its drafts read first: else that read would bring them back.
          await drafts.ready;
          // The key is another session's now: its words and its chat are that one's, and stay.
          if (replacedSince(held, listedNow())) return;
          // Its draft, the words held from it, its question cards' answers and its chosen files,
          // on the gateway it was deleted from, go with it.
          const kept = { drafts, questions, attached };
          const place = draftKey(at, task.key);
          // A draft the store didn't let go of is said, tried once more, then offered again; its
          // line stays when the deleted task's chat closes. Once the key is another session's, the
          // words kept there are that one's, and nothing goes.
          const clear = async () => {
            if (replacedSince(held, listedNow())) return true;
            return forgetDeletedTask(kept, place).then(
              () => true,
              () => false,
            );
          };
          const keptAgain: Notice = {
            text: W.draftKeptAgain(task.title),
            tone: "danger",
            // Only where the list says whose the key is now; a line come since is left alone.
            retry: () => {
              const why = notHere(at);
              if (why) return tell({ ...keptAgain, text: why });
              void clear().then((cleared) => {
                if (!mounted.current) return;
                if (!cleared) return say(keptAgain.text);
                setNotice((was) => (was?.retry === keptAgain.retry ? null : was));
              });
            },
          };
          let cleared = await clear();
          if (!cleared) {
            tell({ text: W.draftKept(task.title), tone: "danger" });
            cleared = await clear();
            if (!cleared) tell(keptAgain);
          }
          if (!held.archived)
            await afterRemoval(held, at, cleared ? TASK_SAID.deleted(task.title) : null);
          else goneFromArchive(task);
        }),
    );
  };

  const copy = async (held: HeldTask, at: GatewayStamp) => {
    const { copyTaskLink } = await import("../screens/SelectText.tsx");
    const why = notHere(at, false);
    if (why) return tell({ text: why, tone: "danger" });
    const listed = client.store.get().tasksByBot[bot.id] ?? [];
    const task = listed.find((each) => each.key === held.key) ?? null;
    if (!linkOffered(task, listed) || !sameTask(held, listed, null))
      return tell({ text: W.taskChanged, tone: "danger" });
    await copyTaskLink(task, at.gatewayId, redact);
  };

  const choose = (
    action: HeldTaskAction,
    held: HeldTask,
    unread: boolean,
    pinned: boolean,
    at: GatewayStamp,
  ) => {
    if (action === "copy") return void copy(held, at);
    if (action === "beside") {
      const why = notHere(at, false);
      const rows = listedNow();
      if (why || !sameTask(held, rows, null))
        return tell({ text: why ?? W.taskChanged, tone: "danger" });
      latest.current.onOpenBeside?.(rows.find((row) => row.key === held.key)!);
      return;
    }
    const why = changed(at, held);
    if (why) return tell({ text: why, tone: "danger" });
    const task = listedNow().find((each) => each.key === held.key)!;
    switch (action) {
      case "rename":
        return setRenaming({
          task,
          held,
          at,
          nameKey: JSON.stringify([at.target, at.gatewayId, task.key, task.sessionId]),
          seen: shownTitle(task, renames),
          own: ownOnItsWay(task.key),
        });
      case "regenerate":
        return void regenerate(held, at);
      case "pin":
        return pin(task, !pinned, at);
      case "mark":
        return mark(task, !unread, at);
      case "archive":
        return archive(task, at);
      case "delete":
        return void remove(held, at);
    }
  };

  // A kept row acts on the offer it showed, with the list's current visit and callbacks.
  const latestActions = useCurrent({ choose, tapCircle })!;

  /** A listed task's row: held, its sheet; with VoiceOver, the same choices as actions. */
  const row = (task: Task, unread: boolean): HeldRow => {
    const actions = heldTaskActions(task, writes, liveWrite, tasks, engine);
    if (onOpenBeside && task.key !== openKey) actions.unshift("beside");
    // Nothing to offer while the list isn't the opened gateway's, or a delete of it is out.
    if (actions.length === 0 || !here || busy.has(task.key)) return {};
    const at = opened;
    const held = heldListed(task);
    const pinned = task.pinned === true;
    const working = regenerating(task);
    const spokenActions = working ? actions.filter((action) => action !== "regenerate") : actions;
    const menu = taskMenu(task, actions, unread, working);
    return {
      context: {
        menu: {
          offer: at.target,
          title: redact(menu.title),
          rows: menu.rows.map((row) => ({
            ...row,
            title: redact(row.title),
            ...(row.subtitle !== undefined && { subtitle: redact(row.subtitle) }),
          })),
        },
        choose: ({ id, offer }) => {
          const action = actions[menu.rows.findIndex((row) => row.id === id)];
          if (offer !== at.target || !action) return;
          const why = notHere(at, action !== "copy" && action !== "beside");
          if (why) return tell({ text: why, tone: "danger" });
          latestActions.choose(action, held, unread, pinned, at);
        },
      },
      accessibilityActions: spokenActions.map((action) => ({
        name: action,
        label: redact(spokenTaskWords(action, task, unread)),
      })),
      onAccessibilityAction: ({ nativeEvent }) => {
        const action = spokenActions.find((each) => each === nativeEvent.actionName);
        if (action) latestActions.choose(action, held, unread, pinned, at);
      },
    };
  };

  /**
   * A listed task's swipe, at its leading edge: Settle, which asks first while its run is going, as
   * the menu's does.
   */
  const swipe = (task: Task, done: () => void): SwipeAction[] =>
    here &&
    !busy.has(task.key) &&
    heldTaskActions(task, writes, liveWrite, tasks, engine).includes("archive")
      ? [
          {
            testID: `swipe-settle-${redact(task.key)}`,
            label: TASK_MENU_WORDS.archive,
            tone: "accent",
            onPress: () => {
              done();
              latestActions.choose(
                "archive",
                heldListed(task),
                false,
                task.pinned === true,
                opened,
              );
            },
          },
        ]
      : [];

  /** An archived task: Restore, or Delete asked first, from the read it came from. */
  const archivedChoice = (
    task: ArchivedTask,
    action: ArchivedMenuItem,
    at: GatewayStamp,
    open = false,
  ) => {
    const held = heldArchived(task);
    const why = changed(at, held);
    if (why) return tell({ text: why, tone: "danger" });
    if (action === "restore") restore(task, held, at, false, open);
    else void remove(held, at);
  };

  /** A listed task's circle, or none where it can't be settled from this list. */
  const circle = (task: Task): Circle | null => {
    const state =
      here && !busy.has(task.key)
        ? settleCircle(
            task,
            heldTaskActions(task, writes, liveWrite, tasks, engine),
            checked.has(task.key),
          )
        : null;
    return (
      state && {
        key: task.key,
        title: task.title,
        state,
        onPress: () => latestActions.tapCircle(task),
      }
    );
  };

  return {
    row,
    swipe,
    circle,
    rowInputs: (task: Task) => [
      opened,
      here,
      writes,
      liveWrite,
      engine,
      !!onOpenBeside,
      checked.has(task.key),
      // The main conversation can have a row before the engine lists it for Copy link.
      task.isMain && linkOffered(task, tasks),
    ],
    /** The title a row shows: a rename sent from here at once. */
    title: (task: Task) => shownTitle(task, renames),
    busy: (key: string) => busy.has(key),
    regenerating,
    notice: notice && (
      <TaskNotice
        notice={notice}
        undo={
          restoring && notice.left
            ? {
                spoken: SETTLED_WORDS.row(restoring.task.title),
                onPress: () => restore(restoring.task, restoring.held, restoring.at, true),
              }
            : undefined
        }
        onDismiss={() => {
          handing.current = null;
          setNotice(null);
        }}
      />
    ),
    sheet: renaming && (
      <RenameSheet
        key={renaming.task.key}
        title={redact(renaming.seen)}
        draft={names.get(renaming.nameKey)?.text}
        onDraft={(text) => names.set(renaming.nameKey, { text })}
        say={say}
        onCancel={() => {
          names.delete(renaming.nameKey);
          setRenaming(null);
        }}
        onSave={(label, text) => {
          const { task, held, at, nameKey, seen, own } = renaming;
          // As Send does: while the list waits for its gateway, the words stay in the field; and
          // they stay while the list is behind, reads only, or the task is another now.
          const waits = sendWait(at, latest.current.state);
          if (waits) return waitWords(waits, latest.current.state.connection);
          const why = changed(at, held);
          if (why) return why;
          const submitted = { text };
          names.set(nameKey, submitted);
          setRenaming(null);
          setNotice(null);
          // This attempt, by itself: a later rename of the task takes its place, and what becomes
          // of this one then changes nothing.
          const attempt: Renaming = {
            key: task.key,
            sessionId: task.sessionId,
            label,
            from: task.title,
            status: "sending",
          };
          setRenames((all) => [...all.filter((each) => each.key !== task.key), attempt]);
          lastRename.current.set(task.key, attempt);
          // The name typed is kept (`names`), and Try again opens the sheet with it.
          const again = () => {
            setNotice(null);
            latestActions.choose("rename", held, false, false, at);
          };
          const sent = async () => {
            try {
              await send({
                type: "renameTask",
                key: task.key,
                label,
                ...(!own && !ownOnItsWay(task.key) && { seen }),
                stamp: at,
              });
            } catch (failure) {
              if (lastRename.current.get(task.key) !== attempt) return;
              // Refused: the old name comes back, and the gateway's words say why.
              if (mounted.current) setRenames((all) => all.filter((each) => each !== attempt));
              throw failure;
            }
            if (names.get(nameKey) === submitted) names.delete(nameKey);
            if (mounted.current)
              setRenames((all) =>
                all.map((each) => (each === attempt ? { ...each, status: "sent" } : each)),
              );
            say(TASK_SAID.renamed(label));
          };
          void run(W.renameFailed(task.title), sent, again);
          return null;
        }}
      />
    ),
    archived: writes && (
      <ArchivedGroup
        state={state}
        bot={bot}
        tasks={tasks}
        gone={gone}
        opened={opened}
        here={here}
        now={now}
        onRead={(read) => {
          archivedRead.current = read;
          if (read) setGone((all) => stillGone(all, read));
        }}
        onHold={(task, at) => {
          const why = notHere(at);
          if (why) return tell({ text: why, tone: "danger" });
          const actions = archivedTaskActions(task, true);
          showSheet(archivedSheet(task, actions), (index) => {
            const action = actions[index];
            if (action) archivedChoice(task, action, at);
          });
        }}
        onAction={archivedChoice}
      />
    ),
  };
}

/** The line under a list after an action: its words, Undo when it has one, and Dismiss. */
export function TaskNotice({
  notice,
  undo,
  onDismiss,
}: {
  notice: Pick<Notice, "text" | "tone" | "retry">;
  undo?: { spoken: string; onPress: () => void; label?: string } | undefined;
  onDismiss: () => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const { fontScale, height } = useWindowDimensions();
  return (
    <View
      testID="task-notice"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: S["space-2"],
        marginTop: S["space-2"],
        padding: S["space-3"],
        borderRadius: S["radius-lg"],
        backgroundColor: c["bg-bubble"],
      }}
    >
      {/* The words scroll, so the buttons stay in reach. */}
      <ScrollView
        testID="task-notice-words"
        alwaysBounceVertical={false}
        style={{
          ...(accessibilitySize(fontScale)
            ? { flexGrow: 0, flexShrink: 0, width: "100%" }
            : { flexGrow: 1, flexShrink: 1, flexBasis: 160 }),
          maxHeight: height / 3,
        }}
      >
        <Txt
          testID="task-notice-text"
          size={S["text-sm"]}
          color={notice.tone === "danger" ? "danger" : "text"}
        >
          {notice.text}
        </Txt>
      </ScrollView>
      {notice.retry && (
        <Button
          testID="task-notice-retry"
          label={W.tryAgain}
          style={{ minHeight: TOUCH.taskRow }}
          onPress={notice.retry}
        />
      )}
      {undo && (
        <Button
          testID="task-notice-restore"
          label={undo.label ?? UNDO_SETTLE}
          spoken={redact(undo.spoken)}
          style={{ minHeight: TOUCH.taskRow }}
          onPress={undo.onPress}
        />
      )}
      <Button
        testID="task-notice-dismiss"
        label={W.dismiss}
        variant="quiet"
        style={{ minHeight: TOUCH.taskRow }}
        onPress={onDismiss}
      />
    </View>
  );
}

/**
 * A task row's circle at its left, over the row's own leading space: open, checked in the tint
 * once tapped, or the working ring while something runs. Its own button, 44 points square,
 * beside the row's, which still opens the chat.
 */
/** `id` tells apart two circles of one task on a screen. */
export function SettleCircle({ circle, id = "settle" }: { circle: Circle; id?: string }) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  return (
    <Pressable
      testID={`${id}-${redact(circle.key)}`}
      accessibilityRole="button"
      accessibilityLabel={redact(SETTLED_WORDS.control(circle.title))}
      accessibilityState={{ checked: circle.state === "checked" }}
      accessibilityHint={circle.state === "busy" ? SETTLE_BUSY : undefined}
      onPress={() => circle.onPress()}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        bottom: 0,
        width: TOUCH.taskRow,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {circle.state === "busy" ? (
        <StateMark state="working" />
      ) : (
        <SettleIcon
          checked={circle.state === "checked"}
          color={circle.state === "checked" ? c.accent : c["text-faint"]}
        />
      )}
    </Pressable>
  );
}

/**
 * Rename: a sheet with the task's title in a field, focused and selected, Cancel and Save. An
 * empty name says so; the same name closes it, sending nothing.
 */
function RenameSheet({
  title,
  draft,
  onDraft,
  say,
  onCancel,
  onSave,
}: {
  /** The task's title as shown: scrubbed. */
  title: string;
  draft: string | undefined;
  onDraft: (text: string) => void;
  say: (words: string) => void;
  onCancel: () => void;
  /** Sends it and closes, or answers why it waits, the words staying in the field. */
  onSave: (label: string, text: string) => string | null;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const [value, setValue] = useState(draft ?? title);
  const latest = useRef(value);
  const [error, setError] = useState<string | null>(null);
  // Sent once: a second press before the sheet has gone sends nothing more.
  const sent = useRef(false);
  const save = () => {
    if (sent.current) return;
    const text = latest.current;
    const label = asLabel(text);
    if (!label) {
      setError(W.empty);
      say(W.empty);
      return;
    }
    if (label === title) return onCancel();
    const waits = onSave(label, text);
    if (waits) {
      setError(waits);
      say(waits);
    } else sent.current = true;
  };
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={onCancel}
    >
      <ScreenFrame testID="rename-frame" top={false} style={{ flex: 1, backgroundColor: c.bg }}>
        <SheetHeader
          id="rename"
          bodyID="rename-sheet"
          title={W.renameTitle}
          cancel={{ testID: "rename-cancel", label: W.cancel, onPress: onCancel }}
          action={{ testID: "rename-save", label: W.save, onPress: save }}
        />
        <View testID="rename-sheet" style={{ paddingHorizontal: S["space-4"], gap: S["space-2"] }}>
          <Txt size={S["text-sm"]} color="text-faint">
            {W.name}
          </Txt>
          <TextInput
            testID="rename-field"
            value={value}
            onChangeText={(text) => {
              latest.current = text;
              setValue(text);
              onDraft(text);
              setError(null);
            }}
            autoFocus
            selectTextOnFocus
            maxLength={512}
            accessibilityLabel={W.name}
            accessibilityHint={W.renameBody}
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            onSubmitEditing={save}
            placeholder={title}
            placeholderTextColor={c["text-faint"]}
            style={{
              minHeight: TOUCH.large,
              paddingHorizontal: S["space-3"],
              paddingVertical: S["space-2"],
              borderRadius: S["radius-lg"],
              borderWidth: 1,
              borderColor: error ? c.danger : c["border-strong"],
              backgroundColor: c["bg-raised"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
            }}
          />
          {error ? (
            <Txt testID="rename-error" size={S["text-sm"]} color="danger" accessibilityRole="alert">
              {error}
            </Txt>
          ) : (
            <Txt size={S["text-sm"]} color="text-faint">
              {W.renameBody}
            </Txt>
          )}
        </View>
      </ScreenFrame>
    </Modal>
  );
}

/**
 * The bot's "Settled" group under its tasks (F-277), where the connection writes, with the
 * engine's count: read from the engine when it opens and again when the bot's tasks change or
 * another connection starts, and nothing of it kept. A tap on a row reopens its task, as does a
 * swipe right; a hold has Reopen and Delete. "Show … more" reads the page after the last row; a
 * read again reads as many pages as are shown.
 */
function ArchivedGroup({
  state,
  bot,
  tasks,
  gone,
  opened,
  here,
  now,
  onRead,
  onHold,
  onAction,
}: {
  state: ClawtrateState;
  bot: Bot;
  tasks: Task[];
  gone: ReadonlyMap<string, number | null>;
  /** The gateway the list was opened on, and whether the list shown is its: only then is it read. */
  opened: GatewayStamp;
  here: boolean;
  now: number;
  /** Each read's tasks, or null when none is shown. */
  onRead: (tasks: ArchivedTask[] | null) => void;
  onHold: (task: ArchivedTask, at: GatewayStamp) => void;
  /** `open` when the row itself was tapped: its task's chat opens too. */
  onAction: (
    task: ArchivedTask,
    action: ArchivedMenuItem,
    at: GatewayStamp,
    open?: boolean,
  ) => void;
}) {
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<(ArchivedList & { at: GatewayStamp; pages: number }) | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  // "Show … more" pressed and not answered yet, and why the last one failed.
  const [adding, setAdding] = useState(false);
  const [notAdded, setNotAdded] = useState<string | null>(null);
  /** The pages to show: a read goes on until it has them, also one asked for meanwhile. */
  const wanted = useRef(1);
  const reading = useRef<object | null>(null);
  /** The rows shown are older than a read of them all that failed: the next press reads them all. */
  const behind = useRef(false);
  /** Show more was pressed: a list that grows by itself never moves VoiceOver. */
  const pressed = useRef(false);
  // The first row a press added, which VoiceOver goes to once it is drawn.
  const [firstAdded, setFirstAdded] = useState<string | null>(null);
  const added = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    if (firstAdded !== null && added.current)
      AccessibilityInfo.sendAccessibilityEvent(added.current, "focus");
  }, [firstAdded]);
  // The row swiped open: one at a time.
  const [swiped, setSwiped] = useState<string | null>(null);
  // In no order of their own: a new message moves a task up, which settles none.
  const keys = tasks
    .map((task) => task.key)
    .sort()
    .join("\n");
  const goneKeys = [...gone].map(([key, at]) => `${key} ${at}`).join("\n");
  const kinds = `${state.showChannelChats === true}:${state.showOtherToolSessions === true}`;
  // Read only on the gateway the list was opened on: its rows act there and nowhere else.
  const at = here ? opened : null;
  const reads = at && `${at.gatewayId}:${at.target}`;
  /** Reads the pages after `from`, or all of them again, in place of any read under way. */
  const readPages = async (from: typeof list, on: GatewayStamp) => {
    const mine = (reading.current = {});
    let next = from ?? { tasks: [], more: true, at: on, pages: 0 };
    try {
      while (next.more && next.pages < wanted.current) {
        const last = next.tasks.at(-1);
        const after = last && { archivedAt: last.archivedAt ?? 0, key: last.key };
        const page = await send({ type: "listArchived", botId: bot.id, ...(after && { after }) });
        if (reading.current !== mine) return;
        const pages = next.pages + 1;
        next = { ...next, tasks: [...next.tasks, ...page.tasks], more: page.more, pages };
      }
      if (pressed.current && list && next.pages > list.pages) {
        const before = new Set(list.tasks.map((task) => task.key));
        setFirstAdded(next.tasks.find((task) => !before.has(task.key))?.key ?? null);
      }
      behind.current = false;
      setList(next);
      setError(null);
      setNotAdded(null);
    } catch (failure) {
      if (reading.current !== mine) return;
      // Scrubbed and cut as the composer's refusals are.
      const why = refusalWords(failure, redact);
      // Rows read on this gateway stay, also when it was all of them that failed.
      const stay = list !== null && sameStamp(list.at, on);
      if (stay) wanted.current = list.pages;
      behind.current ||= from === null;
      setError(stay ? null : why);
      setNotAdded(stay ? why : null);
    }
    reading.current = null;
    pressed.current = false;
    setAdding(false);
  };
  const readAgain = useEffectEvent((on: GatewayStamp) => void readPages(null, on));
  useEffect(() => {
    if (!open || !at) return;
    readAgain(at);
    return () => {
      reading.current = null;
    };
    // `at` is read again when `reads` changes, which names it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, send, redact, bot.id, bot.archivedTasks, keys, goneKeys, kinds, reads]);
  const addOlder = () => {
    if (!list || !at) return;
    wanted.current = list.pages + 1;
    pressed.current = true;
    setAdding(true);
    setNotAdded(null);
    // A read under way goes on to the page wanted now, and a second press asks for the same one.
    if (reading.current === null) void readPages(behind.current ? null : list, at);
  };
  // Rows read on another gateway are not shown as this one's.
  const read = list && at && sameStamp(list.at, at) ? list.tasks : null;
  const rows = read && shownArchived(read, gone);
  useEffect(() => onRead(open ? read : null), [open, read, onRead]);
  if (swiped !== null && !rows?.some((task) => task.key === swiped)) setSwiped(null);
  // How many the bot has settled: the engine's count, and while the group is open, its rows.
  const shown = open ? rows : null;
  const count = shown ? shown.length : (bot.archivedTasks ?? 0);
  const counted = count > 0 ? `${count}${shown && list?.more ? "+" : ""}` : null;
  // Nothing settled: no group, until a settled task makes the engine count one.
  if (!open && count === 0) return null;
  return (
    <View testID="archived-group" style={{ marginTop: S["space-2"] }}>
      <Pressable
        testID="archived-toggle"
        accessibilityRole="button"
        accessibilityLabel={
          counted ? `${SETTLED_WORDS.group}, ${SETTLED_WORDS.count(count)}` : SETTLED_WORDS.group
        }
        accessibilityHint={W.archivedOpen(redact(bot.name))}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: S["space-3"],
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} />
        </View>
        <Txt size={S["text-base"]} color="text-muted">
          {SETTLED_WORDS.group}
        </Txt>
        {counted && (
          <Txt testID="archived-count" size={S["text-sm"]} color="text-faint">
            {counted}
          </Txt>
        )}
      </Pressable>
      {open && (
        <View testID="archived-list" accessibilityLabel={redact(SETTLED_WORDS.list(bot.name))}>
          {error ? (
            <Txt
              testID="archived-note"
              size={S["text-sm"]}
              color="danger"
              accessibilityRole="alert"
              style={{ padding: S["space-3"] }}
            >
              {SETTLED_WORDS.failed(error)}
            </Txt>
          ) : rows === null ? (
            <Txt
              testID="archived-note"
              size={S["text-sm"]}
              color="text-faint"
              style={{ padding: S["space-3"] }}
            >
              {SETTLED_WORDS.loading}
            </Txt>
          ) : rows.length === 0 ? (
            <Txt
              testID="archived-note"
              size={S["text-sm"]}
              color="text-faint"
              style={{ padding: S["space-3"] }}
            >
              {SETTLED_WORDS.none}
            </Txt>
          ) : (
            rows.map((task) => {
              const time = task.archivedAt === null ? "" : rowTime(task.archivedAt, now);
              const actions = archivedTaskActions(task, true);
              const reopens = actions.includes("restore");
              const reopen = () => {
                setSwiped(null);
                if (list) onAction(task, "restore", list.at, true);
              };
              const title = (
                <Name
                  testID={`archived-title-${redact(task.key)}`}
                  size={S["text-base"]}
                  color="text-muted"
                  style={{ flexGrow: 1, flexShrink: 1 }}
                >
                  {redact(task.title)}
                </Name>
              );
              const stamp =
                time === "" ? null : (
                  <Txt
                    testID={`archived-time-${redact(task.key)}`}
                    size={S["text-xs"]}
                    color="text-faint"
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {time}
                  </Txt>
                );
              const drawn = (
                <Pressable
                  key={task.key}
                  ref={task.key === firstAdded ? added : undefined}
                  testID={`archived-task-${redact(task.key)}`}
                  accessibilityRole={reopens ? "button" : undefined}
                  accessibilityLabel={redact(SETTLED_WORDS.row(task.title))}
                  accessibilityHint={time ? SETTLED_WORDS.at(time) : undefined}
                  accessibilityActions={actions.map((action) => ({
                    name: action,
                    label: archivedTaskWords(action),
                  }))}
                  onAccessibilityAction={({ nativeEvent }) => {
                    const action = actions.find((each) => each === nativeEvent.actionName);
                    if (action && list) onAction(task, action, list.at);
                  }}
                  delayLongPress={HOLD_MS}
                  onPress={
                    reopens ? () => (swiped === null ? reopen() : setSwiped(null)) : undefined
                  }
                  onLongPress={actions.length > 0 ? () => list && onHold(task, list.at) : undefined}
                  style={({ pressed }) => ({
                    minHeight: TOUCH.taskRow,
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    columnGap: S["space-3"],
                    paddingHorizontal: S["space-3"],
                    paddingVertical: S["space-2"],
                    borderRadius: S["radius-sm"],
                    backgroundColor: pressed ? c["bg-hover"] : "transparent",
                  })}
                >
                  <SettleIcon checked color={c["text-faint"]} />
                  {stack ? (
                    <View style={{ flex: 1 }}>
                      <TaskTitleRow name={title} time={stamp} gap={S["space-3"]} />
                    </View>
                  ) : (
                    // Below that size a long settled title wraps beside its time, never cut to one line.
                    <>
                      {title}
                      {stamp}
                    </>
                  )}
                </Pressable>
              );
              return !reopens ? (
                drawn
              ) : (
                <SwipeRow
                  key={task.key}
                  edge="leading"
                  full
                  actions={[
                    {
                      testID: `swipe-reopen-${redact(task.key)}`,
                      label: TASK_MENU_WORDS.restore,
                      tone: "accent",
                      onPress: reopen,
                    },
                  ]}
                  open={swiped === task.key}
                  onOpenChange={(opened) => setSwiped(opened ? task.key : null)}
                >
                  {drawn}
                </SwipeRow>
              );
            })
          )}
          {rows && notAdded !== null && !error && (
            <Txt
              testID="archived-older-note"
              size={S["text-sm"]}
              color="danger"
              accessibilityRole="alert"
              style={{ padding: S["space-3"] }}
            >
              {SETTLED_WORDS.failed(notAdded)}
            </Txt>
          )}
          {rows && list?.more && !error && (
            <Pressable
              testID="archived-older"
              accessibilityRole="button"
              accessibilityState={{ busy: adding }}
              onPress={() => addOlder()}
              style={({ pressed }) => ({
                minHeight: TOUCH.taskRow,
                justifyContent: "center",
                paddingHorizontal: S["space-3"],
                paddingVertical: S["space-2"],
                borderRadius: S["radius-sm"],
                backgroundColor: pressed ? c["bg-hover"] : "transparent",
              })}
            >
              <Txt color="accent">
                {adding
                  ? SETTLED_WORDS.loading
                  : SETTLED_WORDS.older((bot.archivedTasks ?? 0) - rows.length)}
              </Txt>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
