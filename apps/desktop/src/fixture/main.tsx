// The fixture mode: the real interface on fixed state, with no gateway and no
// host. It is its own Vite entry (vite.fixture.config.ts), so nothing here is
// part of the Electron renderer or the web preview's build.
//
// The address picks what to show:
//   ?scene=main            one of SCENES in bridge-fixture.ts, or of CARD_SCENES in cards.ts
//   &gateway=on            an OpenClaw gateway's read-only pairing instead of this Mac's engine
//   &bot=otto&task=<key>   the bot and task to open (stored as the app stores them)
//   &panel=open            the Work pane
//   &theme=dark            the app's own theme override
//   &pins=clawtrate-main-bot,otto pinned bots, in order (this device's rail arrangement for the gateway)
//   &hidden=marlow         hidden bots
//   &sort=name             the rail's sort order: recent, name or manual
//   &files=loaded          the Work pane's Files states (files.ts), with &checkout=1, &fileload=failed
//   &tab=files             the Work pane's tab
//   &access=admin, &lock=locked, &signin=failed …   accounts (accounts.ts)
//   ?sheet=avatars         every creature in every state at every size (avatars.tsx)
//   &routines=running, &routines=many …            routines (routines.ts)
//   &usage=…, &budget=…, &plimit=…, &uview=usage     usage and budgets (usage.ts)
//   &search=on, &src=…, &routinepage=3 …            search (search.ts)
//   &delshared=1, &delresult=partial …              Delete bot… (bot-delete.ts)
//   &copyresult=attention, &copykept=1 …            Duplicate <Bot> (bot-copy.ts)
//   &long=400                                      Otto's disk task with 400 messages (long-task.ts)
//   &engineupdate=ready, &engineupdate=restarting …  the engine's own update (engine-update.ts)
//   &calls=history, &calls=on, &calls=none         past calls with the task's bot, or none (call-scene.ts)
//   &callspeech=on, &callbot=two …                 a call on scripted listening and voice (call-speech.ts)
//   &speech=words, &languages=several …             Dictate on the scripted speech source (speech.ts)
//   &connections=on, &connections=granted …         Settings' Connections on the engine (connections.ts)
//   &sendchoice=on, &sendchoice=elsewhere         Off or Ask for a bot's email there (connections.ts)
//   &services=linked, &services=confirm …           Slack and Discord in Connections (service-links.ts)
//   &waits=reply, &waits=late …                     what waits from them in the open chat (service-waits.ts)
//   &t3code=on, &t3code=missing …                  T3 Code in Connections (t3code.ts)
//   &mac=run, &mac=turn, &mac=waiting …             Otto using the Mac in the open chat (mac-view.ts)
//   &paired=none, &paired=mac                      the engine lists no paired device, or another Mac
//   &teams=one, &teams=lead-gone …                  Settings' Bot teams on the engine (bot-teams.ts)
//   &apps=filled, &apps=chat …                     apps and their records (apps.ts)
//   ?sheet=app&apps=filled&app=app-workouts        one app by itself, in the whole window

