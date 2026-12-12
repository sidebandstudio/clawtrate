// Electron main process: hosts the core client and serves state to the renderer over IPC.

import {
  batchSnapshots,
  createBridgeSession,
  type BridgeSession,
  parseBridgeCommand,
  crossedRefusal,
  type ClawtrateState,
  type HandedSaveResult,
  type HostInfo,
  macOSSetsUp,
  NOT_OPEN_IN_VIEW,
  PendingSaves,
  T3_USUAL_ADDRESS,
} from "@clawtrate/core";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  Menu,
  MessageChannelMain,
  Notification,
  type WebFrameMain,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  utilityProcess,
  type WebContents,
} from "electron";
import { fileTooLarge, NotAvailable, type EngineSocket } from "@clawtrate/engine-client";
import { MAX_SENT_FILE_BYTES } from "@clawtrate/engine/wire";
import { execFile } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { pathToFileURL } from "node:url";
import { STATE_FILE } from "@clawtrate/core/node";
import { applyUnreadBadge, dotBitmap, parseBadgeCount } from "./badge.ts";
import { startDesktopUpdates } from "./update/build-info.ts";
import { createUpdatePreferenceStore } from "./update/preferences.ts";
import { windowsAppUserModelId } from "./identity.ts";
import { givesSwitch, LinkInbox, linkArgument } from "./links.ts";
import { fromFramedPage } from "./framed.ts";
import {
  followEngine,
  notificationFileAt,
  serveNotifications,
  startNotifications,
  systemNotifierFor,
} from "./notifications.ts";
import { OpenedPictures } from "./open-picture.ts";
import { menuBarOf, staysOnLastClose, type MenuBar } from "./menu-bar.ts";
import { MENU_BAR_IMAGE } from "./menu-bar-image.ts";
import { answerPhoneCommand, isPhoneCommand } from "./phone-commands.ts";
import { answerSetupCodeCommand, isSetupCodeCommand } from "./setup-code-commands.ts";
import {
  answerOtherComputerCommand,
  isOtherComputerCommand,
  pastedSetupLink,
} from "./other-computer-commands.ts";
import { answerMachineCommand, isMachineCommand } from "./machine-commands.ts";
import { answerPhoneWifiCommand, isPhoneWifiCommand } from "./phone-wifi-commands.ts";
import { phoneWifiHost, type OwnerEngine, type PhoneWifiHost } from "../host/phone-wifi.ts";
import { ENGINE_PACKAGE } from "./engine-package.ts";
import { machineTransport } from "./machines/transport.ts";
import {
  answerClaudeCodeCommand,
  ClaudeCodeMoves,
  isClaudeCodeCommand,
} from "./claude-code-commands.ts";
import {
  lookThenClean,
  answerClaudeCodeSetUp,
  ClaudeCodeSetUps,
  isClaudeCodeSetUpCommand,
} from "./claude-code-set-up.ts";
import {
  claudeCodeInstaller,
  fetchInstaller,
  installLockFile,
  lockUsable,
  sharedStartRecord,
} from "../setup/claude-code-install.ts";
import {
  answerClaudeCodeSignIn,
  ClaudeCodeLooks,
  ClaudeCodeSignIns,
  isClaudeCodeSignInCommand,
} from "./claude-code-sign-in.ts";
import {
  claudeCodeQuestions,
  claudeCodeSignInStarter,
  findClaudeCode,
  runnableFile,
} from "../setup/claude-code.ts";
import {
  ALREADY_SAVING,
  safeFileName,
  untilStopped,
  writeExactly,
  writePieces,
  type SaveResult,
} from "./save.ts";
import {
  keychainCheckName,
  keepAside,
  KEYCHAIN_CHECK_SWITCH,
  MOCK_KEYCHAIN_SWITCH,
  RECOVERY_BUTTONS,
  safeStorageBox,
  SESSION_ONLY,
  startupFailure,
  usesSecureStorage,
} from "./secret-box.ts";
import {
  devT3CodeAddress,
  readDevConnection,
  selectInstance,
  startHostRuntime,
  type HostRuntime,
} from "../host/runtime.ts";
import { deviceNameOf, sealedComputerStore, withOtherComputer } from "../host/other-computer.ts";
import { sealedMachineStore, withMachines, type MachinesRuntime } from "../host/machines.ts";
import { savedViews } from "../host/saved-view.ts";
import { engineAgents, engineHome, engineReachesHome, ON_ENGINE } from "../engine/mode.ts";
import { markGatewayWelcomeSeen, readGatewayBefore } from "../host/gateway-before.ts";
import {
  startDesktopEngine,
  startSayingWhy,
  tryAgainOnTakenPort,
  type DesktopEngine,
} from "../engine/process.ts";
import { computerHost, PILL_FADE, PILL_STOP, PILL_WINDOW } from "./computer.ts";
import {
  messageBoxOptions,
  SetupController,
  type Confirmation,
  type SetupControllerOptions,
} from "../setup/controller.ts";
import { catchT3Return } from "./t3-return.ts";
import { codeSocket } from "../setup/code-socket.ts";
import { computerPlace, Installer, installSupported } from "../setup/install.ts";
import { installTarget, PINS } from "../setup/install-pins.ts";
import { InstallRunner } from "../setup/install-runner.ts";
import { quitGate } from "../setup/quit.ts";
import { localConnectFor, provedRouteFor, type Launchd } from "../setup/local-connect.ts";
import { ProgramRunner } from "../setup/programs.ts";
import { resolveSetupLaunch, sandboxOpener, type Opened } from "../setup/sandbox.ts";
import { startSyntheticGateway } from "../setup/synthetic-gateway.ts";
import { desktopStartup, privateDataFolder } from "../setup/startup.ts";
import { processIdentity } from "../../../../tools/dev-gateway/src/state-guard.ts";
import { accountHome, productionWorld, type SetupRefusedError } from "../setup/world.ts";

