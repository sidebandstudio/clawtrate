// The app: the connection screens until the gateway's bots have loaded, then
// Home, a bot's task list and a task's chat or a new one, with Settings as a
// sheet, and Search pushed over Home from its top right. The shell stays up
// through every reconnect once it has something to show. One screen shows at a
// time, except on iPhone Duo unfolded, where the list and the chat share the
// window (presentation/panes.ts). Search stays mounted under what it opened, so
// Back finds its query, scope, results and scroll as they were; so does a chat under the task its
// Messaged card opened, so Back finds it where it was, the card still open.

import type { ConnectionError } from "@clawtrate/core";
import { canWrite } from "../../../packages/ui/src/access.ts";
import { useEffect, useState } from "react";
import { StatusBar, StyleSheet, useColorScheme, View, type ViewStyle } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BotProfile, ProfileUsage } from "./screens/BotProfile.tsx";
import { TaskInfo } from "./screens/TaskInfo.tsx";
import { createProfileReader } from "./profile-read.ts";
import { BotTasks } from "./screens/BotTasks.tsx";
import { Routines } from "./screens/Routines.tsx";
import { HISTORY_BACK } from "./presentation/routines.ts";
import { Chat, NoChat } from "./screens/Chat.tsx";
import { Address, Pairing, Protocol, Setup, Welcome } from "./screens/Connect.tsx";
import { Home } from "./screens/Home.tsx";
import { NewTask } from "./screens/NewTask.tsx";
import { Search, type SearchTarget } from "./screens/Search.tsx";
import { Settings } from "./screens/Settings.tsx";
import { BackLayer, SwipeBack, type BackReveal } from "./components/SwipeBack.tsx";
import type { OpenTarget } from "./components/MessagedCard.tsx";
import {
  afterGone,
  back,
  backFrom,
  connectView,
  created,
  current,
  dropped,
  HOME,
  inShell,
  keptMismatch,
  newTask,
  opened,
  panesFor,
  settled,
  settledUnder,
  startedTask,
  sameRoutineGateway,
  type Route,
} from "./navigation.ts";
import { panes } from "./presentation/panes.ts";
import { TASK_WORDS } from "./presentation/summary.ts";
import { SEARCH_SCREEN_WORDS } from "./presentation/search.ts";
import { keptAfterOpening } from "./lists.ts";
import { READS_STORE } from "./reads-store.ts";
import { usePhoneReads } from "./reads.ts";
import { RuntimeContext, startRuntime, useClawtrateState, useRuntime } from "./runtime.ts";
import { useSwitcherProbe } from "./switcher-probe.ts";
import { ThemeContext, themeFor, useTheme } from "./theme/index.ts";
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

