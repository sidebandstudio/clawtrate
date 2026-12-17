// The app: the connection screens until the engine's bots have loaded, then the screens on the
// system's own stack: Home, Search, a bot's task list, a task's chat or a new one, a bot's profile
// and its routines. Every screen stays mounted under what it opened, so Back finds Search's query
// and a chat's scroll as they were. Settings and the new-bot sheets open over the stack. The
// shell stays up through every reconnect once it has something to show.

import type { Bot, ClawtrateState, ConnectionError, Task, ThreadLink } from "@clawtrate/core";
import { DEVICE_SESSION_ENDED } from "@clawtrate/engine-client";
import {
  CommonActions,
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  StackActions,
  useNavigationContainerRef,
  type NavigationState,
} from "@react-navigation/native";
import {
  createNativeStackNavigator,
  type NativeStackNavigationOptions,
  type NativeStackNavigationProp,
} from "@react-navigation/native-stack";
import { rowTime } from "../../../packages/ui/src/format.ts";
import { canWrite } from "../../../packages/ui/src/access.ts";
import { createSetupAsks } from "./setup-asks.ts";
import { setSetupAskHandler } from "../../../packages/ui/src/bots/setup-ask.ts";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState, Keyboard, StatusBar, useColorScheme, View, type ViewStyle } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BotProfile, ProfileUsage } from "./screens/BotProfile.tsx";
import { TaskInfo } from "./screens/TaskInfo.tsx";
import { createProfileReader } from "./profile-read.ts";
import { BotTasks } from "./screens/BotTasks.tsx";
import { Routines } from "./screens/Routines.tsx";
import { HISTORY_BACK } from "./presentation/routines.ts";
import { Chat } from "./screens/Chat.tsx";
import {
  EngineConnection,
  Protocol,
  SessionEnded,
  SetupCodeEntry,
  Welcome,
} from "./screens/Connect.tsx";
import { Home } from "./screens/Home.tsx";
import { NewBotSheet } from "./screens/NewBot.tsx";
import { ImportSheet } from "./components/BotCopy.tsx";
import { DeleteBotSheet } from "./components/DeleteBotSheet.tsx";
import { useFirstBot } from "./presentation/first-bot.ts";
import { useNewBotDraft } from "./presentation/new-bot.ts";
import { NewTask } from "./screens/NewTask.tsx";
import { Search, type SearchTarget } from "./screens/Search.tsx";
import { createStatusAnnouncement, StatusAnnouncement, useTaskSync } from "./components/Strip.tsx";
import { VerticalBarScope, useVerticalBar } from "./components/VerticalBar.tsx";
import { keepSheetMotion } from "./components/motion.ts";
import { ThreadLinksContext } from "./thread-links.ts";
import { Settings } from "./screens/Settings.tsx";
import { HoldStackBack, SwipeBack } from "./components/SwipeBack.tsx";
import type { OpenTarget } from "./components/MessagedCard.tsx";
import {
  back,
  conversationRoute,
  engineConnectView,
  current,
  HOME,
  inShell,
  keptMismatch,
  mainRoute,
  newTask,
  recentVisits,
  routeTask,
  tappedRoute,
  type ProfileRoute,
  type RoutinesRoute,
  type Route,
  type WorkList,
} from "./navigation.ts";
import { panes, setupWindowInsets } from "./presentation/panes.ts";
import { phoneMachine } from "./presentation/gateway-state.ts";
import { SEARCH_SCREEN_WORDS } from "./presentation/search.ts";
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
import { usePhoneReads } from "./reads.ts";
import { TaskVisit, useTaskVisit } from "./gateway-read.ts";
import {
  RuntimeContext,
  sampleRuntime,
  shownRuntime,
  useClawtrateState,
  useRuntime,
  type Runtime,
} from "./runtime.ts";
import type { SetupCodeSource } from "./engine-join.ts";
import {
  ThemeContext,
  themeFor,
  useBubbleChoice,
  useTheme,
  type BubblePreference,
} from "./theme/index.ts";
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
/** What one visit to a task's chat opens at: a Search result, or a Messaged card's run. */
type Visit = {
  at?: { key: string; messageId: string; said: string } | null;
  arrive?: { key: string; runId: string } | null;
};
type StackParams = {
  home: undefined;
  all: undefined;
  search: undefined;
  bot: Extract<Route, { name: "bot" }>;
  task: TaskRoute & Visit;
  new: NewRoute;
  profile: ProfileRoute;
  routines: RoutinesRoute;
  settings: undefined;
  newBot: undefined;
  import: undefined;
  deleteBot: { bot: Bot; name: string };
};
type StackRoute = { name: keyof StackParams; key?: string; params?: object | undefined };

