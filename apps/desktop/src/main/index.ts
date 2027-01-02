// Electron main process: hosts the core client and serves state to the renderer over IPC.

import {
  appExportParts,
  isAppKey,
  batchSnapshots,
  type BridgeCommand,
  type BridgeSession,
  diffState,
  parseBridgeCommand,
  readWorkInvitation,
  type LocalWorkRequest,
  crossedRefusal,
  type ClawtrateState,
  type ClockStyle,
  CONNECTION_CHANGED,
  FILE_NOT_KEPT,
  type HandedFilesSaveResult,
  type HandedSaveResult,
  offersDeviceCode,
  type HostInfo,
  MAX_HANDED_FILES,
  NOT_OPEN_IN_VIEW,
  OPEN_LINK,
  PendingSaves,
  RECORDING_DRAFT,
  type WorkFilePlace,
} from "@clawtrate/core";
import {
  app,
  autoUpdater,
  BaseWindow,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  Menu,
  MessageChannelMain,
  nativeTheme,
  net,
  Notification,
  type WebFrameMain,
  nativeImage,
  safeStorage,
  systemPreferences,
  powerMonitor,
  powerSaveBlocker,
  screen,
  session,
  shell,
  utilityProcess,
  type WebContents,
  webContents as allWebContents,
} from "electron";
import {
  fileTooLarge,
  NotAvailable,
  type EngineClient,
  type HostClient,
} from "@clawtrate/engine-client";
import { CALLS } from "@clawtrate/engine/calls";
import { botComputer } from "@clawtrate/engine/computer";
import {
  acceptComputer,
  appComputer,
  installedComputer,
  macPermissions,
  openPermission,
} from "@clawtrate/engine/mac";
import { MAX_SENT_FILE_BYTES } from "@clawtrate/engine/wire";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { link, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AT_CHAT_MS, followAtChat } from "./at-chat.ts";
import { applyTaskBadge, dotBitmap, parseBadgeCount } from "./badge.ts";
import { dockCount, type DockCount } from "./dock-count.ts";
import { lookUpBy } from "./look-up.ts";
import { lostWords } from "./lost-words.ts";
import { watchLowPower } from "./low-power.ts";
import { dictateSwitch, macSpeech, type StartHelper } from "./dictate.ts";
import { bindDictate, hideWhenAway } from "./dictate-window.ts";
import { speechLanguage, type SpeechLanguage } from "./speech-language.ts";
import { type Carry, requestsWith } from "./speech-request.ts";
import { speechKeyAsks } from "./speech-key-asks.ts";
import { bindSpeechServices, speechServices, type SpeechServiceStore } from "./speech-services.ts";
import { callSounds } from "./call-sound.ts";
import { bindCall, callCheck, type CallCheck } from "./call-window.ts";
import { sandboxCalls } from "../setup/call.ts";
import { sandboxSpeech } from "../setup/dictate.ts";
import { hapticGate, loadHaptics } from "./haptics.ts";
import { applicationMenu, enableWindowCommands, isMenuShortcut } from "./application-menu.ts";
import { CHAT_UPDATES, observeUpdates } from "./chat-updates.ts";
import { menuUpdates } from "./update-menu.ts";
import { startDesktopUpdates } from "./update/build-info.ts";
import {
  APPLICATIONS_PLACE,
  applicationsMover,
  askAtStart,
  keepLink,
  keepMoved,
  macRun,
  movedLine,
  moveWhenAsked,
  takeLink,
  takeMoved,
  translocated,
  watchArrival,
  type MoveHost,
} from "./move-to-applications.ts";
import { openAfterQuit } from "./open-after-quit.ts";
import {
  afterIconStood,
  holdForIcon,
  ICON_LATER_MS,
  iconCanStand,
  makeIcon,
} from "./icon-watch.ts";
import { movingOptions, showMoving } from "./moving-window.ts";
import { onSessionEnd } from "./session-end.ts";
import { FIRST_CONTENT, type Opening, openingWindow } from "./opening-window.ts";
import { updateSettings } from "./update/update-settings.ts";
import { createUpdatePreferenceStore } from "./update/preferences.ts";
import { createSendsGoing } from "./sends-going.ts";
import { typedOnDisk } from "./typed-on-disk.ts";
import { allDraftsOf, draftChangesOf, unsentWords } from "./unsent-words.ts";
import {
  engineBusy,
  idleInstallHold,
  idleInstallQuit,
  restartHeld,
  workHold,
} from "./update/idle-install.ts";
import type { VerifiedArtifact } from "./update/install.ts";
import type { ThisMacUpdater } from "./update/this-mac.ts";
import { noRoomWords, updateShortfall } from "./update/windows-room.ts";
import { asksForPassword } from "./mac-install.ts";
import { rememberWindowBounds, windowBounds } from "./window-bounds.ts";
import {
  readWindowBackground,
  windowBackgroundOf,
  writeWindowBackground,
} from "./window-background.ts";
import {
  CAPTION_HEIGHT,
  captionColors,
  contrastColors,
  menuAt,
  windowFrame,
  type CaptionColors,
} from "./window-frame.ts";
import { menuKeys } from "../window-keys.ts";
import { APP_ID, windowsAppUserModelId } from "./identity.ts";
import { givesSwitch, LinkInbox, linkArgument, receiveLink } from "./links.ts";
import { fromFramedPage } from "./framed.ts";
import { ServicePages } from "./service-pages.ts";
import { loadNotices } from "./notices.ts";
import { loadImportantFree, roomToUnpack, updateRoom } from "./update-room.ts";
import {
  electronNotifier,
  followEngine,
  notificationFileAt,
  notificationsOfCopy,
  serveNotifications,
  startNotifications,
  systemNotifierFor,
} from "./notifications.ts";
import { openSystemNotifications } from "./open-system-notifications.ts";
import { removeWindowsToasts, windowsNotificationSetting } from "./windows-toast-history.ts";
import { notificationSettings } from "./notification-settings.ts";
import { openExternally, openPage } from "./open-page.ts";
import { OpenedPictures } from "./open-picture.ts";
import {
  addedOnceFile,
  afterLoginStart,
  cameBackClosed,
  closedForUpdate,
  loginItemHistory,
  loginItemKeeper,
  opensWindow,
} from "./login-item.ts";
import {
  backgroundBots,
  caughtUp,
  menuBarOf,
  pausedAndRead,
  quitAsker,
  quitButton,
  restartQuestion,
  type PageEdits,
  type QuitDialog,
  updateRestartQuestion,
  waitingUpdates,
  worksWithoutWindow,
} from "./menu-bar.ts";
import { deviceMenuRequest } from "./device-menu.ts";
import { createMenuBarItem } from "./menu-bar-item.ts";
import { followAsks } from "./computer-ask-notice.ts";
import { computerInvitation, computerLaunch, installedOffers } from "./computer-launch.ts";
import { heldKeyboard } from "./computer-keyboard.ts";
import { computerMode } from "./computer-mode.ts";
import {
  answerOtherComputerCommand,
  isOtherComputerCommand,
  pastedSetupCode,
} from "./other-computer-commands.ts";
import { answerMachineCommand, isMachineCommand } from "./machine-commands.ts";
import {
  answerPhoneWifiCommand,
  isPhoneWifiCommand,
  openTailscaleCertificates,
  openTailscaleApp,
} from "./phone-wifi-commands.ts";
import { googleCommands, isGoogleCommand } from "./google-commands.ts";
import type { googleHost } from "../host/google.ts";
import {
  answerBackgroundEngineCommand,
  isBackgroundEngineCommand,
  LOGIN_ITEMS,
} from "./background-engine-commands.ts";
import type { ThisMac } from "../host/this-mac.ts";
import { answerPairedDeviceCommand, isPairedDeviceCommand } from "./paired-device-commands.ts";
import { answerPersonCodeCommand, isPersonCodeCommand } from "./person-code-commands.ts";
import { answerOwnMarkCommand, isOwnMarkCommand } from "./own-mark-commands.ts";
import { terminalFiles } from "./open-terminal.ts";
import { pairedDevicesHost } from "../host/paired-devices.ts";
import { ownMarkHost } from "../host/owner-mark.ts";
import {
  backgroundTailscaleLook,
  phoneWifiHost,
  type OwnerEngine,
  type PhoneWifiHost,
} from "../host/phone-wifi.ts";
import { ENGINE_PACKAGE } from "./engine-package.ts";
import { installDraftReturn } from "./install-draft-return.ts";
import { machineTransport } from "./machines/transport.ts";
import {
  ALREADY_SAVING,
  chosenFolder,
  markDownloaded,
  safeFileName,
  untilStopped,
  saveFailure,
  writeExactly,
  writeNew,
  writePieces,
  type SaveResult,
} from "./save.ts";
import {
  keychainCheckName,
  KEYCHAIN_CHECK_SIGNALS,
  KEYCHAIN_CHECK_SWITCH,
  MOCK_KEYCHAIN_SWITCH,
  observedForKeychainCheck,
  safeStorageBox,
  usesSecureStorage,
} from "./secret-box.ts";
import { deviceNameOf, sealedComputerStore, withOtherComputer } from "../host/other-computer.ts";
import { dialSameComputer, runsBeside } from "../host/same-computer.ts";
import { engineLauncher } from "../host/engine-launcher.ts";
import { sealedMachineStore, withMachines, type MachinesRuntime } from "../host/machines.ts";
import { computerAsking } from "../host/computer-asks.ts";
import { carryAppSettings, pageSettings } from "../host/app-settings.ts";
import { carryComputers } from "../host/computer-requests.ts";
import { pairingId, savedViews } from "../host/saved-view.ts";
import { answerWaitingFiles, WindowFiles } from "../host/waiting-files.ts";
import { windowRecovery } from "../host/window-recovery.ts";
import {
  backgroundEngineHome,
  engineAgents,
  engineHome,
  engineReachesHome,
  JOINS_THIS_MAC,
  joinsThisMac,
} from "../engine/mode.ts";
import { markGatewayWelcomeSeen, readGatewayBefore } from "../host/gateway-before.ts";
import {
  startDesktopEngine,
  startSayingWhy,
  tryAgainOnTakenPort,
  tryAgainWhenHeld,
  type DesktopEngine,
} from "../engine/process.ts";
import { resolveSetupLaunch } from "../setup/sandbox.ts";
import { desktopStartup, privateDataFolder } from "../setup/startup.ts";
import { accountHome } from "../setup/world.ts";
import { followUse } from "./window-used.ts";
import { leaveConsole, leavesConsole } from "./windows-console.ts";

// Started from a console on Windows, the app hands its launch to a copy the console can't close.
// This runs before Electron's message loop exists, so the exit is immediate and nothing below runs.
if (
  leavesConsole(process.platform, app.isPackaged, process.env, {
    has: hasSwitch,
    value: switchValue,
  })
)
  leaveConsole(process.env, app);

app.setName("Clawtrate");
// On Windows, the taskbar button belongs to the installer's shortcuts from the first window.
const appUserModelId = windowsAppUserModelId(process.platform, app.isPackaged);
if (appUserModelId) app.setAppUserModelId(appUserModelId);
// Every renderer is sandboxed, including any not created through createWindow.
app.enableSandbox();

const APP_ROOT = app.getAppPath();
const RESOURCES = join(APP_ROOT, "resources");
const RENDERER_DIR = join(import.meta.dirname, "../renderer");
// Only a development build loads the renderer from the dev server; a packaged
// app never loads a URL taken from its environment.
const DEV_SERVER = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

/** The app's own content: its renderer folder, or the dev server in development. */
function isAppContent(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === "file:") return url.href.startsWith(pathToFileURL(RENDERER_DIR).href + "/");
  if (DEV_SERVER === undefined) return false;
  const dev = new URL(DEV_SERVER);
  // The dev server's page, assets and its hot-reload socket.
  return url.hostname === dev.hostname && url.port === dev.port;
}

/** The engine's process and its client, from the moment it starts: what a quit stops. */
let engineProcess: DesktopEngine | null = null;
/** The client of the process we stop, even while the window shows a different machine. */
let thisMac: HostClient | null = null;
/** The engine this Mac's own was copied from with the app (#7319): what the app kept has its id. */
let thisMacCopiedFrom: string | undefined;
/**
 * The engine, in a process of its own, another computer's or a machine's reached over SSH, and its
 * client, once it listens.
 */
let engine: MachinesRuntime | null = null;
/** The one question at a time that a bot on another computer may bring up here. */
const asking = computerAsking();
/** A phone on the same Wi-Fi, on this computer's own engine, whichever computer's bots show. */
let thisMacPhone: PhoneWifiHost | null = null;
/** On this Mac's paired background session only a look is available. */
let pairedLook: ((engineId: string) => ReturnType<typeof backgroundTailscaleLook>) | undefined;
/** Google sign-in and removal, on this computer's own engine, while its window shows it. */
let thisMacGoogle: ReturnType<typeof googleHost> | null = null;
const google = googleCommands({
  host: () => thisMacGoogle ?? null,
  own: () => thisMac?.state ?? null,
  shown: () => engine?.client.state ?? null,
});
/** This Mac's background engine, while this launch looks for it (`this-mac.ts`). */
let backgroundEngine: ThisMac | null = null;
/** Paired devices, on the engine in use while there is one. */
const devicesInUse = () => (engine?.closed === false ? engine.devicesOn() : null);
const pairedDevices = pairedDevicesHost(devicesInUse, (id) =>
  engine?.closed === false ? engine.joinedDevice(id) : null,
);
/** This device's own mark there; the start gives it this Mac's Terminal. */
let ownMark = ownMarkHost(devicesInUse);

let window: BrowserWindow | null = null;
/** While a start asks about the move to Applications, or moves: Clawtrate's own window comes after. */
let askingToMove = false;
/** Set once the IPC handlers are in place, so a window can be opened for a link. */
let started = false;
/**
 * While Clawtrate starts at login, what brings its window to a person who opens it then (#8804). Any
 * other start has that window from the beginning.
 */
let openAtLoginStart: (() => void) | null = null;
/** The start failed and asks: a window that opens meanwhile stays out of its way. */
let startAsks = false;
/** What Clawtrate's own window shows until its page is there. */
let opening: Opening | null = null;
/** How long the app itself took to be ready, which the person waited too. */
let readyAfter = 0;
/** When the person first opened Clawtrate, or a link, before it had started. */
let openAsked: number | null = null;
/**
 * Set as the app begins to quit, and kept: from then on no link is taken in and no window opens
 * or comes forward.
 */
let quitting = false;
/**
 * On a Mac the window the person closed is only put away, its page kept as it was (#4760): the
 * same chat and the words not yet sent come back with it. Away, it counts as no window open.
 */
let putAway = false;
/**
 * Told as the window is put away and as it is back: what a closed window ends, and whether its page
 * reads what it holds open. Set once the app has started.
 */
let windowAway: ((on: boolean) => void) | undefined;
/** The person did something in the window, or a link takes them somewhere in it. */
let windowUsed: (() => void) | undefined;
/** The notification Clawtrate was opened with, by its id: one an earlier launch left (macOS). */
let openedWith: string | null = null;
app.on("ready", (_event, launch) => {
  if (typeof launch?.identifier === "string") openedWith = launch.identifier;
});
/**
 * Dictate's helper, the person's switch for it, read once at launch and off until they turn it on,
 * the language it and calls listen for, and the speech services of the person's own.
 */
let speech:
  | {
      start: StartHelper;
      choice: ReturnType<typeof dictateSwitch>;
      language: SpeechLanguage;
      services: SpeechServiceStore;
    }
  | undefined;
/** This launch's secure storage, once the engine's start has settled it; null while it uses none. */
let secureBox: ReturnType<typeof safeStorageBox> | null = null;
let dictation: ReturnType<typeof bindDictate> | undefined;
let serviceSettings: ReturnType<typeof bindSpeechServices> | undefined;
/** Calls, where this launch has the Mac's speech helper: offered once its one check has passed. */
let calls: CallCheck | undefined;
let calling: ReturnType<typeof bindCall> | undefined;
/** The messages the windows sent that no engine has answered yet. */
const sendsGoing = createSendsGoing(() => quitting);
const callChecks = new AbortController();
let endingSession = false;
/** Takes a quit's question off the window: Clawtrate goes, whatever is answered. */
const goes = new AbortController();
/** Dismiss a menu sheet before Quit asks its own question, even if that quit is cancelled. */
let menuQuit = new AbortController();
let refreshMenuBar: (() => void) | undefined;
/** The Dock's number while no window counts it (macOS alone: elsewhere it is on a window). */
let dock: DockCount | undefined;

