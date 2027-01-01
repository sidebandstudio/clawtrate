// The app: the connection screens until the engine's bots have loaded, then the screens on the
// system's own stack: Home, Search, a bot's task list, a task's chat or a new one, a bot's profile
// and its routines. Every screen stays mounted under what it opened, so Back finds Search's query
// and a chat's scroll as they were. On iPhone Duo unfolded the list and the chat share the
// window: the list's pages on the left, and the same stack of chat screens on the right. Settings
// and the new-bot sheets open over the stack. The shell stays up through every reconnect once it
// has something to show.

import {
  BOT_FILE_FORMAT,
  MAX_FILE_BYTES,
  serviceWaitId,
  type AppSummary,
  type Bot,
  type ClawtrateState,
  type ConnectionError,
  type ConnectionState,
  type Task,
  type ThreadLink,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { DEVICE_SESSION_ENDED } from "@clawtrate/engine-client";
import {
  CommonActions,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  StackActions,
  useNavigationContainerRef,
  usePreventRemove,
  type NavigationState,
  type PartialState,
} from "@react-navigation/native";
import {
  createNativeStackNavigator,
  type NativeStackNavigationOptions,
  type NativeStackNavigationProp,
} from "@react-navigation/native-stack";
import { rowTime } from "../../../packages/ui/src/format.ts";
import { canOperate } from "../../../packages/ui/src/access.ts";
import { makesBots } from "../../../packages/ui/src/whose.ts";
import { createSetupAsks } from "./setup-asks.ts";
import { setSetupAskHandler } from "../../../packages/ui/src/bots/setup-ask.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Alert,
  AppState,
  Keyboard,
  LayoutAnimation,
  StatusBar,
  StyleSheet,
  useColorScheme,
  View,
  type ViewStyle,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BotProfile, ProfileUsage } from "./screens/BotProfile.tsx";
import { TaskInfo } from "./screens/TaskInfo.tsx";
import { createProfileReader } from "./profile-read.ts";
import { BotTasks } from "./screens/BotTasks.tsx";
import { Routines } from "./screens/Routines.tsx";
import { Apps } from "./screens/Apps.tsx";
import { AppHistory, type HistoryParams } from "./screens/AppHistory.tsx";
import { AppAccess } from "./screens/AppAccess.tsx";
import { AppPages } from "./components/AppPages.tsx";
import { AppPage } from "./screens/AppPage.tsx";
import { useAppActions } from "./app-actions.ts";
import { APPS_WORDS, keptApps } from "./presentation/apps.ts";
import { HISTORY_BACK } from "./presentation/routines.ts";
import { Chat, NoChat } from "./screens/Chat.tsx";
import { DeletedChat, HeldChat, LeftWordsNotice } from "./screens/DeletedChat.tsx";
import { useHeldChats } from "./held-chats.ts";
import { useLeftWords } from "./left-words.ts";
import type { Place as UnsentPlace } from "./unsent.ts";
import type { SetUpBot } from "./components/BotProposal.tsx";
import { ConversationList } from "./screens/ConversationList.tsx";
import {
  EngineConnection,
  Protocol,
  SessionEnded,
  SetupCodeEntry,
  Welcome,
} from "./screens/Connect.tsx";
import { Home } from "./screens/Home.tsx";
import { NewBotSheet } from "./screens/NewBot.tsx";
import { DuplicateSheet, ImportSheet } from "./components/BotCopy.tsx";
import { DeleteNotice, useDeleteNotices } from "./components/DeleteNotice.tsx";
import { FileBotSheet } from "./components/Attach.tsx";
import { DeleteBotSheet } from "./components/DeleteBotSheet.tsx";
import { useFirstBot } from "./presentation/first-bot.ts";
import { useNewBotDraft } from "./presentation/new-bot.ts";
import { updateEnded } from "./presentation/engine-update.ts";
import { NewTask } from "./screens/NewTask.tsx";
import { Search, type SearchTarget } from "./screens/Search.tsx";
import { createStatusAnnouncement, StatusAnnouncement, useTaskSync } from "./components/Strip.tsx";
import { EmptyPane } from "./components/ui.tsx";
import { barAction, barListToggle } from "./presentation/vertical-bar.ts";
import {
  BarSections,
  VerticalBar,
  VerticalBarScope,
  useVerticalBar,
} from "./components/VerticalBar.tsx";
import { keepSheetMotion, useReduceMotion } from "./components/motion.ts";
import { ThreadLinksContext } from "./thread-links.ts";
import { OpenAppContext } from "./file-links.ts";
import { Settings } from "./screens/Settings.tsx";
import { BackLayer, HoldStackBack, SwipeBack } from "./components/SwipeBack.tsx";
import { NavBarScreen } from "./components/NavBar.tsx";
import { COMPOSER_WORDS } from "./presentation/composer.ts";
import type { OpenTarget } from "./components/MessagedCard.tsx";
import {
  back,
  conversationRoute,
  engineConnectView,
  current,
  HOME,
  inShell,
  keptMismatch,
  leftBot,
  leftPageGone,
  leftTask,
  mainRoute,
  newTask,
  panesFor,
  recentVisits,
  routeTask,
  settled,
  statusPane,
  tappedRoute,
  type AppsRoute,
  type LeftPage,
  type ProfileRoute,
  type RoutinesRoute,
  type Route,
  type Shortcut,
  type WorkList,
} from "./navigation.ts";
import { chatPane, panes, setupWindowInsets } from "./presentation/panes.ts";
import { ENGINE_CODE_WORDS } from "./presentation/connect-words.ts";
import { connectingMachine } from "./presentation/gateway-state.ts";
import { SEARCH_SCREEN_WORDS, type SearchPlace } from "./presentation/search.ts";
import type { ReadingPlace } from "./presentation/reading-place.ts";
import type { MenuActions } from "./presentation/chat-menu.ts";
import {
  homeThreadList,
  homeWork,
  newTaskBots,
  keptAfterOpening,
  openHomeThread,
  type WorkRow,
} from "./lists.ts";
import { TASK_WORDS } from "./presentation/summary.ts";
import { READS_STORE } from "./reads-store.ts";
import { loadReads, readsOn, usePhoneReads } from "./reads.ts";
import { useWaitingTasks } from "./waiting-tasks.ts";
import { askJoins } from "./join-requests.ts";
import { sayMarks } from "./own-mark.ts";
import { TaskVisit, useTaskVisit } from "./gateway-read.ts";
import {
  lostMachine,
  RuntimeContext,
  sampleRuntime,
  shownRuntime,
  useClawtrateState,
  useRuntime,
  type Runtime,
} from "./runtime.ts";
import { endedMachineInside, machineInside, machineLabel, useMachines } from "./machine.ts";
import { dismissSheet, showSheet } from "./system-sheet.ts";
import { openedJson, whenFileCanOpen } from "./host/index.ts";
import type { PickedFile } from "./host/pickers.ts";
import { followShortcuts, receiveShortcut } from "./shortcuts.ts";
import type { NoticeAnswer, Tap } from "./host/push.ts";
import type { SetupCodeSource } from "./engine-join.ts";
import { ThemeContext, themeFor, useAppearance, useTheme, type Appearance } from "./theme/index.ts";
import { useWindowShape, WindowShapeProvider } from "./window-shape.tsx";

/** A clock for the rows' relative times: once a minute is enough. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type TaskRoute = Extract<Route, { name: "task" }>;
type NewRoute = Extract<Route, { name: "new" }>;
/** What one visit to a task's chat opens at: a message from Search or Memory, or a Messaged card's run. */
type Visit = {
  compose?: true;
  at?: { key: string; messageId: string; said: string; query?: string } | null;
  arrive?: { key: string; runId: string } | null;
};
type StackParams = {
  home: undefined;
  /** The chat pane's root on the open Duo: no chat. */
  none: undefined;
  all: undefined;
  search: undefined;
  bot: Extract<Route, { name: "bot" }>;
  task: TaskRoute & Visit;
  new: NewRoute;
  profile: ProfileRoute;
  routines: RoutinesRoute;
  apps: AppsRoute;
  appAccess: { appId: string };
  appHistory: HistoryParams;
  settings: undefined;
  newBot: undefined;
  import: { file?: PickedFile } | undefined;
  deleteBot: { bot: Bot; name: string; open: string | null };
  unsent: UnsentPlace;
};
type StackRoute = { name: keyof StackParams; key?: string; params?: object | undefined };
/** The open Duo's list pane: its root shows Home or the list beside the chat, its pages go over it. */
type LeftParams = { list: undefined } & { [Page in LeftPage as Page["name"]]: Page };

const Stack = createNativeStackNavigator<StackParams>();
const LeftStack = createNativeStackNavigator<LeftParams>();
const NO_HEADER = { headerShown: false } as const;
const FORM_SHEET: NativeStackNavigationOptions = {
  presentation: "formSheet",
  sheetAllowedDetents: [1],
};
const FULL_SCREEN: NativeStackNavigationOptions = {
  presentation: "fullScreenModal",
  gestureEnabled: false,
};

const INSTANT: NativeStackNavigationOptions = { animation: "none" };
const FILL: ViewStyle = { flex: 1 };
const SHEETS = ["settings", "newBot", "import", "deleteBot", "appAccess", "appHistory"];

/**
 * The same screens in the other posture, keyed as they were so the chat stays mounted. Folded,
 * Home is under them. Open, an empty chat pane is the root; list screens keep their keys and
 * Back history while their content shows in the left pane.
 */
function forPosture(routes: readonly StackRoute[], split: boolean): StackRoute[] {
  const root = split ? "none" : "home";
  return [
    routes.find((each) => each.name === root) ?? { name: root },
    ...routes.filter((each) => each.name !== "home" && each.name !== "none"),
  ];
}

/** The screens a route sits on, as Back walks them: for a screen opened from outside. */
function stackOf(route: Route, split: boolean, state: ClawtrateState): StackRoute[] {
  const routes = [route];
  while (routes[0]!.name !== "home") {
    const first = routes[0]!;
    routes.unshift(first.name === "bot" ? mainRoute(state, first.botId) : back(first));
  }
  const stack = routes.map((each) =>
    each.name === "home" || each.name === "all"
      ? { name: each.name }
      : { name: each.name, params: each },
  );
  return split ? forPosture(stack, true) : stack;
}

type Nav = ReturnType<typeof useNavigationContainerRef<StackParams>>;

/** Opens a screen from outside the stack (a notification, a new bot, a link from Settings), over its Back screens. */
function jump(nav: Nav, route: Route, split: boolean, state: ClawtrateState) {
  const routes = stackOf(route, split, state);
  nav.resetRoot({ index: routes.length - 1, routes });
}

/** Whether a page was opened: one not there before, or shown anew. A chat's key put right is neither. */
function opensPage(
  before: NavigationState | PartialState<NavigationState> | undefined,
  next: NavigationState | undefined,
): boolean {
  return !!next?.routes.some((route) => {
    const was = before?.routes.find((each) => each.key === route.key);
    return !was || (route.name !== "task" && was.params !== route.params);
  });
}

/** The screen under the one at `key`, which Back goes to. */
function below(routes: readonly { key: string }[], key: string): StackRoute | undefined {
  return routes[routes.findIndex((route) => route.key === key) - 1] as StackRoute | undefined;
}

/** A screen whose bot, task or machine is gone from the engine's lists. */
function screenGone(route: StackRoute, state: ClawtrateState): boolean {
  if (route.name === "appAccess" || route.name === "appHistory") {
    const { appId } = route.params as StackParams["appAccess" | "appHistory"];
    return appId !== null && !!state.apps && !state.apps.some((app) => app.id === appId);
  }
  // The words of a deleted chat are in its message box again once the chat is back.
  if (route.name === "unsent") {
    const { taskKey } = route.params as StackParams["unsent"];
    return Object.values(state.tasksByBot).some((tasks) =>
      tasks.some(({ key }) => key === taskKey),
    );
  }
  if (!["bot", "task", "new", "profile", "routines", "apps"].includes(route.name)) return false;
  const params = route.params as Route;
  if (params.name === "new") return !state.bots.some((bot) => bot.id === params.botId);
  const found = current(params, state);
  // A main chat opened before the engine listed its session follows its key.
  return (
    found !== params &&
    !(params.name === "task" && "main" in params && params.main && found.name === "task")
  );
}