const Stack = createNativeStackNavigator<StackParams>();
const NO_HEADER = { headerShown: false } as const;
const FORM_SHEET: NativeStackNavigationOptions = {
  presentation: "formSheet",
  sheetAllowedDetents: [1],
};
const FULL_SCREEN: NativeStackNavigationOptions = {
  presentation: "fullScreenModal",
  gestureEnabled: false,
};

/** The screens a route sits on, Home first, as Back walks them: for a screen opened from outside. */
function stackOf(route: Route): StackRoute[] {
  const routes = [route];
  while (routes[0]!.name !== "home") routes.unshift(back(routes[0]!));
  return routes.map((each) =>
    each.name === "home" || each.name === "all"
      ? { name: each.name }
      : { name: each.name, params: each },
  );
}

type Nav = ReturnType<typeof useNavigationContainerRef<StackParams>>;

/** Opens a screen from outside the stack (a notification, a new bot, a link from Settings), over its Back screens. */
function jump(nav: Nav, route: Route) {
  const routes = stackOf(route);
  nav.resetRoot({ index: routes.length - 1, routes });
}

/** The screen under the one at `key`, which Back goes to. */
function below(routes: readonly { key: string }[], key: string): StackRoute | undefined {
  return routes[routes.findIndex((route) => route.key === key) - 1] as StackRoute | undefined;
}

/** A screen whose bot, task or machine is gone from the engine's lists. */
function screenGone(route: StackRoute, state: ClawtrateState): boolean {
  if (!["bot", "task", "new", "profile", "routines"].includes(route.name)) return false;
  const params = route.params as Route;
  if (params.name === "new") return !state.bots.some((bot) => bot.id === params.botId);
  const found = current(params, state);
  // A main chat opened before the engine listed its session follows its key.
  return (
    found !== params &&
    !(params.name === "task" && "main" in params && params.main && found.name === "task")
  );
}