app.setName("Clawtrate");
// On Windows, the taskbar button belongs to the installer's shortcuts from the first window.
const appUserModelId = windowsAppUserModelId(process.platform, app.isPackaged);
if (appUserModelId) app.setAppUserModelId(appUserModelId);
// Every renderer is sandboxed, including any not created through createWindow.
app.enableSandbox();

const APP_ROOT = app.getAppPath();
const REPO_ROOT = join(APP_ROOT, "../..");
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

/** Links leave the app only for the web: http and https open in the system browser. */
function openExternally(raw: string): void {
  try {
    const { protocol } = new URL(raw);
    if (protocol === "http:" || protocol === "https:") void shell.openExternal(raw);
  } catch {
    // not a URL: ignored
  }
}

let runtime: HostRuntime | null = null;
/** The engine's process and its client, from the moment it starts: what a quit stops. */
let engineProcess: DesktopEngine | null = null;
/**
 * The engine, in a process of its own, another computer's or a machine's reached over SSH, and its
 * client, once it listens.
 */
let engine: MachinesRuntime | null = null;
/** A phone on the same Wi-Fi, on this computer's own engine, whichever computer's bots show. */
let thisMacPhone: PhoneWifiHost | null = null;

/** This Mac for the bot (`computer.ts`): the helper, the prompts and the pill; null off a Mac. */
const thisMacHost = computerHost(
  {
    platform: process.platform,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    mainPid: process.pid,
    appPids: () => app.getAppMetrics().map((metric) => metric.pid),
    isTrustedAccessibilityClient: (prompt) =>
      systemPreferences.isTrustedAccessibilityClient(prompt),
    openExternal: (url) => void shell.openExternal(url),
    makePill,
  },
  () => void runtime?.client.thisMacStop(),
);

/**
 * The pill: small, on top of everything, on every Space, never taking focus from what the person
 * does. Its page is `pillHtml`; its Stop link is caught here and goes nowhere.
 */
function makePill(html: string, onStop: () => void): { close(): void; shown: Promise<boolean> } {
  const { workArea } = screen.getPrimaryDisplay();
  const pill = new BrowserWindow({
    ...PILL_WINDOW,
    x: workArea.x + Math.round((workArea.width - PILL_WINDOW.width) / 2),
    y: workArea.y + 12,
  });
  pill.setAlwaysOnTop(true, "screen-saver");
  pill.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  pill.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  pill.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url === PILL_STOP) onStop();
  });
  // It shows once its page has painted, a moment after it is made: the bot's input waits for it.
  const shown = new Promise<boolean>((resolve) => {
    pill.once("ready-to-show", () => {
      pill.showInactive();
      resolve(true);
    });
    pill.once("closed", () => resolve(false));
  });
  void pill.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return {
    shown,
    close: () => {
      if (pill.isDestroyed()) return;
      // It fades from here, as it came, then goes; under reduced motion it just goes.
      const steps = systemPreferences.getAnimationSettings().prefersReducedMotion ? [] : PILL_FADE;
      let step = 0;
      const fade = () => {
        if (pill.isDestroyed()) return;
        if (step === steps.length) return pill.destroy();
        pill.setOpacity(steps[step++]!);
        setTimeout(fade, 35);
      };
      fade();
    },
  };
}

let window: BrowserWindow | null = null;
/** The programs setup started, ended by PID when the app quits. */
const programs = new ProgramRunner();
let closeSetup: () => Promise<void> = async () => {};
/** The programs an install started, each in its own process group, ended and waited for when the app quits. */
const installPrograms = new InstallRunner();
/** Aborted when the app quits: an install downloads nothing more and starts no further step. */
const installStop = new AbortController();
/** How long the quit waits for setting OpenClaw up, its downloads and its programs to end. */
const INSTALL_QUIT_WAIT_MS = 5_000;
/** The setup controller's own close, once it exists: nothing new starts and its operation is waited for. */
let closeController: () => Promise<void> = async () => {};
/** Set once the IPC handlers are in place, so a window can be opened for a link. */
let started = false;
/**
 * Set as the app begins to quit, and kept: every quit ends the app once setup has ended its
 * programs, so from then on no link is taken in and no window opens or comes forward.
 */
let quitting = false;

// A link waits here until the window takes it; the window is told one is waiting.
const links = new LinkInbox(() => {
  if (window && !window.isDestroyed()) window.webContents.send("clawtrate:link");
});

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
let committedPage: { contents: WebContents; frame: WebFrameMain } | null = null;
/** Documents the top frame has committed: a page that reloaded or was replaced is a new one. */
let pageCommits = 0;