// A link waits here until the window takes it; the window is told one is waiting.
const links = new LinkInbox(() => {
  windowUsed?.();
  if (window && !window.isDestroyed()) window.webContents.send("clawtrate:link");
});
/** The one link whose values no window gets: the browser's way back from Slack or Discord. */
const servicePages = new ServicePages((url) => shell.openExternal(url));

/**
 * The one page the window loads, and the address it is checked against: the dev server's when
 * one is named, else the renderer's index.html as a file URL, a literal `%` in its path escaped.
 */
const APP_PAGE = DEV_SERVER || pathToFileURL(join(RENDERER_DIR, "index.html")).href;

/** A document's address: the URL in full without its fragment, or null when it isn't a URL. */
function documentUrl(raw: string): string | null {
  const url = URL.parse(raw);
  if (url === null) return null;
  url.hash = "";
  return url.href;
}

/** The app's page as a document; null for a dev server address that isn't a URL, which no page is. */
const APP_DOCUMENT = documentUrl(APP_PAGE);

/**
 * The app's page as the window's top frame last committed it, a navigation to a new document;
 * null once that frame committed anything else. A navigation within a document commits nothing,
 * so a page that changes its own address does not become the app's page.
 */
let committedPage: {
  contents: WebContents;
  frame: WebFrameMain;
  /** The focused picture takes function keys while the person controls another computer. */
  computerKeys: boolean;
  /** What a restart would lose of it: no update installs by itself (`IdleFacts.unsent`). */
  unsent: boolean | number;
  entries?: number;
  edits?: PageEdits;
  /** The words of it that a quit loses, by the keys the page holds them under (`lostWords`). */
  lost: string[];
  /** What its waiting recording goes by, another for each, and null while none waits. */
  recording: string | null;
} | null = null;
/**
 * Documents each web contents' top frame has committed: a page that reloaded or was replaced is a
 * new one. Another window's page, such as the small one of a long start, says nothing of it.
 */
const pageCommits = new WeakMap<WebContents, number>();
const commitsOf = (contents: WebContents) => pageCommits.get(contents) ?? 0;
// Commands in transit from the previous chat must never follow a change of focus.
function originOf({ botHomeId, connection }: ClawtrateState) {
  return JSON.stringify([botHomeId, connection.gatewayId, connection.target, connection.hello]);
}

/** A patch is relative to the snapshot this document received at startup or its last patch. */
const lastSentState = new WeakMap<WebContents, ClawtrateState>();

/** Follow what a web contents' top frame commits, for `fromAppPage`. */
function trackPage(contents: WebContents): void {
  /** The app's page is gone: its wait for a yes ends, as Cancel ends it. No other page has one. */
  const gone = () => {
    if (committedPage?.contents === contents) engine?.setup.leave();
  };
  contents.on("did-navigate", (_event, url) => {
    pageCommits.set(contents, commitsOf(contents) + 1);
    google.check();
    gone();
    lastSentState.delete(contents);
    if (documentUrl(url) === APP_DOCUMENT && APP_DOCUMENT !== null)
      committedPage = {
        ...{ contents, frame: contents.mainFrame },
        ...{ computerKeys: false, unsent: false, lost: [], recording: null },
      };
    else if (committedPage?.contents === contents) committedPage = null;
  });
  contents.on("render-process-gone", () => {
    // What only it held has gone with it: a quit asks nothing about that.
    if (committedPage?.contents === contents) {
      committedPage.lost = [];
      committedPage.recording = null;
      committedPage.entries = 0;
      delete committedPage.edits;
    }
    gone();
  });
  contents.on("destroyed", gone);
}

/**
 * Whether a call comes from the app's page as the window shows it now: the live window's own
 * contents, their current top frame, the document that frame committed as the app's page, and
 * that document still at its own address, a fragment aside. Anything else is refused.
 */
function fromAppPage(event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">): boolean {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  return (
    frame !== null &&
    !frame.detached &&
    frame === window.webContents.mainFrame &&
    committedPage?.contents === window.webContents &&
    committedPage.frame === frame &&
    documentUrl(frame.url) === APP_DOCUMENT
  );
}

/** How this computer writes a time of day, as the times in Settings do. */
const clockHere = (): ClockStyle => {
  const locale = app.getSystemLocale();
  const chosen = (key: string) =>
    process.platform === "darwin" && systemPreferences.getUserDefault(key, "boolean");
  return {
    ...(locale !== "" && { locale }),
    // 12 or 24 hours where the person chose other than their region's.
    ...(chosen("AppleICUForce24HourTime")
      ? { hour12: false }
      : chosen("AppleICUForce12HourTime") && { hour12: true }),
  };
};

/** The window, while it shows a page of the app. */
const appWindow = () =>
  window && !window.isDestroyed() && committedPage?.contents === window.webContents ? window : null;

/** The settings the app's page keeps, asked of the page the window shows now. */
const pageSettingsHere = pageSettings((id, ask) => {
  const shown = appWindow();
  shown?.webContents.send("clawtrate:app-setting", id, ask);
  return shown !== null;
});

/** Where a bot asked for a speech service's key that the person hasn't added yet (#5132). */
const keyAsks = speechKeyAsks({
  services: () => speech?.services.now(),
  microphone: () => speech?.choice.on() === true,
  hasPage: () => appWindow() !== null,
  changed: () => serviceSettings?.tell(),
});

/**
 * Whether the app's page that made this call is still that page: `fromAppPage`, and no document
 * committed since. Asked when a credential command arrives, at the moment each of its requests
 * leaves, and before its answer goes back.
 */
function stillAppPage(event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">): () => boolean {
  const commits = commitsOf(event.sender);
  return () => commitsOf(event.sender) === commits && fromAppPage(event);
}

/**
 * Chromium's network, for the system's proxy and the certificates the Mac trusts. A session of its
 * own, in memory: the page's (`lockDownSession`) reaches no address.
 */
const toSpeechService: Carry = (url, init) =>
  session.fromPartition("speech-services", { cache: false }).fetch(url, init);

/** Whether a command-line switch was given, to Chromium or to the app, before any `--`. */
function hasSwitch(name: string): boolean {
  return app.commandLine?.hasSwitch(name) === true || givesSwitch(process.argv, name);
}

/** A switch's value, given to Chromium or to the app; empty when it has none. */
function switchValue(name: string): string {
  return app.commandLine?.getSwitchValue(name) ?? "";
}

/**
 * How this launch sets up on this computer (docs/development/setup.md),
 * resolved before the single-instance lock and the host runtime: the real
 * computer for a packaged app nothing automates; otherwise only the sandbox
 * the launch names, checked now, or a refusal.
 */
const SETUP = resolveSetupLaunch({
  packaged: app.isPackaged,
  env: process.env,
  switches: hasSwitch,
  switchValue,
  context: { platform: process.platform, home: accountHome(), uid: process.getuid?.() ?? null },
});

/**
 * What the host starts on, from that launch, also before the lock: a sandbox's
 * checked `app-data` or, for a refused or automated Windows start, the folder named with
 * `--user-data-dir` or else a fresh private temporary folder as its data
 * folder. Only a person's packaged app keeps the ordinary data folder.
 */
const STARTUP = desktopStartup(SETUP, {
  launchData: () => switchValue("user-data-dir") || null,
  privateData: () => privateDataFolder(process.pid),
});
if (STARTUP.userData) app.setPath("userData", STARTUP.userData);
/** A packaged launch check's own app name, set before safeStorage reads it for its Keychain item. */
const KEYCHAIN_CHECK = keychainCheckName(
  SETUP,
  app.isPackaged,
  process.platform,
  switchValue(KEYCHAIN_CHECK_SWITCH),
  hasSwitch(MOCK_KEYCHAIN_SWITCH),
);
if (KEYCHAIN_CHECK) app.setName(KEYCHAIN_CHECK);

const macMode = computerMode(process.platform, app.isPackaged, SETUP.kind);
/** Kept by a quit for an update with no window open, for the launch that follows (#4317). */
const closedForUpdatePath = () => join(app.getPath("userData"), "closed-for-update");
/** A person's own installed Mac app, which nothing automates: the only one that opens at login. */
const realMac = process.platform === "darwin" && app.isPackaged && SETUP.kind === "production";
/** The running bundle of a packaged Mac app; "" for any other. */
const macApp =
  process.platform === "darwin" && app.isPackaged && process.resourcesPath
    ? join(process.resourcesPath, "..", "..")
    : "";
/**
 * macOS runs this copy from its hidden place, where it can't be updated (#5730). An automated copy
 * says so too, but only a person's own (`realMac`) asks or moves anything.
 */
const hidden = translocated(macApp);
const invitation = process.platform === "darwin" ? computerInvitation(process.argv) : null;
const background = invitation !== null;
if (background) app.setActivationPolicy("accessory");

/**
 * `first`: the window of a start, whose page waits for `ready`; `chats` when there are some to open;
 * `waited`, how long the person has waited already.
 */
function createWindow(first?: {
  ready: Promise<void>;
  chats: boolean;
  waited: number;
}): BrowserWindow {
  const boundsPath = join(app.getPath("userData"), "window-bounds.json");
  // Match the saved ground before the page has supplied its title row colour.
  const backgroundColor = readWindowBackground(join(app.getPath("userData"), "window-background"));
  const initialRow = process.platform === "win32" ? captionColors(backgroundColor) : null;
  const win = new BrowserWindow({
    title: "Clawtrate",
    ...windowBounds(boundsPath, screen),
    show: false,
    backgroundColor,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    // The window controls, centred in the 40 px title row (docs/design/titlebar.md). Measured in
    // a capture of this window: the buttons' circles start 1 px right of this point and their
    // centre line is 7.75 px below it, so y 12 centres them at 19.75 (the row's centre is 20) and
    // x 13 starts them 14 px in, as far as they sit from the top, 14.5 px clear of the mark at
    // 80. hiddenInset's own placement put the centre line at 18.75.
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 13, y: 12 } } : {}),
    // Windows: no system title bar or menu bar; its caption buttons over the title row's right end.
    ...windowFrame(process.platform, initialRow && windowCaptionColors(initialRow)),
    ...(process.platform === "darwin" ? {} : { icon: join(RESOURCES, "icon.png") }),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      additionalArguments: [
        ...(speech ? ["--clawtrate-dictate-ready"] : []),
        ...(calls ? ["--clawtrate-call-ready"] : []),
      ],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // The window already handles these keys. Only a menu click should send them over IPC.
  win.webContents.on("before-input-event", (_event, input) => {
    win.webContents.setIgnoreMenuShortcuts(isMenuShortcut(input));
  });
  if (speech) {
    const { services } = speech;
    serviceSettings = bindSpeechServices(win, services, stillAppPage, keyAsks);
    dictation = bindDictate(
      win,
      speech.start,
      stillAppPage,
      () => quitting || app.isHidden(),
      // The setup sandbox never opens System Settings.
      SETUP.kind === "sandbox" ? async () => {} : (url) => shell.openExternal(url),
      speech.choice,
      speech.language,
      () => calling?.stopSample(),
      services,
      requestsWith(services.key, toSpeechService),
    );
  }
  if (calls) {
    let awake: number | undefined;
    calling = bindCall(
      win,
      calls,
      stillAppPage,
      () => quitting,
      SETUP.kind === "sandbox" ? async () => {} : (url) => shell.openExternal(url),
      (on) => {
        // The Mac stays up; its screen still turns off and locks as usual, and a lock ends the call.
        if (on) awake = powerSaveBlocker.start("prevent-app-suspension");
        else if (awake !== undefined) powerSaveBlocker.stop(awake);
      },
      () => dictation?.on() ?? false,
      // Only the installed app, whose microphone is real, makes a sound.
      realMac
        ? callSounds(() =>
            systemPreferences.getUserDefault("com.apple.sound.uiaudio.enabled", "string"),
          )
        : () => {},
      process.env.CLAWTRATE_CALL_TIMES ? (line) => console.log(line) : undefined,
    );
  }
  rememberWindowBounds(win, boundsPath);
  if (process.platform === "darwin") {
    enableWindowCommands(Menu.getApplicationMenu(), true);
    // A quit, an update, a start that isn't through, the Mac shutting down and a page that has gone
    // close it for real.
    win.on("close", (event) => {
      if (quitting || endingSession || !started || win.webContents.isCrashed()) return;
      if (process.env.CLAWTRATE_SCREENSHOT) return;
      event.preventDefault();
      putAwayWindow(win);
    });
    // A page that goes while the window is away is closed with it: the Dock opens a new one.
    win.webContents.on("render-process-gone", () => {
      if (putAway && window === win) win.destroy();
    });
    // Shown in any way, by macOS's own menus too, the window is back.
    win.on("show", cameBack);
    win.on("show", menuItem.windowChanged);
    win.on("hide", menuItem.windowChanged);
    win.on("minimize", menuItem.windowChanged);
    win.on("restore", menuItem.windowChanged);
    followColorAlone(win);
  } else if (process.platform === "win32") {
    // Keep the application menu and its accelerators. Only Menu, F10 or Alt should open it.
    win.setMenuBarVisibility(false);
    followCaptionColors(win, initialRow!);
    followMenuKeys(win);
    followFullScreen(win);
    // Asked while the window is still up, as its page holds what isn't saved. Without a question it
    // closes, and the quit that follows asks nothing.
    win.on("close", (event) => {
      if (!quitting && confirmQuit() === "cancel") event.preventDefault();
    });
    // Windows can leave a window in front as it is minimized or hidden, with nobody at its chat.
    win.on("minimize", () => atChat?.look());
    win.on("hide", () => atChat?.look());
  }
  win.on("closed", () => {
    // Closed before the start is through, it isn't the app's yet and takes the same with it.
    if (window && window !== win) return;
    window = null;
    if (process.platform === "darwin") enableWindowCommands(Menu.getApplicationMenu(), false);
    putAway = false;
    dictation = undefined;
    serviceSettings = undefined;
    calling = undefined;
    menuItem.windowChanged();
    dock?.windowGone();
    google.check();
  });
  // After a start at login the Dock icon comes with the first window, and stays (`menu-bar.ts`).
  if (process.platform === "darwin" && app.dock?.isVisible() === false) void app.dock.show();
  const cover = openingWindow(win, {
    waited: first?.waited ?? 0,
    logo: join(RESOURCES, "icon.png"),
    background: backgroundColor,
    platform: process.platform,
    chats: () => !started && first?.chats === true,
    show() {
      if (quitting || endingSession || process.env.CLAWTRATE_SCREENSHOT) return;
      if (win.isMinimized() || (putAway && window === win)) return;
      if (isInFront()) win.show();
      else win.showInactive();
    },
  });
  opening = cover;
  win.once("ready-to-show", async () => {
    if (first) await first.ready;
    // The logo stands until the page has something in its place, so nothing in between is empty.
    if (cover.up()) await win.webContents.executeJavaScript(FIRST_CONTENT).catch(() => {});
    if (quitting || win.isDestroyed() || process.env.CLAWTRATE_SCREENSHOT) return;
    if (cover.over()) {
      // In sight already, or put away since: it stays where the person has it.
      if (!isInFront()) app.dock?.bounce("informational");
      return;
    }
    if (isInFront()) return win.show();
    // Who went on in another app meanwhile goes on typing there, and the Dock says it is ready.
    win.showInactive();
    app.dock?.bounce("informational");
  });

  void win.loadURL(APP_PAGE);
  return win;
}

/**
 * Windows' caption buttons in the title row's colours, which the page names as its theme colour
 * (renderer/caption-color.ts), or in the system's own while Windows uses a high-contrast theme.
 */
function windowCaptionColors(row: CaptionColors): CaptionColors {
  if (!nativeTheme.inForcedColorsMode) return row;
  try {
    return (
      contrastColors(
        systemPreferences.getColor("window"),
        systemPreferences.getColor("window-text"),
      ) ?? row
    );
  } catch {
    // Keep the row legible if Windows cannot supply both system colours.
    return row;
  }
}