function Screens({
  appearance,
  openSample,
}: {
  appearance: BubblePreference;
  openSample: () => void;
}) {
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
    redactExcerpt,
    arrangements,
    taps,
  } = useRuntime();
  const [adding, setAdding] = useState(false);
  const now = useMinuteClock();
  const theme = useTheme();
  const shape = useWindowShape();
  const nav = useNavigationContainerRef<StackParams>();
  // The navigator's state outlives a visit to the connection screens.
  const kept = useRef<NavigationState | undefined>(undefined);
  const [shown, setShown] = useState<Route>(HOME);
  const workFirst = !!engine;
  const [places] = useState(() => new Map<string, ReadingPlace>());
  const [visits, setVisits] = useState<string[]>([]);
  const visit = useTaskVisit(shown);
  const visiting = visit?.key;
  if (engine && visiting && visits[0] !== visiting) setVisits(recentVisits(visits, visiting));
  const following = useRef(new Set<string>());

  // A task can have several requests, including an older one while a newer turn runs.
  // The engine client counts these follows separately from the viewer's open chats.
  useEffect(() => {
    if (!workClient) return;
    const keys = new Set(
      workFirst
        ? Object.values(state.tasksByBot).flatMap((tasks) =>
            tasks
              .filter((t) => ["waiting", "running", "queued"].includes(t.status))
              .map((t) => t.key),
          )
        : [],
    );
    for (const key of following.current) if (!keys.has(key)) workClient.unfollow(key);
    for (const key of keys) if (!following.current.has(key)) workClient.follow(key);
    following.current = keys;
  }, [workFirst, state.tasksByBot, workClient]);
  useEffect(
    () => () => {
      for (const key of following.current) workClient?.unfollow(key);
      following.current.clear();
    },
    [workClient],
  );
  const [readProfile] = useState(createProfileReader);
  const [codeSource, setCodeSource] = useState<SetupCodeSource | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [, updateSetup] = useReducer((version: number) => version + 1, 0);
  const [setupAsks] = useState(() => createSetupAsks(() => client.store.get(), send, updateSetup));
  useEffect(() => {
    // Observe a removal even if React renders only after the ID has been reused.
    setupAsks.reconcile();
    return client.store.subscribe(setupAsks.reconcile);
  }, [client, setupAsks]);
  const botDraft = useNewBotDraft(state.connection.gatewayId);
  const verticalBar = useVerticalBar();
  // On iPhone Duo, Settings covers the whole window and keeps the Duo's own layout.
  const settingsOnStack = shape?.hasHinge !== true;
  const settingsInline = settingsOpen && (verticalBar || shape?.hasHinge === true);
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

  // A made line's Open hands its ask here, as the desktop's shell takes it: the new bot's main
  // conversation opens on it, as `openBot` opens one.
  useEffect(
    () =>
      setSetupAskHandler((ask) => {
        const now = client.store.get();
        setupAsks.created(ask.botId, ask);
        setKeptBot((kept) => keptAfterOpening(now, kept, ask.botId));
        jump(nav, mainRoute(now, ask.botId));
      }),
    [client, setupAsks, nav],
  );
  const watchDrafts = workFirst && !settingsOpen && (shown.name === "home" || shown.name === "all");
  useSyncExternalStore(watchDrafts ? drafts.subscribe : () => () => {}, () =>
    watchDrafts ? drafts.revision() : 0,
  );
  const paneGateway = JSON.stringify([state.connection.target, state.connection.gatewayId]);
  const [listGateway, setListGateway] = useState(paneGateway);
  if (listGateway !== paneGateway) {
    setListGateway(paneGateway);
    setVisits([]);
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
  const selectTask = (target: { botId: string; key?: string }, from?: WorkList) => {
    const latest = client.store.get();
    setKeptBot((before) => keptAfterOpening(latest, before, target.botId));
    push(
      target.key !== undefined
        ? conversationRoute(latest, { botId: target.botId, key: target.key }, from)
        : mainRoute(latest, target.botId),
    );
  };
  const firstBot = useFirstBot(state, (botId, ask) => {
    setupAsks.created(botId, ask);
    jump(nav, mainRoute(client.store.get(), botId));
  });
  // A tapped notification waits for the engine's welcome and its task list (`tappedRoute`).
  const [tap, setTap] = useState(() => taps?.launched() ?? null);
  useEffect(() => taps?.listen(setTap), [taps]);
  const tappedTo = tap && nav.isReady() ? tappedRoute(tap, state) : null;
  useEffect(() => {
    if (!tappedTo) return;
    setTap(null);
    setSettingsOpen(false);
    if (tappedTo.name === "task")
      setKeptBot((before) => keptAfterOpening(client.store.get(), before, tappedTo.botId));
    jump(nav, tappedTo);
  });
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
    [state, keptBot, client],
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
      if (params?.name !== "task" || !("main" in params && params.main)) continue;
      const found = current(params, state);
      if (found !== params && found.name === "task")
        nav.dispatch({ ...CommonActions.setParams(found), source: route.key });
    }
    drop((route) => screenGone(route, state));
  });

  // An ended engine session leaves the shell: nothing it holds can be reached again.
  const ended = !!engineSession && connection.error?.code === DEVICE_SESSION_ENDED;
  if (adding || ended || !inShell(state, keptMismatchNow)) {
    // Back from connecting another machine: to the one in use.
    const leaveAdd = () => {
      leaveCode();
      setAdding(false);
    };
    const connectScreen = () => {
      // An ended session never reconnects by itself: a new code, or forgetting the computer.
      if (ended && !codeSource)
        return (
          <SessionEnded
            computer={connection.gatewayName ?? engineSession.computer}
            onScan={() => setCodeSource("scan")}
          />
        );
      // On the engine; another machine replaces this one only once its code connects.
      if (engineView && !adding && !codeSource) {
        const machine = phoneMachine(connection, engineSession);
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
      // A code joins another machine, which replaces this one once it lets the phone in.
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

  const openProfile = (botId: string, fromHome?: true, fromChat?: ProfileRoute["fromChat"]) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    push({
      name: "profile",
      botId,
      page: "overview",
      ...(fromHome ? { fromHome } : {}),
      ...(fromChat ? { fromChat } : {}),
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
    push(mainRoute(state, botId));
  };
  const newForBot = (botId: string) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    // Pressed again on its own empty chat, it stays there, so a creation under way still lands.
    const next = newTask(shown, botId);
    if (next !== shown) push(next);
  };
  const workRoute = (row: WorkRow, from: WorkList): Route =>
    row.task
      ? {
          ...conversationRoute(state, row.task, from),
          ...("question" in row ? { question: row.question } : {}),
        }
      : { name: "new", botId: row.bot.id, key: null, from };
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
          if (id === "home") return nav.dispatch(StackActions.popToTop());
          const other = previous.find((row) => id === `visit:${row.key}`);
          if (other) jump(nav, workRoute(other, "home"));
        },
      }
    : undefined;
  const showHome = (all: boolean, active: boolean) => (
    <Home
      state={state}
      firstBot={all ? undefined : firstBot}
      seen={seen}
      now={now}
      kept={keptBot}
      onTaskGone={taskGone}
      showStatus
      active={active && !settingsOpen}
      work={
        work
          ? {
              ...work,
              allTasks: all,
              open: (row) => push(workRoute(row, all ? "all" : "home")),
              start: (botId) => push({ name: "new", botId, key: null, from: all ? "all" : "home" }),
              toggle: () => (all ? nav.goBack() : push({ name: "all" })),
            }
          : undefined
      }
      onOpenBot={openBot}
      onOpenChat={(target) => selectTask(target, "home")}
      onNewBot={() => nav.dispatch(StackActions.push("newBot"))}
      onProfile={(botId) => openProfile(botId, true)}
      onNewTask={(botId) => newForBot(botId)}
      onSettings={() =>
        settingsOnStack ? nav.dispatch(StackActions.push("settings")) : setSettingsOpen(true)
      }
      onSearch={() => nav.dispatch(StackActions.push("search"))}
    />
  );
  const backTo = (below: StackRoute | undefined, bot: Bot | undefined): string | undefined => {
    switch (below?.name) {
      case "search":
        return SEARCH_SCREEN_WORDS.back;
      case "all":
        return "Back to All tasks";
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
    if (below?.name === "search" || below?.name === "all") return backTo(below, undefined);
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
  ) => {
    const at = route.name === "task" ? route.at : undefined;
    const arrive = route.name === "task" ? route.arrive : undefined;
    return (
      <ThreadLinksContext.Provider value={threadLinks}>
        <Chat
          key={task.key}
          state={state}
          bot={bot}
          task={task}
          syncPhase={taskSync.has(task.key) ? "dropped" : "none"}
          now={now}
          duo={shape?.hasHinge === true}
          onBack={goBack}
          backMenu={backMenu}
          places={workFirst ? places : undefined}
          resume={route.from === "home" && !("question" in route)}
          question={"question" in route ? route.question : undefined}
          onRead={onRead}
          covered={!focused}
          autoFocus={route.name === "new"}
          at={at?.key === task.key ? at : null}
          arrive={arrive?.key === task.key ? arrive : null}
          onOpenTask={(target: OpenTarget) => {
            if (target.key === task.key) return;
            if (under?.name === "task" && (under.params as TaskRoute).key === target.key)
              return goBack();
            push({
              ...conversationRoute(state, target, "message"),
              arrive: target.runId !== null ? { key: target.key, runId: target.runId } : null,
            });
          }}
          onProfile={() => openProfile(bot.id, undefined, route)}
          setupAsk={setupAsks.forTask(task, state)}
          onTasks={
            task.isMain
              ? () =>
                  push({
                    name: "bot",
                    botId: bot.id,
                    ...(route.name === "task" ? { returnTo: route } : {}),
                  })
              : undefined
          }
          {...withLabel(chatBackLabel(route, task, under))}
        />
      </ThreadLinksContext.Provider>
    );
  };
  const screen = (render: (focused: boolean) => ReactNode, navigation: ScreenNavigation) => (
    // A screen keeps its rail layout out of focus, so the one beneath a push or a swipe back doesn't reflow.
    <VerticalBarScope active={!settingsInline} owns={navigation.isFocused()}>
      <StackBack navigation={navigation}>
        <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
          {render(navigation.isFocused())}
        </View>
      </StackBack>
    </VerticalBarScope>
  );
  // The screen in front, for the task it visits; a sheet over it leaves it in front.
  const followShown = () => {
    const route = nav.getCurrentRoute();
    if (route?.name === "all") setShown({ name: "all" });
    else if (route?.name === "home" || route?.name === "search") setShown(HOME);
    else if (route && ["bot", "task", "new", "profile", "routines"].includes(route.name))
      setShown(route.params as Route);
  };
  const screens = (
    <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
      <NavigationContainer
        ref={nav}
        theme={{
          ...(theme.scheme === "dark" ? DarkTheme : DefaultTheme),
          colors: {
            ...(theme.scheme === "dark" ? DarkTheme : DefaultTheme).colors,
            background: theme.c.bg,
          },
        }}
        {...(kept.current ? { initialState: kept.current } : {})}
        onReady={followShown}
        onStateChange={(next) => {
          kept.current = next;
          followShown();
        }}
      >
        <Stack.Navigator screenOptions={NO_HEADER}>
          <Stack.Screen name="home">
            {({ navigation }) => screen((focused) => showHome(false, focused), navigation)}
          </Stack.Screen>
          <Stack.Screen name="all">
            {({ navigation }) => screen((focused) => showHome(true, focused), navigation)}
          </Stack.Screen>
          <Stack.Screen name="search">
            {({ navigation }) =>
              screen(
                (focused) => (
                  <Search
                    state={state}
                    kept={keptBot}
                    now={now}
                    covered={!focused}
                    onCancel={() => navigation.goBack()}
                    onOpen={(target: SearchTarget) => {
                      if (target.kind === "bot") {
                        setKeptBot(keptAfterOpening(state, keptBot, target.botId));
                        return push(mainRoute(state, target.botId, "search"));
                      }
                      push({
                        ...conversationRoute(state, target, "search"),
                        at: target.kind === "message" ? target : null,
                      });
                    }}
                  />
                ),
                navigation,
              )
            }
          </Stack.Screen>
          <Stack.Screen name="bot">
            {({ navigation, route }) => {
              const listed = state.bots.find((each) => each.id === route.params.botId);
              return screen(
                () =>
                  listed && (
                    <BotTasks
                      state={state}
                      bot={listed}
                      seen={seen}
                      now={now}
                      openKey={null}
                      showStatus
                      onBack={() => navigation.goBack()}
                      backLabel={
                        backTo(below(navigation.getState().routes, route.key), listed) ??
                        TASK_WORDS.back
                      }
                      onOpenTask={(key) => selectTask({ botId: listed.id, key })}
                      onProfile={() => openProfile(listed.id)}
                      onRoutines={() =>
                        push({
                          name: "routines",
                          botId: listed.id,
                          id: null,
                          target: state.connection.target,
                          gatewayId: state.connection.gatewayId,
                        })
                      }
                      onTaskGone={taskGone}
                      onNewTask={
                        canWrite(state.connection) ? () => newForBot(listed.id) : undefined
                      }
                    />
                  ),
                navigation,
              );
            }}
          </Stack.Screen>
          <Stack.Screen name="task">
            {({ navigation, route }) => {
              const bot = state.bots.find((each) => each.id === route.params.botId);
              const task = routeTask(state, route.params);
              return screen(
                (focused) =>
                  bot &&
                  task &&
                  chat(
                    route.params,
                    task,
                    bot,
                    below(navigation.getState().routes, route.key),
                    focused,
                    () => navigation.goBack(),
                  ),
                navigation,
              );
            }}
          </Stack.Screen>
          <Stack.Screen name="new">
            {({ navigation, route }) => {
              const params = route.params;
              const bot = state.bots.find((each) => each.id === params.botId);
              const task = routeTask(state, params);
              const goBack = () => navigation.goBack();
              return screen(
                (focused) =>
                  bot &&
                  (task ? (
                    chat(
                      params,
                      task,
                      bot,
                      below(navigation.getState().routes, route.key),
                      focused,
                      goBack,
                    )
                  ) : (
                    <NewTask
                      key={workFirst ? "new" : bot.id}
                      backMenu={backMenu}
                      backLabel={
                        params.from === "home"
                          ? "Back to Home"
                          : params.from === "all"
                            ? "Back to All tasks"
                            : undefined
                      }
                      choices={
                        workFirst
                          ? newTaskBots(
                              state,
                              (
                                arrangements.get(state.connection.gatewayId) ?? state.sidebar?.prefs
                              )?.pins.flatMap(
                                (id) => state.bots.find((each) => each.id === id) ?? [],
                              ) ?? [],
                              null,
                            ).bots
                          : undefined
                      }
                      onSwitch={(botId) => navigation.setParams({ botId })}
                      state={state}
                      bot={bot}
                      onBack={goBack}
                      // A creation that ends after the person left this screen opens nothing.
                      onCreated={(key) => navigation.setParams({ key })}
                    />
                  )),
                navigation,
              );
            }}
          </Stack.Screen>
          <Stack.Screen name="profile">
            {({ navigation, route }) => {
              const profile = route.params;
              const profileBot = state.bots.find((each) => each.id === profile.botId);
              const goBack = () => navigation.goBack();
              return screen(
                (focused) =>
                  profileBot &&
                  (profile.page === "usage" ? (
                    <ProfileUsage
                      bot={profileBot}
                      state={state}
                      now={now}
                      left={0}
                      rail={false}
                      onBack={goBack}
                    />
                  ) : profile.page === "files" ? (
                    <TaskInfo
                      bot={profileBot}
                      state={state}
                      opened={profile}
                      transcript={undefined}
                      left={0}
                      ownScreen
                      onClose={goBack}
                      onPreviewChat={undefined}
                    />
                  ) : (
                    <BotProfile
                      bot={profileBot}
                      state={state}
                      stamp={profile}
                      left={0}
                      rail={false}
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
                      onUsage={() => push({ ...profile, page: "usage" })}
                      onFiles={() => push({ ...profile, page: "files" })}
                      onDelete={(name) =>
                        nav.dispatch(StackActions.push("deleteBot", { bot: profileBot, name }))
                      }
                      tasks={{
                        seen,
                        now,
                        onOpen: (key) => selectTask({ botId: profile.botId, key }),
                        onNew: canWrite(state.connection)
                          ? () => newForBot(profile.botId)
                          : undefined,
                        onAll: () => push({ name: "bot", botId: profile.botId }),
                      }}
                    />
                  )),
                navigation,
              );
            }}
          </Stack.Screen>
          <Stack.Screen name="routines">
            {({ navigation, route }) => {
              const place = route.params;
              const routineBot = state.bots.find((each) => each.id === place.botId);
              return screen(
                (focused) =>
                  routineBot && (
                    <Routines
                      state={state}
                      bot={routineBot}
                      id={place.id}
                      now={now}
                      onBack={() => navigation.goBack()}
                      {...(place.profile ? { listBackLabel: "Back to profile" } : {})}
                      covered={!focused}
                      onRoutine={(id, botId) => push({ ...place, id, ...(botId ? { botId } : {}) })}
                      onTask={(task) =>
                        push({
                          name: "task",
                          botId: task.botId,
                          key: task.key,
                          from: "routines",
                          routine: place,
                        })
                      }
                    />
                  ),
                navigation,
              );
            }}
          </Stack.Screen>
          <Stack.Screen name="settings" options={FORM_SHEET}>
            {({ navigation }) =>
              screen(
                () => (
                  <Settings
                    onStack
                    appearance={appearance}
                    state={state}
                    now={now}
                    visible
                    layout={panes(shape)}
                    onClose={() => navigation.goBack()}
                    onOpenBot={(botId) => jump(nav, mainRoute(state, botId))}
                  />
                ),
                navigation,
              )
            }
          </Stack.Screen>
          <Stack.Screen name="newBot" options={FULL_SCREEN}>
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
                      jump(nav, mainRoute(state, botId));
                    }}
                  />
                ),
                navigation,
              )
            }
          </Stack.Screen>
          <Stack.Screen name="import" options={FORM_SHEET}>
            {({ navigation }) =>
              screen(
                () => (
                  <ImportSheet
                    onStack
                    state={state}
                    onClose={(open) =>
                      open === null ? navigation.goBack() : jump(nav, mainRoute(state, open))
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
                      short: () => navigation.setOptions({ sheetAllowedDetents: "fitToContents" }),
                    }}
                  />
                ),
                navigation,
              )
            }
          </Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>
      {!settingsOnStack && shown.name === "home" && (
        <Settings
          appearance={appearance}
          state={state}
          now={now}
          visible={settingsOpen}
          layout={panes(shape)}
          fullScreen={shape?.hasHinge === true}
          onClose={() => setSettingsOpen(false)}
          onOpenBot={(botId) => jump(nav, mainRoute(state, botId))}
        />
      )}
    </View>
  );
  return <TaskVisit.Provider value={engine ? visit : null}>{screens}</TaskVisit.Provider>;
}