/** Follow what a web contents' top frame commits, for `fromAppPage`. */
function trackPage(contents: WebContents): void {
  contents.on("did-navigate", (_event, url) => {
    pageCommits += 1;
    if (documentUrl(url) === APP_DOCUMENT && APP_DOCUMENT !== null)
      committedPage = { contents, frame: contents.mainFrame };
    else if (committedPage?.contents === contents) committedPage = null;
  });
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

/**
 * Whether the app's page that made this call is still that page: `fromAppPage`, and no document
 * committed since. Asked when a credential command arrives, at the moment each of its requests
 * leaves, and before its answer goes back.
 */
function stillAppPage(event: IpcMainInvokeEvent): () => boolean {
  const commits = pageCommits;
  return () => pageCommits === commits && fromAppPage(event);
}

/**
 * The launch's own arguments, for a relaunch: its switches and, in development, the app's path.
 * Never the link it was given, nor anything Windows split off it: all of that follows the first `--`.
 */
function relaunchArgs(): string[] {
  const end = process.argv.indexOf("--");
  return process.argv.slice(1, end === -1 ? undefined : end);
}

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
 * folder, and then no development gateway and no saved gateway reopened.
 * Only a person's packaged app keeps the ordinary data folder and resumes.
 */
const STARTUP = desktopStartup(SETUP, {
  packaged: app.isPackaged,
  devConnection: () =>
    readDevConnection(REPO_ROOT, { instance: selectInstance(undefined, process.env) }),
  autoConnectDev: () => process.env.CLAWTRATE_AUTOCONNECT_DEV === "1",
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

/** Run a fixed system tool with a deadline. The caller uses only its label or exit status. */
function launchAgentTool(program: "/usr/bin/plutil" | "/bin/launchctl", args: string[]) {
  return new Promise<string | null>((resolve) => {
    execFile(
      program,
      args,
      { timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 8192 },
      (error, stdout) => resolve(error ? null : stdout.trim()),
    );
  });
}

const macLaunchd: Launchd = {
  labelAt: (plist) => launchAgentTool("/usr/bin/plutil", ["-extract", "Label", "raw", plist]),
  run: async (args) => ((await launchAgentTool("/bin/launchctl", args)) === null ? 1 : 0),
};

/**
 * Local connect (docs/design/setup-effortless.md §3): a person's packaged Mac app only, with its
 * Keychain, its native helper in Contents/Helpers and the account's own home. Off in every other
 * launch: a development build, an automated run and a launch check have no default home
 * (`localConnectFor`), and a launch without the Keychain couldn't keep a full grant.
 */
const LOCAL_CONNECT =
  SETUP.kind === "production" &&
  process.platform === "darwin" &&
  usesSecureStorage(SETUP, process.platform, KEYCHAIN_CHECK, hasSwitch(MOCK_KEYCHAIN_SWITCH))
    ? localConnectFor(
        { packaged: app.isPackaged, env: process.env, switches: hasSwitch },
        {
          // packaging/config.ts `LOCAL_GATEWAY_HELPER`, built and signed with the app.
          helper: join(process.resourcesPath, "..", "Helpers", "ClawtrateLocalGateway"),
          platform: process.platform,
          launchd: macLaunchd,
        },
      )
    : null;

/** The empty folder the app owns that Claude Code's two questions run in (#1657). */
const CLAUDE_CODE_FOLDER = join(app.getPath("userData"), "claude-code-check");
/** Claude Code's own runner, which runs its two questions there and nothing else. */
const claudePrograms = claudeCodeQuestions(CLAUDE_CODE_FOLDER, LOCAL_CONNECT?.home ?? "");
/**
 * Claude Code on this Mac (#1657): asked only where local connect is on, the person's packaged Mac
 * app, through its own runner; every other launch has no check, and answers `unavailable`.
 */
// Found by any look: Set up's start records listed before it began go (#1657), and a failed
// cleanup changes nothing of what the look found. No lock is let go by it.
const claudeFind = LOCAL_CONNECT
  ? () =>
      lookThenClean(claudeSetUps, claudeInstallRecord, () =>
        findClaudeCode({
          home: LOCAL_CONNECT.home,
          folder: CLAUDE_CODE_FOLDER,
          run: claudePrograms.run,
          runnable: runnableFile,
          lang: process.env.LANG,
        }),
      )()
  : null;
/** Every look at Claude Code, one at a time: the page's, a move's, and Sign in's (#1657). */
const claudeLooks = new ClaudeCodeLooks();
const claudeCode = claudeFind
  ? (still: () => boolean) => claudeLooks.run(claudeFind, still).then((found) => found.check)
  : null;
/** Sign in to Claude Code: one at a time across every window, started apart from the questions. */
const claudeSignIns = new ClaudeCodeSignIns();
const startClaudeSignIn = claudeCodeSignInStarter(CLAUDE_CODE_FOLDER, LOCAL_CONNECT?.home ?? "");
/**
 * Set up installs Claude Code (#1657): one install for the whole app, its attempts' folders in the
 * app's own data, under the lock every copy of the app shares, with its start record beside it.
 */
const claudeSetUps = new ClaudeCodeSetUps();
const CLAUDE_CODE_INSTALLS = join(app.getPath("userData"), "claude-code-install");
const claudeInstallLock = installLockFile(LOCAL_CONNECT?.home ?? "");
/** The start record beside that lock: one for every copy, whatever its own data folder. */
const claudeInstallRecord = sharedStartRecord(claudeInstallLock);
/** Prepares an attempt and starts only that one, with its own command and environment. */
const claudeInstaller = claudeCodeInstaller({
  lockFile: claudeInstallLock,
  root: CLAUDE_CODE_INSTALLS,
  home: LOCAL_CONNECT?.home ?? "",
  lang: process.env.LANG ?? "en_US.UTF-8",
});

/**
 * The checkout whose run records prove a sandbox's run: this development
 * build's own; a packaged app is told by its launch check.
 */
function launcherCheckout(): string | null {
  const path = app.isPackaged ? switchValue("clawtrate-setup-checkout") : REPO_ROOT;
  try {
    return path ? realpathSync(path) : null;
  } catch {
    return null;
  }
}

/** What each look and Connect opens: the real computer, the sandbox, or the refusal. */
function setupOpener(): {
  open: () => Promise<Opened | SetupRefusedError>;
  close: () => Promise<void>;
} {
  const close = async () => {};
  if (SETUP.kind === "refused") return { open: async () => SETUP.error, close };
  if (SETUP.kind === "sandbox") {
    return sandboxOpener({
      file: SETUP.file,
      sandbox: SETUP.sandbox,
      platform: process.platform,
      context: {
        platform: process.platform,
        home: accountHome(),
        uid: process.getuid?.() ?? null,
        checkout: launcherCheckout(),
      },
      startGateway: startSyntheticGateway,
      log: (line) => console.log(line),
    });
  }
  // The real computer; on Windows the look starts nothing.
  const home = accountHome();
  return {
    open: async () => ({
      world: productionWorld({
        home: home ?? "",
        appData: app.getPath("userData"),
        platform: process.platform,
        lang: process.env.LANG,
      }),
      run: programs.run,
      identify: processIdentity,
    }),
    close,
  };
}

/**
 * A new installer for each attempt (docs/design/setup.md §10), offered only where local
 * connect is on: a person's packaged Mac app that nothing automates. Every development build
 * and automated run gets none: it never downloads or runs OpenClaw's installer.
 */
function setupInstaller(): (() => Installer) | null {
  if (SETUP.kind !== "production" || !LOCAL_CONNECT || process.platform !== "darwin") return null;
  const target = installTarget(process.platform, process.arch, false);
  const home = LOCAL_CONNECT.home;
  if (!target || !installSupported(home, app.getPath("userData"))) return null;
  return () =>
    new Installer({
      place: computerPlace({
        home,
        appData: app.getPath("userData"),
        platform: "darwin",
        target,
        env: process.env,
      }),
      pins: PINS,
      run: (request, check, lock, unwatched, keeperFirst) =>
        installPrograms.run(request, check, lock, unwatched, keeperFirst),
      watched: true,
      keepersLetGo: () => installPrograms.keepersLetGo(),
      signal: installStop.signal,
      trashSetup: (path) => shell.trashItem(path),
      programsLeft: () => installPrograms.stillRunning(),
      personsApp: true,
      accountHome: home,
      macOSVersion: process.getSystemVersion(),
      log: (line) => console.log(line),
    });
}

/** The host's own confirmation (docs/design/setup.md §2): a native dialog, never the page. */
async function confirmNatively(confirmation: Confirmation): Promise<boolean> {
  const options = messageBoxOptions(confirmation);
  const owner = window && !window.isDestroyed() ? window : null;
  const answer = owner
    ? await dialog.showMessageBox(owner, options)
    : await dialog.showMessageBox(options);
  return answer.response === 0;
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: "Clawtrate",
    width: 1320,
    height: 840,
    minWidth: 900,
    minHeight: 560,
    show: false,
    // The dark theme's ground: the app opens dark until a person chooses otherwise.
    backgroundColor: "#101112",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    // The window controls, centred in the 40 px title row (docs/design/titlebar.md). Measured in
    // a capture of this window: the buttons' circles start 1 px right of this point and their
    // centre line is 7.75 px below it, so y 12 centres them at 19.75 (the row's centre is 20) and
    // x 13 starts them 14 px in, as far as they sit from the top, 14.5 px clear of the mark at
    // 80. hiddenInset's own placement put the centre line at 18.75.
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 13, y: 12 } } : {}),
    ...(process.platform === "darwin" ? {} : { icon: join(RESOURCES, "icon.png") }),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.on("closed", () => {
    if (window === win) window = null;
  });
  // The Dock icon comes back with a window (`menu-bar.ts`).
  if (process.platform === "darwin" && app.dock?.isVisible() === false) void app.dock.show();
  win.once("ready-to-show", () => {
    if (!process.env.CLAWTRATE_SCREENSHOT) win.show();
  });

  void win.loadURL(APP_PAGE);
  return win;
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

/**
 * Every web contents, the window's and any other: no new windows (links from
 * transcripts open in the system browser), no navigation, no webviews. What its
 * top frame commits is followed, for the links it may take (`fromAppPage`).
 */
app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternally(url);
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
    // A bot's page in its frame reaches nothing, whatever the address (`framed.ts`).
    const framed = !details.url.startsWith("devtools:") && fromFramedPage(details);
    callback({ cancel: !allowed || framed });
  });
  const allowedPermission = (permission: string) => permission === "clipboard-sanitized-write";
  ses.setPermissionRequestHandler((_contents, permission, grant) =>
    grant(allowedPermission(permission)),
  );
  ses.setPermissionCheckHandler((_contents, permission) => allowedPermission(permission));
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
  const drop = () => saves.release(ticket);
  const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) drop();
  };
  contents.once("destroyed", drop);
  contents.on("render-process-gone", drop);
  contents.on("did-start-navigation", navigated);
  try {
    const chosen = await askWhere(contents, name);
    const data = saves.get(ticket);
    if (chosen.canceled || !chosen.filePath || !data) return { status: "cancelled" };
    return await writeExactly(
      { readFile, writeFile, rename, rm, stat },
      chosen.filePath,
      new Uint8Array(data),
    );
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
  file: { size: number; pieces(): AsyncGenerator<Uint8Array> },
): Promise<SaveResult> {
  const gone = new AbortController();
  const drop = () => gone.abort();
  const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) drop();
  };
  contents.once("destroyed", drop);
  contents.on("render-process-gone", drop);
  contents.on("did-start-navigation", navigated);
  try {
    const chosen = await askWhere(contents, name);
    if (chosen.canceled || !chosen.filePath || gone.signal.aborted) return { status: "cancelled" };
    const result = await writePieces(
      { readFile, writeFile, rename, rm, stat, open },
      chosen.filePath,
      file.size,
      untilStopped(file.pieces(), gone.signal),
    );
    // A page that went is answered as one whose dialog was closed: nothing is said there.
    return gone.signal.aborted && result.status === "failed" ? { status: "cancelled" } : result;
  } finally {
    contents.removeListener("destroyed", drop);
    contents.removeListener("render-process-gone", drop);
    contents.removeListener("did-start-navigation", navigated);
  }
}