import type { HapticKind, ThermalState } from "@clawtrate/core";
import {
  App,
  AppSurface,
  BridgeProvider,
  requestUsagePage,
  rosterKey,
  rosterScope,
  SendAskOffered,
} from "@clawtrate/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DraftReturn, draftReturn } from "../../../../packages/ui/src/draft-return.ts";
import { AvatarSheet } from "./avatars.tsx";
import { widgetsScene } from "./widgets.ts";
import { appsScene, connected, isAppsScene } from "./apps.ts";
import { answerBudgetEdits, type BudgetAnswer } from "./bot-pages.ts";
import { createFixtureBridge, GATEWAY_ID, GATEWAY_URL, isScene } from "./bridge-fixture.ts";
import { CARD_TASKS, isCardScene } from "./cards.ts";
import { OPEN_BOT, OPEN_TASK } from "./data.ts";
import { fileParams } from "./files.ts";
import { accountParams } from "./accounts.ts";
import { releaseRoutineReads, routineParams } from "./routines.ts";
import { usageParams } from "./usage.ts";
import { skillsParam } from "./skills.ts";
import { FIXTURE_SHORT_BETA, fixtureUpdates } from "./updates.ts";
import { botCopyParams } from "./bot-copy.ts";
import { botDeleteParams } from "./bot-delete.ts";
import { searchParams } from "./search.ts";
import { fixtureNotifications } from "./notifications.ts";
import { engineUpdateScene, isEngineUpdateScene } from "./engine-update.ts";
import { withThemeDesigner } from "./theme-designer.ts";
import { callScene } from "./call-scene.ts";
import { fixtureCallSpeech } from "./call-speech.ts";
import { fixtureSpeech } from "./speech.ts";
import { botTeamsScene, isBotTeamsScene } from "./bot-teams.ts";
import { connectionsScene, isConnectionsScene } from "./connections.ts";
import { isServicesScene, servicesSay, servicesScene, servicesStep } from "./service-links.ts";
import { isWaitsScene, waitsScene, waitsStep } from "./service-waits.ts";
import { isT3CodeScene, t3CodeScene } from "./t3code.ts";
import { isMacScene, macScene } from "./mac-view.ts";
import { keepCaptionColor } from "../renderer/caption-color.ts";
import { followComputerKeys } from "../renderer/computer-keys.ts";
import { dispatchMenuShortcut } from "../renderer/menu-shortcut.ts";
import { drawsOwnTitleRow, OWN_TITLE_ROW } from "../title-row.ts";
import { menuKeys } from "../window-keys.ts";

const params = new URLSearchParams(location.search);

/** Write the selection the way the app stores it, before it first renders. */
function seedPreferences() {
  const write = (key: string, value: string) => {
    try {
      localStorage.setItem(`clawtrate.${key}`, value);
    } catch {
      // Storage may be unavailable; the app then opens its defaults.
    }
  };
  let stored: string | null = null;
  try {
    stored = localStorage.getItem("clawtrate.bot");
  } catch {
    // As above.
  }
  // A card scene opens its own task unless the address names one.
  const card = isCardScene(params.get("scene"))
    ? params.get("scene")!.startsWith("received") || params.get("scene") === "t3-heard"
      ? CARD_TASKS.marlow
      : CARD_TASKS.otto
    : null;
  const bot = params.get("bot") ?? card?.botId ?? (stored === null ? OPEN_BOT : null);
  const task =
    params.get("task") ?? card?.key ?? (bot === OPEN_BOT && !params.has("bot") ? OPEN_TASK : null);
  if (bot) write("bot", bot);
  if (bot && task) write("tasks", JSON.stringify({ [bot]: task }));
  const panel = params.get("panel");
  if (panel === "open" || panel === "closed") write("panel", panel);
  const tab = params.get("tab");
  if (tab) write("workTab", tab);
  const list = (name: string) => params.get(name)?.split(",").filter(Boolean);
  if (params.has("pins") || params.has("hidden") || params.has("sort")) {
    // Kept per gateway, under the fixture gateway's identity.
    write(
      rosterKey(rosterScope({ gatewayId: GATEWAY_ID, gatewayUrl: GATEWAY_URL })!),
      JSON.stringify({
        pinned: list("pins") ?? [],
        hidden: list("hidden") ?? [],
        sort: params.get("sort") ?? "recent",
        manual: list("order") ?? [],
      }),
    );
  }
}