type ScreenNavigation = NativeStackNavigationProp<StackParams>;

/** A page inside the screen that swipes back on its own holds the system's swipe off meanwhile. */
function StackBack({
  navigation,
  children,
}: {
  navigation: ScreenNavigation;
  children: ReactNode;
}) {
  const [holds] = useState(() => ({ count: 0 }));
  const hold = useCallback(() => {
    if (holds.count++ === 0) navigation.setOptions({ gestureEnabled: false });
    return () => {
      if (--holds.count === 0) navigation.setOptions({ gestureEnabled: true });
    };
  }, [holds, navigation]);
  return <HoldStackBack.Provider value={hold}>{children}</HoldStackBack.Provider>;
}

/** A back label, or none: the screen then says its own. */
function withLabel(backLabel: string | undefined) {
  return backLabel === undefined ? {} : { backLabel };
}

const ROOT: ViewStyle = { flex: 1 };

export function App() {
  // A sheet takes its motion as it appears: Reduce Motion is known by then.
  useEffect(keepSheetMotion, []);
  const runtime = useSyncExternalStore(shownRuntime.subscribe, shownRuntime.get);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "background" || status === "active") runtime.away?.(status === "background");
    });
    return () => subscription.remove();
  }, [runtime]);
  const [sample, setSample] = useState<Runtime | null>(null);
  const openSample = () => {
    if (runtime.engine) return;
    Keyboard.dismiss();
    setSample(sampleRuntime(runtime, () => setSample(null)));
  };
  const [announcement] = useState(createStatusAnnouncement);
  const scheme = useColorScheme();
  const appearance = useBubbleChoice(READS_STORE);
  const theme = themeFor(scheme, appearance.bubbles);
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
