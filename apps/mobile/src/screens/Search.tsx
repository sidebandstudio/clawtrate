// Search on iPhone (docs/design/search.md, section 11): a full screen pushed over Home from its
// round search button. At the top the system search field in the navigation bar, with the keyboard
// up, and Cancel; beside the list on the open Duo, which has no bar, its own field as a pill. Under
// it the scopes (All, Messages, Bots, Unread) as a segmented control; then only what matched, in groups.
// The phone filters local results at once and asks for messages and files after typing
// pauses (`search.ts`). A result pushes its place over Search,
// which stays in the stack with its query, scope, results and scroll; Cancel clears it all and
// returns Home. A message opens its chat at that message once its task's history holds it;
// otherwise its row says why, in the desktop's words. Once nothing in view is pending, VoiceOver
// hears how many results there are and of which kinds.

import {
  listedBots,
  MAX_SEARCH_QUERY_CHARS,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { Host, Picker, Text as UIText } from "@expo/ui/swift-ui";
import { ignoreSafeArea, pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { ClockRow, ScreenFrame, useSidePaneIndicators } from "../components/ScreenFrame.tsx";
import { useInFront } from "../components/motion.ts";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { NavBarScreen } from "../components/NavBar.tsx";
import type { SearchBarCommands } from "react-native-screens";
import {
  openingOutcome,
  reason,
  SAY_AFTER_MS,
  SEARCH_WORDS,
  type OpeningHit,
} from "../../../../packages/ui/src/search/rules.ts";
import { findHistory } from "../../../../packages/ui/src/history-page.ts";
import { useNewMessages } from "../../../../packages/ui/src/search/changed-chats.ts";
import { stampOf } from "../../../../packages/ui/src/search/files.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { couldnt, TASK_FAILED } from "../../../../packages/ui/src/task-menu.ts";
import { unreadKey, type SeenMap } from "../../../../packages/ui/src/unread.ts";
import { AppTile } from "../components/AppTile.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { CloseIcon, LinkIcon, SearchIcon } from "../components/icons.tsx";
import { PriorityRow } from "../components/PriorityRow.tsx";
import { Button, EmptyPane, Name, RoundButton, Txt } from "../components/ui.tsx";
import {
  drawnHere,
  placeLine,
  SCOPES,
  SEARCH_SCREEN_WORDS as W,
  searchView,
  unreadTasks,
  type SearchInput,
  type SearchPlace,
  type AwayPlace,
  type Elsewhere,
  type Opening,
  type SearchRow,
} from "../presentation/search.ts";
import { createKept } from "../presentation/kept.ts";
import { prepareChat } from "../prepare-chat.ts";
import { machineInside, machineLabel } from "../machine-name.ts";
import { loadReads, readsOn } from "../reads.ts";
import { READS_STORE } from "../reads-store.ts";
import { RuntimeContext, useRuntime, type Runtime } from "../runtime.ts";
import { asksMessages, createSearch, sameConnection, switchedGateway } from "../search.ts";
import { accessibilitySize, FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";

/** iOS says nothing once it has resized the bar's field, and takes longer on a busy device. */
const BAR_RESIZE_MS = [500, 1500, 3000];

/** Where a result goes: the app pushes it over Search. */
export type SearchTarget =
  | SearchPlace
  | { kind: "app"; id: string }
  | { kind: "bot"; botId: string }
  | (Omit<AwayPlace, "machine"> & { kind: "away"; machine: Runtime })
  | { kind: "task"; botId: string; key: string }
  | { kind: "message"; botId: string; key: string; messageId: string; said: string; query: string };

/** The other computers while they are connected, each anew only when what is found there changed. */
function useElsewhere(others: readonly Runtime[]): readonly Elsewhere[] {
  const last = useRef<readonly Elsewhere[]>([]);
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = others.map(({ client }) => client.store.subscribe(listener));
      return () => stops.forEach((stop) => stop());
    },
    [others],
  );
  return useSyncExternalStore(subscribe, () => {
    const now = others.flatMap((machine): Elsewhere[] => {
      const { generation, redact, redactExcerpt, client, arrangements } = machine;
      const state = client.store.get();
      const { connection } = state;
      if (connection.status !== "connected") return [];
      const was = last.current.find((each) => each.generation === generation);
      const on = machineLabel(machine);
      if (
        was &&
        was.on === on &&
        was.state.bots === state.bots &&
        was.state.tasksByBot === state.tasksByBot &&
        was.state.discovery === state.discovery &&
        was.state.sidebar === state.sidebar &&
        was.state.connection === connection
      )
        return [was];
      const seen = readsOn(loadReads(READS_STORE), connection.gatewayId);
      const local = arrangements.get(connection.gatewayId);
      return [{ generation, on, state, seen, local, redact, redactExcerpt }];
    });
    if (now.length !== last.current.length || now.some((each, i) => each !== last.current[i]))
      last.current = now;
    return last.current;
  });
}

const NO_OTHERS: readonly Runtime[] = [];

export function Search({
  state,
  seen,
  kept,
  now,
  covered,
  besideChat = false,
  others = NO_OTHERS,
  onCancel,
  onOpen,
}: {
  state: ClawtrateState;
  seen: SeenMap;
  /** The bot kept on Home (F-562). */
  kept: string | null;
  now: number;
  /** A place opened from it is over it: it keeps its state and hears nothing. */
  covered: boolean;
  besideChat?: boolean;
  /** The phone's other computers. */
  others?: readonly Runtime[];
  onCancel: () => void;
  onOpen: (target: SearchTarget) => void;
}) {
  const indicators = useSidePaneIndicators(besideChat, true);
  const runtime = useRuntime();
  const { send, redact, redactExcerpt, handOver, client, drafts, arrangements } = runtime;
  const local = useSyncExternalStore(arrangements.subscribe, () =>
    arrangements.get(state.connection.gatewayId),
  );
  const { c, scheme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const large = accessibilitySize(fontScale);
  const [search] = useState(() =>
    createSearch({
      send,
      read: client.store.get,
    }),
  );
  const now_ = useSyncExternalStore(search.subscribe, search.get);
  const query = now_.text.trim();
  const { connection, routines } = state;
  const elsewhere = useElsewhere(others);
  useNewMessages(state.transcripts, query, now_.generation, search.refreshMessages);
  const stamp = connection.engine && stampOf(connection);
  const [routineRead, retryRoutines] = useKeyedRead(
    stamp ? JSON.stringify(stamp) : null,
    async () => {
      if (
        routines.status !== "loading" &&
        (routines.status !== "loaded" || routines.listedOn !== connection.hello)
      )
        await send({ type: "refreshRoutines" });
    },
  );
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const bar = useContext(NavBarScreen);
  const systemField = useRef<SearchBarCommands>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  // The bar's Close ends the search first, and the bar grows back over the scopes before the pop
  // slides the page out: hidden from Close on, they never show through its field (#3220).
  const [closing, setClosing] = useState(false);
  const closed = useRef(false);
  // "Show all" and the result being opened belong to one generation.
  const [expanded, setExpanded] = useState<{
    generation: number;
    groups: SearchInput["shown"];
  } | null>(null);
  const shown: SearchInput["shown"] =
    expanded?.generation === now_.generation ? expanded.groups : new Set();
  const [pending, setPending] = useState<Opening | null>(null);
  const opening =
    pending?.generation === now_.generation && sameConnection(pending.from, connection)
      ? pending
      : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- release all prepared titles with their connection
  const titles = useMemo(() => createKept<Task, string>(), [connection]);

  /**
   * Search's own hold on the task it reads for a message result, one at a time. It goes as soon
   * as the reading ends any other way than in the result's chat, or is no longer wanted, and is
   * handed to that chat once it opens (`handOver`), so no task stays open for Search alone.
   */
  const held = useRef<{ key: string; letGo: () => void; handed: boolean } | null>(null);
  const letGo = () => {
    const was = held.current;
    held.current = null;
    was?.letGo();
  };
  /** Hold a task while its history is read, letting go of the one held before. */
  const hold = async (key: string) => {
    if (held.current?.key === key && !held.current.handed) return;
    letGo();
    const mine = {
      key,
      letGo: () => void send({ type: "closeSession", key }).catch(() => {}),
      handed: false,
    };
    held.current = mine;
    try {
      await send({ type: "openSession", key });
    } catch (error) {
      if (held.current === mine) held.current = null;
      throw error;
    }
  };

  // The result being opened, as last asked: what comes back for an earlier one changes nothing.
  const asked = useRef<Opening | null>(null);
  const showOpening = (open: Opening | null) => {
    asked.current = open;
    setPending(open);
  };
  /** The query or connection it was asked for is gone, which React may not have drawn yet. */
  const outdated = (open: Opening) =>
    open.generation !== search.get().generation ||
    !sameConnection(open.from, client.store.get().connection);
  /** Another result takes the screen, or the search moved on: a pending open never lands. */
  const cancelOpening = () => {
    showOpening(null);
    letGo();
  };

  const foreground = useInFront(true);
  const cancelCovered = useEffectEvent(cancelOpening);
  useLayoutEffect(() => {
    if (covered && asked.current?.status === "loading") cancelCovered();
    search.cover(covered || !foreground);
    search.roster(kept);
    search.connection(state.connection);
  }, [
    search,
    state.connection,
    covered,
    foreground,
    kept,
    state.bots,
    state.tasksByBot,
    state.showGatewayBot,
  ]);
  // A new query or connection: the result being read for the one before goes, and its task.
  useEffect(() => {
    asked.current = null;
    letGo();
  }, [now_.generation]);
  useEffect(
    () => () => {
      search.dispose();
      asked.current = null;
      letGo();
    },
    [search],
  );
  // A place pushed over Search takes the keyboard away with it; Back lets go of the task it read
  // for that place, unless its chat took the hold.
  useEffect(() => {
    if (covered) {
      field.current?.blur();
      systemField.current?.blur();
    } else letGo();
  }, [covered]);

  useLayoutEffect(() => {
    bar?.setOptions({
      title: W.search,
      headerTransparent: false,
      headerBackTitle: "",
      headerSearchBarOptions: {
        ref: systemField,
        placeholder: W.search,
        // In the title's row instead, Close reaches the app only from iOS 27.3
        // (https://github.com/software-mansion/react-native-screens/issues/4563).
        placement: "stacked",
        hideWhenScrolling: false,
        autoCapitalize: "none",
        tintColor: c.accent,
        textColor: c.text,
        onChangeText: ({ nativeEvent: { text } }) => {
          // Close empties the field as it ends the search; the page slides out with what it found.
          if (closed.current) return;
          // The system field has no length limit of its own.
          if (text.length > MAX_SEARCH_QUERY_CHARS)
            systemField.current?.setText(text.slice(0, MAX_SEARCH_QUERY_CHARS));
          search.type(text.slice(0, MAX_SEARCH_QUERY_CHARS));
        },
        // The search key hides the keyboard and opens nothing: the engine was asked on the pause.
        onSearchButtonPress: () => systemField.current?.blur(),
        onCancelButtonPress: () => {
          closed.current = true;
          asked.current = null;
          setClosing(true);
          // A frame later, once the hidden row is drawn: going in the same commit takes the page
          // out of React before it is, and iOS slides the page out as it last was.
          requestAnimationFrame(() => cancel.current());
        },
      },
    });
  }, [bar, search, c]);
  // When the text size changes mid-search, the field grows over the scopes until the bar is laid out
  // again, which a change of headerTransparent does. Asked for at once, it comes before iOS has
  // resized the field and changes nothing.
  const barScale = useRef(fontScale);
  useEffect(() => {
    if (barScale.current === fontScale) return;
    barScale.current = fontScale;
    const timers = BAR_RESIZE_MS.map((ms) =>
      setTimeout(() => {
        bar?.setOptions({ headerTransparent: true });
        requestAnimationFrame(() => bar?.setOptions({ headerTransparent: false }));
      }, ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [bar, fontScale]);
  // The bar's field takes focus only once the push has drawn it, and its first push only, so Back
  // from a result leaves the keyboard down. Folding the Duo gives it the query typed beside the
  // list.
  const ready = useEffectEvent(() => {
    systemField.current?.setText(search.get().text);
    if (!covered) systemField.current?.focus();
  });
  useEffect(() => {
    if (!bar) return;
    requestAnimationFrame(ready);
    const stop = bar.onShown?.(() => {
      stop?.();
      ready();
    });
    return stop;
  }, [bar]);

  const view = searchView(
    {
      ...(state.connection.engine && { drafts: drafts.list(state.connection.gatewayId) }),
      query,
      scope: now_.scope,
      local,
      seen,
      state,
      kept,
      ...(others.length > 0 && {
        here: { on: machineLabel(runtime), inside: machineInside(runtime) },
        elsewhere,
        unreached: others
          .filter((each) => each.client.store.get().connection.status !== "connected")
          .map(machineInside),
      }),
      messages: now_.messages,
      files: now_.files,
      ...(stamp && { routineRead }),
      on: now_.on,
      shown,
      opening,
      now,
      redact,
      redactExcerpt,
    },
    titles,
  );

  // The live region speaks once nothing in view is pending, for the chosen scope only; one
  // waiting is dropped when the text, the scope or what it would say changes. Coming Back to
  // Search, what it said already isn't said again.
  const said = useRef("");
  useEffect(() => {
    const words = `${now_.generation}\n${now_.scope}\n${view.said}`;
    if (view.pending || covered || !view.said || said.current === words) return;
    const timer = setTimeout(() => {
      said.current = words;
      AccessibilityInfo.announceForAccessibilityWithOptions(view.said, { queue: true });
    }, SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [now_.generation, now_.scope, view.pending, view.said, covered]);

  const botName = (id: string) =>
    redact(client.store.get().bots.find((bot) => bot.id === id)?.name ?? id);

  // A message opens only once its task's loaded history holds it (search.md §9), in the
  // generation it was asked in, on the connection its row was drawn for, and only while its
  // bot, its task under that bot and the session the result came from are all still there.
  const finishOpening = (open: Opening) => {
    if (asked.current !== open || open.reread) return;
    if (outdated(open)) return cancelOpening();
    const current = client.store.get();
    const place = placeLine(current, botName, open.hit);
    if (place) {
      letGo();
      return showOpening({ ...open, status: "gone", line: place });
    }
    const outcome = openingOutcome(current, botName, open.hit, drawnHere);
    if (outcome === null) return;
    // A heavy run can leave even a recent hit above the first page. Times can tie.
    const { key } = open.hit;
    const page = current.transcripts[key];
    if (
      (outcome.status === "earlier" || outcome.status === "missing") &&
      current.connection.engine &&
      page &&
      findHistory(key, page, current.connection.status === "connected") === "searching"
    ) {
      const reading = { ...open, reread: true };
      showOpening(reading);
      void send({ type: "loadEarlier", key }).then(
        () => {
          if (asked.current !== reading) return;
          const next = client.store.get().transcripts[key];
          if (next?.hasMore && next.items[0]?.id === page.items[0]?.id)
            return failedOpen(reading, new Error("Couldn't load earlier messages."));
          showOpening(open);
          finishOpening(open);
        },
        (error: unknown) => failedOpen(reading, error),
      );
      return;
    }
    if (outcome.status !== "open") {
      letGo();
      return showOpening({ ...open, status: outcome.status, line: outcome.line });
    }
    showOpening(null);
    // The chat takes Search's hold as it opens the task.
    const was = held.current;
    if (was?.key === open.hit.key && !was.handed)
      held.current = { key: was.key, letGo: handOver(was.key), handed: true };
    onOpen({
      kind: "message",
      botId: open.hit.botId,
      key: open.hit.key,
      messageId: open.hit.messageId,
      said: open.said,
      query,
    });
  };
  // While its history loads, each change to what the phone holds is checked, and what it holds
  // once listening: a history that loaded before then says so to no listener.
  useEffect(() => {
    if (opening?.status !== "loading" || opening.reread) return;
    let listening = true;
    const stop = client.store.subscribe(() => finishOpening(opening));
    void Promise.resolve().then(() => {
      if (listening) finishOpening(opening);
    });
    return () => {
      listening = false;
      stop();
    };
  });

  const failedOpen = (open: Opening, error: unknown) => {
    if (asked.current !== open) return;
    letGo();
    showOpening({ ...open, status: "failed", line: SEARCH_WORDS.loadFailed(reason(error)) });
  };

  /** Reads the task a message result is in, until its history holds the message. */
  const openHit = (next: Opening) => {
    const current = client.store.get();
    const gone = placeLine(current, botName, next.hit);
    if (gone) {
      showOpening({ ...next, status: "gone", line: gone });
      return letGo();
    }
    showOpening(next);
    // The task's history, if the phone doesn't hold it loaded yet; Home stays as it was
    // meanwhile. One still loading is held, so its load goes on to the end.
    const transcript = current.transcripts[next.hit.key];
    if (transcript && transcript.status !== "loading") {
      letGo();
      return finishOpening(next);
    }
    hold(next.hit.key).then(
      () => finishOpening(next),
      (error: unknown) => failedOpen(next, error),
    );
  };

  /** Reopens a result's settled chat, as its row in Settled does, then goes on to `then`. */
  const reopen = (row: SearchRow, hit: OpeningHit, title: string, then: () => void) => {
    const stamp = stampOf(view.from);
    if (!stamp) return;
    letGo();
    const open: Opening = {
      rowKey: row.key,
      hit,
      said: "",
      status: "loading",
      line: null,
      generation: now_.generation,
      from: view.from,
      reread: true,
      reopens: row,
    };
    showOpening(open);
    send({ type: "restoreTask", key: hit.key, stamp }).then(
      () => {
        if (asked.current !== open) return;
        if (outdated(open)) return cancelOpening();
        then();
      },
      (error: unknown) => {
        if (asked.current === open)
          showOpening({
            ...open,
            status: "failed",
            line: couldnt(TASK_FAILED.restore(title), error),
          });
      },
    );
  };

  const leave = () => {
    cancelOpening();
    onCancel();
  };

  const press = (row: SearchRow) => {
    const { scope, generation } = search.get();
    if (now_.scope !== scope || now_.generation !== generation) return;
    const { open } = row;
    const current = client.store.get();
    // A row does what it says only on the connection it was drawn for: pressed after core's
    // changed and before the screen did, it does nothing. What reads the gateway needs the same
    // connection; the rest, the same gateway.
    const reads =
      now_.scope === "unread" ||
      open.kind === "file" ||
      open.kind === "routine" ||
      open.kind === "files" ||
      open.kind === "routines" ||
      open.kind === "message" ||
      open.kind === "messages" ||
      open.kind === "older" ||
      open.kind === "more-settled" ||
      (open.kind === "task" && open.settled !== undefined) ||
      open.kind === "latest" ||
      open.kind === "retry-open";
    if (
      reads
        ? !sameConnection(view.from, current.connection)
        : switchedGateway(view.from, current.connection)
    )
      return;
    switch (open.kind) {
      case "files":
        return search.moreFiles(open.bots);
      case "routines":
        return retryRoutines();
      case "file":
      case "routine":
        if (!listedBots(current, kept).some((bot) => bot.id === open.botId)) return;
        if (
          open.kind === "routine" &&
          (current.routines.status !== "loaded" ||
            current.routines.listedOn !== current.connection.hello ||
            !current.routines.routines.some(
              (routine) => routine.id === open.id && routine.botId === open.botId,
            ))
        )
          return;
        cancelOpening();
        return onOpen(open);
      case "app":
        if (!current.apps?.some((app) => app.id === open.id && app.saved)) return;
        cancelOpening();
        return onOpen(open);
      case "bot":
        if (!current.bots.some((bot) => bot.id === open.botId)) return;
        cancelOpening();
        return onOpen(open);
      case "away": {
        const { botId, key } = open;
        const machine = others.find(({ generation }) => generation === open.machine);
        const there = machine?.client.store.get();
        if (!machine || !there || !sameConnection(row.away!.state.connection, there.connection))
          return;
        if (key === undefined) {
          if (!there.bots.some((bot) => bot.id === botId)) return;
        } else {
          const { seen, local } = row.away!;
          const tasks = row.unreadKey
            ? unreadTasks(there, null, seen, local)
            : there.tasksByBot[botId];
          const task = tasks?.find((task) => task.botId === botId && task.key === key);
          if (!task || (row.unreadKey && row.unreadKey !== unreadKey(task, `${open.machine}`)))
            return;
        }
        cancelOpening();
        return onOpen({ ...open, machine });
      }
      case "task": {
        const { botId, key, settled } = open;
        // Reopened meanwhile, on another device or for an earlier press, it only opens.
        if (settled !== undefined && !current.tasksByBot[botId]?.some((task) => task.key === key)) {
          const hit = { key, botId, messageId: "", timestamp: null, sessionId: null };
          return reopen(row, { ...hit, wasListed: true }, settled, () => {
            cancelOpening();
            onOpen({ kind: "task", botId, key });
          });
        }
        const tasks = row.unreadKey
          ? unreadTasks(current, kept, seen, arrangements.get(current.connection.gatewayId))
          : current.tasksByBot[open.botId];
        const task = tasks?.find((task) => task.botId === open.botId && task.key === open.key);
        if (!task || (row.unreadKey && row.unreadKey !== unreadKey(task, current.botHomeId)))
          return;
        cancelOpening();
        return onOpen({ kind: "task", botId, key });
      }
      case "message": {
        const next: Opening = {
          rowKey: row.key,
          hit: open.hit,
          said: open.said,
          status: "loading",
          line: null,
          generation: now_.generation,
          from: view.from,
          reread: false,
        };
        const { key, botId } = open.hit;
        if (
          open.settled !== undefined &&
          !current.tasksByBot[botId]?.some((task) => task.key === key)
        )
          return reopen(row, open.hit, open.settled, () => openHit(next));
        return openHit(next);
      }
      case "older":
        return search.older();
      case "more-settled":
        // All shows only a group's first rows, so the rest are shown in the tasks' own scope.
        if (scope === "all") search.choose("messages");
        setExpanded({ generation, groups: new Set([...shown, "tasks"]) });
        return void search.moreSettled();
      case "messages": {
        const { action } = open;
        if (action.kind === "retry") return search.retry();
        if (action.kind === "retry-bot") return search.retryBot(action.botId);
        return search.searchEach(action.bots);
      }
      case "show-all":
        return setExpanded({ generation, groups: new Set([...shown, open.group]) });
      case "see-all":
        return search.choose(open.scope);
      case "latest": {
        if (!opening) return;
        // The same bot, task and session the result named: a replaced conversation says so.
        const gone = placeLine(current, botName, opening.hit);
        if (gone) return showOpening({ ...opening, status: "gone", line: gone });
        const { botId, key } = opening.hit;
        cancelOpening();
        return onOpen({ kind: "task", botId, key });
      }
      case "retry-open": {
        if (!opening) return;
        if (opening.reopens) return press(opening.reopens);
        // Read again under a hold of Search's own; the failed history counts once the read began.
        const again: Opening = { ...opening, status: "loading", line: null, reread: true };
        showOpening(again);
        const { key } = again.hit;
        hold(key)
          .then(() => send({ type: "reloadSession", key }))
          .then(
            () => {
              if (asked.current !== again) return;
              const read: Opening = { ...again, reread: false };
              showOpening(read);
              finishOpening(read);
            },
            (error: unknown) => failedOpen(again, error),
          );
        return;
      }
    }
  };

  // In the Duo's upright list, four equal segments cut "Messages" short.
  const label = (scope: (typeof SCOPES)[number]) =>
    besideChat && scope.id === "messages" ? "Chats" : scope.label;
  const scopeLabel = label(SCOPES.find((scope) => scope.id === now_.scope)!);
  const empty =
    now_.scope === "unread"
      ? view.found === 0 && view.status.join("\n")
      : !query
        ? state.apps?.some((app) => app.saved)
          ? "Search bots, apps, tasks, messages, files, links and routines."
          : "Search bots, tasks, messages, files, links and routines."
        : null;
  const statusLines = view.status.length > 0 && (
    <View testID="search-status" style={{ gap: S["space-1"], padding: S["space-3"] }}>
      {view.status.map((line) => (
        <Txt key={line} size={S["text-md"]} color="text-muted">
          {line}
        </Txt>
      ))}
    </View>
  );

  return (
    <ScreenFrame
      pane={besideChat ? "list" : undefined}
      top={!bar}
      bottom={false}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      {!bar && (
        <ClockRow
          testID="search-controls"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-2"],
            paddingHorizontal: S["space-3"],
            paddingTop: S["space-2"],
          }}
        >
          <View
            style={{
              flex: 1,
              minHeight: TOUCH.searchField,
              flexDirection: "row",
              alignItems: "center",
              gap: S["space-2"],
              paddingHorizontal: S["space-3"],
              borderRadius: 999,
              backgroundColor: c["bg-bubble"],
            }}
          >
            {!large && <SearchIcon color={c["text-faint"]} />}
            <TextInput
              ref={field}
              testID="search-field"
              accessibilityLabel={W.search}
              placeholder={W.search}
              placeholderTextColor={c["text-faint"]}
              value={now_.text}
              onChangeText={search.type}
              autoFocus
              maxLength={MAX_SEARCH_QUERY_CHARS}
              // The return key hides the keyboard and opens nothing: the engine was asked on the
              // pause.
              returnKeyType="search"
              // Nothing the keyboard could learn and offer again.
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              textContentType="none"
              clearButtonMode="while-editing"
              style={{
                flex: 1,
                minHeight: TOUCH.searchField,
                fontFamily: FONTS.regular,
                fontSize: TOUCH.bodyText,
                color: c.text,
              }}
            />
          </View>
          {large ? (
            <RoundButton testID="search-cancel" label={W.cancel} onPress={leave}>
              <CloseIcon color={c.text} />
            </RoundButton>
          ) : (
            <Button testID="search-cancel" label={W.cancel} variant="quiet" onPress={leave} />
          )}
        </ClockRow>
      )}
      <ClockRow
        testID="search-scope-row"
        pointerEvents={closing ? "none" : "auto"}
        accessibilityElementsHidden={closing}
        style={[
          { paddingHorizontal: S["space-3"], paddingVertical: S["space-2"] },
          closing && { opacity: 0 },
        ]}
      >
        <Host matchContents={{ vertical: true }} colorScheme={scheme}>
          <Picker
            testID="search-scopes"
            selection={now_.scope}
            onSelectionChange={(scope) => {
              if (scope !== now_.scope) void Haptics.selectionAsync().catch(() => {});
              if (!asksMessages(scope)) cancelOpening();
              search.choose(scope);
            }}
            modifiers={[
              pickerStyle("segmented"),
              tint(c.accent),
              // The frame keeps the row clear of the vertical bar. UIKit also gives the bar's inset to
              // the list beside the chat, which never reaches it, and that would narrow the control.
              ignoreSafeArea({ regions: "container", edges: "horizontal" }),
            ]}
          >
            {SCOPES.map((scope) => (
              <UIText key={scope.id} modifiers={[tag(scope.id)]}>
                {label(scope)}
              </UIText>
            ))}
          </Picker>
        </Host>
      </ClockRow>
      <KeyboardPadding style={{ flex: 1 }}>
        <ScrollView
          testID="search-results"
          {...indicators}
          accessibilityLabel={scopeLabel}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={
            empty
              ? { flexGrow: 1 }
              : { paddingHorizontal: S["space-2"], paddingBottom: S["space-8"] }
          }
        >
          {empty && <EmptyPane testID="search-empty" body={empty} />}
          {/* With nothing found the lines come first, above an action that searches further. */}
          {!empty && view.found === 0 && statusLines}
          {view.groups.map((group) => (
            <View
              key={`${now_.scope}:${now_.generation}:${group.id}`}
              testID={`search-group-${group.id}`}
              style={{ marginTop: S["space-3"] }}
            >
              <View style={{ paddingHorizontal: 10, paddingVertical: S["space-1"], gap: 2 }}>
                <Txt
                  accessibilityRole="header"
                  accessibilityLabel={group.spoken}
                  size={S["text-sm"]}
                  weight="medium"
                  color="text-muted"
                >
                  {group.heading}
                </Txt>
                {group.lines.map((line) => (
                  <Txt
                    key={line}
                    testID="search-group-line"
                    size={S["text-sm"]}
                    color={group.tone === "danger" ? "danger" : "text-faint"}
                  >
                    {line}
                  </Txt>
                ))}
              </View>
              {group.sections.map((section, i) => (
                <View key={i}>
                  {section.line !== null && (
                    <Txt
                      testID="search-section-line"
                      size={S["text-sm"]}
                      color={section.tone === "danger" ? "danger" : "text-faint"}
                      style={{ paddingHorizontal: 10, paddingVertical: S["space-1"] }}
                    >
                      {section.line}
                    </Txt>
                  )}
                  {section.rows.map((row) => (
                    <RuntimeContext.Provider
                      key={row.unreadKey ?? row.key}
                      value={
                        others.find((each) => each.generation === row.away?.generation) ?? runtime
                      }
                    >
                      <Row
                        row={row}
                        state={row.away?.state ?? state}
                        stack={stack}
                        onPress={() => press(row)}
                      />
                    </RuntimeContext.Provider>
                  ))}
                </View>
              ))}
              {group.actions.map((row) => (
                <Row
                  key={row.key}
                  row={row}
                  state={state}
                  stack={stack}
                  onPress={() => press(row)}
                />
              ))}
            </View>
          ))}
          {view.found > 0 && statusLines}
        </ScrollView>
      </KeyboardPadding>
    </ScreenFrame>
  );
}

/** A result or an action, read whole as one button. */
function Row({
  row,
  state,
  stack,
  onPress,
}: {
  row: SearchRow;
  state: ClawtrateState;
  stack: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const { open } = row;
  const app = open.kind === "app" && state.apps?.find((each) => each.id === open.id);
  const bot = row.botId === null ? undefined : state.bots.find((each) => each.id === row.botId);
  const time = row.time ? (
    <Txt size={S["text-xs"]} color="text-faint" numberOfLines={stack ? undefined : 1}>
      {` · ${row.time}`}
    </Txt>
  ) : null;
  const { mark } = row;
  const highlight = (part: string, offset: number) => {
    if (!mark || mark[1] <= offset || mark[0] >= offset + part.length) return part;
    const start = Math.max(0, mark[0] - offset);
    const end = mark[1] - offset;
    return (
      <>
        {part.slice(0, start)}
        <Txt size={TOUCH.bodyText} weight={row.kind === "task" ? "strong" : "medium"} color="text">
          {part.slice(start, end)}
        </Txt>
        {part.slice(end)}
      </>
    );
  };
  const sender =
    row.sender !== undefined ? (
      <Txt size={TOUCH.bodyText} color="text-muted" numberOfLines={stack ? undefined : 1}>
        {` · ${row.sender}`}
      </Txt>
    ) : null;
  const name = mark ? (
    <Name
      accessible={false}
      size={TOUCH.bodyText}
      weight={row.kind === "task" ? "medium" : "regular"}
      color="text-muted"
      numberOfLines={stack ? undefined : 1}
      renderPart={highlight}
    >
      {row.first}
    </Name>
  ) : (
    <Txt
      size={row.kind === "action" ? S["text-base"] : TOUCH.bodyText}
      weight={
        row.kind === "message"
          ? "strong"
          : row.kind === "task" || row.kind === "action"
            ? "medium"
            : "regular"
      }
      numberOfLines={stack ? undefined : 1}
      ellipsizeMode={row.kind === "file" ? "middle" : "tail"}
      style={!stack && row.kind === "message" ? { flexShrink: 1 } : undefined}
    >
      {row.first}
      {stack && sender}
      {stack && row.kind === "message" && time}
    </Txt>
  );
  const second =
    row.second !== null ? (
      <Txt
        size={S["text-md"]}
        color="text-muted"
        numberOfLines={stack ? undefined : row.kind === "message" ? 2 : 1}
        ellipsizeMode={row.kind === "file" ? "head" : "tail"}
      >
        {row.second}
        {stack && row.kind === "task" && time}
      </Txt>
    ) : null;
  return (
    <Pressable
      testID={`search-option-${redact(row.key)}`}
      accessibilityRole="button"
      accessibilityLabel={row.spoken}
      onPressIn={() =>
        (open.kind === "bot" || (open.kind === "task" && open.settled === undefined)) &&
        prepareChat(runtime, open)
      }
      onPress={() => onPress()}
      style={({ pressed }) => ({
        minHeight: TOUCH.searchRow,
        flexDirection: "row",
        alignItems: stack ? "flex-start" : "center",
        gap: S["space-3"],
        paddingHorizontal: 10,
        paddingVertical: S["space-2"],
        borderRadius: S["radius-sm"],
        backgroundColor: pressed ? c["bg-selected"] : "transparent",
      })}
    >
      {app ? (
        <AppTile app={app} size={TOUCH.avatarSearch} />
      ) : bot ? (
        <Avatar bot={bot} size={TOUCH.avatarSearch} />
      ) : row.kind === "link" ? (
        <View
          style={{
            width: TOUCH.avatarSearch,
            height: TOUCH.avatarSearch,
            borderRadius: TOUCH.avatarSearch / 2,
            backgroundColor: c["bg-bubble"],
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <LinkIcon color={c["text-muted"]} />
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 2 }}>
        {!stack && row.kind === "message" ? (
          // Rule 7: the task's title is cut first; past the whole row, the time, then the sender.
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            {name}
            <Txt
              testID={`search-sender-${redact(row.key)}`}
              size={TOUCH.bodyText}
              color="text-muted"
              numberOfLines={1}
              style={{ flexShrink: 0, maxWidth: "100%" }}
            >
              {row.sender !== undefined && ` · ${row.sender}`}
              {time}
            </Txt>
          </View>
        ) : (
          name
        )}
        {row.address !== null && (
          <Txt
            size={S["text-xs"]}
            color="text-muted"
            numberOfLines={stack ? undefined : 2}
            style={{ fontFamily: FONTS.mono }}
          >
            {row.address}
          </Txt>
        )}
        {!stack && row.unreadKey && time ? (
          <View style={{ flexDirection: "row", alignItems: "baseline" }}>
            <View style={{ flexShrink: 1 }}>{second}</View>
            {time}
          </View>
        ) : !stack && row.kind === "task" && second && row.second !== null ? (
          <PriorityRow name={second} nameKey={row.second} time={time} gap={0} />
        ) : (
          second
        )}
        {row.note && (
          <Txt
            testID="search-row-note"
            size={S["text-sm"]}
            color={row.note.tone === "danger" ? "danger" : "text-faint"}
          >
            {row.note.text}
          </Txt>
        )}
      </View>
    </Pressable>
  );
}