seedPreferences();
document.documentElement.dataset.host = "web";
// The Mac app's hidden title bar, at the zoom `zoom` names: the viewport stands for the window's
// size in points divided by it.
if (params.get("host") === "mac") {
  document.documentElement.dataset.host = "desktop";
  document.documentElement.dataset.platform = "darwin";
  document.documentElement.style.setProperty("--window-zoom", params.get("zoom") ?? "1");
}
// The Windows app's title row (`host=windows`) at the zoom `zoom` names: its caption buttons,
// 137 × 40 DIP at the right as Chromium reports them, in CSS px as env(titlebar-area-*) gives them;
// `caption=left` for a window laid out right to left, which has them at the left, and
// `caption=system` for a window whose env() is left to say. The Linux app's (`host=linux`) is the
// same row, with the minimize, maximize and close buttons Electron draws for GTK's default layout:
// 113 × 40 DIP at the right, as Chromium reported them for a window under Xvfb. There
// `caption=left` stands for a desktop that puts them at the left. `fullScreen=true` opens in full
// screen, where Windows still gives the buttons' place and Linux gives none, so env() is left to
// say there. `windowFullScreen` enters and leaves it, as the main process tells the page. Each
// request for the window's menu is kept in `windowMenus`. The window's own watch on F10 and Alt,
// before the page (main/index.ts), is the first listener here, and opens the menu where the window
// does: under the brand, or at the row's foot where no brand is shown. The caption buttons' colour
// is named in the theme-color meta tag, as the app names it.
const windowMenus: { x: number; y: number; keyboard: boolean }[] = [];
const windowMenu = {
  open: (at: (typeof windowMenus)[number]) => void windowMenus.push(at),
};
let captionPlace = (_full: boolean) => {};
const windowFullScreen = (full: boolean) => {
  document.documentElement.toggleAttribute("data-full-screen", full);
  captionPlace(full);
};
const host = params.get("host");
const ownRowPlatform = host === "windows" ? "win32" : host === "linux" ? "linux" : null;
const ownRow = ownRowPlatform !== null && drawsOwnTitleRow(ownRowPlatform);
if (ownRow) {
  const zoom = Number(params.get("zoom") ?? "1");
  const caption = params.get("caption");
  const width = host === "linux" ? 113 : 137;
  const root = document.documentElement;
  root.dataset.host = "desktop";
  root.dataset.platform = ownRowPlatform;
  root.toggleAttribute(OWN_TITLE_ROW, true);
  root.style.setProperty("--window-zoom", String(zoom));
  keepCaptionColor();
  if (caption !== "system") {
    root.style.setProperty("--titlebar-area-x", `${caption === "left" ? width / zoom : 0}px`);
    root.style.setProperty("--titlebar-area-width", `calc(100vw - ${width / zoom}px)`);
    root.style.setProperty("--titlebar-area-height", `${40 / zoom}px`);
  }
  if (host === "linux") {
    // The place as it is on entering full screen, given back on leaving.
    const names = ["--titlebar-area-x", "--titlebar-area-width", "--titlebar-area-height"];
    let kept: [string, string][] | null = null;
    captionPlace = (full) => {
      if (full && !kept) {
        kept = names.map((name) => [name, root.style.getPropertyValue(name)]);
        for (const name of names) root.style.removeProperty(name);
      } else if (!full && kept) {
        for (const [name, value] of kept) if (value) root.style.setProperty(name, value);
        kept = null;
      }
    };
  }
  windowFullScreen(params.get("fullScreen") === "true");
  let computerKeys = false;
  followComputerKeys((focused) => {
    computerKeys = focused;
  });
  const keys = menuKeys();
  const watch = (type: "keyDown" | "keyUp") => (event: KeyboardEvent) => {
    const key = {
      type,
      key: event.key,
      isAutoRepeat: event.repeat,
      isComposing: event.isComposing,
      shift: event.shiftKey,
      control: event.ctrlKey,
      alt: event.altKey,
      meta: event.metaKey,
    };
    if (!keys.press(key)) return;
    if (key.key === "F10" && computerKeys) return;
    // The window keeps the key from the page.
    event.preventDefault();
    event.stopImmediatePropagation();
    const box = document.querySelector(".titlebar .window-menu")?.getBoundingClientRect();
    windowMenu.open(
      box?.width
        ? { x: box.left, y: box.bottom, keyboard: true }
        : { x: 0, y: 40 / zoom, keyboard: true },
    );
  };
  window.addEventListener("keydown", watch("keyDown"), true);
  window.addEventListener("keyup", watch("keyUp"), true);
  window.addEventListener("pointerdown", keys.forget, true);
  window.addEventListener("blur", keys.forget);
}
const sceneName = params.get("scene");
const bridge = createFixtureBridge(isScene(sceneName) ? sceneName : "main", {
  desktopUpdates: fixtureUpdates(params),
  files: fileParams(params),
  accounts: accountParams(params),
  routines: routineParams(params),
  usage: usageParams(params),
  skills: skillsParam(params),
  botDelete: botDeleteParams(params),
  botCopy: botCopyParams(params),
  search: searchParams(params),
  long: Number(params.get("long") ?? 0),
  unnamedContext: params.get("context") === "unnamed",
  phone: params.get("phone"),
  other: params.get("other"),
  background: params.get("background"),
  backgroundAnswer: params.get("backgroundanswer"),
  engine: params.get("engine") === "on",
  platform: params.get("platform"),
  gateway: params.get("gateway") === "on",
  briefs: params.get("briefs") === "on",
  briefTurnOn: params.get("briefon"),
  wifi: params.get("wifi"),
  tailscale: params.get("tailscale"),
  gatewayName: params.get("gatewayName"),
  showGatewayBot: params.get("gatewaybot") === "on",
  paired: params.get("paired"),
  taskModel: params.get("taskmodel"),
  desktopPictures: params.get("pictures") === "desktop",
  desktopHanded: params.get("handed") === "desktop",
});
if (params.has("hold")) bridge.hold();
// The theme designer's subscriptions and answers (`designer=on`): no other scene has them.
const designer =
  params.get("designer") === "on"
    ? withThemeDesigner(bridge, params.get("illustration"), params.get("designerimages") !== "off")
    : null;