/** The device key and tokens live here, readable by this user only. */
function privateDataDir(): string {
  // Only a person's app takes its folder from the environment; every other run keeps its own.
  const chosen = SETUP.kind === "production" ? process.env.CLAWTRATE_DATA_DIR : undefined;
  const dir = chosen ?? join(app.getPath("userData"), "gateway");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  return dir;
}

/** The engine in its own process, in the app's own folder; false when the app is leaving. */
async function startOnEngine(): Promise<boolean> {
  // A person's own launch, their real agents; any other the scripted one, or the one kind a run names.
  const agents = engineAgents(SETUP.kind, process.env);
  // Which, in the app's log: never a path or a secret.
  console.warn(`[engine agents] ${typeof agents === "string" ? agents : `only:${agents.only}`}`);
  const start = () => {
    engineProcess = startDesktopEngine({
      version: app.getVersion(),
      // An automated launch's own data folder, never a person's (`engineHome`).
      home: engineHome(SETUP.kind, STARTUP.userData, () => app.getPath("userData")),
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
    });
    return engineProcess.started;
  };
  // A quit while it started stopped it: nothing to say.
  const started = await startSayingWhy(start, dialog, () => quitting);
  if (started === null) {
    if (!quitting) app.exit(1);
    return false;
  }
  // Another computer's engine, paired by its setup link, or a machine's reached over SSH: each
  // session sealed as this device's credentials are, else kept only while the app runs.
  const box = usesSecureStorage(
    SETUP,
    process.platform,
    KEYCHAIN_CHECK,
    hasSwitch(MOCK_KEYCHAIN_SWITCH),
  )
    ? safeStorageBox(safeStorage, process.platform)
    : null;
  thisMacPhone = phoneWifiHost(started.client as unknown as OwnerEngine);
  engine = await withMachines({
    computers: await withOtherComputer({
      local: started,
      store: sealedComputerStore(join(app.getPath("userData"), "other-computer"), box),
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
      deviceName: deviceNameOf(hostname()),
    }),
    // The person's own `ssh`, settings and agent; the home as the system has it.
    transport: machineTransport({ env: process.env, home: userInfo().homedir }),
    store: sealedMachineStore(join(app.getPath("userData"), "machine"), box),
    views: savedViews(join(app.getPath("userData"), "machine-views"), box),
    // The engine package this build's release ships; a build given none answers `no-package`.
    pkg: ENGINE_PACKAGE,
    deviceName: deviceNameOf(hostname()),
  });
  return true;
}