type Destination =
  | Route
  | { name: "newBot" }
  | { name: "import"; file: PickedFile }
  | { name: "duplicate"; bot: Bot }
  | { name: "tap"; tap: Tap | Shortcut };
type VisitMachine = (machine: Runtime, destination: Destination) => void;

function machineFor(machines: readonly Runtime[], engineId: string) {
  return machines.find(
    (each) => (each.engineSession?.engineId ?? each.client.state.connection.gatewayId) === engineId,
  );
}

// Import owns validation, including versions and size. An ordinary JSON file belongs in chat.
function botJson(text: string) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""))?.format === BOT_FILE_FORMAT;
  } catch {
    return false;
  }
}

function workRoute(state: ClawtrateState, row: WorkRow, from: WorkList): Route {
  return row.task
    ? {
        ...conversationRoute(state, row.chat ?? row.task, from),
        ...(row.card?.startsWith(serviceWaitId("")) && { service: row.card }),
        ...(row.chat ? { question: null } : "question" in row ? { question: row.question } : {}),
      }
    : { name: "new", botId: row.bot.id, key: null, from };
}

function Screens({
  appearance,
  openSample,
  machines,
  visitMachine,
  destination,
  openedFile,
  takeFile,
}: {
  appearance: Appearance;
  openSample: () => void;
  machines: readonly Runtime[];
  visitMachine: VisitMachine;
  destination: Destination | undefined;
  /** A file opened in Clawtrate, kept until a computer can take it. */
  openedFile: PickedFile | null;
  takeFile: () => void;
}) {
  const runtime = useRuntime();
  const multiple = machines.length > 1;
  const others = useMemo(() => machines.filter((each) => each !== runtime), [machines, runtime]);
  const state = useClawtrateState();
  const taskSync = useTaskSync(state);
  const {
    client,
    reads,
    send,
    setupCodes,
    sample,
    engine,
    work: workClient,
    engineSession,
    drafts,
    redact,
    redactExcerpt,
    arrangements,
    taps,
  } = runtime;
  const [adding, setAdding] = useState(false);
  const now = useMinuteClock();
  const theme = useTheme();
  const shape = useWindowShape();
  const nav = useNavigationContainerRef<StackParams>();
  // The navigator's state outlives a visit to the connection screens.
  const kept = useRef<NavigationState | PartialState<NavigationState> | undefined>(undefined);
  const [routeShown, setShown] = useState<Route>(HOME);
  const [overApps, setOverApps] = useState(false);
  const deletions = useDeleteNotices(state.connection.gatewayId);
  const [stackName, setStackName] = useState<string>("home");
  const [ready, becameReady] = useReducer((count: number) => count + 1, 0);
  const workFirst = !!engine;
  const layout = panes(shape);
  const split = layout.kind === "split";
  const duo = workFirst && split;
  // The list pane's own pages on the open Duo, over Home, on a stack of their own.
  const leftNav = useNavigationContainerRef<LeftParams>();
  const leftKept = useRef<NavigationState | PartialState<NavigationState> | undefined>(undefined);
  const [left, setLeft] = useState<LeftPage[]>([]);
  const { lists, held } = useHeldChats(runtime, state, () => [
    ...((nav.isReady() && nav.getRootState()?.routes) || []).flatMap(({ params }) => {
      const route = params as Route | undefined;
      return (route?.name === "task" || route?.name === "new") && route.key
        ? [{ botId: route.botId, key: route.key }]
        : [];
    }),
    ...left.flatMap((page) => (page.name === "read" ? [page.task] : [])),
  ]);
  // A task the list has not sent yet shows its bot's tasks until it arrives.
  const shown =
    routeShown.name === "task" && !routeTask(lists, routeShown) ? back(routeShown) : routeShown;
  const [paneSearching, setPaneSearching] = useState(false);
  const [listHidden, setListHidden] = useState(false);
  const reduceMotion = useReduceMotion(shape?.hasHinge === true);
  const [places] = useState(() => new Map<string, ReadingPlace>());
  const [visits, setVisits] = useState<string[]>([]);
  const visit = useTaskVisit(shown);
  const visiting = visit?.key;
  if (engine && visiting && visits[0] !== visiting) setVisits(recentVisits(visits, visiting));
  useWaitingTasks(state, workClient);
  const [readProfile] = useState(createProfileReader);
  const [codeSource, setCodeSource] = useState<SetupCodeSource | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Settings opens at this device's own row, for a chat's Mark as yours. */
  const [settingsAtMark, setSettingsAtMark] = useState(false);
  const settingsComputer = useRef<Runtime | null>(null);
  // Held here, not in Home: folding the Duo swaps Home's screen, and the sheet stays open.
  const [duplicating, setDuplicating] = useState<Bot | null>(
    destination?.name === "duplicate" ? destination.bot : null,
  );
  const copying = useRef(false);
  const [, updateSetup] = useReducer((version: number) => version + 1, 0);
  const [setupAsks] = useState(() => createSetupAsks(() => client.store.get(), send, updateSetup));
  useEffect(() => {
    // Observe a removal even if React renders only after the ID has been reused.
    setupAsks.reconcile();
    return client.store.subscribe(setupAsks.reconcile);
  }, [client, setupAsks]);
  const botDraft = useNewBotDraft(state.connection, runtime);
  const verticalBar = useVerticalBar();
  // On iPhone Duo, Settings covers the whole window and keeps the Duo's own layout.
  const settingsOnStack = shape?.hasHinge !== true;
  const settingsInline = settingsOpen && (verticalBar || shape?.hasHinge === true);
  const openSearch = () => {
    if (!split) return nav.dispatch(StackActions.push("search"));
    goneOn();
    setPaneSearching(true);
  };
  const openSettings = (atMark: boolean) => {
    setSettingsAtMark(atMark);
    if (settingsOnStack) nav.dispatch(StackActions.push("settings"));
    else {
      // Settings covers the screens without leaving them, so the field under it would keep the
      // keyboard over Settings. A push takes the field off screen, and its keyboard with it.
      Keyboard.dismiss();
      goneOn();
      setSettingsOpen(true);
    }
  };
  const [mismatch, setMismatch] = useState<ConnectionError | null>(null);
  // What this phone has read, by gateway: the gateway's unread marks need write to change.
  const { seen, onRead } = usePhoneReads(state, sample?.readsStore ?? READS_STORE, reads);
  // The bot kept on Home: the gateway's own bot, opened while the rule left it out, stays until
  // the person opens another bot, as on the desktop (F-562, `keptAfterOpening`).
  const [keptBot, setKeptBot] = useState<string | null>(null);

  const push = (route: Route & Visit) =>
    nav.dispatch(
      route.name === "home" || route.name === "all"
        ? StackActions.push(route.name)
        : StackActions.push(route.name, route as never),
    );
  const drop = (gone: (route: StackRoute) => boolean) => {
    const now = nav.getRootState();
    const routes = now?.routes.filter((route) => !gone(route as StackRoute));
    if (routes && routes.length < now!.routes.length)
      nav.resetRoot({ ...now!, routes, index: routes.length - 1 });
  };
  const goTo = (route: Route) => jump(nav, route, split, client.store.get());
  const appActions = useAppActions(() => {
    const { target, gatewayId } = client.store.get().connection;
    goTo({ name: "apps", id: null, target, gatewayId });
  });
  const openOnMachine = (computer: Runtime, route: Route) => {
    if (computer === runtime) goTo(route);
    else visitMachine(computer, route);
  };
  /** Opens a screen from the list: on the open Duo, in the chat pane in place of what it showed. */
  const open = (route: Route & Visit) => {
    if (!split) return push(route);
    if (!duo || (route.name !== "task" && route.name !== "new"))
      return jump(nav, route, split, client.store.get());
    const root = forPosture((nav.getRootState()?.routes ?? []) as StackRoute[], true)[0]!;
    nav.resetRoot({ index: 1, routes: [root, { name: route.name, params: route }] });
  };
  const navigateLeft = useCallback(
    (action: LeftPage | "back" | "home") => {
      const now = leftNav.isReady() ? leftNav.getRootState() : undefined;
      if (!now) return;
      if (action === "back" || action === "home") {
        if (now.index > 0)
          leftNav.dispatch(action === "home" ? StackActions.popToTop() : StackActions.pop());
        return;
      }
      // More stays available on the right. Choosing the same page again returns to it.
      leftNav.dispatch(
        now.routes.some((route) => route.name === action.name)
          ? StackActions.popTo(action.name, action)
          : StackActions.push(action.name, action),
      );
    },
    [leftNav],
  );
  const pushLeft = (page: LeftPage) => {
    setListHidden(false);
    setPaneSearching(false);
    navigateLeft(page);
  };
  const popLeft = () => navigateLeft("back");

  // Folding or unfolding moves the same screens to the other posture before it is drawn.
  const [posture, setPosture] = useState(split);
  const moving = useRef(false);
  // The posture the navigators last changed in: the first change in another is the app's own move.
  const arranged = useRef(split);
  // The folded screens an unfold replaced, and what the open Duo showed in their place.
  const unfolded = useRef<{ folded: StackRoute[]; open: string } | null>(null);
  if (posture !== split) {
    setPosture(split);
    moving.current = true;
  }
  useLayoutEffect(() => {
    if (!moving.current) return;
    moving.current = false;
    const before = (nav.isReady() ? nav.getRootState() : kept.current)?.routes as
      | StackRoute[]
      | undefined;
    if (!before) return;
    const leftTop = () => leftKept.current?.routes?.at(-1)?.params ?? null;
    const showing = (routes: readonly StackRoute[], left: unknown) =>
      JSON.stringify([routes.map((each) => [each.name, each.params]), left]);
    // Folding back with nothing changed while open returns to exactly the folded screens.
    const was = unfolded.current;
    unfolded.current = null;
    let routes = was && !split && was.open === showing(before, leftTop()) ? was.folded : null;
    routes ??= forPosture(before, split);
    if (duo) {
      // The list page on top stays in the list pane; with no chat open, the last one opens beside it.
      const top = [...before].reverse().find((each) => !SHEETS.includes(each.name));
      if (top?.name === "all") navigateLeft({ name: "all" });
      if (top?.name === "bot") navigateLeft(top.params as LeftPage);
      const last =
        visits[0] &&
        Object.values(client.store.get().tasksByBot)
          .flat()
          .find((row) => row.key === visits[0]);
      if (top?.name === "bot" || top?.name === "all") {
        const index = routes.indexOf(top);
        routes.splice(index, 1);
        if (top.name === "bot" && routes[index - 1]?.name !== "task")
          routes.splice(index, 0, {
            name: "task",
            params: mainRoute(client.store.get(), (top.params as StackParams["bot"]).botId),
          });
        else if (top.name === "all" && last)
          routes.splice(index, 0, {
            name: "task",
            params: conversationRoute(client.store.get(), last, "home"),
          });
      } else if (routes.length === 1 && last && top?.name !== "search")
        routes.push({
          name: "task",
          params: conversationRoute(client.store.get(), last, "home"),
        });
      const left =
        top?.name === "all" ? { name: "all" } : top?.name === "bot" ? top.params : leftTop();
      unfolded.current = { folded: before, open: showing(routes, left) };
    }
    const next = { index: routes.length - 1, routes };
    if (nav.isReady()) nav.resetRoot(next);
    else kept.current = next as PartialState<NavigationState>;
  }, [split, duo, nav, client, visits, navigateLeft]);

  // A made line's Open hands its ask here, as the desktop's shell takes it: the new bot's main
  // conversation opens on it, as `openBot` opens one.
  useEffect(
    () =>
      setSetupAskHandler((ask) => {
        const now = client.store.get();
        setupAsks.created(ask.botId, ask);
        setKeptBot((kept) => keptAfterOpening(now, kept, ask.botId));
        jump(nav, mainRoute(now, ask.botId), split, now);
      }),
    [client, setupAsks, nav, split],
  );
  const watchDrafts =
    workFirst && !settingsOpen && (duo || shown.name === "home" || shown.name === "all");
  useSyncExternalStore(watchDrafts ? drafts.subscribe : () => () => {}, () =>
    watchDrafts ? drafts.revision() : 0,
  );
  const paneGateway = JSON.stringify([state.connection.target, state.connection.gatewayId]);
  const [listGateway, setListGateway] = useState(paneGateway);
  if (listGateway !== paneGateway) {
    setListGateway(paneGateway);
    setVisits([]);
    setDuplicating(null);
    // The left stack is keyed by the gateway, so it starts again at Home.
    leftKept.current = undefined;
    setLeft([]);
    setListHidden(false);
    setPaneSearching(false);
  } else if (!split && paneSearching) {
    setPaneSearching(false);
  }

  const keptMismatchNow = keptMismatch(state, mismatch);
  if (keptMismatchNow !== mismatch) setMismatch(keptMismatchNow);
  // On the engine, once the machine couldn't be reached, the card stays until it connects.
  const [unreached, setUnreached] = useState(false);
  const engineView = engine ? engineConnectView(state, keptMismatchNow, unreached) : null;
  if (engineView === "cant-reach" && !unreached) setUnreached(true);
  if (unreached && state.connection.status === "connected") setUnreached(false);

  const leaveCode = useCallback(() => {
    setMismatch(null);
    setCodeSource(null);
  }, []);
  const selectTask = (
    target: Exclude<SearchTarget, SearchPlace> | { botId: string; key?: string },
    from?: WorkList,
  ) => {
    const latest = client.store.get();
    setPaneSearching(false);
    if ("kind" in target && target.kind === "app") return openApp(target.id);
    setKeptBot((before) => keptAfterOpening(latest, before, target.botId));
    const enter =
      !split && from === undefined && nav.getCurrentRoute()?.name !== "bot" ? goTo : open;
    enter({
      ...("key" in target && target.key !== undefined
        ? conversationRoute(latest, { botId: target.botId, key: target.key }, duo ? "home" : from)
        : mainRoute(latest, target.botId)),
      at: "kind" in target && target.kind === "message" ? target : null,
    });
  };
  const firstBot = useFirstBot(state, (botId, ask) => {
    setupAsks.created(botId, ask);
    goTo(mainRoute(client.store.get(), botId));
  });
  // A tapped notification waits for the engine's welcome and its task list (`tappedRoute`).
  const [tap, setTap] = useState<Tap | Shortcut | null>(() =>
    destination?.name === "tap" ? destination.tap : (taps?.launched() ?? null),
  );
  useEffect(() => taps?.listen(setTap), [taps]);
  const shortcuts = runtime.shortcuts;
  useEffect(() => {
    if (!shortcuts) return;
    const subscription = shortcuts.addListener("onShortcut", () => {
      const failed = () => Alert.alert("Couldn’t open this shortcut. Try again.");
      void shortcuts.take().then(async (requests) => {
        for (const request of requests) {
          const machine = machineFor(runtime.machines?.get() ?? [], request.engineId);
          try {
            if (machine) await receiveShortcut(machine, request);
          } catch {
            // The phone has already let go of the others, so each still gets its turn.
            failed();
            continue;
          }
          setAdding(false);
          setTap({
            engineId: request.engineId,
            botId: request.botId,
            write: request.text !== undefined,
          });
        }
      }, failed);
    });
    return () => subscription.remove();
  }, [runtime, shortcuts]);
  // Delete Bot stays over a tap to say how the delete went: the tap lands once it closes.
  const target = tap && machineFor(machines, tap.engineId);
  const waitingForIdentity =
    multiple &&
    !target &&
    machines.some(
      (each) => !each.engineSession?.engineId && !each.client.state.connection.gatewayId,
    );
  const receiveTap = tap && stackName !== "deleteBot" && !waitingForIdentity;
  const shortcut = receiveTap && tap && !("taskId" in tap) ? tap : null;
  const missing =
    shortcut && (!target || target.client.state.connection.error?.code === DEVICE_SESSION_ENDED);
  useEffect(() => {
    if (receiveTap && tap && target && !missing && target !== runtime) {
      setTap(null);
      visitMachine(target, { name: "tap", tap });
    }
  }, [receiveTap, tap, target, missing, runtime, visitMachine]);
  // With several computers, Home stays up instead of the connection screen. Only a try to connect
  // that failed since the tap says so: the app's own pause in the background, or a drop, is none.
  const tried = useRef<{ tap: Tap | Shortcut; last: ConnectionState; said: boolean } | null>(null);
  useEffect(() => {
    if (!receiveTap || !tap || missing || !multiple || target !== runtime) return;
    const { connection } = state;
    const { status, retryAt, error } = connection;
    const refused = status === "error" && error?.code !== DEVICE_SESSION_ENDED;
    if (tried.current?.tap !== tap) {
      tried.current = { tap, last: connection, said: false };
      if (refused || status === "reconnecting") void send({ type: "retry" }).catch(() => {});
    }
    const { last, said } = tried.current;
    tried.current.last = connection;
    const failed = refused
      ? last.error !== error
      : status === "reconnecting" && last.status !== "connected" && last.retryAt !== retryAt;
    if (said || !failed || engineView !== "cant-reach") return;
    tried.current.said = true;
    Alert.alert(`Can’t reach ${machineInside(target)}.`, "The chat will open when it reconnects.");
  }, [receiveTap, tap, missing, multiple, target, runtime, state, engineView, send]);
  const tappedTo = missing
    ? HOME
    : receiveTap && tap && (!target || target === runtime) && ready && nav.isReady()
      ? tappedRoute(tap, state)
      : null;
  /** A tap still waiting for its computer never moves a person who has gone on. */
  const goneOn = () => {
    if (stackName !== "deleteBot" && (!target || target === runtime) && !tappedTo) setTap(null);
  };
  useEffect(() => {
    if (!tappedTo) return;
    if (tappedTo.name === "home" && shortcut)
      Alert.alert("This bot is no longer available.", "Choose another bot in Shortcuts.");

    setTap(null);
    setSettingsOpen(false);
    // Only the sheet says what came of a copy on its way.
    if (!copying.current) setDuplicating(null);
    setPaneSearching(false);
    // Each tap draws its chat afresh, even when that task was open already.
    if (tappedTo.name === "task") {
      setKeptBot((before) => keptAfterOpening(client.store.get(), before, tappedTo.botId));
      const say = tap && "say" in tap ? tap.say : undefined;
      if (say) {
        // Any app can open this link. Only put the words in the field for review.
        const { key } = drafts.place(state.connection, tappedTo.key);
        void drafts.appendMessage(key, say);
      }
    }
    if (nav.isReady()) jump(nav, tappedTo, split, client.store.get());
  }, [tappedTo, tap, shortcut, drafts, state.connection, nav, client, split]);
  const threadLinks = useMemo(
    () => ({
      ...homeThreadList(state, keptBot),
      open: (link: ThreadLink) =>
        openHomeThread(client.store.get(), keptBot, link, (botId, key) =>
          selectTask({ botId, key }),
        ),
    }),
    // selectTask reads the navigator and the store when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, keptBot, client, split, duo],
  );
  const endCode = useCallback(() => {
    void setupCodes?.cancel().then(
      (stay) => stay || leaveCode(),
      () => {},
    );
  }, [setupCodes, leaveCode]);
  useEffect(() => {
    if (!codeSource) return;
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "background") endCode();
    });
    if (AppState.currentState === "background") endCode();
    return () => subscription.remove();
  }, [codeSource, endCode]);
  const { connection } = state;
  // Screens whose bot, task or machine the engine no longer lists leave the stack.
  useEffect(() => {
    if (!nav.isReady()) return;
    for (const route of nav.getRootState()?.routes ?? []) {
      const params = route.params as Route | undefined;
      if (!params) continue;
      const found = settled(params, lists);
      if (found !== params && found.name === "task")
        nav.dispatch({ ...CommonActions.setParams(found), source: route.key });
    }
    drop((route) =>
      screenGone(route, route.name === "task" || route.name === "new" ? lists : state),
    );
  });
  // Left pages whose task or bot is gone leave the left stack.
  useEffect(() => {
    const gone = (page: LeftPage) =>
      leftPageGone(page, page.name === "read" ? lists : state, visiting ?? null);
    if (left.some(gone)) navigateLeft("home");
  });

  const leftWords = useLeftWords(
    runtime,
    state,
    ["home", "none", "all"].includes(stackName) &&
      !settingsOpen &&
      !paneSearching &&
      !duplicating &&
      deletions.notices.length === 0,
  );
  const leftPlace = leftWords.place && !held.has(leftWords.place.taskKey) ? leftWords.place : null;

  const sheet = useRef({});
  useEffect(() => {
    const owner = sheet.current;
    return () => dismissSheet(owner);
  }, []);
  const arriving = useRef(destination);
  const available = (each: Runtime) => {
    const state = each.client.store.get();
    return (
      state.connection.status === "connected" && canOperate(state.connection) && makesBots(state)
    );
  };
  /** Where a new bot goes: this computer alone, else the one the person picks of those that can. */
  const chooseMachine = (
    owner: object,
    can: (each: Runtime) => boolean,
    go: (chosen: Runtime) => void,
    cancel?: () => void,
  ) => {
    if (!multiple) return go(runtime);
    const choices = machines.filter(can);
    if (!choices.length) return;
    showSheet(
      owner,
      {
        title: "Where should the new bot live?",
        options: [...choices.map(machineLabel), "Cancel"],
        cancelButtonIndex: choices.length,
        userInterfaceStyle: theme.scheme,
      },
      (index) => {
        const chosen = choices[index];
        if (!chosen) cancel?.();
        else if (runtime.machines?.get().includes(chosen) && can(chosen)) go(chosen);
      },
    );
  };
  const { pickers } = runtime;
  const [checked, setChecked] = useState<{
    file: PickedFile;
    kind: "bot" | "chat" | "unreadable";
  } | null>(null);
  const [offered, setOffered] = useState<PickedFile | null>(null);
  const file =
    engine &&
    !sample &&
    !adding &&
    !settingsOpen &&
    !duplicating &&
    !SHEETS.includes(stackName) &&
    ready
      ? openedFile
      : null;
  // One too large for a chat is refused there, unread.
  const json = file && /\.json$/i.test(file.name) && file.bytes <= MAX_FILE_BYTES;
  useEffect(() => {
    if (!file || !json) return;
    let live = true;
    void openedJson(file).then(
      (text) => {
        if (live) setChecked({ file, kind: botJson(text) ? "bot" : "chat" });
      },
      () => {
        if (live) setChecked({ file, kind: "unreadable" });
      },
    );
    return () => {
      live = false;
    };
  }, [file, json]);
  const kind = json
    ? checked?.file === file
      ? checked.kind
      : null
    : file && /\.clawtratebot$/i.test(file.name)
      ? "bot"
      : "chat";
  const takesFile = (each: Runtime) => !!each.engine && available(each);
  const computers = multiple ? machines : [runtime];
  // Connection and notification updates can replace the array without changing any choice.
  const importers =
    kind === "bot"
      ? computers
          .filter(takesFile)
          .map((each) => String(each.generation))
          .join(",")
      : "";
  const waiting =
    kind === "bot" &&
    !importers &&
    computers.find((each) => each.client.store.get().connection.status !== "connected");
  useEffect(() => {
    if (!file || !kind || !nav.isReady() || nav.getCurrentRoute()?.name === "import") return;
    const offer = () => {
      if (kind === "chat") return setOffered(file);
      const discard = () => {
        pickers.remove(file.uri);
        takeFile();
      };
      if (waiting) {
        const computer = waiting.engineSession
          ? machineInside(waiting)
          : waiting.client.store.get().connection.computer;
        return showSheet(
          file,
          {
            title: `Waiting for ${computer ?? "your computer"}…`,
            options: ["Cancel"],
            cancelButtonIndex: 0,
            userInterfaceStyle: theme.scheme,
          },
          discard,
        );
      }
      if (!importers) {
        Alert.alert(
          kind === "unreadable"
            ? "The file couldn't be read."
            : "You can't add bots on any connected computer.",
        );
        return discard();
      }
      chooseMachine(
        file,
        takesFile,
        (chosen) => {
          if (chosen === runtime) nav.navigate("import", { file });
          else visitMachine(chosen, { name: "import", file });
        },
        discard,
      );
    };
    let stop: (() => void) | undefined;
    const present = () => {
      stop = whenFileCanOpen(offer);
    };
    const timer = waiting ? setTimeout(present, 3000) : undefined;
    if (!waiting) present();
    return () => {
      clearTimeout(timer);
      stop?.();
      dismissSheet(file);
    };
    // The picker reads the current choices again at the press.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, kind, waiting, importers, multiple, ready]);
  // An ended engine session leaves the shell: nothing it holds can be reached again.
  const ended = !!engineSession && connection.error?.code === DEVICE_SESSION_ENDED;
  if (adding || ended || (!multiple && !inShell(state, keptMismatchNow))) {
    // Back from connecting another machine: to the one in use.
    const leaveAdd = () => {
      leaveCode();
      setAdding(false);
    };
    const connectScreen = () => {
      // An ended session never reconnects by itself: a new code, or forgetting the computer.
      if (ended && !codeSource) {
        const other = machines.find(
          (each) => each.client.state.connection.error?.code !== DEVICE_SESSION_ENDED,
        );
        return (
          <SessionEnded
            computer={endedMachineInside(runtime)}
            onScan={() => setCodeSource("scan")}
            onAnother={other && (() => visitMachine(other, HOME))}
          />
        );
      }
      if (engineView && !adding && !codeSource) {
        const machine = connectingMachine(connection, engineSession);
        const onAnother = setupCodes
          ? () => {
              leaveCode();
              setAdding(true);
            }
          : undefined;
        if (engineView === "versions")
          return <Protocol connection={connection} machine={machine} onAnother={onAnother} />;
        return (
          <EngineConnection
            name={machine}
            connection={connection}
            cantReach={engineView === "cant-reach"}
            onAnother={onAnother}
          />
        );
      }
      if (codeSource)
        return <SetupCodeEntry source={codeSource} onBack={leaveCode} onSwipeCancel={endCode} />;
      return (
        <Welcome
          onCode={setCodeSource}
          onBack={adding ? leaveAdd : undefined}
          onSample={!adding && !engine ? openSample : undefined}
        />
      );
    };
    const insets = setupWindowInsets(shape);
    const screen = connectScreen();
    const content =
      adding && !codeSource ? (
        <SwipeBack page="add-gateway" onBack={leaveAdd}>
          {screen}
        </SwipeBack>
      ) : (
        screen
      );
    return insets ? (
      <View style={[{ flex: 1, backgroundColor: theme.c.bg }, insets]}>{content}</View>
    ) : (
      content
    );
  }
  if (codeSource) setCodeSource(null);

  const keepsApps = connection.apps === true;
  const here = { target: connection.target, gatewayId: connection.gatewayId };
  const openResult = (target: SearchTarget) => {
    // Search beside an open file or routine: the next one takes its place, so Back is still Search.
    const found =
      (shown.name === "profile" && shown.searchFile) ||
      (shown.name === "routines" && shown.fromSearch);
    const show = (route: ProfileRoute | RoutinesRoute) =>
      found ? nav.dispatch(StackActions.replace(route.name, route)) : push(route);
    if (target.kind === "file")
      return show({
        name: "profile",
        botId: target.botId,
        page: "files",
        searchFile: target.path,
        ...here,
      });
    if (target.kind === "routine")
      return show({
        name: "routines",
        botId: target.botId,
        id: target.id,
        fromSearch: true,
        ...here,
      });
    // As its row on Home opens it, Back leads to that computer's Home.
    if (target.kind === "away") {
      const { machine, botId, key } = target;
      const there = machine.client.store.get();
      return visitMachine(
        machine,
        key ? conversationRoute(there, { botId, key }, "home") : mainRoute(there, botId),
      );
    }
    if (duo || target.kind === "app") return selectTask(target);
    if (target.kind === "bot") {
      setKeptBot(keptAfterOpening(state, keptBot, target.botId));
      return push(mainRoute(state, target.botId, "search"));
    }
    push({
      ...conversationRoute(state, target, "search"),
      at: target.kind === "message" ? target : null,
    });
  };
  const allApps: AppsRoute = { name: "apps", id: null, ...here };
  const openApp = (id: string) => open({ ...allApps, id });
  /** Over the chat, or back to the app when the chat is over it. */
  const openChatApp = (id: string) => {
    const app: AppsRoute = { ...allApps, id };
    const last = nav.getRootState()?.routes.findLast(({ name }) => name === "apps");
    if ((last?.params as AppsRoute | undefined)?.id !== id) push(app);
    else nav.dispatch(StackActions.popTo("apps", app));
  };
  const pinnedBots = () =>
    (arrangements.get(state.connection.gatewayId) ?? state.sidebar?.prefs)?.pins.flatMap(
      (id) => state.bots.find((each) => each.id === id) ?? [],
    ) ?? [];
  const appBot =
    keepsApps && !connection.onlyReads && canOperate(connection)
      ? newTaskBots(state, pinnedBots(), drafts.lastBot(state.connection.gatewayId)).preset
      : undefined;
  const newApp =
    appBot &&
    (() => {
      if (shown.name === "new" && shown.starts && !shown.key) return;
      const request: NewRoute = {
        name: "new",
        botId: appBot.id,
        key: null,
        starts: COMPOSER_WORDS.newAppStart,
      };
      if (overApps) nav.dispatch(StackActions.replace("new", request));
      else push(request);
    });
  // Where it was made, over the app, so Back returns to it as it was; that chat gone, a new one.
  const editApp = (app: AppSummary) => {
    const { botId, taskId } = app;
    const made = taskId !== null && state.tasksByBot[botId]?.some((task) => task.key === taskId);
    push(
      made
        ? { ...conversationRoute(state, { botId, key: taskId }, "message"), app: app.id }
        : { name: "new", botId, key: null, app: app.id },
    );
  };
  const openProfile = (
    botId: string,
    fromHome?: true,
    fromChat?: ProfileRoute["fromChat"],
    rules?: true,
  ) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    (fromChat ? push : open)({
      name: "profile",
      botId,
      page: "overview",
      ...(fromHome ? { fromHome } : {}),
      ...(fromChat ? { fromChat } : {}),
      ...(rules ? { rules } : {}),
      target: state.connection.target,
      gatewayId: state.connection.gatewayId,
    });
  };
  // Archived or deleted here, its chat closes for good: a Restore doesn't reopen it.
  const taskGone = (key: string) =>
    drop(
      (route) =>
        (route.name === "task" || route.name === "new") &&
        (route.params as TaskRoute | NewRoute).key === key,
    );
  const openBot = (botId: string) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    open(mainRoute(state, botId));
  };
  const newForBot = (botId: string) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    // Pressed again on its own empty chat, it stays there, so a creation under way still lands.
    const next = newTask(shown, botId);
    if (next !== shown) {
      if (!split && shown.name === "home") goTo(next);
      else open(next);
    }
  };
  const work = workFirst ? homeWork(state, seen, drafts.list(state.connection.gatewayId)) : null;
  const previous = visits
    .filter((key) => key !== visiting)
    .flatMap((key) => work?.all.find((row) => row.key === key) ?? [])
    .slice(0, 5);
  const backMenu: MenuActions | undefined = workFirst
    ? {
        menu: {
          offer: state.connection.target,
          rows: [
            { id: "home", title: "Home", symbol: "house" },
            ...previous.map((row) => ({
              id: `visit:${row.key}` as const,
              title: redactExcerpt(row.title),
              symbol: "bubble.left",
              subtitle: [
                row.task?.isMain ? null : redactExcerpt(row.bot.name),
                row.badge ?? (row.unread ? "Unread" : rowTime(row.at, now)),
                row.draft ? redactExcerpt(row.draft) : null,
              ]
                .filter(Boolean)
                .join(" · "),
            })),
          ],
        },
        choose: ({ id, offer }) => {
          if (offer !== client.store.get().connection.target) return;
          if (id === "home") {
            setPaneSearching(false);
            return nav.dispatch(StackActions.popToTop());
          }
          const other = previous.find((row) => id === `visit:${row.key}`);
          if (other) goTo(workRoute(state, other, "home"));
        },
      }
    : undefined;
  const shownTask =
    shown.name === "task" || shown.name === "new" ? routeTask(lists, shown) : undefined;
  const listBot = "botId" in shown ? state.bots.find((bot) => bot.id === shown.botId) : undefined;
  const searching = stackName === "search";
  const sections = duo && verticalBar;
  const show = panesFor(shown, split, searching, workFirst ? left : undefined);
  const inRoutines = sections && show.list === "routines";
  const inApps = duo && (show.list === "apps" || overApps);
  const ownList = inRoutines || inApps;
  const allRoutines: RoutinesRoute = { name: "routines", botId: null, id: null, ...here };
  // An engine that keeps no apps has Routines beside Bots; with apps, Routines is on Home.
  const tab = keepsApps ? allApps : allRoutines;
  const inTab = keepsApps ? inApps : inRoutines;
  const chooseSection = (to: "bots" | "tab") => {
    if (to === "tab" ? inTab : !ownList) return;
    void Haptics.selectionAsync().catch(() => {});
    setListHidden(false);
    setPaneSearching(false);
    navigateLeft("home");
    goTo(to === "tab" ? tab : HOME);
  };
  const sectionActions =
    sections && !settingsInline
      ? [
          barAction("section-bots", "person.2", "Bots", "bottom", () => chooseSection("bots"), {
            selected: !inTab,
          }),
          keepsApps
            ? barAction(
                "section-apps",
                "square.grid.2x2",
                "Apps",
                "bottom",
                () => chooseSection("tab"),
                { selected: inTab },
              )
            : barAction(
                "section-routines",
                "clock",
                "Routines",
                "bottom",
                () => chooseSection("tab"),
                { selected: inTab },
              ),
        ]
      : [];
  const beside = duo && (show.chat === "task" || shown.name === "home") && !searching;
  const statusInList = statusPane(show) === "list";
  const splitChat = split && show.chat === "task";
  const hidden =
    ((splitChat && !!shownTask && !overApps) || (sections && ownList && show.chat === show.list)) &&
    listHidden;
  // While the list owns the vertical bar, the chat pane's screens leave it alone. A routine's
  // page, or an app's, holds it for its own actions.
  const listBarActive =
    split &&
    (!beside || !left.length) &&
    !settingsOpen &&
    show.chat !== "task" &&
    stackName !== "unsent" &&
    !(ownList && show.chat === show.list) &&
    !(shown.name === "profile" && shown.page === "files");
  const profileUsesRail = verticalBar && listBarActive;
  const openBeside =
    beside && shownTask ? (other: Task) => pushLeft({ name: "read", task: other }) : undefined;
  const toggleList = (after?: () => void) => {
    if (paneSearching) {
      Keyboard.dismiss();
      setPaneSearching(false);
    }
    if (!reduceMotion) {
      LayoutAnimation.configureNext(
        { duration: 260, update: { type: LayoutAnimation.Types.easeInEaseOut } },
        after,
        after,
      );
    } else if (after) requestAnimationFrame(after);
    setListHidden(!listHidden);
  };
  const place = (pane: "list" | "chat"): ViewStyle => {
    if (layout.kind === "stack") return StyleSheet.absoluteFill;
    const { x, width } = pane === "chat" ? chatPane(layout, hidden) : layout.list;
    return {
      position: "absolute",
      top: 0,
      bottom: 0,
      left: pane === "list" && hidden ? -width : x,
      width,
    };
  };
  const listLeft = split ? layout.list.x : 0;
  const chatLeft = split ? chatPane(layout, hidden).x : 0;
  const newBot = () =>
    chooseMachine(sheet.current, available, (chosen) =>
      chosen === runtime
        ? nav.dispatch(StackActions.push("newBot"))
        : visitMachine(chosen, { name: "newBot" }),
    );
  // On this machine alone: the card is on its engine.
  const setUpBot: SetUpBot = (suggested) => {
    botDraft.suggest(suggested);
    nav.dispatch(StackActions.push("newBot"));
  };
  const addMachine = setupCodes
    ? () => {
        setAdding(true);
        setSettingsOpen(false);
      }
    : undefined;
  const showHome = (all: boolean, active: boolean) => (
    <Home
      state={state}
      firstBot={all || multiple ? undefined : firstBot}
      {...(multiple &&
        !all && {
          otherMachines: others.map((other) => (
            <RuntimeContext.Provider value={other} key={other.generation}>
              <OtherHome
                active={active && !settingsOpen}
                now={now}
                recent={appearance.recent}
                onNewBot={newBot}
                visitMachine={visitMachine}
              />
            </RuntimeContext.Provider>
          )),
        })}
      seen={seen}
      now={now}
      kept={keptBot}
      selectedKey={
        beside ? (shownTask?.key ?? (shown.name === "new" ? `new:${shown.botId}` : null)) : null
      }
      onTaskGone={taskGone}
      onOpenBeside={openBeside}
      besideChat={split}
      showStatus={statusInList}
      active={active && !settingsOpen}
      work={
        work
          ? {
              ...work,
              recent: appearance.recent ? work.recent : [],
              allTasks: all,
              open: (row) => open(workRoute(state, row, all ? "all" : "home")),
              start: (botId) => open({ name: "new", botId, key: null, from: all ? "all" : "home" }),
              toggle: () =>
                split ? pushLeft({ name: "all" }) : all ? nav.goBack() : push({ name: "all" }),
            }
          : undefined
      }
      onRoutines={
        workFirst && !all && !(sections && !keepsApps) ? () => open(allRoutines) : undefined
      }
      apps={
        keepsApps && !all
          ? { onAll: sections ? undefined : () => open(allApps), onOpen: openApp }
          : undefined
      }
      onOpenBot={openBot}
      onDuplicate={setDuplicating}
      onOpenChat={(target) => selectTask(target, "home")}
      onNewBot={newBot}
      onProfile={(botId) => openProfile(botId, true)}
      onNewTask={(botId) => newForBot(botId)}
      onSettings={() => openSettings(false)}
      onSearch={openSearch}
    />
  );
  const botTasks = (
    listed: Bot,
    { onBack, backLabel, inPane }: { onBack: () => void; backLabel: string; inPane: boolean },
  ) => (
    <BotTasks
      state={state}
      bot={listed}
      seen={seen}
      now={now}
      openKey={inPane ? (shownTask?.key ?? null) : null}
      besideChat={inPane}
      showStatus={statusInList}
      onBack={onBack}
      backLabel={backLabel}
      onOpenMain={inPane ? () => openBot(listed.id) : undefined}
      onOpenTask={(key) => selectTask({ botId: listed.id, key })}
      onProfile={() => openProfile(listed.id)}
      onRoutines={() =>
        open({
          name: "routines",
          botId: listed.id,
          id: null,
          target: state.connection.target,
          gatewayId: state.connection.gatewayId,
        })
      }
      onTaskGone={taskGone}
      onOpenBeside={openBeside}
      onNewTask={canOperate(state.connection) ? () => newForBot(listed.id) : undefined}
    />
  );
  const backTo = (below: StackRoute | undefined, bot: Bot | undefined): string | undefined => {
    switch (below?.name) {
      case "search":
        return SEARCH_SCREEN_WORDS.back;
      case "all":
        return "Back to All tasks";
      case "apps":
        return APPS_WORDS.back;
      case "home":
        return TASK_WORDS.back;
      case "profile":
        return "Back to profile";
      case "task":
      case "new":
        return bot ? `Back to ${bot.name}` : undefined;
      default:
        return undefined;
    }
  };
  const chatBackLabel = (
    route: TaskRoute | NewRoute,
    task: Task,
    below: StackRoute | undefined,
  ) => {
    if (route.from === "home") return "Back to Home";
    if (route.name === "task" && route.from === "routines") return HISTORY_BACK;
    if (below?.name === "search" || below?.name === "all" || below?.name === "apps")
      return backTo(below, undefined);
    if (!task.isMain) return undefined;
    const belowBot =
      (below?.name === "task" || below?.name === "new") &&
      state.bots.find((each) => each.id === (below.params as TaskRoute).botId);
    return below?.name === "home"
      ? TASK_WORDS.back
      : belowBot
        ? `Back to ${belowBot.name}`
        : undefined;
  };
  const chat = (
    route: (TaskRoute & Visit) | NewRoute,
    task: Task,
    bot: Bot,
    under: StackRoute | undefined,
    focused: boolean,
    goBack: () => void,
    removeApp?: () => void,
  ) => {
    const at = route.name === "task" ? route.at : undefined;
    const arrive = route.name === "task" ? route.arrive : undefined;
    return (
      <ThreadLinksContext.Provider value={threadLinks}>
        <HeldChat
          key={task.key}
          taskKey={task.key}
          held={held.get(task.key) ?? null}
          state={state}
          onBack={goBack}
          backLabel={chatBackLabel(route, task, under) ?? "Back"}
          covered={!focused}
          pane={split && !listHidden ? "detail" : undefined}
        >
          {(gone) => (
            <Chat
              state={state}
              bot={bot}
              task={task}
              gone={gone}
              syncPhase={taskSync.has(task.key) ? "dropped" : "none"}
              now={now}
              duo={shape?.hasHinge === true}
              onBack={goBack}
              backMenu={backMenu}
              places={workFirst ? places : undefined}
              resume={route.from === "home" && !("question" in route) && !("service" in route)}
              service={"service" in route ? route.service : undefined}
              question={"question" in route ? route.question : undefined}
              onRead={onRead}
              covered={!focused}
              autoFocus={
                route.name === "new" ||
                route.compose === true ||
                ("write" in route && route.write && !openedFile) ||
                ("app" in route && !!route.app)
              }
              edit={
                "app" in route && route.app && removeApp
                  ? { id: route.app, remove: removeApp }
                  : undefined
              }
              at={at?.key === task.key ? at : null}
              arrive={arrive?.key === task.key ? arrive : null}
              onOpenTask={(target: OpenTarget) => {
                if (target.key === task.key) return;
                if (target.messageId || target.compose) {
                  const { key, messageId } = target;
                  return push({
                    ...conversationRoute(client.store.get(), target, "message"),
                    ...(target.compose && { compose: true }),
                    at: messageId ? { key, messageId, said: "Showing the answer" } : null,
                  });
                }
                if (
                  (under?.name === "task" || under?.name === "new") &&
                  (under.params as TaskRoute | NewRoute).key === target.key
                )
                  return goBack();
                const next = {
                  ...conversationRoute(state, target, "message"),
                  arrive: target.runId !== null ? { key: target.key, runId: target.runId } : null,
                };
                if (route.name === "task" && route.from === "message") {
                  const base = conversationRoute(state, task);
                  const routes = stackOf(base, split, state);
                  routes[routes.length - 1] = {
                    ...nav.getCurrentRoute(),
                    name: "task",
                    params: base,
                  };
                  routes.push({ name: "task", params: next });
                  nav.resetRoot({ index: routes.length - 1, routes });
                } else push(next);
              }}
              onProfile={() => openProfile(bot.id, undefined, route)}
              onRules={() => openProfile(bot.id, undefined, route, true)}
              onNewChat={() => newForBot(bot.id)}
              onOwnMark={() => openSettings(true)}
              onSetUpBot={setUpBot}
              setupAsk={setupAsks.forTask(task, state)}
              sidebar={
                split && under?.name !== "apps"
                  ? { hidden: listHidden, toggle: toggleList }
                  : undefined
              }
              onInfo={
                duo
                  ? (opened, file, model) =>
                      pushLeft(
                        file
                          ? { name: "file", task, opened, file }
                          : { name: "info", task, opened, ...(model && { model }) },
                      )
                  : undefined
              }
              onTasks={
                split
                  ? () => pushLeft({ name: "bot", botId: bot.id })
                  : task.isMain
                    ? () => push({ name: "bot", botId: bot.id })
                    : undefined
              }
              {...withLabel(chatBackLabel(route, task, under))}
            />
          )}
        </HeldChat>
      </ThreadLinksContext.Provider>
    );
  };
  const screen = (
    render: (focused: boolean) => ReactNode,
    navigation: ScreenNavigation,
    bar = false,
  ) => (
    // A screen keeps its rail layout out of focus, so the one beneath a push or a swipe back doesn't reflow.
    <VerticalBarScope active={!settingsInline} owns={navigation.isFocused() && !listBarActive}>
      <StackBack navigation={navigation}>
        <NavBarHost navigation={navigation} shown={bar && !split}>
          <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
            {render(navigation.isFocused())}
          </View>
        </NavBarHost>
      </StackBack>
    </VerticalBarScope>
  );
  // Folded and on iPhone, pushed pages show the system's navigation bar; the open Duo's panes don't.
  // Settings over the folded Duo covers the whole stack: the vertical bar is Settings' alone.
  const stackBar = !split && !settingsInline;
  const barOptions = (props: Parameters<typeof paneOptions>[0]): NativeStackNavigationOptions => ({
    ...paneOptions(props),
    headerShown: stackBar,
  });
  // The titles the system's Back shows from the page above.
  const taskTitle = ({ route }: { route: { params: TaskRoute | NewRoute } }) => {
    const task = routeTask(lists, route.params);
    const title = task?.isMain
      ? lists.bots.find((each) => each.id === task.botId)?.name
      : task?.title;
    return { title: title === undefined ? COMPOSER_WORDS.newTask : redact(title) };
  };
  // The screen in front, for the task it visits; a sheet over it leaves it in front.
  const followShown = () => {
    const route = nav.getCurrentRoute();
    setStackName(route?.name ?? "home");
    // A different computer mounts a new navigator before Import. Keep the queue still until then.
    if (route?.name === "import" && openedFile && route.params?.file === openedFile) takeFile();
    // Sending the request or removing its tag leaves the same app under the chat.
    setOverApps(
      (route?.name === "new" || route?.name === "task") &&
        nav.getRootState()?.routes.at(-2)?.name === "apps",
    );
    // Undo waits only while the apps are in front.
    if (route && route.name !== "apps") appActions.forget();
    if (duo && route?.name === "all") {
      navigateLeft({ name: "all" });
      setShown(HOME);
    } else if (route?.name === "all") setShown({ name: "all" });
    else if (route?.name === "home" || route?.name === "search" || route?.name === "none")
      setShown(HOME);
    else if (route && ["bot", "task", "new", "profile", "routines", "apps"].includes(route.name))
      setShown(route.params as Route);
  };
  // From the list, a chat takes the chat pane's place at once, as a list's selection does.
  const paneOptions = ({
    navigation,
    route,
  }: {
    navigation: ScreenNavigation;
    route: { key: string };
  }): NativeStackNavigationOptions =>
    split && navigation.getState().routes[1]?.key === route.key ? INSTANT : {};
  const home = showHome(false, show.list === "home" && !paneSearching && !searching);
  const grouped = (
    <ConversationList
      key={paneGateway}
      state={state}
      seen={seen}
      now={now}
      kept={keptBot}
      selectedKey={shownTask?.key ?? null}
      onOpen={selectTask}
      onBack={workFirst ? popLeft : undefined}
      onSearch={openSearch}
      onNew={
        canOperate(state.connection) && state.bots.length
          ? () => newForBot(listBot?.id ?? state.bots[0]!.id)
          : undefined
      }
      onNewTask={newForBot}
      onProfile={(botId) => openProfile(botId)}
      onTaskGone={taskGone}
      onOpenBeside={openBeside}
    />
  );
  const navigationTheme = {
    ...(theme.scheme === "dark" ? DarkTheme : DefaultTheme),
    colors: {
      ...(theme.scheme === "dark" ? DarkTheme : DefaultTheme).colors,
      background: theme.c.bg,
      card: theme.c.bg,
      text: theme.c.text,
      border: theme.c.border,
      primary: theme.c.accent,
    },
  };
  const recentlyDeleted = () =>
    nav.dispatch(
      StackActions.push("appHistory", { page: APPS_WORDS.recentlyDeleted, appId: null }),
    );
  const listContent = inApps ? (
    <Apps
      state={state}
      now={now}
      pane="list"
      openId={shown.name === "apps" ? shown.id : null}
      actions={appActions}
      onDeleted={recentlyDeleted}
      onBack={() => chooseSection("bots")}
      onOpen={(id) => {
        setListHidden(false);
        if (overApps) return openChatApp(id);
        if (shown.name !== "apps" || shown.id === null) push({ ...allApps, id });
        else if (shown.id !== id) nav.dispatch(StackActions.replace("apps", { ...allApps, id }));
      }}
      onNew={newApp}
    />
  ) : inRoutines ? (
    <Routines
      onDeleted={deletions.show}
      onDeleteFailed={deletions.failed}
      state={state}
      bot={null}
      id={null}
      pane="list"
      now={now}
      onBack={() => chooseSection("bots")}
      {...(keepsApps && { listBackLabel: TASK_WORDS.back })}
      onRoutine={(id) => {
        setListHidden(false);
        if (shown.name === "routines" && shown.id !== null)
          nav.dispatch(StackActions.replace("routines", { ...allRoutines, id }));
        else push({ ...allRoutines, id });
      }}
      onTask={(task, runId) =>
        push({
          name: "task",
          ...task,
          from: "routines",
          routine: allRoutines,
          arrive: runId ? { key: task.key, runId } : null,
        })
      }
    />
  ) : (
    <VerticalBarScope active={listBarActive && !settingsInline}>
      <BackLayer shown={!paneSearching && !searching}>
        <ThreadLinksContext.Provider value={threadLinks}>
          {beside
            ? home
            : show.chat !== "task" && show.list === "bot" && listBot
              ? botTasks(listBot, {
                  onBack: () => nav.goBack(),
                  backLabel: "Back",
                  inPane: true,
                })
              : splitChat
                ? grouped
                : home}
        </ThreadLinksContext.Provider>
      </BackLayer>
      {paneSearching && (
        <Search
          besideChat
          state={state}
          seen={seen}
          kept={keptBot}
          now={now}
          covered={false}
          others={others}
          onCancel={() => setPaneSearching(false)}
          onOpen={openResult}
        />
      )}
    </VerticalBarScope>
  );
  // Left pages stay on their stack under what the list pane shows in their place.
  const leftCovered = left.length > 0 && (!beside || paneSearching || searching);
  const leftFront = beside && !settingsInline && !hidden && !paneSearching && !searching;
  const leftPage = (navigation: LeftNavigation, render: (front: boolean) => ReactNode) => (
    <VerticalBarScope active={false}>
      <StackBack navigation={navigation}>
        <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
          {render(leftFront && navigation.isFocused())}
        </View>
      </StackBack>
    </VerticalBarScope>
  );
  const leftInfo = (page: LeftParams["info"] | LeftParams["file"]) => {
    const listed = leftBot(page, state);
    const selected = leftTask(page, state);
    return (
      selected &&
      listed && (
        <TaskInfo
          // Change model on a page already open opens it again at its Model page.
          key={JSON.stringify([
            page.task.key,
            page.name === "file" && page.file.artifactId,
            page.name === "info" && page.model,
          ])}
          attachment={page.name === "file" ? page.file : undefined}
          model={page.name === "info" ? page.model : undefined}
          opened={page.opened}
          state={state}
          bot={listed}
          task={selected.isMain ? { ...selected, title: listed.name } : selected}
          transcript={state.transcripts[page.task.key]}
          left={listLeft}
          besideChat
          ownScreen
          onClose={popLeft}
          onPreviewChat={undefined}
        />
      )
    );
  };
  // Folded, the left stack stays mounted out of sight, so unfolding brings its pages back in order.
  const listPane = (
    <>
      <View
        key={`left:${paneGateway}`}
        style={[place("list"), !split && { opacity: 0 }]}
        pointerEvents={split && !settingsInline && !hidden ? "auto" : "none"}
        accessibilityElementsHidden={!split || settingsInline || hidden}
        importantForAccessibility={
          split && !settingsInline && !hidden ? "auto" : "no-hide-descendants"
        }
      >
        <NavigationContainer
          ref={leftNav}
          theme={navigationTheme}
          {...(leftKept.current ? { initialState: leftKept.current } : {})}
          onStateChange={(next) => {
            if (arranged.current === split && opensPage(leftKept.current, next)) goneOn();
            leftKept.current = next;
            setLeft((next?.routes.slice(1).map((route) => route.params) ?? []) as LeftPage[]);
          }}
        >
          <LeftStack.Navigator id="left" screenOptions={NO_HEADER}>
            <LeftStack.Screen name="list">
              {() => (split && !leftCovered ? listContent : null)}
            </LeftStack.Screen>
            <LeftStack.Screen name="all">
              {({ navigation }) => leftPage(navigation, () => grouped)}
            </LeftStack.Screen>
            <LeftStack.Screen name="bot">
              {({ navigation, route }) =>
                leftPage(navigation, () => {
                  const listed = leftBot(route.params, state);
                  return (
                    listed && botTasks(listed, { onBack: popLeft, backLabel: "Back", inPane: true })
                  );
                })
              }
            </LeftStack.Screen>
            <LeftStack.Screen name="read">
              {({ navigation, route }) =>
                leftPage(navigation, (front) => {
                  const listed = leftBot(route.params, lists);
                  const selected = leftTask(route.params, lists);
                  return (
                    selected &&
                    listed && (
                      <HeldChat
                        key={selected.key}
                        taskKey={selected.key}
                        held={held.get(selected.key) ?? null}
                        state={state}
                        onBack={popLeft}
                        backLabel="Back"
                        covered={!front}
                        pane="list"
                      >
                        {(gone) => (
                          <Chat
                            state={state}
                            bot={listed}
                            task={selected}
                            gone={gone}
                            now={now}
                            onRead={onRead}
                            onBack={popLeft}
                            backLabel="Back"
                            covered={!front}
                            onNewChat={() => newForBot(listed.id)}
                            onOwnMark={() => openSettings(true)}
                            onSetUpBot={setUpBot}
                          />
                        )}
                      </HeldChat>
                    )
                  );
                })
              }
            </LeftStack.Screen>
            <LeftStack.Screen name="info">
              {({ navigation, route }) => leftPage(navigation, () => leftInfo(route.params))}
            </LeftStack.Screen>
            <LeftStack.Screen name="file">
              {({ navigation, route }) => leftPage(navigation, () => leftInfo(route.params))}
            </LeftStack.Screen>
          </LeftStack.Navigator>
        </NavigationContainer>
      </View>
      {split && leftCovered && (
        <View
          key="list"
          style={place("list")}
          pointerEvents={settingsInline || hidden ? "none" : "auto"}
          accessibilityElementsHidden={settingsInline || hidden}
        >
          {listContent}
        </View>
      )}
    </>
  );
  const chatStyle: ViewStyle = {
    ...place("chat"),
    overflow: "hidden",
    ...(split && !layout.atFold && !hidden
      ? { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.c.border }
      : {}),
  };
  const screens = (
    <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
      {ownList && !settingsInline && show.chat === "none" && <VerticalBar actions={[]} />}
      {listPane}
      {/* The navigator keeps its place in either posture, so its screens stay mounted. */}
      {split && stackName === "search" && (
        <View style={chatStyle}>
          <NoChat />
        </View>
      )}
      <View style={split ? (stackName === "search" ? place("list") : chatStyle) : FILL}>
        <NavigationContainer
          ref={nav}
          theme={navigationTheme}
          {...(kept.current ? { initialState: kept.current } : {})}
          onReady={() => {
            becameReady();
            arranged.current = split;
            kept.current = nav.getRootState();
            const to = arriving.current;
            arriving.current = undefined;
            if (to?.name === "newBot") nav.dispatch(StackActions.push("newBot"));
            else if (to?.name === "import") nav.navigate("import", { file: to.file });
            else if (to && to.name !== "duplicate" && to.name !== "tap") goTo(to);
            followShown();
          }}
          onStateChange={(next) => {
            const moved = arranged.current !== split;
            arranged.current = split;
            if (!moved && opensPage(kept.current, next)) goneOn();
            kept.current = next;
            followShown();
          }}
        >
          <Stack.Navigator screenOptions={NO_HEADER} initialRouteName={split ? "none" : "home"}>
            <Stack.Screen name="home" options={{ title: "Home", headerShown: stackBar }}>
              {({ navigation }) => screen((focused) => showHome(false, focused), navigation, true)}
            </Stack.Screen>
            <Stack.Screen name="none">
              {({ navigation }) => screen(() => <NoChat />, navigation)}
            </Stack.Screen>
            <Stack.Screen name="all" options={{ title: "All tasks", headerShown: stackBar }}>
              {({ navigation }) =>
                screen(
                  (focused) => (split ? <NoChat /> : showHome(true, focused)),
                  navigation,
                  true,
                )
              }
            </Stack.Screen>
            <Stack.Screen
              name="search"
              options={{ title: SEARCH_SCREEN_WORDS.search, headerShown: stackBar }}
            >
              {({ navigation }) =>
                screen(
                  (focused) => (
                    <Search
                      state={state}
                      seen={seen}
                      kept={keptBot}
                      now={now}
                      besideChat={split}
                      covered={!focused}
                      others={others}
                      onCancel={() => navigation.goBack()}
                      onOpen={openResult}
                    />
                  ),
                  navigation,
                  true,
                )
              }
            </Stack.Screen>
            <Stack.Screen name="bot" options={{ headerShown: stackBar }}>
              {({ navigation, route }) => {
                const listed = state.bots.find((each) => each.id === route.params.botId);
                return screen(
                  () =>
                    split ? (
                      <NoChat />
                    ) : (
                      listed &&
                      botTasks(listed, {
                        onBack: () => navigation.goBack(),
                        backLabel:
                          backTo(below(navigation.getState().routes, route.key), listed) ??
                          TASK_WORDS.back,
                        inPane: false,
                      })
                    ),
                  navigation,
                  true,
                );
              }}
            </Stack.Screen>
            <Stack.Screen
              name="task"
              options={(props) => ({
                ...paneOptions(props),
                ...taskTitle(props),
                headerShown: stackBar && !!routeTask(lists, props.route.params),
              })}
            >
              {({ navigation, route }) => {
                const bot = lists.bots.find((each) => each.id === route.params.botId);
                const task = routeTask(lists, route.params);
                return screen(
                  (focused) =>
                    bot &&
                    (task ? (
                      chat(
                        route.params,
                        task,
                        bot,
                        below(navigation.getState().routes, route.key),
                        focused,
                        () => navigation.goBack(),
                        () => navigation.setParams({ app: undefined }),
                      )
                    ) : split ? (
                      <NoChat />
                    ) : route.params.from === "home" || route.params.from === "all" ? (
                      showHome(route.params.from === "all", focused)
                    ) : (
                      botTasks(bot, {
                        onBack: () => navigation.goBack(),
                        backLabel: TASK_WORDS.back,
                        inPane: false,
                      })
                    )),
                  navigation,
                  !!task,
                );
              }}
            </Stack.Screen>
            <Stack.Screen
              name="new"
              options={(props) => ({
                ...paneOptions(props),
                ...taskTitle(props),
                headerShown: stackBar,
              })}
            >
              {({ navigation, route }) => {
                const params = route.params;
                const under = below(navigation.getState().routes, route.key);
                const bot = lists.bots.find((each) => each.id === params.botId);
                const task = routeTask(lists, params);
                const goBack = () => navigation.goBack();
                return screen(
                  (focused) =>
                    bot &&
                    (task ? (
                      chat(params, task, bot, under, focused, goBack)
                    ) : (
                      <ThreadLinksContext.Provider value={threadLinks}>
                        <NewTask
                          key={workFirst ? "new" : bot.id}
                          backMenu={backMenu}
                          backLabel={
                            under?.name === "apps"
                              ? APPS_WORDS.back
                              : params.from === "home"
                                ? "Back to Home"
                                : params.from === "all"
                                  ? "Back to All tasks"
                                  : undefined
                          }
                          choices={
                            workFirst && !params.app && !(params.starts && state.bots.length === 1)
                              ? newTaskBots(state, pinnedBots(), null).bots
                              : undefined
                          }
                          starts={params.starts}
                          edit={
                            params.app
                              ? {
                                  id: params.app,
                                  remove: () => navigation.setParams({ app: undefined }),
                                }
                              : undefined
                          }
                          onSwitch={(botId) => navigation.setParams({ botId })}
                          onOwnMark={() => openSettings(true)}
                          state={state}
                          bot={bot}
                          onBack={goBack}
                          // A creation that ends after the person left this screen or switched its
                          // bot, even back again, opens nothing.
                          onCreated={(key) => {
                            const now = nav.getRootState()?.routes.find((r) => r.key === route.key);
                            if (now?.params === params)
                              navigation.setParams({ key, app: undefined });
                          }}
                        />
                      </ThreadLinksContext.Provider>
                    )),
                  navigation,
                  true,
                );
              }}
            </Stack.Screen>
            <Stack.Screen name="unsent" options={barOptions}>
              {({ navigation, route }) =>
                screen(
                  (focused) => (
                    <DeletedChat
                      place={route.params}
                      state={state}
                      onBack={() => navigation.goBack()}
                      backLabel="Back"
                      covered={!focused}
                      pane={split && !hidden ? "detail" : undefined}
                    />
                  ),
                  navigation,
                  true,
                )
              }
            </Stack.Screen>
            <Stack.Screen name="profile" options={barOptions}>
              {({ navigation, route }) => {
                const profile = route.params;
                const profileBot = state.bots.find((each) => each.id === profile.botId);
                const goBack = () => navigation.goBack();
                return screen(
                  (focused) =>
                    profileBot &&
                    (profile.page === "usage" ? (
                      <ProfileUsage
                        stamp={profile}
                        bot={profileBot}
                        state={state}
                        now={now}
                        left={chatLeft}
                        rail={profileUsesRail}
                        onBack={goBack}
                      />
                    ) : profile.page === "files" ? (
                      <TaskInfo
                        bot={profileBot}
                        state={state}
                        opened={profile}
                        searchFile={profile.searchFile}
                        transcript={undefined}
                        left={chatLeft}
                        ownScreen
                        onClose={goBack}
                        onPreviewChat={undefined}
                      />
                    ) : (
                      <BotProfile
                        bot={profileBot}
                        state={state}
                        stamp={profile}
                        {...(profile.rules ? { opensOn: "rules" as const } : {})}
                        left={chatLeft}
                        rail={profileUsesRail}
                        reader={readProfile}
                        visible={focused && !settingsOpen}
                        {...withLabel(
                          {
                            task: "Back to chat",
                            new: "Back to chat",
                            home: TASK_WORDS.back,
                          }[below(navigation.getState().routes, route.key)?.name as string],
                        )}
                        onBack={goBack}
                        onRoutines={() =>
                          push({
                            name: "routines",
                            botId: profile.botId,
                            target: profile.target,
                            gatewayId: profile.gatewayId,
                            id: null,
                            profile,
                          })
                        }
                        onChat={({ botId, key, messageId, said }) => {
                          if (!navigation.isFocused()) return;
                          push({
                            ...conversationRoute(client.store.get(), { botId, key }),
                            at: messageId === null ? null : { key, messageId, said },
                          });
                        }}
                        onUsage={() => push({ ...profile, page: "usage" })}
                        onFiles={() => push({ ...profile, page: "files" })}
                        onDelete={(name) =>
                          nav.dispatch(
                            StackActions.push("deleteBot", {
                              bot: profileBot,
                              name,
                              open: profile.fromChat?.key ?? null,
                            }),
                          )
                        }
                        tasks={{
                          seen,
                          now,
                          onOpen: (key) => selectTask({ botId: profile.botId, key }),
                          onNew: canOperate(state.connection)
                            ? () => newForBot(profile.botId)
                            : undefined,
                          onAll: () =>
                            split
                              ? open({ name: "bot", botId: profile.botId })
                              : push({ name: "bot", botId: profile.botId }),
                        }}
                      />
                    )),
                  navigation,
                  true,
                );
              }}
            </Stack.Screen>
            <Stack.Screen name="routines" options={barOptions}>
              {({ navigation, route }) => {
                const place = route.params;
                const routineBot =
                  place.botId === null ? null : state.bots.find((each) => each.id === place.botId);
                return screen(
                  (focused) =>
                    sections && place.botId === null && place.id === null ? (
                      <EmptyPane testID="no-routine" body="Pick a routine" />
                    ) : (
                      routineBot !== undefined && (
                        <Routines
                          onDeleted={deletions.show}
                          onDeleteFailed={deletions.failed}
                          pane={sections && place.botId === null ? "detail" : undefined}
                          state={state}
                          // Search uses the all-bots list, even when a bot's own list would read more.
                          bot={place.fromSearch ? null : routineBot}
                          id={place.id}
                          now={now}
                          onBack={() => navigation.goBack()}
                          {...(place.fromSearch
                            ? { listBackLabel: SEARCH_SCREEN_WORDS.back }
                            : place.profile && place.id === null
                              ? { listBackLabel: "Back to profile" }
                              : {})}
                          covered={!focused}
                          {...(inRoutines && place.botId === null
                            ? { barActions: [barListToggle({ hidden, toggle: toggleList })] }
                            : {})}
                          onRoutine={(id, botId) =>
                            push({ ...place, id, ...(botId ? { botId } : {}) })
                          }
                          onTask={(task, runId) =>
                            push({
                              name: "task",
                              botId: task.botId,
                              key: task.key,
                              from: "routines",
                              routine: place,
                              arrive: runId ? { key: task.key, runId } : null,
                            })
                          }
                        />
                      )
                    ),
                  navigation,
                  true,
                );
              }}
            </Stack.Screen>
            <Stack.Screen
              name="apps"
              options={(props) => ({ ...barOptions(props), ...(split && INSTANT) })}
            >
              {({ navigation, route }) => {
                const app = state.apps?.find((each) => each.id === route.params.id);
                const overList = below(navigation.getState().routes, route.key)?.name === "apps";
                return screen(
                  (focused) =>
                    app ? (
                      <AppPage
                        state={state}
                        app={app}
                        pane={duo ? "detail" : undefined}
                        actions={appActions}
                        covered={!focused}
                        onBack={
                          inApps && (overList || !sections) ? undefined : () => navigation.goBack()
                        }
                        backLabel={overList ? APPS_WORDS.back : "Back"}
                        barActions={
                          inApps ? [barListToggle({ hidden, toggle: toggleList })] : undefined
                        }
                        onEdit={() => editApp(app)}
                        onHistory={(page, previewing) =>
                          nav.dispatch(
                            StackActions.push("appHistory", { page, appId: app.id, previewing }),
                          )
                        }
                        onAccess={() =>
                          nav.dispatch(StackActions.push("appAccess", { appId: app.id }))
                        }
                      />
                    ) : duo ? (
                      <EmptyPane
                        testID="no-app"
                        body={keptApps(state).length > 0 ? APPS_WORDS.pick : APPS_WORDS.none}
                      />
                    ) : (
                      <Apps
                        state={state}
                        now={now}
                        actions={appActions}
                        covered={!focused}
                        onBack={() => navigation.goBack()}
                        onOpen={openApp}
                        onDeleted={recentlyDeleted}
                        onNew={newApp}
                      />
                    ),
                  navigation,
                  true,
                );
              }}
            </Stack.Screen>
            <Stack.Screen name="appHistory" options={FORM_SHEET}>
              {({ navigation, route }) =>
                screen(
                  () => (
                    <AppHistory
                      state={state}
                      {...route.params}
                      onClose={() => navigation.goBack()}
                    />
                  ),
                  navigation,
                )
              }
            </Stack.Screen>
            <Stack.Screen name="appAccess" options={FORM_SHEET}>
              {({ navigation, route }) =>
                screen(() => {
                  const app = state.apps?.find((each) => each.id === route.params.appId);
                  return (
                    app && <AppAccess state={state} app={app} onClose={() => navigation.goBack()} />
                  );
                }, navigation)
              }
            </Stack.Screen>
            <Stack.Screen
              name="settings"
              options={FORM_SHEET}
              // Swiped down, the sheet goes without its `close`, and an update's end it showed is
              // seen all the same. Taken away by anything else, it is not.
              listeners={({ route }) => ({
                beforeRemove: ({ data: { action } }) => {
                  const computer = settingsComputer.current ?? runtime;
                  if (
                    action.type === "POP" &&
                    action.source === route.key &&
                    updateEnded(computer.client.store.get().engineUpdate)
                  )
                    void computer.send({ type: "dismissEngineUpdate" }).catch(() => {});
                },
              })}
            >
              {({ navigation }) =>
                screen(
                  () => (
                    <Settings
                      onStack
                      atOwnMark={settingsAtMark}
                      stackComputer={settingsComputer}
                      onAddMachine={addMachine}
                      appearance={appearance}
                      state={state}
                      now={now}
                      visible
                      layout={panes(shape)}
                      onClose={() => navigation.goBack()}
                      onOpen={openOnMachine}
                    />
                  ),
                  navigation,
                )
              }
            </Stack.Screen>
            <Stack.Screen
              name="newBot"
              options={FULL_SCREEN}
              listeners={{ beforeRemove: botDraft.leave }}
            >
              {({ navigation }) =>
                screen(
                  () => (
                    <NewBotSheet
                      onStack
                      state={state}
                      draftState={botDraft}
                      onClose={() => navigation.goBack()}
                      {...(engine &&
                        !sample && {
                          onImport: () => navigation.dispatch(StackActions.replace("import")),
                        })}
                      onCreated={(botId, ask) => {
                        setupAsks.created(botId, ask);
                        setKeptBot(keptAfterOpening(state, keptBot, botId));
                        goTo(mainRoute(state, botId));
                      }}
                    />
                  ),
                  navigation,
                )
              }
            </Stack.Screen>
            <Stack.Screen name="import" options={FORM_SHEET}>
              {({ navigation, route }) =>
                screen(
                  () => (
                    <ImportSheet
                      key={route.params?.file?.uri}
                      onStack
                      state={state}
                      {...(route.params?.file && { opened: route.params.file })}
                      onClose={(open) =>
                        open === null ? navigation.goBack() : goTo(mainRoute(state, open))
                      }
                    />
                  ),
                  navigation,
                )
              }
            </Stack.Screen>
            {/* Its own screen, not the profile's: the bot leaves the list at `bot.remove`, before its
              folder's purge answers, and the sheet has to stay to say how that went. */}
            <Stack.Screen name="deleteBot" options={FORM_SHEET}>
              {({ navigation, route }) =>
                screen(
                  () => (
                    <DeleteBotSheet
                      key={route.params.bot.id}
                      bot={route.params.bot}
                      name={route.params.name}
                      state={state}
                      onClose={() => navigation.goBack()}
                      onStack={{
                        deleted: (stamp) => {
                          const { bot, name, open } = route.params;
                          navigation.goBack();
                          deletions.show({ sheet: route.key, botId: bot.id, name, open, stamp });
                        },
                        short: () =>
                          navigation.setOptions({ sheetAllowedDetents: "fitToContents" }),
                      }}
                    />
                  ),
                  navigation,
                )
              }
            </Stack.Screen>
          </Stack.Navigator>
        </NavigationContainer>
        {leftPlace && (
          <LeftWordsNotice
            key={leftPlace.taskKey}
            onShow={() => {
              nav.dispatch(StackActions.push("unsent", leftPlace));
              leftWords.dismiss();
            }}
            onDismiss={leftWords.dismiss}
          />
        )}
        {workClient &&
          deletions.notices.map((notice, index) => (
            <DeleteNotice
              key={
                "change" in notice.deleted
                  ? notice.deleted.change
                  : "sheet" in notice.deleted
                    ? notice.deleted.sheet
                    : notice.deleted.failureId
              }
              {...notice}
              onResult={deletions.result}
              work={workClient}
              screen={searching || paneSearching ? "search" : routeShown}
              covered={index > 0 || SHEETS.includes(stackName) || settingsOpen || !!duplicating}
              onOpen={selectTask}
              onDismiss={() => deletions.dismiss(notice.deleted)}
            />
          ))}
      </View>
      {/* Home's gear opens it, and a chat's Mark as yours wherever the chat is. */}
      {!settingsOnStack && (show.list === "home" || settingsOpen) && (
        <Settings
          onAddMachine={addMachine}
          appearance={appearance}
          state={state}
          now={now}
          visible={settingsOpen}
          atOwnMark={settingsAtMark}
          layout={layout}
          fullScreen={shape?.hasHinge === true}
          onClose={() => setSettingsOpen(false)}
          onOpen={openOnMachine}
        />
      )}
      {file && offered === file && (
        <FileBotSheet
          file={file}
          machines={computers}
          onClose={takeFile}
          onOpen={(machine, route) => {
            setSettingsOpen(false);
            setPaneSearching(false);
            openOnMachine(machine, route);
          }}
        />
      )}
      {duplicating && (
        <DuplicateSheet
          state={state}
          bot={duplicating}
          onClose={(copy) => {
            setDuplicating(null);
            if (copy !== null) openBot(copy);
          }}
          onMaking={(making) => {
            copying.current = making;
          }}
        />
      )}
    </View>
  );
  return (
    <TaskVisit.Provider value={engine ? visit : null}>
      <OpenAppContext.Provider value={openChatApp}>
        <BarSections.Provider value={sectionActions}>
          <AppPages apps={state.apps}>{screens}</AppPages>
        </BarSections.Provider>
      </OpenAppContext.Provider>
    </TaskVisit.Provider>
  );
}