// A Beta build numbered with three numbers runs that number, as its host says.
if (params.get("buildTrack") === "nightly" && params.get("short") === "1")
  bridge.info = { ...bridge.info, version: FIXTURE_SHORT_BETA, runningTrack: "nightly" };
// System notifications as the desktop host has them (`notify=on`, `system-off`, `bot-off`,
// `quiet`, `task-on`, `task-off`, `paused`, `failing`).
const notifications = fixtureNotifications(params.get("notify"), () => {
  const state = bridge.getState();
  const key = params.get("task") ?? OPEN_TASK;
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === key);
  const gatewayId = state.connection.gatewayId;
  return task?.sessionId && gatewayId
    ? { gatewayId, taskKey: task.key, sessionId: task.sessionId }
    : null;
});
if (notifications) bridge.notifications = notifications;
// Trackpad feedback, asked for as a Mac's host is: each moment is kept, in order, for checks.
const haptics: HapticKind[] = [];
bridge.haptic = (kind) => void haptics.push(kind);
// The chat the page last said is on screen, as a Mac's host is told it.
let chatOnScreen: string | null = null;
bridge.chatOnScreen = (key) => void (chatOnScreen = key);
// The Mac's thermal state, as a check sets it with `clawtrateThermal(state)`: nominal at first.
const thermal = {
  state: "nominal" as ThermalState,
  listeners: new Set<(state: ThermalState) => void>(),
};
bridge.onThermalState = (listener) => {
  thermal.listeners.add(listener);
  listener(thermal.state);
  return () => void thermal.listeners.delete(listener);
};
const setThermal = (state: ThermalState) => {
  thermal.state = state;
  for (const listener of thermal.listeners) listener(state);
};
// Low Power Mode, as a check sets it with `clawtrateLowPower(on)`: off at first.
const lowPower = { on: false, listeners: new Set<(on: boolean) => void>() };
bridge.onLowPower = (listener) => {
  lowPower.listeners.add(listener);
  listener(lowPower.on);
  return () => void lowPower.listeners.delete(listener);
};
const setLowPower = (on: boolean) => {
  lowPower.on = on;
  for (const listener of lowPower.listeners) listener(on);
};
// What macOS has given Clawtrate, only where the address says: `mac-permissions=recording` is one of the two.
const given = params.get("mac-permissions");
const panesOpened: string[] = [];
if (given !== null)
  bridge.macPermissions = {
    read: async () => ({
      recording: given.includes("recording"),
      accessibility: given.includes("accessibility"),
    }),
    open: (permission) => void panesOpened.push(permission),
  };