/** The gateway's runtime, not used while the app runs on its engine; false when the app is leaving. */
async function startGateway(): Promise<boolean> {
  const devInstance = STARTUP.devGateway ? selectInstance(undefined, process.env) : null;
  try {
    runtime = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: app.getVersion(),
      packaged: app.isPackaged,
      dataDir: privateDataDir(),
      // This device's credentials in the Keychain: a person's app on macOS, or a launch check's.
      ...(usesSecureStorage(
        SETUP,
        process.platform,
        KEYCHAIN_CHECK,
        hasSwitch(MOCK_KEYCHAIN_SWITCH),
      )
        ? // With the Keychain, a first pairing over a protected address asks for full control.
          { secretBox: safeStorageBox(safeStorage, process.platform) }
        : {}),
      // A sandboxed or refused start (every development build and automated run) has no
      // development gateway, doesn't auto-connect and never resumes a saved gateway.
      devGateway: STARTUP.devGateway,
      recheckDevGateway: () => readDevConnection(REPO_ROOT, { instance: devInstance }),
      autoConnectDev: STARTUP.autoConnectDev,
      // A development build never uses T3 Code's own port here, whoever typed it.
      devBuild: !app.isPackaged,
      // A gateway on another computer: the browser's return to its sign-in is caught here.
      catchT3Return,
      // T3 Code's usual address only in the packaged app; a development build, only its instance's stand-in.
      t3CodeAddress: app.isPackaged
        ? T3_USUAL_ADDRESS
        : STARTUP.devGateway
          ? devT3CodeAddress(REPO_ROOT, devInstance)
          : undefined,
      resume: STARTUP.resume,
      ...(thisMacHost ? { thisMac: thisMacHost } : {}),
      // A gateway set up through local connect reopens only on sockets proved the same way.
      ...(LOCAL_CONNECT
        ? {
            localConnect: provedRouteFor(LOCAL_CONNECT, (why) =>
              console.log(`[setup] couldn't verify what is listening (${why})`),
            ),
          }
        : {}),
    });
  } catch (error) {
    // Nothing has connected and no window is open: say so in fixed words, and leave.
    const { title, message, recover } = startupFailure(error);
    if (!recover) {
      dialog.showErrorBox(title, message);
      app.exit(1);
      return false;
    }
    // A damaged record or unreadable settings: start fresh, keeping those files, or quit.
    const choice = dialog.showMessageBoxSync({
      type: "error",
      title,
      message: title,
      detail: message,
      buttons: [...RECOVERY_BUTTONS],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 0) {
      try {
        const dir = privateDataDir();
        await keepAside(recover === "settings" ? join(dir, STATE_FILE) : dir, new Date());
        app.relaunch({ args: relaunchArgs() });
        app.exit(0);
      } catch {
        dialog.showErrorBox(
          title,
          "Clawtrate couldn't set the old files aside. Nothing was changed.",
        );
        app.exit(1);
      }
      return false;
    }
    app.exit(1);
    return false;
  }
  return true;
}