type ScreenNavigation = NativeStackNavigationProp<StackParams>;
type LeftNavigation = NativeStackNavigationProp<LeftParams>;

/** A page inside the screen that swipes back on its own holds the system's swipe off meanwhile. */
function StackBack({
  navigation,
  children,
}: {
  navigation: Pick<ScreenNavigation | LeftNavigation, "setOptions">;
  children: ReactNode;
}) {
  const holds = useRef(0);
  const hold = useCallback(() => {
    if (holds.current++ === 0) navigation.setOptions({ gestureEnabled: false });
    return () => {
      if (--holds.current === 0) navigation.setOptions({ gestureEnabled: true });
    };
  }, [navigation]);
  return <HoldStackBack.Provider value={hold}>{children}</HoldStackBack.Provider>;
}

/** Lends a pushed page its screen's navigation bar, and the bar's Back while a page inside it is open. */
function NavBarHost({
  navigation,
  shown,
  children,
}: {
  navigation: Pick<ScreenNavigation, "setOptions" | "addListener">;
  shown: boolean;
  children: ReactNode;
}) {
  const [inner, setInner] = useState<{ back: () => void } | null>(null);
  usePreventRemove(shown && inner !== null, () => inner?.back());
  const bar = useMemo(
    () =>
      shown
        ? {
            setOptions: (options: NativeStackNavigationOptions) => navigation.setOptions(options),
            holdBack: (back: (() => void) | null) => setInner(back && { back }),
            onShown: (run: () => void) => navigation.addListener("transitionEnd", run),
          }
        : null,
    [navigation, shown],
  );
  return <NavBarScreen.Provider value={bar}>{children}</NavBarScreen.Provider>;
}