// Dictate's scripted speech source, only where the address asks for it: no microphone otherwise.
const speech = fixtureSpeech(params);
if (speech) bridge.speech = speech;
// A call's scripted listening and voice, only where the address asks for them.
const callSpeech = fixtureCallSpeech(params, bridge);
// "Show sessions from other tools" on, for checks of what it lists (F-563, F-193).
if (params.get("others") === "show")
  bridge.setState((state) => ({ ...state, showOtherToolSessions: true }));
// What `tools.effective` says of `sessions_spawn` for every task shown (#532): `starttasks=yes`,
// `no` (excluded, with the gateway's reason) or `noreason` (excluded, with none).
const startTasks = params.get("starttasks");
if (startTasks === "yes" || startTasks === "no" || startTasks === "noreason")
  bridge.setState((state) => ({
    ...state,
    transcripts: Object.fromEntries(
      Object.entries(state.transcripts).map(([key, transcript]) => [
        key,
        {
          ...transcript,
          startTasks:
            startTasks === "yes"
              ? { can: true, reason: null }
              : { can: false, reason: startTasks === "no" ? "Not included in tools.allow" : null },
        },
      ]),
    ),
  }));
// The engine's own update (F-790): Devbox's engine behind the app, at the step `engineupdate=` names.
const engineScene = params.get("engineupdate");
if (isEngineUpdateScene(engineScene))
  bridge.setState((state) => engineUpdateScene(engineScene, state));
// The engine owner's Google accounts in Settings' Connections (`connections=`).
const connectionsName = params.get("connections");
if (isConnectionsScene(connectionsName))
  bridge.setState((state) => connectionsScene(connectionsName, state, params));
// Slack and Discord there (`services=`), offered by the fixture's engine, which answers as
// `servicesay=` says.
servicesSay(params.get("servicesay"));
const servicesName = params.get("services");
if (isServicesScene(servicesName)) bridge.setState((state) => servicesScene(servicesName, state));
// What waits from them for the person in the open task (`waits=`).
const waitsName = params.get("waits");
if (isWaitsScene(waitsName)) bridge.setState((state) => waitsScene(waitsName, state, Date.now()));
const t3CodeName = params.get("t3code");
if (isT3CodeScene(t3CodeName)) bridge.setState((state) => t3CodeScene(t3CodeName, state));
// The engine's bot teams in Settings (`teams=`).
const teamsName = params.get("teams");
if (isBotTeamsScene(teamsName)) bridge.setState((state) => botTeamsScene(teamsName, state));
const widgetsName = params.get("widgets");
if (widgetsName) bridge.setState((state) => widgetsScene(widgetsName, state, Date.now()));
// The engine's apps (`apps=`).
const appsName = params.get("apps");
if (isAppsScene(appsName)) bridge.setState((state) => appsScene(appsName, state, Date.now()));
// Past calls with the open task's bot (`calls=`), on an engine that keeps them; `none` offers none.
if (params.has("calls"))
  bridge.setState((state) =>
    callScene(params.get("calls"), state, params.get("task") ?? OPEN_TASK, Date.now()),
  );