function followCaptionColors(win: BrowserWindow, initial: CaptionColors): void {
  let row = initial;
  const apply = () => {
    if (!win.isDestroyed()) win.setTitleBarOverlay(windowCaptionColors(row));
  };
  win.webContents.on("did-change-theme-color", (_event, color) => {
    row = captionColors(color) ?? row;
    apply();
  });
  nativeTheme.on("updated", apply);
  win.on("closed", () => nativeTheme.off("updated", apply));
}

/** Read only the anchor. This may run after the window has already opened the menu. */
const MENU_BUTTON_POINT = `(() => {
  const box = document.querySelector(".titlebar .window-menu")?.getBoundingClientRect();
  return box?.width ? { x: box.left, y: box.bottom, keyboard: true } : null;
})()`;

/** The window opens the menu itself, even if its page hasn't started. */
function followMenuKeys(win: BrowserWindow): void {
  const keys = menuKeys();
  const contents = win.webContents;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    keys.forget();
    clearTimeout(pending);
    pending = undefined;
  };
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) cancel();
  });
  contents.on("did-navigate", cancel);
  win.on("blur", cancel);
  win.on("closed", cancel);
  contents.on("before-input-event", (event, input) => {
    // Measuring the button takes a round trip. Keep keys intended for the menu from acting
    // on the field underneath it. Escape dismisses the request even before the menu appears.
    if (pending !== undefined && input.type === "keyDown") {
      if (input.isComposing) return cancel();
      event.preventDefault();
      if (input.key === "Escape") cancel();
      return;
    }
    if (!keys.press(input)) return;
    if (input.key === "F10" && committedPage?.contents === contents && committedPage.computerKeys)
      return;
    event.preventDefault();
    cancel();
    const menu = Menu.getApplicationMenu();
    if (!menu) return;
    const fallback = () =>
      menu.popup({ window: win, x: 0, y: CAPTION_HEIGHT, sourceType: "keyboard" });
    if (contents.isLoadingMainFrame()) return fallback();
    const page = { sender: contents, senderFrame: contents.mainFrame };
    if (!fromAppPage(page)) return fallback();

    const commits = commitsOf(contents);
    const open = (point?: unknown) => {
      if (pending !== timer) return;
      clearTimeout(timer);
      pending = undefined;
      if (commits !== commitsOf(contents) || win.isDestroyed() || !fromAppPage(page)) return;
      const at = menuAt(point, contents.getZoomFactor(), win.getContentBounds());
      if (at) menu.popup({ window: win, ...at });
      else fallback();
    };
    // A stalled renderer must not take the native menu with it.
    const timer = setTimeout(open, 100);
    pending = timer;
    // The bridge still reports the key. Only this measurement can position its menu.
    contents.send("clawtrate:window-menu-key");
    void contents.executeJavaScript(MENU_BUTTON_POINT).then(open, () => open());
  });
  // Only before-mouse-event sees a click in a frame that runs in its own process.
  contents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown") cancel();
  });
  contents.on("input-event", (_event, input) => {
    if (input.type === "touchStart") cancel();
  });
}

/**
 * Whether the window is in full screen, for the page's title row: Windows draws no caption buttons
 * there but still says where they would be (titlebar.css). Told on each change, and to a page that
 * has just loaded.
 */
function followFullScreen(win: BrowserWindow): void {
  const tell = () => {
    if (!win.isDestroyed()) win.webContents.send("clawtrate:full-screen", win.isFullScreen());
  };
  win.on("enter-full-screen", tell);
  win.on("leave-full-screen", tell);
  win.webContents.on("did-finish-load", tell);
}

/**
 * Whether macOS asks that colour never stands alone (Accessibility's "Differentiate without
 * colour"), which no media query says: a chart's lines get dashes then. Told to a page that has
 * just loaded, when the system's look changes, and on the way back from System Settings.
 */
function followColorAlone(win: BrowserWindow): void {
  const tell = () => {
    if (!win.isDestroyed())
      win.webContents.send(
        "clawtrate:differentiate-color",
        nativeTheme.shouldDifferentiateWithoutColor,
      );
  };
  nativeTheme.on("updated", tell);
  win.on("focus", tell);
  win.webContents.on("did-finish-load", tell);
  win.on("closed", () => nativeTheme.off("updated", tell));
}

/**
 * Verification aid: with CLAWTRATE_SCREENSHOT=<path>, wait for the shell to render,
 * save the window as a PNG, and quit. The window is never shown.
 */
async function captureAndQuit(win: BrowserWindow, path: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const ready = (await win.webContents.executeJavaScript(
      `document.querySelectorAll('[data-testid="transcript-turn"]').length > 0`,
    )) as boolean;
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
  const image = await win.webContents.capturePage();
  writeFileSync(path, image.toPNG());
  app.quit();
}

/** The question on a window on Windows, to take away. */
let windowsQuestion: AbortController | undefined;
/** Windows has asked whether its session may end, and hasn't said yet. */
let sessionAsked = false;
/** On Windows, the Restarts to Update that ask or hand over: a close asked for meanwhile waits. */
let restarting = 0;
/** What the updater holds in the engine now, if anything: the runs, or answers to bots as well. */
let updateHolds: "runs" | "answers" | undefined;
/** Holds new runs from the start until the menu bar icon is made. */
let iconHold: ReturnType<typeof holdForIcon> | undefined;
/** Ends a pause of the runs. While they wait for the icon too, its hold lets them go. */
const letRunsGo = async () => (iconHold?.stands() ? undefined : engineProcess?.pauseRuns(false));
/** How long a restart for an update waits for a connection its question lost. */
const LINK_BACK_MS = 30_000;
// An engine starts no run while the Windows session ends: each would only be cut off. A question
// that is up goes, answered with Cancel. A quit still asks, as the person may keep the session.
const sessionMayEnd = () => {
  sessionAsked = true;
  void engineProcess?.pauseRuns(true, false, updateHolds === "answers");
  windowsQuestion?.abort();
};
onSessionEnd(app, {
  asked: sessionMayEnd,
  ends() {
    endingSession = true;
    sessionMayEnd();
  },
  kept() {
    sessionAsked = false;
    // The app quits all the same, so what it holds stays held.
    if (quitting) return;
    // A restart under way may have a pause of its own.
    if (!restarting || !updateHolds) void letRunsGo();
  },
});

/**
 * Every web contents, the window's and any other: no new windows (links from
 * transcripts open in the system browser), no navigation, no webviews. What its
 * top frame commits is followed, for the links it may take (`fromAppPage`).
 */
app.on("web-contents-created", (_event, contents) => {
  followUse(contents, () => windowUsed?.());
  contents.setWindowOpenHandler(({ url }) => {
    openExternally(url, (page) => shell.openExternal(page));
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  trackPage(contents);
});

/**
 * Nothing but the app's own files is loaded. The one exception is a bot's
 * picture, an https image the gateway names (the page's policy allows it as
 * `img-src https:`). Nothing at all is loaded for a frame or from inside one:
 * the only frames are a bot's pages. The renderer is granted no permissions except writing
 * text to the clipboard for the copy buttons.
 */
function lockDownSession(): void {
  const ses = session.defaultSession;
  // For a language Windows has no spell checker for, Chromium downloads a
  // dictionary from Google's servers, and the filter below never sees that
  // request. Until the person can choose such a download (F-393), Windows
  // checks no spelling: with no languages, Chromium loads no checker and asks
  // for no dictionary. macOS downloads none. Linux, where Hunspell is the only
  // checker, keeps Chromium's download.
  if (process.platform === "win32") ses.setSpellCheckerLanguages([]);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed =
      isAppContent(details.url) ||
      details.url.startsWith("devtools:") ||
      details.url.startsWith("data:") ||
      (details.resourceType === "image" && details.url.startsWith("https://"));
    // A request known to come from a bot's page is refused, whatever the address (`framed.ts`).
    const framed = !details.url.startsWith("devtools:") && fromFramedPage(details);
    callback({ cancel: !allowed || framed });
  });
  const allowedPermission = (permission: string) => permission === "clipboard-sanitized-write";
  ses.setPermissionRequestHandler((_contents, permission, grant) =>
    grant(allowedPermission(permission)),
  );
  ses.setPermissionCheckHandler((_contents, permission) => allowedPermission(permission));
}

/** Putting the Mac window away cancels unanswered dialogs. A chosen save keeps going. */
let saveWindow = new AbortController();
const quitSaves = new AbortController();
/** Only writes count towards a quit, never an unanswered save dialog. */
let writing = 0;
const writesEnded = Promise.withResolvers<void>();

async function finishSave(signal: AbortSignal, write: Promise<SaveResult>): Promise<SaveResult> {
  writing++;
  try {
    const result = await write;
    return signal.aborted && result.status === "failed" ? { status: "cancelled" } : result;
  } finally {
    writing--;
    if (quitting && writing === 0) writesEnded.resolve();
  }
}

/**
 * Show the save dialog for the bytes `saves` holds under `ticket` and
 * write exactly those bytes where the person chooses. They are released when
 * the dialog is cancelled, when the write ends either way, and when the
 * window or its page goes; a page that went has nothing written for it.
 */
async function saveHeld(
  saves: PendingSaves,
  ticket: number,
  contents: WebContents,
  name: string,
): Promise<SaveResult> {
  const gone = new AbortController();
  const signal = AbortSignal.any([gone.signal, quitSaves.signal]);
  const dialog = saveWindow.signal;
  const drop = () => {
    gone.abort();
    saves.release(ticket);
  };
  const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) drop();
  };
  contents.once("destroyed", drop);
  contents.on("render-process-gone", drop);
  contents.on("did-start-navigation", navigated);
  try {
    const chosen = await askWhere(contents, name);
    const data = saves.get(ticket);
    if (chosen.canceled || !chosen.filePath || !data || signal.aborted || dialog.aborted)
      return { status: "cancelled" };
    const write = writeExactly(
      { readFile, writeFile, rename, rm, stat },
      chosen.filePath,
      new Uint8Array(data),
      markDownloaded,
      signal,
    );
    return await finishSave(signal, write);
  } finally {
    contents.removeListener("destroyed", drop);
    contents.removeListener("render-process-gone", drop);
    contents.removeListener("did-start-navigation", navigated);
    drop();
  }
}

/** The system's save dialog, for the window of `contents`, starting in Downloads with `name`. */
function askWhere(contents: WebContents, name: string) {
  const owner = BrowserWindow.fromWebContents(contents);
  const options = {
    defaultPath: join(app.getPath("downloads"), name),
    properties: ["createDirectory", "showOverwriteConfirmation"] as Array<
      "createDirectory" | "showOverwriteConfirmation"
    >,
  };
  return owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options);
}

/**
 * Show the save dialog for a file a bot handed over on the engine, and write it where the person
 * chooses a piece at a time, as the engine serves it. The window or its page going stops it, as
 * does the engine answering no more; then nothing of it is left and the target is as it was.
 */
async function saveHanded(
  contents: WebContents,
  name: string,
  file: { size: number | null; pieces(): AsyncGenerator<Uint8Array> },
): Promise<SaveResult> {
  const gone = new AbortController();
  const signal = AbortSignal.any([gone.signal, quitSaves.signal]);
  const dialog = saveWindow.signal;
  const drop = () => gone.abort();
  const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) drop();
  };
  contents.once("destroyed", drop);
  contents.on("render-process-gone", drop);
  contents.on("did-start-navigation", navigated);
  try {
    const chosen = await askWhere(contents, name);
    if (chosen.canceled || !chosen.filePath || signal.aborted || dialog.aborted)
      return { status: "cancelled" };
    const write = writePieces(
      { readFile, writeFile, rename, rm, stat, open },
      chosen.filePath,
      file.size,
      untilStopped(file.pieces(), signal),
      markDownloaded,
      signal,
    );
    return await finishSave(signal, write);
  } finally {
    contents.removeListener("destroyed", drop);
    contents.removeListener("render-process-gone", drop);
    contents.removeListener("did-start-navigation", navigated);
    drop();
  }
}

/**
 * Show the system's folder picker once, starting in Downloads, for several files a bot handed over
 * on the engine, then save each there, one after another, a piece at a time: under its own name or
 * the next one free, never over a file that is there (`writeNew`). A file that fails leaves nothing
 * and the next goes on; one the engine didn't give has failed already, for the reason that stands in
 * its place. The window or its page
 * going stops it; what was saved by then stays. Each file's end, in the order given.
 */
async function saveHandedFiles(
  contents: WebContents,
  files: ReadonlyArray<
    | {
        name: string;
        size: number;
        pieces(): AsyncGenerator<Uint8Array>;
      }
    | string
  >,
): Promise<HandedFilesSaveResult> {
  const gone = new AbortController();
  const drop = () => gone.abort();
  const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) drop();
  };
  contents.once("destroyed", drop);
  contents.on("render-process-gone", drop);
  contents.on("did-start-navigation", navigated);
  try {
    const owner = BrowserWindow.fromWebContents(contents);
    const line = `Choose where to save ${files.length} files.`;
    const options = {
      defaultPath: app.getPath("downloads"),
      // macOS shows the message in the picker, other systems the title over it.
      title: line,
      message: line,
      properties: ["openDirectory", "createDirectory"] as Array<
        "openDirectory" | "createDirectory"
      >,
    };
    const chosen = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    const folder = chosen.filePaths[0];
    if (chosen.canceled || !folder || gone.signal.aborted) return { status: "cancelled" };
    const checkFolder = await chosenFolder({ stat }, folder);
    const ends: Extract<HandedFilesSaveResult, { status: "done" }>["files"] = [];
    // A disk where marking one got stuck isn't waited for again: the rest are saved unmarked.
    let marks = true;
    const mark = async (path: string) => {
      if (marks) marks = await markDownloaded(path);
      gone.signal.throwIfAborted();
    };
    for (const file of files) {
      if (gone.signal.aborted) return { status: "cancelled" };
      try {
        if (typeof file === "string") throw new Error(file);
        const name = await writeNew(
          { readFile, writeFile, rename, rm, stat, open, link },
          folder,
          safeFileName(file.name),
          file.size,
          untilStopped(file.pieces(), gone.signal),
          mark,
          checkFolder,
        );
        ends.push({ status: "saved", name });
      } catch (error) {
        ends.push({ status: "failed", message: saveFailure(error) });
      }
    }
    return { status: "done", files: ends };
  } finally {
    contents.removeListener("destroyed", drop);
    contents.removeListener("render-process-gone", drop);
    contents.removeListener("did-start-navigation", navigated);
  }
}

/** A bot starting on this Mac doesn't take the keyboard from a person writing here. */
const keyboard = heldKeyboard(
  () => BrowserWindow.getFocusedWindow(),
  () => app.focus({ steal: true }),
);

/** The signed helpers beside the app, on a Mac. */
const helpers = () => join(process.resourcesPath, "..", "Helpers");
/** How updates look up a name: a quit waits for a local one at most. */
const lookup = lookUpBy((host, options) => net.resolveHost(host, options));
/** `false`: a look, never macOS's own question. */
const accessible = () => systemPreferences.isTrustedAccessibilityClient(false);

function localComputer(stopped?: () => void) {
  return appComputer(
    APP_ID,
    helpers(),
    accessible,
    (url) => shell.openExternal(url),
    stopped,
    keyboard,
  );
}