/** A back label, or none: the screen then says its own. */
function withLabel(backLabel: string | undefined) {
  return backLabel === undefined ? {} : { backLabel };
}

function OtherHome({
  now,
  active,
  recent,
  onNewBot,
  visitMachine,
}: {
  now: number;
  active: boolean;
  recent: boolean;
  onNewBot: () => void;
  visitMachine: VisitMachine;
}) {
  const machine = useRuntime();
  const state = useClawtrateState();
  useWaitingTasks(state, machine.work);
  const { drafts } = machine;
  const { target, gatewayId } = state.connection;
  useSyncExternalStore(drafts.subscribe, drafts.revision);
  const seen = readsOn(loadReads(READS_STORE), gatewayId);
  const work = homeWork(state, seen, drafts.list(gatewayId));
  const open = (route: Destination) => visitMachine(machine, route);
  const start = (botId: string) => open({ name: "new", botId, key: null, from: "home" });
  return (
    <Home
      embedded
      onSessionEnded={
        state.connection.error?.code === DEVICE_SESSION_ENDED ? () => open(HOME) : undefined
      }
      state={state}
      seen={seen}
      now={now}
      active={active}
      kept={null}
      work={{
        ...work,
        recent: recent ? work.recent : [],
        allTasks: false,
        open: (row) => open(workRoute(state, row, "home")),
        start,
        toggle: () => open({ name: "all" }),
      }}
      onOpenBot={(id) => open(mainRoute(state, id))}
      onOpenChat={(task) => open(conversationRoute(state, task, "home"))}
      onDuplicate={(bot) => open({ name: "duplicate", bot })}
      onProfile={(botId) =>
        open({ name: "profile", page: "overview", botId, fromHome: true, target, gatewayId })
      }
      onNewTask={start}
      onNewBot={onNewBot}
      onRoutines={() => open({ name: "routines", botId: null, id: null, target, gatewayId })}
      apps={
        state.connection.apps
          ? {
              onAll: () => open({ name: "apps", id: null, target, gatewayId }),
              onOpen: (id) => open({ name: "apps", id, target, gatewayId }),
            }
          : undefined
      }
      onSettings={() => open(HOME)}
      onSearch={() => open(HOME)}
    />
  );
}