// Otto on the Mac, in the open chat (`mac=`).
const macName = params.get("mac");
if (isMacScene(macName)) macScene(bridge, macName, params.get("macon") === "paired");
// Otto's Usage page in the Work pane's Settings tab, with the budget form open for `budget=invalid`.
if (params.get("uview") === "usage")
  requestUsagePage(params.get("bot") ?? OPEN_BOT, params.get("budget") === "invalid");
// For tests and manual checks: change the state from the console.
Object.assign(window, {
  clawtrateFixture: bridge,
  // The next step of the engine that links Slack and Discord (service-links.ts).
  clawtrateServices: (step: Parameters<typeof servicesStep>[0]) =>
    bridge.setState((state) => servicesStep(step, state)),
  // What happens to it without a press here (service-waits.ts).
  clawtrateWaits: (step: Parameters<typeof waitsStep>[0]) =>
    bridge.setState((state) => waitsStep(step, state)),
  // Whether an app's engine is there, from now on (apps.ts).
  clawtrateConnected: (up: boolean) => bridge.setState((state) => connected(up, state)),
  // The bot's answer to edits sent on `page-budget`'s page (bot-pages.ts).
  clawtrateBudgetEdits: (answer: BudgetAnswer) =>
    bridge.setState((state) => answerBudgetEdits(state, answer, Date.now())),
  clawtrateDesigner: designer,
  releaseRoutineReads,
  clawtrateNotifications: notifications,
  clawtrateHaptics: haptics,
  clawtrateChatOnScreen: () => chatOnScreen,
  clawtrateThermal: setThermal,
  clawtrateLowPower: setLowPower,
  clawtratePanesOpened: panesOpened,
  clawtrateSpeech: speech,
  clawtrateCallSpeech: callSpeech?.speech ?? null,
  clawtrateVoice: callSpeech?.voice ?? null,
  windowMenus,
  windowMenuShortcut: dispatchMenuShortcut,
  windowFullScreen,
});

// Stand in for the one-use desktop note across a real page reload.
const returning =
  params.get("draftReturn") === "on"
    ? draftReturn({
        async take() {
          const value = sessionStorage.getItem("draft-place");
          sessionStorage.removeItem("draft-place");
          return JSON.parse(value ?? "null");
        },
        async save(place) {
          if (place) sessionStorage.setItem("draft-place", JSON.stringify(place));
          else sessionStorage.removeItem("draft-place");
          return true;
        },
      })
    : null;
if (returning)
  bridge.setState((state) => ({
    ...state,
    botHomeId: "fixture",
    connection: { ...state.connection, pairingId: "test" },
  }));
const appShown = bridge.getState().apps?.find(({ id }) => id === params.get("app"));
// A sheet has no app around it to apply the theme from the address.
if (params.has("sheet")) document.documentElement.dataset.theme = params.get("theme") ?? "dark";
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BridgeProvider bridge={bridge}>
      {params.get("sheet") === "avatars" ? (
        <AvatarSheet />
      ) : params.get("sheet") === "app" && appShown ? (
        <div
          className="app"
          style={{ display: "grid", gridTemplate: "auto minmax(0, 1fr) / 1fr", height: "100dvh" }}
        >
          <h1 style={{ margin: 0, padding: "14px 24px 0", font: "600 17px var(--font-ui)" }}>
            {appShown.name}
          </h1>
          <AppSurface app={appShown} trial={params.has("trial") ? 2 : undefined} />
        </div>
      ) : (
        <SendAskOffered value={params.has("sendchoice")}>
          <DraftReturn.Provider value={returning}>
            <App
              info={bridge.info}
              onUnreadCount={(count) => (bridge.badge = count)}
              windowMenu={ownRow ? windowMenu : undefined}
            />
          </DraftReturn.Provider>
        </SendAskOffered>
      )}
    </BridgeProvider>
  </StrictMode>,
);