/** The engine in its own process, in the app's own folder; false when the app is leaving. */
async function startOnEngine(): Promise<boolean> {
  // A person's own launch, their real agents; any other the scripted one, or the one kind a run names.
  const agents = engineAgents(SETUP.kind, process.env);
  const computerHost = computer
    ? computer.embedded(localComputer)
    : macMode === "local"
      ? localComputer()
      : undefined;
  if (computerHost) {
    powerMonitor.on("lock-screen", computerHost.close);
    powerMonitor.on("suspend", computerHost.close);
    app.on("before-quit", () => {
      if (quitting) computerHost.close();
    });
  }
  // Which, in the app's log: never a path or a secret.
  console.warn(`[engine agents] ${typeof agents === "string" ? agents : `only:${agents.only}`}`);
  // Another computer's engine, paired by its setup link, or a machine's reached over SSH: each
  // session sealed as this device's credentials are, else kept only while the app runs.
  const box = usesSecureStorage(
    SETUP,
    process.platform,
    KEYCHAIN_CHECK,
    hasSwitch(MOCK_KEYCHAIN_SWITCH),
  )
    ? safeStorageBox(
        // A packaged launch check alone writes its constant lines; every other launch is as before.
        KEYCHAIN_CHECK ? observedForKeychainCheck(safeStorage, console.log) : safeStorage,
        process.platform,
      )
    : null;
  secureBox = box;
  if (box !== null && KEYCHAIN_CHECK) console.log(KEYCHAIN_CHECK_SIGNALS.box);
  const machines = sealedMachineStore(join(app.getPath("userData"), "machine"), box);
  const computers = sealedComputerStore(
    join(app.getPath("userData"), "other-computer"),
    box,
    machines.cancelled,
  );
  // An automated launch's own data folder, never a person's (`engineHome`).
  const home = engineHome(SETUP.kind, STARTUP.userData, () => app.getPath("userData"));
  // This computer's background engine, which `open` asks before it dials this computer's own address.
  const background = backgroundEngineHome(SETUP.kind, STARTUP.userData, () => app.getPath("home"));
  const open = dialSameComputer({ home: background });
  // Where this app runs, for every engine it reaches: whether or not the app looks for its own.
  const runsHere = runsBeside({ home: background });
  // Looked for and joined only by a person's own launch, and by none while `JOINS_THIS_MAC` is off.
  const here = joinsThisMac(JOINS_THIS_MAC, SETUP.kind, process.platform)
    ? await (
        await import("../host/this-mac.ts")
      ).openThisMac({
        home: background,
        personHome: app.getPath("home"),
        helper: engineLauncher(process.resourcesPath, app.isPackaged),
        loginShell: async () =>
          (await import("../host/engine-program.ts")).askLoginShell(
            app.getPath("home"),
            engineLauncher(process.resourcesPath, app.isPackaged),
          ),
        own: home,
        notes: join(app.getPath("userData"), "this-mac"),
        store: computers,
        secure: async () => box !== null && (await box.available()),
        open,
        deviceName: deviceNameOf(hostname()),
        version: app.getVersion(),
      })
    : null;
  if (quitting) {
    await here?.engine?.stop();
    return false;
  }
  const start = () => {
    if (here?.engine) return (engineProcess = here.engine).started;
    engineProcess = startDesktopEngine({
      version: app.getVersion(),
      ...(computerHost && { computerHost }),
      home,
      agents,
      // Imports from the person's home and installs and signs in there: a person's own launch alone.
      reachesHome: engineReachesHome(SETUP.kind),
      // The engine's entry, built beside the app's (electron.vite.config.ts).
      fork: () =>
        utilityProcess.fork(join(import.meta.dirname, "engine.js"), [], {
          serviceName: "Clawtrate Engine",
        }),
      channel: () => new MessageChannelMain(),
      // A restart that finds its port taken asks as the first start does; the other button quits.
      portTaken: (port) => {
        const again = tryAgainOnTakenPort(dialog, port);
        if (!again) app.exit(1);
        return again;
      },
      // A restart that finds the engine holding its record closed asks too; Try again tries again.
      held: async (held) => {
        const again = await tryAgainWhenHeld(dialog, held, process.platform, (url) =>
          shell.openExternal(url),
        );
        if (!again) app.exit(1);
        return again;
      },
    });
    return engineProcess.started;
  };
  // A quit while it started stopped it: nothing to say.
  const started = await startSayingWhy(
    async () => {
      startAsks = false;
      opening?.again();
      try {
        return await start();
      } catch (error) {
        startAsks = true;
        opening?.hold();
        throw error;
      }
    },
    dialog,
    () => quitting,
    () => app.relaunch(),
    (url) => shell.openExternal(url),
  );
  if (started === null) {
    if (!quitting) app.exit(1);
    return false;
  }
  // What only the app's own engine has: its quit, its menu bar item and login item, and its owner.
  if (!started.joined) {
    thisMac = started.client;
    thisMacCopiedFrom = started.copiedFrom;
    thisMacGoogle = started.google ?? null;
    started.client.store.subscribe(google.check);
  }
  engine = await withMachines({
    computers: await withOtherComputer({
      local: started,
      store: here?.store ?? computers,
      open,
      runsHere,
      deviceName: deviceNameOf(hostname()),
      ...(here && { left: here.left, background: here }),
    }),
    runsHere,
    // The person's own `ssh`, settings and agent; the home and account as the system has them.
    transport: machineTransport({
      env: process.env,
      home: userInfo().homedir,
      localUser: userInfo().username,
    }),
    store: machines,
    views: savedViews(join(app.getPath("userData"), "machine-views"), box),
    // The engine package this build's release ships; a build given none answers `no-package`.
    pkg: ENGINE_PACKAGE,
    deviceName: deviceNameOf(hostname()),
  });
  powerMonitor.on("resume", () => engine?.afterWake());
  // Its owner's phone codes, for the window only while it shows this computer's own bots.
  if (!started.joined) {
    thisMacPhone = phoneWifiHost(started.client as unknown as OwnerEngine, {
      isLocal: () => engine?.devicesOn()?.client === started.client,
      subscribe: engine.client.store.subscribe,
    });
  } else {
    const paired = started.client as HostClient & Partial<Pick<EngineClient, "call">>;
    pairedLook = (id) =>
      backgroundTailscaleLook(paired, id, engine?.client.state.connection.gatewayId);
  }
  // A window that turns to another computer ends a Google sign-in on this one.
  engine.client.store.subscribe(google.check);
  // A change to the person's computers a bot asked an engine for, carried out by this app itself.
  asking.follow((asks) => engine!.showComputerAsks(asks));
  carryComputers(engine, asking);
  if (here) {
    here.attach({
      restart: restartForThisMac,
      // The app's own engine, while its owner's client is connected to it.
      own: () => (thisMac?.state.connection.status === "connected" ? thisMac.state : null),
      // Shown as a typed code is, or only listed, as a start lists it.
      add: (link, show, waits) =>
        show
          ? engine!.connect(link, undefined, undefined, waits)
          : (engine!.setup.run(undefined, () =>
              engine!.addCode(
                link,
                () => false,
                () => false,
                undefined,
                waits,
              ),
            ) ?? Promise.resolve({ kind: "busy" })),
      addKept: (session) => engine!.addKept(session),
    });
    backgroundEngine = here;
  }
  return true;
}

/** The window's own page, while it is the app's. */
const pageHere = () =>
  window && !window.isDestroyed() && committedPage?.contents === window.webContents
    ? committedPage
    : null;
/** A retry this Mac still owes another computer, even with no window, or work in the window. */
const updateWaiting = () => waitingUpdates(engine?.client.state).length > 0;
const unsentHere = () => updateWaiting() || (pageHere()?.unsent ?? false);
const pageEdits = () => pageHere()?.edits ?? { pages: 0, files: 0 };

/** Quits with nothing more asked: what would end was asked about, or found free, before. */
function quitNow(): void {
  quitting = true;
  goes.abort();
  computer?.close();
  menuItem.quit();
  app.quit();
}

/**
 * Restarts Clawtrate for this Mac's background engine, as an update's restart does: no quit
 * question, and its engine stopped as at any quit. Unless `anyway`, not while something goes on that
 * it would end or lose (`restartHeld`).
 */
function restartForThisMac(anyway: boolean): "restarting" | "working" | "sending" | "quitting" {
  if (quitting) return "quitting";
  const held = anyway
    ? null
    : restartHeld({
        engine: thisMac?.state ?? null,
        unsent: unsentHere(),
        setupBy: engine?.setup.by ?? null,
        sending: sendsGoing.any(),
        inCall: calling?.going() === true,
      });
  if (held !== null) return held;
  app.relaunch();
  quitNow();
  return "restarting";
}

const mover = () => {
  const quit = new AbortController();
  app.once("will-quit", () => quit.abort());
  return applicationsMover({
    app: macApp,
    version: app.getVersion(),
    run: macRun(quit.signal),
    trash: (path) => shell.trashItem(path),
  });
};
const movedPath = () => join(app.getPath("userData"), "moved-to-applications");
const keptLinkPath = () => join(app.getPath("userData"), "link-to-open");

const moveHost = (): MoveHost => {
  const check = restartQuestion(
    () => thisMac?.state ?? null,
    (edits) => confirmQuit("move", edits),
    () => askQuit.losses("move"),
    pageEdits,
  );
  return {
    async say({ yes, no, ...question }) {
      const buttons = no ? [yes, no] : [yes];
      const options = { ...question, buttons, cancelId: buttons.length - 1 };
      const over = window && !window.isDestroyed() && !putAway ? window : null;
      const { response } = await (over
        ? dialog.showMessageBox(over, options)
        : dialog.showMessageBox(options));
      return response === 0;
    },
    ending: () => quitting || endingSession,
    mayGo(asks) {
      if (quitting || endingSession) return false;
      const choice = check(asks);
      // Only Windows answers later, and it has no move: an open answer is never a yes.
      return !(choice instanceof Promise) && choice !== "keep" && choice !== "cancel";
    },
    moving() {
      // In Settings the button says it.
      if (window) return;
      return showMoving(
        new BrowserWindow(movingOptions(nativeTheme.shouldUseDarkColors)),
        join(RESOURCES, "icon.png"),
        () => quitting || endingSession,
      );
    },
    leave(moved) {
      // macOS keeps the login item for the copy that added it: the one in Applications adds itself.
      const atLogin = moved && app.getLoginItemSettings().status === "enabled";
      if (moved && keepMoved(movedPath(), atLogin) && atLogin)
        app.setLoginItemSettings({ openAtLogin: false });
      if (!endingSession) keepLink(keptLinkPath(), links.waiting());
      if (!endingSession) openAfterQuit(APPLICATIONS_PLACE);
      quitNow();
    },
  };
};

/** Once, in the copy a move put in Applications, with its window up. */
async function afterMove(): Promise<void> {
  const up = window;
  if (up && !up.isVisible()) await new Promise<void>((shown) => up.once("show", () => shown()));
  const joined = () => backgroundEngine?.status().joined === true;
  const state = () => inBackground()?.client.state ?? null;
  // The background bots' engine gets ten seconds to answer.
  for (let i = 0; i < 40 && joined() && state()?.connection.status !== "connected"; i++)
    await new Promise((resolve) => setTimeout(resolve, 250));
  const host = moveHost();
  if (!host.ending()) await host.say({ message: movedLine(joined(), state()), yes: "OK" });
}

async function main(): Promise<void> {
  await app.whenReady();
  if (quitting) return;
  const created = process.getCreationTime();
  if (created !== null) readyAfter = Date.now() - created;
  if (process.platform === "darwin") {
    // Electron receives macOS's will-power-off notification for logout too.
    powerMonitor.on("shutdown", () => {
      endingSession = true;
      goes.abort();
      computer?.close();
    });
    // The updater closes windows before before-quit. It already asked before staging.
    autoUpdater.on("before-quit-for-update", () => {
      // Electron says it again once the open windows have closed: how it was is the first time's.
      if (quitting) return;
      // With no window open, the new version opens none, and has its Dock icon if this one had it.
      // A window put away counts as none: its unsent words held the install until they went.
      if (!window || putAway)
        closedForUpdate(closedForUpdatePath(), app.dock?.isVisible() === true);
      quitting = true;
      goes.abort();
      computer?.close();
      menuItem.quit();
    });
  }
  if (computer) {
    powerMonitor.on("lock-screen", () => computer.lock(true));
    powerMonitor.on("unlock-screen", () => computer.lock(false));
    powerMonitor.on("suspend", () => computer.sleep(true));
    powerMonitor.on("resume", () => computer.sleep(false));
    if (computer.hidden) Menu.setApplicationMenu(null);
    computer.listen(installedOffers(process.resourcesPath));
    if (quitting) return;
    if (computer.hidden) {
      waitingForWindow = true;
      return;
    }
  }
  await startInterface();
}

