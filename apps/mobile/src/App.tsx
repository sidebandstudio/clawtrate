// The app: the connection screens until the gateway's bots have loaded, then
// Home, a bot's task list and a task's chat or a new one, with Settings as a
// sheet, and Search pushed over Home from its top right. The shell stays up
// through every reconnect once it has something to show. One screen shows at a
// time, except on iPhone Duo unfolded, where the list and the chat share the
// window (presentation/panes.ts). Search stays mounted under what it opened, so
// Back finds its query, scope, results and scroll as they were; so does a chat under the task its
// Messaged card opened, so Back finds it where it was, the card still open.

import type { ConnectionError, Task, ThreadLink } from "@clawtrate/core";
import { DEVICE_SESSION_ENDED } from "@clawtrate/engine-client";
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
} from "react";
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  LayoutAnimation,
  Settings as LaunchSettings,
  StatusBar,
  StyleSheet,
  useColorScheme,
  View,
  type ViewStyle,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BotProfile, ProfileUsage } from "./screens/BotProfile.tsx";
import { TaskInfo } from "./screens/TaskInfo.tsx";
import { createProfileReader } from "./profile-read.ts";
import { BotTasks } from "./screens/BotTasks.tsx";
import { ConversationList } from "./screens/ConversationList.tsx";
import { Routines } from "./screens/Routines.tsx";
import { HISTORY_BACK } from "./presentation/routines.ts";
import { Chat, NoChat } from "./screens/Chat.tsx";
import {
  Address,
  EngineConnection,
  Pairing,
  Protocol,
  SessionEnded,
  Setup,
  SetupCodeEntry,
  Welcome,
} from "./screens/Connect.tsx";
import { Home } from "./screens/Home.tsx";
import { NewBotSheet } from "./screens/NewBot.tsx";
import { ImportSheet } from "./components/BotCopy.tsx";
import { useFirstBot } from "./presentation/first-bot.ts";
import { useNewBotDraft } from "./presentation/new-bot.ts";
import { NewTask } from "./screens/NewTask.tsx";
import { Search, type SearchTarget } from "./screens/Search.tsx";
import { GatewayFeedback, GatewaysPage, useGatewayStatus } from "./screens/Gateways.tsx";
import { createStatusAnnouncement, StatusAnnouncement, useTaskSync } from "./components/Strip.tsx";
import { VerticalBarScope, useVerticalBar } from "./components/VerticalBar.tsx";
import { Button } from "./components/ui.tsx";
import { keepSheetMotion, useReduceMotion } from "./components/motion.ts";
import { ThreadLinksContext } from "./thread-links.ts";
import { Settings } from "./screens/Settings.tsx";
import { BackLayer, SwipeBack, type BackReveal } from "./components/SwipeBack.tsx";
import type { OpenTarget } from "./components/MessagedCard.tsx";
import {
  afterGone,
  back,
  backFrom,
  backFromTaskList,
  chatUnderTaskList,
  connectView,
  conversationRoute,
  engineConnectView,
  created,
  current,
  dropped,
  HOME,
  inShell,
  keptMismatch,
  leftBot,
  leftPageGone,
  leftStack,
  leftTask,
  mainRoute,
  newTask,
  opened,
  panesFor,
  statusPane,
  recentVisits,
  routeTask,
  settled,
  settledUnder,
  sameRoutineGateway,
  taskFromList,
  tappedRoute,
  unfold,
  type LeftPage,
  type ProfileRoute,
  type Route,
  type WorkList,
} from "./navigation.ts";
import { chatPane, panes } from "./presentation/panes.ts";
import { MACHINE_WORDS, phoneMachine } from "./presentation/gateway-state.ts";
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
import {
  SETUP_CODE_PROOF_ARG,
  setupWindowInsets,
  type SetupCodeProblem,
  type SetupCodeSource,
} from "./setup-code.ts";
import {
  S,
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
    gateways,
    reads,
    send,
    setupCodes,
    sample,
    engine,
    work: workClient,
    engineSession,
    devGateway,
    drafts,
    redactExcerpt,
    arrangements,
    taps,
  } = useRuntime();
  const entries = useSyncExternalStore(gateways.store.subscribe, gateways.store.entries);
  const gatewayStatus = useGatewayStatus();
  const [adding, setAdding] = useState(false);
  const [connectGateways, setConnectGateways] = useState(false);
  const now = useMinuteClock();
  const theme = useTheme();
  const shape = useWindowShape();
  const layout = panes(shape);
  const split = layout.kind === "split";
  const [route, setRoute] = useState<Route>(HOME);
  const workFirst = !!engine;
  const [left, navigateLeft] = useReducer(leftStack, []);
  const duo = workFirst && split;
  const [places] = useState(() => new Map<string, ReadingPlace>());
  const [visits, setVisits] = useState<string[]>([]);
  const visit = useTaskVisit(route);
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
  const [addressOpen, setAddressOpen] = useState(false);
  const [codeSource, setCodeSource] = useState<SetupCodeSource | null>(null);
  // The Simulator takes this picture without putting a gateway address on the screen.
  const [codeProblem, setCodeProblem] = useState<SetupCodeProblem | null>(() =>
    devGateway && LaunchSettings.get(SETUP_CODE_PROOF_ARG) === "unfinished" ? "unfinished" : null,
  );
  const [codeTarget, setCodeTarget] = useState<number | null>(
    codeProblem ? state.connection.target : null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [, updateSetup] = useReducer((version: number) => version + 1, 0);
  const [setupAsks] = useState(() => createSetupAsks(() => client.store.get(), send, updateSetup));
  useEffect(() => {
    // Observe a removal even if React renders only after the ID has been reused.
    setupAsks.reconcile();
    return client.store.subscribe(setupAsks.reconcile);
  }, [client, setupAsks]);
  const botDraft = useNewBotDraft(state.connection.gatewayId);
  const verticalBar = useVerticalBar();
  const settingsInline = settingsOpen && (verticalBar || shape?.hasHinge === true);
  const [mismatch, setMismatch] = useState<ConnectionError | null>(null);
  // What this phone has read, by gateway: the gateway's unread marks need write to change.
  const { seen, onRead } = usePhoneReads(state, sample?.readsStore ?? READS_STORE, reads);
  // The bot kept on Home: the gateway's own bot, opened while the rule left it out, stays until
  // the person opens another bot, as on the desktop (F-562, `keptAfterOpening`).
  const [keptBot, setKeptBot] = useState<string | null>(null);
  // A made line's Open hands its ask here, as the desktop's shell takes it: the new bot's main
  // conversation opens on it, as `openBot` opens one.
  useEffect(
    () =>
      setSetupAskHandler((ask) => {
        const now = client.store.get();
        setupAsks.created(ask.botId, ask);
        setKeptBot((kept) => keptAfterOpening(now, kept, ask.botId));
        setRoute(mainRoute(now, ask.botId));
      }),
    [client, setupAsks],
  );
  // Search in the stack over Home, and the message it last opened, for that task's chat.
  const [searching, setSearching] = useState(false);
  const watchDrafts =
    workFirst &&
    !newBotOpen &&
    !settingsOpen &&
    !searching &&
    (duo || route.name === "home" || route.name === "all");
  useSyncExternalStore(watchDrafts ? drafts.subscribe : () => () => {}, () =>
    watchDrafts ? drafts.revision() : 0,
  );
  const [paneSearching, setPaneSearching] = useState(false);
  const [listHidden, setListHidden] = useState(false);
  const paneGateway = JSON.stringify([state.connection.target, state.connection.gatewayId]);
  const [listGateway, setListGateway] = useState(paneGateway);
  const [wasSplit, setWasSplit] = useState(duo);
  if (wasSplit !== duo) {
    setWasSplit(duo);
    if (duo && listGateway === paneGateway) {
      if (route.name === "all" || route.name === "bot") navigateLeft(route);
      if (route.name === "task" && searching) setSearching(false);
      if (!searching) setRoute(unfold(route, state, visits[0]));
    }
  }
  if (listGateway !== paneGateway) {
    setListGateway(paneGateway);
    navigateLeft("home");
    setVisits([]);
    setListHidden(false);
    setPaneSearching(false);
  } else if (!split && paneSearching) {
    setPaneSearching(false);
  }
  const reduceMotion = useReduceMotion(shape?.hasHinge === true);
  const [searchAt, setSearchAt] = useState<{ key: string; messageId: string; said: string } | null>(
    null,
  );
  // The chat a Messaged card's "Open in <bot>" opened another over, and the run of the card the
  // one on top opens at.
  const [under, setUnder] = useState<Route | null>(null);
  const [preview, setPreview] = useState<{ layer: string; reveal: BackReveal } | null>(null);
  const showPreview = (layer: string) => (reveal: BackReveal | null) =>
    setPreview((before) => (reveal ? { layer, reveal } : before?.layer === layer ? null : before));
  const revealOf = (layer: string) => (preview?.layer === layer ? preview.reveal : null);
  const [arrive, setArrive] = useState<{ key: string; runId: string } | null>(null);

  const kept = keptMismatch(state, mismatch);
  if (kept !== mismatch) setMismatch(kept);
  // On the engine, once the machine couldn't be reached, the card stays until it connects.
  const [unreached, setUnreached] = useState(false);
  const engineView = engine ? engineConnectView(state, kept, unreached) : null;
  if (engineView === "cant-reach" && !unreached) setUnreached(true);
  if (unreached && state.connection.status === "connected") setUnreached(false);

  const leaveCode = useCallback(() => {
    setMismatch(null);
    setCodeSource(null);
    setCodeTarget(null);
    setCodeProblem(null);
  }, []);
  const selectTask = useCallback(
    (target: SearchTarget | { botId: string; key: string }, list?: Route) => {
      const latest = client.store.get();
      if (!list) {
        setPaneSearching(false);
        setSearching(false);
      }
      setSearchAt("kind" in target && target.kind === "message" ? target : null);
      setArrive(null);
      setUnder(null);
      setKeptBot((before) => keptAfterOpening(latest, before, target.botId));
      setRoute(
        "key" in target
          ? duo
            ? conversationRoute(latest, target, "home")
            : taskFromList(latest, list ?? HOME, target)
          : mainRoute(latest, target.botId),
      );
    },
    [client, duo, setRoute],
  );
  const firstBot = useFirstBot(state, (botId, ask) => {
    setupAsks.created(botId, ask);
    setRoute(mainRoute(client.store.get(), botId));
  });
  // A tapped notification waits for the engine's welcome and its task list (`tappedRoute`).
  const [tap, setTap] = useState(() => taps?.launched() ?? null);
  useEffect(() => taps?.listen(setTap), [taps]);
  // Each tap draws its chat afresh, so it opens at its waiting card even when it was open already.
  const [tapped, setTapped] = useState(0);
  const tappedTo = tap && tappedRoute(tap, state);
  if (tappedTo) {
    setTap(null);
    setSettingsOpen(false);
    setNewBotOpen(false);
    setImportOpen(false);
    if (tappedTo.name === "task") {
      selectTask(tappedTo);
      setTapped((count) => count + 1);
    } else {
      setSearching(false);
      setPaneSearching(false);
      setUnder(null);
      setRoute(HOME);
    }
  }
  const threadLinks = useMemo(
    () => ({
      ...homeThreadList(state, keptBot),
      open: (link: ThreadLink) =>
        openHomeThread(client.store.get(), keptBot, link, (botId, key) =>
          selectTask({ botId, key }, split ? undefined : route),
        ),
    }),
    [state, keptBot, client, selectTask, split, route],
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
  const another = () => {
    leaveCode();
    setAddressOpen(true);
    setSettingsOpen(false);
    setNewBotOpen(false);
    setRoute(HOME);
    navigateLeft("home");
    setKeptBot(null);
    setSearching(false);
    setPaneSearching(false);
    setListHidden(false);
    setUnder(null);
  };

  const addGateway = () => {
    another();
    setAddressOpen(false);
    setConnectGateways(false);
    setAdding(true);
  };
  const { connection } = state;
  if (!sample && (gatewayStatus.loading || gatewayStatus.problem === "load"))
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          backgroundColor: theme.c.bg,
          padding: S["space-4"],
        }}
      >
        {gatewayStatus.busy ? (
          <ActivityIndicator
            color={theme.c.text}
            accessibilityLabel={engine ? MACHINE_WORDS.loading : "Loading saved gateways"}
          />
        ) : (
          <GatewayFeedback />
        )}
      </View>
    );
  if (connectGateways)
    return (
      <SwipeBack page="connect-gateways" onBack={() => setConnectGateways(false)}>
        <GatewaysPage
          connection={connection}
          onBack={() => setConnectGateways(false)}
          onSwitch={() => {
            setConnectGateways(false);
            setMismatch(null);
            setAddressOpen(false);
          }}
          onAdd={addGateway}
        />
      </SwipeBack>
    );

  // An ended engine session leaves the shell: nothing it holds can be reached again.
  const ended = !!engineSession && connection.error?.code === DEVICE_SESSION_ENDED;
  if (adding || ended || !inShell(state, kept)) {
    const codeAttempt = codeTarget !== null;
    const codeConnecting = codeAttempt && codeTarget !== connection.target;
    const leaveAdd = () => {
      leaveCode();
      setAdding(false);
      setAddressOpen(false);
      // On the engine there is no list of gateways: back to the machine in use.
      if (!engine) setConnectGateways(true);
    };
    const submitted = () => {
      leaveCode();
      setAdding(false);
      setAddressOpen(false);
      setConnectGateways(false);
    };
    const openAddress = () => {
      leaveCode();
      setAddressOpen(true);
    };
    const closeAddress = adding ? leaveAdd : () => setAddressOpen(false);
    const retryCode = codeAttempt
      ? () => {
          setMismatch(null);
          setCodeTarget(null);
          setCodeProblem(null);
        }
      : undefined;
    const cancelCode = codeAttempt ? leaveCode : undefined;
    const openGateways = () => {
      const show = () => {
        leaveCode();
        setConnectGateways(true);
      };
      if (codeAttempt) void setupCodes?.cancel().then(show, () => {});
      else show();
    };
    const gatewayLink = !adding && (
      <>
        {!codeAttempt && <GatewayFeedback removal />}
        {entries.length > 0 && (
          <Button label="Gateways" large onPress={openGateways} testID="connect-gateways" />
        )}
      </>
    );
    const showSetup = () => (
      <Setup
        connection={connection}
        discovery={state.discovery}
        onAnother={another}
        onNewCode={retryCode}
        onCodeBack={cancelCode}
        {...(codeProblem && { codeProblem })}
        onSavedGateway={leaveAdd}
        gatewayLink={gatewayLink}
      />
    );
    const connectScreen = () => {
      if (codeAttempt && codeProblem) return showSetup();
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
          return (
            <Protocol
              connection={connection}
              error={kept!}
              machine={machine}
              onAnother={onAnother}
            />
          );
        return (
          <EngineConnection
            name={machine}
            connection={connection}
            cantReach={engineView === "cant-reach"}
            onAnother={onAnother}
          />
        );
      }
      // Add gateway leaves the old connection in place until the person submits a new choice.
      const view =
        adding && !codeConnecting
          ? addressOpen
            ? "address"
            : "welcome"
          : connectView(state, kept, addressOpen);
      switch (view) {
        case "protocol":
          return (
            <Protocol
              connection={connection}
              error={kept!}
              onAnother={another}
              onNewCode={retryCode}
              onCodeBack={cancelCode}
              gatewayLink={gatewayLink}
            />
          );
        case "pairing":
          return (
            <Pairing
              connection={connection}
              onAnother={another}
              onCodeBack={cancelCode}
              gatewayLink={gatewayLink}
            />
          );
        case "setup":
          return showSetup();
        case "address":
          if (codeConnecting || (codeAttempt && connection.error)) return showSetup();
          if (addressOpen || !codeSource)
            return (
              <Address
                connection={connection}
                adding={adding}
                onBack={closeAddress}
                onSubmitted={submitted}
                gatewayLink={gatewayLink}
              />
            );
          break;
        case "welcome":
          if (codeConnecting) return showSetup();
          break;
      }
      if (codeSource)
        return (
          <SetupCodeEntry
            source={codeSource}
            onBack={leaveCode}
            onConnect={() => setCodeTarget(connection.target)}
            onPaired={submitted}
            onFailure={setCodeProblem}
            onSwipeCancel={endCode}
          />
        );
      return (
        <Welcome
          connection={connection}
          onConnect={openAddress}
          onCode={setCodeSource}
          onBack={adding ? leaveAdd : undefined}
          onSample={
            !adding && !gatewayStatus.busy && entries.length === 0 && !connection.gatewayUrl
              ? openSample
              : undefined
          }
          gatewayLink={gatewayLink}
        />
      );
    };
    const insets = setupWindowInsets(shape);
    const screen = connectScreen();
    const content =
      adding && !codeSource ? (
        <SwipeBack page={addressOpen ? "add-address" : "add-gateway"} onBack={leaveAdd}>
          {screen}
        </SwipeBack>
      ) : codeProblem || codeConnecting ? (
        <SwipeBack page="setup-code-attempt" onBack={endCode}>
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
  if (codeTarget !== null) setCodeTarget(null);
  if (codeProblem) setCodeProblem(null);

  if (left.some((page) => leftPageGone(page, state, visiting ?? null))) navigateLeft("home");
  const keep = settled(route, state);
  if (keep !== route) setRoute(keep);
  const keptUnder = under && settledUnder(under, state);
  if (keptUnder !== under) setUnder(keptUnder);
  // A task a message opened over another chat that the list no longer holds: back to that chat,
  // letting go of its route and of the card it opened at.
  const gone = dropped(route, keptUnder, state);
  if (gone) {
    setRoute(gone);
    setUnder(null);
    setArrive(null);
  }
  const found = current(route, state);
  const bot =
    found.name === "home" || found.name === "all"
      ? undefined
      : state.bots.find((b) => b.id === found.botId);
  const task = routeTask(state, found);
  // A task the list has not sent yet shows its bot's tasks until it arrives.
  const shown = found.name === "task" && !task ? back(found) : found;
  const tasksReturn = chatUnderTaskList(shown);
  const chatUnderTasks = tasksReturn ? routeTask(state, tasksReturn) : undefined;
  const chatUnderTasksKey = chatUnderTasks ? `chat:${chatUnderTasks.key}` : null;
  const show = panesFor(shown, split, searching, workFirst ? left : undefined);
  const beside = duo && (show.chat === "task" || shown.name === "home") && !searching;
  const pushLeft = (page: LeftPage) => {
    setListHidden(false);
    setPaneSearching(false);
    navigateLeft(page);
  };
  const popLeft = () => navigateLeft("back");
  const openBeside =
    beside && task ? (other: Task) => pushLeft({ name: "read", task: other }) : undefined;
  const listBarActive =
    (!beside || !left.length) &&
    !settingsOpen &&
    show.chat !== "task" &&
    !(shown.name === "profile" && shown.page === "files");
  const statusInList = statusPane(show) === "list";
  const splitChat = split && show.chat === "task" && bot !== undefined;
  const hidden = splitChat && !!task && listHidden;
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
  // Each pane keeps its key whichever way the window is split, so folding or
  // unfolding keeps the chat that is open, scrolled where it was.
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
  const listBack = bot ? backFromTaskList(state, shown, bot.id, searching) : HOME;
  const backFromList = () => {
    setSearchAt(null);
    setArrive(null);
    setRoute(listBack);
  };
  const openProfile = (botId: string, fromHome?: true, fromChat?: ProfileRoute["fromChat"]) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    setRoute({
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
  const taskGone = (key: string) => {
    setRoute((now) =>
      now.name === "task" && now.key === key ? (duo ? HOME : afterGone(now, under)) : now,
    );
    setArrive((now) => (now?.key === key ? null : now));
  };
  const botTasks = (
    listedBot: NonNullable<typeof bot>,
    openKey: string | null,
    showMain = false,
  ) => (
    <BotTasks
      state={state}
      bot={listedBot}
      seen={seen}
      now={now}
      openKey={openKey}
      besideChat={split}
      showStatus={statusInList}
      onBack={beside ? popLeft : backFromList}
      backLabel={
        beside
          ? "Back"
          : listBack.name === "task"
            ? `Back to ${listedBot.name}`
            : searching
              ? SEARCH_SCREEN_WORDS.back
              : TASK_WORDS.back
      }
      onOpenMain={
        showMain
          ? () => {
              if (task?.isMain && task.botId === listedBot.id) return;
              setSearchAt(null);
              setArrive(null);
              setUnder(null);
              setRoute(mainRoute(state, listedBot.id, searching ? "search" : undefined));
            }
          : undefined
      }
      onOpenTask={(key) => selectTask({ botId: listedBot.id, key }, shown)}
      onProfile={() => openProfile(listedBot.id)}
      onRoutines={() =>
        setRoute({
          name: "routines",
          botId: listedBot.id,
          id: null,
          target: state.connection.target,
          gatewayId: state.connection.gatewayId,
        })
      }
      onTaskGone={taskGone}
      onOpenBeside={openBeside}
      onNewTask={
        canWrite(state.connection)
          ? () => setRoute((now) => newTask(now, listedBot.id, beside ? "home" : undefined))
          : undefined
      }
    />
  );
  const openBot = (botId: string) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    setRoute(mainRoute(state, botId));
  };
  const newForBot = (botId: string) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    setUnder(null);
    setSearchAt(null);
    setRoute((now) => newTask(now, botId, duo ? "home" : undefined));
  };
  const openWork = (row: WorkRow, from: WorkList) => {
    setSearchAt(null);
    setArrive(null);
    setUnder(null);
    setSearching(false);
    setPaneSearching(false);
    setRoute(
      row.task
        ? {
            ...conversationRoute(state, row.task, from),
            ...("question" in row ? { question: row.question } : {}),
          }
        : { name: "new", botId: row.bot.id, key: null, from },
    );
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
            setUnder(null);
            closeSearch();
            setArrive(null);
            return;
          }
          const other = previous.find((row) => id === `visit:${row.key}`);
          if (other) openWork(other, "home");
        },
      }
    : undefined;
  const showHome = (all: boolean) => (
    <Home
      state={state}
      firstBot={all ? undefined : firstBot}
      seen={seen}
      now={now}
      kept={keptBot}
      selectedKey={
        beside ? (task?.key ?? (shown.name === "new" ? `new:${shown.botId}` : null)) : null
      }
      onTaskGone={taskGone}
      onOpenBeside={openBeside}
      besideChat={split}
      showStatus={statusInList}
      active={show.list === (all ? "all" : "home") && !newBotOpen && !settingsOpen}
      work={
        work
          ? {
              ...work,
              allTasks: all,
              open: (row) => openWork(row, all ? "all" : "home"),
              start: (botId) =>
                setRoute({ name: "new", botId, key: null, from: all ? "all" : "home" }),
              toggle: () =>
                beside ? pushLeft({ name: "all" }) : setRoute(all ? HOME : { name: "all" }),
            }
          : undefined
      }
      onOpenBot={openBot}
      onNewBot={() => setNewBotOpen(true)}
      onProfile={(botId) => openProfile(botId, true)}
      onNewTask={newForBot}
      onSettings={() => setSettingsOpen(true)}
      onSearch={() => (beside ? setPaneSearching(true) : setSearching(true))}
    />
  );
  const home = showHome(false);
  const allTasks = (
    <SwipeBack page="all" left={listLeft} onBack={() => setRoute(HOME)} preview={home}>
      {showHome(true)}
    </SwipeBack>
  );
  const grouped = (
    <ConversationList
      key={paneGateway}
      state={state}
      seen={seen}
      now={now}
      kept={keptBot}
      selectedKey={task?.key ?? null}
      onOpen={selectTask}
      onBack={workFirst ? popLeft : undefined}
      onSearch={() => setPaneSearching(true)}
      onNew={
        canWrite(state.connection) && (bot || (workFirst && state.bots.length))
          ? () => newForBot(bot?.id ?? state.bots[0]!.id)
          : undefined
      }
      onNewTask={newForBot}
      onProfile={(botId) => openProfile(botId)}
      onTaskGone={taskGone}
      onOpenBeside={openBeside}
    />
  );
  const list = beside ? (
    home
  ) : splitChat ? (
    grouped
  ) : show.list === "bot" && bot ? (
    <SwipeBack
      page={JSON.stringify(listBack)}
      left={listLeft}
      onBack={backFromList}
      onPreview={
        listBack.name === "task"
          ? chatUnderTasksKey && !split
            ? showPreview(chatUnderTasksKey)
            : undefined
          : searching
            ? showPreview("search")
            : undefined
      }
      preview={listBack.name === "home" && !searching ? home : undefined}
    >
      {botTasks(bot, task?.key ?? null, split)}
    </SwipeBack>
  ) : show.list === "all" ? (
    allTasks
  ) : show.list === "home" ? (
    home
  ) : null;
  // A result pushes its conversation over Search, which stays mounted for Back.
  const openFromSearch = (target: SearchTarget) => {
    if (target.kind === "bot") {
      setSearchAt(null);
      setKeptBot(keptAfterOpening(state, keptBot, target.botId));
      setRoute(mainRoute(state, target.botId, "search"));
      return;
    }
    setSearchAt(target.kind === "message" ? target : null);
    setRoute(conversationRoute(state, target, "search"));
  };
  const closeSearch = () => {
    setSearching(false);
    setSearchAt(null);
    setRoute(HOME);
  };
  const search = searching && (
    <Search
      state={state}
      kept={keptBot}
      now={now}
      covered={show.list !== "search" || splitChat}
      onCancel={closeSearch}
      onOpen={duo ? selectTask : openFromSearch}
    />
  );
  // "Open in <bot>": that task's chat over this one, at the card of the run its message started.
  const openFromMessage = (target: OpenTarget) => {
    const next = opened(shown, under, conversationRoute(state, target));
    if (next.route === shown) return;
    setSearchAt(null);
    setArrive(
      next.under && target.runId !== null ? { key: target.key, runId: target.runId } : null,
    );
    setUnder(next.under);
    setRoute(next.route);
  };
  // The chat kept under the one on top, while it is there: its listed task, or one just created
  // here that the list doesn't have yet.
  const beneath =
    shown.name === "task" &&
    shown.from === "message" &&
    (under?.name === "task" || under?.name === "new")
      ? under
      : null;
  const routinePlace =
    shown.name === "routines"
      ? shown
      : shown.name === "task" && shown.from === "routines"
        ? shown.routine
        : beneath?.name === "task" && beneath.from === "routines"
          ? beneath.routine
          : null;
  const routineBot = routinePlace && state.bots.find((each) => each.id === routinePlace.botId);
  const routinesVisible = show.chat === "routines";
  const profile = shown.name === "profile" ? shown : (routinePlace?.profile ?? null);
  const profileBot = profile && state.bots.find((each) => each.id === profile.botId);
  const profileKey = profile && `profile:${profile.target}:${profile.botId}`;
  const profileVisible = shown.name === "profile" && shown.page === "overview";
  const beneathBot = beneath && state.bots.find((each) => each.id === beneath.botId);
  const beneathTask = beneath ? routeTask(state, beneath) : undefined;
  const profileChat = profile?.fromChat ? routeTask(state, profile.fromChat) : undefined;
  const keptChat = profileChat ?? beneathTask ?? chatUnderTasks;
  const keptChatBot = profileChat ? profileBot : beneathTask ? beneathBot : bot;
  const coveredKey = keptChat && keptChat.key !== task?.key ? `chat:${keptChat.key}` : null;
  const routineKey =
    routinePlace && routineBot ? `routines:${routinePlace.target}:${routineBot.id}` : null;
  const backPage = backFrom(shown, under);
  const destination = current(backPage, state);
  const backPanes = panesFor(destination, split, searching);
  const fallbackBot =
    destination.name === "bot" && state.bots.find((each) => each.id === destination.botId);
  // In a split, a list beside the chat stays where it is. The chat pane reveals its own destination.
  const chatUnder =
    (beneathTask && coveredKey) ||
    (backPanes.chat === "routines"
      ? routineKey
      : !split && backPanes.list === "search"
        ? "search"
        : null);
  const chatPreview = chatUnder ? null : split ? (
    <NoChat />
  ) : destination.name === "all" ? (
    allTasks
  ) : fallbackBot ? (
    botTasks(fallbackBot, null)
  ) : (
    home
  );
  const onChatBack = () => {
    setPaneSearching(false);
    setSearchAt(null);
    setArrive(null);
    setRoute(backPage);
    if (shown.name === "task" && shown.from === "message") setUnder(null);
  };
  const backSwipe = {
    page: JSON.stringify(backPage),
    left: chatLeft,
    preview: chatPreview,
    ...(chatUnder ? { onPreview: showPreview(chatUnder) } : {}),
  };
  const covered =
    keptChatBot && keptChat && coveredKey ? (
      <Chat
        key={`${keptChat.key}:${tapped}`}
        state={state}
        bot={keptChatBot}
        task={keptChat}
        syncPhase={taskSync.has(keptChat.key) ? "dropped" : "none"}
        now={now}
        duo={shape?.hasHinge === true}
        onBack={() => {}}
        onRead={onRead}
        covered
        backSwipe={{ page: "", left: chatLeft }}
        onTasks={keptChat.isMain && !split ? () => {} : undefined}
        backLabel={searching ? SEARCH_SCREEN_WORDS.back : TASK_WORDS.back}
      />
    ) : null;
  const chatsTask =
    show.chat === "task" &&
    (shown.name === "task" || (shown.name === "new" && shown.key !== null)) &&
    bot &&
    task;
  const chat =
    show.chat === "task" && shown.name === "new" && !shown.key && bot ? (
      <SwipeBack page={`new:${bot.id}`} left={chatLeft} onBack={onChatBack} preview={chatPreview}>
        <NewTask
          key={workFirst ? "new" : bot.id}
          backMenu={backMenu}
          backLabel={
            shown.from === "home"
              ? "Back to Home"
              : shown.from === "all"
                ? "Back to All tasks"
                : undefined
          }
          choices={
            workFirst
              ? newTaskBots(
                  state,
                  (
                    arrangements.get(state.connection.gatewayId) ?? state.sidebar?.prefs
                  )?.pins.flatMap((id) => state.bots.find((bot) => bot.id === id) ?? []) ?? [],
                  null,
                ).bots
              : undefined
          }
          onSwitch={(botId) => setRoute({ ...shown, botId })}
          state={state}
          bot={bot}
          onBack={onChatBack}
          onCreated={(key) => setRoute(created(route, key))}
        />
      </SwipeBack>
    ) : show.chat === "task" && (shown.name === "task" || shown.name === "new") && bot && task ? (
      // Keyed by task: another task beside the list opens at its own end, while
      // folding or unfolding with the same task keeps its view.
      <Chat
        key={`${task.key}:${tapped}`}
        state={state}
        bot={bot}
        task={task}
        syncPhase={taskSync.has(task.key) ? "dropped" : "none"}
        now={now}
        duo={shape?.hasHinge === true}
        // The message Search opened it at is that visit's only: the next opens at the end.
        onBack={onChatBack}
        backMenu={backMenu}
        places={workFirst ? places : undefined}
        resume={shown.from === "home" && !("question" in shown)}
        question={"question" in shown ? shown.question : undefined}
        backSwipe={backSwipe}
        onRead={onRead}
        autoFocus={shown.name === "new"}
        at={searchAt?.key === task.key ? searchAt : null}
        arrive={arrive?.key === task.key ? arrive : null}
        onOpenTask={openFromMessage}
        onProfile={() => openProfile(bot.id, undefined, shown)}
        setupAsk={setupAsks.forTask(task, state)}
        sidebar={splitChat ? { hidden, toggle: toggleList } : undefined}
        onInfo={
          beside
            ? (opened, file) =>
                pushLeft(
                  file ? { name: "file", task, opened, file } : { name: "info", task, opened },
                )
            : undefined
        }
        onTasks={
          task.isMain || split
            ? () => {
                if (beside) return pushLeft({ name: "bot", botId: bot.id });
                setRoute({
                  name: "bot",
                  botId: bot.id,
                  ...(shown.name === "task" ? { returnTo: shown } : {}),
                });
              }
            : undefined
        }
        {...(backPanes.list === "search"
          ? { backLabel: SEARCH_SCREEN_WORDS.back }
          : backPage.name === "all"
            ? { backLabel: "Back to All tasks" }
            : shown.from === "home"
              ? { backLabel: "Back to Home" }
              : shown.name === "task" && shown.from === "routines"
                ? { backLabel: HISTORY_BACK }
                : task.isMain && backPage.name === "home"
                  ? { backLabel: TASK_WORDS.back }
                  : task.isMain && beneathBot
                    ? { backLabel: `Back to ${beneathBot.name}` }
                    : {})}
      />
    ) : show.chat === "none" && show.list !== "search" ? (
      <NoChat />
    ) : null;
  const chatStyle: ViewStyle = {
    ...place("chat"),
    overflow: "hidden",
    ...(split && !layout.atFold && !hidden
      ? { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.c.border }
      : {}),
  };
  const profileUsesRail = verticalBar && listBarActive && list !== null;
  const screens = (
    <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
      {/* While Settings covers the panes, nothing under it keeps controls in the rail. */}
      <VerticalBarScope active={!settingsInline}>
        {[
          // Under what it opened, unseen and untouchable, and out of VoiceOver's reach.
          search && (
            <BackLayer
              key="search"
              // The whole display while the chat pane is empty; the list pane once a result is open beside it.
              style={split && show.chat !== "none" ? place("list") : StyleSheet.absoluteFill}
              shown={show.list === "search" && !splitChat}
              reveal={revealOf("search")}
            >
              <SwipeBack
                page="search"
                left={split && show.chat !== "none" ? listLeft : 0}
                onBack={show.list === "search" ? closeSearch : undefined}
                preview={<View style={place("list")}>{home}</View>}
              >
                {search}
              </SwipeBack>
            </BackLayer>
          ),
          covered && coveredKey && (
            <BackLayer key={coveredKey} style={chatStyle} reveal={revealOf(coveredKey)}>
              <ThreadLinksContext.Provider value={threadLinks}>
                {covered}
              </ThreadLinksContext.Provider>
            </BackLayer>
          ),
          list && (
            <View
              key="list"
              style={place("list")}
              pointerEvents={settingsInline || hidden ? "none" : "auto"}
              accessibilityElementsHidden={settingsInline || hidden}
            >
              <VerticalBarScope active={listBarActive}>
                <BackLayer
                  shown={!paneSearching && (!beside || !left.length)}
                  reveal={revealOf("home")}
                >
                  {list}
                </BackLayer>
                {paneSearching && (
                  <Search
                    besideChat
                    state={state}
                    kept={keptBot}
                    now={now}
                    covered={false}
                    onCancel={() => setPaneSearching(false)}
                    onOpen={selectTask}
                  />
                )}
              </VerticalBarScope>
            </View>
          ),
          ...left.map((page, index) => {
            const previous = left[index - 1]?.name ?? "home";
            const onPreview = showPreview(previous);
            const listed = leftBot(page, state);
            const selected = leftTask(page, state);
            const visible =
              beside && !settingsInline && !hidden && !paneSearching && page === left.at(-1);
            return (
              <BackLayer
                key={`left:${page.name}`}
                style={place("list")}
                shown={visible}
                reveal={revealOf(page.name)}
              >
                <VerticalBarScope active={false}>
                  {page.name === "read" && selected && listed ? (
                    <Chat
                      key={selected.key}
                      state={state}
                      bot={listed}
                      task={selected}
                      now={now}
                      onRead={onRead}
                      onBack={popLeft}
                      backLabel="Back"
                      covered={!visible}
                      backSwipe={{ page: selected.key, left: listLeft, onPreview }}
                    />
                  ) : "opened" in page && selected && listed ? (
                    <TaskInfo
                      key={JSON.stringify([
                        page.task.key,
                        page.name === "file" && page.file.artifactId,
                      ])}
                      attachment={page.name === "file" ? page.file : undefined}
                      opened={page.opened}
                      state={state}
                      bot={listed}
                      task={selected.isMain ? { ...selected, title: listed.name } : selected}
                      transcript={state.transcripts[page.task.key]}
                      left={listLeft}
                      besideChat
                      onClose={popLeft}
                      onPreviewChat={onPreview}
                    />
                  ) : (
                    <SwipeBack
                      page={page.name}
                      left={listLeft}
                      onBack={popLeft}
                      onPreview={onPreview}
                    >
                      {page.name === "all"
                        ? grouped
                        : listed && botTasks(listed, task?.key ?? null, true)}
                    </SwipeBack>
                  )}
                </VerticalBarScope>
              </BackLayer>
            );
          }),
          profile && profileBot && profileKey && sameRoutineGateway(profile, state.connection) && (
            <BackLayer
              key={profileKey}
              style={chatStyle}
              shown={profileVisible}
              reveal={revealOf(profileKey)}
            >
              <BotProfile
                bot={profileBot}
                state={state}
                stamp={profile}
                left={chatLeft}
                rail={profileUsesRail}
                reader={readProfile}
                visible={profileVisible && !settingsOpen && !newBotOpen}
                preview={
                  profileChat ? null : split ? (
                    <NoChat />
                  ) : profile.fromHome ? (
                    home
                  ) : (
                    botTasks(profileBot, null)
                  )
                }
                {...(profileChat && coveredKey ? { onPreview: showPreview(coveredKey) } : {})}
                {...(profile.fromChat ? { backLabel: "Back to chat" } : {})}
                {...(profile.fromHome ? { backLabel: TASK_WORDS.back } : {})}
                onBack={() => setRoute(back({ ...profile, page: "overview" }))}
                onRoutines={() =>
                  setRoute({
                    name: "routines",
                    botId: profile.botId,
                    target: profile.target,
                    gatewayId: profile.gatewayId,
                    id: null,
                    profile,
                  })
                }
                onUsage={() => setRoute({ ...profile, page: "usage" })}
                onFiles={() => setRoute({ ...profile, page: "files" })}
                tasks={{
                  seen,
                  now,
                  onOpen: (key) => selectTask({ botId: profile.botId, key }, profile),
                  onNew: canWrite(state.connection) ? () => newForBot(profile.botId) : undefined,
                  onAll: () => setRoute({ name: "bot", botId: profile.botId }),
                }}
              />
            </BackLayer>
          ),
          shown.name === "profile" && shown.page === "usage" && bot && profileKey && (
            <BackLayer key="profile-usage" style={chatStyle} shown>
              <ProfileUsage
                bot={bot}
                state={state}
                now={now}
                left={chatLeft}
                rail={profileUsesRail}
                onBack={() => setRoute(back(shown))}
                onPreview={showPreview(profileKey)}
              />
            </BackLayer>
          ),
          shown.name === "profile" && shown.page === "files" && bot && profileKey && (
            <BackLayer key="profile-files" style={chatStyle} shown>
              <TaskInfo
                bot={bot}
                state={state}
                opened={shown}
                transcript={undefined}
                left={chatLeft}
                onClose={() => setRoute(back(shown))}
                onPreviewChat={showPreview(profileKey)}
              />
            </BackLayer>
          ),
          routinePlace && routineBot && sameRoutineGateway(routinePlace, state.connection) && (
            <BackLayer
              key={routineKey}
              style={chatStyle}
              shown={routinesVisible}
              reveal={routineKey ? revealOf(routineKey) : null}
            >
              <Routines
                state={state}
                bot={routineBot}
                id={routinePlace.id}
                now={now}
                onBack={() => setRoute(back(routinePlace))}
                {...(routinePlace.profile ? { listBackLabel: "Back to profile" } : {})}
                backSwipe={{
                  page: routinePlace.id ?? "routines",
                  left: chatLeft,
                  preview: routinePlace.profile ? null : split ? (
                    <NoChat />
                  ) : (
                    botTasks(routineBot, null)
                  ),
                  ...(profileKey && routinePlace.id === null
                    ? { onPreview: showPreview(profileKey) }
                    : {}),
                }}
                covered={!routinesVisible}
                onRoutine={(id, botId) =>
                  setRoute({ ...routinePlace, id, ...(botId ? { botId } : {}) })
                }
                onTask={(task) =>
                  setRoute({
                    name: "task",
                    botId: task.botId,
                    key: task.key,
                    from: "routines",
                    routine: routinePlace,
                  })
                }
              />
            </BackLayer>
          ),
          chat && (
            <BackLayer key={chatsTask ? `chat:${chatsTask.key}` : "chat"} style={chatStyle} shown>
              <ThreadLinksContext.Provider value={threadLinks}>{chat}</ThreadLinksContext.Provider>
            </BackLayer>
          ),
        ]}
      </VerticalBarScope>
      {newBotOpen && (
        <NewBotSheet
          state={state}
          draftState={botDraft}
          onClose={() => setNewBotOpen(false)}
          {...(engine &&
            !sample && {
              onImport: () => {
                setNewBotOpen(false);
                setImportOpen(true);
              },
            })}
          onCreated={(botId, ask) => {
            setNewBotOpen(false);
            setupAsks.created(botId, ask);
            openBot(botId);
          }}
        />
      )}
      {importOpen && (
        <ImportSheet
          state={state}
          onClose={(open) => {
            setImportOpen(false);
            if (open !== null) openBot(open);
          }}
        />
      )}
      {show.list === "home" && (
        <Settings
          appearance={appearance}
          state={state}
          now={now}
          visible={settingsOpen}
          layout={layout}
          fullScreen={shape?.hasHinge === true}
          onClose={() => setSettingsOpen(false)}
          onForget={another}
          onAddGateway={addGateway}
          onOpenBot={openBot}
        />
      )}
    </View>
  );
  return <TaskVisit.Provider value={engine ? visit : null}>{screens}</TaskVisit.Provider>;
}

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
    if (runtime.gateways.status().busy || runtime.gateways.store.entries().length > 0) return;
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
      </ThemeContext.Provider>
    </RuntimeContext.Provider>
  );
}