async function main(): Promise<void> {
  await app.whenReady();
  lockDownSession();
  if (process.platform === "darwin" && !app.isPackaged) {
    app.dock?.setIcon(join(RESOURCES, "icon-mac.png"));
  }

  if (!(await (ON_ENGINE ? startOnEngine() : startGateway()))) return;
  if ((await runtime?.credentialStatus?.()) === "session")
    void dialog.showMessageBox({ type: "warning", ...SESSION_ONLY });
  const { client, info, policy } = engine ?? runtime!;
  const userDir = app.getPath("userData");
  const updates = await startDesktopUpdates({
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    downloadDir: join(userDir, "updates"),
    store: createUpdatePreferenceStore(join(userDir, "update-preferences.json")),
    changed(snapshot) {
      if (window && !window.isDestroyed())
        window.webContents.send("clawtrate:update:changed", snapshot);
    },
  });
  const { runningTrack } = updates.get();
  if (runningTrack) info.runningTrack = runningTrack;
  app.on("will-quit", () => updates.quitting());
  app.on("quit", () => updates.shutdown());
  ipcMain.handle("clawtrate:update:restart", (_event, id: unknown) => updates.restart(id));
  ipcMain.handle("clawtrate:update:get", () => updates.get());
  ipcMain.handle("clawtrate:update:check", (_event, track: unknown, revision: unknown) =>
    updates.check(track, revision),
  );
  ipcMain.handle("clawtrate:update:track", (_event, track: unknown) => updates.chooseTrack(track));
  ipcMain.handle("clawtrate:update:download", (_event, id: unknown) => updates.download(id));
  ipcMain.handle("clawtrate:update:background", (_event, on: unknown) =>
    updates.setBackgroundDownload(on),
  );
  // At launch and every hour, by itself: nothing downloads unless background downloads are on.
  updates.checkHourly();
  // Setup on this computer. A development build and every automated run look only in a sandbox.
  const opener = setupOpener();
  closeSetup = opener.close;
  const offered = setupInstaller();
  // A Mac too old for setup gets no installer, and the card says why (#1156).
  const macOSTooOld = offered !== null && !macOSSetsUp(process.getSystemVersion());
  const installer = macOSTooOld ? null : offered;
  // Setting OpenClaw up is a gateway's: none on the engine.
  const onGateway = (options: Omit<SetupControllerOptions, "client">) =>
    runtime && new SetupController({ client: runtime.client, ...options });
  const setup = onGateway({
    installer,
    open: opener.open,
    stopPrograms: () => programs.stopAll(),
    confirm: confirmNatively,
    // A pasted setup code only where it can pair this device: its token kept in secure storage.
    ...(runtime?.takesSetupCodes === true ? { codeSocket } : {}),
    log: (line) => console.log(line),
    // The settings reader's parse worker is an entry of the main bundle (electron.vite.config.ts).
    ...(LOCAL_CONNECT
      ? {
          localConnect: {
            ...LOCAL_CONNECT,
            worker: new URL("./settings-parse.js", import.meta.url),
            log: (line) => console.log(line),
          },
        }
      : {}),
  });
  if (setup) policy.setup = setup;
  closeController = async () => setup?.close();
  info.setup = {
    look: true,
    pair: true,
    platform: process.platform,
    local: !!LOCAL_CONNECT,
    install: installer !== null,
    ...(macOSTooOld ? { macOSTooOld } : {}),
    code: runtime?.takesSetupCodes === true,
    phone: true,
  };
  // An install that connected to an OpenClaw gateway: its first launch on the engine says so, on a
  // person's own launch only, until its first run is skipped or its bots are brought over.
  const gatewayBefore =
    ON_ENGINE && SETUP.kind === "production" ? readGatewayBefore(userDir) : null;
  if (gatewayBefore !== null) info.gatewayBefore = gatewayBefore;
  ipcMain.handle("clawtrate:gatewayWelcomeSeen", (event) => {
    if (!fromAppPage(event)) throw new Error("not the app's page");
    if (gatewayBefore !== null) markGatewayWelcomeSeen(userDir);
  });
  // With local connect, the look only reads files and proves a socket, so it runs before the
  // person is asked anything: a gateway found here is offered on the first screen.
  if (LOCAL_CONNECT && client.state.connection.gatewayUrl === null) void setup?.lookAtStart();

  ipcMain.handle("clawtrate:hello", (): { info: HostInfo; state: ClawtrateState } => ({
    info,
    state: client.state,
  }));
  // The moves onto Claude Code this host made, for their Undo (#1657).
  const claudeCodeMoves = new ClaudeCodeMoves();
  /** For what only a gateway answers: on the engine, refused until the engine has it. */
  const gateway = () => {
    if (runtime === null || setup === null) throw new NotAvailable();
    return { client: runtime.client, setup };
  };
  // One bridge session per window, so a closed window releases its transcripts.
  const sessions = new Map<number, BridgeSession>();
  ipcMain.handle("clawtrate:command", async (event, raw: unknown) => {
    const contents = event.sender;
    let session = sessions.get(contents.id);
    if (!session) {
      const created = engine?.session(policy) ?? createBridgeSession(runtime!.client, policy);
      sessions.set(contents.id, created);
      contents.once("destroyed", () => {
        created.dispose();
        sessions.delete(contents.id);
      });
      session = created;
    }
    const command = parseBridgeCommand(raw);
    // A phone code is a credential: only the app's own page asks for one, follows it or removes
    // the device it let in, only while that page is still there, and every outcome is a value
    // with a kind, never a rejection (F-506).
    if (isPhoneCommand(command)) return answerPhoneCommand(command, gateway(), stillAppPage(event));
    // Another computer's setup link is a credential: the same guard, and only values come back.
    if (isOtherComputerCommand(command))
      return answerOtherComputerCommand(command, engine, stillAppPage(event));
    // A machine reached over SSH: what runs there runs only for the app's own page.
    if (isMachineCommand(command))
      return answerMachineCommand(command, engine, stillAppPage(event));
    // This computer on the same Wi-Fi, and Turn off sharing: the same guard, on its own engine.
    if (isPhoneWifiCommand(command))
      return answerPhoneWifiCommand(command, thisMacPhone, stillAppPage(event));
    // A pasted setup code is a credential too: the same guard, and only kinds come back (F-508).
    if (isSetupCodeCommand(command))
      return answerSetupCodeCommand(command, gateway().setup, stillAppPage(event));
    // Claude Code on this Mac (#1657): asked, and a bot moved onto it or back, only here, only for
    // the app's own page and a gateway on this Mac; the moves kept here, for Undo.
    if (isClaudeCodeCommand(command))
      return answerClaudeCodeCommand(
        command,
        { check: claudeCode, client: gateway().client, moves: claudeCodeMoves },
        stillAppPage(event),
      );
    // Sign in to Claude Code (#1657): the same guard; the page sends only its stamp.
    if (isClaudeCodeSignInCommand(command))
      return answerClaudeCodeSignIn(
        command,
        claudeSignIns,
        {
          find: claudeFind,
          looks: claudeLooks,
          start: startClaudeSignIn,
          client: gateway().client,
          watch: (listener) => client.store.subscribe(listener),
        },
        stillAppPage(event),
      );
    // Set up (#1657): the same guard; the page sends only its stamp, and the install outlives it.
    if (isClaudeCodeSetUpCommand(command))
      return answerClaudeCodeSetUp(
        command,
        claudeSetUps,
        {
          find: claudeFind,
          looks: claudeLooks,
          client: gateway().client,
          lockUsable: () => lockUsable(claudeInstallLock),
          fetch: () => fetchInstaller(),
          installer: claudeInstaller,
          record: claudeInstallRecord,
        },
        stillAppPage(event),
      );
    // Only the command's plain-data answer crosses back to the renderer. A refusal that names its
    // task crosses as a value, as IPC keeps only an error's words; any other error as it is.
    return session.apply(command).catch(crossedRefusal);
  });
  // Files arrive as bytes, never as paths: a renderer cannot make this process read a file of its choosing.
  ipcMain.handle("clawtrate:attach", (_event, raw: unknown) => {
    const file = raw as { name?: unknown; type?: unknown; data?: unknown } | null;
    const data = file?.data;
    if (!(data instanceof ArrayBuffer)) throw new Error("invalid file");
    const store = policy.attachments!;
    const meta = { fileName: file?.name, mimeType: file?.type };
    store.check(meta, data.byteLength);
    return store.add(meta, data.byteLength, () => Buffer.from(data).toString("base64"));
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
  // A picture of the conversation, opened in the system's default app for its type (#1385):
  // a PNG the page drew arrives, never a path; only a whole PNG is written, to a file of this
  // process's making in a folder of the app's own data, and opened. Gone at start and quit;
  // clearing never throws, so a file still held open elsewhere never stops the app.
  const pictures = new OpenedPictures(
    join(app.getPath("userData"), "opened-pictures"),
    {
      lstat,
      mkdir,
      mkdtemp,
      realpath,
      writeFile,
      rm,
      lstatSync,
      unlinkSync,
      rmSync,
      readdirSync: (path) => readdirSync(path),
    },
    (path) => shell.openPath(path),
  );
  app.on("will-quit", () => pictures.clear());
  // Paste in Connect to another computer: only a setup link leaves the clipboard, only for the
  // app's own page; the page itself can't read the clipboard.
  ipcMain.handle("clawtrate:pasteSetupLink", async (event) => {
    const still = stillAppPage(event);
    if (!still()) return null;
    const link = pastedSetupLink(await clipboard.readText());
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
  // Unread activity on the dock (macOS, Linux) or the taskbar button (Windows).
  const dot = nativeImage.createFromBitmap(Buffer.from(dotBitmap(16, [10, 110, 92])), {
    width: 16,
    height: 16,
  });
  ipcMain.on("clawtrate:badge", (_event, raw: unknown) => {
    const count = parseBadgeCount(raw);
    if (count === null) return;
    applyUnreadBadge(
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
  // System notifications (docs/design/notifications.md): made here from the engine's state, so
  // they come with the window closed too. Choosing one brings the window, which takes its task.
  // Only a person's own packaged app reaches the system: never a development build or a test.
  const notifications = startNotifications({
    system: systemNotifierFor(SETUP.kind, () => ({
      show(text, events) {
        // No notifications on this system: `show` would do nothing and say nothing.
        if (!Notification.isSupported()) return null;
        const shown = new Notification({ title: text.title, body: text.body });
        shown.on("click", events.chosen);
        shown.on("show", events.shown);
        shown.on("failed", events.failed);
        shown.on("close", events.closed);
        shown.show();
        return { close: () => shown.close() };
      },
    })),
    file: notificationFileAt(join(userDir, "notifications.json")),
    platform: process.platform,
    focused: () => !!window && !window.isDestroyed() && window.isFocused(),
    current: () => client.state,
    now: () => Date.now(),
    settling: (key) => runtime?.client.outcomePending(key) ?? false,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    changed(snapshot) {
      if (window && !window.isDestroyed())
        window.webContents.send("clawtrate:notifications:changed", snapshot);
    },
    chosen() {
      if (quitting) return;
      if (!window) window = createWindow();
      else bringForward();
      if (!window.isDestroyed()) window.webContents.send("clawtrate:notifications:open");
    },
  });
  // Every state, not a batch of them: a run that starts and ends within one batch still notifies.
  // Only a state a gateway event made notifies; what a read brought is taken in silently.
  followEngine(notifications, client);
  app.on("quit", () => notifications.stop());
  serveNotifications(notifications, fromAppPage, {
    handle: (channel, answer) => ipcMain.handle(channel, answer),
    on: (channel, listen) => void ipcMain.on(channel, listen),
  });
  batchSnapshots(client.store.subscribe, (state) => {
    // A snapshot can fire after the window closed, during quit for one.
    if (window && !window.isDestroyed()) window.webContents.send("clawtrate:state", state);
  });

  // The app registers no scheme itself. Only the app's page in the current window takes a
  // waiting link: any other caller gets nothing and leaves the link for it.
  ipcMain.handle("clawtrate:link:take", (event) => (fromAppPage(event) ? links.take() : null));

  started = true;
  window = createWindow();
  // While bots live on this Mac, Clawtrate is in the menu bar, and goes from it on a switch.
  if (engine) {
    const { client: shown } = engine;
    shown.store.subscribe(() => showMenuBar(menuBarOf(process.platform, shown.state)));
    showMenuBar(menuBarOf(process.platform, shown.state));
  }
  // Pictures opened before go once the window is asked for, so their removal never holds it up.
  pictures.clear();
  if (process.env.CLAWTRATE_SCREENSHOT)
    void captureAndQuit(window, process.env.CLAWTRATE_SCREENSHOT);

  app.on("activate", () => {
    if (!quitting && !window) window = createWindow();
  });
  // Back from System Settings, a permission granted there is read again.
  app.on("did-become-active", () => void runtime?.client.thisMacRefresh());
}

app.on("window-all-closed", () => {
  // Bots on this Mac keep working with the window closed; only the Dock icon goes (`menu-bar.ts`).
  const stays = staysOnLastClose(process.platform, engine?.client.state ?? null);
  if (stays && !process.env.CLAWTRATE_SCREENSHOT) app.dock?.hide();
  else app.quit();
});

/** The menu bar item, and what it last showed: it is drawn again only when that changes. */
let tray: Tray | null = null;
let trayShows = "null";

function showMenuBar(bar: MenuBar | null): void {
  const shows = JSON.stringify(bar);
  if (shows === trayShows) return;
  trayShows = shows;
  if (bar === null) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (!tray) {
    const image = nativeImage.createFromBuffer(Buffer.from(MENU_BAR_IMAGE[1], "base64"));
    image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(MENU_BAR_IMAGE[2], "base64") });
    image.setTemplateImage(true);
    tray = new Tray(image);
  }
  tray.setTitle(bar.count, { fontType: "monospacedDigit" });
  tray.setContextMenu(
    Menu.buildFromTemplate(
      bar.lines.map((line) =>
        line.kind === "separator"
          ? { type: "separator" }
          : line.kind === "action"
            ? { label: line.label, click: line.action === "open" ? openWindow : () => app.quit() }
            : { label: line.label, enabled: false },
      ),
    ),
  );
}

/** Open Clawtrate, from the menu bar: the window comes forward, or one opens. */
function openWindow(): void {
  if (quitting) return;
  // The person chose it: the app comes in front of the one they were in.
  app.focus({ steal: true });
  if (!window) window = createWindow();
  else bringForward();
}

/**
 * Setting OpenClaw up is closed first, so that no dialog's answer or queued step starts
 * anything; then its downloads are aborted and every program it started, descendants too, is
 * ended. The quit waits, within one bound, for the operation and the install's groups, and
 * every quit asked while it waits is held too.
 */
const mayQuit = quitGate(
  () => {
    const operation = closeController();
    installStop.abort();
    const deadline = new Promise<void>((done) => setTimeout(done, INSTALL_QUIT_WAIT_MS));
    return Promise.race([
      Promise.all([operation, installPrograms.close(INSTALL_QUIT_WAIT_MS)]).then(() => {}),
      deadline,
    ]);
  },
  () => app.quit(),
);

/** Set once setup's programs and their workers are gone: quitting then goes ahead. */
let programsEnded = false;
/** Set once this Mac's node has stopped and let go of what a bot held: quitting then goes ahead. */
let thisMacClosed = false;
/** Set once the engine has closed and its process has ended: quitting then goes ahead. */
let engineStopped = false;
/** The longest a quit waits for a machine's forward to close. */
const MACHINES_CLOSE_MS = 5_000;
app.on("before-quit", (event) => {
  quitting = true;
  if (!mayQuit(event)) return;
  // Quitting goes ahead: no question of Claude Code's, and no sign-in, starts from here on (#1657).
  claudePrograms.stop();
  void claudeSignIns.stopAndWait();
  // The programs setup started, Claude Code's questions and its sign-in (#1657), and the workers
  // in setup's groups, end before the app does: quitting waits for them (killed after their
  // grace), then quits again.
  if (
    !programsEnded &&
    programs.running().length +
      programs.groupsLeft() +
      claudePrograms.left() +
      claudeSignIns.left() >
      0
  ) {
    event.preventDefault();
    void Promise.all([
      programs.stopAllAndWait(),
      claudePrograms.stopAndWait(),
      claudeSignIns.stopAndWait(),
    ]).finally(() => {
      programsEnded = true;
      app.quit();
    });
    return;
  }
  // The node stops with the app; a key or button a bot held is let go before the app ends.
  if (!thisMacClosed && runtime?.client.thisMacRan) {
    event.preventDefault();
    const bound = new Promise<void>((done) => setTimeout(done, 2_000));
    void Promise.race([runtime.client.thisMacClose(), bound]).finally(() => {
      thisMacClosed = true;
      app.quit();
    });
    return;
  }
  // The engine stops with the app: asked first, its process ended only past the deadline. A
  // machine's forward, an `ssh` of its own, closes before it, waited for at most 5 seconds (past
  // the transport's own grace before it kills one).
  if (!engineStopped && engineProcess) {
    event.preventDefault();
    const stopping = engineProcess;
    void Promise.race([
      Promise.resolve(engine?.close()).catch(() => {}),
      new Promise<void>((done) => setTimeout(done, MACHINES_CLOSE_MS)),
    ])
      .then(() => stopping.stop())
      .finally(() => {
        engineStopped = true;
        app.quit();
      });
    return;
  }
  void closeSetup();
  void claudePrograms.stopAndWait();
  runtime?.client.stop();
});

/** Bring the window forward, for a second launch or a link. */
function bringForward(): void {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** A link from the system: held for the window, which comes forward, or opens if there is none. */
function openLink(raw: string): void {
  links.receive(raw);
  if (!window && started) window = createWindow();
  else bringForward();
}

// One app per data folder: a second launch focuses the running window and exits,
// handing over the link it was started with, if any. Once the app is quitting, a
// link or a second launch is let go and nothing comes forward.
if (app.requestSingleInstanceLock()) {
  // macOS: a link opened while the app runs, or the one that launched it, which
  // can come before the window exists.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (!quitting) openLink(url);
  });
  app.on("second-instance", (_event, argv) => {
    if (quitting) return;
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