/** A background launch starts none of the renderer, updater or local engine. */
async function startInterface(): Promise<void> {
  lockDownSession();
  // Every way the app ends by itself or is asked to: Quit, a restart for an update or from another
  // folder, and this Mac's own shutdown. Each may come more than once.
  const typed = typedOnDisk(() => session.defaultSession.flushStorageData());
  const words = unsentWords(join(app.getPath("userData"), "unsent-words"), (state) =>
    appWindow()?.webContents.send("clawtrate:draft-copy-state", state),
  );
  const ending = () => {
    typed.now();
    words.now();
  };
  app.on("before-quit", ending);
  if (process.platform === "darwin") {
    autoUpdater.on("before-quit-for-update", ending);
    powerMonitor.on("shutdown", ending);
  }
  // Asked as the page's head is read, before its window is the app's: a mode and colours only.
  ipcMain.on("clawtrate:copied-theme", (event) => {
    event.returnValue = event.senderFrame === event.sender.mainFrame ? words.theme() : null;
  });
  ipcMain.handle("clawtrate:draft-copy", async (event) => {
    // The page asks as it starts, before its window is the app's.
    await ready.promise;
    if (!fromAppPage(event)) throw new NotAvailable();
    return words.copy();
  });
  ipcMain.on("clawtrate:drafts-are", (event, raw: unknown) => {
    const all = fromAppPage(event) ? allDraftsOf(raw) : null;
    if (all) words.replace(all);
  });
  ipcMain.on("clawtrate:drafts-changed", (event, raw: unknown, atOnce: unknown) => {
    const changes = fromAppPage(event) ? draftChangesOf(raw) : null;
    if (changes) words.change(changes, atOnce === true);
  });
  ipcMain.on("clawtrate:storage-written", (event, atOnce: unknown) => {
    if (!fromAppPage(event)) return;
    if (atOnce === true) typed.now();
    else typed.written();
  });
  const updateQuestion = () =>
    updateRestartQuestion(
      () => pageHere()?.recording ?? null,
      () => thisMac?.state ?? null,
      confirmQuit,
      askQuit.losses,
      pageEdits,
      askQuit,
    );
  let saver = false;
  let locked = false;
  const updateMenu = menuUpdates({
    signal: () => AbortSignal.any([goes.signal, menuQuit.signal]),
    inFront: () => isInFront() && !locked && !saver,
    service: () => (started ? updates : null),
    async show(options) {
      if (quitting || endingSession || options.signal?.aborted) return options.cancelId ?? 0;
      const over = window && !window.isDestroyed() && !putAway ? window : null;
      if (over?.isVisible() && !over.isMinimized())
        return (await dialog.showMessageBox(over, options)).response;
      // On macOS an unparented message box blocks even with the promise API, and ignores
      // cancellation. Give the sheet a temporary native parent without opening a page.
      const parent = new BaseWindow({
        frame: false,
        transparent: true,
        hasShadow: false,
        width: 1,
        height: 1,
        show: false,
      });
      try {
        parent.showInactive();
        return (await dialog.showMessageBox(parent, options)).response;
      } finally {
        if (!parent.isDestroyed()) parent.destroy();
      }
    },
    open: (url) => openExternally(url, (page) => shell.openExternal(page)),
    question: updateQuestion,
    send(id) {
      if (!window || window.isDestroyed()) return "closed";
      const page = appWindow();
      page?.webContents.send("clawtrate:update:warning", id);
      return !!page;
    },
  });
  ipcMain.on("clawtrate:update:warning-answer", (event, id: unknown, words: unknown) => {
    if (fromAppPage(event)) updateMenu.answered(id, words);
  });
  const menu = applicationMenu(
    process.platform,
    app.isPackaged,
    (shortcut, fromKey) => {
      if (quitting || !window || window.isDestroyed()) return;
      // An explicit menu choice brings the chat back. A key never acts on a window put away.
      if (process.platform === "darwin" && (putAway || window.isMinimized())) {
        if (fromKey) return;
        bringForward();
      }
      window.webContents.send("clawtrate:shortcut", shortcut);
    },
    (url) => openExternally(url, (page) => shell.openExternal(page)),
    () => {
      // Edit › Undo and Cmd/Ctrl+Z: the app's window runs the Undo it offers, or else its own text
      // undo (`clawtrate:undo-in-page`). Another focused page (developer tools) undoes its own text.
      const focused = allWebContents.getFocusedWebContents();
      if (
        window &&
        !window.isDestroyed() &&
        !putAway &&
        (focused === null || focused === window.webContents)
      )
        window.webContents.send("clawtrate:menu-undo");
      else focused?.undo();
    },
    () => void updateMenu.check(),
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  if (process.platform === "darwin") enableWindowCommands(Menu.getApplicationMenu(), false);
  // The window had no Undo of its own to run: the text undo the undo role would have done.
  ipcMain.on("clawtrate:undo-in-page", (event) => {
    if (window && !window.isDestroyed() && event.sender === window.webContents) event.sender.undo();
  });
  if (process.platform === "darwin" && !app.isPackaged) {
    app.dock?.setIcon(join(RESOURCES, "icon-mac.png"));
  }

  // Before the engine starts: the copy in Applications starts its own. Nothing is asked at login.
  const applications = hidden ? mover() : null;
  // A move cut short may have left Applications without the Clawtrate it had.
  if (realMac) await applications?.clear();
  const place = applications && (await applications.look());
  if (realMac && place && !app.getLoginItemSettings().wasOpenedAtLogin) {
    askingToMove = true;
    const asked = addedOnceFile(join(app.getPath("userData"), "move-asked"));
    if (await askAtStart(place, applications, moveHost(), asked)) return;
    askingToMove = false;
  }
  if (quitting) return;

  // Parse the interface while the engine starts. Neither the first snapshot nor
  // the window is presented until every handler the page will use is in place.
  const ready = Promise.withResolvers<void>();
  ipcMain.handle(
    "clawtrate:hello",
    async (event): Promise<{ info: HostInfo; state: ClawtrateState; origin: string }> => {
      const page = commitsOf(event.sender);
      await ready.promise;
      const { client, info } = engine!;
      const state = client.state;
      // A second read mustn't swallow changes still waiting for the window's next batch.
      if (page === commitsOf(event.sender) && !lastSentState.has(event.sender))
        lastSentState.set(event.sender, state);
      return { info, state, origin: originOf(state) };
    },
  );
  // Nothing starts the helper until a press of Dictate with the person's switch on.
  const macHelper = macSpeech(realMac, process.resourcesPath);
  const helper =
    sandboxSpeech(process.platform, SETUP.kind, hasSwitch("clawtrate-test-dictate")) ?? macHelper;
  if (helper) {
    const kept = (name: string) => join(app.getPath("userData"), name);
    const services = speechServices(
      app.getPath("userData"),
      () => secureBox,
      () => dictation?.sourceChanged(),
      toSpeechService,
    );
    const shown = dictateSwitch(kept("dictate"));
    speech = {
      start: helper,
      choice: { on: () => shown.on() && services.dictation() !== "off", set: shown.set },
      services,
      language: speechLanguage(helper, kept("speech-language"), () => calling?.recheck()),
    };
    hideWhenAway(powerMonitor, () => dictation?.hide());
    // Hiding the entire app (Command-H) need not hide each window separately.
    const id = systemPreferences.subscribeLocalNotification(
      "NSApplicationDidHideNotification",
      () => dictation?.hide(),
    );
    app.on("will-quit", () => systemPreferences.unsubscribeLocalNotification(id));
  }
  // Nothing checks for calls before a window is up: its page asks once it shows a task.
  const callHelper = CALLS
    ? (sandboxCalls(process.platform, SETUP.kind, hasSwitch("clawtrate-test-call")) ?? macHelper)
    : undefined;
  if (callHelper) {
    calls = callCheck(callHelper, callChecks.signal, () => speech?.language.chosen() ?? null);
    hideWhenAway(powerMonitor, () => calling?.stop("This Mac was locked or went to sleep."));
  }
  if (quitting) return;
  // The update handlers are in place before the page loads, as hello is: an ask that comes before
  // the updater has started (an automated check can ask as soon as the bridge exists) waits for it.
  const updater = Promise.withResolvers<Awaited<ReturnType<typeof startDesktopUpdates>>>();
  const withUpdates =
    <A extends unknown[], R>(use: (updates: Awaited<typeof updater.promise>, ...args: A) => R) =>
    async (_event: unknown, ...args: A) =>
      use(await updater.promise, ...args);
  ipcMain.handle(
    "clawtrate:update:restart",
    withUpdates((updates, id: unknown, seen: unknown) => {
      const restart = updates.askRestart(id, seen, updateQuestion());
      if (process.platform !== "win32") return restart;
      restarting += 1;
      return restart.finally(() => (restarting -= 1));
    }),
  );
  ipcMain.handle(
    "clawtrate:update:get",
    withUpdates((updates) => updates.get()),
  );
  ipcMain.handle(
    "clawtrate:update:check",
    withUpdates((updates, track: unknown, revision: unknown) => updates.check(track, revision)),
  );
  ipcMain.handle(
    "clawtrate:update:track",
    withUpdates((updates, track: unknown) => updates.chooseTrack(track)),
  );
  ipcMain.handle(
    "clawtrate:update:download",
    withUpdates((updates, id: unknown) => updates.download(id)),
  );
  ipcMain.handle(
    "clawtrate:update:background",
    withUpdates((updates, on: unknown) => updates.setBackgroundDownload(on)),
  );
  ipcMain.handle(
    "clawtrate:update:idle",
    withUpdates((updates, on: unknown) => updates.setIdleInstall(on)),
  );
  let going: Promise<void> | null = null;
  let arrived = false;
  ipcMain.handle("clawtrate:update:move", async () => {
    if (realMac && applications)
      await (going ??= moveWhenAsked(applications, moveHost(), arrived).finally(
        () => (going = null),
      ));
  });
  const ownHome = engineHome(SETUP.kind, STARTUP.userData, () => app.getPath("userData"));
  const chats = existsSync(join(ownHome, "record.sqlite"));
  const starting = startOnEngine();
  // Opened by macOS at login (#4123), or again by its updater after a quit with no window (#4317):
  // with no window until the person opens it, and at login with no Dock icon until then either.
  const iconMark = join(app.getPath("userData"), "icon-stood");
  const iconLater = iconCanStand(process.platform, process.getSystemVersion?.() ?? "");
  const stood = realMac && iconLater ? afterIconStood(iconMark) : null;
  if (stood?.reopened) menuItem.leaveOut();
  const cameBack =
    (realMac ? cameBackClosed(closedForUpdatePath()) : null) ?? (stood?.closed ? "dock" : null);
  const atLogin = !opensWindow(
    realMac,
    realMac && (cameBack !== null || app.getLoginItemSettings().wasOpenedAtLogin),
  );
  if (atLogin && cameBack !== "dock") app.dock?.hide();
  const first = { ready: ready.promise, chats };
  let firstWindow = atLogin ? null : createWindow({ ...first, waited: readyAfter });
  if (atLogin) {
    // At login the person waits only once they open Clawtrate. Closed again, the start goes on.
    const open = (waited: number) => {
      if (firstWindow) return opening?.front();
      const win = createWindow({ ...first, waited });
      if (startAsks) opening?.hold();
      win.once("closed", () => (firstWindow = null));
      firstWindow = win;
    };
    openAtLoginStart = () => open(0);
    if (openAsked !== null) open(Date.now() - openAsked);
  }
  if (!(await starting)) {
    if (atLogin) app.quit();
    return;
  }
  const { client, info } = engine!;
  const policy = { ...engine!.policy, openService: servicePages.open };
  const userDir = app.getPath("userData");
  // The files added to a message and not sent yet are there after a restart, as its words are.
  if (policy.attachments instanceof WindowFiles)
    policy.attachments.keepIn(join(userDir, "waiting-files"));
  const asksPassword = () => asksForPassword(join(process.resourcesPath, "..", ".."));
  const misplaced = place === "finder" ? "mac-translocated-finder" : "mac-translocated";
  let onFeedRead: (() => void) | undefined;
  let thisMacUpdates: ThisMacUpdater | undefined;
  const important =
    process.platform === "darwin" && app.isPackaged
      ? loadImportantFree(process.resourcesPath)
      : null;
  const updates = await startDesktopUpdates({
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    downloadDir: join(userDir, "updates"),
    store: createUpdatePreferenceStore(join(userDir, "update-preferences.json")),
    // The Windows installer waits for the app to quit before it updates it. The restart has asked.
    ...(process.platform === "win32" && { quitAfterLaunch: quitNow }),
    pauseRuns: async (on, startsOnly, holdsAnswers, afterQuestion) => {
      const heldAnswers = updateHolds === "answers";
      updateHolds = on ? (holdsAnswers ? "answers" : "runs") : undefined;
      // The end of the Windows session paused them too, until the person keeps it. It holds no answers.
      if (!on && sessionAsked) return heldAnswers ? engineProcess?.pauseRuns(true) : undefined;
      if (!on) return letRunsGo();
      const pause = async () => engineProcess?.pauseRuns(on, startsOnly, holdsAnswers);
      if (!thisMac || !engine || !(startsOnly || holdsAnswers)) return pause();
      // Include runs which began just before the pause, even while the dialog blocked main, and
      // answers taken just before they were held. Only on a Mac does the question block main.
      const { local } = engine;
      return pausedAndRead(
        pause,
        () => caughtUp([local]),
        afterQuestion && process.platform === "darwin" ? LINK_BACK_MS : 0,
        () => afterQuestion === true && askQuit.overtaken(),
      );
    },
    ...(process.platform === "darwin" && {
      asksPassword,
      room: (record: number) =>
        updateRoom({ record, running: engineProcess?.schema?.(), home: ownHome, important }),
      hasRoom: async (file: VerifiedArtifact) =>
        (await roomToUnpack({
          file,
          caches: join(userInfo().homedir, "Library", "Caches"),
          important,
        })) || "full",
    }),
    // Asked for every request, so a setting changed meanwhile counts at the next check.
    findProxy: (url) => session.defaultSession.resolveProxy(url.href),
    lookup,
    ...(process.platform === "win32" && { hasRoom: windowsHasRoom }),
    ...(place && { misplaced }),
    changed(snapshot) {
      if (window && !window.isDestroyed())
        window.webContents.send("clawtrate:update:changed", snapshot);
      if (onFeedRead) queueMicrotask(onFeedRead);
      thisMacUpdates?.changed();
    },
  });
  const { runningTrack } = updates.get();
  if (runningTrack) info.runningTrack = runningTrack;
  app.on("will-quit", () => updates.quitting());
  app.on("quit", () => updates.shutdown());
  updater.resolve(updates);
  if (applications && place !== "same" && place !== "newer") {
    // Not what a move of its own puts there: that one ends in a quit.
    const forward = watchArrival(
      async () => !going && (await applications.arrived()) && !going && !quitting,
      () => {
        arrived = true;
        updates.misplaced("mac-in-applications");
      },
    );
    app.on("activate", forward);
    app.on("browser-window-focus", forward);
  }
  // At launch and every hour, by itself: nothing downloads unless background downloads are on.
  updates.checkHourly();
  // Keep the existing updater independent of the optional list, including module and disk failures.
  void observeUpdates(CHAT_UPDATES, async () => {
    const previous = updates.get().lastCheck?.readAt ?? null;
    const { startUpdateList, computerListHandler } = await import("./update/computers.ts");
    const changed = () => {
      if (!window || window.isDestroyed()) return;
      const sender = window.webContents;
      if (fromAppPage({ sender, senderFrame: sender.mainFrame }))
        sender.send("clawtrate:update:computers-changed");
    };
    const list = await startUpdateList({
      changed,
      previous,
      store: client.store,
      clients: engine!.homeClients,
      desktop: () => updates.get(),
      directory: userDir,
      platform: process.platform,
    });
    if (quitting) {
      await list.close();
      return;
    }
    app.once("will-quit", () => {
      onFeedRead = undefined;
      void list.close();
    });
    ipcMain.handle("clawtrate:update:computers", computerListHandler(fromAppPage, list.read));
    onFeedRead = () => {
      void list.check().catch(() => {});
    };
    onFeedRead();
    if (process.platform !== "darwin") return;
    const [{ thisMacUpdate }, { thisMacNotes }] = await Promise.all([
      import("./update/this-mac.ts"),
      import("./update/this-mac-note.ts"),
    ]);
    if (quitting) return;
    const mac = thisMacUpdate({
      updates,
      rows: list.read,
      clients: engine!.homeClients,
      own: () => thisMac?.state ?? null,
      busy: () =>
        (thisMac !== null && engineBusy(thisMac.state)) ||
        engine!.setup.by !== null ||
        sendsGoing.any() ||
        calling?.going() === true,
      question: updateQuestion,
      overtaken: askQuit.overtaken,
      notes: thisMacNotes(userDir),
      open: (url) => openExternally(url, (page) => shell.openExternal(page)),
      changed(now) {
        if (!window || window.isDestroyed()) return;
        const sender = window.webContents;
        if (fromAppPage({ sender, senderFrame: sender.mainFrame }))
          sender.send("clawtrate:update:this-mac-changed", now);
      },
    });
    app.once("will-quit", mac.close);
    for (const [name, answer] of [
      ["get", mac.get],
      ["update", mac.update],
      ["stop", mac.stop],
      ["seen", mac.seen],
      ["download-page", mac.openDownloadPage],
    ] as const)
      ipcMain.handle(`clawtrate:update:this-mac:${name}`, (event, id: unknown, how: unknown) =>
        fromAppPage(event) ? answer(id, how) : null,
      );
    // Many changes of the bots' state in a row are one look.
    let looks = false;
    const look = () => {
      if (looks) return;
      looks = true;
      setImmediate(() => {
        looks = false;
        mac.changed();
      });
    };
    client.store.subscribe(look);
    thisMac?.store.subscribe(look);
    await mac.open();
    thisMacUpdates = mac;
  });
  if (process.platform === "darwin") {
    powerMonitor.on("lock-screen", () => (locked = true));
    powerMonitor.on("unlock-screen", () => (locked = false));
    const saverOn = systemPreferences.subscribeNotification(
      "com.apple.screensaver.didstart",
      () => {
        saver = true;
        atChat?.look();
      },
    );
    const saverOff = systemPreferences.subscribeNotification(
      "com.apple.screensaver.didstop",
      () => {
        saver = false;
        atChat?.look();
      },
    );
    app.on("will-quit", () => {
      systemPreferences.unsubscribeNotification(saverOn);
      systemPreferences.unsubscribeNotification(saverOff);
    });
    const idleHere = () => ({
      away: locked || saver,
      idleMs: powerMonitor.getSystemIdleTime() * 1000,
      unsent: unsentHere(),
      sending: sendsGoing.any(),
      now: Date.now(),
    });
    updates.installWhenIdle(
      async () =>
        thisMacUpdates?.busy() !== true &&
        idleInstallHold({
          // A client that can't read the list leaves it unread, so the update waits.
          devices: thisMac
            ? await (thisMac as HostClient & Partial<Pick<EngineClient, "read">>)
                .read?.("devices.list", {})
                .catch(() => undefined)
            : [],
          asksPassword: asksPassword(),
          engine: thisMac?.state ?? null,
          ...idleHere(),
        }) === null,
      () => idleInstallQuit(thisMac?.state ?? null, idleHere()),
    );
  }
  // The platform, for This Mac in Machines.
  info.setup = { platform: process.platform };
  // An install that connected to an OpenClaw gateway: its first launch on the engine says so, on a
  // person's own launch only, until its first run is skipped or its bots are brought over.
  const gatewayBefore = SETUP.kind === "production" ? readGatewayBefore(userDir) : null;
  if (gatewayBefore !== null) info.gatewayBefore = gatewayBefore;
  ipcMain.handle("clawtrate:gatewayWelcomeSeen", (event) => {
    if (!fromAppPage(event)) throw new Error("not the app's page");
    if (gatewayBefore !== null) markGatewayWelcomeSeen(userDir);
  });

  if (
    await installDraftReturn(userDir, (file) => {
      ipcMain.handle("clawtrate:draft-place:take", (event) =>
        fromAppPage(event) ? file.take() : null,
      );
      ipcMain.handle("clawtrate:draft-place:save", (event, place, origin: unknown) =>
        fromAppPage(event) && origin === originOf(client.state) ? file.save(place) : false,
      );
    })
  )
    info.draftReturn = true;

  // One bridge session per document. A renderer can disappear without sending pagehide.
  const sessions = new Map<number, BridgeSession>();
  // The page can report a cover before its first command opens a session.
  const coveredChats = new WeakSet<WebContents>();
  const applyCommand = <C extends BridgeCommand>(session: BridgeSession, command: C) =>
    sendsGoing.follow(command, session.apply(command));
  ipcMain.handle("clawtrate:command", async (event, raw: unknown, origin: unknown) => {
    const command = parseBridgeCommand(raw);
    // The files a page added are this app's to keep or let go, whichever computer is in use by now.
    const store = policy.attachments;
    const files =
      store &&
      answerWaitingFiles(
        command,
        store,
        (ids) => origin !== originOf(client.state) || !store.belongTo(ids, client.state.botHomeId),
      );
    if (files) return files.answer;
    if (
      command.type !== "useBotHome" &&
      command.type !== "retryBotHome" &&
      origin !== originOf(client.state)
    ) {
      // A Google sign-in or removal always answers with a kind.
      if (isGoogleCommand(command)) return { kind: "failed" };
      throw new Error(CONNECTION_CHANGED);
    }
    const ids =
      "attachmentIds" in command
        ? command.attachmentIds
        : "attachmentId" in command
          ? [command.attachmentId]
          : [];
    // Those from before this start are read from the disk now, and stay with this page.
    if (store instanceof WindowFiles && command.type !== "releaseAttachments")
      store.bring(ids, event.sender.id);
    // Files given to the bots of another computer don't go to this one's.
    if (ids.length && !policy.attachments?.belongTo(ids, client.state.botHomeId))
      throw new Error(FILE_NOT_KEPT);
    const contents = event.sender;
    let session = sessions.get(contents.id);
    if (!session) {
      const id = contents.id;
      const recovery = windowRecovery(contents, () => {
        const old = sessions.get(id);
        sessions.delete(id);
        if (window && !window.isDestroyed() && window.webContents === contents)
          notifications.calling(null);
        old?.dispose();
        // Nothing can name the files that page added and didn't send any more.
        policy.attachments?.releasePage(id);
      });
      session = engine!.session(policy, recovery);
      sessions.set(id, session);
      if (coveredChats.has(contents) || (putAway && window?.webContents === contents))
        session.away?.(true);
    }
    // This Mac's background engine: the same guard, and none once the app quits.
    if (isBackgroundEngineCommand(command)) {
      const still = stillAppPage(event);
      return answerBackgroundEngineCommand(
        command,
        backgroundEngine,
        still,
        () => quitting,
        () => shell.openExternal(LOGIN_ITEMS),
      );
    }
    // Another computer's setup link is a credential: only the app's own page uses one, only while
    // that page is still there, and only values come back.
    if (isOtherComputerCommand(command))
      return answerOtherComputerCommand(
        command,
        engine,
        stillAppPage(event),
        process.platform === "darwin" ? (url) => shell.openExternal(url) : undefined,
      );
    // A machine reached over SSH: what runs there runs only for the app's own page.
    if (isMachineCommand(command))
      return answerMachineCommand(command, engine, stillAppPage(event), (link) =>
        shell.openExternal(link),
      );
    // A change to the computers a bot elsewhere asks for: only the app's own page answers.
    if (command.type === "answerComputerAsk")
      return stillAppPage(event)() && !quitting
        ? asking.answer(command.askId, command.yes)
        : { kind: "failed" };
    // This computer on the same Wi-Fi, and Turn off sharing: the same guard, on its own engine.
    if (command.type === "phoneTailscaleLook" && pairedLook && !quitting && stillAppPage(event)())
      return pairedLook(command.engineId);
    if (isPhoneWifiCommand(command))
      return answerPhoneWifiCommand(command, thisMacPhone, stillAppPage(event));
    // A Google sign-in or removal: the same guard, on its own engine, for the connection drawn.
    if (isGoogleCommand(command)) return google.answer(command, stillAppPage(event));
    // A device let in to the engine in use, renamed or removed: the same guard, on the list read.
    if (isPairedDeviceCommand(command))
      return answerPairedDeviceCommand(command, pairedDevices, stillAppPage(event));
    // A code for a person of the engine in use: the same guard.
    if (isPersonCodeCommand(command))
      return answerPersonCodeCommand(command, devicesInUse(), stillAppPage(event));
    // This app's own device there, marked as the person's own: the same guard.
    if (isOwnMarkCommand(command))
      return answerOwnMarkCommand(command, ownMark, stillAppPage(event));
    // Only the command's plain-data answer crosses back to the renderer. A refusal that names its
    // task crosses as a value, as IPC keeps only an error's words; any other error as it is.
    return applyCommand(session, command).catch(crossedRefusal);
  });
  // Files arrive as bytes, never as paths: a renderer cannot make this process read a file of its choosing.
  ipcMain.handle("clawtrate:attach", (event, raw: unknown, origin: unknown) => {
    if (origin !== originOf(client.state)) throw new Error(CONNECTION_CHANGED);
    const file = raw as { name?: unknown; type?: unknown; data?: unknown } | null;
    const data = file?.data;
    if (!(data instanceof ArrayBuffer)) throw new Error("invalid file");
    const store = policy.attachments!;
    const meta = { fileName: file?.name, mimeType: file?.type };
    store.check(meta, data.byteLength);
    return store.add(
      meta,
      data.byteLength,
      () => Buffer.from(data).toString("base64"),
      client.state.botHomeId,
      event.sender.id,
    );
  });
  // Saving a file the Work pane holds: its bytes arrive, never a path; the person picks
  // where in the system's save dialog, starting in Downloads, and only that file is written.
  // No more than the largest content a reader sends, and one dialog at a time: a page cannot
  // make this process hold more (`PendingSaves`, counted as `saves` in docs/decisions.md).
  const saves = new PendingSaves();
  ipcMain.handle("clawtrate:save", (event, raw: unknown): Promise<SaveResult> => {
    const file = raw as { name?: unknown; data?: unknown } | null;
    const data = file?.data;
    if (!(data instanceof ArrayBuffer)) throw new Error("invalid file");
    // The bytes move out of the request, which Electron keeps until the answer: one copy, here.
    const ticket = saves.hold(event.sender.id, data);
    return saveHeld(saves, ticket, event.sender, safeFileName(file?.name));
  });
  // Saving a file a bot handed over, on the engine: the page names it by the engine's ids and the
  // engine its row was drawn from, never by its bytes or a path. Only a file of a task the page has
  // open, up to the engine's own limit, and one save of a file at a time.
  const handedSaves = new Set<string>();
  ipcMain.handle(
    "clawtrate:saveAppExport",
    async (event, raw: unknown): Promise<HandedSaveResult> => {
      const file = raw as {
        appId?: unknown;
        stamp?: unknown;
        name?: unknown;
        collection?: unknown;
      } | null;
      const session = sessions.get(event.sender.id);
      if (!session || !file) throw new NotAvailable();
      const command = parseBridgeCommand({
        type: "exportApp",
        appId: file.appId,
        stamp: file.stamp,
      });
      const { collection } = file;
      if (command.type !== "exportApp" || (collection !== null && !isAppKey(collection)))
        throw new Error("Invalid app export.");
      const key = JSON.stringify(["app", command.appId, collection]);
      if (handedSaves.has(key)) return { status: "busy", message: ALREADY_SAVING };
      handedSaves.add(key);
      try {
        return await saveHanded(event.sender, safeFileName(file.name), {
          size: null,
          async *pieces() {
            const parts = appExportParts(collection, (after) =>
              applyCommand(session, { ...command, ...(after !== undefined && { after }) }),
            );
            for await (const part of parts) yield Buffer.from(part);
          },
        });
      } finally {
        handedSaves.delete(key);
      }
    },
  );
  ipcMain.handle("clawtrate:saveHanded", async (event, raw: unknown): Promise<HandedSaveResult> => {
    const file = raw as {
      taskId?: unknown;
      fileId?: unknown;
      name?: unknown;
      stamp?: { gatewayId?: unknown; target?: unknown } | null;
    } | null;
    const { taskId, fileId } = file ?? {};
    if (engine === null) throw new NotAvailable();
    if (typeof taskId !== "string" || typeof fileId !== "string") throw new Error("invalid file");
    if (!sessions.get(event.sender.id)?.openTasks().has(taskId)) throw new Error(NOT_OPEN_IN_VIEW);
    const stamp = {
      gatewayId: typeof file?.stamp?.gatewayId === "string" ? file.stamp.gatewayId : null,
      target: Number(file?.stamp?.target),
    };
    const name = safeFileName(file?.name);
    // Refused before any dialog, as a value: IPC would put its own words before an error's.
    const refused = (message: string): SaveResult => ({
      status: "failed",
      message,
      target: "absent",
    });
    let handed: ReturnType<typeof engine.handedFile>;
    try {
      handed = engine.handedFile(stamp, taskId, fileId);
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error));
    }
    if (handed.size > MAX_SENT_FILE_BYTES) return refused(fileTooLarge(name));
    const key = JSON.stringify([taskId, fileId]);
    // Still being saved from an earlier press: nothing failed, and that save says how it ended.
    if (handedSaves.has(key)) return { status: "busy", message: ALREADY_SAVING };
    handedSaves.add(key);
    try {
      return await saveHanded(event.sender, name, handed);
    } finally {
      handedSaves.delete(key);
    }
  });
  // Saving a file of a bot's folder, as it is on the engine now: named by where it is, as the reader
  // that opened it names it, and read from the engine, which decides whether it may be. Only of a
  // task the page has open, or of the folder itself.
  ipcMain.handle(
    "clawtrate:saveWorkFile",
    async (event, raw: unknown): Promise<HandedSaveResult> => {
      const asked = raw as {
        file?: { kind?: unknown; key?: unknown; botId?: unknown; path?: unknown } | null;
        name?: unknown;
        stamp?: { gatewayId?: unknown; target?: unknown } | null;
      } | null;
      if (engine === null) throw new NotAvailable();
      const { kind, key, botId, path } = asked?.file ?? {};
      if (typeof path !== "string") throw new Error("invalid file");
      let place: WorkFilePlace;
      if (kind === "task" && typeof key === "string") place = { kind, key, path };
      else if (kind === "workspace" && typeof botId === "string") place = { kind, botId, path };
      else throw new Error("invalid file");
      if (place.kind === "task" && !sessions.get(event.sender.id)?.openTasks().has(place.key))
        throw new Error(NOT_OPEN_IN_VIEW);
      const stamp = {
        gatewayId: typeof asked?.stamp?.gatewayId === "string" ? asked.stamp.gatewayId : null,
        target: Number(asked?.stamp?.target),
      };
      const saving = JSON.stringify(place);
      if (handedSaves.has(saving)) return { status: "busy", message: ALREADY_SAVING };
      handedSaves.add(saving);
      try {
        let file: Awaited<ReturnType<typeof engine.workFile>>;
        try {
          file = await engine.workFile(stamp, place);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { status: "failed", message, target: "absent" };
        }
        return await saveHanded(event.sender, safeFileName(asked?.name), file);
      } finally {
        handedSaves.delete(saving);
      }
    },
  );
  // Saving several of them at once: ids alone, as above, of a task the page has open. Their names
  // come from the engine, the folder from the person, and only each file's end goes back.
  ipcMain.handle(
    "clawtrate:saveHandedFiles",
    async (event, raw: unknown): Promise<HandedFilesSaveResult> => {
      const asked = raw as {
        taskId?: unknown;
        fileIds?: unknown;
        stamp?: { gatewayId?: unknown; target?: unknown } | null;
      } | null;
      const { taskId, fileIds } = asked ?? {};
      const runtime = engine;
      if (runtime === null) throw new NotAvailable();
      if (
        typeof taskId !== "string" ||
        !Array.isArray(fileIds) ||
        fileIds.length === 0 ||
        fileIds.length > MAX_HANDED_FILES ||
        !fileIds.every((id): id is string => typeof id === "string")
      )
        throw new Error("invalid files");
      if (!sessions.get(event.sender.id)?.openTasks().has(taskId))
        throw new Error(NOT_OPEN_IN_VIEW);
      const stamp = {
        gatewayId: typeof asked?.stamp?.gatewayId === "string" ? asked.stamp.gatewayId : null,
        target: Number(asked?.stamp?.target),
      };
      const files = fileIds.map((fileId) => {
        try {
          const file = runtime.handedFile(stamp, taskId, fileId);
          return file.size > MAX_SENT_FILE_BYTES ? fileTooLarge(file.name) : file;
        } catch (error) {
          return saveFailure(error);
        }
      });
      // None of them can be read: said before any picker.
      if (files.every((file) => typeof file === "string"))
        return {
          status: "done",
          files: files.map((message) => ({ status: "failed", message })),
        };
      const keys = new Set(fileIds.map((fileId) => JSON.stringify([taskId, fileId])));
      if ([...keys].some((key) => handedSaves.has(key)))
        return { status: "busy", message: ALREADY_SAVING };
      for (const key of keys) handedSaves.add(key);
      try {
        return await saveHandedFiles(event.sender, files);
      } finally {
        for (const key of keys) handedSaves.delete(key);
      }
    },
  );
  // Only the host chooses a destination or knows a saved picture's path.
  const pictures = new OpenedPictures(
    join(app.getPath("userData"), "picture-downloads"),
    {
      downloads: () => app.getPath("downloads"),
      choose: async () => {
        const chosen = await dialog.showOpenDialog({
          title: "Save and open…",
          message: "Choose where to save the picture. Clawtrate couldn’t save it in Downloads.",
          buttonLabel: "Save and open…",
          properties: ["openDirectory", "createDirectory"],
        });
        return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
      },
      show: (path) => shell.showItemInFolder(path),
    },
    (path) => shell.openPath(path),
  );
  // The line that marks this Mac as the person's own on another computer, opened in Terminal: a file
  // of this process's making, as above, and none in the setup sandbox.
  const terminal = terminalFiles({
    root: join(app.getPath("userData"), "open-terminal"),
    openPath: (path) => shell.openPath(path),
  });
  terminal.clear();
  app.on("will-quit", () => terminal.clear());
  ownMark = ownMarkHost(devicesInUse, {
    windows: process.platform === "win32",
    ...(process.platform === "darwin" &&
      SETUP.kind !== "sandbox" && { openTerminal: terminal.open }),
  });
  // A work invitation stays between this window and its own utility process, even when
  // another computer's bots are in front. Never put it on an engine command or an open URL.
  ipcMain.handle("clawtrate:joinWork", async (event, text: unknown) => {
    const still = stillAppPage(event);
    if (
      !realMac ||
      quitting ||
      event.sender !== appWindow()?.webContents ||
      !still() ||
      !engineProcess?.joinWork
    )
      return "unavailable";
    if (typeof text !== "string" || !readWorkInvitation(text)) return "failed";
    try {
      const result = await engineProcess.joinWork(text);
      return still() ? result : "unconfirmed";
    } catch {
      return "unconfirmed";
    }
  });
  ipcMain.handle("clawtrate:localWork", async (event, request: LocalWorkRequest) => {
    const still = stillAppPage(event);
    if (
      !realMac ||
      quitting ||
      event.sender !== appWindow()?.webContents ||
      !still() ||
      !engineProcess?.localWork
    )
      return "unavailable";
    try {
      if (
        request?.kind !== "read" &&
        (request?.kind !== "leave" ||
          typeof request.home?.id !== "string" ||
          typeof request.home?.name !== "string")
      )
        return "unavailable";
      const result = await engineProcess.localWork(
        request.kind === "read"
          ? { kind: "read" }
          : { kind: "leave", home: { id: request.home.id, name: request.home.name } },
      );
      return still() ? result : "unavailable";
    } catch {
      return "unavailable";
    }
  });
  // Paste in Connect to another computer: only setup codes or work invitations, only for the
  // app's own page; the page itself can't read the clipboard.
  ipcMain.handle("clawtrate:pasteSetupLink", async (event) => {
    const still = stillAppPage(event);
    if (!still()) return null;
    const link = pastedSetupCode(await clipboard.readText());
    return still() ? link : null;
  });
  // Choose folder in Bring your bots over: the system's folder picker, hidden folders shown, as
  // homes are. Only the chosen path goes back; the engine checks it is a home of the person's.
  ipcMain.handle("clawtrate:chooseFolder", async (event) => {
    const still = stillAppPage(event);
    if (!still()) return null;
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options = {
      defaultPath: app.getPath("home"),
      properties: ["openDirectory", "showHiddenFiles"] as Array<
        "openDirectory" | "showHiddenFiles"
      >,
    };
    const chosen = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    return still() && !chosen.canceled ? (chosen.filePaths[0] ?? null) : null;
  });
  ipcMain.handle("clawtrate:openPicture", (event, raw: unknown) => {
    if (!fromAppPage(event)) throw new Error("not the app's page");
    return pictures.open(raw);
  });
  ipcMain.handle("clawtrate:showPicture", (event, id: unknown) => {
    if (!fromAppPage(event)) throw new Error("not the app's page");
    return pictures.show(id);
  });
  // Waiting or unread tasks on the dock (macOS, Linux) or the taskbar button (Windows).
  const dot = nativeImage.createFromBitmap(Buffer.from(dotBitmap(16, [10, 110, 92])), {
    width: 16,
    height: 16,
  });
  // The page's background, each time the theme changes: the window takes it now and opens on it.
  ipcMain.on("clawtrate:background", (event, raw: unknown) => {
    const color = windowBackgroundOf(raw);
    if (!color || !fromAppPage(event)) return;
    BrowserWindow.fromWebContents(event.sender)?.setBackgroundColor(color);
    writeWindowBackground(join(app.getPath("userData"), "window-background"), color);
  });
  // Trackpad feedback on a Mac, from the module packaging builds into the app; none without it.
  const nativeHaptics =
    process.platform === "darwin" && app.isPackaged ? loadHaptics(process.resourcesPath) : null;
  if (nativeHaptics) {
    const haptic = hapticGate(nativeHaptics, () => performance.now());
    ipcMain.on("clawtrate:haptic", (event, raw: unknown) => {
      if (window && fromAppPage(event)) haptic(raw, window);
    });
  }
  // The Mac's thermal state, for a moving wallpaper to hold while it is serious or critical. Only
  // the state's word crosses; battery alone is never read for it.
  ipcMain.handle("clawtrate:thermal:get", (event) =>
    fromAppPage(event) && process.platform === "darwin"
      ? powerMonitor.getCurrentThermalState()
      : "unknown",
  );
  if (process.platform === "darwin")
    powerMonitor.on("thermal-state-change", (details) => {
      if (window && !window.isDestroyed())
        window.webContents.send("clawtrate:thermal", details.state);
    });
  // Whether the Mac is in Low Power Mode, for the same hold (#3406): read from `pmset -g` at start
  // and on each power-state change macOS posts, never polled. Only on or off crosses.
  let lowPower = false;
  watchLowPower(
    (on) => {
      lowPower = on;
      if (window && !window.isDestroyed()) window.webContents.send("clawtrate:low-power", on);
    },
    { notifications: systemPreferences },
  );
  ipcMain.handle("clawtrate:tailscale:app", (event) =>
    openTailscaleApp(fromAppPage(event), (path) => shell.openPath(path)),
  );
  ipcMain.handle("clawtrate:tailscale:certificates", (event) =>
    openTailscaleCertificates(fromAppPage(event), (url) => shell.openExternal(url)),
  );
  ipcMain.handle("clawtrate:page:open", (event, url: unknown) =>
    openPage(fromAppPage(event), url, (page) => shell.openExternal(page)),
  );
  ipcMain.handle("clawtrate:low-power:get", (event) => fromAppPage(event) && lowPower);
  // The two Mac permissions, for Settings (#4657). Reading them never asks macOS for one; a press
  // on one not given does, and opens its page. Only the person gives it there. Nothing to tell
  // where no bot can use this Mac.
  ipcMain.handle("clawtrate:mac-permissions:get", (event) =>
    macMode && fromAppPage(event) ? macPermissions(helpers(), accessible) : {},
  );
  ipcMain.on("clawtrate:mac-permissions:open", (event, raw: unknown) => {
    if (macMode && fromAppPage(event) && (raw === "recording" || raw === "accessibility"))
      void openPermission(helpers(), raw, accessible, (url) => shell.openExternal(url));
  });
  if (process.platform === "darwin") {
    dock = dockCount(
      () => client.state,
      (count) => app.setBadgeCount(count),
      firstWindow !== null,
    );
    batchSnapshots(client.store.subscribe, dock.look);
  }
  ipcMain.on("clawtrate:badge", (event, raw: unknown) => {
    const count = parseBadgeCount(raw);
    if (count === null) return;
    if (dock) {
      // A last count from a closed window must not take the Dock back.
      if (event.sender === window?.webContents) dock.page(count);
      return;
    }
    applyTaskBadge(
      {
        platform: process.platform,
        setBadgeCount: (value) => app.setBadgeCount(value),
        setOverlay: (icon, description) => {
          for (const win of BrowserWindow.getAllWindows()) {
            win.setOverlayIcon(icon ? dot : null, description);
          }
        },
      },
      count,
    );
  });
  ipcMain.on("clawtrate:app-setting:answer", (event, id: unknown, answer: unknown) => {
    if (fromAppPage(event)) pageSettingsHere.answered(id, answer);
  });
  ipcMain.on(
    "clawtrate:unsent",
    (event, unsent: unknown, lost: unknown, entries: unknown, edits: unknown) => {
      if (process.platform === "linux" || !fromAppPage(event) || !committedPage) return;
      const count = (n: unknown) =>
        typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
      committedPage.entries = count(entries);
      const report = edits && typeof edits === "object" ? edits : {};
      committedPage.edits = {
        pages: "pages" in report ? count(report.pages) : 0,
        files: "files" in report ? count(report.files) : 0,
        marks:
          "marks" in report && Array.isArray(report.marks)
            ? report.marks.filter((mark) => typeof mark === "string" && mark.length === 36)
            : [],
      };
      committedPage.unsent = typeof unsent === "number" ? unsent : unsent === true;
      const waiting = () => committedPage?.lost.find((key) => key.startsWith(RECORDING_DRAFT));
      const before = waiting();
      committedPage.lost = Array.isArray(lost) ? lost.filter((key) => typeof key === "string") : [];
      // Its key is its chat's: a later one there has the same once this one is gone.
      if (waiting() !== before) committedPage.recording = waiting() ? randomUUID() : null;
    },
  );
  // This only leaves a real key with the focused page. It cannot send input by itself.
  ipcMain.on("clawtrate:computer-keys", (event, focused: unknown) => {
    if (process.platform !== "win32" || !fromAppPage(event) || !committedPage) return;
    committedPage.computerKeys = focused === true;
  });
  // The window's menu, from the title row's menu button or Alt or F10: Windows shows no menu bar.
  ipcMain.on("clawtrate:window-menu", (event, raw: unknown) => {
    if (process.platform !== "win32" || !fromAppPage(event)) return;
    const owner = BrowserWindow.fromWebContents(event.sender);
    const at = owner && menuAt(raw, event.sender.getZoomFactor(), owner.getContentBounds());
    if (owner && at) Menu.getApplicationMenu()?.popup({ window: owner, ...at });
  });
  // A window put away is no one reading, also while it leaves full screen.
  const inFront = () => !!window && !window.isDestroyed() && !putAway && window.isFocused();
  // System notifications (docs/design/notifications.md): made here from the engine's state, so
  // they come with the window closed too. Choosing one brings the window, which takes its task.
  // Only a person's own packaged app reaches the system: never a development build or a test.
  const ownEngine = engine!.local.state.connection.gatewayId;
  const notificationFile = notificationFileAt(join(userDir, "notifications.json"));
  const localHome = (device: string) => pairingId({ kind: "local", device });
  const notifications = startNotifications({
    system: systemNotifierFor(SETUP.kind, () =>
      electronNotifier(
        Notification,
        addedOnceFile(join(userDir, "request-notified")),
        appUserModelId ? removeWindowsToasts : undefined,
        appUserModelId ? windowsNotificationSetting : undefined,
      ),
    ),
    file:
      thisMacCopiedFrom === undefined || ownEngine === null
        ? notificationFile
        : notificationsOfCopy(
            notificationFile,
            addedOnceFile(join(userDir, `notifications-of-${ownEngine}`)),
            [
              [thisMacCopiedFrom, ownEngine],
              [localHome(thisMacCopiedFrom), localHome(ownEngine)],
            ],
          ),
    platform: process.platform,
    focused: inFront,
    current: () => client.state,
    homes: engine!,
    ownEngine,
    joined: thisMac === null,
    openedWith,
    startedAway: atLogin,
    now: () => Date.now(),
    clock: clockHere,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    changed(snapshot) {
      if (window && !window.isDestroyed())
        window.webContents.send("clawtrate:notifications:changed", snapshot);
    },
    chosen(late) {
      if (quitting) return;
      if (!late || !window) openWindow();
      if (window && !window.isDestroyed()) window.webContents.send("clawtrate:notifications:open");
    },
    comeForward: openWindow,
    unreached(homeId) {
      if (window && !window.isDestroyed())
        window.webContents.send("clawtrate:notifications:unreached", homeId);
    },
    // A summary asks for the same list as a bare link.
    showWaiting() {
      links.receive(OPEN_LINK);
      openWindow();
    },
  });
  // A notification that waits for its computer moves nobody who has gone on to something else.
  windowUsed = notifications.used;
  app.on("browser-window-blur", () => notifications.inFront(false));
  app.on("browser-window-focus", () => notifications.inFront(true));
  // What a bot the person asked from here changes of the app's own settings (#3873).
  carryAppSettings(engine!, [
    pageSettingsHere,
    notificationSettings(notifications, clockHere, Date.now),
    updateSettings(updates),
    keyAsks.part,
  ]);
  // A question a bot on another computer brings up, while no window is in use to open it in.
  void followAsks(asking, notifications, openWindow);
  // Every state, not a batch of them: a run that starts and ends within one batch still notifies.
  // Only a state a gateway event made notifies; what a read brought is taken in silently.
  followEngine(notifications, client);
  // The engine still notifies with the window closed. No renderer can clear its call then.
  app.on("window-all-closed", () => {
    notifications.calling(null);
    notifications.inFront(false);
  });
  windowAway = (on) => {
    if (on) {
      notifications.calling(null);
      notifications.inFront(false);
      refreshMenuBar?.();
    }
    // Nobody reads the chat open in a window put away: a reply there is unread on every device.
    if (window && !window.isDestroyed()) {
      const page = window.webContents;
      sessions.get(page.id)?.away?.(on || coveredChats.has(page));
    }
  };
  // On macOS as the quit begins, while the computers a waiting question may be on are still known.
  if (process.platform === "darwin")
    app.on("before-quit", () => {
      if (quitting) notifications.stop();
    });
  // The end of the quit, which nothing cancels: those left stay in Notification Center. Not when an
  // update was handed to macOS, whether or not it restarts the app: that quit is as it was, until
  // a notification is seen to outlast one version of the app taking another's place.
  const keepNotices =
    process.platform === "darwin" && app.isPackaged ? loadNotices(process.resourcesPath) : null;
  app.on("quit", () => {
    const left = notifications.stop();
    if (!updates.handedOff) keepNotices?.(left);
  });
  serveNotifications(
    notifications,
    fromAppPage,
    {
      handle: (channel, answer) => ipcMain.handle(channel, answer),
      on: (channel, listen) => void ipcMain.on(channel, listen),
    },
    () => openSystemNotifications(process.platform, (url) => shell.openExternal(url)),
  );
  // The chat somebody is at here: its answers don't also go to their phones (#5276). Never from a
  // Mac build that isn't told when a bot has the Mac. No bot or paired device has a Windows PC.
  const windows = process.platform === "win32";
  if (windows || (process.platform === "darwin" && macMode !== "local")) {
    const following = followAtChat({
      app,
      power: powerMonitor,
      inFront: () =>
        !saver && inFront() && !(windows && (window!.isMinimized() || !window!.isVisible())),
      // Windows also says when it was locked before the app started, and that its screen saver is on.
      ...(windows && {
        inUse: () => powerMonitor.getSystemIdleState(AT_CHAT_MS / 1000) === "active",
      }),
      driven: () => macDriven,
      tell: (chat) => {
        if (chat !== null) notifications.atChat(chat);
        if (window && !window.isDestroyed()) sessions.get(window.webContents.id)?.present?.(chat);
      },
    });
    atChat = following;
  }
  ipcMain.on("clawtrate:chat-on-screen", (event, chat: unknown) => {
    if (!fromAppPage(event)) return;
    const page = event.sender;
    if (typeof chat === "string") coveredChats.delete(page);
    else coveredChats.add(page);
    sessions.get(page.id)?.away?.(putAway || coveredChats.has(page));
    atChat?.show(chat);
  });
  const sendState = (state: ClawtrateState) => {
    // A snapshot can fire after the window closed, during quit for one.
    if (!window || window.isDestroyed()) return;
    const wc = window.webContents;
    const prev = lastSentState.get(wc);
    // Before hello the page has no listener. Its initial snapshot includes these changes.
    if (prev === undefined) return;
    const patch = diffState(prev, state);
    if (patch === null) return;
    lastSentState.set(wc, state);
    wc.send("clawtrate:state-patch", patch, originOf(state));
  };
  // Let the first ready chat through as soon as the engine supplies it. Keep batching
  // later changes, including every token of a streaming reply, at the ordinary rate.
  batchSnapshots(client.store.subscribe, sendState, 16, (state) => {
    if (!window || window.isDestroyed()) return false;
    const sent = lastSentState.get(window.webContents);
    if (sent?.botHomeId !== state.botHomeId) return true;
    const previous = sent?.transcripts;
    if (!previous || previous === state.transcripts) return false;
    return Object.keys(state.transcripts).some(
      (key) => state.transcripts[key]?.status === "ready" && previous[key]?.status !== "ready",
    );
  });

  // The app registers no scheme itself: macOS reads it from Info.plist and the Windows installer
  // writes it (packaging/config.ts, installer.nsh). Only the app's page in the current window takes a
  // waiting link: any other caller gets nothing and leaves the link for it.
  ipcMain.handle("clawtrate:link:take", (event) => (fromAppPage(event) ? links.take() : null));

  if (quitting || firstWindow?.isDestroyed()) return;
  started = true;
  window = firstWindow;
  dictation?.tell();
  serviceSettings?.tell();
  ready.resolve();
  // At login: with nothing to keep working here, it goes, unless the person opened it meanwhile.
  // After an update, an app that was in the Dock stays there.
  if (atLogin) {
    const next = afterLoginStart(
      openAsked !== null,
      cameBack === "dock" || worksWithoutWindow(process.platform, menuState(), menuItem.active),
    );
    if (next === "quit") {
      app.quit();
      return;
    }
  }
  // Local routines keep running even when the window is reading a remote chat.
  if (thisMac || backgroundEngine?.engine) {
    const device = deviceMenuRequest(
      () =>
        !quitting &&
        (process.platform === "darwin" || process.platform === "win32") &&
        thisMac &&
        thisMacPhone &&
        devicesInUse()?.client === thisMac &&
        offersDeviceCode(client.state)
          ? originOf(client.state)
          : null,
      openWindow,
      () => appWindow()?.webContents.send("clawtrate:device-menu"),
    );
    ipcMain.on("clawtrate:device-menu:take", (event) => {
      if (!fromAppPage(event)) return;
      const origin = device.take();
      if (origin !== null) event.sender.send("clawtrate:device-menu:show", origin);
    });
    const refresh = () =>
      menuItem.show(
        menuBarOf(process.platform, thisMac?.state ?? null, inBackground()),
        {
          open: openWindow,
          quit: () => app.quit(),
          choose: notifications.choose,
          // What the computer view's button sends. The menu then says what the engine answers.
          control: (take) => {
            const own = thisMac as (HostClient & Partial<Pick<EngineClient, "call">>) | null;
            void own?.call?.("computer.control", { take }).catch(() => {});
          },
        },
        device.choice(),
      );
    refreshMenuBar = refresh;
    if (thisMac) batchSnapshots(thisMac.store.subscribe, refresh);
    batchSnapshots(client.store.subscribe, refresh);
    app.on("window-all-closed", refresh);
    app.on("browser-window-created", refresh);
    menuItem.wait(iconLater);
    refresh();
    iconHold =
      stood?.watch === true && !hidden
        ? holdForIcon(
            engineProcess,
            () => caughtUp([engine!.local]),
            // A state with no tasks read says nothing of them.
            () => !menuState()?.discovery.tasksRead || workHold(menuState()) !== null,
            () => quitting || endingSession || sessionAsked || updateHolds !== undefined,
          )
        : undefined;
    const makeLater = async () => {
      const watch = await iconHold?.();
      // No wait from here to the icon: new runs are held until this turn is over (`holdForIcon`).
      menuItem.wait(false);
      const closed = !window || putAway;
      makeIcon(refresh, watch ? { app: macApp, mark: iconMark, closed } : null);
    };
    // The start is through without it: the window, the Dock icon and the chats don't wait for it.
    if (iconLater) setTimeout(() => void makeLater(), ICON_LATER_MS);
  }
  if (realMac && macApp === APPLICATIONS_PLACE) void mover().clear();
  const openAtLogin = () => app.setLoginItemSettings({ openAtLogin: true });
  if (realMac && !hidden && window && takeMoved(movedPath(), openAtLogin)) void afterMove();
  if (thisMac) {
    // Once bots live here, Clawtrate opens at login so they can keep using this Mac (#4123).
    const keepAtLogin = loginItemKeeper(
      realMac,
      {
        status: () => app.getLoginItemSettings().status,
        register: openAtLogin,
      },
      loginItemHistory(userDir, ownHome),
    );
    const atLoginKept = () => keepAtLogin(menuState());
    batchSnapshots(thisMac.store.subscribe, atLoginKept);
    atLoginKept();
  }
  if (process.env.CLAWTRATE_SCREENSHOT && window)
    void captureAndQuit(window, process.env.CLAWTRATE_SCREENSHOT);

  // The Dock icon brings back a window put away; a minimized one stays in the Dock, as before.
  app.on("activate", () => {
    if (quitting) return;
    if (!window) window = createWindow();
    else if (putAway) bringForward();
  });
}