function Screens() {
  const state = useClawtrateState();
  const now = useMinuteClock();
  const theme = useTheme();
  const shape = useWindowShape();
  const [route, setRoute] = useState<Route>(HOME);
  const [readProfile] = useState(createProfileReader);
  const [addressOpen, setAddressOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mismatch, setMismatch] = useState<ConnectionError | null>(null);
  // What this phone has read, by gateway: the gateway's unread marks need write to change.
  const { seen, onRead } = usePhoneReads(state, READS_STORE, useRuntime().reads);
  // The bot kept on Home: the gateway's own bot, opened while the rule left it out, stays until
  // the person opens another bot, as on the desktop (F-562, `keptAfterOpening`).
  const [keptBot, setKeptBot] = useState<string | null>(null);
  // Search in the stack over Home, and the message it last opened, for that task's chat.
  const [searching, setSearching] = useState(false);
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

  const another = () => {
    setMismatch(null);
    setAddressOpen(true);
    setSettingsOpen(false);
    setRoute(HOME);
    setKeptBot(null);
    setSearching(false);
    setUnder(null);
  };

  if (!inShell(state, kept)) {
    const { connection } = state;
    switch (connectView(state, kept, addressOpen)) {
      case "protocol":
        return <Protocol connection={connection} error={kept!} onAnother={another} />;
      case "pairing":
        return <Pairing connection={connection} onAnother={another} />;
      case "setup":
        return <Setup connection={connection} discovery={state.discovery} onAnother={another} />;
      case "address":
        return <Address connection={connection} onBack={() => setAddressOpen(false)} />;
      case "welcome":
        return <Welcome connection={connection} onConnect={() => setAddressOpen(true)} />;
    }
  }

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
  const bot = found.name === "home" ? undefined : state.bots.find((b) => b.id === found.botId);
  const task =
    found.name === "task"
      ? (state.tasksByBot[found.botId] ?? []).find((t) => t.key === found.key)
      : // Created here and not listed yet (`current`): its chat shows it until the list has it.
        found.name === "new" && found.key
        ? startedTask(found.botId, found.key)
        : undefined;
  // A task the list has not sent yet shows its bot's tasks until it arrives.
  const shown = found.name === "task" && !task ? back(found) : found;
  const layout = panes(shape);
  const show = panesFor(shown, layout.kind === "split", searching);
  // Each pane keeps its key whichever way the window is split, so folding or
  // unfolding keeps the chat that is open, scrolled where it was.
  const place = (pane: "list" | "chat"): ViewStyle =>
    layout.kind === "split"
      ? { position: "absolute", top: 0, bottom: 0, left: layout[pane].x, width: layout[pane].width }
      : StyleSheet.absoluteFill;
  const split = layout.kind === "split";
  const listLeft = split ? layout.list.x : 0;
  const chatLeft = split ? layout.chat.x : 0;
  const backFromList = () => setRoute(HOME);
  const openProfile = (botId: string, fromHome?: true) => {
    setKeptBot(keptAfterOpening(state, keptBot, botId));
    setRoute({
      name: "profile",
      botId,
      page: "overview",
      ...(fromHome ? { fromHome } : {}),
      target: state.connection.target,
      gatewayId: state.connection.gatewayId,
    });
  };
  const botTasks = (listedBot: NonNullable<typeof bot>, openKey: string | null) => (
    <BotTasks
      state={state}
      bot={listedBot}
      seen={seen}
      now={now}
      openKey={openKey}
      onBack={backFromList}
      {...(searching ? { backLabel: SEARCH_SCREEN_WORDS.back } : {})}
      onProfile={() => openProfile(listedBot.id)}
      onOpenTask={(key) => setRoute({ name: "task", botId: listedBot.id, key })}
      onRoutines={() =>
        setRoute({
          name: "routines",
          botId: listedBot.id,
          id: null,
          target: state.connection.target,
          gatewayId: state.connection.gatewayId,
        })
      }
      // Archived or deleted here, its chat closes for good: a Restore doesn't reopen it.
      onTaskGone={(key) => {
        setRoute((now) => (now.name === "task" && now.key === key ? afterGone(now, under) : now));
        setArrive((now) => (now?.key === key ? null : now));
      }}
      onNewTask={
        canWrite(state.connection) ? () => setRoute((now) => newTask(now, listedBot.id)) : undefined
      }
    />
  );
  const home = (
    <Home
      state={state}
      seen={seen}
      now={now}
      kept={keptBot}
      onOpenBot={(botId) => {
        setKeptBot(keptAfterOpening(state, keptBot, botId));
        setRoute({ name: "bot", botId });
      }}
      onProfile={(botId) => openProfile(botId, true)}
      onNewTask={(botId) => {
        setKeptBot(keptAfterOpening(state, keptBot, botId));
        setRoute((now) => newTask(now, botId));
      }}
      onSettings={() => setSettingsOpen(true)}
      onSearch={() => setSearching(true)}
    />
  );
  const list =
    show.list === "bot" && bot ? (
      <SwipeBack
        page={bot.id}
        left={listLeft}
        onBack={backFromList}
        onPreview={searching ? showPreview("search") : undefined}
        preview={searching ? null : home}
      >
        {botTasks(bot, show.chat === "task" && shown.name === "task" ? shown.key : null)}
      </SwipeBack>
    ) : show.list === "home" ? (
      home
    ) : null;
  // A result pushes its place over Search: a bot's tasks, or a task's chat that goes Back to it.
  const openFromSearch = (target: SearchTarget) => {
    if (target.kind === "bot") {
      setSearchAt(null);
      setKeptBot(keptAfterOpening(state, keptBot, target.botId));
      setRoute({ name: "bot", botId: target.botId });
      return;
    }
    setSearchAt(target.kind === "message" ? target : null);
    setRoute({ name: "task", botId: target.botId, key: target.key, from: "search" });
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
      covered={show.list !== "search"}
      onCancel={closeSearch}
      onOpen={openFromSearch}
    />
  );
  // "Open in <bot>": that task's chat over this one, at the card of the run its message started.
  const openFromMessage = (target: OpenTarget) => {
    const next = opened(shown, under, target);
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
  const beneathKey = beneath?.key ?? null;
  const beneathTask =
    beneath && beneathKey !== null
      ? ((state.tasksByBot[beneath.botId] ?? []).find((t) => t.key === beneathKey) ??
        (beneath.name === "new" ? startedTask(beneath.botId, beneathKey) : undefined))
      : undefined;
  const coveredKey =
    beneathTask && beneathTask.key !== task?.key ? `chat:${beneathTask.key}` : null;
  const routineKey =
    routinePlace && routineBot ? `routines:${routinePlace.target}:${routineBot.id}` : null;
  const backPage = backFrom(shown, under);
  const destination = current(backPage, state);
  const backPanes = panesFor(destination, split, searching);
  const fallbackBot =
    destination.name === "bot" && state.bots.find((each) => each.id === destination.botId);
  // In a split, a list beside the chat stays where it is. The chat pane reveals its own destination.
  const chatUnder =
    coveredKey ??
    (backPanes.chat === "routines"
      ? routineKey
      : !split && backPanes.list === "search"
        ? "search"
        : null);
  const chatPreview = chatUnder ? null : split ? (
    <NoChat />
  ) : fallbackBot ? (
    botTasks(fallbackBot, null)
  ) : (
    home
  );
  const onChatBack = () => {
    setSearchAt(null);
    setArrive(null);
    setRoute(backPage);
    setUnder(null);
  };
  const backSwipe = {
    page: JSON.stringify(backPage),
    left: chatLeft,
    preview: chatPreview,
    ...(chatUnder ? { onPreview: showPreview(chatUnder) } : {}),
  };
  const covered =
    beneath && beneathBot && beneathTask && beneathTask.key !== task?.key ? (
      <Chat
        key={beneathTask.key}
        state={state}
        bot={beneathBot}
        task={beneathTask}
        now={now}
        onBack={() => {}}
        onRead={onRead}
        covered
        backSwipe={{ page: "", left: chatLeft }}
        {...(beneath.name === "task" && beneath.from === "search"
          ? { backLabel: SEARCH_SCREEN_WORDS.back }
          : {})}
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
          key={`new:${bot.id}`}
          state={state}
          bot={bot}
          onBack={onChatBack}
          onCreated={(key) => setRoute(created(route, key))}
        />
      </SwipeBack>
    ) : show.chat === "task" && (shown.name === "task" || shown.name === "new") && bot && task ? (
      // Keyed by task: another task beside the list opens at its own start, while
      // folding or unfolding with the same task keeps its view.
      <Chat
        key={task.key}
        state={state}
        bot={bot}
        task={task}
        now={now}
        // The message Search opened it at is that visit's only: the next opens at the start.
        onBack={onChatBack}
        backSwipe={backSwipe}
        onRead={onRead}
        autoFocus={shown.name === "new"}
        at={searchAt?.key === task.key ? searchAt : null}
        arrive={arrive?.key === task.key ? arrive : null}
        onOpenTask={openFromMessage}
        {...(shown.name === "task" && shown.from === "search"
          ? { backLabel: SEARCH_SCREEN_WORDS.back }
          : shown.name === "task" && shown.from === "routines"
            ? { backLabel: HISTORY_BACK }
            : {})}
      />
    ) : show.chat === "none" ? (
      <NoChat />
    ) : null;
  const chatStyle: ViewStyle = {
    ...place("chat"),
    overflow: "hidden",
    ...(split && !layout.atFold
      ? { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.c.border }
      : {}),
  };
  return (
    <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
      {[
        // Under what it opened, unseen and untouchable, and out of VoiceOver's reach.
        search && (
          <BackLayer
            key="search"
            style={place("list")}
            shown={show.list === "search"}
            reveal={revealOf("search")}
          >
            <SwipeBack
              page="search"
              left={listLeft}
              onBack={show.list === "search" ? closeSearch : undefined}
              preview={home}
            >
              {search}
            </SwipeBack>
          </BackLayer>
        ),
        list && (
          <View key="list" style={place("list")}>
            {list}
          </View>
        ),
        covered && coveredKey && (
          <BackLayer key={coveredKey} style={chatStyle} reveal={revealOf(coveredKey)}>
            {covered}
          </BackLayer>
        ),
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
              reader={readProfile}
              visible={profileVisible}
              preview={split ? <NoChat /> : profile.fromHome ? home : botTasks(profileBot, null)}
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
              onRoutine={(id) => setRoute({ ...routinePlace, id })}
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
            {chat}
          </BackLayer>
        ),
      ]}
      {show.list === "home" && (
        <Settings
          state={state}
          now={now}
          visible={settingsOpen}
          layout={layout}
          fullScreen={shape?.hasHinge === true}
          onClose={() => setSettingsOpen(false)}
          onForget={another}
        />
      )}
    </View>
  );
}

export function App({ switcherProbePort }: { switcherProbePort?: number }) {
  useSwitcherProbe(switcherProbePort);
  const [runtime] = useState(startRuntime);
  const scheme = useColorScheme();
  const theme = themeFor(scheme);
  return (
    <RuntimeContext.Provider value={runtime}>
      <ThemeContext.Provider value={theme}>
        <SafeAreaProvider>
          <StatusBar barStyle={theme.scheme === "dark" ? "light-content" : "dark-content"} />
          <WindowShapeProvider>
            <Screens />
          </WindowShapeProvider>
        </SafeAreaProvider>
      </ThemeContext.Provider>
    </RuntimeContext.Provider>
  );
}