const ROOT: ViewStyle = { flex: 1 };

export function App() {
  // A sheet takes its motion as it appears: Reduce Motion is known by then.
  useEffect(keepSheetMotion, []);
  const base = useSyncExternalStore(shownRuntime.subscribe, shownRuntime.get);
  const machines = useMachines(base);
  useEffect(() => base.shortcuts && followShortcuts(base.shortcuts, machines), [base, machines]);
  const [selected, setSelected] = useState<{
    base: Runtime;
    machine: Runtime;
    destination: Destination;
  } | null>(null);
  const current =
    selected && selected.base.generation >= base.generation && machines.includes(selected.machine)
      ? selected
      : null;
  if (selected && !current) setSelected(null);
  const runtime = current?.machine ?? base;
  const visitMachine = useCallback<VisitMachine>(
    (machine, destination) => {
      if (base.machines?.get().includes(machine)) setSelected({ base, machine, destination });
    },
    [base],
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "background" || status === "active")
        for (const each of base.machines?.get() ?? [base]) each.away?.(status === "background");
    });
    return () => subscription.remove();
  }, [base]);
  // An approval answered from its notification, on the machine it names; the app stays closed.
  useEffect(() => {
    const answers = base.answers;
    if (!answers) return;
    const take = (notice: NoticeAnswer) => {
      const all = base.machines?.get() ?? [base];
      const machine = machineFor(all, notice.engineId) ?? (all.length === 1 ? all[0] : undefined);
      void machine
        ?.answer?.(notice)
        .then(async (words) => {
          // Woken for the answer alone: the socket goes again, so the engine notifies the phone.
          if (AppState.currentState !== "active") machine.away?.(true);
          if (words !== null && (!machine.push || (await machine.push.allowsApprovalNote(notice))))
            await answers.couldNot(notice, words);
        })
        .catch(() => {});
    };
    const launched = answers.launched();
    if (launched) take(launched);
    return answers.listen(take);
  }, [base]);
  // Kept over every computer's screens: one paired after the file was opened still takes it.
  const [files, setFiles] = useState<PickedFile[]>([]);
  const paired = machines.length > 0;
  const wasPaired = useRef(paired);
  useEffect(() => {
    if (wasPaired.current && !paired) setFiles([]);
    wasPaired.current = paired;
  }, [paired]);
  // A different computer may have saved a delivery just before iOS ended the app.
  const restored = useSyncExternalStore(
    (listener) => {
      const stops = files.length
        ? machines
            .filter(({ drafts }) => !drafts.loaded())
            .map(({ drafts }) => drafts.subscribe(listener))
        : [];
      return () => stops.forEach((stop) => stop());
    },
    () => !files.length || machines.every(({ drafts }) => drafts.loaded()),
  );
  // Drafts that can't be read must not hold the file back for good.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (restored) return;
    const timer = setTimeout(() => setWaited(true), 3_000);
    return () => clearTimeout(timer);
  }, [restored]);
  const settled = restored || waited;
  const held = useMemo(
    () =>
      settled
        ? files.filter(
            ({ opened }) => opened && machines.some(({ drafts }) => drafts.storedFile(opened)),
          )
        : [],
    [settled, files, machines],
  );
  const openedFile = settled && !held.length ? (files[0] ?? null) : null;
  useEffect(() => {
    if (!held.length) return;
    for (const file of held) base.pickers.remove(file.uri);
    setFiles((before) => before.filter((each) => !held.includes(each)));
  }, [held, base]);
  useEffect(
    () =>
      base.opened?.((file) =>
        setFiles((before) =>
          before.some((each) => each.uri === file.uri) ? before : [...before, file],
        ),
      ),
    [base],
  );
  const takeFile = useCallback(
    () => setFiles((before) => (before[0] === openedFile ? before.slice(1) : before)),
    [openedFile],
  );
  const [sample, setSample] = useState<Runtime | null>(null);
  const openSample = () => {
    if (runtime.engine) return;
    Keyboard.dismiss();
    setSample(sampleRuntime(runtime, () => setSample(null)));
  };
  const [announcement] = useState(createStatusAnnouncement);
  const scheme = useColorScheme();
  const appearance = useAppearance(READS_STORE);
  const theme = themeFor(scheme, appearance.bubbles);
  useEffect(
    () => askJoins(machines.length > 0 ? machines : [base], theme.scheme),
    [machines, base, theme.scheme],
  );
  // An alert stays until it is put away, and VoiceOver reads it once.
  useEffect(
    () =>
      sayMarks(machines.length > 0 ? machines : [base], (text) =>
        Alert.alert(text, undefined, undefined, { userInterfaceStyle: theme.scheme }),
      ),
    [machines, base, theme.scheme],
  );
  // With another computer left, no screen says why this one is gone.
  useEffect(() => {
    const say = () => {
      const lost = lostMachine.get();
      if (!lost) return;
      lostMachine.set(null);
      const name = endedMachineInside(lost);
      Alert.alert(ENGINE_CODE_WORDS.ended(name), ENGINE_CODE_WORDS.endedWhy, undefined, {
        userInterfaceStyle: theme.scheme,
      });
    };
    say();
    return lostMachine.subscribe(say);
  }, [theme.scheme]);
  return (
    <RuntimeContext.Provider value={sample ?? runtime}>
      <ThemeContext.Provider value={theme}>
        <GestureHandlerRootView style={ROOT}>
          <KeyboardProvider>
            <SafeAreaProvider>
              <StatusBar barStyle={theme.scheme === "dark" ? "light-content" : "dark-content"} />
              <WindowShapeProvider>
                <StatusAnnouncement.Provider value={announcement}>
                  <Screens
                    key={sample ? "sample" : runtime.generation}
                    appearance={appearance}
                    openSample={openSample}
                    machines={machines}
                    visitMachine={visitMachine}
                    destination={current?.destination}
                    openedFile={openedFile}
                    takeFile={takeFile}
                  />
                </StatusAnnouncement.Provider>
              </WindowShapeProvider>
            </SafeAreaProvider>
          </KeyboardProvider>
        </GestureHandlerRootView>
      </ThemeContext.Provider>
    </RuntimeContext.Provider>
  );
}