/** This Mac's background bots, once the app has started with them. */
function inBackground() {
  return backgroundEngine && engine ? backgroundBots(backgroundEngine, engine) : null;
}

/** The bots the app works for with no window: its own engine's, or the background ones it opened on. */
function menuState(): ClawtrateState | null {
  return thisMac?.state ?? inBackground()?.client.state ?? null;
}

const menuItem = createMenuBarItem(
  join(RESOURCES, "icon.png"),
  () => !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
  () => {
    if (!started || window || quitting || app.dock?.isVisible()) return;
    // Opened at login and never since: the session may have been the only reason to stay.
    if (!worksWithoutWindow(process.platform, menuState())) app.quit();
    else if (!menuItem.present) void app.dock?.show();
  },
);

/** When a bot or a paired device last had this Mac: `Infinity` while one has it, 0 for never. */
let macDriven = 0;
let atChat: ReturnType<typeof followAtChat> | undefined;
/** Who uses this Mac now, in the menu bar, and for who is at a chat. */
const macActivity: typeof menuItem.activity = (actor) => {
  if (actor) macDriven = Infinity;
  else if (macDriven === Infinity) macDriven = Date.now();
  atChat?.look();
  menuItem.activity(actor);
};

const computer =
  macMode === "installed"
    ? computerLaunch(
        invitation,
        (socket, ended) =>
          acceptComputer(
            socket,
            (stop) => botComputer(installedComputer(APP_ID, helpers(), stop, keyboard)),
            macActivity,
            ended,
          ),
        macActivity,
        () => app.quit(),
      )
    : undefined;

// A normal launch can arrive before ready, while awaiting an invitation or
// during a session. Only the first one can start the ordinary app.
let waitingForWindow = false;
function promote() {
  if (quitting || !computer?.open()) return false;
  app.setActivationPolicy("regular");
  if (waitingForWindow) {
    waitingForWindow = false;
    void startInterface();
  }
  return true;
}

// On a Mac closing the window never quits, wherever the bots are: the Dock icon stays and opens one
// again. Only a start that isn't through goes with its window.
app.on("window-all-closed", () => {
  // The move's small window has gone: why it couldn't move comes next.
  if (askingToMove) return;
  // A start at login goes on without the window that was opened meanwhile.
  if (!started && openAtLoginStart) return;
  const stays = process.platform === "darwin" && (started || menuItem.active);
  if (!stays || process.env.CLAWTRATE_SCREENSHOT) app.quit();
});

/** The person opened Clawtrate before it had started. */
function askedToOpen(): void {
  openAsked ??= Date.now();
  // Its window comes to the front once there is something in it. There is never a second one.
  if (openAtLoginStart) openAtLoginStart();
  else opening?.front();
}

/** Open Clawtrate, from the menu bar: the window comes forward, or one opens. */
function openWindow(): void {
  if (quitting) return;
  if (!started) return askedToOpen();
  // The person chose it: the app comes in front of the one they were in.
  app.focus({ steal: true });
  if (!window) window = createWindow();
  else bringForward();
}

/**
 * Shows a quit's question on the window in sight, where the chat behind it goes on (#6308). With no
 * window there it holds this process, as macOS has it, and so it does for an update's restart and
 * the move to Applications, which wait for the answer where they stand.
 */
function showQuit(question: QuitDialog, update: boolean): number | Promise<number> {
  if (process.platform === "win32") return showWindowsQuit(question);
  // This Mac began to shut down while the quit was held: it goes ahead, with nothing asked.
  const quit = quitButton(question.buttons);
  if (quitting || endingSession) return quit;
  const cancelId = question.buttons.indexOf("Cancel");
  // Return stays: Keep working where the question has it, and Cancel otherwise.
  const options = { ...question, defaultId: quit === 0 ? cancelId : 0, cancelId };
  const open = window && !window.isDestroyed() && !putAway ? window : null;
  const over = open?.isVisible() && !open.isMinimized() ? open : null;
  if (update || !over) return dialog.showMessageBoxSync(options);
  // Quit from the Dock or the menu bar, another app may be in front of it.
  app.focus({ steal: true });
  over.focus();
  const gone = new Promise<number>((resolve) => over.once("closed", () => resolve(cancelId)));
  const answered = dialog
    .showMessageBox(over, { ...options, signal: goes.signal })
    .then(({ response }) => response);
  // Taken away as this Mac shuts down, its answer is that Clawtrate goes.
  return Promise.race([answered, gone]).then((answer) => (endingSession ? quit : answer));
}

const askQuit = quitAsker({
  now: () => ({
    own: thisMac?.state ?? null,
    background: inBackground(),
    lost: lostWords(pageHere()?.lost ?? [], engine?.client.state ?? null),
    entries: pageHere()?.entries ?? 0,
    edits: pageEdits(),
    computers: engine?.client.state ?? null,
  }),
  show: showQuit,
  caughtUp: async () => {
    // Let Electron finish the held before-quit even if the engine is already down (#5123).
    await new Promise<void>((done) => setImmediate(done));
    const background = inBackground();
    return caughtUp([
      ...(engine ? [engine.local] : []),
      ...(background ? [background.client] : []),
    ]);
  },
  quit: () => app.quit(),
  stayed(choice) {
    if (quitting) return;
    if (choice === "keep") window?.close();
    stayOpen(choice);
  },
});

/** `update`: Restart to Update asks, which comes back by itself. */
function confirmQuit(
  update: boolean | "move" = false,
  edits?: PageEdits,
): ReturnType<typeof askQuit> {
  if ((process.platform !== "darwin" && !windowsOwner()) || endingSession) return;
  if (restarting && !update) return "cancel";
  const choice = askQuit(update, edits);
  if (choice === "keep") window?.close();
  return choice;
}

/**
 * A quit's question on Windows (`showQuit`), which never holds this process, so that the end of the
 * session can take it away. It offers no Keep working, since closing the window quits there. Answers
 * with the place of the button among the question's own. Taken away or with its window gone, the
 * answer is Cancel, and so is one that fails (`quitAsker`).
 */
async function showWindowsQuit({ buttons, ...question }: QuitDialog): Promise<number> {
  const cancel = buttons.indexOf("Cancel");
  const quit = quitButton(buttons);
  const owner = windowsOwner();
  if (quitting || !owner) return cancel;
  // The question can stay up, so answers are taken meanwhile. A yes to it looks again.
  if (updateHolds === "answers") {
    updateHolds = "runs";
    void engineProcess?.pauseRuns(true, !sessionAsked);
  }
  const away = (windowsQuestion = new AbortController());
  const gone = () => away.abort();
  owner.once("closed", gone);
  const signal = AbortSignal.any([away.signal, goes.signal]);
  const taken = new Promise<{ response: number }>((resolve) =>
    signal.addEventListener("abort", () => resolve({ response: 1 }), { once: true }),
  );
  const options = {
    ...question,
    ...{ buttons: [buttons[quit]!, "Cancel"], defaultId: 1, cancelId: 1 },
    // Buttons side by side, not a list of links.
    ...{ noLink: true, signal },
  };
  try {
    bringForward();
    const { response } = await Promise.race([
      // A start's window may not show yet, and would hide its question.
      owner.isVisible() ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options),
      taken,
    ]);
    return response === 0 && !signal.aborted ? quit : cancel;
  } finally {
    owner.removeListener("closed", gone);
  }
}

/** Before Restart to Update on Windows. Says how much to free where the update can't fit. */
async function windowsHasRoom({ path }: { path: string }): Promise<boolean> {
  // The installer's temporary folder is the one Windows gives it: TMP before TEMP.
  const temporary = process.env.TMP || process.env.TEMP || "";
  const short = await updateShortfall(path, dirname(process.execPath), temporary);
  if (!short) return true;
  const said = { type: "warning", ...noRoomWords(short), signal: goes.signal } as const;
  const owner = windowsOwner();
  // Not waited for: the update is ready again behind it.
  void (owner ? dialog.showMessageBox(owner, said) : dialog.showMessageBox(said)).catch(() => {});
  return false;
}

/**
 * The window a quit on Windows is asked on, whatever its page is doing: a bot can be at work behind
 * a crashed page, or before the start is through. With none left, a quit asks nothing, since Cancel
 * would leave the app with no window.
 */
const windowsOwner = () =>
  process.platform === "win32" && !process.env.CLAWTRATE_SCREENSHOT
    ? (window ?? (started ? undefined : BrowserWindow.getAllWindows()[0]))
    : undefined;

/** A quit that was asked about, and isn't one. */
function stayOpen(choice: "keep" | "cancel"): void {
  // It may have been an update's, which paused them. On Windows a restart under way lets go of its
  // own pause, and the end of the session keeps its.
  if (!restarting && !sessionAsked) void letRunsGo();
  // Stop can request a quit after the last window has already closed. No close
  // event remains to show local work, and the temporary item has gone.
  if (window && !putAway) return;
  if (choice === "keep") refreshMenuBar?.();
  if (!menuItem.present) void app.dock?.show();
}

/** One shutdown, even when another quit comes while it waits. */
let stopping = false;
let stopped = false;
/** Give cancelled writes time to remove their temporary files, even with no local engine. */
const SAVE_CLEANUP_MS = 500;
/** The longest a quit waits for a machine's forward to close. */
const MACHINES_CLOSE_MS = 5_000;
app.on("before-quit", (event) => {
  menuQuit.abort();
  if (!quitting) {
    const choice = confirmQuit();
    if (choice === "keep" || choice === "cancel") {
      event.preventDefault();
      menuQuit = new AbortController();
      stayOpen(choice);
      return;
    }
    quitting = true;
    computer?.close();
    menuItem.quit();
  }
  dictation?.hide();
  callChecks.abort();
  calling?.stop(null);
  if (stopped) return;
  quitSaves.abort();
  if (!engineProcess && !writing && !stopping) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  const cleanup = writing
    ? Promise.race([
        writesEnded.promise,
        new Promise<void>((done) => setTimeout(done, SAVE_CLEANUP_MS)),
      ])
    : undefined;
  // The engine stops with the app: asked first, its process ended only past the deadline. A
  // machine's forward, an `ssh` of its own, closes before it, waited for at most 5 seconds (past
  // the transport's own grace before it kills one), and so does a wait for a yes on this Mac.
  const local = engineProcess;
  if (local) thisMacPhone?.stop();
  const close =
    local &&
    Promise.race([
      Promise.all([engine?.close(), backgroundEngine?.quit()]).catch(() => {}),
      new Promise<void>((done) => setTimeout(done, MACHINES_CLOSE_MS)),
    ]).then(() => local.stop());
  void Promise.allSettled([cleanup, close]).then(() => {
    stopped = true;
    // Never within this event, where an engine already down would bring it: Electron forgets a
    // quit asked for before it has this one's answer, and the app stays with no window.
    setImmediate(() => app.quit());
  });
});

/**
 * Whether a window that comes up by itself may take the keyboard: the person is in Clawtrate. On
 * Windows the system decides which app may come to the front.
 */
function isInFront(): boolean {
  return process.platform !== "darwin" || app.isActive();
}

/** Bring the window forward, for a second launch or a link. */
function bringForward(): void {
  if (!window) return;
  cameBack();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/**
 * The window closed on a Mac goes out of sight as it is. The person has gone: a call ends and a
 * voice sample stops, as a closed window's would; Dictate ends by itself, its words in the box.
 */
function putAwayWindow(win: BrowserWindow): void {
  putAway = true;
  saveWindow.abort();
  saveWindow = new AbortController();
  calling?.stop(null);
  windowAway?.(true);
  // Hidden in full screen, the window would leave its empty space behind.
  if (!win.isFullScreen()) win.hide();
  else {
    win.once("leave-full-screen", () => {
      if (putAway && !win.isDestroyed()) win.hide();
    });
    win.setFullScreen(false);
  }
}

/** The window put away is back: its page reads what it holds open again. */
function cameBack(): void {
  if (!putAway) return;
  putAway = false;
  windowAway?.(false);
}

/** A link from the system: held for the window, which comes forward, or opens if there is none. */
function openLink(raw: string): void {
  receiveLink(raw, servicePages, links);
  if (!started) return askedToOpen();
  if (!window) window = createWindow();
  else bringForward();
}

// One app per data folder: a second launch focuses the running window and exits,
// handing over the link it was started with, if any. Once the app is quitting, a
// link or a second launch is let go and nothing comes forward.
if (background && !computer) {
  app.quit();
} else if (app.requestSingleInstanceLock(background ? { computerLink: true } : undefined)) {
  if (background) {
    app.on("activate", promote);
    app.on("open-file", promote);
  }
  // Before any other link, which is newer: only the latest is held.
  const keptLink = realMac ? takeLink(keptLinkPath(), macApp === APPLICATIONS_PLACE) : null;
  if (keptLink !== null) links.receive(keptLink);
  // macOS: a link opened while the app runs, or the one that launched it, which
  // can come before the window exists.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (quitting) return;
    promote();
    openLink(url);
  });
  // macOS reopening Clawtrate while it starts, as a Finder or Spotlight open does: a launch at login
  // opens its window once started. The first launch itself is no reopen.
  app.on("activate", () => {
    if (!started && !quitting) askedToOpen();
  });
  app.on("second-instance", (_event, argv, _cwd, data) => {
    if (quitting) return;
    // Electron may add or reorder arguments on the way to the first process.
    if (
      computer &&
      data &&
      typeof data === "object" &&
      "computerLink" in data &&
      data.computerLink === true
    )
      return;
    promote();
    const link = linkArgument(argv);
    // With only the menu bar item up there is no window to bring forward: one opens.
    if (link === null) openWindow();
    else openLink(link);
  });
  // Windows: the link the app was started with.
  const launchLink = linkArgument(process.argv);
  if (launchLink !== null) links.receive(launchLink);
  void main();
} else {
  app.quit();
}
